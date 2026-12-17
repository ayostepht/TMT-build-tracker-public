/**
 * A printer whose monitoring is stopped serves no live values: its row keeps the last reading
 * (the planner and a linked plate's start estimate read it), the API never sends it.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PrinterStatus } from '#lib/printers/status.ts';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { organization, printerJobs, printers, user } from '../db/schema';
import { subscribePrinterEvents } from './bus';
import { buildJobs } from './jobs';
import { createPrinter, getPrinter, toPublic, updatePrinter } from './store';
import { Supervisor } from './supervisor';
import type { AdapterHandle, ConnectFn } from './types';

const LINK = 'https://shared-aaaaaaaa1111.octoeverywhere.com';
const live: PrinterStatus = {
	state: 'printing',
	progress: 4,
	fileName: 'eggs.gcode',
	elapsedSec: 900,
	remainingSec: 6800,
	nozzleC: 220
};

let db: Db;
let id: string;

beforeEach(async () => {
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
	await db
		.update(printers)
		.set({ lastStatus: live as unknown as Record<string, unknown>, lastSeenAt: new Date() })
		.where(eq(printers.id, id));
});
afterEach(() => dropTestDb(db));

describe('stopped monitoring', () => {
	it('serves no status or last-seen, keeps the row, and resumes with it', async () => {
		expect(toPublic((await getPrinter(db, id))!).status?.progress).toBe(4);
		const stopped = await updatePrinter(db, id, 'o', { enabled: false });
		const pub = toPublic(stopped);
		expect(pub.enabled).toBe(false);
		expect(pub.status).toBeNull();
		expect(pub.lastSeenAt).toBeNull();
		expect(stopped.lastStatus).toBeTruthy(); // not cleared: build data and the planner keep reading it
		expect(toPublic(await updatePrinter(db, id, 'o', { enabled: true })).status?.progress).toBe(4);
	});

	it('does not offer an unlinked print of a stopped printer for linking; the record stays', async () => {
		await db.insert(printerJobs).values({
			id: 'j1',
			printerId: id,
			fileName: 'eggs.gcode',
			status: 'printing',
			progress: 4,
			startedAt: new Date()
		});
		expect((await buildJobs(db, 'b', 'o')).map((j) => j.id)).toEqual(['j1']);
		await updatePrinter(db, id, 'o', { enabled: false });
		expect(await buildJobs(db, 'b', 'o')).toEqual([]);
		const j = await first(db.select().from(printerJobs).where(eq(printerJobs.id, 'j1')));
		expect(j?.status).toBe('printing');
	});

	it('a manual (demo-style) printer is unaffected: no status, still enabled', async () => {
		const m = toPublic(await createPrinter(db, 'o', 'u1', { name: 'Bench', kind: 'manual' }));
		expect(m.enabled).toBe(true);
		expect(m.status).toBeNull();
	});

	it('refresh tells the team to reload the printer, and connects nothing when stopped', async () => {
		const connect: ConnectFn = () =>
			({ status$: () => () => {}, close: () => {} }) as AdapterHandle;
		const sup = new Supervisor(db, {
			'elegoo-sdcp': connect,
			moonraker: connect,
			octoprint: connect,
			manual: connect
		});
		const seen: string[] = [];
		const off = subscribePrinterEvents('o', (e) => seen.push(`${e.type}:${e.printerId}`));
		await updatePrinter(db, id, 'o', { enabled: false });
		await sup.refresh(id);
		off();
		expect(seen).toEqual([`config:${id}`]);
		expect(sup.size).toBe(0);
	});
});
