import { from, Observable, of, OperatorFunction, pipe, ReplaySubject } from 'rxjs';
import { map, skip, switchMap } from 'rxjs/operators';
import { Store, StoreValue } from './elf-store';

/*
 * The `@ngneat/elf-persist-state` API, on top of the `ng-simple-state/elf` store.
 * The storage keys and the serialization are the same of Elf: what an application
 * has already persisted with Elf is restored after the migration.
 */

export type Async<T> = Promise<T> | Observable<T>;

export interface StateStorage {
  getItem<T extends Record<string, any>>(key: string): Async<T | null | undefined>;
  setItem(key: string, value: Record<string, any>): Async<any>;
  removeItem(key: string): Async<boolean | void>;
}

interface PersistStateOptions<S extends Store> {
  storage: StateStorage;
  source?: (store: S) => Observable<Partial<StoreValue<S>>>;
  preStoreInit?: (value: StoreValue<S>) => Partial<StoreValue<S>>;
  preStorageUpdate?: (storeName: string, state: Partial<StoreValue<S>>) => Partial<StoreValue<S>>;
  key?: string;
  runGuard?(): boolean;
}

/**
 * Restore the store from a storage, then save into it every change of the store
 *
 * @example
 * persistState(todosStore, { key: 'todos', storage: localStorageStrategy });
 */
export function persistState<S extends Store>(
  store: S,
  options: PersistStateOptions<S>,
): { initialized$: Observable<boolean>; unsubscribe(): void } {
  const merged: Required<Omit<PersistStateOptions<S>, 'preStorageUpdate'>> &
    PersistStateOptions<S> = {
    source: (s: S) => s as unknown as Observable<Partial<StoreValue<S>>>,
    preStoreInit: (value: StoreValue<S>) => value,
    runGuard: () => typeof window !== 'undefined',
    ...options,
    key: options.key ?? `${store.name}@store`,
  };

  // server side
  if (!merged.runGuard()) {
    return {
      initialized$: of(false),
      unsubscribe() {
        /* nothing to unsubscribe */
      },
    };
  }

  const { storage } = merged;
  const initialized = new ReplaySubject<boolean>(1);

  const loadFromStorageSubscription = from(storage.getItem(merged.key)).subscribe((value) => {
    if (value) {
      store.update((state: StoreValue<S>) => merged.preStoreInit({ ...state, ...value }));
    }
    initialized.next(true);
    initialized.complete();
  });

  const saveToStorageSubscription = merged
    .source(store)
    .pipe(
      skip(1),
      switchMap((value) => {
        const updatedValue = merged.preStorageUpdate
          ? merged.preStorageUpdate(store.name, value)
          : value;
        return storage.setItem(merged.key, updatedValue);
      }),
    )
    .subscribe();

  return {
    initialized$: initialized.asObservable(),
    unsubscribe() {
      saveToStorageSubscription.unsubscribe();
      loadFromStorageSubscription.unsubscribe();
    },
  };
}

/**
 * The storage is resolved on every access: it can be missing (server side),
 * disabled by the browser, or replaced (e.g. by a test)
 */
function createStorage(kind: 'localStorage' | 'sessionStorage'): StateStorage {
  return {
    getItem<T extends Record<string, any>>(key: string) {
      const v = tryGetStorage(kind)?.getItem(key);
      return of((v ? JSON.parse(v) : null) as T | null);
    },
    setItem(key: string, value: Record<string, any>) {
      const storage = tryGetStorage(kind);
      storage?.setItem(key, JSON.stringify(value));
      return of(!!storage);
    },
    removeItem(key: string) {
      const storage = tryGetStorage(kind);
      storage?.removeItem(key);
      return of(!!storage);
    },
  };
}

/**
 * Accessing the storage throws when it is disabled or denied by a security rule
 */
function tryGetStorage(kind: 'localStorage' | 'sessionStorage'): Storage | undefined {
  try {
    const storage = (globalThis as Record<string, any>)[kind];
    if (typeof storage !== 'undefined') {
      return storage;
    }
  } catch {
    /* not available */
  }
  return undefined;
}

export const localStorageStrategy: StateStorage = createStorage('localStorage');

export const sessionStorageStrategy: StateStorage = createStorage('sessionStorage');

/**
 * Persist the state without some keys
 *
 * @example
 * persistState(store, { storage: localStorageStrategy, source: () => store.pipe(excludeKeys(['loading'])) });
 */
export function excludeKeys<S extends Store, State extends StoreValue<S>>(
  keys: Array<keyof State>,
): OperatorFunction<State, Partial<State>> {
  return pipe(
    map((state: State) =>
      (Object.keys(state) as Array<keyof State>).reduce((toSave, key) => {
        if (!keys.includes(key)) {
          toSave[key] = state[key];
        }
        return toSave;
      }, {} as Partial<State>),
    ),
  );
}
