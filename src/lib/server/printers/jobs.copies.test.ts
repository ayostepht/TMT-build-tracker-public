/**
 * "How many tires in this print?" for a printer's job: the Tires (16 identical copies, alone on plate
 * 23) linked from the Overview with a COUNT the server resolves, changed while it runs, linked by file
 * name with nobody to ask, and logged with a count at the confirm step. Real named pieces (Harness and
 * Straps, plate 18) refuse a count. Only one tires print is tracked at a time (409), also when two links
 * race. Also the `setPieces` printing action behind "Change…" on a part that is printing without a job.
 * Printers here are OctoEverywhere link printers with invented links.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { ApiError } from '../access';
import { printerFromCatalog } from '#lib/printers/printer.ts';
import { catalogPrinter } from '#lib/printers/catalog.ts';
import type { PrinterStatus } from '#lib/printers/status.ts';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import {
	activity,
	buildParts,
	builds,
	member,
	organization,
	printRuns,
	printerJobs,
	printers,
	templatePrintGeometry,
	templates,
	user
} from '../db/schema';
import { createBuild } from '../builds/create';
import { addRun, printingAction } from '../builds/actions';
import { loadBuildView } from '../builds/view';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { describeActivity } from '#lib/domain/activity.ts';
import { copiesOnlyPart } from '#lib/domain/plate-pieces.ts';
import { kitRunsBySlug } from '#lib/domain/copies-total.ts';
import { plateRunGrams } from '#lib/domain/printer-match.ts';
import { confirmJobRuns, linkJob, processStatus, resolveCount, toJobView } from './jobs';
import { createPrinter } from './store';

const T = 'tires';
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
const st = async () => (await view()).state[T];
const ticked = async () =>
	Object.entries((await st()).comps)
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
const jobComps = async () => (await jobs())[0].comps;
/** The job is running and the printer's last status is stored (what a manual link reads). */
const startJob = async (progress = 5, elapsed = 300) => {
	await processStatus(db, printerId, printing(progress, elapsed), at(5));
	await db
		.update(printers)
		.set({ lastStatus: printing(progress, elapsed) as never })
		.where(eq(printers.id, printerId));
	return (await jobs())[0].id;
};
const finish = (state: 'done' | 'failed', progress: number) =>
	processStatus(db, printerId, { state, progress, fileName: 'whatever.gcode', layer: 50 }, at(65));
const link = (jobId: string, count?: unknown, comps?: unknown, plate = 23) =>
	linkJob(db, jobId, 'org1', 'owner', buildId, plate, undefined, comps, count);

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
		await db.insert(member).values({
			id: `m-${id}`,
			organizationId: 'org1',
			userId: id,
			role,
			createdAt: new Date()
		});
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

describe('linking the tires with a count', () => {
	it('links the first N pieces still to print and marks just them Printing', async () => {
		await link(await startJob(), 2);
		expect((await jobs())[0]).toMatchObject({ buildId, plateNumber: 23, partSlugs: [T] });
		expect(await jobComps()).toEqual([0, 1]);
		expect(await st()).toMatchObject({ status: 'Printing', printingComps: [0, 1] });
		expect(toJobView((await jobs())[0], 'Shop Centauri').comps).toEqual([0, 1]);
	});
	it('resolves against what is left now, never a list from the client', async () => {
		await addRun(db, buildId, 'owner', {
			date: '2026-03-01',
			result: 'Success',
			plateNumber: 23,
			partSlug: T,
			comps: [0, 1]
		});
		expect(await ticked()).toEqual([0, 1]);
		await link(await startJob(), 3);
		expect(await jobComps()).toEqual([2, 3, 4]);
	});
	it('a count of every piece left is the whole-part link (no list)', async () => {
		await link(await startJob(), 16);
		expect(await jobComps()).toBeNull();
		expect((await st()).status).toBe('Printing');
		expect((await st()).printingComps ?? null).toBeNull();
	});
	it('changing the count of a linked job updates the job and the part, up and down, and back to all', async () => {
		const jobId = await startJob();
		await link(jobId, 2);
		await link(jobId, 5);
		expect(await jobComps()).toEqual([0, 1, 2, 3, 4]);
		expect((await st()).printingComps).toEqual([0, 1, 2, 3, 4]);
		await link(jobId, 1);
		expect(await jobComps()).toEqual([0]);
		expect((await st()).printingComps).toEqual([0]);
		// all of them again clears the list instead of inheriting the old one
		await link(jobId, 16);
		expect(await jobComps()).toBeNull();
		expect((await st()).printingComps ?? null).toBeNull();
		expect((await st()).status).toBe('Printing');
	});
	it('refuses a bad count and a count together with a list', async () => {
		const jobId = await startJob();
		for (const bad of [0, 17, -1, 2.5, '2', NaN, Infinity, {}, [2]])
			expect(await code(() => link(jobId, bad)), String(bad)).toBe(400);
		// null means "no count": a plain link, not an error (checked last, it links)
		expect(await code(() => link(jobId, 2, [0, 1]))).toBe(400);
		expect((await jobs())[0].buildId).toBeNull();
		expect(await code(() => link(jobId, null))).toBe(0);
	});
	it('refuses a count for real named pieces and for a plate of several parts', async () => {
		const jobId = await startJob();
		expect(await code(() => link(jobId, 2, undefined, 18))).toBe(400);
		expect(await code(() => link(jobId, 1, undefined, 1))).toBe(400);
		expect((await jobs())[0].buildId).toBeNull();
	});
	it('refuses a count once the job is logged', async () => {
		const jobId = await startJob();
		await link(jobId, 2);
		await finish('done', 100);
		await confirmJobRuns(db, jobId, 'org1', 'owner', { result: 'Success' });
		expect(await code(() => link(jobId, 3))).toBe(409);
	});
	it('a bad count leaves the job unlinked and untouched', async () => {
		const jobId = await startJob();
		expect(await code(() => link(jobId, 99))).toBe(400);
		expect((await jobs())[0].comps).toBeNull();
		expect((await jobs())[0].buildId).toBeNull();
	});
	it('resolveCount is pure: first N left, null for all, 400 otherwise', async () => {
		const v = await view();
		expect(resolveCount(v, 23, undefined, 3)).toEqual([0, 1, 2]);
		expect(resolveCount(v, 23, [T], 16)).toBeNull();
		expect(() => resolveCount(v, 23, [T, H], 2)).toThrow(/identical copies/);
		expect(() => resolveCount(v, 18, undefined, 1)).toThrow(/identical copies/);
		expect(() => resolveCount(v, 23, undefined, 0)).toThrow(/1 to 16/);
	});
});

describe('a job linked by file name (nobody to ask)', () => {
	const file = 'Plate 23 tires.gcode';
	const autoJob = async () => {
		await processStatus(db, printerId, { ...printing(5, 300), fileName: file }, at(5));
		await db
			.update(printers)
			.set({ lastStatus: { ...printing(5, 300), fileName: file } as never })
			.where(eq(printers.id, printerId));
		return (await jobs())[0].id;
	};
	const done = () =>
		processStatus(
			db,
			printerId,
			{ state: 'done', progress: 100, fileName: file, layer: 50 },
			at(65)
		);
	it('links the plate as all that are left, with no list, and the part is Printing', async () => {
		await autoJob();
		expect((await jobs())[0]).toMatchObject({ plateNumber: 23, partSlugs: [T], comps: null });
		expect((await st()).status).toBe('Printing');
		expect((await st()).printingComps ?? null).toBeNull();
	});
	it('"Change…" afterwards relinks with a count', async () => {
		const jobId = await autoJob();
		await link(jobId, 4);
		expect(await jobComps()).toEqual([0, 1, 2, 3]);
		expect((await st()).printingComps).toEqual([0, 1, 2, 3]);
	});
	it('finishing asks for the count: the confirm step logs exactly that many and ticks them', async () => {
		const jobId = await autoJob();
		await done();
		const { runIds } = await confirmJobRuns(db, jobId, 'org1', 'owner', {
			result: 'Success',
			count: 3
		});
		expect(runIds).toHaveLength(1);
		expect((await runs())[0]).toMatchObject({
			plateNumber: 23,
			partSlug: T,
			comps: [0, 1, 2],
			result: 'Success'
		});
		expect(await ticked()).toEqual([0, 1, 2]);
		expect((await st()).status).toBe('To print');
		expect((await st()).printingComps ?? null).toBeNull();
	});
	it('with no count the whole plate is logged: every piece left, stored explicitly', async () => {
		const jobId = await autoJob();
		await done();
		await confirmJobRuns(db, jobId, 'org1', 'owner', { result: 'Success' });
		expect((await runs())[0].comps).toEqual(Array.from({ length: 16 }, (_, i) => i));
		expect((await st()).status).toBe('Printed');
	});
});

describe('the confirm step with a count', () => {
	const done = async (count: number | undefined, extra: Record<string, unknown> = {}) => {
		const jobId = await startJob();
		await link(jobId, 4);
		await finish('done', 100);
		return {
			jobId,
			run: () =>
				confirmJobRuns(db, jobId, 'org1', 'owner', {
					result: 'Success',
					...(count !== undefined ? { count } : {}),
					...extra
				})
		};
	};
	it('what the job holds is logged when no count is sent', async () => {
		await (await done(undefined)).run();
		expect((await runs())[0].comps).toEqual([0, 1, 2, 3]);
		expect(await ticked()).toEqual([0, 1, 2, 3]);
	});
	it('a count replaces the job list and is resolved from what is left', async () => {
		await (await done(2)).run();
		expect((await runs())[0].comps).toEqual([0, 1]);
		expect(await ticked()).toEqual([0, 1]);
		expect((await st()).status).toBe('To print');
	});
	it('a count of all that are left logs them all and prints the part', async () => {
		await (await done(16)).run();
		expect((await runs())[0].comps).toHaveLength(16);
		expect((await st()).status).toBe('Printed');
	});
	it('a failed print with a count logs Failed for those pieces and flags the part for a reprint', async () => {
		const jobId = await startJob();
		await link(jobId, 4);
		await finish('failed', 40);
		await confirmJobRuns(db, jobId, 'org1', 'owner', { result: 'Failed', count: 3 });
		expect((await runs())[0]).toMatchObject({ result: 'Failed', comps: [0, 1, 2] });
		expect(await ticked()).toEqual([]);
	});
	it('refuses a bad count, and Partial with a count', async () => {
		const { jobId } = await done(undefined);
		for (const bad of [0, 17, 1.5, '2'])
			expect(
				await code(() =>
					confirmJobRuns(db, jobId, 'org1', 'owner', { result: 'Success', count: bad })
				),
				String(bad)
			).toBe(400);
		expect(
			await code(() => confirmJobRuns(db, jobId, 'org1', 'owner', { result: 'Partial', count: 2 }))
		).toBe(400);
		expect(await runs()).toHaveLength(0);
	});
	it('a count on a job of real named pieces is refused', async () => {
		const jobId = await startJob();
		await linkJob(db, jobId, 'org1', 'owner', buildId, 18, [H], [0, 1]);
		await finish('done', 100);
		expect(
			await code(() => confirmJobRuns(db, jobId, 'org1', 'owner', { result: 'Success', count: 1 }))
		).toBe(400);
		expect(await runs()).toHaveLength(0);
	});
});

describe('confirming under concurrency and hand ticks', () => {
	it('two concurrent counted confirms of one job log exactly once, the other is a 409', async () => {
		const jobId = await startJob();
		await link(jobId, 4);
		await finish('done', 100);
		const results = await Promise.allSettled([
			confirmJobRuns(db, jobId, 'org1', 'owner', { result: 'Success', count: 2 }),
			confirmJobRuns(db, jobId, 'org1', 'owner', { result: 'Success', count: 2 })
		]);
		expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
		const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
		expect((failed.reason as ApiError).status).toBe(409);
		expect(await runs()).toHaveLength(1);
		expect(await ticked()).toEqual([0, 1]);
		expect((await jobs())[0].runId).toBe((await runs())[0].id);
	});
	it('a failed confirm rolls back completely (run_id as it was) so it can be retried', async () => {
		const jobId = await startJob();
		await link(jobId, 4);
		await finish('done', 100);
		expect(
			await code(() =>
				confirmJobRuns(db, jobId, 'org1', 'owner', { result: 'Success', grams: 1e9 })
			)
		).not.toBe(0);
		expect((await jobs())[0].runId).toBeNull();
		await confirmJobRuns(db, jobId, 'org1', 'owner', { result: 'Success', count: 2 });
		expect(await runs()).toHaveLength(1);
	});
	it('no transient value is ever stored in run_id: only null, dismissed or a real run id', async () => {
		const jobId = await startJob();
		await link(jobId, 4);
		await finish('done', 100);
		const seen = async () => (await jobs())[0].runId;
		const fine = async () => {
			const v = await seen();
			return v === null || v === 'dismissed' || (await runs()).some((r) => r.id === v);
		};
		await code(() => confirmJobRuns(db, jobId, 'org1', 'owner', { result: 'Success', grams: 1e9 }));
		expect(await seen()).toBeNull();
		await code(() => confirmJobRuns(db, jobId, 'org1', 'owner', { result: 'Success', count: 99 }));
		expect(await seen()).toBeNull();
		await confirmJobRuns(db, jobId, 'org1', 'owner', { result: 'Success', count: 2 });
		expect(await fine()).toBe(true);
		expect(await seen()).not.toBeNull();
	});
	it('auto-log racing a hand confirm logs once', async () => {
		const { setOrgSettings } = await import('../org-settings');
		await setOrgSettings(db, 'org1', { autoLogPrints: true });
		const jobId = await startJob();
		await link(jobId, 4);
		const results = await Promise.allSettled([
			finish('done', 100),
			confirmJobRuns(db, jobId, 'org1', 'owner', { result: 'Success', count: 2 })
		]);
		expect((await runs()).length).toBeLessThanOrEqual(1);
		void results;
	});
	it('a piece ticked by hand between link and confirm is not logged again: the count resolves on what is left at confirm time', async () => {
		const jobId = await startJob();
		await link(jobId, 4);
		await finish('done', 100);
		await addRun(db, buildId, 'owner', {
			date: '2026-03-01',
			result: 'Success',
			plateNumber: 23,
			partSlug: T,
			comps: [0, 1]
		});
		await confirmJobRuns(db, jobId, 'org1', 'owner', { result: 'Success', count: 2 });
		const runId = (await jobs())[0].runId;
		const logged = (await runs()).filter((r) => r.id === runId);
		expect(logged[0].comps).toEqual([2, 3]);
		expect(await ticked()).toEqual([0, 1, 2, 3]);
	});
});

describe('"Change…" on a part that is printing without a job (setPieces)', () => {
	const start = (comps?: number[]) =>
		printingAction(db, buildId, 'owner', {
			action: 'start',
			slugs: [T],
			...(comps ? { comps } : {})
		});
	const set = (count: unknown, slugs: string[] = [T]) =>
		printingAction(db, buildId, 'owner', { action: 'setPieces', slugs, count });
	it('changes the count of a printing part, and all of them clears the list', async () => {
		await start([0, 1]);
		await set(5);
		expect((await st()).printingComps).toEqual([0, 1, 2, 3, 4]);
		await set(16);
		expect((await st()).status).toBe('Printing');
		expect((await st()).printingComps ?? null).toBeNull();
		await set(1);
		expect((await st()).printingComps).toEqual([0]);
	});
	it('also changes the list of the running job linked to the part', async () => {
		const jobId = await startJob();
		await link(jobId, 2);
		await set(6);
		expect(await jobComps()).toEqual([0, 1, 2, 3, 4, 5]);
	});
	it('refuses a part that is not printing, bad counts, real pieces and several parts', async () => {
		expect(await code(() => set(2))).toBe(400);
		await start([0, 1]);
		for (const bad of [0, 17, 2.5, '3', null, undefined])
			expect(await code(() => set(bad)), String(bad)).toBe(400);
		expect(await code(() => set(2, [T, H]))).toBe(400);
		await printingAction(db, buildId, 'owner', { action: 'start', slugs: [H], comps: [0, 1] });
		expect(await code(() => set(1, [H]))).toBe(400);
		expect((await st()).printingComps).toEqual([0, 1]);
	});
	it('is an activity with a sentence', async () => {
		await start([0, 1]);
		await set(3);
		const a = (await db.select().from(activity)).find((x) => x.kind === 'printing.pieces')!;
		expect(a.payload).toMatchObject({ slugs: [T], count: 3, of: 16 });
		const v = await view();
		expect(
			describeActivity(
				v.activity.find((x) => x.kind === 'printing.pieces')!,
				v
			)
		).toMatch(/changed the print to 3 of 16 pieces of Tires/);
	});
	it('a viewer cannot change it', async () => {
		await start([0, 1]);
		expect(
			await code(() =>
				printingAction(db, buildId, 'viewer', { action: 'setPieces', slugs: [T], count: 2 })
			)
		).toBe(403);
	});
});

describe('copiesOnlyPart', () => {
	it('is the tires alone on their plate, with two or more left', async () => {
		const v = await view();
		expect(copiesOnlyPart(v, 23)).toMatchObject({ slug: T, of: 16, name: 'Tires' });
		expect(copiesOnlyPart(v, 23)!.left).toHaveLength(16);
		// real named pieces, a plate of several parts, an unknown plate
		expect(copiesOnlyPart(v, 18)).toBeNull();
		expect(copiesOnlyPart(v, 1)).toBeNull();
		expect(copiesOnlyPart(v, 999)).toBeNull();
	});
	it('is gone with one tire left or once the part is printed', async () => {
		await addRun(db, buildId, 'owner', {
			date: '2026-03-01',
			result: 'Success',
			plateNumber: 23,
			partSlug: T,
			comps: Array.from({ length: 15 }, (_, i) => i)
		});
		expect(copiesOnlyPart(await view(), 23)).toBeNull();
	});
});

describe('one print of the tires at a time', () => {
	let n = 0;
	/** A second link printer with its own running job nobody linked. */
	const secondJob = async () => {
		n += 1;
		const p2 = (
			await createPrinter(db, 'org1', 'owner', {
				name: `Second printer ${n}`,
				kind: 'elegoo-sdcp',
				secrets: { shareLink: `https://shared-bbbbbbbb${n}222.octoeverywhere.com` },
				catalogId: 'elegoo-centauri-carbon'
			})
		).id;
		const [row] = await db
			.insert(printerJobs)
			.values({ printerId: p2, fileName: 'other.gcode', status: 'printing', startedAt: at(6) })
			.returning();
		return row.id;
	};
	const buildOf = async (id: string) =>
		(await first(db.select().from(printerJobs).where(eq(printerJobs.id, id))))!;
	it('a second job is refused with a 409 while the first is running, and its own count can change', async () => {
		const a = await startJob();
		await link(a, 2);
		const b = await secondJob();
		expect(await code(() => link(b, 3))).toBe(409);
		expect(await code(() => link(b))).toBe(409);
		expect((await buildOf(b)).buildId).toBeNull();
		await expect(link(a, 4)).resolves.toBeUndefined();
		expect((await buildOf(a)).comps).toEqual([0, 1, 2, 3]);
	});
	it('stays refused while the first job is finished but not logged, and is free once it is logged', async () => {
		const a = await startJob();
		await link(a, 2);
		await finish('done', 100);
		const b = await secondJob();
		expect(await code(() => link(b, 3))).toBe(409);
		await confirmJobRuns(db, a, 'org1', 'owner', { result: 'Success' });
		await link(b, 3);
		expect((await buildOf(b)).comps).toEqual([2, 3, 4]);
	});
	it('a dismissed first job frees the plate too', async () => {
		const a = await startJob();
		await link(a, 2);
		await finish('failed', 40);
		await db.update(printerJobs).set({ runId: 'dismissed' }).where(eq(printerJobs.id, a));
		await expect(link(await secondJob(), 2)).resolves.toBeUndefined();
	});
	it('two simultaneous links of two jobs: exactly one wins, the other is a 409', async () => {
		const a = await startJob();
		const b = await secondJob();
		const results = await Promise.allSettled([link(a, 2), link(b, 3)]);
		expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
		const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
		expect((failed.reason as ApiError).status).toBe(409);
		const linked = (await jobs()).filter((j) => j.buildId);
		expect(linked).toHaveLength(1);
		expect((await view()).state[T].printingComps).toEqual(linked[0].comps);
	});
	it('a job linked by file name is not linked while the tires are on another job', async () => {
		await link(await startJob(), 2);
		const p2 = (
			await createPrinter(db, 'org1', 'owner', {
				name: 'Auto printer',
				kind: 'elegoo-sdcp',
				secrets: { shareLink: 'https://shared-cccccccc3333.octoeverywhere.com' },
				catalogId: 'elegoo-centauri-carbon'
			})
		).id;
		await processStatus(db, p2, { ...printing(5, 300), fileName: 'Plate 23 tires.gcode' }, at(7));
		const j = (await jobs()).find((x) => x.printerId === p2)!;
		expect(j.buildId).toBeNull();
		expect(await jobComps()).toEqual([0, 1]);
	});
});

describe('grams of a counted job', () => {
	const full = async () => plateRunGrams(await view(), 23)!;
	it("2 of 16 logs the pieces' share, not the whole plate", async () => {
		const a = await startJob();
		await link(a, 2);
		await finish('done', 100);
		await confirmJobRuns(db, a, 'org1', 'owner', { result: 'Success' });
		expect((await runs())[0].grams).toBeCloseTo((await full()) / 8, 1);
		expect((await runs())[0].grams!).toBeLessThan((await full()) / 4);
	});
	it('typed grams win over the share', async () => {
		const a = await startJob();
		await link(a);
		await finish('done', 100);
		await confirmJobRuns(db, a, 'org1', 'owner', { result: 'Success', count: 4, grams: 77 });
		expect((await runs())[0].grams).toBe(77);
	});
	it('a count on the confirm step without typed grams: 4 of 16 is a quarter of the plate', async () => {
		const a = await startJob();
		await link(a);
		await finish('done', 100);
		await confirmJobRuns(db, a, 'org1', 'owner', { result: 'Success', count: 4 });
		expect((await runs())[0].grams).toBeCloseTo((await full()) / 4, 1);
	});
	it('a job that took all 16 logs the whole plate', async () => {
		const a = await startJob();
		await link(a);
		await finish('done', 100);
		await confirmJobRuns(db, a, 'org1', 'owner', { result: 'Success' });
		expect((await runs())[0].grams).toBeCloseTo(await full(), 1);
	});
	it('a hand log keeps the grams it is sent (the prefill is the log sheet job)', async () => {
		await addRun(db, buildId, 'owner', {
			date: '2026-03-01',
			result: 'Success',
			plateNumber: 23,
			partSlug: T,
			comps: [0, 1],
			grams: null
		});
		expect((await runs())[0].grams).toBeNull();
	});
});

describe('the tire total shrinking under stored indexes', () => {
	it('loads the view and still mutates when a stored piece index is past the new total', async () => {
		await printingAction(db, buildId, 'owner', { action: 'start', slugs: [T], comps: [9, 10] });
		await db.insert(printerJobs).values({
			printerId,
			buildId,
			plateNumber: 23,
			partSlugs: [T],
			comps: [12],
			fileName: 'x.gcode',
			status: 'printing',
			startedAt: at(6)
		});
		const row = (await db.select().from(templatePrintGeometry)).find((g) => g.slug === T)!;
		const fp = row.footprint as { pieces: { copies: number }[] };
		await db
			.update(templatePrintGeometry)
			.set({
				footprint: { ...fp, pieces: [{ ...fp.pieces[0], copies: 8 }, ...fp.pieces.slice(1)] }
			} as never)
			.where(eq(templatePrintGeometry.slug, T));
		expect((await view()).parts.find((p) => p.slug === T)!.components).toHaveLength(8);
		await expect(
			printingAction(db, buildId, 'owner', {
				action: 'setStart',
				slugs: [T],
				when: new Date().toISOString()
			})
		).resolves.not.toThrow();
		await expect(
			printingAction(db, buildId, 'owner', { action: 'stop', slugs: [T] })
		).resolves.not.toThrow();
		expect((await db.select().from(buildParts)).length).toBeGreaterThan(0);
	});
});

describe('kitRunsBySlug', () => {
	it('skips a malformed layout row instead of throwing', () => {
		const rows = [
			{ runs: 2, parts: [T] },
			{ runs: 3, parts: undefined as unknown as string[] },
			{ runs: 1, parts: null as unknown as string[] }
		];
		expect(kitRunsBySlug(rows).get(T)).toBe(2);
	});
});
