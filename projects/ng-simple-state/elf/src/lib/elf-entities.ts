import { MonoTypeOperatorFunction, OperatorFunction, pipe } from 'rxjs';
import { distinctUntilChanged, map, switchMap } from 'rxjs/operators';
import {
  capitalize,
  coerceArray,
  distinctUntilArrayItemChanged,
  isDev,
  isFunction,
  isUndefined,
  OrArray,
  propsArrayFactory,
  propsFactory,
  Query,
  Reducer,
  ReducerContext,
  select,
  StateOf,
} from './elf-core';

/*
 * The `@ngneat/elf-entities` API, on top of the `ng-simple-state/elf` store.
 */

// ---------------------------------------------------------------------------
// state
// ---------------------------------------------------------------------------

export class EntitiesRef<
  EntitiesKey extends string = string,
  IdsKey extends string = string,
  IdKey extends string = string,
> {
  entitiesKey: EntitiesKey;
  idsKey: IdsKey;
  idKeyRef: string = 'idKey';

  constructor(config: { entitiesKey: EntitiesKey; idsKey: IdsKey; idKeyRef: IdKey }) {
    this.entitiesKey = config.entitiesKey;
    this.idsKey = config.idsKey;
    this.idKeyRef = config.idKeyRef;
  }
}

type ValueOf<T> = T[keyof T];

type EntitiesKeys<T> = {
  [key in keyof T]: key extends 'entitiesKey' ? T[key] : key extends 'idsKey' ? T[key] : never;
};

export type EntitiesRecord = Record<any, any>;

export type EntitiesState<T extends EntitiesRecord> = {
  [k in ValueOf<EntitiesKeys<T>>]: any;
} & {
  [key: string]: any;
};

export type getIdType<S extends EntitiesState<Ref>, Ref extends EntitiesRef> = S[Ref['idsKey']][0];

export type getEntityType<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef,
> = S[Ref['entitiesKey']][getIdType<S, Ref>];

export type ItemPredicate<Item> = (item: Item, index?: number) => boolean;

export interface BaseEntityOptions<Ref extends EntitiesRef> {
  ref?: Ref;
}

export interface AddEntitiesOptions {
  prepend?: boolean;
}

export type UpdateFn<Entity> = Partial<Entity> | ((entity: Entity) => Entity);

type Pluck = string | ((entity: any) => any);

type EntitiesPropsFactory<
  IdKeyRef extends string,
  EntitiesKey extends string,
  IdsKey extends string,
> = <EntityType extends { [P in IdKey]: PropertyKey }, IdKey extends string = 'id'>(config?: {
  initialValue?: EntityType[];
  idKey?: IdKey;
}) => {
  props: {
    [K in EntitiesKey | IdsKey]: K extends EntitiesKey
      ? Record<EntityType[IdKey], EntityType>
      : K extends IdsKey
        ? EntityType[IdKey][]
        : never;
  };
  config: { [K in IdKeyRef]: IdKey };
};

/**
 * Create the ref and the props factory of an entities feature
 *
 * @example
 * const { todosEntitiesRef, withTodosEntities } = entitiesPropsFactory('todos');
 */
export function entitiesPropsFactory<
  Feature extends string,
  IdKeyRef extends `idKey${Capitalize<Feature>}`,
  EntitiesKey extends string = Feature extends '' ? `entities` : `${Feature}Entities`,
  IdsKey extends string = Feature extends '' ? `ids` : `${Feature}Ids`,
>(
  feature: Feature,
): {
  [
    K in `${Feature}EntitiesRef` | `with${Capitalize<Feature>}Entities`
  ]: K extends `${Feature}EntitiesRef`
    ? EntitiesRef<
        Feature extends '' ? 'entities' : `${Feature}Entities`,
        Feature extends '' ? 'ids' : `${Feature}Ids`,
        Feature extends '' ? 'idKey' : IdKeyRef
      >
    : K extends `with${Capitalize<Feature>}Entities`
      ? EntitiesPropsFactory<IdKeyRef, EntitiesKey, IdsKey>
      : never;
} {
  const idKeyRef = feature ? `idKey${capitalize(feature)}` : 'idKey';
  const ref = new EntitiesRef({
    entitiesKey: feature ? `${feature}Entities` : 'entities',
    idsKey: feature ? `${feature}Ids` : 'ids',
    idKeyRef,
  });

  function withFeatureEntities(config?: { initialValue?: any[]; idKey?: string }) {
    const idKey = config?.idKey || 'id';
    const { ids, asObject } = buildEntities(config?.initialValue ?? [], idKey);
    return {
      props: { [ref.entitiesKey]: asObject, [ref.idsKey]: ids },
      config: { [idKeyRef]: idKey },
    };
  }

  return {
    [`${feature}EntitiesRef`]: ref,
    [`with${capitalize(feature)}Entities`]: withFeatureEntities,
  } as any;
}

const defaultEntities = entitiesPropsFactory('');
const uiEntities = entitiesPropsFactory('UI');

export const withEntities = defaultEntities.withEntities;
export const defaultEntitiesRef = defaultEntities.EntitiesRef;
export const UIEntitiesRef = uiEntities.UIEntitiesRef;
export const withUIEntities = uiEntities.withUIEntities;

export type DefaultEntitiesRef = typeof defaultEntitiesRef;

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

export function getIdKey<T>(context: ReducerContext, ref: EntitiesRef): T {
  return context.config[ref.idKeyRef];
}

function buildEntities(entities: any[], idKey: string): { ids: any[]; asObject: EntitiesRecord } {
  const asObject: EntitiesRecord = {};
  const ids: any[] = [];
  for (const entity of entities) {
    const id = entity[idKey];
    ids.push(id);
    asObject[id] = entity;
  }
  return { ids, asObject };
}

function findIdsByPredicate(state: any, ref: EntitiesRef, predicate: ItemPredicate<any>): any[] {
  const entities = state[ref.entitiesKey];
  return (state[ref.idsKey] as any[]).filter((id) => predicate(entities[id]));
}

function findEntityByPredicate(state: any, ref: EntitiesRef, predicate: ItemPredicate<any>): any {
  const entities = state[ref.entitiesKey];
  const id = (state[ref.idsKey] as any[]).find((id) => predicate(entities[id]));
  return entities[id];
}

function checkPluck(entity: any, pluck?: Pluck): any {
  if (entity && pluck) {
    return isFunction(pluck) ? pluck(entity) : entity[pluck];
  }
  return entity;
}

function pluckEntity(entities: EntitiesRecord, id: any, pluck?: Pluck): any {
  const entity = entities[id];
  if (isUndefined(entity)) {
    return undefined;
  }
  return pluck ? checkPluck(entity, pluck) : entity;
}

function toModel<Entity>(updater: UpdateFn<Entity>, entity: Entity): Entity {
  if (isFunction(updater)) {
    return updater(entity);
  }
  return { ...entity, ...updater };
}

export function untilEntitiesChanges<T extends EntitiesRecord>(
  key: string,
): MonoTypeOperatorFunction<T> {
  return distinctUntilChanged((prev, current) => prev[key] === current[key]);
}

// ---------------------------------------------------------------------------
// mutations
// ---------------------------------------------------------------------------

/**
 * Add entities
 *
 * @example
 * store.update(addEntities([entity, entity], { prepend: true }))
 */
export function addEntities<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  entities: OrArray<getEntityType<S, Ref>>,
  options: AddEntitiesOptions & BaseEntityOptions<Ref> = {},
): Reducer<S> {
  return (state, ctx) => {
    const { prepend = false, ref = defaultEntitiesRef } = options;
    const { entitiesKey, idsKey } = ref;
    const idKey = getIdKey<string>(ctx, ref);
    const asArray = coerceArray(entities);
    if (!asArray.length) {
      return state;
    }

    if (isDev()) {
      const seen = new Set();
      for (const entity of asArray) {
        const id = entity[idKey];
        if (state[entitiesKey][id]) {
          throw Error(`Entity already exists. ${idKey} ${id}`);
        }
        if (seen.has(id)) {
          throw Error(`Duplicate entity id provided. ${idKey} ${id}`);
        }
        seen.add(id);
      }
    }

    const { ids, asObject } = buildEntities(asArray, idKey);
    ctx.setEvent({ type: 'add', ids });

    return {
      ...state,
      [entitiesKey]: { ...state[entitiesKey], ...asObject },
      [idsKey]: prepend ? [...ids, ...state[idsKey]] : [...state[idsKey], ...ids],
    };
  };
}

/**
 * Add entities, removing the oldest ones beyond `limit`
 *
 * @example
 * store.update(addEntitiesFifo([entity, entity], { limit: 3 }))
 */
export function addEntitiesFifo<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  entities: OrArray<getEntityType<S, Ref>>,
  options: { limit: number } & BaseEntityOptions<Ref>,
): Reducer<S> {
  return (state, ctx) => {
    const { ref = defaultEntitiesRef as unknown as Ref, limit } = options;
    const { entitiesKey, idsKey } = ref;
    const currentIds = state[idsKey];
    let normalizedEntities = coerceArray(entities);
    let newState = state;

    if (normalizedEntities.length > limit) {
      // the new entities beyond the limit are dropped
      normalizedEntities = normalizedEntities.slice(normalizedEntities.length - limit);
    }

    const total = currentIds.length + normalizedEntities.length;
    if (total > limit) {
      // the existing entities beyond the limit are removed
      newState = deleteEntities<S, Ref>(currentIds.slice(0, total - limit), { ref })(state, ctx);
    }

    const { ids, asObject } = buildEntities(normalizedEntities, getIdKey(ctx, ref));
    ctx.setEvent({ type: 'add', ids });

    return {
      ...state,
      [entitiesKey]: { ...newState[entitiesKey], ...asObject },
      [idsKey]: [...newState[idsKey], ...ids],
    };
  };
}

/**
 * Replace all the entities
 *
 * @example
 * store.update(setEntities([entity, entity]))
 */
export function setEntities<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(entities: getEntityType<S, Ref>[], options: BaseEntityOptions<Ref> = {}): Reducer<S> {
  return (state, ctx) => {
    const { ref = defaultEntitiesRef } = options;
    const { ids, asObject } = buildEntities(entities, getIdKey(ctx, ref));
    ctx.setEvent({ type: 'set', ids });
    return { ...state, [ref.entitiesKey]: asObject, [ref.idsKey]: ids };
  };
}

export function setEntitiesMap<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(entities: Record<any, getEntityType<S, Ref>>, options: BaseEntityOptions<Ref> = {}): Reducer<S> {
  return setEntities<S, Ref>(Object.values(entities), options);
}

/**
 * Remove entities
 *
 * @example
 * store.update(deleteEntities([1, 2, 3]))
 */
export function deleteEntities<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(ids: OrArray<getIdType<S, Ref>>, options: BaseEntityOptions<Ref> = {}): Reducer<S> {
  return (state, ctx) => {
    const { idsKey, entitiesKey } = options.ref ?? defaultEntitiesRef;
    const idsToRemove = coerceArray(ids);
    const newEntities = { ...state[entitiesKey] };
    const newIds = (state[idsKey] as any[]).filter((id) => !idsToRemove.includes(id));
    for (const id of idsToRemove) {
      Reflect.deleteProperty(newEntities, id);
    }
    ctx.setEvent({ type: 'delete', ids: idsToRemove });
    return { ...state, [entitiesKey]: newEntities, [idsKey]: newIds };
  };
}

/**
 * Remove the entities matching a predicate
 *
 * @example
 * store.update(deleteEntitiesByPredicate(entity => entity.count === 0))
 */
export function deleteEntitiesByPredicate<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  predicate: ItemPredicate<getEntityType<S, Ref>>,
  options: BaseEntityOptions<Ref> = {},
): Reducer<S> {
  return (state, ctx) => {
    const ids = findIdsByPredicate(state, options.ref ?? defaultEntitiesRef, predicate);
    return ids.length ? deleteEntities<S, Ref>(ids, options)(state, ctx) : state;
  };
}

/**
 * Remove all the entities
 */
export function deleteAllEntities<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(options: BaseEntityOptions<Ref> = {}): Reducer<S> {
  return (state, ctx) => {
    const { idsKey, entitiesKey } = options.ref ?? defaultEntitiesRef;
    ctx.setEvent({ type: 'delete', ids: [] });
    return { ...state, [entitiesKey]: {}, [idsKey]: [] };
  };
}

/**
 * Update entities
 *
 * @example
 * store.update(updateEntities([1, 2], { done: true }))
 * store.update(updateEntities(1, entity => ({ ...entity, count: entity.count + 1 })))
 */
export function updateEntities<
  S extends EntitiesState<Ref>,
  U extends UpdateFn<getEntityType<S, Ref>>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(ids: OrArray<getIdType<S, Ref>>, updater: U, options: BaseEntityOptions<Ref> = {}): Reducer<S> {
  return (state, ctx) => {
    const coerceIds = coerceArray(ids);
    if (!coerceIds.length) {
      return state;
    }
    const { entitiesKey } = options.ref ?? defaultEntitiesRef;
    const entities = state[entitiesKey];
    const updatedEntities: EntitiesRecord = {};
    for (const id of coerceIds) {
      if (Reflect.has(entities, id)) {
        updatedEntities[id] = toModel(updater, entities[id]);
      }
    }
    ctx.setEvent({ type: 'update', ids: coerceIds });
    return { ...state, [entitiesKey]: { ...entities, ...updatedEntities } };
  };
}

/**
 * Update the entities matching a predicate
 */
export function updateEntitiesByPredicate<
  S extends EntitiesState<Ref>,
  U extends UpdateFn<getEntityType<S, Ref>>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  predicate: ItemPredicate<getEntityType<S, Ref>>,
  updater: U,
  options: BaseEntityOptions<Ref> = {},
): Reducer<S> {
  return (state, ctx) => {
    const ids = findIdsByPredicate(state, options.ref ?? defaultEntitiesRef, predicate);
    return ids.length ? updateEntities<S, U, Ref>(ids, updater, options)(state, ctx) : state;
  };
}

/**
 * Update all the entities
 */
export function updateAllEntities<
  S extends EntitiesState<Ref>,
  U extends UpdateFn<getEntityType<S, Ref>>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(updater: U, options: BaseEntityOptions<Ref> = {}): Reducer<S> {
  return (state, ctx) => {
    const { idsKey } = options.ref ?? defaultEntitiesRef;
    return updateEntities<S, U, Ref>(state[idsKey], updater, options)(state, ctx);
  };
}

type CreateFn<Entity, ID> = (id: ID) => Entity;

/**
 * Update the entities that exist, create with `creator` the others
 */
export function upsertEntitiesById<
  S extends EntitiesState<Ref>,
  U extends UpdateFn<EntityType>,
  C extends CreateFn<EntityType, getIdType<S, Ref>>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
  EntityType = getEntityType<S, Ref>,
>(
  ids: OrArray<getIdType<S, Ref>>,
  {
    updater,
    creator,
    ...options
  }: {
    updater: U;
    creator: C;
    mergeUpdaterWithCreator?: boolean;
  } & AddEntitiesOptions &
    BaseEntityOptions<Ref>,
): Reducer<S> {
  return (state, ctx) => {
    const asArray = coerceArray(ids);
    if (!asArray.length) {
      return state;
    }
    const { entitiesKey } = options.ref ?? defaultEntitiesRef;
    const updatedEntitiesIds: any[] = [];
    const newEntities: any[] = [];

    for (const id of asArray) {
      if (Reflect.has(state[entitiesKey], id)) {
        updatedEntitiesIds.push(id);
      } else {
        let newEntity = creator(id);
        if (options.mergeUpdaterWithCreator) {
          newEntity = toModel(updater, newEntity);
        }
        newEntities.push(newEntity);
      }
    }

    const newState = updateEntities<S, any, Ref>(updatedEntitiesIds, updater, options)(state, ctx);
    return addEntities<S, Ref>(newEntities, options)(newState, ctx);
  };
}

/**
 * Merge the entities that exist, add the others
 */
export function upsertEntities<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  entities: OrArray<Partial<getEntityType<S, Ref>>>,
  options: AddEntitiesOptions & BaseEntityOptions<Ref> = {},
): Reducer<S> {
  return (state, ctx) => {
    const { prepend = false, ref = defaultEntitiesRef } = options;
    const { entitiesKey, idsKey } = ref;
    const idKey = getIdKey<string>(ctx, ref);
    const entitiesArray = coerceArray(entities);
    if (!entitiesArray.length) {
      return state;
    }

    const asObject: EntitiesRecord = {};
    const ids: any[] = [];
    const updatedEntitiesId: any[] = [];

    for (const entity of entitiesArray) {
      const id = (entity as any)[idKey];
      if (asObject[id]) {
        asObject[id] = { ...asObject[id], ...entity };
      } else if (Reflect.has(state[entitiesKey], id)) {
        asObject[id] = { ...state[entitiesKey][id], ...entity };
        updatedEntitiesId.push(id);
      } else {
        ids.push(id);
        asObject[id] = entity;
      }
    }

    if (ids.length) {
      ctx.setEvent({ type: 'add', ids });
    }
    if (updatedEntitiesId.length) {
      ctx.setEvent({ type: 'update', ids: updatedEntitiesId });
    }

    return {
      ...state,
      ...(ids.length
        ? { [idsKey]: prepend ? [...ids, ...state[idsKey]] : [...state[idsKey], ...ids] }
        : {}),
      [entitiesKey]: { ...state[entitiesKey], ...asObject },
    };
  };
}

/**
 * Change the id of entities
 */
export function updateEntitiesIds<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  oldId: OrArray<getIdType<S, Ref>>,
  newId: OrArray<getIdType<S, Ref>>,
  options: BaseEntityOptions<Ref> = {},
): Reducer<S> {
  return (state, ctx) => {
    const oldIds = coerceArray(oldId);
    const newIds = coerceArray(newId);
    if (oldIds.length !== newIds.length) {
      throw new Error('The number of old and new ids must be equal');
    }
    if (!oldIds.length) {
      return state;
    }

    const ref = options.ref ?? defaultEntitiesRef;
    const idProp = getIdKey<string>(ctx, ref);
    const updatedEntities = { ...state[ref.entitiesKey] };

    for (let i = 0; i < oldIds.length; i++) {
      const oldVal = oldIds[i];
      const newVal = newIds[i];
      if (state[ref.entitiesKey][newVal]) {
        throw new Error(`Updating id "${oldVal}". The new id "${newVal}" already exists`);
      }
      updatedEntities[newVal] = { ...state[ref.entitiesKey][oldVal], [idProp]: newVal };
      Reflect.deleteProperty(updatedEntities, oldVal);
    }

    const updatedStateIds = (state[ref.idsKey] as any[]).map((id) => {
      const index = oldIds.indexOf(id);
      return index > -1 ? newIds[index] : id;
    });

    ctx.setEvent({ type: 'update', ids: newIds });
    return { ...state, [ref.entitiesKey]: updatedEntities, [ref.idsKey]: updatedStateIds };
  };
}

/**
 * Move an entity from an index to another one
 */
export function moveEntity<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(options: { fromIndex: number; toIndex: number } & BaseEntityOptions<Ref>): Reducer<S> {
  return (state) => {
    const { fromIndex, toIndex } = options;
    const { idsKey, entitiesKey } = options.ref ?? defaultEntitiesRef;
    const ids = (state[idsKey] as any[]).slice();
    ids.splice(toIndex < 0 ? ids.length + toIndex : toIndex, 0, ids.splice(fromIndex, 1)[0]);
    return { ...state, [entitiesKey]: { ...state[entitiesKey] }, [idsKey]: ids };
  };
}

// ---------------------------------------------------------------------------
// queries (snapshot)
// ---------------------------------------------------------------------------

export function getAllEntities<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(options: BaseEntityOptions<Ref> = {}): Query<S, getEntityType<S, Ref>[]> {
  const { entitiesKey, idsKey } = options.ref ?? defaultEntitiesRef;
  return (state) => (state[idsKey] as any[]).map((id) => state[entitiesKey][id]);
}

export function getAllEntitiesApply<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
  R = getEntityType<S, Ref>,
>(
  options: {
    mapEntity?(entity: getEntityType<S, Ref>): R;
    filterEntity?(entity: getEntityType<S, Ref>): boolean;
  } & BaseEntityOptions<Ref>,
): Query<S, R[]> {
  const { entitiesKey, idsKey } = options.ref ?? defaultEntitiesRef;
  const filterEntity = options.filterEntity ?? (() => true);
  const mapEntity = options.mapEntity ?? ((e: any) => e);
  return (state) => {
    const result: R[] = [];
    for (const id of state[idsKey]) {
      const entity = state[entitiesKey][id];
      if (filterEntity(entity)) {
        result.push(mapEntity(entity));
      }
    }
    return result;
  };
}

export function getEntity<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  id: getIdType<S, Ref>,
  options: BaseEntityOptions<Ref> = {},
): Query<S, getEntityType<S, Ref> | undefined> {
  const { entitiesKey } = options.ref ?? defaultEntitiesRef;
  return (state) => state[entitiesKey][id];
}

export function getEntityByPredicate<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  predicate: ItemPredicate<getEntityType<S, Ref>>,
  options: BaseEntityOptions<Ref> = {},
): Query<S, getEntityType<S, Ref> | undefined> {
  return (state) => findEntityByPredicate(state, options.ref ?? defaultEntitiesRef, predicate);
}

export function hasEntity<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(id: getIdType<S, Ref>, options: BaseEntityOptions<Ref> = {}): Query<S, boolean> {
  const { entitiesKey } = options.ref ?? defaultEntitiesRef;
  return (state) => Reflect.has(state[entitiesKey], id);
}

export function getEntitiesIds<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(options: BaseEntityOptions<Ref> = {}): Query<S, getIdType<S, Ref>[]> {
  const { idsKey } = options.ref ?? defaultEntitiesRef;
  return (state) => state[idsKey];
}

export function getEntitiesCount<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(options: BaseEntityOptions<Ref> = {}): Query<S, number> {
  const { idsKey } = options.ref ?? defaultEntitiesRef;
  return (state) => state[idsKey].length;
}

export function getEntitiesCountByPredicate<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  predicate: ItemPredicate<getEntityType<S, Ref>>,
  options: BaseEntityOptions<Ref> = {},
): Query<S, number> {
  return (state) => findIdsByPredicate(state, options.ref ?? defaultEntitiesRef, predicate).length;
}

// ---------------------------------------------------------------------------
// queries (observable)
// ---------------------------------------------------------------------------

export function selectAllEntities<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(options: BaseEntityOptions<Ref> = {}): OperatorFunction<S, getEntityType<S, Ref>[]> {
  const { entitiesKey, idsKey } = options.ref ?? defaultEntitiesRef;
  return pipe(
    untilEntitiesChanges(entitiesKey),
    map((state) => (state[idsKey] as any[]).map((id) => state[entitiesKey][id])),
  );
}

export function selectEntities<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  options: BaseEntityOptions<Ref> = {},
): OperatorFunction<S, Record<getIdType<S, Ref>, getEntityType<S, Ref>>> {
  const { entitiesKey } = options.ref ?? defaultEntitiesRef;
  return select((state) => state[entitiesKey]);
}

export function selectAllEntitiesApply<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
  R = getEntityType<S, Ref>,
>(
  options: {
    mapEntity?(entity: getEntityType<S, Ref>): R;
    filterEntity?(entity: getEntityType<S, Ref>): boolean;
  } & BaseEntityOptions<Ref>,
): OperatorFunction<S, R[]> {
  const { entitiesKey } = options.ref ?? defaultEntitiesRef;
  return pipe(untilEntitiesChanges(entitiesKey), map(getAllEntitiesApply<S, Ref, R>(options)));
}

export function selectEntity<
  S extends EntitiesState<Ref>,
  K extends keyof getEntityType<S, Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  id: getIdType<S, Ref>,
  options: { pluck: K } & BaseEntityOptions<Ref>,
): OperatorFunction<S, getEntityType<S, Ref>[K] | undefined>;
export function selectEntity<
  S extends EntitiesState<Ref>,
  R,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  id: getIdType<S, Ref>,
  options: { pluck: (entity: getEntityType<S, Ref>) => R } & BaseEntityOptions<Ref>,
): OperatorFunction<S, R | undefined>;
export function selectEntity<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  id: getIdType<S, Ref>,
  options?: BaseEntityOptions<Ref>,
): OperatorFunction<S, getEntityType<S, Ref> | undefined>;
export function selectEntity(
  id: any,
  options: { pluck?: Pluck } & BaseEntityOptions<any> = {},
): OperatorFunction<any, any> {
  const { entitiesKey } = options.ref ?? defaultEntitiesRef;
  return pipe(
    untilEntitiesChanges(entitiesKey),
    select((state: any) => pluckEntity(state[entitiesKey], id, options.pluck)),
  );
}

interface IdKeyOption {
  idKey?: string;
}

export function selectEntityByPredicate<
  R,
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
  EntityType = getEntityType<S, Ref>,
>(
  predicate: ItemPredicate<getEntityType<S, Ref>>,
  options: { pluck: (entity: EntityType) => R } & BaseEntityOptions<Ref> & IdKeyOption,
): OperatorFunction<S, R | undefined>;
export function selectEntityByPredicate<
  K extends keyof getEntityType<S, Ref>,
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  predicate: ItemPredicate<getEntityType<S, Ref>>,
  options: { pluck: K } & BaseEntityOptions<Ref> & IdKeyOption,
): OperatorFunction<S, getEntityType<S, Ref>[K] | undefined>;
export function selectEntityByPredicate<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  predicate: ItemPredicate<getEntityType<S, Ref>>,
  options?: BaseEntityOptions<Ref> & IdKeyOption,
): OperatorFunction<S, getEntityType<S, Ref> | undefined>;
export function selectEntityByPredicate(
  predicate: ItemPredicate<any>,
  options?: { pluck?: Pluck } & BaseEntityOptions<any> & IdKeyOption,
): OperatorFunction<any, any> {
  const { ref = defaultEntitiesRef, pluck, idKey = 'id' } = options ?? {};
  // as in Elf, the entity is found once by predicate and then followed by id
  let id: any;
  return pipe(
    select((state: any) => {
      if (isUndefined(id)) {
        const entity = findEntityByPredicate(state, ref, predicate);
        id = entity && entity[idKey];
      }
      return state[ref.entitiesKey][id];
    }),
    map((entity) => (entity ? checkPluck(entity, pluck) : undefined)),
    distinctUntilChanged(),
  );
}

export function selectFirst<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(options: BaseEntityOptions<Ref> = {}): OperatorFunction<S, getEntityType<S, Ref> | undefined> {
  const { entitiesKey, idsKey } = options.ref ?? defaultEntitiesRef;
  return select((state) => state[entitiesKey][state[idsKey][0]]);
}

export function selectLast<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(options: BaseEntityOptions<Ref> = {}): OperatorFunction<S, getEntityType<S, Ref> | undefined> {
  const { entitiesKey, idsKey } = options.ref ?? defaultEntitiesRef;
  return select((state) => state[entitiesKey][state[idsKey][state[idsKey].length - 1]]);
}

export function selectMany<
  S extends EntitiesState<Ref>,
  K extends keyof getEntityType<S, Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  ids: Array<getIdType<S, Ref>>,
  options: { pluck: K } & BaseEntityOptions<Ref>,
): OperatorFunction<S, getEntityType<S, Ref>[K][]>;
export function selectMany<
  S extends EntitiesState<Ref>,
  R,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  ids: Array<getIdType<S, Ref>>,
  options: { pluck: (entity: getEntityType<S, Ref>) => R } & BaseEntityOptions<Ref>,
): OperatorFunction<S, R[]>;
export function selectMany<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  ids: Array<getIdType<S, Ref>>,
  options?: BaseEntityOptions<Ref>,
): OperatorFunction<S, getEntityType<S, Ref>[]>;
export function selectMany(
  ids: any[],
  options: { pluck?: Pluck } & BaseEntityOptions<any> = {},
): OperatorFunction<any, any[]> {
  const { entitiesKey } = options.ref ?? defaultEntitiesRef;
  return pipe(
    select((state: any) => state[entitiesKey]),
    map((entities: EntitiesRecord) => {
      const filtered: any[] = [];
      for (const id of ids) {
        const entity = pluckEntity(entities, id, options.pluck);
        if (!isUndefined(entity)) {
          filtered.push(entity);
        }
      }
      return filtered;
    }),
    distinctUntilArrayItemChanged(),
  );
}

export function selectManyByPredicate<
  S extends EntitiesState<Ref>,
  R extends getEntityType<S, Ref>[],
  K extends keyof getEntityType<S, Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  predicate: ItemPredicate<getEntityType<S, Ref>>,
  options?: { pluck?: K | ((entity: getEntityType<S, Ref>) => R) } & BaseEntityOptions<Ref>,
): OperatorFunction<S, getEntityType<S, Ref>[]> {
  const { ref = defaultEntitiesRef, pluck } = (options ?? {}) as {
    ref?: EntitiesRef;
    pluck?: Pluck;
  };
  const { entitiesKey, idsKey } = ref;
  return pipe(
    untilEntitiesChanges<S>(entitiesKey),
    select((state) => {
      const filteredEntities: any[] = [];
      (state[idsKey] as any[]).forEach((id, index) => {
        const entity = state[entitiesKey][id];
        if (predicate(entity, index)) {
          filteredEntities.push(checkPluck(entity, pluck));
        }
      });
      return filteredEntities;
    }),
    distinctUntilArrayItemChanged(),
  );
}

export function selectEntitiesCount<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(options: BaseEntityOptions<Ref> = {}): OperatorFunction<S, number> {
  const { idsKey } = options.ref ?? defaultEntitiesRef;
  return select((state) => state[idsKey].length);
}

export function selectEntitiesCountByPredicate<
  S extends EntitiesState<Ref>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(
  predicate: ItemPredicate<getEntityType<S, Ref>>,
  options: BaseEntityOptions<Ref> = {},
): OperatorFunction<S, number> {
  const ref = options.ref ?? defaultEntitiesRef;
  return pipe(
    untilEntitiesChanges<S>(ref.entitiesKey),
    map((state) => findIdsByPredicate(state, ref, predicate).length),
    distinctUntilChanged(),
  );
}

// ---------------------------------------------------------------------------
// UI entities
// ---------------------------------------------------------------------------

export function unionEntities<
  T extends {
    entities: Record<string, any>[];
    UIEntities: Record<string | number, Record<string, any>>;
  },
>(
  idKey: keyof T['entities'][0] = 'id',
): OperatorFunction<T, Array<T['entities'][0] & T['UIEntities'][0]>> {
  return map((state) =>
    state.entities.map((entity) => ({ ...entity, ...state.UIEntities[entity[idKey as string]] })),
  ) as OperatorFunction<T, Array<T['entities'][0] & T['UIEntities'][0]>>;
}

export function unionEntitiesAsMap<
  T extends {
    entities: Record<string, any>[];
    UIEntities: Record<string | number, Record<string, any>>;
  },
  Idkey extends keyof T['entities'][0] = 'id',
>(
  idKey: Idkey = 'id' as Idkey,
): OperatorFunction<T, Record<T['entities'][0][Idkey], T['entities'][0] & T['UIEntities'][0]>> {
  return map((state) =>
    Object.fromEntries(
      state.entities.map((entity) => [
        entity[idKey as string],
        { ...entity, ...state.UIEntities[entity[idKey as string]] },
      ]),
    ),
  ) as OperatorFunction<T, Record<T['entities'][0][Idkey], T['entities'][0] & T['UIEntities'][0]>>;
}

// ---------------------------------------------------------------------------
// active id(s)
// ---------------------------------------------------------------------------

const activeIdProps = propsFactory('activeId', { initialValue: undefined as any });

export const selectActiveId = activeIdProps.selectActiveId;
export const setActiveId = activeIdProps.setActiveId;
export const withActiveId = activeIdProps.withActiveId;
export const resetActiveId = activeIdProps.resetActiveId;
export const getActiveId = activeIdProps.getActiveId;

export function selectActiveEntity<
  S extends EntitiesState<Ref> & StateOf<typeof withActiveId>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(options: BaseEntityOptions<Ref> = {}): OperatorFunction<S, getEntityType<S, Ref> | undefined> {
  const ref = options.ref ?? defaultEntitiesRef;
  return (source) =>
    source.pipe(
      selectActiveId(),
      switchMap((id) => source.pipe(selectEntity(id, { ref }))),
    );
}

export function getActiveEntity<
  S extends EntitiesState<Ref> & StateOf<typeof withActiveId>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(options: BaseEntityOptions<Ref> = {}): Query<S, getEntityType<S, Ref> | undefined> {
  const { entitiesKey } = options.ref ?? defaultEntitiesRef;
  return (state) => state[entitiesKey][getActiveId(state)];
}

const activeIdsProps = propsArrayFactory('activeIds', { initialValue: [] as any[] });

export const setActiveIds = activeIdsProps.setActiveIds;
export const resetActiveIds = activeIdsProps.resetActiveIds;
export const withActiveIds = activeIdsProps.withActiveIds;
export const selectActiveIds = activeIdsProps.selectActiveIds;
export const toggleActiveIds = activeIdsProps.toggleActiveIds;
export const removeActiveIds = activeIdsProps.removeActiveIds;
export const addActiveIds = activeIdsProps.addActiveIds;
export const getActiveIds = activeIdsProps.getActiveIds;

export function selectActiveEntities<
  S extends EntitiesState<Ref> & StateOf<typeof withActiveIds>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(options: BaseEntityOptions<Ref> = {}): OperatorFunction<S, getEntityType<S, Ref>[]> {
  const ref = options.ref ?? defaultEntitiesRef;
  return (source) =>
    source.pipe(
      selectActiveIds(),
      switchMap((ids) => source.pipe(selectMany(ids, { ref }))),
    );
}

export function getActiveEntities<
  S extends EntitiesState<Ref> & StateOf<typeof withActiveIds>,
  Ref extends EntitiesRef = DefaultEntitiesRef,
>(options: BaseEntityOptions<Ref> = {}): Query<S, getEntityType<S, Ref>[]> {
  const { entitiesKey } = options.ref ?? defaultEntitiesRef;
  return (state) => {
    const result: any[] = [];
    for (const id of getActiveIds(state)) {
      const entity = state[entitiesKey][id];
      if (entity) {
        result.push(entity);
      }
    }
    return result;
  };
}
