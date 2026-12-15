import { getEventListeners } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	BACKGROUND_WAIT_MS,
	installShutdown,
	Shutdown,
	shutdownSignal,
	type ShutdownDeps
} from './shutdown';

function make(over: Partial<ShutdownDeps> = {}) {
	const deps = {
		stopBackground: vi.fn(),
		closeDb: vi.fn(async () => {}),
		exit: vi.fn(),
		log: vi.fn(),
		hardExitMs: 8000,
		...over
	};
	return { sd: new Shutdown(deps), deps };
}

describe('Shutdown', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('aborts the signal and stops background work once', () => {
		const { sd, deps } = make();
		expect(sd.signal.aborted).toBe(false);
		sd.begin('SIGTERM');
		sd.begin('SIGINT');
		expect(sd.signal.aborted).toBe(true);
		expect(deps.stopBackground).toHaveBeenCalledTimes(1);
		expect(deps.exit).not.toHaveBeenCalled();
	});

	it('ends the pool, then exits 0, once the server has closed', async () => {
		let release: () => void = () => {};
		const closeDb = vi.fn(() => new Promise<void>((r) => (release = r)));
		const { sd, deps } = make({ closeDb });
		sd.begin('SIGTERM');
		const done = sd.finish(0);
		void sd.finish(0);
		await Promise.resolve();
		// The pool is still ending (a transaction may be committing): no exit yet.
		expect(deps.exit).not.toHaveBeenCalled();
		release();
		await done;
		expect(closeDb).toHaveBeenCalledTimes(1);
		expect(deps.exit).toHaveBeenCalledTimes(1);
		expect(deps.exit).toHaveBeenCalledWith(0);
		await vi.advanceTimersByTimeAsync(20_000);
		expect(deps.exit).toHaveBeenCalledTimes(1);
	});

	it('exits 1 at the hard timeout, trying to end the pool', () => {
		const { sd, deps } = make();
		sd.begin('SIGTERM');
		vi.advanceTimersByTime(7999);
		expect(deps.exit).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(deps.closeDb).toHaveBeenCalledTimes(1);
		expect(deps.exit).toHaveBeenCalledTimes(1);
		expect(deps.exit).toHaveBeenCalledWith(1);
	});

	it('the hard timeout also cuts a pool that never finishes ending', async () => {
		const { sd, deps } = make({ closeDb: vi.fn(() => new Promise<void>(() => {})) });
		sd.begin('SIGTERM');
		void sd.finish(0);
		await vi.advanceTimersByTimeAsync(7999);
		expect(deps.exit).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(deps.closeDb).toHaveBeenCalledTimes(1);
		expect(deps.exit).toHaveBeenCalledTimes(1);
		expect(deps.exit).toHaveBeenCalledWith(1);
	});

	it('still exits when stopping or closing throws or rejects', async () => {
		const { sd, deps } = make({
			stopBackground: vi.fn(() => {
				throw new Error('boom');
			}),
			closeDb: vi.fn(async () => {
				throw new Error('refused');
			})
		});
		sd.begin('SIGTERM');
		await sd.finish(0);
		expect(deps.exit).toHaveBeenCalledWith(0);
	});

	it('a signal obtained before install is the one install aborts, and listeners install once', async () => {
		const before = shutdownSignal();
		const stop = vi.fn();
		const closeDb = vi.fn(async () => {});
		const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
		const count = () => process.listenerCount('SIGTERM');
		const n0 = count();
		const sd = installShutdown({ stopBackground: stop, closeDb });
		installShutdown({ stopBackground: stop, closeDb });
		expect(count()).toBe(n0 + 1);
		expect(sd.signal).toBe(before);
		sd.begin('SIGTERM');
		expect(before.aborted).toBe(true);
		expect(stop).toHaveBeenCalledTimes(1);
		await sd.finish(0);
		expect(closeDb).toHaveBeenCalledTimes(1);
		expect(exit).toHaveBeenCalledWith(0);
		exit.mockRestore();
	});
});

describe('async background stop', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('ends the pool only after the background stop settled', async () => {
		let release: () => void = () => {};
		const order: string[] = [];
		const stopBackground = vi.fn(
			() =>
				new Promise<void>((r) => {
					release = () => {
						order.push('stopped');
						r();
					};
				})
		);
		const closeDb = vi.fn(async () => {
			order.push('closed');
		});
		const { sd, deps } = make({ stopBackground, closeDb });
		sd.begin('SIGTERM');
		const done = sd.finish(0);
		await vi.advanceTimersByTimeAsync(100);
		expect(closeDb).not.toHaveBeenCalled();
		release();
		await done;
		expect(order).toEqual(['stopped', 'closed']);
		expect(deps.exit).toHaveBeenCalledWith(0);
	});

	it('does not wait past the bound for a slow stop', async () => {
		const { sd, deps } = make({ stopBackground: vi.fn(() => new Promise<void>(() => {})) });
		sd.begin('SIGTERM');
		const done = sd.finish(0);
		await vi.advanceTimersByTimeAsync(BACKGROUND_WAIT_MS - 1);
		expect(deps.closeDb).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await done;
		expect(deps.closeDb).toHaveBeenCalledTimes(1);
		expect(deps.exit).toHaveBeenCalledWith(0);
	});

	it('still closes the pool when the background stop rejects', async () => {
		const { sd, deps } = make({ stopBackground: vi.fn(() => Promise.reject(new Error('nope'))) });
		sd.begin('SIGTERM');
		await sd.finish(0);
		expect(deps.log).toHaveBeenCalledWith(
			expect.stringContaining('stopping background work failed')
		);
		expect(deps.closeDb).toHaveBeenCalledTimes(1);
		expect(deps.exit).toHaveBeenCalledWith(0);
	});
});

describe('onShutdown', () => {
	it('does not accumulate listeners over many open/close cycles', () => {
		const { sd } = make();
		const before = getEventListeners(sd.signal, 'abort').length;
		for (let i = 0; i < 10_000; i++) sd.onShutdown(() => {})();
		expect(getEventListeners(sd.signal, 'abort').length).toBe(before);
	});

	it('fires a registered listener once on begin, and not after disposal', () => {
		vi.useFakeTimers();
		const { sd } = make();
		const a = vi.fn();
		const b = vi.fn();
		sd.onShutdown(a);
		const off = sd.onShutdown(b);
		off();
		off();
		sd.begin('SIGTERM');
		sd.begin('SIGTERM');
		expect(a).toHaveBeenCalledTimes(1);
		expect(b).not.toHaveBeenCalled();
		vi.useRealTimers();
	});

	it('runs right away when shutdown already began, and a throwing listener is contained', () => {
		vi.useFakeTimers();
		const { sd } = make();
		sd.begin('SIGTERM');
		const fn = vi.fn();
		sd.onShutdown(fn)();
		expect(fn).toHaveBeenCalledTimes(1);
		expect(() =>
			sd.onShutdown(() => {
				throw new Error('x');
			})
		).not.toThrow();
		vi.useRealTimers();
	});
});

describe('in-flight drain', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('finishes immediately with nothing in flight', async () => {
		const { sd, deps } = make();
		sd.begin('SIGTERM');
		await sd.finishWhenIdle();
		expect(deps.closeDb).toHaveBeenCalledTimes(1);
		expect(deps.exit).toHaveBeenCalledWith(0);
	});

	it('waits for the last in-flight request, then closes the pool once', async () => {
		const { sd, deps } = make();
		const a = sd.trackRequest();
		const b = sd.trackRequest();
		sd.begin('SIGTERM');
		const idle = sd.finishWhenIdle();
		await vi.advanceTimersByTimeAsync(100);
		expect(deps.closeDb).not.toHaveBeenCalled();
		a();
		a();
		await vi.advanceTimersByTimeAsync(100);
		expect(deps.closeDb).not.toHaveBeenCalled();
		b();
		await idle;
		expect(deps.closeDb).toHaveBeenCalledTimes(1);
		expect(deps.exit).toHaveBeenCalledTimes(1);
		expect(deps.exit).toHaveBeenCalledWith(0);
		await vi.advanceTimersByTimeAsync(20_000);
		expect(deps.closeDb).toHaveBeenCalledTimes(1);
		expect(deps.exit).toHaveBeenCalledTimes(1);
	});

	it('the hard timer still fires when a request never ends, and closes once', async () => {
		const { sd, deps } = make();
		const done = sd.trackRequest();
		sd.begin('SIGTERM');
		const idle = sd.finishWhenIdle();
		await vi.advanceTimersByTimeAsync(8000);
		expect(deps.closeDb).toHaveBeenCalledTimes(1);
		expect(deps.exit).toHaveBeenCalledWith(1);
		done();
		await idle;
		expect(deps.closeDb).toHaveBeenCalledTimes(1);
		expect(deps.exit).toHaveBeenCalledTimes(1);
	});
});
