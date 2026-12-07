import { TestBed } from '@angular/core/testing';
import { effect, Injector, runInInjectionContext } from '@angular/core';
import { firstValueFrom, of, Subject, toArray } from 'rxjs';
import { take } from 'rxjs/operators';
import {
  asap,
  capitalize,
  coerceArray,
  createState,
  createStore as elfCreateStore,
  deepFreeze,
  distinctUntilArrayItemChanged,
  elfHooks,
  emitOnce,
  emitOnceAsync,
  filterNil,
  getRegistry,
  getStore,
  getStoresSnapshot,
  head,
  isFunction,
  isObject,
  isString,
  isUndefined,
  propsArrayFactory,
  propsFactory,
  registry$,
  select,
  setProp,
  setProps,
  Store,
  withProps,
} from '../public-api';

/** Elf stores are `ng-simple-state` stores: they are created in an injection context */
const createStore = ((...args: unknown[]) =>
  TestBed.runInInjectionContext(() =>
    (elfCreateStore as (...a: unknown[]) => unknown)(...args),
  )) as typeof elfCreateStore;

interface AuthProps {
  user: { id: number; name: string } | null;
  token: string;
  count: number;
}

let storeId = 0;
const uniqueName = (prefix: string) => `${prefix}${++storeId}`;

const collect = <T>(store: { subscribe: (fn: (v: T) => void) => unknown }) => {
  const values: T[] = [];
  store.subscribe((v) => values.push(v));
  return values;
};

describe('ng-simple-state/elf: core', () => {
  const stores: Store[] = [];
  const createAuthStore = (name = uniqueName('auth')) => {
    const store = createStore({ name }, withProps<AuthProps>({ user: null, token: '', count: 0 }));
    stores.push(store);
    return store;
  };

  afterEach(() => {
    stores.splice(0).forEach((store) => store.destroy());
    elfHooks.registerPreStoreUpdate((_, next) => next);
    elfHooks.registerPreStateInit((state) => state);
  });

  it('creates a store with the merged props and config', () => {
    const store = createStore({ name: uniqueName('merged') }, withProps({ a: 1 }), {
      props: { b: 'x' },
      config: { idKey: 'id' },
    });
    stores.push(store);
    expect(store.getValue()).toEqual({ a: 1, b: 'x' });
    expect(store.value).toEqual({ a: 1, b: 'x' });
    expect(store.state).toEqual({ a: 1, b: 'x' });
    expect(store.initialState).toEqual({ a: 1, b: 'x' });
    expect(store.getConfig()).toEqual({ idKey: 'id' });
    expect(createState(withProps({ a: 1 }), withProps({ b: 2 }))).toEqual({
      state: { a: 1, b: 2 },
      config: {},
    });
  });

  it('updates the state with reducers, in order', () => {
    const store = createAuthStore();
    const values = collect(store);
    store.update(
      setProp('token', 'abc'),
      setProp('count', (count) => count + 1),
      setProps((state) => ({ count: state.count * 10 })),
      setProps({ user: { id: 1, name: 'Simone' } }),
    );
    expect(store.getValue()).toEqual({ user: { id: 1, name: 'Simone' }, token: 'abc', count: 10 });
    // one emission for the initial state, one for the update
    expect(values.length).toBe(2);
  });

  it('does not emit when the state is the same object', () => {
    const store = createAuthStore();
    const values = collect(store);
    store.update((state) => state);
    expect(values.length).toBe(1);
  });

  it('passes the config to the reducers', () => {
    const store = createStore(
      { name: uniqueName('config') },
      { props: { value: 0 }, config: { step: 5 } },
    );
    stores.push(store);
    store.update((state, ctx) => ({ value: state.value + ctx.config['step'] }));
    expect(store.getValue().value).toBe(5);
  });

  it('queries, resets, and replaces the state with next()', () => {
    const store = createAuthStore();
    store.update(setProp('count', 3));
    expect(store.query((state) => state.count)).toBe(3);
    store.reset();
    expect(store.getValue().count).toBe(0);
    store.next({ user: null, token: 'next', count: 1 });
    expect(store.getValue().token).toBe('next');
    // a store never errors nor completes
    store.error();
    store.complete();
    store.update(setProp('count', 2));
    expect(store.getValue().count).toBe(2);
    expect(store.closed).toBeFalse();
  });

  it('selects with distinct values', () => {
    const store = createAuthStore();
    const counts = collect<number>(store.pipe(select((state) => state.count)));
    store.update(setProp('token', 'a'));
    store.update(setProp('count', 1));
    store.update(setProp('count', 1));
    expect(counts).toEqual([0, 1]);
  });

  it('exposes the state as signals (ng-simple-state extension)', () => {
    const store = createAuthStore();
    const count = store.selectSignal((state) => state.count);
    expect(store.signal().count).toBe(0);
    store.update(setProp('count', 7));
    expect(store.signal().count).toBe(7);
    expect(count()).toBe(7);
  });

  it('notifies an Angular effect', async () => {
    const store = createAuthStore();
    const seen: number[] = [];
    runInInjectionContext(TestBed.inject(Injector), () =>
      effect(() => {
        seen.push(store.signal().count);
      }),
    );
    TestBed.tick();
    store.update(setProp('count', 1));
    TestBed.tick();
    expect(seen).toEqual([0, 1]);
  });

  it('combines observables, emitting once per store change', async () => {
    const store = createAuthStore();
    const values = collect(
      store.combine({
        count: store.pipe(select((s) => s.count)),
        token: store.pipe(select((s) => s.token)),
      }),
    );
    store.update(setProps({ count: 1, token: 'x' }));
    expect(values).toEqual([
      { count: 0, token: '' },
      { count: 1, token: 'x' },
    ]);
  });

  it('keeps a registry of the stores', () => {
    const events: string[] = [];
    const sub = registry$.subscribe(({ type, store }) => events.push(`${type}:${store.name}`));
    const name = uniqueName('registry');
    const store = createStore({ name }, withProps({ value: 1 }));
    expect(getStore(name)).toBe(store);
    expect(getRegistry().get(name)).toBe(store);
    expect(getStoresSnapshot<Record<string, { value: number }>>()[name]).toEqual({ value: 1 });

    store.update(setProp('value', 2));
    store.destroy();
    expect(getStore(name)).toBeUndefined();
    // destroy resets the state
    expect(store.getValue().value).toBe(1);
    expect(events).toEqual([`add:${name}`, `remove:${name}`]);
    sub.unsubscribe();
  });

  it('does not unregister a newer store with the same name', () => {
    const name = uniqueName('same');
    const first = createStore({ name }, withProps({ value: 1 }));
    const second = createStore({ name }, withProps({ value: 2 }));
    stores.push(second);
    first.destroy();
    expect(getStore(name)).toBe(second);
  });

  it('runs the global hooks', () => {
    elfHooks.registerPreStateInit((state: any, storeName) =>
      storeName.startsWith('hooked') ? { ...state, token: 'init' } : state,
    );
    elfHooks.registerPreStoreUpdate((_: any, next: any, storeName) =>
      storeName.startsWith('hooked') ? { ...next, count: next.count * 2 } : next,
    );
    const store = createAuthStore(uniqueName('hooked'));
    const values = collect(store);
    expect(store.getValue().token).toBe('init');
    expect(values[0].token).toBe('init');
    store.update(setProp('count', 2));
    expect(store.getValue().count).toBe(4);
  });

  describe('emitOnce', () => {
    it('emits each store once at the end of the batch', () => {
      const a = createAuthStore();
      const b = createAuthStore();
      const aValues = collect(a);
      const bValues = collect(b);
      const result = emitOnce(() => {
        a.update(setProp('count', 1));
        a.update(setProp('count', 2));
        b.update(setProp('token', 'x'));
        // the snapshot is already updated
        expect(a.getValue().count).toBe(2);
        expect(aValues.length).toBe(1);
        return 'done';
      });
      expect(result).toBe('done');
      expect(aValues.map((v) => v.count)).toEqual([0, 2]);
      expect(bValues.map((v) => v.token)).toEqual(['', 'x']);
    });

    it('supports nested batches', () => {
      const a = createAuthStore();
      const values = collect(a);
      emitOnce(() => {
        a.update(setProp('count', 1));
        emitOnce(() => a.update(setProp('count', 2)));
        expect(values.length).toBe(1);
      });
      expect(values.map((v) => v.count)).toEqual([0, 2]);
    });

    it('ends the batch even if the callback throws', () => {
      const a = createAuthStore();
      const values = collect(a);
      expect(() =>
        emitOnce(() => {
          a.update(setProp('count', 1));
          throw new Error('boom');
        }),
      ).toThrowError('boom');
      expect(values.map((v) => v.count)).toEqual([0, 1]);
      a.update(setProp('count', 2));
      expect(values.map((v) => v.count)).toEqual([0, 1, 2]);
    });

    it('supports async callbacks, promise or observable', async () => {
      const a = createAuthStore();
      const values = collect(a);
      const result = await emitOnceAsync(async () => {
        a.update(setProp('count', 1));
        await Promise.resolve();
        a.update(setProp('count', 2));
        expect(values.length).toBe(1);
        return 42;
      });
      expect(result).toBe(42);
      expect(values.map((v) => v.count)).toEqual([0, 2]);

      const fromObservable = await emitOnceAsync(() => of('obs'));
      expect(fromObservable).toBe('obs');
    });
  });

  describe('operators', () => {
    it('head, filterNil, distinctUntilArrayItemChanged', async () => {
      expect(await firstValueFrom(of([1, 2]).pipe(head()))).toBe(1);
      expect(await firstValueFrom(of(null, undefined, 3).pipe(filterNil(), toArray()))).toEqual([
        3,
      ]);
      const item = { id: 1 };
      const values = await firstValueFrom(
        of([item], [item], [item, item], [{ id: 1 }, item]).pipe(
          distinctUntilArrayItemChanged(),
          toArray(),
        ),
      );
      expect(values.length).toBe(3);
    });

    it('asap debounces synchronous emissions', async () => {
      const source = new Subject<number>();
      const result = firstValueFrom(source.pipe(asap(), take(1)));
      source.next(1);
      source.next(2);
      expect(await result).toBe(2);
    });
  });

  describe('props factories', () => {
    it('propsFactory', () => {
      const { withAuth, selectAuth, setAuth, updateAuth, resetAuth, getAuth, setAuthInitialValue } =
        propsFactory('auth', { initialValue: { token: '', id: 0 } });
      const store = createStore({ name: uniqueName('pf') }, withAuth());
      stores.push(store);
      const values = collect(store.pipe(selectAuth()));

      store.update(updateAuth({ token: 'a' }));
      expect(store.query(getAuth)).toEqual({ token: 'a', id: 0 });
      store.update(setAuth({ token: 'b', id: 1 }));
      expect(store.query(getAuth)).toEqual({ token: 'b', id: 1 });
      store.update(setAuth((state) => state.auth));
      store.update(updateAuth((state) => state.auth));
      store.update(resetAuth());
      expect(store.query(getAuth)).toEqual({ token: '', id: 0 });
      expect(values.length).toBe(4);

      setAuthInitialValue({ token: 'init', id: 9 });
      expect(withAuth().props.auth).toEqual({ token: 'init', id: 9 });
      store.update(resetAuth());
      expect(store.query(getAuth).token).toBe('init');
    });

    it('propsFactory with a primitive', () => {
      const { withCount, updateCount } = propsFactory('count', { initialValue: 0 });
      const store = createStore({ name: uniqueName('pfp') }, withCount(5));
      stores.push(store);
      store.update(updateCount(6));
      expect(store.getValue().count).toBe(6);
    });

    it('propsArrayFactory', () => {
      const {
        withSkills,
        addSkills,
        removeSkills,
        toggleSkills,
        updateSkills,
        inSkills,
        getSkills,
      } = propsArrayFactory('skills', { initialValue: [] as string[] });
      const store = createStore({ name: uniqueName('paf') }, withSkills(['a']));
      stores.push(store);
      store.update(addSkills(['b', 'c']));
      store.update(removeSkills('a'));
      expect(store.query(getSkills)).toEqual(['b', 'c']);
      store.update(toggleSkills(['b', 'd']));
      expect(store.query(getSkills)).toEqual(['c', 'd']);
      store.update(updateSkills('c', 'x'));
      expect(store.query(getSkills)).toEqual(['x', 'd']);
      expect(store.query(inSkills('x'))).toBeTrue();
      expect(store.query(inSkills('c'))).toBeFalse();
    });
  });

  it('utils', () => {
    expect(coerceArray(1)).toEqual([1]);
    expect(coerceArray([1])).toEqual([1]);
    expect(isFunction(() => 1)).toBeTrue();
    expect(isUndefined(undefined)).toBeTrue();
    expect(isString('a')).toBeTrue();
    expect(capitalize('todos')).toBe('Todos');
    expect(isObject({})).toBeTrue();
    expect(isObject([])).toBeFalse();
    expect(isObject(null)).toBeFalse();
    const frozen = deepFreeze({ a: { b: 1 }, fn: () => 1 });
    expect(Object.isFrozen(frozen.a)).toBeTrue();
  });
});
