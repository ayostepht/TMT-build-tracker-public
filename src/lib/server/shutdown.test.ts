import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installShutdown, Shutdown, shutdownSignal, type ShutdownDeps } from './shutdown';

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
