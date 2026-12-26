/**
 * The printer list carries each connection's newest status, which the row is behind by up to a
 * heartbeat, and nothing from a connection that no longer matches the row.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrinterStatus } from '#lib/printers/status.ts';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { organization, printers, user } from '../db/schema';
import { liveStatus } from './bus';
import { createPrinter, listPublic, toPublic, updatePrinter } from './store';
import { Supervisor } from './supervisor';
import type { AdapterHandle, ConnectFn, StatusCallback } from './types';

const BEAT = 60_000;
const T0 = new Date('2026-01-01T12:00:00Z').getTime();

let db: Db;
let id: string;
let sup: Supervisor;
let others: Supervisor[];
let cbs: StatusCallback[];
let statements: string[];

const connect: ConnectFn = () => {
	const handle: AdapterHandle = {
		status$: (cb) => {
			cbs.push(cb); // kept after unsub, like a callback still queued
			return () => {};
		},
		close: () => {}
	};
	return handle;
};
const supervisor = () =>
	new Supervisor(
		db,
		{ 'elegoo-sdcp': connect, moonraker: connect, octoprint: connect, manual: connect },
		BEAT
	);

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(T0);
	db = await createTestDb();
	await db.insert(user).values({ id: 'u1', name: 'U', email: 'u@example.test' });
	for (const o of ['o', 'o2'])
		await db.insert(organization).values({ id: o, name: o, slug: o, createdAt: new Date() });
	id = (
		await createPrinter(db, 'o', 'u1', {
			name: 'P',
			kind: 'octoprint',
			secrets: { shareLink: 'https://shared-aaaaaaaa1111.octoeverywhere.com' }
		})
	).id;
	statements = [];
	db.$client.options.debug = (_connection, query) => {
		if (!/pg_catalog|pg_type/.test(query)) statements.push(query);
	};
	cbs = [];
	others = [];
	sup = supervisor();
	await sup.refresh(id);
});
afterEach(async () => {
	for (const s of [sup, ...others]) {
		s.stop();
		await s.idle();
	}
	vi.useRealTimers();
	await dropTestDb(db);
});

const idle = (nozzleC: number): PrinterStatus => ({ state: 'idle', progress: null, nozzleC });
async function send(s: PrinterStatus, on = sup, cb = cbs.at(-1)!) {
	cb(s);
	await on.idle();
}
const listed = async (org = 'o') => (await listPublic(db, org)).find((p) => p.id === id);
const row = async () => (await first(db.select().from(printers).where(eq(printers.id, id))))!;
/** Seen at T0 (written), then a newer reading 30 s later that stays in memory. */
async function twoReadings() {
	await send(idle(20));
	vi.setSystemTime(T0 + 30_000);
	await send(idle(25));
}

describe('printer list between heartbeats', () => {
	it('shows the newest status and last-seen time without an extra statement', async () => {
		await send(idle(20));
		statements.length = 0;
		await listed();
		const plain = statements.length;
		vi.setSystemTime(T0 + 30_000);
		statements.length = 0;
		await send(idle(25));
		expect(statements).toHaveLength(0);
		const p = await listed();
		expect(statements).toHaveLength(plain);
		expect(p!.status).toMatchObject({ nozzleC: 25 });
		expect(p!.lastSeenAt).toBe(new Date(T0 + 30_000).toISOString());
		expect((await row()).lastStatus).toMatchObject({ nozzleC: 20 });
	});

	it('keeps the public shape, with no secret or link', async () => {
		await twoReadings();
		const list = await listPublic(db, 'o');
		expect(Object.keys(list[0]).sort()).toEqual(Object.keys(toPublic(await row())).sort());
		expect(Object.keys(liveStatus(id)!).sort()).toEqual([
			'kind',
			'lastSeenMs',
			'organizationId',
			'owner',
			'status'
		]);
		expect(JSON.stringify([list, liveStatus(id)])).not.toMatch(/shared-|\.com/);
	});

	it('keeps the last-seen time of an offline printer and never moves it backwards', async () => {
		await twoReadings();
		vi.setSystemTime(T0 + 40_000);
		await send({ state: 'offline', progress: null });
		let p = await listed();
		expect(p!.status!.state).toBe('offline');
		expect(p!.lastSeenAt).toBe(new Date(T0 + 30_000).toISOString());
		await db
			.update(printers)
			.set({ lastSeenAt: new Date(T0 + 90_000) })
			.where(eq(printers.id, id));
		p = await listed();
		expect(p!.lastSeenAt).toBe(new Date(T0 + 90_000).toISOString());
	});

	it('takes nothing for a row of another type, team or a stopped one, before any refresh', async () => {
		await twoReadings();
		await updatePrinter(db, id, 'o', { enabled: false });
		expect((await listed())!.status).toBeNull();
		await updatePrinter(db, id, 'o', { enabled: true });
		await updatePrinter(db, id, 'o', { kind: 'moonraker' });
		expect((await listed())!.status).toBeNull();
		expect((await listed())!.lastSeenAt).toBeNull();
		await updatePrinter(db, id, 'o', { kind: 'octoprint' });
		await db.update(printers).set({ organizationId: 'o2' }).where(eq(printers.id, id));
		expect(await listed('o')).toBeUndefined();
		expect((await listed('o2'))!.status).toBeNull();
	});

	it('is dropped when monitoring stops', async () => {
		await twoReadings();
		await updatePrinter(db, id, 'o', { enabled: false });
		await sup.refresh(id);
		expect(liveStatus(id)).toBeUndefined();
	});

	it('is dropped on a type switch and on a refresh, until the new connection reports', async () => {
		await twoReadings();
		await sup.refresh(id);
		expect(liveStatus(id)).toBeUndefined();
		expect((await listed())!.status).toMatchObject({ nozzleC: 20 }); // the stored one
		await send(idle(30));
		await updatePrinter(db, id, 'o', { kind: 'moonraker' });
		await sup.refresh(id);
		expect(liveStatus(id)).toBeUndefined();
		// The replaced connection reports late: ignored.
		await send(idle(99), sup, cbs.at(-2)!);
		expect(liveStatus(id)).toBeUndefined();
	});

	it('is dropped on removal and on shutdown', async () => {
		await twoReadings();
		sup.remove(id);
		expect(liveStatus(id)).toBeUndefined();
		await sup.refresh(id);
		await send(idle(30));
		sup.stop();
		expect(liveStatus(id)).toBeUndefined();
	});

	it('is dropped when the heartbeat finds the row gone', async () => {
		await twoReadings();
		await db.delete(printers).where(eq(printers.id, id));
		vi.setSystemTime(T0 + BEAT);
		await send(idle(30));
		expect(sup.size).toBe(0);
		expect(liveStatus(id)).toBeUndefined();
	});

	it('survives the late close of an older connection', async () => {
		await send(idle(20));
		const newer = supervisor();
		others.push(newer);
		await newer.refresh(id);
		await send(idle(30), newer);
		sup.stop();
		expect(liveStatus(id)!.status).toMatchObject({ nozzleC: 30 });
	});

	it('a restart of the same file writes the row', async () => {
		const run = (progress: number, elapsedSec: number): PrinterStatus => ({
			state: 'printing',
			fileName: 'part.gcode',
			progress,
			elapsedSec,
			remainingSec: 3000
		});
		await send(run(40, 600));
		await send(run(40.5, 700));
		await send(run(40.6, 8));
		expect((await row()).lastStatus).toMatchObject({ elapsedSec: 8, progress: 40.6 });
	});
});
