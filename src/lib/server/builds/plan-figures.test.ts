/** Print planner Phase 2: per-printer figures (`plan.time`, `plan.figures`), read by plate signature, workspace scoping. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import {
	activity,
	buildPlatePrinterFigures,
	printRuns,
	member,
	organization,
	printers,
	templates,
	user
} from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { addRun, mutateBuild, setPlanTime } from './actions';
import { writePrinterFigures } from './plan-figures';
import { remapRoleKey } from './role-keys';
import { describeActivity } from '#lib/domain/activity.ts';
import { createBuild } from './create';
import { loadBuildView } from './view';

let db: Db;
let templateId: string;

afterEach(() => dropTestDb(db));

async function addPrinter(id: string, org: string, name: string, kind = 'manual') {
	await db
		.insert(printers)
		.values({ id, organizationId: org, name, kind, host: 'x', createdAt: new Date() });
}

beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	for (const [o, slug] of [
		['org1', 'one'],
		['org2', 'two']
	])
		await db.insert(organization).values({ id: o, name: o, slug, createdAt: new Date() });
	for (const [u, role] of [
		['owner', 'owner'],
		['viewer', 'viewer']
	]) {
		await db
			.insert(user)
			.values({ id: u, name: u, email: `${u}@example.test`, createdAt: new Date() });
		await db
			.insert(member)
			.values({ id: `m-${u}`, organizationId: 'org1', userId: u, role, createdAt: new Date() });
	}
	await addPrinter('p1', 'org1', 'Garage Centauri');
	await addPrinter('p2', 'org1', 'P1S', 'octoprint');
	await addPrinter('px', 'org2', 'Other workspace');
});

const mk = () =>
	createBuild(db, { organizationId: 'org1', templateId, designId: null, name: 'B' }, 'owner');
const view = async (id: string) => (await loadBuildView(db, id, 'owner'))!;

describe('per-printer figures', () => {
	it('types, reads back by printer, updates and clears a time', async () => {
		const id = await mk();
		const n = (await view(id)).plates[0].number;
		await setPlanTime(db, id, 'owner', n, { printerId: 'p2', seconds: 33840 });
		const f = async () => (await view(id)).plates.find((p) => p.number === n)!.printerFigures;
		expect((await f())?.p2).toMatchObject({ estSeconds: 33840, source: 'user' });
		expect((await f())?.p1).toBeUndefined();
		await setPlanTime(db, id, 'owner', n, { printerId: 'p2', grams: 120 });
		expect((await f())?.p2).toMatchObject({ estSeconds: 33840, grams: 120 });
		await setPlanTime(db, id, 'owner', n, { printerId: 'p2', seconds: null, grams: null });
		expect(await f()).toBeUndefined();
		const acts = await db.select().from(activity).where(eq(activity.buildId, id));
		expect(acts.filter((a) => a.kind === 'plan.time')).toHaveLength(3);
		expect(
			describeActivity(
				{ ...acts.find((a) => a.kind === 'plan.time')!, userName: 'Steph' } as never,
				{ plate: () => '', part: () => '' } as never
			)
		).toContain('plate ' + n + "'s time on P1S to 9h 24m");
	});
	it('writes nothing for an unchanged figure', async () => {
		const id = await mk();
		const n = (await view(id)).plates[0].number;
		await setPlanTime(db, id, 'owner', n, { printerId: 'p1', seconds: 600 });
		const before = (await db.select().from(activity).where(eq(activity.buildId, id))).length;
		await setPlanTime(db, id, 'owner', n, { printerId: 'p1', seconds: 600 });
		expect((await db.select().from(activity).where(eq(activity.buildId, id))).length).toBe(before);
	});
	it('refuses a foreign printer (404), a viewer (403), bad numbers (400)', async () => {
		const id = await mk();
		const n = (await view(id)).plates[0].number;
		const set = (user: string, plate: number, body: unknown) =>
			setPlanTime(db, id, user, plate, body);
		await expect(set('owner', n, { printerId: 'px', seconds: 60 })).rejects.toThrow(/Not found/);
		await expect(set('viewer', n, { printerId: 'p1', seconds: 60 })).rejects.toThrow(/cannot edit/);
		await expect(set('owner', n, { printerId: 'p1', seconds: 0 })).rejects.toThrow(/seconds/);
		await expect(set('owner', n, { printerId: 'p1', seconds: 1.5 })).rejects.toThrow(/seconds/);
		await expect(set('owner', n, { printerId: 'p1', seconds: 99 * 86400 })).rejects.toThrow(
			/seconds/
		);
		await expect(set('owner', n, { printerId: 'p1', grams: -1 })).rejects.toThrow(/grams/);
		await expect(set('owner', 9999, { printerId: 'p1', seconds: 60 })).rejects.toThrow(
			/Unknown plate/
		);
		await expect(set('owner', n, { seconds: 60 })).rejects.toThrow(/printerId/);
	});
	it('ignores figures of a printer from another workspace', async () => {
		const id = await mk();
		const p = (await view(id)).plates[0];
		await db.insert(buildPlatePrinterFigures).values({
			buildId: id,
			printerId: 'px',
			plateSig: 'x',
			plateNumber: p.number,
			estSeconds: 5,
			source: 'user'
		});
		expect((await view(id)).plates.every((x) => !x.printerFigures)).toBe(true);
	});
	it('writePrinterFigures stores per plate, skips unknown plates and bad values, and 404s a foreign printer', async () => {
		const id = await mk();
		const nums = (await view(id)).plates.map((p) => p.number);
		let payload: Awaited<ReturnType<typeof writePrinterFigures>> | null = null;
		await mutateBuild(db, id, 'owner', async (tx, v, now) => {
			payload = await writePrinterFigures(
				tx,
				v,
				'p1',
				[
					{ plate: nums[0], estSeconds: 3600, grams: 50, filamentGrams: { primary: 50 } },
					{ plate: 99999, estSeconds: 10, grams: 1 },
					{ plate: nums[1], estSeconds: 0, grams: null }
				],
				'upload:u1',
				now,
				{ fileName: 'p1.3mf', unmatched: 1 }
			);
			return { kind: 'plan.figures', payload: { ...payload } };
		});
		expect(payload).toMatchObject({ printer: 'Garage Centauri', plates: 1, unmatched: 1 });
		const pl = (await view(id)).plates;
		expect(pl[0].printerFigures?.p1).toMatchObject({
			estSeconds: 3600,
			source: 'file',
			fileName: 'p1.3mf',
			filamentGrams: { primary: 50 }
		});
		expect(pl[1].printerFigures).toBeUndefined();
		const a = (await db.select().from(activity).where(eq(activity.buildId, id))).find(
			(x) => x.kind === 'plan.figures'
		)!;
		expect(
			describeActivity(
				{ ...a, userName: 'Steph' } as never,
				{ plate: () => '', part: () => '' } as never
			)
		).toBe('Steph added times for Garage Centauri from p1.3mf (1 plate)');
		await expect(
			mutateBuild(db, id, 'owner', async (tx, v, now) => {
				await writePrinterFigures(tx, v, 'px', [], 'upload:u1', now);
				return { kind: 'plan.figures', payload: {} };
			})
		).rejects.toThrow(/Not found/);
	});
	it('re-keys by-role grams when a slot is removed', async () => {
		const id = await mk();
		const n = (await view(id)).plates[0].number;
		await mutateBuild(db, id, 'owner', async (tx, v, now) => {
			await writePrinterFigures(
				tx,
				v,
				'p1',
				[{ plate: n, estSeconds: 60, grams: 10, filamentGrams: { accent: 4, primary: 6 } }],
				'user',
				now
			);
			return { kind: 'plan.figures', payload: {} };
		});
		await mutateBuild(db, id, 'owner', async (tx) => {
			await remapRoleKey(tx, id, 'accent', 'primary');
			return { kind: 'plan.figures', payload: {} };
		});
		expect(
			(await view(id)).plates.find((p) => p.number === n)!.printerFigures!.p1.filamentGrams
		).toEqual({ primary: 10 });
	});
	it('stores the printer figure as est_seconds when a whole plate is logged on that printer', async () => {
		const id = await mk();
		const n = (await view(id)).plates[0].number;
		await setPlanTime(db, id, 'owner', n, { printerId: 'p2', seconds: 7777 });
		await addRun(db, id, 'owner', {
			plateNumber: n,
			date: '2026-12-01',
			result: 'Success',
			printer: 'p1s',
			grams: null,
			hours: null,
			note: ''
		});
		const run = (await db.select().from(printRuns).where(eq(printRuns.buildId, id)))[0];
		expect(run.estSeconds).toBe(7777);
	});
});
