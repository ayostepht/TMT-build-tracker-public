/**
 * What the supervisor sends to the database. Printers report about once a second around the clock,
 * so a status that changes nothing must cost no statement, and the job rules must still see every
 * change that matters.
 */
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrinterStatus } from '#lib/printers/status.ts';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import {
	activity,
	member,
	organization,
	printerJobs,
	printers,
	templates,
	user
} from '../db/schema';
import { createBuild } from '../builds/create';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { subscribePrinterEvents, type PrinterEvent } from './bus';
import { createPrinter, updatePrinter } from './store';
import { Supervisor } from './supervisor';
import type { AdapterHandle, ConnectFn, StatusCallback } from './types';

const LINK = 'https://shared-aaaaaaaa1111.octoeverywhere.com';
const BEAT = 60_000;
const T0 = new Date('2026-01-01T12:00:00Z').getTime();

function fakeAdapter() {
	const handles: { cb: StatusCallback; closed: boolean }[] = [];
	const connect: ConnectFn = () => {
		const h = { cb: (() => {}) as StatusCallback, closed: false };
		handles.push(h);
		const handle: AdapterHandle = {
			status$: (cb) => {
				h.cb = cb;
				return () => {};
			},
			close: () => {
				h.closed = true;
			}
		};
		return handle;
	};
	return { handles, connect };
}

let db: Db;
let id: string;
let sup: Supervisor;
let adapter: ReturnType<typeof fakeAdapter>;
let events: PrinterEvent[];
let off: () => void;
/** Every statement that reached the database, BEGIN and COMMIT included. */
let statements: string[];

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(T0);
	db = await createTestDb();
	await db.insert(user).values({ id: 'u1', name: 'U', email: 'u@example.test' });
	await db.insert(organization).values({ id: 'o', name: 'O', slug: 'o', createdAt: new Date() });
	id = (
		await createPrinter(db, 'o', 'u1', {
			name: 'P',
			kind: 'octoprint',
			secrets: { shareLink: LINK }
		})
	).id;
	statements = [];
	db.$client.options.debug = (_connection, query) => {
		// postgres-js reads the type catalogue on each new connection: not the app's traffic
		if (!/pg_catalog|pg_type/.test(query)) statements.push(query);
	};
	events = [];
	off = subscribePrinterEvents('o', (e) => events.push(e));
	adapter = fakeAdapter();
	sup = new Supervisor(
		db,
		{
			'elegoo-sdcp': adapter.connect,
			moonraker: adapter.connect,
			octoprint: adapter.connect,
			manual: adapter.connect
		},
		BEAT
	);
});
afterEach(async () => {
	off();
	sup.stop();
	await sup.idle();
	vi.useRealTimers();
	await dropTestDb(db);
});

/** Deliver one status on the current connection and wait for it to be handled. */
async function send(s: PrinterStatus) {
	adapter.handles.at(-1)!.cb(s);
	await sup.idle();
}

const idle = (i: number): PrinterStatus => ({
	state: 'idle',
	progress: null,
	nozzleC: 20 + (i % 5) / 10,
	bedC: 20 + (i % 3) / 10
});
const offline: PrinterStatus = { state: 'offline', progress: null };
const printing = (progress: number, elapsedSec = 600): PrinterStatus => ({
	state: 'printing',
	fileName: 'part.gcode',
	progress,
	elapsedSec,
	remainingSec: 3000,
	nozzleC: 210
});

const count = () => ({
	all: statements.length,
	tx: statements.filter((q) => /^\s*(begin|commit|rollback)/i.test(q)).length
});
const statusEvents = () => events.filter((e) => e.type === 'status').length;

/** 300 statuses; returns the statements sent for the 299 after the first. */
async function run(name: string, status: (i: number) => PrinterStatus) {
	await sup.refresh(id);
	statements.length = 0;
	await send(status(0));
	const firstOne = count();
	statements.length = 0;
	events.length = 0;
	for (let i = 1; i < 300; i++) {
		vi.setSystemTime(T0 + i * 100); // 30 s in all: inside one heartbeat
		await send(status(i));
	}
	const rest = count();
	console.log(
		`[traffic] ${name}: first status ${firstOne.all} (${firstOne.tx} begin/commit), next 299: ${rest.all} (${rest.tx} begin/commit)`
	);
	expect(statusEvents()).toBe(299);
	return rest;
}

describe('Supervisor database traffic', () => {
	it('sends nothing for 299 unchanged idle statuses with drifting temperatures', async () => {
		expect((await run('idle', idle)).all).toBe(0);
	});

	it('sends nothing for 299 offline statuses', async () => {
		expect((await run('offline', () => offline)).all).toBe(0);
	});

	it('a slow print costs one row write and one job pass per whole point', async () => {
		const rest = await run('printing', (i) => printing(10 + Math.floor(i / 60), 600 + i));
		// 4 whole points; each is the row write plus the job pass (begin, lock, select, update,
		// commit, and the read for the build event)
		expect(rest).toEqual({ all: 4 * 7, tx: 4 * 2 });
	});

	for (const [name, status] of [
		['idle', idle(0)],
		['offline', offline],
		['printing', printing(10)]
	] as const) {
		it(`the heartbeat costs one statement (${name})`, async () => {
			await sup.refresh(id);
			await send(status);
			statements.length = 0;
			vi.setSystemTime(T0 + BEAT - 1);
			await send(status);
			expect(statements).toHaveLength(0);
			vi.setSystemTime(T0 + BEAT);
			await send(status);
			console.log(`[traffic] heartbeat ${name}: ${statements.length}`);
			expect(statements).toHaveLength(1);
			const row = await first(db.select().from(printers).where(eq(printers.id, id)));
			expect(row!.lastSeenAt?.getTime()).toBe(status.state === 'offline' ? undefined : T0 + BEAT);
		});
	}
});

/** A file name that links to plate 1 of the seeded template. */
const FILE = 'Plate 1 - Handle Left.gcode';
const job = (progress: number, elapsedSec: number, state: 'printing' | 'paused' = 'printing') =>
	({ state, fileName: FILE, progress, elapsedSec, remainingSec: 3000 }) satisfies PrinterStatus;

/**
 * The database with the result of chosen selects held back: the query runs at once (so it reads the
 * row as it is now) and the caller gets it only on release.
 */
function holding(real: Db, held: number[]) {
	let n = 0;
	const gates = new Map(
		held.map((i) => {
			let release!: () => void;
			let arrived!: () => void;
			const open = new Promise<void>((r) => (release = r));
			const reached = new Promise<void>((r) => (arrived = r));
			return [i, { open, reached, release, arrived }];
		})
	);
	const wrap = (o: object, i: number): object =>
		new Proxy(o, {
			get(target, prop) {
				const v = Reflect.get(target, prop) as unknown;
				if (typeof v !== 'function') return v;
				if (prop === 'then')
					return (ok: (x: unknown) => void, fail: (e: unknown) => void) => {
						const result = new Promise<unknown>((res, rej) => v.call(target, res, rej));
						const gate = gates.get(i);
						gate?.arrived();
						return result
							.then(async (x) => {
								await gate?.open;
								return x;
							})
							.then(ok, fail);
					};
				return (...a: unknown[]) => wrap(v.apply(target, a) as object, i);
			}
		});
	const proxied = new Proxy(real, {
		get(target, prop) {
			const v = Reflect.get(target, prop) as unknown;
			if (prop !== 'select') return v;
			return (...a: unknown[]) => wrap((v as (...x: unknown[]) => object).apply(target, a), ++n);
		}
	});
	return { db: proxied, gate: (i: number) => gates.get(i)! };
}

describe('Supervisor job rules and connection upkeep', () => {
	beforeEach(async () => {
		await seedTemplates(db, templateSeeds);
		await addMember();
		const templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
		await createBuild(
			db,
			{ organizationId: 'o', templateId, designId: null, name: 'Columbus' },
			'u1'
		);
		await sup.refresh(id);
	});

	const addMember = () =>
		db.insert(member).values({
			id: 'm1',
			organizationId: 'o',
			userId: 'u1',
			role: 'owner',
			createdAt: new Date()
		});
	const jobs = () => db.select().from(printerJobs).orderBy(printerJobs.createdAt);
	const row = async () => (await first(db.select().from(printers).where(eq(printers.id, id))))!;
	const kept = () =>
		(sup as unknown as { conns: Map<string, Record<string, unknown>> }).conns.get(id)!;
	const supervisorOn = (on: Db) =>
		new Supervisor(
			on,
			{
				'elegoo-sdcp': adapter.connect,
				moonraker: adapter.connect,
				octoprint: adapter.connect,
				manual: adapter.connect
			},
			BEAT
		);

	it('finds a restart of the same file between whole points', async () => {
		await send(job(40, 600));
		await send(job(40.5, 700));
		await send(job(40.6, 8));
		const all = await jobs();
		expect(all.map((j) => j.status).sort()).toEqual(['cancelled', 'printing']);
	});

	it('does not judge a short print for a restart again between whole points', async () => {
		await send(job(5, 20));
		await send(job(30, 50));
		await send(job(30.2, 60));
		expect(await jobs()).toHaveLength(1);
	});

	it('follows pause and resume', async () => {
		await send(job(40, 600));
		await send(job(40, 600, 'paused'));
		expect((await jobs())[0].status).toBe('paused');
		await send(job(40, 600));
		expect((await jobs())[0].status).toBe('printing');
		expect(await jobs()).toHaveLength(1);
	});

	it('ends a print that reached 98 percent as done, and an early one as cancelled', async () => {
		await send(job(97.5, 600));
		await send(job(99, 700));
		await send(idle(0));
		expect((await jobs())[0]).toMatchObject({ status: 'done', progress: 100 });
		await send(job(40, 100));
		await send(idle(0));
		expect((await jobs()).map((j) => j.status).sort()).toEqual(['cancelled', 'done']);
		expect(events.filter((e) => e.type === 'job').length).toBeGreaterThanOrEqual(4);
	});

	it('retries the plate link every ten percent while unlinked', async () => {
		await db.delete(member);
		await send(job(5, 100));
		await addMember();
		await send(job(9, 200));
		expect((await jobs())[0].buildId).toBeNull();
		await send(job(10, 300));
		expect((await jobs())[0].buildId).not.toBeNull();
	});

	it('runs the rules again when the printer comes back from offline', async () => {
		await send(job(40, 600));
		await send(offline);
		statements.length = 0;
		await send(job(40, 600));
		expect(statements.some((q) => q.includes('pg_advisory_xact_lock'))).toBe(true);
		expect(await jobs()).toHaveLength(1);
	});

	it('retries a failed pass on the next status, one attempt per status', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		await db.execute(sql`alter table printer_jobs rename to printer_jobs_away`);
		events.length = 0;
		await send(job(40, 600));
		await send(job(40, 601));
		expect(log).toHaveBeenCalledTimes(2);
		expect(statusEvents()).toBe(2);
		await db.execute(sql`alter table printer_jobs_away rename to printer_jobs`);
		await send(job(40, 602));
		expect(await jobs()).toHaveLength(1);
		log.mockRestore();
	});

	it('keeps "End not seen" when the first pass after a long gap fails', async () => {
		await send(job(40, 600));
		sup.stop();
		await sup.idle();
		await db
			.update(printers)
			.set({ lastSeenAt: new Date(T0 - 60 * 60_000) })
			.where(eq(printers.id, id));
		await sup.refresh(id);
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		await db.execute(sql`alter table printer_jobs rename to printer_jobs_away`);
		await send(idle(0));
		await db.execute(sql`alter table printer_jobs_away rename to printer_jobs`);
		await send(idle(1));
		expect((await jobs())[0].status).toBe('unseen');
		log.mockRestore();
	});

	it('uses a new name after an edit and refresh', async () => {
		await updatePrinter(db, id, 'o', { name: 'Renamed' });
		await sup.refresh(id);
		await send(job(40, 600));
		const [a] = await db.select().from(activity).where(eq(activity.kind, 'printer.job.start'));
		expect(a.payload).toMatchObject({ printer: 'Renamed' });
	});

	it('keeps no secret, host or stored status on a connection', async () => {
		await send(job(40, 600));
		const data = Object.fromEntries(
			Object.entries(kept()).filter(([k]) => k !== 'handle' && k !== 'chain')
		);
		expect(Object.keys(data.printer as object).sort()).toEqual([
			'catalogId',
			'id',
			'name',
			'organizationId'
		]);
		expect(JSON.stringify(data)).not.toMatch(/shared-|secret|octoeverywhere|nozzle/i);
	});

	it('writes remaining time as soon as it is known, and not again when it flaps', async () => {
		const bare: PrinterStatus = { state: 'printing', fileName: FILE, progress: 40 };
		await send(bare);
		await send({ ...bare, remainingSec: 500, elapsedSec: 100 });
		expect((await row()).lastStatus).toMatchObject({ remainingSec: 500, elapsedSec: 100 });
		statements.length = 0;
		await send(bare);
		await send({ ...bare, remainingSec: 499, elapsedSec: 101 });
		expect(statements).toHaveLength(0);
	});

	it('notices a row deleted behind its back at the next heartbeat', async () => {
		await send(idle(0));
		await db.delete(printers).where(eq(printers.id, id));
		events.length = 0;
		vi.setSystemTime(T0 + BEAT);
		await send(idle(1));
		expect(sup.size).toBe(0);
		expect(adapter.handles[0].closed).toBe(true);
		expect(events).toEqual([]);
	});

	describe('last-seen time of a closed connection', () => {
		/** Seen at T0 (written) and again 30 s later (not written). */
		beforeEach(async () => {
			await send(idle(0));
			vi.setSystemTime(T0 + 30_000);
			await send(idle(1));
		});
		const seen = async () => (await row()).lastSeenAt?.getTime() ?? null;

		it('is saved on shutdown', async () => {
			expect(await seen()).toBe(T0);
			sup.stop();
			await sup.idle();
			expect(await seen()).toBe(T0 + 30_000);
		});

		it('is saved before a refresh reads the row', async () => {
			await sup.refresh(id);
			expect(await seen()).toBe(T0 + 30_000);
			expect(kept().storedSeenMs).toBe(T0 + 30_000);
		});

		it('never moves backwards', async () => {
			await db
				.update(printers)
				.set({ lastSeenAt: new Date(T0 + 90_000) })
				.where(eq(printers.id, id));
			sup.stop();
			await sup.idle();
			expect(await seen()).toBe(T0 + 90_000);
		});

		it('is not brought back after a type switch', async () => {
			await updatePrinter(db, id, 'o', { kind: 'moonraker' });
			await sup.refresh(id);
			expect(await seen()).toBeNull();
		});

		it('is not saved for a removed printer', async () => {
			statements.length = 0;
			sup.remove(id);
			await sup.idle();
			expect(statements).toHaveLength(0);
		});
	});

	it('the latest of two overlapping refreshes wins', async () => {
		sup.stop();
		await sup.idle();
		adapter.handles.length = 0;
		// Each refresh selects twice; the second select is the row the connection is built from.
		const h = holding(db, [2, 4]);
		const over = supervisorOn(h.db);
		const older = over.refresh(id);
		await h.gate(2).reached;
		await updatePrinter(db, id, 'o', { name: 'Newer' });
		const newer = over.refresh(id);
		await h.gate(4).reached;
		h.gate(2).release();
		await older;
		h.gate(4).release();
		await newer;
		const conns = (over as unknown as { conns: Map<string, { printer: { name: string } }> }).conns;
		expect(conns.get(id)!.printer.name).toBe('Newer');
		expect(adapter.handles).toHaveLength(1);
		over.stop();
	});

	it('a removal wins over a connect still reading the row', async () => {
		sup.stop();
		await sup.idle();
		adapter.handles.length = 0;
		const h = holding(db, [2]);
		const over = supervisorOn(h.db);
		const pending = over.refresh(id);
		await h.gate(2).reached;
		over.remove(id);
		h.gate(2).release();
		await pending;
		expect(over.size).toBe(0);
		expect(adapter.handles).toHaveLength(0);
	});
});
