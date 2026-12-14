import { getEventListeners } from 'node:events';
import { describe, expect, it } from 'vitest';
import { liveStream } from './live-stream';
import { shutdownSignal } from './shutdown';

describe('liveStream subscribe ordering', () => {
	it('releases the subscription once when an event ends the stream right after subscribe', async () => {
		const ac = new AbortController();
		let unsubs = 0;
		let released = 0;
		const res = liveStream<number>({
			signal: ac.signal,
			subscribe: (fn) => {
				fn(1); // allowed() is false: the stream ends, here or on the next tick
				fn(2); // must not enqueue after close
				return () => unsubs++;
			},
			allowed: () => false,
			release: () => released++,
			heartbeatMs: 60_000
		});
		const r = res.body!.getReader();
		expect((await r.read()).value).toBeDefined(); // the connect comment
		expect((await r.read()).done).toBe(true);
		expect(unsubs).toBe(1);
		expect(released).toBe(1);
		expect(getEventListeners(ac.signal, 'abort').length).toBe(0);
		expect(getEventListeners(shutdownSignal(), 'abort').length).toBe(0);
	});

	it('releases the subscription once when the request aborts during subscribe', async () => {
		const ac = new AbortController();
		let unsubs = 0;
		let released = 0;
		const res = liveStream<number>({
			signal: ac.signal,
			subscribe: () => {
				ac.abort();
				return () => unsubs++;
			},
			allowed: () => true,
			release: () => released++,
			heartbeatMs: 60_000
		});
		expect(unsubs).toBe(1);
		expect(released).toBe(1);
		expect((await res.body!.getReader().read()).done).toBe(true);
		ac.abort();
		expect(unsubs).toBe(1);
		expect(released).toBe(1);
	});

	it('delivers an immediate event and releases once on a later cancel', async () => {
		let unsubs = 0;
		let released = 0;
		const res = liveStream<string>({
			signal: new AbortController().signal,
			subscribe: (fn) => {
				fn('now');
				return () => unsubs++;
			},
			allowed: () => true,
			release: () => released++,
			heartbeatMs: 60_000
		});
		const r = res.body!.getReader();
		const dec = new TextDecoder();
		let text = '';
		while (!text.includes('data: "now"')) text += dec.decode((await r.read()).value);
		await r.cancel();
		await r.cancel();
		expect(unsubs).toBe(1);
		expect(released).toBe(1);
	});
});
