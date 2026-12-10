import { getEventListeners } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { liveStream } from './live-stream';
import { installShutdown, shutdownSignal } from './shutdown';

describe('live streams on shutdown', () => {
	it('does not grow the shutdown signal listeners over many open/close cycles', async () => {
		const before = getEventListeners(shutdownSignal(), 'abort').length;
		let released = 0;
		for (let i = 0; i < 500; i++) {
			const ac = new AbortController();
			const res = liveStream<string>({
				signal: ac.signal,
				subscribe: () => () => {},
				allowed: () => true,
				release: () => released++,
				heartbeatMs: 60_000
			});
			if (i % 2) await res.body!.cancel();
			else ac.abort();
		}
		expect(released).toBe(500);
		expect(getEventListeners(shutdownSignal(), 'abort').length).toBe(before);
	});

	it('ends and releases its slot when the server begins shutting down', async () => {
		const release = vi.fn();
		const unsub = vi.fn();
		const res = liveStream<string>({
			signal: new AbortController().signal,
			subscribe: () => unsub,
			allowed: () => true,
			release,
			heartbeatMs: 60_000
		});
		const reader = res.body!.getReader();
		await reader.read(); // the connect comment
		const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
		const sd = installShutdown({ stopBackground: () => {}, closeDb: async () => {} });
		sd.begin('SIGTERM');
		expect((await reader.read()).done).toBe(true);
		expect(release).toHaveBeenCalledTimes(1);
		expect(unsub).toHaveBeenCalledTimes(1);
		await sd.finish(0); // clears the hard-exit timer
		exit.mockRestore();
	});
});
