import { computed, Signal, signal, WritableSignal } from '@angular/core';
import {
  asapScheduler,
  BehaviorSubject,
  firstValueFrom,
  isObservable,
  MonoTypeOperatorFunction,
  Observable,
  OperatorFunction,
  pipe,
  Subject,
} from 'rxjs';
import { debounceTime, distinctUntilChanged, filter, map, take } from 'rxjs/operators';

/*
 * The `@ngneat/elf` API, rewritten on top of an Angular signal, so that an application
 * can move from Elf by changing only the import path.
 */

// ---------------------------------------------------------------------------
// types
// ---------------------------------------------------------------------------

export type OrArray<T> = T[] | T;
export type Query<S, R> = (state: S) => R;
export type NotVoid<R> = R extends void ? never : R;
export type StateOf<S extends (...args: any) => any> = ReturnType<S>['props'];

export type PropsFactory<Props, Config> = {
  props: Props;
  config: Config;
};

export type EmptyConfig = undefined;

export type Merge<State extends Record<Key, any>[], Key extends PropertyKey> = State extends [
  Record<Key, infer V>,
  ...infer Rest extends any[],
]
  ? V & Merge<Rest, Key>
  : unknown;

export interface StoreDef<State = any> {
  name: string;
  state: State;
  config: any;
}

export interface StoreConfig {
  name: string;
}

export interface StoreEvent {
  type: 'add' | 'delete' | 'update' | 'set';
  ids: any[];
}

export type ReducerContext = {
  config: Record<PropertyKey, any>;
  setEvent: (action: StoreEvent) => void;
};

export type Reducer<State> = (state: State, context: ReducerContext) => State;

// ---------------------------------------------------------------------------
// utils
// ---------------------------------------------------------------------------

export function coerceArray<T>(value: T | T[]): T[];
export function coerceArray<T>(value: T | readonly T[]): readonly T[];
export function coerceArray<T>(value: T | T[]): T[] {
  return Array.isArray(value) ? value : [value];
}

export function isFunction(value: any): value is (...args: any[]) => any {
  return typeof value === 'function';
}

export function isUndefined(value: any): value is undefined {
  return value === undefined;
}

export function isString(value: any): value is string {
  return typeof value === 'string';
}

export function capitalize(key: string): string {
  return key.charAt(0).toUpperCase() + key.slice(1);
}

export function isObject(item: any): boolean {
  return typeof item === 'object' && !Array.isArray(item) && item !== null;
}

export function deepFreeze(o: any): any {
  Object.freeze(o);
  const oIsFunction = typeof o === 'function';
  Object.getOwnPropertyNames(o).forEach((prop) => {
    if (
      Object.prototype.hasOwnProperty.call(o, prop) &&
      (oIsFunction ? prop !== 'caller' && prop !== 'callee' && prop !== 'arguments' : true) &&
      o[prop] !== null &&
      (typeof o[prop] === 'object' || typeof o[prop] === 'function') &&
      !Object.isFrozen(o[prop])
    ) {
      deepFreeze(o[prop]);
    }
  });
  return o;
}

// ---------------------------------------------------------------------------
// env
// ---------------------------------------------------------------------------

let devMode = true;

/**
 * Disable the development checks (e.g. the duplicated id check of `addEntities`)
 */
export function enableElfProdMode(): void {
  devMode = false;
}

export function isDev(): boolean {
  return devMode;
}

// ---------------------------------------------------------------------------
// hooks
// ---------------------------------------------------------------------------

interface ElfHooksRegistry {
  preStoreUpdate?: (currentState: any, nextState: any, storeName: string) => any;
  preStateInit?: (initialState: any, storeName: string) => any;
}

const elfHooksRegistry: ElfHooksRegistry = {};

class ElfHooks {
  registerPreStoreUpdate<T>(
    fn: (currentState: any, nextState: any, storeName: string) => NotVoid<T>,
  ): void {
    elfHooksRegistry.preStoreUpdate = fn;
  }

  registerPreStateInit<T>(fn: (initialState: any, storeName: string) => NotVoid<T>): void {
    elfHooksRegistry.preStateInit = fn;
  }
}

/**
 * Global hooks, called for every store
 */
export const elfHooks = new ElfHooks();

// ---------------------------------------------------------------------------
// events
// ---------------------------------------------------------------------------

let pendingEvents: StoreEvent[] = [];

/**
 * @private function don't use
 */
export function _setEvent(e: StoreEvent): void {
  pendingEvents.push(e);
}

function emitEvents(source: Subject<StoreEvent>): void {
  const events = pendingEvents;
  pendingEvents = [];
  events.forEach((e) => source.next(e));
}

// ---------------------------------------------------------------------------
// batch
// ---------------------------------------------------------------------------

let asyncBatchesInProgress = 0;
const batchInProgress = new BehaviorSubject<boolean>(false);
const batchDone$ = batchInProgress.asObservable().pipe(
  filter((inProgress) => !inProgress),
  take(1),
);

/**
 * Run the callback and emit every store updated inside it only once, at the end
 */
export function emitOnce<T>(cb: () => T): T {
  if (!batchInProgress.getValue()) {
    batchInProgress.next(true);
    try {
      return cb();
    } finally {
      if (asyncBatchesInProgress === 0) {
        batchInProgress.next(false);
      }
    }
  }
  return cb();
}

/**
 * Like `emitOnce` for an asynchronous callback (a Promise or an Observable,
 * of which only the first value is awaited)
 */
export async function emitOnceAsync<T>(cb: () => Promise<T> | Observable<T>): Promise<T> {
  asyncBatchesInProgress++;
  if (!batchInProgress.getValue()) {
    batchInProgress.next(true);
  }
  try {
    const result = cb();
    return await (isObservable(result) ? firstValueFrom(result) : result);
  } finally {
    if (--asyncBatchesInProgress === 0) {
      batchInProgress.next(false);
    }
  }
}

// ---------------------------------------------------------------------------
// registry
// ---------------------------------------------------------------------------

const registry = new Map<string, Store<any, any>>();
const registryActions = new Subject<{ type: 'add' | 'remove'; store: Store }>();

/**
 * Emit every time a store is created (`add`) or destroyed (`remove`)
 */
export const registry$: Observable<{ type: 'add' | 'remove'; store: Store }> =
  registryActions.asObservable();

function addStore(store: Store): void {
  registry.set(store.name, store);
  registryActions.next({ type: 'add', store });
}

function removeStore(store: Store): void {
  // a store created later with the same name replaced this one: keep that
  if (registry.get(store.name) === store) {
    registry.delete(store.name);
  }
  registryActions.next({ type: 'remove', store });
}

export function getStore<T extends StoreDef>(name: string): Store<T> | undefined {
  return registry.get(name);
}

export function getRegistry(): Map<string, Store<any, any>> {
  return registry;
}

export function getStoresSnapshot<T extends Record<string, any>>(): T {
  const stores: Record<string, any> = {};
  registry.forEach((store, key) => {
    stores[key] = store.getValue();
  });
  return stores as T;
}

// ---------------------------------------------------------------------------
// store
// ---------------------------------------------------------------------------

export class Store<
  SDef extends StoreDef = any,
  State = SDef['state'],
> extends BehaviorSubject<State> {
  initialState: State;
  state: State;
  /** True while this store waits the end of a batch to emit */
  private batchInProgress = false;
  private readonly events = new Subject<StoreEvent>();
  private readonly context: ReducerContext;
  private readonly stateSig: WritableSignal<State>;
  private readonly stateSigRo: Signal<State>;

  /**
   * Emit the entities events (`add`, `update`, `delete`, `set`) of every update
   */
  events$: Observable<StoreEvent> = this.events.asObservable();

  constructor(private readonly storeDef: SDef) {
    const initialState: State = elfHooksRegistry.preStateInit
      ? elfHooksRegistry.preStateInit(storeDef.state, storeDef.name)
      : storeDef.state;
    super(initialState);
    this.state = initialState;
    this.initialState = initialState;
    this.stateSig = signal<State>(initialState);
    this.stateSigRo = this.stateSig.asReadonly();
    this.context = {
      config: this.getConfig(),
      setEvent: (action: StoreEvent) => _setEvent(action),
    };
    addStore(this);
  }

  get name(): StoreDef['name'] {
    return this.storeDef.name;
  }

  /**
   * The state as an Angular signal (`ng-simple-state` extension, not part of Elf)
   */
  get signal(): Signal<State> {
    return this.stateSigRo;
  }

  /**
   * Select a slice of the state as an Angular signal
   * (`ng-simple-state` extension, not part of Elf)
   * @param selectFn State selector
   * @param equal Equality function, defaults to `Object.is`
   */
  selectSignal<R>(selectFn: Query<State, R>, equal?: (a: R, b: R) => boolean): Signal<R> {
    return computed(() => selectFn(this.stateSig()), { equal });
  }

  getConfig<Config extends Record<any, any>>(): Config {
    return this.storeDef.config;
  }

  query<R>(selector: Query<State, R>): R {
    return selector(this.getValue());
  }

  update(...reducers: Array<Reducer<State>>): void {
    const currentState = this.getValue();
    let nextState = reducers.reduce((value, reducer) => reducer(value, this.context), currentState);

    if (elfHooksRegistry.preStoreUpdate) {
      nextState = elfHooksRegistry.preStoreUpdate(currentState, nextState, this.name);
    }

    if (nextState === currentState) {
      return;
    }

    this.state = nextState;
    this.stateSig.set(nextState);

    if (batchInProgress.getValue()) {
      if (!this.batchInProgress) {
        this.batchInProgress = true;
        batchDone$.subscribe(() => {
          this.batchInProgress = false;
          super.next(this.state);
          emitEvents(this.events);
        });
      }
    } else {
      super.next(this.state);
      emitEvents(this.events);
    }
  }

  override getValue(): State {
    return this.state;
  }

  reset(): void {
    this.update(() => this.initialState);
  }

  combine<O extends Record<string, Observable<any>>>(
    observables: O,
  ): Observable<{ [P in keyof O]: O[P] extends Observable<infer R> ? R : never }> {
    let hasChange = true;
    const buffer: Record<string, any> = {};

    return new Observable((observer) => {
      for (const [key, query] of Object.entries(observables)) {
        observer.add(
          query.subscribe((value) => {
            buffer[key] = value;
            hasChange = true;
          }),
        );
      }

      return this.subscribe({
        next() {
          if (hasChange) {
            observer.next({ ...buffer } as any);
            hasChange = false;
          }
        },
        error(e) {
          observer.error(e);
        },
        complete() {
          observer.complete();
        },
      });
    });
  }

  destroy(): void {
    removeStore(this);
    this.reset();
  }

  override next(value: State): void {
    this.update(() => value);
  }

  override error(): void {
    /* a store never errors */
  }

  override complete(): void {
    /* a store never completes */
  }
}

export type StoreValue<T extends Store> = ReturnType<T['getValue']>;

// ---------------------------------------------------------------------------
// state
// ---------------------------------------------------------------------------

export function createState<S extends PropsFactory<any, any>[]>(
  ...propsFactories: S
): { state: Merge<S, 'props'>; config: Merge<S, 'config'> } {
  const result = { config: {}, state: {} } as {
    state: Merge<S, 'props'>;
    config: Merge<S, 'config'>;
  };
  for (const { config, props } of propsFactories) {
    Object.assign(result.config as object, config);
    Object.assign(result.state as object, props);
  }
  return result;
}

export function createStore<S extends [PropsFactory<any, any>, ...PropsFactory<any, any>[]]>(
  storeConfig: StoreConfig,
  ...propsFactories: S
): Store<{ name: string; state: Merge<S, 'props'>; config: Merge<S, 'config'> }> {
  const { state, config } = createState(...propsFactories);
  return new Store({ name: storeConfig.name, state, config });
}

export function withProps<T>(props: T): PropsFactory<T, EmptyConfig> {
  return { props, config: undefined };
}

// ---------------------------------------------------------------------------
// mutations
// ---------------------------------------------------------------------------

/**
 * Update a root property of the state
 *
 * @example
 * store.update(setProp('count', count => count + 1))
 */
export function setProp<S extends Record<string, any>, K extends keyof S>(
  key: K,
  value: S[K] | ((current: S[K]) => S[K]),
): Reducer<S> {
  return (state) => ({
    ...state,
    [key]: isFunction(value) ? value(state[key]) : value,
  });
}

/**
 * Update root properties of the state
 *
 * @example
 * store.update(setProps({ count: 1, bar: 'baz' }))
 */
export function setProps<S extends Record<string, any>, V extends Partial<S>>(
  props: V | ((state: S) => V),
): Reducer<S> {
  return (state) => ({
    ...state,
    ...(isFunction(props) ? props(state) : props),
  });
}

// ---------------------------------------------------------------------------
// operators
// ---------------------------------------------------------------------------

export function select<T, R>(mapFn: (state: T) => R): OperatorFunction<T, R> {
  return pipe(map(mapFn), distinctUntilChanged());
}

export function head<T extends any[], Item = T extends (infer I)[] ? I : never>(): OperatorFunction<
  T,
  Item
> {
  return map((arr) => arr[0]);
}

export function distinctUntilArrayItemChanged<T>(): MonoTypeOperatorFunction<T[]> {
  return distinctUntilChanged((prev, current) => {
    if (prev === current) {
      return true;
    }
    if (prev.length !== current.length) {
      return false;
    }
    return !current.some((item, i) => prev[i] !== item);
  });
}

export const asap = <T>(): MonoTypeOperatorFunction<T> => debounceTime<T>(0, asapScheduler);

export function filterNil<T>(): OperatorFunction<T, NonNullable<T>> {
  return filter((value): value is NonNullable<T> => value !== null && value !== undefined);
}

// ---------------------------------------------------------------------------
// props factories
// ---------------------------------------------------------------------------

type PropsFactoryResult<T, K extends string, Props extends { [Key in K]: T }, Config> = {
  [
    P in
      | `with${Capitalize<K>}`
      | `update${Capitalize<K>}`
      | `set${Capitalize<K>}InitialValue`
      | `set${Capitalize<K>}`
      | `reset${Capitalize<K>}`
      | `select${Capitalize<K>}`
      | `get${Capitalize<K>}`
  ]: P extends `get${Capitalize<K>}`
    ? <S extends Props>(state: S) => T
    : P extends `select${Capitalize<K>}`
      ? <S extends Props>() => OperatorFunction<S, T>
      : P extends `reset${Capitalize<K>}`
        ? <S extends Props>() => Reducer<S>
        : P extends `set${Capitalize<K>}InitialValue`
          ? (value: T) => void
          : P extends `set${Capitalize<K>}`
            ? <S extends Props>(value: T | ((state: S) => T)) => Reducer<S>
            : P extends `update${Capitalize<K>}`
              ? <S extends Props>(value: Partial<T> | ((state: S) => Partial<T>)) => Reducer<S>
              : P extends `with${Capitalize<K>}`
                ? (initialValue?: T) => PropsFactory<Props, Config>
                : any;
};

/**
 * Create the functions to manage a property of the state
 *
 * @example
 * const { withAuth, selectAuth, setAuth, updateAuth, resetAuth, getAuth } =
 *   propsFactory('auth', { initialValue: { token: '' } });
 */
export function propsFactory<
  T,
  K extends string,
  Props extends { [Key in K]: T },
  Config = EmptyConfig,
>(
  key: K,
  { initialValue: propsFactoryInitialValue, config }: { initialValue: T; config?: Config },
): PropsFactoryResult<T, K, Props, Config> {
  let initialValue = propsFactoryInitialValue;
  const normalizedKey = capitalize(key);

  return {
    [`with${normalizedKey}`](value: T = initialValue) {
      return { props: { [key]: value }, config };
    },
    [`set${normalizedKey}InitialValue`](value: T) {
      initialValue = value;
    },
    [`set${normalizedKey}`](value: any) {
      return (state: any) => {
        const newVal = isFunction(value) ? value(state) : value;
        if (newVal === state[key]) {
          return state;
        }
        return { ...state, [key]: newVal };
      };
    },
    [`update${normalizedKey}`](value: any) {
      return (state: any) => {
        const newVal = isFunction(value) ? value(state) : value;
        if (newVal === state[key]) {
          return state;
        }
        return {
          ...state,
          [key]: isObject(newVal) ? { ...state[key], ...newVal } : newVal,
        };
      };
    },
    [`reset${normalizedKey}`]() {
      return (state: any) => ({ ...state, [key]: initialValue });
    },
    [`select${normalizedKey}`]() {
      return select((state: any) => state[key]);
    },
    [`get${normalizedKey}`](state: any) {
      return state[key];
    },
  } as PropsFactoryResult<T, K, Props, Config>;
}

type PropsArrayFactoryResult<T extends any[], K extends string, Props extends { [Key in K]: T }> = {
  [
    P in
      | `update${Capitalize<K>}`
      | `remove${Capitalize<K>}`
      | `add${Capitalize<K>}`
      | `in${Capitalize<K>}`
      | `toggle${Capitalize<K>}`
  ]: P extends `toggle${Capitalize<K>}`
    ? <S extends Props>(value: OrArray<T[0]>) => Reducer<S>
    : P extends `add${Capitalize<K>}`
      ? <S extends Props>(value: OrArray<T[0]>) => Reducer<S>
      : P extends `remove${Capitalize<K>}`
        ? <S extends Props>(value: OrArray<T[0]>) => Reducer<S>
        : P extends `update${Capitalize<K>}`
          ? <S extends Props>(item: T[0], newItem: T[0]) => Reducer<S>
          : P extends `in${Capitalize<K>}`
            ? (value: T[0]) => <S extends Props>(state: S) => boolean
            : never;
};

/**
 * Like `propsFactory`, for a property holding an array of primitives
 */
export function propsArrayFactory<
  T extends any[],
  K extends string,
  Props extends { [Key in K]: T },
  Config = EmptyConfig,
>(
  key: K,
  options: { initialValue: T; config?: Config },
): Omit<PropsFactoryResult<T, K, Props, Config>, `update${Capitalize<K>}`> &
  PropsArrayFactoryResult<T, K, Props> {
  const normalizedKey = capitalize(key);
  const base = propsFactory<T, K, Props, Config>(key, options);

  return {
    ...base,
    [`add${normalizedKey}`](items: OrArray<T[0]>) {
      return (state: any) => ({ ...state, [key]: [...state[key], ...coerceArray(items)] });
    },
    [`remove${normalizedKey}`](items: OrArray<T[0]>) {
      return (state: any) => {
        const toRemove = coerceArray(items);
        return {
          ...state,
          [key]: (state[key] as T).filter((current) => !toRemove.includes(current)),
        };
      };
    },
    [`toggle${normalizedKey}`](items: OrArray<T[0]>) {
      return (state: any) => {
        const result = [...state[key]];
        coerceArray(items).forEach((item) => {
          const i = result.indexOf(item);
          if (i > -1) {
            result.splice(i, 1);
          } else {
            result.push(item);
          }
        });
        return { ...state, [key]: result };
      };
    },
    [`update${normalizedKey}`](item: T[0], newItem: T[0]) {
      return (state: any) => ({
        ...state,
        [key]: (state[key] as T).map((current) => (current === item ? newItem : current)),
      });
    },
    [`in${normalizedKey}`](item: T[0]) {
      return (state: any) => (state[key] as T).includes(item);
    },
  } as any;
}
