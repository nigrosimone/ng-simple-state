import { TestBed } from '@angular/core/testing';
import {
  addActiveIds,
  addEntities,
  addEntitiesFifo,
  createStore as elfCreateStore,
  deleteAllEntities,
  deleteEntities,
  deleteEntitiesByPredicate,
  emitOnce,
  enableElfProdMode,
  entitiesPropsFactory,
  getActiveEntities,
  getActiveEntity,
  getActiveId,
  getAllEntities,
  getAllEntitiesApply,
  getEntitiesCount,
  getEntitiesCountByPredicate,
  getEntitiesIds,
  getEntity,
  getEntityByPredicate,
  hasEntity,
  moveEntity,
  removeActiveIds,
  resetActiveId,
  selectActiveEntities,
  selectActiveEntity,
  selectActiveId,
  selectActiveIds,
  selectAllEntities,
  selectAllEntitiesApply,
  selectEntities,
  selectEntitiesCount,
  selectEntitiesCountByPredicate,
  selectEntity,
  selectEntityByPredicate,
  selectFirst,
  selectLast,
  selectMany,
  selectManyByPredicate,
  setActiveId,
  setActiveIds,
  setEntities,
  setEntitiesMap,
  setProp,
  Store,
  StoreEvent,
  toggleActiveIds,
  UIEntitiesRef,
  unionEntities,
  unionEntitiesAsMap,
  updateAllEntities,
  updateEntities,
  updateEntitiesByPredicate,
  updateEntitiesIds,
  upsertEntities,
  upsertEntitiesById,
  withActiveId,
  withActiveIds,
  withEntities,
  withProps,
  withUIEntities,
} from '../public-api';

/** Elf stores are `ng-simple-state` stores: they are created in an injection context */
const createStore = ((...args: unknown[]) =>
  TestBed.runInInjectionContext(() =>
    (elfCreateStore as (...a: unknown[]) => unknown)(...args),
  )) as typeof elfCreateStore;

interface Todo {
  id: number;
  title: string;
  completed: boolean;
}

const todo = (id: number, completed = false): Todo => ({ id, title: `todo ${id}`, completed });

let storeId = 0;

const collect = <T>(source: { subscribe: (fn: (v: T) => void) => unknown }) => {
  const values: T[] = [];
  source.subscribe((v) => values.push(v));
  return values;
};

describe('ng-simple-state/elf: entities', () => {
  const stores: Store[] = [];

  const createTodosStore = (initialValue: Todo[] = []) => {
    const store = createStore(
      { name: `todos${++storeId}` },
      withEntities<Todo>({ initialValue }),
      withProps<{ filter: string }>({ filter: 'all' }),
    );
    stores.push(store);
    return store;
  };

  afterEach(() => stores.splice(0).forEach((store) => store.destroy()));

  it('creates the entities state', () => {
    const store = createTodosStore([todo(1), todo(2)]);
    expect(store.getValue()).toEqual({
      entities: { 1: todo(1), 2: todo(2) },
      ids: [1, 2],
      filter: 'all',
    });
    expect(store.getConfig()).toEqual({ idKey: 'id' });
  });

  it('supports a custom idKey', () => {
    const store = createStore(
      { name: `custom${++storeId}` },
      withEntities<{ _id: string; name: string }, '_id'>({ idKey: '_id' }),
    );
    stores.push(store);
    store.update(addEntities({ _id: 'a', name: 'A' }));
    expect(store.getValue().ids).toEqual(['a']);
    store.update(upsertEntities({ _id: 'a', name: 'B' }));
    expect(store.query(getEntity('a'))?.name).toBe('B');
  });

  describe('mutations', () => {
    it('addEntities, with prepend', () => {
      const store = createTodosStore([todo(1)]);
      store.update(addEntities([todo(2), todo(3)]));
      store.update(addEntities(todo(0), { prepend: true }));
      expect(store.getValue().ids).toEqual([0, 1, 2, 3]);
      // empty input: same state
      const before = store.getValue();
      store.update(addEntities([]));
      expect(store.getValue()).toBe(before);
    });

    it('addEntities throws on existing or duplicated ids in dev mode', () => {
      const store = createTodosStore([todo(1)]);
      expect(() => store.update(addEntities(todo(1)))).toThrowError(/already exists/);
      expect(() => store.update(addEntities([todo(2), todo(2)]))).toThrowError(/Duplicate/);
    });

    it('addEntitiesFifo', () => {
      const store = createTodosStore([todo(1), todo(2)]);
      store.update(addEntitiesFifo([todo(3), todo(4)], { limit: 3 }));
      expect(store.getValue().ids).toEqual([2, 3, 4]);
      store.update(addEntitiesFifo([todo(5), todo(6), todo(7), todo(8)], { limit: 3 }));
      expect(store.getValue().ids).toEqual([6, 7, 8]);
      expect(Object.keys(store.getValue().entities)).toEqual(['6', '7', '8']);
    });

    it('setEntities, setEntitiesMap', () => {
      const store = createTodosStore([todo(1)]);
      store.update(setEntities([todo(2), todo(3)]));
      expect(store.getValue().ids).toEqual([2, 3]);
      store.update(setEntitiesMap({ 4: todo(4) }));
      expect(store.query(getAllEntities())).toEqual([todo(4)]);
    });

    it('deleteEntities, deleteEntitiesByPredicate, deleteAllEntities', () => {
      const store = createTodosStore([todo(1), todo(2, true), todo(3)]);
      store.update(deleteEntities(1));
      expect(store.getValue().ids).toEqual([2, 3]);
      store.update(deleteEntitiesByPredicate((e) => e.completed));
      expect(store.getValue().ids).toEqual([3]);
      const before = store.getValue();
      store.update(deleteEntitiesByPredicate((e) => e.completed));
      expect(store.getValue()).toBe(before);
      store.update(deleteAllEntities());
      expect(store.getValue()).toEqual({ entities: {}, ids: [], filter: 'all' });
    });

    it('updateEntities, updateEntitiesByPredicate, updateAllEntities', () => {
      const store = createTodosStore([todo(1), todo(2), todo(3)]);
      store.update(updateEntities(1, { completed: true }));
      store.update(updateEntities([2, 99], (e) => ({ ...e, title: 'two' })));
      expect(store.query(getEntity(1))?.completed).toBeTrue();
      expect(store.query(getEntity(2))?.title).toBe('two');
      expect(store.query(hasEntity(99))).toBeFalse();

      store.update(updateEntitiesByPredicate((e) => e.completed, { title: 'done' }));
      expect(store.query(getEntity(1))?.title).toBe('done');
      const before = store.getValue();
      store.update(updateEntitiesByPredicate(() => false, { title: 'none' }));
      store.update(updateEntities([], { title: 'none' }));
      expect(store.getValue()).toBe(before);

      store.update(updateAllEntities({ completed: false }));
      expect(store.query(getAllEntities()).every((e) => !e.completed)).toBeTrue();
    });

    it('upsertEntitiesById', () => {
      const store = createTodosStore([todo(1)]);
      store.update(
        upsertEntitiesById([1, 2], {
          updater: { completed: true },
          creator: (id) => todo(id),
        }),
      );
      expect(store.query(getEntity(1))?.completed).toBeTrue();
      expect(store.query(getEntity(2))?.completed).toBeFalse();

      store.update(
        upsertEntitiesById(3, {
          updater: { completed: true },
          creator: (id) => todo(id),
          mergeUpdaterWithCreator: true,
        }),
      );
      expect(store.query(getEntity(3))?.completed).toBeTrue();
      const before = store.getValue();
      store.update(upsertEntitiesById([], { updater: {}, creator: (id) => todo(id) }));
      expect(store.getValue()).toBe(before);
    });

    it('upsertEntities', () => {
      const store = createTodosStore([todo(1)]);
      store.update(
        upsertEntities([{ id: 1, completed: true }, todo(2), { id: 2, title: 'merged' }]),
      );
      expect(store.query(getEntity(1))).toEqual({ ...todo(1), completed: true });
      expect(store.query(getEntity(2))).toEqual({ ...todo(2), title: 'merged' });
      store.update(upsertEntities(todo(0), { prepend: true }));
      expect(store.getValue().ids).toEqual([0, 1, 2]);
      const before = store.getValue();
      store.update(upsertEntities([]));
      expect(store.getValue()).toBe(before);
    });

    it('updateEntitiesIds', () => {
      const store = createTodosStore([todo(1), todo(2), todo(3)]);
      store.update(updateEntitiesIds([1, 3], [10, 30]));
      expect(store.getValue().ids).toEqual([10, 2, 30]);
      expect(store.query(getEntity(10))?.id).toBe(10);
      expect(store.query(hasEntity(1))).toBeFalse();
      expect(() => store.update(updateEntitiesIds(2, 10))).toThrowError(/already exists/);
      expect(() => store.update(updateEntitiesIds([2], []))).toThrowError(/must be equal/);
    });

    it('moveEntity', () => {
      const store = createTodosStore([todo(1), todo(2), todo(3)]);
      store.update(moveEntity({ fromIndex: 0, toIndex: 2 }));
      expect(store.getValue().ids).toEqual([2, 3, 1]);
      store.update(moveEntity({ fromIndex: 0, toIndex: -1 }));
      // as in Elf, a negative index is resolved before the entity is removed
      expect(store.getValue().ids).toEqual([3, 1, 2]);
    });
  });

  describe('queries', () => {
    it('snapshot queries', () => {
      const store = createTodosStore([todo(1), todo(2, true), todo(3, true)]);
      expect(store.query(getAllEntities()).length).toBe(3);
      expect(
        store.query(
          getAllEntitiesApply({ filterEntity: (e) => e.completed, mapEntity: (e) => e.id }),
        ),
      ).toEqual([2, 3]);
      expect(store.query(getAllEntitiesApply({}))).toEqual(store.query(getAllEntities()));
      expect(store.query(getEntityByPredicate((e) => e.completed))?.id).toBe(2);
      expect(store.query(getEntitiesIds())).toEqual([1, 2, 3]);
      expect(store.query(getEntitiesCount())).toBe(3);
      expect(store.query(getEntitiesCountByPredicate((e) => e.completed))).toBe(2);
    });

    it('selectAllEntities emits only when the entities change', () => {
      const store = createTodosStore([todo(1)]);
      const values = collect(store.pipe(selectAllEntities()));
      store.update(setProp('filter', 'done'));
      store.update(addEntities(todo(2)));
      expect(values.map((v) => v.length)).toEqual([1, 2]);
    });

    it('selectEntities, selectAllEntitiesApply', () => {
      const store = createTodosStore([todo(1), todo(2, true)]);
      const map = collect(store.pipe(selectEntities()));
      const applied = collect(
        store.pipe(selectAllEntitiesApply({ filterEntity: (e) => e.completed })),
      );
      expect(map[0][2].completed).toBeTrue();
      expect(applied).toEqual([[todo(2, true)]]);
    });

    it('selectEntity, with pluck', () => {
      const store = createTodosStore([todo(1), todo(2)]);
      const entity = collect(store.pipe(selectEntity(1)));
      const title = collect(store.pipe(selectEntity(1, { pluck: 'title' })));
      const titleFn = collect(store.pipe(selectEntity(1, { pluck: (e) => e.title.length })));
      const missing = collect(store.pipe(selectEntity(99, { pluck: 'title' })));

      store.update(updateEntities(2, { title: 'other' }));
      store.update(updateEntities(1, { title: 'changed' }));

      expect(entity.map((e) => e?.title)).toEqual(['todo 1', 'changed']);
      expect(title).toEqual(['todo 1', 'changed']);
      expect(titleFn).toEqual([6, 7]);
      expect(missing).toEqual([undefined]);
    });

    it('selectEntityByPredicate follows the found entity', () => {
      const store = createTodosStore([todo(1), todo(2, true)]);
      const entity = collect(store.pipe(selectEntityByPredicate((e) => e.completed)));
      const title = collect(
        store.pipe(selectEntityByPredicate((e) => e.completed, { pluck: 'title' })),
      );
      store.update(updateEntities(2, { title: 'two' }));
      expect(entity.map((e) => e?.id)).toEqual([2, 2]);
      expect(title).toEqual(['todo 2', 'two']);
      store.update(deleteEntities(2));
      expect(entity[entity.length - 1]).toBeUndefined();
    });

    it('selectFirst, selectLast', () => {
      const store = createTodosStore([todo(1), todo(2)]);
      expect(collect(store.pipe(selectFirst()))[0]?.id).toBe(1);
      expect(collect(store.pipe(selectLast()))[0]?.id).toBe(2);
    });

    it('selectMany, selectManyByPredicate', () => {
      const store = createTodosStore([todo(1), todo(2, true), todo(3)]);
      const many = collect(store.pipe(selectMany([1, 3, 99])));
      const titles = collect(store.pipe(selectMany([1, 3], { pluck: 'title' })));
      const none = collect(store.pipe(selectMany([])));
      const byPredicate = collect(store.pipe(selectManyByPredicate((e) => e.completed)));
      const byIndex = collect(
        store.pipe(selectManyByPredicate((_, index) => index === 0, { pluck: 'id' })),
      );

      store.update(updateEntities(2, { title: 'two' }));

      expect(many.map((list) => list.map((e) => e.id))).toEqual([[1, 3]]);
      expect(titles).toEqual([['todo 1', 'todo 3']]);
      expect(none).toEqual([[]]);
      expect(byPredicate.map((list) => list.map((e) => e.title))).toEqual([['todo 2'], ['two']]);
      expect(byIndex).toEqual([[1]]);
    });

    it('selectEntitiesCount, selectEntitiesCountByPredicate', () => {
      const store = createTodosStore([todo(1)]);
      const count = collect(store.pipe(selectEntitiesCount()));
      const completed = collect(store.pipe(selectEntitiesCountByPredicate((e) => e.completed)));
      store.update(addEntities(todo(2)));
      store.update(updateEntities(1, { completed: true }));
      expect(count).toEqual([1, 2]);
      expect(completed).toEqual([0, 1]);
    });
  });

  it('supports several entities features with refs', () => {
    const { todosEntitiesRef, withTodosEntities } = entitiesPropsFactory('todos');
    const store = createStore(
      { name: `features${++storeId}` },
      withEntities<{ id: number; label: string }>(),
      withTodosEntities<Todo>(),
    );
    stores.push(store);
    store.update(
      addEntities(todo(1), { ref: todosEntitiesRef }),
      addEntities({ id: 1, label: 'default' }),
    );
    expect(store.getValue().todosIds).toEqual([1]);
    expect(store.getValue().ids).toEqual([1]);
    expect(store.query(getEntity(1, { ref: todosEntitiesRef }))?.title).toBe('todo 1');
    expect(collect(store.pipe(selectAllEntities({ ref: todosEntitiesRef })))[0].length).toBe(1);
  });

  it('UI entities', () => {
    const store = createStore(
      { name: `ui${++storeId}` },
      withEntities<Todo>({ initialValue: [todo(1), todo(2)] }),
      withUIEntities<{ id: number; open: boolean }>({
        initialValue: [
          { id: 1, open: true },
          { id: 2, open: false },
        ],
      }),
    );
    stores.push(store);
    store.update(updateEntities(2, { open: true }, { ref: UIEntitiesRef }));

    const union = collect(
      store
        .combine({
          entities: store.pipe(selectAllEntities()),
          UIEntities: store.pipe(selectEntities({ ref: UIEntitiesRef })),
        })
        .pipe(unionEntities()),
    );
    expect(union[0]).toEqual([
      { ...todo(1), open: true },
      { ...todo(2), open: true },
    ]);

    const asMap = collect(
      store
        .combine({
          entities: store.pipe(selectAllEntities()),
          UIEntities: store.pipe(selectEntities({ ref: UIEntitiesRef })),
        })
        .pipe(unionEntitiesAsMap()),
    );
    expect(asMap[0][1]).toEqual({ ...todo(1), open: true });
  });

  it('active id', () => {
    const store = createStore(
      { name: `active${++storeId}` },
      withEntities<Todo>({ initialValue: [todo(1), todo(2)] }),
      withActiveId(),
    );
    stores.push(store);
    const activeId = collect(store.pipe(selectActiveId()));
    const active = collect(store.pipe(selectActiveEntity()));
    store.update(setActiveId(1));
    expect(store.query(getActiveId)).toBe(1);
    expect(store.query(getActiveEntity())).toEqual(todo(1));
    store.update(updateEntities(1, { completed: true }));
    store.update(resetActiveId());
    expect(activeId).toEqual([undefined, 1, undefined]);
    expect(active.map((e) => e?.completed)).toEqual([undefined, false, true, undefined]);
  });

  it('active ids', () => {
    const store = createStore(
      { name: `actives${++storeId}` },
      withEntities<Todo>({ initialValue: [todo(1), todo(2), todo(3)] }),
      withActiveIds([1]),
    );
    stores.push(store);
    const ids = collect(store.pipe(selectActiveIds()));
    const actives = collect(store.pipe(selectActiveEntities()));
    store.update(addActiveIds(2));
    store.update(toggleActiveIds([1, 3]));
    expect(store.query(getActiveEntities()).map((e) => e.id)).toEqual([2, 3]);
    store.update(removeActiveIds(3));
    store.update(setActiveIds([2, 99]));
    expect(store.query(getActiveEntities()).map((e) => e.id)).toEqual([2]);
    expect(ids[ids.length - 1]).toEqual([2, 99]);
    expect(actives[0].map((e) => e.id)).toEqual([1]);
    expect(actives[actives.length - 1].map((e) => e.id)).toEqual([2]);
  });

  it('emits the entities events', () => {
    const store = createTodosStore([todo(1)]);
    const events = collect<StoreEvent>(store.events$);
    store.update(addEntities(todo(2)));
    store.update(updateEntities(1, { completed: true }));
    store.update(deleteEntities(2));
    store.update(setEntities([todo(3)]));
    store.update(upsertEntities([todo(3), todo(4)]));
    expect(events).toEqual([
      { type: 'add', ids: [2] },
      { type: 'update', ids: [1] },
      { type: 'delete', ids: [2] },
      { type: 'set', ids: [3] },
      { type: 'add', ids: [4] },
      { type: 'update', ids: [3] },
    ]);
  });

  it('emits the events at the end of a batch', () => {
    const store = createTodosStore();
    const events = collect<StoreEvent>(store.events$);
    emitOnce(() => {
      store.update(addEntities(todo(1)));
      store.update(addEntities(todo(2)));
      expect(events.length).toBe(0);
    });
    expect(events).toEqual([
      { type: 'add', ids: [1] },
      { type: 'add', ids: [2] },
    ]);
  });

  it('skips the dev checks in prod mode', () => {
    enableElfProdMode();
    const store = createTodosStore([todo(1)]);
    expect(() => store.update(addEntities(todo(1)))).not.toThrow();
  });
});
