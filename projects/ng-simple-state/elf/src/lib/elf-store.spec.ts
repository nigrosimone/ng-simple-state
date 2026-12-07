import { Injectable } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NgSimpleStatePlugin, provideNgSimpleState, undoRedoPlugin } from 'ng-simple-state';
import { DevToolsExtension } from '../../../src/lib/tool/dev-tools-extension.mock';
import {
  addEntities,
  createStore,
  emitOnce,
  getStore,
  select,
  selectAllEntities,
  setProp,
  StoreEvent,
  withEntities,
  withProps,
} from '../public-api';

let storeId = 0;

@Injectable({ providedIn: 'root' })
class CounterRepository {
  readonly store = createStore({ name: `counter${++storeId}` }, withProps({ count: 0 }));

  increment() {
    this.store.update(setProp('count', (count) => count + 1));
  }
}

describe('ng-simple-state/elf: wiring on ng-simple-state', () => {
  afterEach(() => {
    delete (window as any)['devToolsExtension'];
    localStorage.clear();
  });

  it('requires an injection context', () => {
    expect(() => createStore({ name: 'outside' }, withProps({ count: 0 }))).toThrowError(
      /must be called in an injection context/,
    );
  });

  it('works as a field of an @Injectable repository', () => {
    const repository = TestBed.inject(CounterRepository);
    const counts: number[] = [];
    repository.store.pipe(select((state) => state.count)).subscribe((c) => counts.push(c));
    repository.increment();
    expect(counts).toEqual([0, 1]);
    expect(repository.store.signal().count).toBe(1);
    expect(repository.store.ngSimpleState.getCurrentState().count).toBe(1);
  });

  it('lives as long as its injector', () => {
    const repository = TestBed.inject(CounterRepository);
    const name = repository.store.name;
    expect(getStore(name)).toBe(repository.store);
    TestBed.resetTestingModule();
    expect(getStore(name)).toBeUndefined();
  });

  it('logs into the Redux DevTools of provideNgSimpleState, and time travels', () => {
    const extension = new DevToolsExtension();
    (window as any)['devToolsExtension'] = extension;
    TestBed.configureTestingModule({ providers: [provideNgSimpleState({ enableDevTool: true })] });
    const { store } = TestBed.inject(CounterRepository);
    const counts: number[] = [];
    store.subscribe((state) => counts.push(state.count));

    store.update(setProp('count', 5));
    expect(extension.sent).toEqual([`${store.name}.initialState`, `${store.name}.update`]);

    extension.dispatch('JUMP_TO_STATE', { [store.name]: { count: 1 } });
    expect(store.getValue().count).toBe(1);
    // the time travel reaches the Observable side too
    expect(counts).toEqual([0, 5, 1]);
  });

  it('accepts the ng-simple-state options per store', () => {
    const extension = new DevToolsExtension();
    (window as any)['devToolsExtension'] = extension;
    const store = TestBed.runInInjectionContext(() =>
      createStore(
        { name: 'perStore', enableDevTool: true, persistentStorage: 'local' },
        withProps({ count: 0 }),
      ),
    );
    store.update(setProp('count', 2));
    expect(extension.sent).toEqual(['perStore.initialState', 'perStore.update']);
    expect(JSON.parse(localStorage.getItem('NgSimpleState::perStore') as string)).toEqual({
      count: 2,
    });
  });

  it('starts from the state persisted by ng-simple-state, and resets to the initial one', () => {
    localStorage.setItem('NgSimpleState::persisted', JSON.stringify({ count: 9 }));
    const store = TestBed.runInInjectionContext(() =>
      createStore({ name: 'persisted', persistentStorage: 'local' }, withProps({ count: 0 })),
    );
    expect(store.getValue().count).toBe(9);
    expect(store.initialState.count).toBe(0);
    store.reset();
    expect(store.getValue().count).toBe(0);
  });

  it('runs the ng-simple-state plugins, which can veto an update', () => {
    const changes: string[] = [];
    const guard: NgSimpleStatePlugin<{ count: number }> = {
      name: 'guard',
      onBeforeStateChange: (ctx) => ctx.nextState.count >= 0,
      onAfterStateChange: (ctx) => changes.push(`${ctx.storeName}.${ctx.actionName}`),
    };
    TestBed.configureTestingModule({
      providers: [provideNgSimpleState({ plugins: [guard as NgSimpleStatePlugin] })],
    });
    const store = TestBed.runInInjectionContext(() =>
      createStore({ name: 'guarded' }, withProps({ count: 0 }), withEntities<{ id: number }>()),
    );
    const values: number[] = [];
    const events: StoreEvent[] = [];
    store.subscribe((state) => values.push(state.count));
    store.events$.subscribe((event) => events.push(event));

    store.update(setProp('count', -1), addEntities({ id: 1 }));
    expect(store.getValue().count).toBe(0);
    expect(values).toEqual([0]);
    // the events of a vetoed update are dropped
    expect(events).toEqual([]);

    store.update(setProp('count', 1), addEntities({ id: 2 }));
    expect(values).toEqual([0, 1]);
    expect(events).toEqual([{ type: 'add', ids: [2] }]);
    expect(changes).toEqual(['guarded.update']);
  });

  it('gives access to the ng-simple-state store API (undo/redo, produce)', () => {
    const undoRedo = undoRedoPlugin<any>();
    TestBed.configureTestingModule({ providers: [provideNgSimpleState({ plugins: [undoRedo] })] });
    const store = TestBed.runInInjectionContext(() =>
      createStore({ name: 'history' }, withProps({ count: 0 })),
    );
    const values: number[] = [];
    store.subscribe((state) => values.push(state.count));

    store.update(setProp('count', 1));
    store.ngSimpleState.produce((draft) => {
      draft.count = 2;
    });
    undoRedo.forStore(store.ngSimpleState).undo();
    expect(store.getValue().count).toBe(1);
    store.ngSimpleState.setState({ count: 3 });
    expect(values).toEqual([0, 1, 2, 1, 3]);
  });

  it('freezes the state in dev mode, as every ng-simple-state store', () => {
    const store = TestBed.runInInjectionContext(() =>
      createStore({ name: 'frozen' }, withProps({ nested: { count: 0 } })),
    );
    expect(Object.isFrozen(store.getValue().nested)).toBeTrue();
  });

  it('emits once per batch, signals included', () => {
    const store = TestBed.runInInjectionContext(() =>
      createStore({ name: 'batched' }, withEntities<{ id: number }>()),
    );
    const lengths: number[] = [];
    store.pipe(selectAllEntities()).subscribe((all) => lengths.push(all.length));
    emitOnce(() => {
      store.update(addEntities({ id: 1 }));
      store.update(addEntities({ id: 2 }));
      expect(store.signal().ids).toEqual([1, 2]);
    });
    expect(lengths).toEqual([0, 2]);
  });
});
