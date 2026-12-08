/**
 * One printer, one live job. `processStatus` creates and closes live rows inside one transaction
 * behind a per-printer advisory lock, so two handlers of one printer cannot each insert a live row
 * (the schema has no unique index to stop it); a database that already holds two (an older
 * version, or a race before this lock) is healed on the next status instead of showing two "now
 * printing" jobs.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PrinterStatus } from '#lib/printers/status.ts';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { organization, printerJobs, user } from '../db/schema';
import { activeJob, processStatus } from './jobs';
import { createPrinter } from './store';

const T0 = new Date('2026-12-01T10:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const printing = (file: string, progress: number): PrinterStatus => ({
	state: 'printing',
	progress,
	fileName: file,
	elapsedSec: progress * 60
});

let db: Db;
let id: string;

const live = () =>
	db
		.select()
		.from(printerJobs)
		.where(and(eq(printerJobs.printerId, id), inArray(printerJobs.status, ['printing', 'paused'])));

beforeEach(async () => {
	db = await createTestDb();
	await db.insert(user).values({ id: 'u1', name: 'U', email: 'u@example.test' });
	await db.insert(organization).values({ id: 'o', name: 'O', slug: 'o', createdAt: new Date() });
	id = (
		await createPrinter(db, 'o', 'u1', {
			name: 'P',
			kind: 'octoprint',
			secrets: { shareLink: 'https://shared-aaaaaaaa1111.octoeverywhere.com' }
		})
	).id;
});
afterEach(() => dropTestDb(db));

const mk = async (fileName: string, min: number, status = 'printing', progress = 40) =>
	(
		await db
			.insert(printerJobs)
			.values({ printerId: id, fileName, status, progress, startedAt: at(min) })
			.returning()
	)[0];

describe('one live job per printer', () => {
	it('repeated and back-to-back statuses never leave two live rows', async () => {
		await processStatus(db, id, printing('a.gcode', 5), at(0));
		await processStatus(db, id, printing('a.gcode', 5), at(0));
		expect(await live()).toHaveLength(1);
		// the file changes without an idle in between: the old job ends, the new one starts
		await processStatus(db, id, printing('b.gcode', 1), at(1));
		expect((await live()).map((j) => j.fileName)).toEqual(['b.gcode']);
		expect(await db.select().from(printerJobs)).toHaveLength(2);
	});

	it('two simultaneous status handlers for one printer leave exactly one live row', async () => {
		for (let round = 0; round < 5; round++) {
			const file = `race-${round}.gcode`;
			await Promise.all(
				Array.from({ length: 4 }, (_, i) =>
					processStatus(db, id, printing(file, 5), at(round * 100 + i))
				)
			);
			const rows = await live();
			expect(rows).toHaveLength(1);
			expect(rows[0].fileName).toBe(file);
		}
		// every earlier round's job was ended by the next file, none was lost or duplicated
		expect(await db.select().from(printerJobs)).toHaveLength(5);
	});

	it('heals rows doubled in an existing database: newest kept, the rest cancelled', async () => {
		const old = await mk('old.gcode', 0);
		const mid = await mk('mid.gcode', 5);
		const cur = await mk('cur.gcode', 10);
		expect(await live()).toHaveLength(3);
		const r = await processStatus(db, id, printing('cur.gcode', 50), at(20));
		expect(r.changed).toBe(true);
		expect((await live()).map((j) => j.id)).toEqual([cur.id]);
		for (const j of [old, mid]) {
			const row = (await first(db.select().from(printerJobs).where(eq(printerJobs.id, j.id))))!;
			expect(row.status).toBe('cancelled');
			expect(row.finishedAt).toEqual(at(20));
			expect(row.progress).toBe(40); // its own, not the newest job's 50
		}
		expect((await activeJob(db, id))!.id).toBe(cur.id);
	});

	it('healing is race-safe: concurrent handlers over doubled rows end with one live row', async () => {
		await mk('a.gcode', 0);
		await mk('b.gcode', 5);
		await Promise.all([
			processStatus(db, id, printing('b.gcode', 50), at(20)),
			processStatus(db, id, printing('b.gcode', 50), at(20))
		]);
		const rows = await live();
		expect(rows.map((j) => j.fileName)).toEqual(['b.gcode']);
	});

	it('a doubled printer that went idle ends the newest and the rest', async () => {
		await mk('x.gcode', 0, 'paused', 99);
		await mk('y.gcode', 5, 'paused', 99);
		await processStatus(db, id, { state: 'idle', progress: null }, at(30));
		expect(await live()).toHaveLength(0);
	});
});
