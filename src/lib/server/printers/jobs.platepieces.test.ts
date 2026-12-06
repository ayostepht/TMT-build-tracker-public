/**
 * Printer jobs on plates of a part split over two plates (`build_plates.part_pieces`): Harness and Straps
 * has 4 pieces on plate 18 and 5 on plate 90. A job on one plate carries, marks and logs only that
 * plate's pieces; a second plate of the part is refused while the first is on a printer. Printers are
 * share-link ones; nothing here dials out (status is fed to `processStatus` by hand).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { ApiError } from '../access';
import { printerFromCatalog } from '#lib/printers/printer.ts';
import { catalogPrinter } from '#lib/printers/catalog.ts';
import type { PrinterStatus } from '#lib/printers/status.ts';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import {
	activity,
	buildPlates,
	builds,
	member,
	organization,
	printRuns,
	printerJobs,
	printers,
	templates,
	user
} from '../db/schema';
import { createBuild } from '../builds/create';
import { setPartPieces } from '../builds/part-pieces';
import { printingAction } from '../builds/actions';
import { loadBuildView } from '../builds/view';
import { getExpected } from '../org-settings';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { confirmJobRuns, expectOnPrinterJob, linkJob, processStatus } from './jobs';
import { createPrinter } from './store';

const H = 'harness';
let db: Db;
let buildId: string;
let printerId: string;
const T0 = new Date('2026-11-03T10:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const printing = (progress: number, elapsedSec: number): PrinterStatus => ({
	state: 'printing',
	progress,
	fileName: 'whatever.gcode',
	elapsedSec,
	remainingSec: 3000,
	layer: 10,
	totalLayers: 100
});
const jobs = async () => await db.select().from(printerJobs);
const view = async () => (await loadBuildView(db, buildId, 'owner'))!;
const runs = async () => await db.select().from(printRuns).where(eq(printRuns.buildId, buildId));
const ticked = async () =>
	Object.entries((await view()).state[H].comps)
		.filter(([, v]) => v)
		.map(([k]) => Number(k))
		.sort((a, b) => a - b);
const code = async (fn: () => unknown) => {
	try {
		await fn();
	} catch (e) {
		return (e as ApiError).status;
	}
	return 0;
};
/** The job is running and the printer's last status is stored (what a manual link reads). */
const startJob = async (progress = 5, elapsed = 300) => {
	await processStatus(db, printerId, printing(progress, elapsed), at(5));
	await db
		.update(printers)
		.set({ lastStatus: printing(progress, elapsed) as never })
		.where(eq(printers.id, printerId));
	return (await jobs())[0].id;
};
const finish = async (state: 'done' | 'failed', progress: number) =>
	await processStatus(
		db,
		printerId,
		{ state, progress, fileName: 'whatever.gcode', layer: 50 },
		at(65)
	);

afterEach(() => dropTestDb(db));

beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	await db.insert(user).values({ id: 'owner', name: 'Olive', email: 'o@example.test' });
	await db.insert(user).values({ id: 'viewer', name: 'Vic', email: 'v@example.test' });
	await db
		.insert(organization)
		.values({ id: 'org1', name: 'Chapter', slug: 'chapter', createdAt: new Date() });
	for (const [id, role] of [
		['owner', 'owner'],
		['viewer', 'viewer']
	])
		await db
			.insert(member)
			.values({ id: `m-${id}`, organizationId: 'org1', userId: id, role, createdAt: new Date() });
	const templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	buildId = await createBuild(
		db,
		{ organizationId: 'org1', templateId, designId: null, name: 'Columbus' },
		'owner'
	);
	await db
		.update(builds)
		.set({ printer: printerFromCatalog(catalogPrinter('elegoo-centauri-carbon')!, 1) })
		.where(eq(builds.id, buildId));
	printerId = (
		await createPrinter(db, 'org1', 'owner', {
			name: 'Shop Centauri',
			kind: 'elegoo-sdcp',
			secrets: { shareLink: 'https://shared-aaaaaaaa1111.octoeverywhere.com' },
			catalogId: 'elegoo-centauri-carbon'
		})
	).id;
});

const A = [0, 1, 2, 3];
const B = [4, 5, 6, 7, 8];
let printer2: string;
const plate = async (n: number) =>
	(await first(
		db
			.select()
			.from(buildPlates)
			.where(and(eq(buildPlates.buildId, buildId), eq(buildPlates.number, n)))
	))!;

beforeEach(async () => {
	const { buildId: _b, ...rest } = await plate(18);
	void _b;
	await db
		.insert(buildPlates)
		.values({ ...rest, buildId, number: 90, name: 'Second plate' } as never);
	await setPartPieces(db, buildId, 'owner', { slug: H, assignment: { 18: A, 90: B } });
	printer2 = (
		await createPrinter(db, 'org1', 'owner', {
			name: 'Second Centauri',
			kind: 'elegoo-sdcp',
			secrets: { shareLink: 'https://shared-bbbbbbbb2222.octoeverywhere.com' },
			catalogId: 'elegoo-centauri-carbon'
		})
	).id;
});

const linkTo = async (jobId: string, plateNo: number, comps?: unknown) =>
	await linkJob(db, jobId, 'org1', 'owner', buildId, plateNo, [H], comps);
const run2 = async (state: PrinterStatus) => {
	await processStatus(db, printer2, state, at(6));
	await db
		.update(printers)
		.set({ lastStatus: state as never })
		.where(eq(printers.id, printer2));
	return (await jobs()).find((j) => j.printerId === printer2)!.id;
};
const msg = async (fn: () => unknown) => {
	try {
		await fn();
	} catch (e) {
		return (e as ApiError).message;
	}
	return '';
};

describe('a job on one plate of a split part', () => {
	it('links with that plate pieces by default, marks only them and logs only them', async () => {
		const jobId = await startJob();
		await linkTo(jobId, 18);
		expect((await jobs())[0].comps).toEqual(A);
		expect((await view()).state[H]).toMatchObject({ status: 'Printing', printingComps: A });
		// the plate's own time, not a piece print's
		expect((await plate(18)).manualEstSeconds).toBeGreaterThan(0);
		await finish('done', 100);
		await confirmJobRuns(db, jobId, 'org1', 'owner', {});
		expect(await ticked()).toEqual(A);
		expect((await view()).state[H].status).not.toBe('Printed');
		const r = (await runs())[0];
		expect(r).toMatchObject({ plateNumber: 18, partSlug: H });
		expect(r.comps).toEqual(A);
	});
	it('the second plate then completes the part', async () => {
		const j1 = await startJob();
		await linkTo(j1, 18);
		await finish('done', 100);
		await confirmJobRuns(db, j1, 'org1', 'owner', {});
		await processStatus(db, printerId, { state: 'idle', progress: 0 }, at(70));
		await processStatus(db, printerId, { ...printing(5, 300), fileName: 'plate2.gcode' }, at(80));
		const j2 = (await jobs()).find((j) => j.fileName === 'plate2.gcode')!.id;
		await db
			.update(printers)
			.set({ lastStatus: printing(5, 300) as never })
			.where(eq(printers.id, printerId));
		await linkTo(j2, 90);
		expect((await jobs()).find((j) => j.id === j2)!.comps).toEqual(B);
		expect((await view()).state[H].printingComps).toEqual(B);
		await processStatus(
			db,
			printerId,
			{ state: 'done', progress: 100, fileName: 'plate2.gcode', layer: 50 },
			at(140)
		);
		await confirmJobRuns(db, j2, 'org1', 'owner', {});
		expect(await ticked()).toEqual([...A, ...B]);
		expect((await view()).state[H].status).toBe('Printed');
	});
	it('an explicit list from the client is kept', async () => {
		await linkTo(await startJob(), 90, B);
		expect((await jobs())[0].comps).toEqual(B);
	});
	it('a Failed job reprints only that plate', async () => {
		const jobId = await startJob();
		await linkTo(jobId, 18);
		await finish('failed', 60);
		await confirmJobRuns(db, jobId, 'org1', 'owner', { result: 'Failed' });
		expect(await ticked()).toEqual([]);
		expect((await runs())[0].comps).toEqual(A);
	});
	it('a plate that also holds other parts: the split part gets its pieces, the others stay whole', async () => {
		const other = Object.keys((await view()).state).find((s) => s !== H)!;
		await db
			.update(buildPlates)
			.set({ parts: [H, other] })
			.where(and(eq(buildPlates.buildId, buildId), eq(buildPlates.number, 18)));
		const jobId = await startJob();
		await linkJob(db, jobId, 'org1', 'owner', buildId, 18, [H, other]);
		expect((await jobs())[0].comps).toBeNull();
		expect((await view()).state[H].printingComps).toEqual(A);
		expect((await view()).state[other].printingComps ?? null).toBeNull();
		await finish('done', 100);
		await confirmJobRuns(db, jobId, 'org1', 'owner', {});
		expect(await ticked()).toEqual(A);
		expect((await view()).state[other].status).toBe('Printed');
	});
	it('an automatic link by file name carries the plate pieces too', async () => {
		await db
			.update(buildPlates)
			.set({ name: 'Harness Plate Alpha' })
			.where(and(eq(buildPlates.buildId, buildId), eq(buildPlates.number, 18)));
		await processStatus(
			db,
			printerId,
			{ ...printing(5, 300), fileName: 'Harness Plate Alpha.gcode' },
			at(5)
		);
		expect((await jobs())[0].plateNumber).toBe(18);
		expect((await jobs())[0].comps).toEqual(A);
	});
});

describe('the second plate of a split part while the first is on a printer', () => {
	it('refuses linking a second live job to the other plate (409)', async () => {
		await linkTo(await startJob(), 18);
		const j2 = await run2(printing(5, 300));
		expect(await code(() => linkTo(j2, 90))).toBe(409);
		expect(await msg(() => linkTo(j2, 90))).toMatch(
			/is already printing \(plate 18\)\. Finish or take that print off the printer before starting plate 90\./
		);
		expect((await view()).state[H].printingComps).toEqual(A);
		expect((await jobs()).find((j) => j.id === j2)!.buildId).toBeNull();
	});
	it('refuses linking a finished job to the other plate while the first is Printing', async () => {
		await linkTo(await startJob(), 18);
		const j2 = await run2(printing(5, 300));
		await processStatus(
			db,
			printer2,
			{ state: 'done', progress: 100, fileName: 'whatever.gcode', layer: 50 },
			at(30)
		);
		expect(await code(() => linkTo(j2, 90))).toBe(409);
		expect((await view()).state[H].printingComps).toEqual(A);
	});
	it('refuses the expectation for the other plate, naming the plate', async () => {
		await linkTo(await startJob(), 18);
		await run2(printing(5, 300));
		const m = await msg(() =>
			expectOnPrinterJob(db, printer2, { buildId, plate: 90, partSlugs: [H], comps: B })
		);
		expect(m).toMatch(/already printing \(plate 18\)/);
		expect(await getExpected(db, 'org1', printer2)).toBeNull();
	});
	it('an automatic link of the other plate is skipped, the job stays unlinked', async () => {
		await linkTo(await startJob(), 18);
		await db
			.update(buildPlates)
			.set({ name: 'Harness Plate Beta' })
			.where(and(eq(buildPlates.buildId, buildId), eq(buildPlates.number, 90)));
		await processStatus(
			db,
			printer2,
			{ ...printing(5, 300), fileName: 'Harness Plate Beta.gcode' },
			at(6)
		);
		const j2 = (await jobs()).find((j) => j.printerId === printer2)!;
		expect(j2.buildId).toBeNull();
		expect((await view()).state[H].printingComps).toEqual(A);
	});
	it('a skipped automatic link writes no activity row, however often it is retried', async () => {
		await linkTo(await startJob(), 18);
		await db
			.update(buildPlates)
			.set({ name: 'Harness Plate Beta' })
			.where(and(eq(buildPlates.buildId, buildId), eq(buildPlates.number, 90)));
		const count = async () =>
			(await db.select().from(activity).where(eq(activity.buildId, buildId))).length;
		const before = await count();
		const file = { ...printing(5, 300), fileName: 'Harness Plate Beta.gcode' };
		await processStatus(db, printer2, file, at(6));
		// a progress step retries the link (every 10%)
		await processStatus(db, printer2, { ...file, progress: 15 }, at(7));
		await processStatus(db, printer2, { ...file, progress: 25 }, at(8));
		expect(await count()).toBe(before);
		expect((await jobs()).find((j) => j.printerId === printer2)!.buildId).toBeNull();
	});
	it('relinking the same job from one plate to the other is not blocked by itself', async () => {
		const jobId = await startJob();
		await linkTo(jobId, 18);
		await linkTo(jobId, 90);
		expect((await jobs())[0]).toMatchObject({ plateNumber: 90, comps: B });
		expect((await view()).state[H].printingComps).toEqual(B);
	});
	it('the expectation of the plate that is printing is accepted', async () => {
		await startJob();
		await printingAction(db, buildId, 'owner', { action: 'start', slugs: [H], plateNumber: 18 });
		await expectOnPrinterJob(db, printerId, { buildId, plate: 18, partSlugs: [H], comps: A });
		expect(await getExpected(db, 'org1', printerId)).toMatchObject({ comps: A });
	});
});

describe('a build without partPieces', () => {
	it('links a whole-part job with no comps', async () => {
		await setPartPieces(db, buildId, 'owner', { slug: H, assignment: null });
		await linkTo(await startJob(), 18);
		expect((await jobs())[0].comps).toBeNull();
		expect((await view()).state[H].printingComps ?? null).toBeNull();
		const j2 = await run2(printing(5, 300));
		await linkTo(j2, 90);
		expect((await jobs()).find((j) => j.id === j2)!.buildId).toBe(buildId);
	});
});
