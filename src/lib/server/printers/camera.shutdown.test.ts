import { getEventListeners } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A fresh shutdown instance per test: the global one is never left aborted for other files/tests.
const KEY = Symbol.for('tmt.shutdown');
beforeEach(() => {
	delete (globalThis as Record<symbol, unknown>)[KEY];
	vi.resetModules();
});
afterEach(() => {
	delete (globalThis as Record<symbol, unknown>)[KEY];
	vi.doUnmock('./camera-access');
});

/** A session stand-in: tracks live watches and retains. */
function fakeSession() {
	const s = {
		status: 'live' as 'live' | 'error' | 'idle',
		latest: { seq: 1, at: Date.now(), data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) },
		watches: 0,
		holds: 0,
		watch() {
			s.watches++;
			let done = false;
			return () => {
				if (!done) {
					done = true;
					s.watches--;
				}
			};
		},
		retain() {
			s.holds++;
			let done = false;
			return () => {
				if (!done) {
					done = true;
					s.holds--;
				}
			};
		},
		frame: vi.fn()
	};
	return s;
}

describe('camera streams and shutdown', () => {
	it('opening and ending many streams leaves no listeners on the shutdown signal', async () => {
		const { streamResponse } = await import('./camera');
		const { shutdownSignal } = await import('../shutdown');
		const before = getEventListeners(shutdownSignal(), 'abort').length;
		const s = fakeSession();
		for (let i = 0; i < 1000; i++) {
			const ctl = new AbortController();
			const res = streamResponse(s as never, ctl.signal);
			const reader = res.body!.getReader();
			await reader.read();
			if (i % 2) ctl.abort();
			else await reader.cancel();
			expect(getEventListeners(ctl.signal, 'abort').length).toBe(0);
		}
		expect(s.watches).toBe(0);
		expect(getEventListeners(shutdownSignal(), 'abort').length).toBe(before);
	});

	it('a request that is already aborted ends at once without leaking', async () => {
		const { streamResponse } = await import('./camera');
		const { shutdownSignal } = await import('../shutdown');
		const before = getEventListeners(shutdownSignal(), 'abort').length;
		const s = fakeSession();
		const res = streamResponse(s as never, AbortSignal.abort());
		expect((await res.body!.getReader().read()).done).toBe(true);
		expect(s.watches).toBe(0);
		expect(getEventListeners(shutdownSignal(), 'abort').length).toBe(before);
	});

	it('a stream ends when shutdown begins, and a new one after shutdown ends at once', async () => {
		const { streamResponse } = await import('./camera');
		const { installShutdown } = await import('../shutdown');
		const s = fakeSession();
		const res = streamResponse(s as never, new AbortController().signal);
		const reader = res.body!.getReader();
		await reader.read();
		expect(s.watches).toBe(1);
		const inst = installShutdown({ stopBackground() {}, closeDb() {} });
		inst.configure({ exit: () => {}, log: () => {} });
		inst.begin('test');
		// pending read resolves as done
		const next = await reader.read().catch(() => ({ done: true }));
		expect(next.done).toBe(true);
		expect(s.watches).toBe(0);
		const late = streamResponse(s as never, new AbortController().signal);
		expect((await late.body!.getReader().read()).done).toBe(true);
		expect(s.watches).toBe(0);
		void inst.finish(0); // clears the hard-exit timer
	});

	it('frame() with an aborted signal rejects and unregisters its callbacks', async () => {
		const { CameraHub } = await import('./camera');
		const hub = new CameraHub({ lingerMs: 20 });
		const s = hub.session('p1', async () => new Promise<never>(() => {}));
		const ctl = new AbortController();
		const p = s.frame(3000, 10_000, ctl.signal);
		const t0 = Date.now();
		ctl.abort(new Error('stop'));
		await expect(p).rejects.toThrow('stop');
		expect(Date.now() - t0).toBeLessThan(500);
		await expect(s.frame(3000, 10_000, ctl.signal)).rejects.toThrow('stop');
		hub.closeAll();
	});
});

describe('camera stream route first-frame wait', () => {
	async function load(session: ReturnType<typeof fakeSession>) {
		vi.doMock('./camera-access', async (orig) => ({
			...(await orig<typeof import('./camera-access')>()),
			printerForMember: () => ({ row: { id: 'p1' } }),
			sourceFor: async () => ({ urls: [] }),
			sessionFor: () => session
		}));
		vi.doMock('#lib/server/api.ts', () => ({ requireUserId: () => 'u1' }));
		vi.doMock('#lib/server/db/index.ts', () => ({ getDb: () => ({}) }));
		const route = await import('../../../routes/api/printers/[id]/camera/stream/+server');
		return { route };
	}

	it('answers 503 promptly on shutdown and releases the hold', async () => {
		const hub = new (await import('./camera')).CameraHub({ lingerMs: 20 });
		const real = hub.session('p1', async () => new Promise<never>(() => {}));
		const session = fakeSession();
		session.frame.mockImplementation((a: number, b: number, sig?: AbortSignal) =>
			real.frame(a, b, sig)
		);
		const { route } = await load(session);
		const { installShutdown, shutdownSignal } = await import('../shutdown');
		const before = getEventListeners(shutdownSignal(), 'abort').length;
		const inst = installShutdown({ stopBackground() {}, closeDb() {} });
		inst.configure({ exit: () => {}, log: () => {} });
		const t0 = Date.now();
		const p = route.GET({
			params: { id: 'p1' },
			request: new Request('http://x/', { signal: new AbortController().signal })
		} as never);
		await new Promise((r) => setTimeout(r, 30));
		expect(session.holds).toBe(1);
		inst.begin('test');
		const res = (await p) as Response;
		expect(res.status).toBe(503);
		expect(Date.now() - t0).toBeLessThan(1000);
		expect(session.holds).toBe(0);
		expect(getEventListeners(shutdownSignal(), 'abort').length).toBe(before);
		void inst.finish(0);
		hub.closeAll();
	});

	it('releases the hold when the request is aborted mid-wait', async () => {
		const hub = new (await import('./camera')).CameraHub({ lingerMs: 20 });
		const real = hub.session('p1', async () => new Promise<never>(() => {}));
		const session = fakeSession();
		session.frame.mockImplementation((a: number, b: number, sig?: AbortSignal) =>
			real.frame(a, b, sig)
		);
		const { route } = await load(session);
		const ctl = new AbortController();
		const p = route.GET({
			params: { id: 'p1' },
			request: new Request('http://x/', { signal: ctl.signal })
		} as never);
		await new Promise((r) => setTimeout(r, 30));
		ctl.abort();
		const res = (await p) as Response;
		expect(res.status).toBe(502);
		expect(session.holds).toBe(0);
		hub.closeAll();
	});
});
