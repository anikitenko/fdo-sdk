import {getEventListeners} from 'node:events';
import {defineExampleSetup} from '../examples/shared/frontend-lifecycle';
import {disposeRenderOnLoadActions, resolveRenderOnLoadSource} from '../src';

test('legacy setup rolls back owned resources on a synchronous throw and permits same-key retry', () => {
    vi.useFakeTimers();
    const key = 'partial-example';
    const target = new EventTarget();
    const failure = new Error('later acquisition failed');
    const release = vi.fn();
    const win = Object.assign(new EventTarget(), {
        target, release, click: vi.fn(), tick: vi.fn(),
        finish: vi.fn().mockImplementationOnce(() => {
            expect(getEventListeners(target, 'click')).toHaveLength(1);
            expect(vi.getTimerCount()).toBe(1);
            throw failure;
        }),
    });
    vi.stubGlobal('window', win);
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
        const source = resolveRenderOnLoadSource(defineExampleSetup(`({listen, timeout, onDispose}) => {
            listen(window.target, 'click', window.click);
            timeout(window.tick, 50);
            onDispose(window.release);
            window.finish();
        }`, key));
        const initialize = new Function(`return ${source}`);
        const disposeFailed = initialize();
        expect(report).toHaveBeenCalledWith('[FDO:onLoad] Initialization failed.', failure);
        expect(report.mock.calls[0][1]).toBe(failure);
        expect(release).toHaveBeenCalledOnce();
        expect(getEventListeners(target, 'click')).toHaveLength(0);
        expect(vi.getTimerCount()).toBe(0);
        target.dispatchEvent(new Event('click'));
        vi.advanceTimersByTime(100);
        expect(win.click).not.toHaveBeenCalled();
        expect(win.tick).not.toHaveBeenCalled();

        disposeFailed();
        disposeFailed();
        disposeRenderOnLoadActions(window, key);
        expect(release).toHaveBeenCalledOnce();

        win.release = vi.fn();
        const disposeHealthy = initialize();
        target.dispatchEvent(new Event('click'));
        vi.advanceTimersByTime(50);
        expect(win.click).toHaveBeenCalledOnce();
        expect(win.tick).toHaveBeenCalledOnce();
        expect(win.release).not.toHaveBeenCalled();
        disposeRenderOnLoadActions(window, key);
        disposeHealthy();
        expect(win.release).toHaveBeenCalledOnce();
        expect(release).toHaveBeenCalledOnce();
        expect(report).toHaveBeenCalledOnce();
    } finally {
        report.mockRestore();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    }
});

test('example setup replaces owned listeners and clears pending work on teardown', () => {
    vi.useFakeTimers();
    const oldWindow = globalThis.window;
    const target = new EventTarget();
    const win = Object.assign(new EventTarget(), {target, calls:0, cleaned:0});
    globalThis.window = win as any;
    try {
        const source = resolveRenderOnLoadSource(defineExampleSetup(`({listen, timeout, onDispose}) => {
            listen(window.target, 'click', () => { window.calls++; });
            timeout(() => { window.calls += 100; }, 50);
            onDispose(() => { window.cleaned++; });
        }`, 'owned-example'));
        new Function(source)();
        new Function(source)();
        target.dispatchEvent(new Event('click'));
        expect(win.calls).toBe(1);
        expect(win.cleaned).toBe(1);
        disposeRenderOnLoadActions(window, 'owned-example');
        target.dispatchEvent(new Event('click'));
        vi.runAllTimers();
        expect(win.calls).toBe(1);
        expect(win.cleaned).toBe(2);
    } finally {
        if (oldWindow) globalThis.window = oldWindow;
        else delete (globalThis as any).window;
        vi.useRealTimers();
    }
});
