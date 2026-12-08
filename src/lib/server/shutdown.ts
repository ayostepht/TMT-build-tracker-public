/**
 * Graceful shutdown on SIGTERM / SIGINT (`docker stop`, a platform's rolling restart).
 *
 * adapter-node already listens for both signals: it closes idle connections, stops accepting new
 * ones, waits for open requests (up to `SHUTDOWN_TIMEOUT`, then drops them) and emits
 * `sveltekit:shutdown` on `process` once the server is closed. What it cannot do is end our
 * long-lived responses, which keep `server.close()` waiting: live-update (SSE) streams and the
 * camera proxy. So this module adds a second listener for the same signals that
 *
 *   1. aborts `shutdownSignal()` (the streams combine it with their request signal and end),
 *   2. stops the background work (printer supervisor, demo spare pool),
 *   3. arms a hard fallback exit (`HARD_EXIT_MS`, below the 10 s that Docker and most platforms
 *      allow before SIGKILL),
 *
 * and, on `sveltekit:shutdown` (the server is closed, so no request is in flight), waits for the
 * Postgres pool to end and exits 0. The pool is closed only after the server, so a request's
 * transaction is never cut mid-commit by a shutdown. Both listeners run for the same signal;
 * neither replaces the other.
 */

/** Hard fallback: exit even if something still holds the server open (Docker SIGKILLs at 10 s). */
export const HARD_EXIT_MS = 8000;

export interface ShutdownDeps {
	/** Stops background work (printer supervisor, demo spare pool). */
	stopBackground: () => void;
	/** Ends the database pool (waits for queries in flight). */
	closeDb: () => void | Promise<void>;
	exit: (code: number) => void;
	log: (msg: string) => void;
	hardExitMs: number;
}

function why(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

export class Shutdown {
	private ctl = new AbortController();
	private timer: ReturnType<typeof setTimeout> | undefined;
	private closing: Promise<void> | undefined;
	private exited = false;

	constructor(private deps: ShutdownDeps) {}

	/** Replace dependencies (used when the instance was created before the server was ready). */
	configure(deps: Partial<ShutdownDeps>): void {
		this.deps = { ...this.deps, ...deps };
	}

	/** Aborted as soon as shutdown begins; streams end when it fires. */
	get signal(): AbortSignal {
		return this.ctl.signal;
	}

	get started(): boolean {
		return this.ctl.signal.aborted;
	}

	/** First signal: end streams, stop background work, arm the hard exit. Idempotent. */
	begin(reason: string): void {
		if (this.started) return;
		this.deps.log(`[tmt] ${reason} received, shutting down`);
		this.ctl.abort();
		try {
			this.deps.stopBackground();
		} catch (e) {
			this.deps.log(`[tmt] stopping background work failed: ${why(e)}`);
		}
		this.timer = setTimeout(() => this.timedOut(), this.deps.hardExitMs);
	}

	/**
	 * The HTTP server is closed: end the database pool, then exit with `code`. Idempotent; the hard
	 * timeout keeps running while the pool ends, so a stuck query cannot hold the exit past it.
	 */
	finish(code: number, how = 'server closed'): Promise<void> {
		return (this.closing ??= this.close().then(() => {
			this.log(`[tmt] shutdown complete (${how})`);
			this.exitNow(code);
		}));
	}

	private async close(): Promise<void> {
		try {
			await this.deps.closeDb();
		} catch (e) {
			this.deps.log(`[tmt] closing the database failed: ${why(e)}`);
		}
	}

	private log(msg: string): void {
		this.deps.log(msg);
	}

	private timedOut(): void {
		if (this.exited) return;
		// Still try to end the pool (not awaited: the process exits now), unless that is already under way.
		if (!this.closing) void this.close();
		this.log('[tmt] shutdown complete (timed out)');
		this.exitNow(1);
	}

	private exitNow(code: number): void {
		if (this.exited) return;
		this.exited = true;
		if (this.timer) clearTimeout(this.timer);
		this.deps.exit(code);
	}
}

const KEY = Symbol.for('tmt.shutdown');
type G = typeof globalThis & { [KEY]?: Shutdown };
const g = globalThis as G;

function instance(): Shutdown {
	return (g[KEY] ??= new Shutdown({
		stopBackground() {},
		closeDb() {},
		exit: (c) => process.exit(c),
		log: () => {},
		hardExitMs: HARD_EXIT_MS
	}));
}

/** Aborted once shutdown has begun. Before `installShutdown` it only waits; install reuses this instance. */
export function shutdownSignal(): AbortSignal {
	return instance().signal;
}

const LISTENERS = Symbol.for('tmt.shutdown.listeners');

/**
 * Wire the signal listeners once, at server start. Reuses the instance a stream may already hold
 * a signal from, and installs the process listeners only once (dev/HMR re-runs this).
 */
export function installShutdown(deps: Pick<ShutdownDeps, 'stopBackground' | 'closeDb'>): Shutdown {
	const sd = instance();
	sd.configure({ ...deps, log: (m) => console.log(m) });
	const gl = globalThis as Record<symbol, unknown>;
	if (!gl[LISTENERS]) {
		gl[LISTENERS] = true;
		process.on('SIGTERM', () => instance().begin('SIGTERM'));
		process.on('SIGINT', () => instance().begin('SIGINT'));
		// Emitted by adapter-node after `server.close()` completed.
		(process as NodeJS.EventEmitter).on('sveltekit:shutdown', () => void instance().finish(0));
	}
	return sd;
}
