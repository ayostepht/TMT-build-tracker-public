/**
 * Keeps one adapter connection per enabled printer, pushes each status to the team's SSE stream,
 * and writes to the database only what changed: the `printers` row (on a change of state or file,
 * else once a heartbeat) and the job lifecycle (when a job rule could apply). Printers report
 * about once a second around the clock, so an unchanged status costs no statement.
 * One instance per process (`getSupervisor`); started from `startup()`.
 */
import { and, eq, isNull, lt, or } from 'drizzle-orm';
import { first } from '../db';
import type { PrinterStatus } from '#lib/printers/status.ts';
import { SHARE_LINK_HOST_PLACEHOLDER, shareLinkFor } from '#lib/printers/share-link.ts';
import type { Db } from '../db';
import { printers } from '../db/schema';
import { adapters as defaultAdapters } from './adapters';
import { dropLiveStatus, emitPrinterEvent, setLiveStatus } from './bus';
import { looksRestarted, processStatus, progressStep, type JobPrinter } from './jobs';
import { LINK_ONLY_MESSAGE } from './outbound';
import { toConfig } from './store';
import { maskSecrets, type AdapterHandle, type ConnectFn } from './types';
import type { PrinterKind } from '#lib/printers/status.ts';

/** How often an unchanged printer's status and last-seen time are written. */
const WRITE_EVERY_MS = 60_000;
/** On closing a connection, save a last-seen time at least this much newer than the stored one. */
const SAVE_SEEN_AFTER_MS = 10_000;

interface Conn {
	/** Identifies this connection's in-memory status. */
	token: symbol;
	/** The printer type this connection was made for (a write is refused once the row has another). */
	kind: PrinterKind;
	handle: AdapterHandle;
	unsub: () => void;
	/** What the job lifecycle and events need of the row. Never the row: it holds secrets. */
	printer: JobPrinter;
	/** `last_seen_at` as stored (ms). */
	storedSeenMs?: number;
	/** When this connection last delivered a non-offline status (ms). */
	lastSeenMs?: number;
	/** The last row write that succeeded: when, its state and file, and which times it held. */
	written: { at: number; key: string; elapsed: boolean; remaining: boolean };
	/** State and file of the last status handled. */
	lastKey: string;
	/** A job pass is owed: none has succeeded yet, or the last one needed failed. */
	passDue: boolean;
	/** The live job as the last job pass left it. */
	job: { progress: number | null } | null;
	lastElapsedSec?: number;
	/** After a database failure: the last-seen time from before it, for the pass that catches up. */
	heldSeen?: { ms: number | undefined };
	/** Serialises the async handling of this printer's statuses (see `onStatus`). */
	busy: boolean;
	/** The newest status that arrived while one was being handled; older ones are superseded. */
	next: PrinterStatus | null;
	/** Settles when the status being handled (and any queued behind it) is done. */
	chain: Promise<void>;
}

export class Supervisor {
	private conns = new Map<string, Conn>();
	/**
	 * The latest connect or refresh under way per printer. Whoever no longer holds the entry has
	 * been superseded (a newer refresh, a removal) and must not connect from what it read.
	 */
	private claims = new Map<string, symbol>();
	/** Last-seen saves of closed connections still under way. */
	private saves = new Map<string, Promise<void>>();
	constructor(
		private db: Db,
		private adapters: Record<PrinterKind, ConnectFn> = defaultAdapters,
		private writeEveryMs = WRITE_EVERY_MS
	) {}

	/** Connect every enabled printer. */
	async start(): Promise<void> {
		const rows = await this.db
			.select({ id: printers.id })
			.from(printers)
			.where(eq(printers.enabled, true));
		for (const p of rows) {
			// A refresh under way reads a newer row than this one would.
			if (this.claims.has(p.id)) continue;
			await this.claimed(p.id, (wanted) => this.connect(p.id, wanted));
		}
	}

	/** (Re)connect one printer after it was added or edited; disconnect when disabled or deleted. */
	async refresh(printerId: string): Promise<void> {
		await this.claimed(printerId, async (wanted) => {
			// The old connection's last-seen time is stored before the row is read again.
			await this.disconnect(printerId);
			const row = await first(
				this.db
					.select({ enabled: printers.enabled, org: printers.organizationId })
					.from(printers)
					.where(eq(printers.id, printerId))
			);
			if (!wanted()) return;
			if (row?.enabled) await this.connect(printerId, wanted);
			// The team's other open pages reload the printer (a stopped one drops its live values at once).
			if (row) emitPrinterEvent(row.org, { type: 'config', printerId });
		});
	}

	private async claimed(
		printerId: string,
		work: (wanted: () => boolean) => Promise<void>
	): Promise<void> {
		const claim = Symbol();
		this.claims.set(printerId, claim);
		const wanted = () => this.claims.get(printerId) === claim;
		try {
			await work(wanted);
		} finally {
			if (wanted()) this.claims.delete(printerId);
		}
	}

	private async connect(printerId: string, wanted: () => boolean): Promise<void> {
		if (this.conns.has(printerId)) return;
		const row = await first(this.db.select().from(printers).where(eq(printers.id, printerId)));
		if (!row || !wanted()) return;
		// Another connect (a refresh racing the start) may have won while we were reading.
		if (this.conns.has(printerId)) return;
		if (row.kind === 'manual') return; // not connected: nothing to dial, ever
		const cfg = toConfig(row);
		// Only a printer on an OctoEverywhere link is ever connected.
		if (!shareLinkFor(cfg.kind, cfg.secrets)) return;
		let handle: AdapterHandle;
		try {
			handle = this.adapters[cfg.kind](cfg);
		} catch (e) {
			console.error(
				'[tmt] printer connect failed',
				row.name,
				maskSecrets(e instanceof Error ? e.message : '')
			);
			return;
		}
		const conn: Conn = {
			token: Symbol(),
			kind: cfg.kind,
			handle,
			unsub: () => {},
			printer: {
				id: row.id,
				organizationId: row.organizationId,
				name: row.name,
				catalogId: row.catalogId
			},
			storedSeenMs: row.lastSeenAt?.getTime(),
			written: { at: 0, key: '', elapsed: false, remaining: false },
			lastKey: '',
			passDue: true,
			job: null,
			busy: false,
			next: null,
			chain: Promise.resolve()
		};
		// Registered before subscribing: a status replayed on subscribe is already this connection's.
		this.conns.set(printerId, conn);
		conn.unsub = handle.status$((s) => this.onStatus(printerId, conn, s));
	}

	/** Drop a connection (printer deleted). */
	remove(printerId: string): void {
		this.claims.delete(printerId);
		void this.disconnect(printerId, false);
	}

	/** Close the connection now; the returned promise settles once its last-seen time is stored. */
	private disconnect(printerId: string, save = true): Promise<void> {
		const c = this.conns.get(printerId);
		if (c) {
			c.unsub();
			c.handle.close();
			this.conns.delete(printerId);
			dropLiveStatus(printerId, c.token);
			if (
				save &&
				c.lastSeenMs != null &&
				c.lastSeenMs - (c.storedSeenMs ?? 0) >= SAVE_SEEN_AFTER_MS
			)
				this.saveSeen(printerId, c.kind, new Date(c.lastSeenMs));
		}
		return this.saves.get(printerId) ?? Promise.resolve();
	}

	/**
	 * Store when a closed connection last saw its printer (the "End not seen" rule reads it after a
	 * restart). Only forwards, and only while the row has the same type: a switch clears it on purpose.
	 */
	private saveSeen(printerId: string, kind: PrinterKind, seen: Date): void {
		const write = async () => {
			await this.db
				.update(printers)
				.set({ lastSeenAt: seen })
				.where(
					and(
						eq(printers.id, printerId),
						eq(printers.kind, kind),
						or(isNull(printers.lastSeenAt), lt(printers.lastSeenAt, seen))
					)
				);
		};
		const save: Promise<void> = write()
			.catch((e: unknown) =>
				console.error(
					'[tmt] printer last seen save failed',
					maskSecrets(e instanceof Error ? e.message : String(e))
				)
			)
			.finally(() => {
				if (this.saves.get(printerId) === save) this.saves.delete(printerId);
			});
		this.saves.set(printerId, save);
	}

	/**
	 * A status arrived from the socket. Handling it is async (database), and socket callbacks do not
	 * wait, so statuses of one printer are handled strictly one at a time: while one is in flight
	 * the newest later one is kept (older ones are superseded, the printer reports its full state
	 * each time) and handled right after. This keeps a job update and its build mutation from
	 * interleaving with the next status. Errors are logged here and never escape as an unhandled
	 * rejection.
	 */
	private onStatus(printerId: string, conn: Conn, s: PrinterStatus): void {
		if (conn.busy) {
			conn.next = s;
			return;
		}
		conn.busy = true;
		conn.chain = (async () => {
			let cur: PrinterStatus | null = s;
			while (cur) {
				conn.next = null;
				try {
					await this.handleStatus(printerId, conn, cur);
				} catch (e) {
					console.error(
						'[tmt] printer status error',
						maskSecrets(e instanceof Error ? e.message : String(e))
					);
				}
				cur = conn.next;
			}
		})()
			.catch(() => {})
			.finally(() => {
				conn.busy = false;
			});
	}

	/** Resolves when every status received so far has been handled (tests, orderly shutdown). */
	async idle(): Promise<void> {
		for (const c of [...this.conns.values()]) await c.chain;
		await Promise.all(this.saves.values());
	}

	private async handleStatus(printerId: string, conn: Conn, s: PrinterStatus): Promise<void> {
		// A connection that was replaced or closed (an edit, a type switch, a removal) writes and
		// emits nothing: its status belongs to a connection the printer no longer has.
		const current = () => this.conns.get(printerId) === conn;
		if (!current()) return;
		const now = Date.now();
		const online = s.state !== 'offline';
		// When the printer was last seen before this status: this connection's own memory, else
		// the stored value (after a restart).
		const prevMs = conn.lastSeenMs ?? conn.storedSeenMs;
		if (online) conn.lastSeenMs = now;

		const key = `${s.state}|${s.fileName ?? ''}`;
		const running = (s.state === 'printing' || s.state === 'paused') && !!s.fileName;
		const moved = running && !!conn.job && progressStep(s.progress, conn.job.progress).moved;
		const restarted =
			running &&
			!!conn.job &&
			looksRestarted(s.elapsedSec, conn.job.progress) &&
			conn.lastElapsedSec != null &&
			s.elapsedSec! < conn.lastElapsedSec;
		const pass = online && (conn.passDue || key !== conn.lastKey || moved || restarted);
		conn.lastKey = key;
		if (pass) conn.passDue = true;
		else conn.lastElapsedSec = s.elapsedSec ?? conn.lastElapsedSec;

		const w = conn.written;
		const write =
			key !== w.key ||
			moved ||
			restarted || // the stored status must not stay the old run's
			// The first run times under this state and file are read by the link and start actions.
			(s.elapsedSec != null && !w.elapsed) ||
			(s.remainingSec != null && !w.remaining) ||
			now - w.at >= this.writeEveryMs;

		let jobsChanged = false;
		let failed: { error: unknown } | undefined;
		if (write || pass) {
			try {
				if (write) {
					const set: Partial<typeof printers.$inferInsert> = {
						lastStatus: s as unknown as Record<string, unknown>
					};
					if (online) set.lastSeenAt = new Date(now);
					// Also conditional on the type: a switch that commits before this write has cleared
					// the status, and the old type's one must not come back.
					const done = await this.db
						.update(printers)
						.set(set)
						.where(and(eq(printers.id, printerId), eq(printers.kind, conn.kind)))
						.returning({ id: printers.id });
					if (!done.length) {
						// Deleted, or switched to another type: this connection is no longer the printer's.
						if (current()) void this.disconnect(printerId, false);
						return;
					}
					if (online) conn.storedSeenMs = now;
					conn.written = {
						at: now,
						key,
						elapsed: s.elapsedSec != null || (key === w.key && w.elapsed),
						remaining: s.remainingSec != null || (key === w.key && w.remaining)
					};
					if (!current()) return;
					if (!conn.passDue) conn.heldSeen = undefined;
				}
				if (pass) {
					const seen = conn.heldSeen ? conn.heldSeen.ms : prevMs;
					const done = await processStatus(
						this.db,
						printerId,
						s,
						new Date(now),
						seen != null ? new Date(seen) : null,
						conn.printer
					);
					jobsChanged = done.changed;
					conn.job = done.job;
					conn.passDue = false;
					conn.heldSeen = undefined;
					conn.lastElapsedSec = s.elapsedSec ?? conn.lastElapsedSec;
				}
			} catch (error) {
				conn.heldSeen ??= { ms: prevMs };
				failed = { error };
			}
		}
		// Replaced or removed meanwhile (a job write stays): no events.
		if (current()) {
			const org = conn.printer.organizationId;
			setLiveStatus(printerId, {
				owner: conn.token,
				organizationId: org,
				kind: conn.kind,
				status: s,
				lastSeenMs: conn.lastSeenMs
			});
			// A job started, linked or finished: open pages reload their job list (the Now printing tile).
			if (jobsChanged) emitPrinterEvent(org, { type: 'job', printerId });
			emitPrinterEvent(org, {
				type: 'status',
				printerId,
				status: s,
				lastSeenAt: online ? new Date(now).toISOString() : undefined
			});
		}
		if (failed) throw failed.error;
	}

	stop(): void {
		this.claims.clear();
		for (const id of [...this.conns.keys()]) void this.disconnect(id);
	}

	get size(): number {
		return this.conns.size;
	}
}

const KEY = Symbol.for('tmt.printer-supervisor');
type G = typeof globalThis & { [KEY]?: Supervisor };
const g = globalThis as G;

/** Create the process-wide supervisor and connect the enabled printers in the background (a failure is logged, never thrown). */
export function startSupervisor(db: Db): Supervisor {
	if (!g[KEY]) {
		const sup = new Supervisor(db);
		g[KEY] = sup;
		sup
			.start()
			.catch((e) =>
				console.error(
					'[tmt] printer supervisor start failed',
					maskSecrets(e instanceof Error ? e.message : String(e))
				)
			);
	}
	return g[KEY];
}

/** The running supervisor, or null before startup. */
export function getSupervisor(): Supervisor | null {
	return g[KEY] ?? null;
}

/**
 * One-shot connection test: connect, wait for the first real status (or the timeout), then
 * disconnect. Never touches the database.
 */
export async function testConnection(
	cfg: import('./types').PrinterConfig,
	timeoutMs = 8000,
	adapters: Record<PrinterKind, ConnectFn> = defaultAdapters
): Promise<{ ok: boolean; status: PrinterStatus | null; message?: string }> {
	if (cfg.kind === 'manual')
		return {
			ok: false,
			status: null,
			message: 'This printer is not connected, so there is nothing to test.'
		};
	if (!shareLinkFor(cfg.kind, cfg.secrets))
		return {
			ok: false,
			status: null,
			message:
				cfg.host === SHARE_LINK_HOST_PLACEHOLDER
					? 'The OctoEverywhere shared link is missing. Edit the printer and enter it again.'
					: LINK_ONLY_MESSAGE
		};
	return new Promise((resolve) => {
		let last: PrinterStatus | null = null;
		let handle: AdapterHandle | null = null;
		let finished = false;
		const done = (ok: boolean) => {
			if (finished) return;
			finished = true;
			clearTimeout(t);
			unsub();
			handle?.close();
			resolve({
				ok,
				status: last,
				message: ok
					? undefined
					: (last?.message ??
						'No answer from the printer. Check the link and that the printer is on.')
			});
		};
		let unsub = () => {};
		const t = setTimeout(() => done(false), timeoutMs);
		try {
			handle = adapters[cfg.kind](cfg);
		} catch {
			return done(false);
		}
		unsub = handle.status$((s) => {
			last = s;
			if (s.state === 'error') done(false);
			else if (s.state !== 'offline') done(true);
		});
		if (finished) unsub();
	});
}
