import { Injectable, Injector, runInInjectionContext } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  NgSimpleStateBaseSignalStore,
  NgSimpleStateStoreConfig,
  provideNgSimpleState,
} from 'ng-simple-state';
import { Subject } from 'rxjs';
import { DevToolsExtension } from '../../../src/lib/tool/dev-tools-extension.mock';
import { createStore, devTools, send, setProp, Store, withProps } from '../public-api';

let storeId = 0;

describe('ng-simple-state/elf: devtools', () => {
  let extension: DevToolsExtension;
  const stores: Store[] = [];
  const unsubscribes: Array<{ unsubscribe(): void } | undefined> = [];

  const createCounterStore = (name = `counter${++storeId}`) => {
    const store = createStore({ name }, withProps({ count: 0 }));
    stores.push(store);
    return store;
  };

  beforeEach(() => {
    extension = new DevToolsExtension();
    (window as any)['devToolsExtension'] = extension;
  });

  afterEach(() => {
    unsubscribes.splice(0).forEach((u) => u?.unsubscribe());
    stores.splice(0).forEach((store) => store.destroy());
    delete (window as any)['devToolsExtension'];
  });

  it('returns undefined without the extension', () => {
    delete (window as any)['devToolsExtension'];
    expect(devTools()).toBeUndefined();
  });

  it('logs the stores created before and after devTools(), outside Angular', () => {
    const before = createCounterStore();
    const preAction = vi.fn();
    unsubscribes.push(devTools({ preAction }));
    const after = createCounterStore();

    before.update(setProp('count', 1));
    after.update(setProp('count', 2));

    expect(extension.sent).toEqual([
      `${before.name}.@Init`,
      `${after.name}.@Init`,
      `${before.name}.Update`,
      `${after.name}.Update`,
    ]);
    expect(preAction).toHaveBeenCalledTimes(2);
    expect(JSON.parse(JSON.stringify(extension.state))).toEqual(
      expect.objectContaining({ [before.name]: { count: 1 }, [after.name]: { count: 2 } }),
    );
  });

  it('time travels the Elf stores', () => {
    const store = createCounterStore();
    const postTimelineUpdate = vi.fn();
    unsubscribes.push(devTools({ postTimelineUpdate }));
    store.update(setProp('count', 5));

    extension.dispatch('JUMP_TO_STATE', { [store.name]: { count: 1 } });
    expect(store.getValue().count).toBe(1);
    expect(postTimelineUpdate).toHaveBeenCalled();
    // the jump is not logged as a new action
    expect(extension.sent[extension.sent.length - 1]).toBe(`${store.name}.Update`);
    expect(extension.sent.length).toBe(2);

    extension.dispatch('RESET');
    expect(store.getValue().count).toBe(0);
  });

  it('logs the removed stores, and stops following them', () => {
    const store = createCounterStore();
    unsubscribes.push(devTools());
    stores.splice(stores.indexOf(store), 1);
    store.destroy();
    expect(extension.sent).toEqual([`${store.name}.@Init`, `${store.name}.Remove`]);
  });

  it('logs the actions sent and dispatched', () => {
    const actionsDispatcher = new Subject<{ type: string }>();
    unsubscribes.push(devTools({ actionsDispatcher, logTrace: true }));
    send({ type: 'Login' });
    actionsDispatcher.next({ type: 'Logout' });
    expect(extension.sent).toEqual(['elf.Login', 'elf.Logout']);
  });

  it('logs the stack trace of the registry events', () => {
    const groupCollapsed = vi.spyOn(console, 'groupCollapsed').mockImplementation(() => {});
    const trace = vi.spyOn(console, 'trace').mockImplementation(() => {});
    const groupEnd = vi.spyOn(console, 'groupEnd').mockImplementation(() => {});
    unsubscribes.push(devTools({ logTrace: true }));
    const store = createCounterStore();
    expect(groupCollapsed).toHaveBeenCalledWith(`[${store.name}] - add`);
    expect(trace).toHaveBeenCalled();
    expect(groupEnd).toHaveBeenCalled();
    groupCollapsed.mockRestore();
    trace.mockRestore();
    groupEnd.mockRestore();
  });

  it('stops logging after unsubscribe', () => {
    const store = createCounterStore();
    const instance = devTools();
    instance?.unsubscribe();
    store.update(setProp('count', 1));
    send({ type: 'ignored' });
    createCounterStore();
    expect(extension.sent).toEqual([`${store.name}.@Init`]);
  });

  it('shares the DevTools of the ng-simple-state stores', () => {
    @Injectable()
    class CounterStore extends NgSimpleStateBaseSignalStore<{ count: number }> {
      protected storeConfig(): NgSimpleStateStoreConfig<{ count: number }> {
        return { storeName: 'NgCounter' };
      }
      protected initialState() {
        return { count: 0 };
      }
      increment() {
        this.setState((state) => ({ count: state.count + 1 }), 'increment');
      }
    }

    TestBed.configureTestingModule({
      providers: [provideNgSimpleState({ enableDevTool: true }), CounterStore],
    });
    const ngStore = TestBed.inject(CounterStore);
    const elfStore = createCounterStore();
    // in an injection context
    unsubscribes.push(runInInjectionContext(TestBed.inject(Injector), () => devTools()));

    ngStore.increment();
    elfStore.update(setProp('count', 3));

    expect(extension.sent).toEqual([
      'NgCounter.initialState',
      `${elfStore.name}.@Init`,
      'NgCounter.increment',
      `${elfStore.name}.Update`,
    ]);

    // one panel state holds both
    extension.dispatch('JUMP_TO_STATE', { NgCounter: { count: 0 }, [elfStore.name]: { count: 0 } });
    expect(ngStore.getCurrentState().count).toBe(0);
    expect(elfStore.getValue().count).toBe(0);
  });

  it('accepts an explicit injector', () => {
    TestBed.configureTestingModule({});
    const store = createCounterStore();
    unsubscribes.push(devTools({ injector: TestBed.inject(Injector) }));
    store.update(setProp('count', 1));
    expect(extension.sent).toEqual([`${store.name}.@Init`, `${store.name}.Update`]);
  });
});
