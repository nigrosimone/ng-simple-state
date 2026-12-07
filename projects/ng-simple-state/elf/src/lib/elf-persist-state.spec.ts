import { TestBed } from '@angular/core/testing';
import { firstValueFrom, Observable, of, Subject } from 'rxjs';
import {
  addEntities,
  createStore as elfCreateStore,
  excludeKeys,
  localStorageStrategy,
  persistState,
  sessionStorageStrategy,
  setProp,
  StateStorage,
  Store,
  withEntities,
  withProps,
} from '../public-api';

/** Elf stores are `ng-simple-state` stores: they are created in an injection context */
const createStore = ((...args: unknown[]) =>
  TestBed.runInInjectionContext(() =>
    (elfCreateStore as (...a: unknown[]) => unknown)(...args),
  )) as typeof elfCreateStore;

let storeId = 0;

describe('ng-simple-state/elf: persist state', () => {
  const stores: Store[] = [];
  const createSettingsStore = (name = `settings${++storeId}`) => {
    const store = createStore(
      { name },
      withProps<{ theme: string; loading: boolean }>({ theme: 'light', loading: false }),
    );
    stores.push(store);
    return store;
  };

  afterEach(() => {
    stores.splice(0).forEach((store) => store.destroy());
    localStorage.clear();
    sessionStorage.clear();
  });

  it('saves every change with the Elf key and format', () => {
    const store = createSettingsStore('theme');
    persistState(store, { storage: localStorageStrategy });
    // the current state is not saved: only the next changes
    expect(localStorage.getItem('theme@store')).toBeNull();
    store.update(setProp('theme', 'dark'));
    expect(JSON.parse(localStorage.getItem('theme@store') as string)).toEqual({
      theme: 'dark',
      loading: false,
    });
  });

  it('restores what Elf persisted, merged into the initial state', async () => {
    localStorage.setItem('custom', JSON.stringify({ theme: 'dark' }));
    const store = createSettingsStore();
    const { initialized$ } = persistState(store, {
      key: 'custom',
      storage: localStorageStrategy,
      preStoreInit: (value) => ({ ...value, loading: true }),
    });
    expect(await firstValueFrom(initialized$)).toBeTrue();
    expect(store.getValue()).toEqual({ theme: 'dark', loading: true });
  });

  it('persists entities into the session storage', () => {
    const store = createStore({ name: `todos${++storeId}` }, withEntities<{ id: number }>());
    stores.push(store);
    persistState(store, { storage: sessionStorageStrategy });
    store.update(addEntities({ id: 1 }));
    expect(JSON.parse(sessionStorage.getItem(`${store.name}@store`) as string)).toEqual({
      entities: { 1: { id: 1 } },
      ids: [1],
    });
  });

  it('supports a source, preStorageUpdate and unsubscribe', () => {
    const store = createSettingsStore();
    const persist = persistState(store, {
      storage: localStorageStrategy,
      source: (s) => s.pipe(excludeKeys(['loading'])),
      preStorageUpdate: (storeName, state) => ({ ...state, theme: `${storeName}:${state.theme}` }),
    });
    store.update(setProp('loading', true));
    const key = `${store.name}@store`;
    expect(JSON.parse(localStorage.getItem(key) as string)).toEqual({
      theme: `${store.name}:light`,
    });

    persist.unsubscribe();
    store.update(setProp('theme', 'dark'));
    expect(JSON.parse(localStorage.getItem(key) as string)).toEqual({
      theme: `${store.name}:light`,
    });
  });

  it('supports an async storage', async () => {
    const saved: Record<string, any>[] = [];
    const loaded = new Subject<{ theme: string } | null>();
    const storage: StateStorage = {
      getItem: () => loaded as Observable<any>,
      setItem: (_, value) => {
        saved.push(value);
        return Promise.resolve(true);
      },
      removeItem: () => of(true),
    };
    const store = createSettingsStore();
    const { initialized$ } = persistState(store, { storage });
    const initialized = firstValueFrom(initialized$);
    loaded.next({ theme: 'async' });
    expect(await initialized).toBeTrue();
    expect(store.getValue().theme).toBe('async');
    expect(saved).toEqual([{ theme: 'async', loading: false }]);
  });

  it('does nothing when the run guard fails (e.g. server side)', async () => {
    const store = createSettingsStore();
    const persist = persistState(store, {
      storage: localStorageStrategy,
      runGuard: () => false,
    });
    expect(await firstValueFrom(persist.initialized$)).toBeFalse();
    store.update(setProp('theme', 'dark'));
    expect(localStorage.length).toBe(0);
    persist.unsubscribe();
  });

  it('localStorageStrategy reads, writes and removes', async () => {
    await firstValueFrom(localStorageStrategy.setItem('k', { a: 1 }) as Observable<boolean>);
    expect(await firstValueFrom(localStorageStrategy.getItem('k') as Observable<any>)).toEqual({
      a: 1,
    });
    await firstValueFrom(localStorageStrategy.removeItem('k') as Observable<boolean>);
    expect(await firstValueFrom(localStorageStrategy.getItem('k') as Observable<any>)).toBeNull();
  });
});
