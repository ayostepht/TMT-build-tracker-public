/**
 * The tires are 16 pieces on every install, whatever the print geometry says (`copiesTotal`): the seed
 * footprint counts the kit total, an imported one (kit pack, admin import) counts one print of the author's
 * plate, and the kit's own plate says how many prints that is. A build plate's own run count never enters.
 * Also pins that state recorded under a count of 8 replays unchanged under 16.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { partGrams, plateGrams } from '#lib/domain/accounting.ts';
import { describeActivity } from '#lib/domain/activity.ts';
import { groupParts } from '#lib/domain/grouping.ts';
import { piecesLeft } from '#lib/domain/actions.ts';
import { recomputeParts } from '#lib/domain/recompute.ts';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import {
	buildPartProfiles,
	activity,
	buildPlates,
	member,
	organization,
	printRuns,
	templatePrintGeometry,
	templates,
	user
} from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { addRun, printingAction } from './actions';
import { createBuild } from './create';
import { loadBuildView } from './view';

let db: Db;
let templateId: string;
const orgId = 'org1';
const T = 'tires';

afterEach(() => dropTestDb(db));

beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	await db
		.insert(organization)
		.values({ id: orgId, name: 'Chapter', slug: 'chapter', createdAt: new Date() });
	await db
		.insert(user)
		.values({ id: 'owner', name: 'Owner', email: 'owner@example.test', createdAt: new Date() });
	await db.insert(member).values({
		id: 'm1',
		organizationId: orgId,
		userId: 'owner',
		role: 'owner',
		createdAt: new Date()
	});
});

const mk = () =>
	createBuild(db, { organizationId: orgId, templateId, designId: null, name: 'B' }, 'owner');
const view = async (id: string) => (await loadBuildView(db, id, 'owner'))!;
const tires = async (id: string) => (await await view(id)).parts.find((p) => p.slug === T)!;

/** The tires' geometry row as a given source would store it: `copies` of the one piece, and its note. */
async function geometry(note: string, copies: number, runs?: number) {
	const where = and(
		eq(templatePrintGeometry.templateId, templateId),
		eq(templatePrintGeometry.slug, T)
	);
	const row = (await first(db.select().from(templatePrintGeometry).where(where)))!;
	const fp = row.footprint as unknown as { pieces: { copies: number }[]; runs?: number };
	expect(fp.pieces).toHaveLength(1);
	delete fp.runs;
	fp.pieces[0].copies = copies;
	if (runs) fp.runs = runs;
	await db
		.update(templatePrintGeometry)
		.set({ footprint: fp as never, sourceNote: note })
		.where(where);
}

describe('the total number of tires per geometry source', () => {
	it('seed footprint: copies is the kit total, a plate stored with two runs stays 16 (not 32)', async () => {
		const id = await mk();
		expect((await tires(id)).copies).toBe(16);
		expect((await view(id)).plates.find((p) => p.parts.includes(T))).toMatchObject({
			runs: 1,
			legacyRuns: 2
		});
	});

	it('kit pack footprint: 8 per print and the kit plate prints twice -> 16', async () => {
		await geometry('kitpack:1.0.0', 8);
		const id = await mk();
		expect((await tires(id)).copies).toBe(16);
		expect((await tires(id)).components).toHaveLength(16);
		expect((await tires(id)).components[0].name).toBe('Copy 1 of 16');
	});

	it('an admin import of the kit author profile counts like the kit pack', async () => {
		await geometry('MakeGood H profile.3mf', 8);
		expect((await tires(await mk())).copies).toBe(16);
	});

	it('a footprint that stored its own runs wins over the kit plates', async () => {
		await geometry('kitpack:1.1.0', 8, 2);
		expect((await tires(await mk())).copies).toBe(16);
		// 16 on one plate printed once (the H-series plate): already the total
		await geometry('kitpack:1.1.0', 16, 1);
		expect((await tires(await mk())).copies).toBe(16);
	});

	it('the build plate never multiplies: a maker plate stored with 4 runs is still 16 pieces', async () => {
		await geometry('kitpack:1.0.0', 8);
		const id = await mk();
		await db
			.update(buildPlates)
			.set({ runs: 4, source: 'upload:x', slicerGrams: 400, estSeconds: 10000 })
			.where(and(eq(buildPlates.buildId, id), eq(buildPlates.number, 23)));
		expect((await tires(id)).copies).toBe(16);
		const p = (await view(id)).plates.find((x) => x.number === 23)!;
		expect(p).toMatchObject({ runs: 1, legacyRuns: 4, estSeconds: 40000 });
		expect(plateGrams(await view(id), p).total).toBe(1600);
	});

	it('a footprint with no kit plate of its own and no stored runs counts as it stands', async () => {
		await geometry('MakeGood H profile.3mf', 8);
		// another template slug with copies but no plate: copiesTotal falls back to runs 1 (see unit test)
		expect((await tires(await mk())).copies).toBe(16);
	});
});

describe('state recorded under a count of 8 replays under 16', () => {
	it('keeps piece indexes, ticks, Printing now, and an explicit "all 8" log stays 8 pieces', async () => {
		// the wrong total: what an install with the 8-per-print kit pack showed
		await geometry('kitpack:0.9.0', 8, 1);
		const id = await mk();
		expect((await tires(id)).copies).toBe(8);
		await addRun(db, id, 'owner', {
			date: '2026-03-01',
			result: 'Success',
			plateNumber: 23,
			partSlug: T,
			comps: [2, 3, 4]
		});
		await printingAction(db, id, 'owner', { action: 'start', slugs: [T], comps: [0, 1] });
		const before = await view(id);
		expect(before.state[T].printingComps).toEqual([0, 1]);
		// the corrected total
		await geometry('kitpack:0.9.0', 8, 2);
		const v = await view(id);
		expect((await tires(id)).components).toHaveLength(16);
		expect(v.state[T].printingComps).toEqual([0, 1]);
		expect(Object.keys(v.state[T].comps).filter((k) => v.state[T].comps[k])).toEqual([
			'2',
			'3',
			'4'
		]);
		expect(piecesLeft(v, T)).toEqual([0, 1, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
		const row = (await first(
			db
				.select()
				.from(printRuns)
				.where(and(eq(printRuns.buildId, id), eq(printRuns.partSlug, T)))
		))!;
		expect(row.comps).toEqual([2, 3, 4]);
	});

	it('a log that named all 8 pieces stays those 8 pieces; the other 8 are still to print', async () => {
		await geometry('kitpack:0.9.0', 8, 1);
		const id = await mk();
		await addRun(db, id, 'owner', {
			date: '2026-03-01',
			result: 'Success',
			plateNumber: 23,
			partSlug: T,
			comps: [0, 1, 2, 3, 4, 5, 6, 7]
		});
		expect((await view(id)).state[T].status).toBe('Printed');
		await geometry('kitpack:0.9.0', 8, 2);
		// the stored status catches up when the history is replayed (every write on the part does it)
		const v = await view(id);
		expect((await tires(id)).components).toHaveLength(16);
		expect(piecesLeft(v, T)).toEqual([8, 9, 10, 11, 12, 13, 14, 15]);
		const patch = recomputeParts(v, v.runs, [T]).find((x) => x.slug === T);
		expect(patch?.status).toBe('To print');
		expect(v.state[T].comps['0'] && v.state[T].comps['7']).toBe(true);
		expect(v.state[T].comps['8']).toBeFalsy();
	});
});

describe('grams and heading of the copies plate', () => {
	it('the part row shows the same grams and time as the plate (a profile learned under 8 per copy)', async () => {
		await geometry('kitpack:1.0.0', 8);
		const id = await mk();
		await db
			.update(buildPlates)
			.set({ filamentGrams: { tire: 666.5 }, slicerGrams: 666.5, estSeconds: 46800 })
			.where(and(eq(buildPlates.buildId, id), eq(buildPlates.number, 23)));
		// what #167 learned from the file (8 tires x 2 prints, 8 per copy): 2 copies of 666.5 g and 23400 s
		await db.insert(buildPartProfiles).values({
			buildId: id,
			partSlug: T,
			secondsPerCopy: 23400,
			gramsByRole: { tire: 666.5 },
			source: 'upload:x',
			method: 'exact',
			context: { partRole: 'tire', copies: 2 }
		});
		const v = await view(id);
		const p = v.plates.find((x) => x.number === 23)!;
		expect(plateGrams(v, p).total).toBe(1333);
		expect(partGrams(v, T)).toMatchObject({ total: 1333, source: 'slice' });
	});

	it('the plate heading counts pieces, like the row badge', async () => {
		await geometry('kitpack:1.0.0', 8);
		const id = await mk();
		await printingAction(db, id, 'owner', { action: 'start', slugs: [T], comps: [0, 1] });
		const g = groupParts(await view(id), 'plate', { role: 'all', hidePrinted: false }).find(
			(x) => x.key === '23'
		)!;
		expect(g.meta).toBe('0/16 pieces · 2 printing');
		// other plates keep "n/m printed"
		const other = groupParts(await view(id), 'plate', { role: 'all', hidePrinted: false }).find(
			(x) => x.key !== '23'
		)!;
		expect(other.meta).toMatch(/^\d+\/\d+ printed$/);
	});
});

describe('setPieces: "Change…" on the printing tires', () => {
	it('changes how many are on the print, all of them clears the list, bad counts are refused', async () => {
		const id = await mk();
		await printingAction(db, id, 'owner', { action: 'start', slugs: [T], comps: [0, 1] });
		await printingAction(db, id, 'owner', { action: 'setPieces', slugs: [T], count: 5 });
		expect((await view(id)).state[T].printingComps).toEqual([0, 1, 2, 3, 4]);
		await printingAction(db, id, 'owner', { action: 'setPieces', slugs: [T], count: 16 });
		const v = await view(id);
		expect(v.state[T].status).toBe('Printing');
		expect(v.state[T].printingComps ?? null).toBeNull();
		for (const count of [0, 17, 1.5, '3', undefined]) {
			await expect(
				printingAction(db, id, 'owner', { action: 'setPieces', slugs: [T], count })
			).rejects.toMatchObject({ status: 400 });
		}
		await expect(
			printingAction(db, id, 'owner', { action: 'setPieces', slugs: ['harness'], count: 2 })
		).rejects.toMatchObject({ status: 400 });
		const rows = await db.select().from(activity).where(eq(activity.kind, 'printing.pieces'));
		expect(rows).toHaveLength(2);
		const row = rows.find((r) => (r.payload as { count?: number }).count === 5)!;
		const text = describeActivity({ ...row, at: row.at.toISOString() } as never, v as never);
		expect(text).toMatch(/changed the print to 5 of 16 pieces of/);
	});
});
