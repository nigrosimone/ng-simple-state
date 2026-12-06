import { inject, Injector, NgZone } from '@angular/core';
import { NgSimpleStateDevTool } from 'ng-simple-state';
import { Observable, Subject, Subscription } from 'rxjs';
import { getRegistry, registry$, Store } from './elf-core';

/*
 * The `@ngneat/elf-devtools` API, on top of the `ng-simple-state` Redux DevTools integration:
 * the Elf stores and the `ng-simple-state` stores of an application can be inspected,
 * and time travelled, in the same Redux DevTools panel.
 */

type Action = { type: string } & Record<string, any>;

export interface DevtoolsOptions {
  /**
   * Ignored: the history size is the one of `NgSimpleStateDevTool`
   */
  maxAge?: number;
  /**
   * Ignored: the instance is the one of `NgSimpleStateDevTool`
   */
  name?: string;
  /** Called after the DevTools applied a state to a store (time travel) */
  postTimelineUpdate?: () => void;
  /** Called before a store update is sent to the DevTools */
  preAction?: () => void;
  /** Actions to log into the DevTools */
  actionsDispatcher?: Observable<Action>;
  /** Log the stack trace of every store added/removed */
  logTrace?: boolean;
  /**
   * The injector of the application (`ng-simple-state` extension, not part of Elf).
   * Not needed when `devTools()` is called in an injection context.
   * With it, the Elf stores share the DevTools instance of the `ng-simple-state` stores.
   */
  injector?: Injector;
}

const EXTERNAL_EVENTS_STORE = 'elf';

const externalEvents$ = new Subject<Action>();

/**
 * Log an action into the DevTools
 */
export function send(action: Action): void {
  externalEvents$.next(action);
}

/**
 * Return the `NgSimpleStateDevTool` of the application, or a standalone one when
 * `devTools()` is called outside Angular (e.g. in `main.ts` before the bootstrap).
 */
function resolveDevTool(injector?: Injector): NgSimpleStateDevTool {
  if (injector) {
    return injector.get(NgSimpleStateDevTool);
  }
  try {
    return inject(NgSimpleStateDevTool);
  } catch {
    // not in an injection context
  }
  return Injector.create({
    name: 'ng-simple-state/elf devtools',
    providers: [
      // the DevTools listener only needs to run outside the Angular zone,
      // which a zoneless application (or no application at all) doesn't have
      { provide: NgZone, useValue: { runOutsideAngular: <T>(fn: () => T): T => fn() } },
      { provide: NgSimpleStateDevTool, useFactory: () => new NgSimpleStateDevTool(), deps: [] },
    ],
  }).get(NgSimpleStateDevTool);
}

/**
 * Connect the Elf stores to the Redux DevTools browser extension
 *
 * @example
 * // main.ts
 * devTools();
 *
 * @example
 * // app.config.ts, sharing the DevTools of the ng-simple-state stores
 * provideAppInitializer(() => { devTools(); })
 */
export function devTools(options: DevtoolsOptions = {}): { unsubscribe(): void } | undefined {
  const devTool = resolveDevTool(options.injector);
  if (!devTool.isActive()) {
    // no Redux DevTools extension (or server side)
    return undefined;
  }

  const subscriptions = new Map<string, Subscription>();

  const addStore = (store: Store): void => {
    const name = store.name;
    subscriptions.get(name)?.unsubscribe();

    devTool.registerStore(name, {
      applyState: (state: unknown) => {
        // `NgSimpleStateDevTool` is time travelling: this update is not sent back
        store.update(() => state);
        options.postTimelineUpdate?.();
      },
      getInitialState: () => store.initialState,
    });

    let prevState = store.getValue();
    devTool.send(name, '@Init', prevState);

    const subscription = new Subscription();
    let first = true;
    subscription.add(
      store.subscribe((state) => {
        if (first) {
          // the BehaviorSubject replays the current state
          first = false;
          return;
        }
        if (!devTool.timeTraveling) {
          options.preAction?.();
          devTool.send(name, 'Update', state, prevState);
        }
        prevState = state;
      }),
    );
    subscription.add(() => devTool.unregisterStore(name));
    subscriptions.set(name, subscription);
  };

  // the stores created before `devTools()` (e.g. at module level) are connected too
  getRegistry().forEach(addStore);

  const registrySubscription = registry$.subscribe(({ store, type }) => {
    if (options.logTrace) {
      console.groupCollapsed(`[${store.name}] - ${type}`);
      console.trace();
      console.groupEnd();
    }
    if (type === 'add') {
      addStore(store);
    } else {
      subscriptions.get(store.name)?.unsubscribe();
      subscriptions.delete(store.name);
      devTool.send(store.name, 'Remove', undefined);
    }
  });

  const sendExternal = (action: Action) =>
    devTool.send(EXTERNAL_EVENTS_STORE, action.type, undefined);
  const externalSubscription = externalEvents$.subscribe(sendExternal);
  const dispatcherSubscription = options.actionsDispatcher?.subscribe(sendExternal);

  return {
    unsubscribe() {
      registrySubscription.unsubscribe();
      externalSubscription.unsubscribe();
      dispatcherSubscription?.unsubscribe();
      subscriptions.forEach((sub) => sub.unsubscribe());
      subscriptions.clear();
    },
  };
}
