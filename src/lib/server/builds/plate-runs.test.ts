/**
 * "Number of prints for this plate" (`updatePlate` with `runs`): totals stay, per-print figures
 * re-split, logged prints count, part statuses replay, refusals. Also pins what an upload does with
 * a plate named "... (PRINT X2)" in both modes, and the tires as generated copies.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { describeActivity } from '#lib/domain/activity.ts';
import { plateGrams, timeStats, units, estTotal } from '#lib/domain/accounting.ts';
import { piecesLeft } from '#lib/domain/actions.ts';
import type { BuildView } from '#lib/domain/types.ts';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import {
	activity,
	buildPlates,
	builds,
	buildParts,
	member,
	organization,
	printRuns,
	printerJobs,
	templates,
	user
} from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { makeProjectThreeMf } from '../threemf/fixtures';
import { parseThreeMfBytes } from '../threemf';
import { createPrinter } from '../printers/store';
import { addRun, deleteRun, setPartStatus, updatePlate, printingAction } from './actions';
import { createBuild } from './create';
import { applyUpload, createUpload } from './plates';
import { onBuildEvents } from './test-helpers';
import { loadBuildView } from './view';

let db: Db;
let templateId: string;
const orgId = 'org1';

afterEach(() => dropTestDb(db));

beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	await db
		.insert(organization)
		.values({ id: orgId, name: 'Chapter', slug: 'chapter', createdAt: new Date() });
	for (const [u, role] of [
		['owner', 'owner'],
		['viewer', 'viewer']
	]) {
		await db
			.insert(user)
			.values({ id: u, name: `User ${u}`, email: `${u}@example.test`, createdAt: new Date() });
		await db
			.insert(member)
			.values({ id: `m-${u}`, organizationId: orgId, userId: u, role, createdAt: new Date() });
	}
});

const mk = (plateLayout?: string) =>
	createBuild(
		db,
		{ organizationId: orgId, templateId, designId: null, name: 'B', plateLayout },
		'owner'
	);
const view = async (id: string) => (await loadBuildView(db, id, 'owner'))!;
const plate = async (id: string, n: number) => (await view(id)).plates.find((p) => p.number === n)!;
const setRuns = (id: string, n: number, runs: number, user = 'owner') =>
	updatePlate(db, id, user, n, { runs });
const log = (id: string, n: number, over: Record<string, unknown> = {}) =>
	addRun(db, id, 'owner', { date: '2026-03-01', result: 'Success', plateNumber: n, ...over });
const rowOf = async (id: string, n: number) =>
	(await first(
		db
			.select()
			.from(buildPlates)
			.where(and(eq(buildPlates.buildId, id), eq(buildPlates.number, n)))
	))!;
const patchRow = (id: string, n: number, set: Partial<typeof buildPlates.$inferInsert>) =>
	db
		.update(buildPlates)
		.set(set)
		.where(and(eq(buildPlates.buildId, id), eq(buildPlates.number, n)));
const rejects = async (p: Promise<unknown>, re: RegExp) => {
	let err: unknown;
	try {
		await p;
	} catch (e) {
		err = e;
	}
	expect(err, 'expected a refusal').toBeDefined();
	expect((err as Error).message).toMatch(re);
};

/** What the plate costs in all: time, grams (plate and unit accounting). */
function totals(v: BuildView, n: number) {
	const p = v.plates.find((x) => x.number === n)!;
	const unit = units(v).find((u) => u.plate === n)!;
	return {
		seconds: (p.estSeconds ?? 0) * p.runs,
		grams: plateGrams(v, p).total,
		unitGrams: estTotal(v, unit),
		build: timeStats(v).totalSec
	};
}

describe('what an upload does with "(PRINT X2)" in a plate name', () => {
	async function upload(id: string) {
		const bytes = makeProjectThreeMf({
			sliced: true,
			filamentTypes: ['TPU'],
			plates: [
				{
					name: 'TPU 95A - TIRES (PRINT X2)',
					prediction: 100000,
					weight: 450,
					filaments: { 1: 450 },
					objects: [{ name: '3DTMT P TIRE REV A.STEP' }]
				}
			]
		});
		const parsed = await parseThreeMfBytes(bytes);
		return createUpload(
			db,
			id,
			'owner',
			{ name: 'tires.3mf', size: bytes.length },
			parsed,
			await view(id)
		);
	}

	it('"Use these plates" keeps two runs on the one-part plate', async () => {
		const id = await mk();
		const up = await upload(id);
		expect(Object.values(up.suggestions.mapping)).toContain('tires');
		await applyUpload(db, id, 'owner', up.uploadId, {
			mapping: up.suggestions.mapping,
			filamentMap: { '1': 'tire' }
		});
		expect(await plate(id, 1)).toMatchObject({
			name: 'TPU 95A - TIRES (PRINT X2)',
			parts: ['tires'],
			// the tires are N copies: one run holding all of them, totals kept (2 x 100000 s, 2 x 450 g)
			runs: 1,
			perPartRuns: false,
			estSeconds: 200000,
			slicerGrams: 900
		});
		expect((await view(id)).parts.find((p) => p.slug === 'tires')!.copies).toBe(16);
	});

	it('"Keep my plates" leaves the kit plate and its runs alone', async () => {
		const id = await mk();
		const before = await plate(id, 23);
		const up = await upload(id);
		await applyUpload(db, id, 'owner', up.uploadId, {
			mode: 'template',
			mapping: up.suggestions.mapping,
			filamentMap: { '1': 'tire' }
		});
		expect(await plate(id, 23)).toMatchObject({ runs: before.runs, parts: ['tires'] });
	});
});

const H = 'handle-left';
/** The kit has no two-run plate left that is not the tires (those are copies, see below): make plate 1 one. */
async function twoRuns(): Promise<string> {
	const id = await mk();
	await patchRow(id, 1, { runs: 2, estSeconds: 100000 });
	return id;
}

describe('changing the number of prints', () => {
	it('re-splits a plate: same total time and grams', async () => {
		const id = await twoRuns();
		expect(await plate(id, 1)).toMatchObject({ runs: 2, estSeconds: 100000 });
		const before = totals(await view(id), 1);
		const events = onBuildEvents(id);
		await setRuns(id, 1, 4);
		const p = await plate(id, 1);
		expect(p.runs).toBe(4);
		expect(p.estSeconds).toBe(50000);
		const after = totals(await view(id), 1);
		expect(after.seconds).toBeCloseTo(before.seconds, -1);
		expect(after.grams).toBeCloseTo(before.grams, 0);
		expect(after.unitGrams).toBeCloseTo(before.unitGrams, 0);
		expect(after.build).toBeCloseTo(before.build, -1);
		expect(events.at(-1)?.kind).toBe('plate.runs');
		// back to the kit's own count: the note returns
		await setRuns(id, 1, 2);
		expect(await plate(id, 1)).toMatchObject({ runs: 2, estSeconds: 100000 });
	});

	it('re-splits an uploaded sliced plate: file time, file grams and grams by color', async () => {
		const id = await twoRuns();
		const bytes = makeProjectThreeMf({
			sliced: true,
			filamentTypes: ['TPU'],
			plates: [
				{
					name: 'TIRES (PRINT X2)',
					prediction: 100000,
					weight: 450,
					filaments: { 1: 450 },
					objects: [{ name: '3DTMT P TIRE REV A.STEP' }]
				}
			]
		});
		const parsed = await parseThreeMfBytes(bytes);
		const up = await createUpload(
			db,
			id,
			'owner',
			{ name: 't.3mf', size: bytes.length },
			parsed,
			await view(id)
		);
		await applyUpload(db, id, 'owner', up.uploadId, {
			mapping: { [Object.keys(up.suggestions.mapping)[0]]: H },
			filamentMap: { '1': 'primary' }
		});
		const before = totals(await view(id), 1);
		expect(before).toMatchObject({ seconds: 200000, grams: 900 });
		await setRuns(id, 1, 4);
		const p = await plate(id, 1);
		expect(p).toMatchObject({ runs: 4, estSeconds: 50000, slicerGrams: 225 });
		expect(p.filamentGrams).toEqual({ primary: 225 });
		expect(totals(await view(id), 1)).toMatchObject({
			seconds: 200000,
			grams: 900,
			unitGrams: 900
		});
		await setRuns(id, 1, 1);
		expect(await plate(id, 1)).toMatchObject({ runs: 1, estSeconds: 200000, slicerGrams: 900 });
	});

	it('re-splits typed grams and a manual time', async () => {
		const id = await twoRuns();
		await updatePlate(db, id, 'owner', 1, { slicerGrams: 400, manualEstSeconds: 90000 });
		const before = totals(await view(id), 1);
		expect(before).toMatchObject({ seconds: 180000, grams: 800 });
		await setRuns(id, 1, 8);
		const p = await plate(id, 1);
		expect(p).toMatchObject({ runs: 8, slicerGrams: 100, estSeconds: 22500, estSource: 'manual' });
		expect(p.gramsSource).toBe('user');
		expect(totals(await view(id), 1)).toMatchObject({
			seconds: 180000,
			grams: 800,
			unitGrams: 800
		});
	});

	it('moves a one-run plate to several prints', async () => {
		const id = await twoRuns();
		const n = (await view(id)).plates.find(
			(p) => p.runs === 1 && !p.perPartRuns && p.estSeconds
		)!.number;
		const before = totals(await view(id), n);
		await setRuns(id, n, 4);
		expect((await plate(id, n)).runs).toBe(4);
		const after = totals(await view(id), n);
		expect(after.seconds).toBeCloseTo(before.seconds, -1);
		expect(after.grams).toBeCloseTo(before.grams, 0);
	});

	it('writes one activity row with a sentence, and nothing when the number is the same', async () => {
		const id = await twoRuns();
		const rows = () => db.select().from(activity).where(eq(activity.buildId, id));
		const n0 = (await rows()).length;
		await setRuns(id, 1, 2);
		expect(await rows()).toHaveLength(n0);
		await setRuns(id, 1, 4);
		const a = (await rows()).at(-1)!;
		expect(a).toMatchObject({ kind: 'plate.runs' });
		expect(a.payload).toMatchObject({ number: 1, from: 2, to: 4 });
		expect(
			describeActivity(
				{ id: 'x', userId: 'owner', userName: 'Owen', kind: a.kind, payload: a.payload, at: '' },
				await view(id)
			)
		).toBe('Owen changed plate 1 to 4 prints (was 2)');
	});

	it('validates the number and the role', async () => {
		const id = await twoRuns();
		for (const bad of [0, 21, 2.5, '3', null, -1])
			await rejects(setRuns(id, 1, bad as number), /whole number from 1 to 20/);
		await rejects(updatePlate(db, id, 'owner', 1, { runs: 3, slicerGrams: 5 }), /own/);
		await rejects(setRuns(id, 1, 3, 'viewer'), /cannot edit/);
		await rejects(setRuns(id, 99, 3), /Unknown plate/);
		expect((await plate(id, 1)).runs).toBe(2);
	});

	it('works on a draft', async () => {
		const id = await twoRuns();
		await db.update(builds).set({ kind: 'draft' }).where(eq(builds.id, id));
		await setRuns(id, 1, 4);
		expect((await plate(id, 1)).runs).toBe(4);
	});

	it('a log and a lowering at the same time agree: the floor is read under the build lock', async () => {
		const id = await twoRuns();
		await log(id, 1);
		// 1 of 2 logged: lowering to 1 is allowed unless the second log lands first (then the floor is 2).
		const [lower, second] = await Promise.allSettled([setRuns(id, 1, 1), log(id, 1)]);
		expect(second.status).toBe('fulfilled');
		const runs = (await plate(id, 1)).runs;
		expect(runs).toBe(lower.status === 'fulfilled' ? 1 : 2);
	});
});

describe('prints already logged', () => {
	it('count toward the new number: the floor is the successes logged', async () => {
		const id = await twoRuns();
		await log(id, 1);
		await log(id, 1);
		expect((await plate(id, 1)).runs).toBe(2);
		expect((await view(id)).state[H].status).toBe('Printed');
		await rejects(setRuns(id, 1, 1), /at least 2/);
		await setRuns(id, 1, 2);
	});

	it('1 of 2 logged, down to 1: the part is Printed', async () => {
		const id = await twoRuns();
		await log(id, 1);
		expect((await view(id)).state[H].status).toBe('Printing');
		await setRuns(id, 1, 1);
		expect((await view(id)).state[H]).toMatchObject({ status: 'Printed', printedOn: '2026-03-01' });
	});

	it('1 of 2 logged, up to 4: still between prints', async () => {
		const id = await twoRuns();
		await log(id, 1);
		await setRuns(id, 1, 4);
		expect((await view(id)).state[H].status).toBe('Printing');
		const a = (await db.select().from(activity).where(eq(activity.buildId, id))).at(-1)!;
		expect(a.payload).toMatchObject({ from: 2, to: 4, recomputed: [] });
	});

	it('a Printed plate whose logs reached the old number goes back between prints when raised', async () => {
		const id = await twoRuns();
		await log(id, 1);
		await log(id, 1);
		expect((await view(id)).state[H].status).toBe('Printed');
		await setRuns(id, 1, 4);
		expect((await view(id)).state[H]).toMatchObject({ status: 'Printing', printedOn: null });
		// and lowering again completes it from the logs
		await setRuns(id, 1, 2);
		expect((await view(id)).state[H].status).toBe('Printed');
	});

	it('never demotes a part marked Printed by hand', async () => {
		const id = await twoRuns();
		await setPartStatus(db, id, 'owner', H, { status: 'Printed' });
		await setRuns(id, 1, 4);
		expect((await view(id)).state[H].status).toBe('Printed');
		await log(id, 1); // one of 4 logged; the part stays Printed
		await setRuns(id, 1, 3);
		expect((await view(id)).state[H].status).toBe('Printed');
	});

	it('deleting a log lowers the floor again', async () => {
		const id = await twoRuns();
		const { runId } = await log(id, 1);
		await log(id, 1);
		await rejects(setRuns(id, 1, 1), /at least 2/);
		await deleteRun(db, id, 'owner', runId);
		await setRuns(id, 1, 1);
		expect((await plate(id, 1)).runs).toBe(1);
	});
});

describe('plates whose number of prints is fixed', () => {
	it('refuses a plate printed in runs of its own (the rims)', async () => {
		const id = await mk('h2d');
		const rims = (await view(id)).plates.find((p) => p.perPartRuns)!;
		await rejects(setRuns(id, rims.number, 3), /runs of its own/);
	});

	it('refuses an arranged plate', async () => {
		const id = await twoRuns();
		await patchRow(id, 1, { source: 'arranged' });
		await rejects(setRuns(id, 1, 3), /arrange/);
	});

	it('refuses a plate that holds only some pieces of a part', async () => {
		const id = await twoRuns();
		await patchRow(id, 1, { partPieces: { [H]: [0, 1, 2] } });
		await rejects(setRuns(id, 1, 3), /some pieces/);
	});

	it('refuses while a part is printing, but allows it between two prints', async () => {
		const id = await twoRuns();
		await log(id, 1);
		await setRuns(id, 1, 3); // between prints: fine
		await printingAction(db, id, 'owner', { action: 'start', slugs: [H] });
		expect((await view(id)).state[H].status).toBe('Printing');
		await rejects(setRuns(id, 1, 4), /printing now/);
		expect((await plate(id, 1)).runs).toBe(3);
	});

	it('refuses while a live printer job is linked to the plate', async () => {
		const id = await twoRuns();
		const pr = await createPrinter(db, orgId, 'owner', {
			name: 'Shop Centauri',
			kind: 'elegoo-sdcp',
			secrets: { shareLink: 'https://shared-aaaaaaaa1111.octoeverywhere.com' },
			catalogId: 'elegoo-centauri-carbon'
		});
		await db.insert(printerJobs).values({
			printerId: pr.id,
			buildId: id,
			plateNumber: 1,
			partSlugs: [],
			status: 'printing',
			fileName: 'x.gcode',
			startedAt: new Date()
		});
		await rejects(setRuns(id, 1, 4), /printer is printing/);
	});

	it('refuses a plate with logs for only some of its parts', async () => {
		const id = await twoRuns();
		const p = (await view(id)).plates.find((x) => x.parts.length >= 2 && x.runs === 1)!;
		await log(id, p.number, { partSlugs: [p.parts[0]] });
		await rejects(setRuns(id, p.number, 2), /only some of its parts/);
	});
});

describe('identical copies (the tires): any number per print', () => {
	const T = 'tires';
	const pieces = (id: string, comps: number[], over: Record<string, unknown> = {}) =>
		addRun(db, id, 'owner', {
			date: '2026-03-01',
			result: 'Success',
			plateNumber: 23,
			partSlug: T,
			comps,
			...over
		});

	it('gives the tires 16 generated pieces and reads their two-run plate as one run with the same totals', async () => {
		const id = await mk();
		expect((await rowOf(id, 23)).runs).toBe(2);
		const v = await view(id);
		const part = v.parts.find((p) => p.slug === T)!;
		expect(part.copies).toBe(16);
		expect(part.components).toHaveLength(16);
		expect(part.components[0].name).toBe('Copy 1 of 16');
		expect(await plate(id, 23)).toMatchObject({ runs: 1, runNote: null, estSeconds: 167796 * 2 });
		expect(timeStats(v).totalSec).toBeGreaterThanOrEqual(167796 * 2);
		// other parts keep no pieces
		expect(v.parts.find((p) => p.slug === 'handle-left')!.copies).toBeUndefined();
	});

	it('two, then six, then the rest: Printed at 16, a share of the plate total each time', async () => {
		const id = await mk();
		await printingAction(db, id, 'owner', { action: 'start', slugs: [T], comps: [0, 1] });
		expect((await view(id)).state[T]).toMatchObject({ status: 'Printing', printingComps: [0, 1] });
		await pieces(id, [0, 1]);
		let st = (await view(id)).state[T];
		expect(st.status).toBe('To print');
		expect(Object.values(st.comps).filter(Boolean)).toHaveLength(2);
		await pieces(id, [2, 3, 4, 5, 6, 7]);
		expect((await view(id)).state[T].status).toBe('To print');
		await pieces(id, [8, 9, 10, 11, 12, 13, 14, 15]);
		st = (await view(id)).state[T];
		expect(st.status).toBe('Printed');
		expect(Object.values(st.comps).filter(Boolean)).toHaveLength(16);
	});

	it('a whole-plate log needs no run count: one success completes the part', async () => {
		const id = await mk();
		await log(id, 23);
		expect((await view(id)).state[T].status).toBe('Printed');
	});

	it('the number of prints of that plate is fixed, the pieces decide', async () => {
		const id = await mk();
		await rejects(setRuns(id, 23, 4), /pieces on this plate decide/);
	});

	it('a kit footprint of an odd shape gives no copies and no error', async () => {
		const id = await mk();
		await db.execute(
			sql`UPDATE template_print_geometry SET footprint = '{"pieces": "x"}'::jsonb WHERE slug = 'tires'`
		);
		const v = await view(id);
		expect(v.parts.find((p) => p.slug === T)!.copies).toBeUndefined();
		await db.execute(
			sql`UPDATE template_print_geometry SET footprint = '{"pieces": [{"copies": "many"}]}'::jsonb WHERE slug = 'tires'`
		);
		expect((await view(id)).parts.find((p) => p.slug === T)!.copies).toBeUndefined();
	});

	it('numbers outside double precision in a footprint never fail the view', async () => {
		const id = await mk();
		// raw text keeps the number as stored (1e400 is a valid jsonb numeric, not a valid float8)
		for (const fp of [
			'{"pieces": [{"copies": 1e400}]}',
			'{"pieces": [{"copies": 8}], "runs": 1e400}',
			'{"pieces": [{"copies": 8}], "runs": -1e400}',
			'{"pieces": [{"copies": 1e300}], "runs": 1e300}'
		]) {
			await db.execute(
				sql`UPDATE template_print_geometry SET footprint = ${fp}::jsonb, source_note = 'kitpack:1.0.0' WHERE slug = 'tires'`
			);
			const v = await view(id);
			const copies = v.parts.find((p) => p.slug === T)!.copies;
			// an unusable `runs` is ignored (the kit plate decides: 8 x 2); an unusable `copies` gives none
			if (fp.includes('"runs": -1e400')) expect(copies, fp).toBe(16);
			else expect(copies, fp).toBeUndefined();
		}
	});
});

describe('limits of a re-split', () => {
	it('refuses a count that would push a per-print figure past the typed limits', async () => {
		const id = await mk();
		await patchRow(id, 1, { runs: 20, slicerGrams: 20000, estSeconds: 100000 });
		await rejects(setRuns(id, 1, 1), /pass 20000 g/);
		await patchRow(id, 1, { slicerGrams: 10, estSeconds: 1_500_000 });
		await rejects(setRuns(id, 1, 10), /30 days/);
		expect((await plate(id, 1)).runs).toBe(20);
		await setRuns(id, 1, 20); // same count: nothing to refuse
		await patchRow(id, 1, { estSeconds: 100000 });
		await setRuns(id, 1, 10); // within the limits
		expect((await plate(id, 1)).runs).toBe(10);
	});
});

describe('old whole-plate logs of the tires plate (stored as two runs) read as pieces', () => {
	const T = 'tires';
	/** An old log: a whole-plate row without pieces, as written before the tires had any. */
	const old = async (id: string, date: string, result = 'Success') =>
		(
			await db
				.insert(printRuns)
				.values({
					buildId: id,
					plateNumber: 23,
					partSlug: null,
					partSlugs: null,
					comps: null,
					date,
					result,
					grams: 450,
					hours: 40,
					userId: 'owner',
					note: ''
				})
				.returning({ id: printRuns.id })
		)[0].id;
	const setStored = (id: string, status: string, printedOn: string | null = null) =>
		db
			.update(buildParts)
			.set({ status, printedOn })
			.where(and(eq(buildParts.buildId, id), eq(buildParts.partSlug, T)));
	const ticked = async (id: string) =>
		Object.entries((await view(id)).state[T].comps)
			.filter(([, on]) => on)
			.map(([i]) => Number(i));

	it('one old Success is 8 of 16: To print, 8 left, the rest of the plate still to print', async () => {
		const id = await mk();
		const leftBefore = timeStats(await view(id)).leftSec;
		await old(id, '2026-03-01');
		await setStored(id, 'Printing'); // what the old code stored between the two prints
		const v = await view(id);
		expect(v.runs[0]).toMatchObject({ partSlug: T, legacyOf: 2, comps: [0, 1, 2, 3, 4, 5, 6, 7] });
		expect(v.state[T].status).toBe('To print');
		expect(await ticked(id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
		expect(piecesLeft(v, T)).toEqual([8, 9, 10, 11, 12, 13, 14, 15]);
		// half of the plate's 2 x 167796 s is done
		expect(leftBefore - timeStats(v).leftSec).toBeCloseTo(167796, -2);
		// the stored row was not rewritten
		const row = (await first(db.select().from(printRuns).where(eq(printRuns.buildId, id))))!;
		expect(row.comps).toBeNull();
		expect(row.partSlug).toBeNull();
	});

	it('two old Successes complete the part', async () => {
		const id = await mk();
		await old(id, '2026-03-01');
		await old(id, '2026-03-02');
		await setStored(id, 'Printed', '2026-03-02');
		expect((await view(id)).state[T].status).toBe('Printed');
		expect(await ticked(id)).toHaveLength(16);
	});

	it('an old Success, then a new 2-piece print: 10 of 16', async () => {
		const id = await mk();
		await old(id, '2026-03-01');
		await setStored(id, 'Printing');
		await addRun(db, id, 'owner', {
			date: '2026-03-05',
			result: 'Success',
			plateNumber: 23,
			partSlug: T,
			comps: [8, 9]
		});
		expect(await ticked(id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
		expect((await view(id)).state[T].status).toBe('To print');
	});

	it('deleting the old run frees its 8, and the second old run is re-read as the first share', async () => {
		const id = await mk();
		const first_ = await old(id, '2026-03-01');
		await old(id, '2026-03-02');
		await setStored(id, 'Printed', '2026-03-02');
		await deleteRun(db, id, 'owner', first_);
		expect((await view(id)).state[T].status).toBe('To print');
		expect(await ticked(id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
		expect(piecesLeft(await view(id), T)).toHaveLength(8);
	});

	it('a new whole-plate log names its pieces: all that are left', async () => {
		const id = await mk();
		await old(id, '2026-03-01');
		await setStored(id, 'Printing');
		await log(id, 23);
		const rows = await db.select().from(printRuns).where(eq(printRuns.buildId, id));
		const fresh = rows.find((r) => r.comps)!;
		expect(fresh.partSlug).toBe(T);
		expect(fresh.comps).toEqual([8, 9, 10, 11, 12, 13, 14, 15]);
		expect((await view(id)).state[T].status).toBe('Printed');
		expect(await ticked(id)).toHaveLength(16);
	});

	it('a first new log on a fresh tires plate means all 16, stored explicitly', async () => {
		const id = await mk();
		await log(id, 23);
		const row = (await first(db.select().from(printRuns).where(eq(printRuns.buildId, id))))!;
		expect(row.comps).toHaveLength(16);
		expect((await view(id)).state[T].status).toBe('Printed');
	});

	it('splits 16 over 3 prints as 5, 5 and 6', async () => {
		const id = await mk();
		await patchRow(id, 23, { runs: 3 });
		await old(id, '2026-03-01');
		await old(id, '2026-03-02');
		await old(id, '2026-03-03');
		const sizes = (await view(id)).runs.map((r) => r.comps?.length);
		expect(sizes).toEqual([5, 5, 6]);
	});

	it('a plate stored as one run keeps an old log as all the pieces', async () => {
		const id = await mk('h2d');
		const n = (await view(id)).plates.find((p) => p.parts.includes(T))!.number;
		await db.insert(printRuns).values({
			buildId: id,
			plateNumber: n,
			date: '2026-03-01',
			result: 'Success',
			userId: 'owner',
			note: ''
		});
		expect((await view(id)).runs[0].legacyOf).toBeUndefined();
	});
});
