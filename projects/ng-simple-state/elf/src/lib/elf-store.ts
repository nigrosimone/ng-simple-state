import { DestroyRef, inject, Injectable, Signal } from '@angular/core';
import {
  NgSimpleStateBaseSignalStore,
  NgSimpleStateConfig,
  NgSimpleStateStoreConfig,
} from 'ng-simple-state';
import { BehaviorSubject, firstValueFrom, isObservable, Observable, Subject } from 'rxjs';
import {
  createState,
  Merge,
  NotVoid,
  PropsFactory,
  Query,
  Reducer,
  ReducerContext,
  StoreDef,
  StoreEvent,
} from './elf-core';

/*
 * The Elf store, wired on `ng-simple-state`.
 *
 * Every Elf store is a `NgSimpleStateBaseSignalStore`: the state is its signal, and
 * Redux DevTools, persistence, plugins, comparator and the dev mode deep freeze come
 * from `provideNgSimpleState()` (or from the store config). The Elf `Store` is the
 * facade that keeps the Elf API: `update()` runs the reducers and hands the result to
 * `replaceState()`, the Observable side emits every committed state.
 */

/**
 * The config of `createStore()`: the Elf store name, plus any `ng-simple-state` store option
 */
export interface StoreConfig extends NgSimpleStateConfig {
  name: string;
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
// batch
// ---------------------------------------------------------------------------

/**
 * The signals of `ng-simple-state` already notify once per batch of changes:
 * a batch only holds back the Observable side of the stores.
 */
let batchDepth = 0;
const storesToFlush = new Set<Store>();

function flushBatch(): void {
  if (batchDepth === 0) {
    const stores = [...storesToFlush];
    storesToFlush.clear();
    stores.forEach((store) => store['emit']());
  }
}

/**
 * Run the callback and emit every store updated inside it only once, at the end
 */
export function emitOnce<T>(cb: () => T): T {
  batchDepth++;
  try {
    return cb();
  } finally {
    batchDepth--;
    flushBatch();
  }
}

/**
 * Like `emitOnce` for an asynchronous callback (a Promise or an Observable,
 * of which only the first value is awaited)
 */
export async function emitOnceAsync<T>(cb: () => Promise<T> | Observable<T>): Promise<T> {
  batchDepth++;
  try {
    const result = cb();
    return await (isObservable(result) ? firstValueFrom(result) : result);
  } finally {
    batchDepth--;
    flushBatch();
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
  if (registry.get(store.name) !== store) {
    return;
  }
  registry.delete(store.name);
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
// ng-simple-state store
// ---------------------------------------------------------------------------

/** The definition of the store being built: read by its constructor, synchronously */
let pendingStore: { config: NgSimpleStateStoreConfig; initialState: any } | undefined;

/**
 * The `ng-simple-state` store behind an Elf store
 */
@Injectable()
class ElfNgSimpleStateStore<S extends object> extends NgSimpleStateBaseSignalStore<S> {
  /** @internal called after every committed change, whatever its origin */
  _onChange?: () => void;

  protected storeConfig(): NgSimpleStateStoreConfig<S> {
    return (pendingStore as { config: NgSimpleStateStoreConfig<S> }).config;
  }

  protected initialState(): S {
    return (pendingStore as { initialState: S }).initialState;
  }

  override setState(stateFnOrNewState: any, actionName?: string): boolean {
    return this.changed(super.setState(stateFnOrNewState, actionName));
  }

  override replaceState(stateFnOrReplaceState: any, actionName?: string): boolean {
    return this.changed(super.replaceState(stateFnOrReplaceState, actionName));
  }

  /** Redux DevTools time travel */
  protected override _applyDevToolState(state: S): void {
    super._applyDevToolState(state);
    this._onChange?.();
  }

  private changed(changed: boolean): boolean {
    if (changed) {
      this._onChange?.();
    }
    return changed;
  }
}

// ---------------------------------------------------------------------------
// Elf store
// ---------------------------------------------------------------------------

export class Store<
  SDef extends StoreDef = any,
  State = SDef['state'],
> extends BehaviorSubject<State> {
  /** The state the store was created with, restored by `reset()` */
  readonly initialState: State;
  private readonly ngSimpleStateStore: ElfNgSimpleStateStore<State & object>;
  private readonly events = new Subject<StoreEvent>();
  private pendingEvents: StoreEvent[] = [];
  private readonly context: ReducerContext;

  /**
   * Emit the entities events (`add`, `update`, `delete`, `set`) of every update
   */
  events$: Observable<StoreEvent> = this.events.asObservable();

  /**
   * Must be called in an injection context: the store lives as long as its injector.
   * @param storeDef the store definition
   * @param ngSimpleStateConfig the `ng-simple-state` options of this store
   */
  constructor(
    private readonly storeDef: SDef,
    ngSimpleStateConfig: NgSimpleStateConfig = {},
  ) {
    const initialState: State = elfHooksRegistry.preStateInit
      ? elfHooksRegistry.preStateInit(storeDef.state, storeDef.name)
      : storeDef.state;
    const ngSimpleStateStore = createNgSimpleStateStore<State & object>(
      { ...ngSimpleStateConfig, storeName: storeDef.name },
      initialState as State & object,
    );
    // the first state can be the persisted one (`persistentStorage`)
    super(ngSimpleStateStore.getCurrentState() as State);

    this.initialState = initialState;
    this.ngSimpleStateStore = ngSimpleStateStore;
    this.context = {
      config: storeDef.config,
      setEvent: (action: StoreEvent) => this.pendingEvents.push(action),
    };
    ngSimpleStateStore._onChange = () => {
      if (batchDepth > 0) {
        storesToFlush.add(this);
      } else {
        this.emit();
      }
    };

    addStore(this);
    inject(DestroyRef).onDestroy(() => removeStore(this));
  }

  get name(): StoreDef['name'] {
    return this.storeDef.name;
  }

  /**
   * The current state
   */
  get state(): State {
    return this.getValue();
  }

  /**
   * The `ng-simple-state` store behind this store (extension, not part of Elf):
   * effects, linked signals, `produce`, undo/redo...
   */
  get ngSimpleState(): NgSimpleStateBaseSignalStore<State & object> {
    return this.ngSimpleStateStore;
  }

  /**
   * The state as an Angular signal (extension, not part of Elf)
   */
  get signal(): Signal<State> {
    return this.ngSimpleStateStore.state;
  }

  /**
   * Select a slice of the state as an Angular signal (extension, not part of Elf)
   * @param selectFn State selector
   * @param equal Equality function, defaults to `===`
   */
  selectSignal<R>(selectFn: Query<State, R>, equal?: (a: R, b: R) => boolean): Signal<R> {
    return this.ngSimpleStateStore.selectState(selectFn as Query<State & object, R>, equal);
  }

  getConfig<Config extends Record<any, any>>(): Config {
    return this.storeDef.config;
  }

  query<R>(selector: Query<State, R>): R {
    return selector(this.getValue());
  }

  /**
   * Run the reducers and commit the result with `replaceState`
   */
  update(...reducers: Array<Reducer<State>>): void {
    const currentState = this.getValue();
    let nextState = reducers.reduce((value, reducer) => reducer(value, this.context), currentState);
    if (elfHooksRegistry.preStoreUpdate) {
      nextState = elfHooksRegistry.preStoreUpdate(currentState, nextState, this.name);
    }
    if (!this.ngSimpleStateStore.replaceState(nextState as State & object, 'update')) {
      // nothing committed (same state, or vetoed by a plugin): nothing happened
      this.pendingEvents = [];
    }
  }

  override getValue(): State {
    return this.ngSimpleStateStore.getCurrentState() as State;
  }

  reset(): void {
    this.ngSimpleStateStore.restartState();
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

  /** Emit the committed state, then the events of the updates that produced it */
  private emit(): void {
    super.next(this.getValue());
    const events = this.pendingEvents;
    this.pendingEvents = [];
    events.forEach((event) => this.events.next(event));
  }
}

export type StoreValue<T extends Store> = ReturnType<T['getValue']>;

function createNgSimpleStateStore<S extends object>(
  config: NgSimpleStateStoreConfig<S>,
  initialState: S,
): ElfNgSimpleStateStore<S> {
  pendingStore = { config, initialState };
  try {
    return new ElfNgSimpleStateStore<S>();
  } catch (error) {
    if (String(error).includes('NG0203')) {
      throw new Error(
        `ng-simple-state/elf: createStore({ name: '${config.storeName}' }) must be called in an ` +
          'injection context, e.g. as a field of an @Injectable repository.',
        { cause: error },
      );
    }
    throw error;
  } finally {
    pendingStore = undefined;
  }
}

/**
 * Create an Elf store, as a `ng-simple-state` store. Must be called in an injection context.
 *
 * @example
 * @Injectable({ providedIn: 'root' })
 * export class TodosRepository {
 *   private store = createStore({ name: 'todos' }, withEntities<Todo>());
 * }
 */
export function createStore<S extends [PropsFactory<any, any>, ...PropsFactory<any, any>[]]>(
  storeConfig: StoreConfig,
  ...propsFactories: S
): Store<{ name: string; state: Merge<S, 'props'>; config: Merge<S, 'config'> }> {
  const { name, ...ngSimpleStateConfig } = storeConfig;
  const { state, config } = createState(...propsFactories);
  return new Store({ name, state, config }, ngSimpleStateConfig);
}
