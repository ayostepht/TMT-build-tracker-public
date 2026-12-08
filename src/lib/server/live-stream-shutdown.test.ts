import { describe, expect, it, vi } from 'vitest';
import { liveStream } from './live-stream';
import { installShutdown } from './shutdown';

describe('live streams on shutdown', () => {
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
