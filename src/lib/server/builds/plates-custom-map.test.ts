import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
// `rmSync` of an upload's folder can be made to fail (the flag), to prove a failed cleanup never fails an apply
const rm = vi.hoisted(() => ({ fail: false }));
vi.mock('node:fs', async (orig) => {
	const m = await orig<typeof import('node:fs')>();
	return {
		...m,
		rmSync: (p: Parameters<typeof m.rmSync>[0], o?: Parameters<typeof m.rmSync>[1]) => {
			if (rm.fail && String(p).includes('/3mf/')) throw new Error('rm failed');
			return m.rmSync(p, o);
		}
	};
});
import { subscribeBuildEvents } from '../events';
import { timeStats } from '#lib/domain/accounting.ts';
import { isCustomPlate, MAX_RUNS } from '#lib/domain/custom.ts';
import { slimThreeMf } from '#lib/client/threemf-slim-core.ts';
import { ApiError } from '../access';
import { uploadsDir } from '../config';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import {
	buildCustomPieces,
	buildPlates,
	buildUploads,
	member,
	organization,
	printerJobs,
	printRuns,
	templates,
	user
} from '../db/schema';
import { createPrinter } from '../printers/store';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { parseThreeMfBytes } from '../threemf';
import { makeProjectThreeMf, type FixtureOptions } from '../threemf/fixtures';
import { addRun, setPartStatus, skipParts, updatePlate } from './actions';
import { addCustomPiece } from './custom-pieces';
import { createBuild } from './create';
import {
	applyUpload,
	createUpload,
	discardUpload,
	plateThumbnailFile,
	setPlateLayout,
	suggestUpload,
	uploadDir
} from './plates';
import { BuildStartedError } from './started-guard';
import { loadBuildView } from './view';

// A sliced file's plate mapped to one of the build's custom parts: written at its file plate number
// ("Use these plates") or updated in place ("Keep my plates").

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
	await db
		.insert(organization)
		.values({ id: 'org2', name: 'Other team', slug: 'other', createdAt: new Date() });
	for (const u of ['owner', 'viewer', 'owner2'])
		await db
			.insert(user)
			.values({ id: u, name: `User ${u}`, email: `${u}@example.test`, createdAt: new Date() });
	for (const [id, org, u, role] of [
		['m1', orgId, 'owner', 'owner'],
		['m2', orgId, 'viewer', 'viewer'],
		['m3', 'org2', 'owner2', 'owner']
	])
		await db
			.insert(member)
			.values({ id, organizationId: org, userId: u, role, createdAt: new Date() });
});

const mk = async (org = orgId, userId = 'owner') =>
	await createBuild(db, { organizationId: org, templateId, designId: null, name: 'B' }, userId);
const view = async (id: string, userId = 'owner') => (await loadBuildView(db, id, userId))!;
const customPlates = async (id: string) => (await view(id)).plates.filter(isCustomPlate);
const status = async (fn: () => unknown) => {
	try {
		await fn();
	} catch (e) {
		if (e instanceof ApiError) return e.status;
		throw e;
	}
	return 0;
};

async function uploadBytes(id: string, bytes: Uint8Array, name = 'f.3mf', userId = 'owner') {
	return await createUpload(
		db,
		id,
		userId,
		{ name, size: bytes.length },
		await parseThreeMfBytes(bytes),
		await view(id, userId)
	);
}
async function upload(id: string, o: FixtureOptions, name = 'f.3mf', userId = 'owner') {
	return await uploadBytes(id, makeProjectThreeMf(o), name, userId);
}
/** A custom part made from a one-plate file: "Beta bar" (primary, 2 h, 30 g). */
async function withPart(id: string, name = 'Beta bar', prediction = 7200, userId = 'owner') {
	const up = await upload(
		id,
		{
			sliced: true,
			filamentTypes: ['PETG'],
			plates: [
				{
					name: 'BAR',
					prediction,
					weight: 30,
					filaments: { 1: 30 },
					objects: [{ name: 'Beta bar' }]
				}
			]
		},
		'f.3mf',
		userId
	);
	const r = await addCustomPiece(db, id, userId, up.uploadId, {
		name,
		filamentMap: { '1': 'primary' }
	});
	const piece = (await view(id, userId)).customPieces.find((c) => c.id === r.pieceId)!;
	return { r, piece, slug: piece.parts[0] };
}
/** A three-plate file: kit part, the custom part's plate, another kit part. */
const midFile = (o: Partial<FixtureOptions> = {}): FixtureOptions => ({
	sliced: true,
	filamentTypes: ['PETG', 'TPU'],
	plates: [
		{
			name: 'LEFT',
			prediction: 3600,
			weight: 10,
			filaments: { 1: 10 },
			objects: [{ name: '3DTMT A1 HANDLE LEFT REV A.STEP' }]
		},
		{
			name: 'BAR V2',
			prediction: 5400,
			weight: 42,
			filaments: { 1: 30, 2: 12 },
			objects: [{ name: 'Beta bar v2' }]
		},
		{
			name: 'RIGHT',
			prediction: 1800,
			weight: 8,
			filaments: { 1: 8 },
			objects: [{ name: '3DTMT A1 HANDLE RIGHT REV A.STEP' }]
		}
	],
	...o
});
const keys = (up: Awaited<ReturnType<typeof upload>>) =>
	up.summary.plates.map((p) => `${p.index}:${p.objects[0].id}`);
const apply = async (id: string, uploadId: string, body: Record<string, unknown>) =>
	await applyUpload(db, id, 'owner', uploadId, {
		filamentMap: { '1': 'primary', '2': 'soft' },
		...body
	});

describe('Use these plates: a file plate for a custom part', () => {
	it("puts the custom part at its file plate number, keeps what is the part's, replaces its old plate", async () => {
		const id = await mk();
		const { piece, slug, r } = await withPart(id);
		const oldNumber = piece.plates[0];
		// the part keeps a print log, a status and its color
		await setPartStatus(db, id, 'owner', slug, { status: 'Printed' });
		await addRun(db, id, 'owner', {
			date: '2026-03-01',
			result: 'Success',
			partSlug: slug,
			grams: 5
		});
		const other = await withPart(id, 'Other piece');
		const up = await upload(id, midFile());
		const [k1, k2, k3] = keys(up);
		const res = await apply(id, up.uploadId, {
			confirm: true,
			mapping: { [k1]: 'handle-left', [k2]: slug, [k3]: 'handle-right' }
		});
		expect(res).toMatchObject({ plates: 3, customPlates: 1, skipped: 0 });
		const v = await view(id);
		expect(v.plates.map((p) => p.number)).toEqual([1, 2, 3, 4]);
		// plate 2 is the custom part's: file name, time, grams per colour, picture
		const p2 = v.plates[1];
		expect(p2).toMatchObject({
			number: 2,
			name: 'BAR V2',
			source: `custom:${r.pieceId}`,
			parts: [slug],
			estSeconds: 5400,
			estSource: 'slicer',
			slicerGrams: 42,
			gramsSource: 'file',
			runs: 1,
			perPartRuns: false
		});
		expect(p2.filamentGrams).toEqual({ primary: 30, soft: 12 });
		const thumb = await plateThumbnailFile(db, id, 'owner', 2);
		expect(thumb && existsSync(thumb)).toBe(true);
		expect(thumb).toBe(join(uploadsDir(), `plates/${id}/${slug}.png`));
		// the upload's folder is gone once the plates are written (the copies were made first)
		expect(existsSync(uploadDir(up.uploadId))).toBe(false);
		// the old plate is gone (the piece has one plate) and the other custom piece went after the last number
		expect((await customPlates(id)).filter((p) => p.parts[0] === slug)).toHaveLength(1);
		expect(oldNumber).not.toBe(2);
		expect(v.plates[3]).toMatchObject({ number: 4, parts: [other.slug] });
		expect(v.plates[0].source).toMatch(/^upload:/);
		expect(v.plates[2].source).toMatch(/^upload:/);
		// the part keeps its status, log, colour, piece and place in the lists
		expect(v.state[slug].status).toBe('Printed');
		expect(v.runs.filter((x) => x.partSlug === slug)).toHaveLength(1);
		const cp = v.customPieces.find((c) => c.id === r.pieceId)!;
		expect(cp.parts).toEqual([slug]);
		expect(cp.plates).toEqual([2]);
		// (jsonb orders keys by length, so the order of roles is not the file's)
		expect(cp.colors[0].roles.map((r) => r.role)).toContain('primary');
		expect(v.parts.find((p) => p.slug === slug)).toMatchObject({
			section: 'Custom',
			custom: { pieceId: r.pieceId }
		});
		// totals count the custom plate once with the file's numbers
		const t = timeStats(v).totalSec;
		expect(t).toBe(3600 + 5400 + 1800 + 7200);
	});

	it('carries a typed time and typed grams of the old plate, with the plate rewritten', async () => {
		const id = await mk();
		const { piece, slug } = await withPart(id);
		await updatePlate(db, id, 'owner', piece.plates[0], {
			manualEstSeconds: 9000,
			slicerGrams: 55
		});
		const up = await upload(id, midFile());
		const [k1, k2] = keys(up);
		await apply(id, up.uploadId, { mapping: { [k1]: 'handle-left', [k2]: slug } });
		const p = (await view(id)).plates.find((x) => x.parts[0] === slug)!;
		expect(p.number).toBe(2);
		expect(p).toMatchObject({
			estSeconds: 9000,
			estSource: 'manual',
			slicerGrams: 55,
			gramsSource: 'user'
		});
		// the file's own seconds are stored under the typed ones
		const row = (await first(
			db
				.select()
				.from(buildPlates)
				.where(and(eq(buildPlates.buildId, id), eq(buildPlates.number, 2)))
		))!;
		expect(row.estSeconds).toBe(5400);
	});

	it('leaves custom plates the file does not map after the highest number, in order, unchanged', async () => {
		const id = await mk();
		const a = await withPart(id, 'A', 1000);
		const b = await withPart(id, 'B', 2000);
		const up = await upload(id, midFile());
		const [k1, k2] = keys(up);
		await apply(id, up.uploadId, { mapping: { [k1]: 'handle-left', [k2]: b.slug } });
		const v = await view(id);
		expect(v.plates.map((p) => [p.number, p.parts[0]])).toEqual([
			[1, 'handle-left'],
			[2, b.slug],
			[3, a.slug]
		]);
		expect(v.plates[2]).toMatchObject({ estSeconds: 1000, name: 'A' });
	});

	it('refuses a plate that mixes a custom part with kit parts, and two plates for one custom part, and changes nothing', async () => {
		const id = await mk();
		const { slug } = await withPart(id);
		const up = await upload(id, {
			sliced: true,
			filamentTypes: ['PETG'],
			plates: [
				{
					name: 'MIX',
					prediction: 100,
					objects: [{ name: '3DTMT A1 HANDLE LEFT REV A.STEP' }, { name: 'Beta bar' }]
				},
				{ name: 'B', prediction: 100, objects: [{ name: 'Beta bar 2' }] }
			]
		});
		const before = JSON.stringify((await view(id)).plates);
		const [o1, o2] = up.summary.plates[0].objects.map((o) => `1:${o.id}`);
		const [p2] = keys({
			...up,
			summary: { ...up.summary, plates: [up.summary.plates[1]] }
		} as typeof up);
		expect(
			await status(() => apply(id, up.uploadId, { mapping: { [o1]: 'handle-left', [o2]: slug } }))
		).toBe(400);
		await expect(
			apply(id, up.uploadId, { mapping: { [o1]: slug, [o2]: slug, [p2]: slug } })
		).rejects.toThrow(/already on plate 1/);
		expect(JSON.stringify((await view(id)).plates)).toBe(before);
		// a refused apply keeps the upload folder (the review can go on)
		expect(existsSync(uploadDir(up.uploadId))).toBe(true);
		expect(
			await status(() =>
				apply(id, up.uploadId, { mapping: { [o1]: slug, [o2]: slug, [p2]: 'handle-right' } })
			)
		).toBe(0);
	});

	it("refuses a custom slug that is not one of this build's active custom parts", async () => {
		const mine = await mk();
		const theirs = await mk();
		const foreign = await withPart(theirs, 'Theirs');
		const { slug } = await withPart(mine);
		const up = await upload(mine, midFile());
		const [k1, k2] = keys(up);
		for (const bad of [foreign.slug, 'custom-deadbeef', '__proto__', 'constructor'])
			expect(
				await status(() =>
					apply(mine, up.uploadId, { mapping: { [k1]: 'handle-left', [k2]: bad } })
				)
			).toBe(400);
		// a custom part marked Not printing is not offered either
		await skipParts(db, mine, 'owner', { slugs: [slug], skip: true });
		expect(
			await status(() => apply(mine, up.uploadId, { mapping: { [k1]: 'handle-left', [k2]: slug } }))
		).toBe(400);
		// a viewer cannot change the plates
		expect(
			await status(() => applyUpload(db, mine, 'viewer', up.uploadId, { mapping: { [k2]: slug } }))
		).toBe(403);
	});

	it("refuses a custom slug of another team's build, in both modes, and writes nothing", async () => {
		const mine = await mk();
		const theirs = await mk('org2', 'owner2');
		const foreign = await withPart(theirs, 'Theirs', 7200, 'owner2');
		const { slug } = await withPart(mine);
		const up = await upload(mine, midFile());
		const [k1, k2] = keys(up);
		const before = JSON.stringify((await view(mine)).plates);
		const theirPlates = JSON.stringify((await view(theirs, 'owner2')).plates);
		for (const mode of ['plates', 'template'])
			expect(
				await status(() =>
					apply(mine, up.uploadId, { mode, mapping: { [k1]: 'handle-left', [k2]: foreign.slug } })
				)
			).toBe(400);
		expect(JSON.stringify((await view(mine)).plates)).toBe(before);
		expect(JSON.stringify((await view(theirs, 'owner2')).plates)).toBe(theirPlates);
		expect(existsSync(join(uploadsDir(), `plates/${mine}/${foreign.slug}.png`))).toBe(false);
		// and the other team's member cannot apply my upload to my build at all
		expect(
			await status(() =>
				applyUpload(db, mine, 'owner2', up.uploadId, { mapping: { [k2]: foreign.slug } })
			)
		).toBe(404);
		// my own custom slug still works
		expect(
			(await apply(mine, up.uploadId, { mapping: { [k1]: 'handle-left', [k2]: slug } }))
				.customPlates
		).toBe(1);
	});

	it('does not add a plate, a custom part or a run: the caps and the run total see the same numbers', async () => {
		const id = await mk();
		const { slug } = await withPart(id);
		await addRun(db, id, 'owner', {
			date: '2026-03-01',
			result: 'Success',
			partSlug: slug,
			grams: 1
		});
		const v0 = await view(id);
		const parts0 = v0.customPieces.length;
		const customN0 = (await customPlates(id)).length;
		const runs0 = v0.runs.length;
		const up = await upload(id, midFile());
		const [k1, k2] = keys(up);
		await apply(id, up.uploadId, { confirm: true, mapping: { [k1]: 'handle-left', [k2]: slug } });
		const v = await view(id);
		expect(v.customPieces.length).toBe(parts0);
		expect((await customPlates(id)).length).toBe(customN0);
		expect(v.runs.length).toBe(runs0);
	});

	it('refuses to remove every kit plate when only custom parts are mapped', async () => {
		const id = await mk();
		const { slug } = await withPart(id);
		const kitBefore = (await view(id)).plates.filter((p) => !isCustomPlate(p)).length;
		expect(kitBefore).toBeGreaterThan(0);
		const up = await upload(id, midFile());
		const [, k2] = keys(up);
		await expect(apply(id, up.uploadId, { mapping: { [k2]: slug } })).rejects.toThrow(
			/Only custom parts are mapped/
		);
		expect((await view(id)).plates.filter((p) => !isCustomPlate(p))).toHaveLength(kitBefore);
	});

	it('is covered by the started guard: a part Printing by hand needs confirm, a live job refuses', async () => {
		const id = await mk();
		const { slug } = await withPart(id);
		const up = await upload(id, midFile());
		const [k1, k2] = keys(up);
		const mapping = { [k1]: 'handle-left', [k2]: slug };
		await setPartStatus(db, id, 'owner', slug, { status: 'Printing' });
		await expect(apply(id, up.uploadId, { mapping })).rejects.toThrow(BuildStartedError);
		expect((await view(id)).plates.some((p) => p.name === 'BAR V2')).toBe(false);
		const printerId = (
			await createPrinter(db, orgId, 'owner', {
				name: 'Shop',
				kind: 'elegoo-sdcp',
				secrets: { shareLink: 'https://shared-aaaaaaaa1111.octoeverywhere.com' },
				catalogId: 'elegoo-centauri-carbon'
			})
		).id;
		await db.insert(printerJobs).values({
			printerId,
			buildId: id,
			plateNumber: (await view(id)).customPieces[0].plates[0],
			partSlugs: [slug],
			status: 'printing',
			startedAt: new Date()
		});
		await expect(apply(id, up.uploadId, { mapping, confirm: true })).rejects.toThrow(
			/is printing on Shop/
		);
		await db.delete(printerJobs);
		expect((await apply(id, up.uploadId, { mapping, confirm: true })).customPlates).toBe(1);
	});

	it('converts plate-attached logs of the old custom plate first, as for kit plates', async () => {
		const id = await mk();
		const { piece, slug } = await withPart(id);
		await addRun(db, id, 'owner', {
			date: '2026-03-01',
			result: 'Success',
			plateNumber: piece.plates[0],
			grams: 9
		});
		const up = await upload(id, midFile());
		const [k1, k2] = keys(up);
		const mapping = { [k1]: 'handle-left', [k2]: slug };
		expect(await status(() => apply(id, up.uploadId, { mapping }))).toBe(409);
		await apply(id, up.uploadId, { mapping, convertRuns: true });
		const runs = await db.select().from(printRuns).where(eq(printRuns.buildId, id));
		expect(runs.every((x) => x.plateNumber === null)).toBe(true);
		expect(runs.map((x) => x.partSlug)).toContain(slug);
	});

	it('a later layout change puts custom plates after the kit plates again', async () => {
		const id = await mk();
		const { slug } = await withPart(id);
		const up = await upload(id, midFile());
		const [k1, k2] = keys(up);
		await apply(id, up.uploadId, { mapping: { [k1]: 'handle-left', [k2]: slug } });
		expect((await view(id)).plates[1].parts[0]).toBe(slug);
		const key = 'xpa';
		await setPlateLayout(db, id, 'owner', { key, confirm: true });
		const v = await view(id);
		const last = v.plates[v.plates.length - 1];
		expect(last.parts[0]).toBe(slug);
		expect(v.plates.filter((p) => !isCustomPlate(p)).length).toBe(v.plates.length - 1);
	});

	it('maps the same way from a slimmed file (what the browser uploads)', async () => {
		const id = await mk();
		const { slug } = await withPart(id);
		const full = makeProjectThreeMf(midFile());
		const slim = await slimThreeMf(new Blob([full as BlobPart]), { measure: false });
		const bytes = new Uint8Array(await slim.blob.arrayBuffer());
		const up = await uploadBytes(id, bytes, 'slim.3mf');
		const [k1, k2, k3] = keys(up);
		const s = suggestUpload(await view(id), up.summary);
		expect(s.mapping[k2]).toBe(slug);
		const res = await apply(id, up.uploadId, {
			confirm: true,
			mapping: { [k1]: 'handle-left', [k2]: slug, [k3]: 'handle-right' }
		});
		expect(res).toMatchObject({ plates: 3, customPlates: 1 });
		const p = (await view(id)).plates.find((x) => x.parts[0] === slug)!;
		expect(p).toMatchObject({ number: 2, name: 'BAR V2', estSeconds: 5400, slicerGrams: 42 });
		expect(p.filamentGrams).toEqual({ primary: 30, soft: 12 });
		const thumb = await plateThumbnailFile(db, id, 'owner', 2);
		expect(thumb && existsSync(thumb)).toBe(true);
	});

	it('a thumbnail that cannot be copied after the commit is logged, not thrown, and the plates stay', async () => {
		const id = await mk();
		const { slug } = await withPart(id);
		const up = await upload(id, midFile());
		const [k1, k2] = keys(up);
		// a folder where the custom picture goes: only that copy fails, and only after the commit
		const { mkdirSync, rmSync } = await import('node:fs');
		rmSync(join(uploadsDir(), 'plates', id, `${slug}.png`), { force: true });
		mkdirSync(join(uploadsDir(), 'plates', id, `${slug}.png`), { recursive: true });
		const res = await apply(id, up.uploadId, { mapping: { [k1]: 'handle-left', [k2]: slug } });
		expect(res.customPlates).toBe(1);
		const v = await view(id);
		expect(v.plates.find((p) => p.parts[0] === slug)).toMatchObject({ number: 2 });
		const row = (await first(
			db.select().from(buildUploads).where(eq(buildUploads.id, up.uploadId))
		))!;
		expect(row.status).toBe('applied');
		rmSync(join(uploadsDir(), 'plates', id, `${slug}.png`), { recursive: true, force: true });
	});
});

describe('Keep my plates: a file plate for a custom part', () => {
	it('updates the custom plate in place: time, grams, picture; not number, name or runs', async () => {
		const id = await mk();
		const { piece, slug } = await withPart(id);
		const n = piece.plates[0];
		const before = await view(id);
		const kitSources = before.plates.filter((p) => !isCustomPlate(p)).map((p) => p.source);
		const up = await upload(id, midFile());
		const [k1, k2] = keys(up);
		const res = await apply(id, up.uploadId, {
			mode: 'template',
			mapping: { [k1]: 'handle-left', [k2]: slug }
		});
		expect(res).toMatchObject({ mode: 'template', customPlates: 1, plates: 0 });
		const v = await view(id);
		const p = v.plates.find((x) => x.parts[0] === slug)!;
		expect(p).toMatchObject({
			number: n,
			name: 'Beta bar',
			estSeconds: 5400,
			slicerGrams: 42,
			gramsSource: 'file',
			runs: 1
		});
		expect(p.filamentGrams).toEqual({ primary: 30, soft: 12 });
		expect(await plateThumbnailFile(db, id, 'owner', n)).toBeTruthy();
		expect(existsSync(uploadDir(up.uploadId))).toBe(false);
		expect(v.plates.filter((x) => !isCustomPlate(x)).map((x) => x.source)).toEqual(kitSources);
		const piece2 = (await first(
			db.select().from(buildCustomPieces).where(eq(buildCustomPieces.id, piece.id))
		))!;
		expect(piece2.sliced).toBe(true);
	});

	it('a typed time and typed grams win', async () => {
		const id = await mk();
		const { piece, slug } = await withPart(id);
		await updatePlate(db, id, 'owner', piece.plates[0], {
			manualEstSeconds: 9000,
			slicerGrams: 55
		});
		const up = await upload(id, midFile());
		const [k1, k2] = keys(up);
		await apply(id, up.uploadId, {
			mode: 'template',
			mapping: { [k1]: 'handle-left', [k2]: slug }
		});
		const p = (await view(id)).plates.find((x) => x.parts[0] === slug)!;
		expect(p).toMatchObject({
			estSeconds: 9000,
			estSource: 'manual',
			slicerGrams: 55,
			gramsSource: 'user'
		});
	});

	it('works with only a custom part mapped, and refuses the same rules', async () => {
		const id = await mk();
		const { slug } = await withPart(id);
		const up = await upload(id, midFile());
		const [k1, k2, k3] = keys(up);
		expect(
			await status(() =>
				apply(id, up.uploadId, { mode: 'template', mapping: { [k2]: slug, [k3]: slug } })
			)
		).toBe(400);
		expect(
			await status(() =>
				apply(id, up.uploadId, {
					mode: 'template',
					mapping: { [k1]: 'handle-left', [k2]: slug, [k3]: 'foreign' }
				})
			)
		).toBe(400);
		expect(
			(await apply(id, up.uploadId, { mode: 'template', mapping: { [k2]: slug } })).customPlates
		).toBe(1);
	});
});

describe('the matcher suggestion', () => {
	it('preselects a custom part named like the object, never on a weak match', async () => {
		const id = await mk();
		const { slug } = await withPart(id, 'Beta bar v2');
		const up = await upload(id, midFile());
		const [k1, k2, k3] = keys(up);
		const s = suggestUpload(await view(id), up.summary);
		expect(s.mapping[k2]).toBe(slug);
		expect(s.matches[k2].confidence).toBeGreaterThanOrEqual(0.8);
		expect(s.mapping[k1]).toBe('handle-left');
		expect(s.mapping[k3]).toBe('handle-right');
		// the colour tally knows the custom part's role
		expect(s.filamentMap['1']).toBeTruthy();
	});

	it("never suggests another team's custom part", async () => {
		const mine = await mk();
		const theirs = await mk('org2', 'owner2');
		await withPart(theirs, 'Beta bar v2', 7200, 'owner2');
		const up = await upload(mine, midFile());
		const [, k2] = keys(up);
		const s = suggestUpload(await view(mine), up.summary);
		expect(s.mapping[k2]).toBeNull();
	});
});

describe('what a file writes into the plates', () => {
	it("caps a custom plate's runs from the file's hint at the custom-part limit; kit plates keep the hint", async () => {
		const id = await mk();
		const { slug } = await withPart(id);
		const f = midFile();
		f.plates![0].name = 'LEFT (x50)';
		f.plates![1].name = 'BAR V2 (x50)';
		const up = await upload(id, f);
		const [k1, k2] = keys(up);
		await apply(id, up.uploadId, { mapping: { [k1]: 'handle-left', [k2]: slug } });
		const v = await view(id);
		expect(v.plates.find((p) => p.parts[0] === slug)!.runs).toBe(MAX_RUNS);
		expect(v.plates.find((p) => p.parts[0] === 'handle-left')!.runs).toBe(50);
	});

	it('stores a cleaned, capped plate name for kit and custom plates', async () => {
		const id = await mk();
		const { slug } = await withPart(id);
		const f = midFile();
		const [rlo, zwsp, nel] = [0x202e, 0x200b, 0x85].map((c) => String.fromCodePoint(c));
		f.plates![0].name = `${rlo}LEFT${zwsp}${nel} ${'x'.repeat(200)}`;
		f.plates![1].name = `${rlo}${zwsp}`;
		const up = await upload(id, f);
		expect(up.summary.plates[0].name).toBe(`LEFT ${'x'.repeat(75)}`);
		expect(up.summary.plates[1].name).toBe('Plate 2');
		const [k1, k2] = keys(up);
		await apply(id, up.uploadId, { mapping: { [k1]: 'handle-left', [k2]: slug } });
		const v = await view(id);
		expect(v.plates[0].name).toBe(`LEFT ${'x'.repeat(75)}`);
		expect(v.plates[1].name).toBe('Plate 2');
	});
});

describe('file work follows the commit', () => {
	afterEach(() => vi.restoreAllMocks());
	const uploadStatus = async (uploadId: string) =>
		(
			await first(
				db
					.select({ s: buildUploads.status })
					.from(buildUploads)
					.where(eq(buildUploads.id, uploadId))
			)
		)?.s;

	it('keeps the upload folder when the apply is refused, and removes it after both modes', async () => {
		const id = await mk();
		const { slug } = await withPart(id);
		const up = await upload(id, midFile());
		const [k1, k2, k3] = keys(up);
		// refused (the custom part on two plates): nothing changes, the folder is still there
		expect(
			await status(() => apply(id, up.uploadId, { mapping: { [k2]: slug, [k3]: slug } }))
		).toBe(400);
		expect(existsSync(uploadDir(up.uploadId))).toBe(true);
		expect(await uploadStatus(up.uploadId)).toBe('parsed');
		await apply(id, up.uploadId, { mapping: { [k1]: 'handle-left', [k2]: slug } });
		expect(existsSync(uploadDir(up.uploadId))).toBe(false);
		expect(await plateThumbnailFile(db, id, 'owner', 2)).toBeTruthy();
		// template mode
		const up2 = await upload(id, midFile());
		const [, m2] = keys(up2);
		await apply(id, up2.uploadId, { mode: 'template', mapping: { [m2]: slug } });
		expect(existsSync(uploadDir(up2.uploadId))).toBe(false);
		expect(await plateThumbnailFile(db, id, 'owner', 2)).toBeTruthy();
	});

	it('a thumbnail that cannot be copied is logged and skipped, the apply still succeeds', async () => {
		const id = await mk();
		const { slug } = await withPart(id);
		const up = await upload(id, midFile());
		const [k1, k2] = keys(up);
		// a directory where the picture should go: the copy fails
		rmSync(join(uploadsDir(), `plates/${id}/${slug}.png`), { force: true });
		mkdirSync(join(uploadsDir(), `plates/${id}/${slug}.png`), { recursive: true });
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const res = await apply(id, up.uploadId, { mapping: { [k1]: 'handle-left', [k2]: slug } });
		expect(res.customPlates).toBe(1);
		expect(log).toHaveBeenCalledWith(
			expect.stringContaining('thumbnail not written'),
			expect.anything()
		);
		expect((await view(id)).plates.find((p) => p.parts[0] === slug)).toMatchObject({ number: 2 });
		expect(await uploadStatus(up.uploadId)).toBe('applied');
		expect(existsSync(uploadDir(up.uploadId))).toBe(false);
	});

	it('runs the file work when something after the commit throws (the SSE publish)', async () => {
		const id = await mk();
		const { slug } = await withPart(id);
		const up = await upload(id, midFile());
		const [k1, k2] = keys(up);
		const off = subscribeBuildEvents(id, () => {
			throw new Error('listener failed');
		});
		await expect(
			apply(id, up.uploadId, { mapping: { [k1]: 'handle-left', [k2]: slug } })
		).rejects.toThrow(/listener failed/);
		off();
		// the transaction had committed: the plates, the thumbnail and the folder removal all happened
		expect(await uploadStatus(up.uploadId)).toBe('applied');
		expect((await view(id)).plates.map((p) => p.number)).toContain(2);
		expect(await plateThumbnailFile(db, id, 'owner', 2)).toBeTruthy();
		expect(existsSync(uploadDir(up.uploadId))).toBe(false);
	});

	it('does not run it when the transaction rolls back after the callback finished', async () => {
		const id = await mk();
		const { slug } = await withPart(id);
		const before = JSON.stringify((await view(id)).plates);
		const up = await upload(id, midFile());
		const [k1, k2] = keys(up);
		rmSync(join(uploadsDir(), `plates/${id}/${slug}.png`), { force: true });
		// the activity row is written after the callback: a trigger makes that insert fail, so the whole
		// change rolls back (the test database is a private clone, dropped after each test)
		await db.execute(sql`
			CREATE FUNCTION no_activity_fn() RETURNS trigger AS $$
			BEGIN RAISE EXCEPTION 'no activity'; END $$ LANGUAGE plpgsql`);
		await db.execute(
			sql`CREATE TRIGGER no_activity BEFORE INSERT ON activity FOR EACH ROW EXECUTE FUNCTION no_activity_fn()`
		);
		await expect(
			apply(id, up.uploadId, { mapping: { [k1]: 'handle-left', [k2]: slug } })
		).rejects.toThrow();
		await db.execute(sql`DROP TRIGGER no_activity ON activity`);
		expect(await uploadStatus(up.uploadId)).toBe('parsed');
		expect(JSON.stringify((await view(id)).plates)).toBe(before);
		expect(existsSync(uploadDir(up.uploadId))).toBe(true);
		expect(existsSync(join(uploadsDir(), `plates/${id}/${slug}.png`))).toBe(false);
		// and the same upload can still be applied
		expect(
			(await apply(id, up.uploadId, { mapping: { [k1]: 'handle-left', [k2]: slug } })).customPlates
		).toBe(1);
	});
});

describe('discarding an upload', () => {
	const rowStatus = async (uploadId: string) =>
		(
			await first(
				db
					.select({ s: buildUploads.status })
					.from(buildUploads)
					.where(eq(buildUploads.id, uploadId))
			)
		)?.s;

	it('discards a parsed upload and removes its folder, once', async () => {
		const id = await mk();
		const up = await upload(id, midFile());
		expect(existsSync(uploadDir(up.uploadId))).toBe(true);
		await discardUpload(db, id, 'owner', up.uploadId);
		expect(await rowStatus(up.uploadId)).toBe('discarded');
		expect(existsSync(uploadDir(up.uploadId))).toBe(false);
		await discardUpload(db, id, 'owner', up.uploadId); // a retry changes nothing
		expect(await rowStatus(up.uploadId)).toBe('discarded');
	});

	it('a late discard cannot overwrite an applied upload or delete the folder an apply copies from', async () => {
		const id = await mk();
		const up = await upload(id, midFile());
		// the apply won the race: the row is applied, its folder is still being read
		await db
			.update(buildUploads)
			.set({ status: 'applied' })
			.where(eq(buildUploads.id, up.uploadId));
		writeFileSync(join(uploadDir(up.uploadId), 'marker'), 'x');
		await discardUpload(db, id, 'owner', up.uploadId);
		expect(await rowStatus(up.uploadId)).toBe('applied');
		expect(existsSync(join(uploadDir(up.uploadId), 'marker'))).toBe(true);
	});

	it('is refused for a viewer and for an upload of another build', async () => {
		const id = await mk();
		const other = await mk();
		const up = await upload(id, midFile());
		expect(await status(() => discardUpload(db, id, 'viewer', up.uploadId))).toBe(403);
		expect(await status(() => discardUpload(db, other, 'owner', up.uploadId))).toBe(404);
		expect(existsSync(uploadDir(up.uploadId))).toBe(true);
	});
});

describe('a summary read from a hostile file can be stored', () => {
	it('createUpload stores it in the jsonb column (no NUL, no lone surrogate reaches it)', async () => {
		const id = await mk();
		// a NUL and a lone surrogate in every text the file controls (jsonb rejects both)
		const BAD = '\u0000A&#xD83D;B';
		const RAW = '\u0000A\ud83dB';
		const up = await upload(
			id,
			{
				sliced: true,
				app: `Slicer${BAD}`,
				printerModel: `Printer${RAW}`,
				filamentTypes: [`PETG${RAW}`],
				filamentIds: [`Brand ${RAW}@x`],
				plates: [
					{
						name: `Plate${BAD}`,
						prediction: 60,
						weight: 5,
						filaments: { 1: 5 },
						objects: [{ name: `Obj${BAD}` }]
					}
				]
			},
			`file${RAW}.3mf`
		);
		const row = await first(
			db
				.select({ summary: buildUploads.summary })
				.from(buildUploads)
				.where(eq(buildUploads.id, up.uploadId))
		);
		const text = JSON.stringify(row!.summary);
		expect(text).not.toContain('\\u0000');
		expect(text).not.toMatch(/\\ud[89a-f][0-9a-f]{2}/i);
		expect(text).toContain('Obj A B');
	});
});

describe('the end of an apply', () => {
	afterEach(() => {
		rm.fail = false;
		vi.restoreAllMocks();
	});
	const rowStatus = async (uploadId: string) =>
		(
			await first(
				db
					.select({ s: buildUploads.status })
					.from(buildUploads)
					.where(eq(buildUploads.id, uploadId))
			)
		)?.s;

	it('a failed folder removal after a committed apply is logged, the apply still succeeds', async () => {
		const id = await mk();
		const { slug } = await withPart(id);
		const up = await upload(id, midFile());
		const [k1, k2] = keys(up);
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		rm.fail = true;
		const res = await apply(id, up.uploadId, { mapping: { [k1]: 'handle-left', [k2]: slug } });
		rm.fail = false;
		expect(res.customPlates).toBe(1);
		expect(await rowStatus(up.uploadId)).toBe('applied');
		expect(log).toHaveBeenCalledWith(expect.stringContaining('not cleaned up'), expect.anything());
		expect((await view(id)).plates.map((p) => p.number)).toContain(2);
	});

	it('the original error is what the caller sees, even when the cleanup would also fail', async () => {
		const id = await mk();
		const { slug } = await withPart(id);
		const up = await upload(id, midFile());
		const [k1, k2] = keys(up);
		await db.execute(sql`
			CREATE FUNCTION no_activity_fn() RETURNS trigger AS $$
			BEGIN RAISE EXCEPTION 'no activity'; END $$ LANGUAGE plpgsql`);
		await db.execute(
			sql`CREATE TRIGGER no_activity BEFORE INSERT ON activity FOR EACH ROW EXECUTE FUNCTION no_activity_fn()`
		);
		rm.fail = true;
		await expect(
			apply(id, up.uploadId, { mapping: { [k1]: 'handle-left', [k2]: slug } })
		).rejects.toThrow(/insert into "activity"/); // the driver's wrapper of the trigger's 'no activity'
	});

	it('an apply cannot overwrite a discard that landed after it read the upload (409, nothing changed)', async () => {
		const id = await mk();
		const { slug } = await withPart(id);
		const before = JSON.stringify((await view(id)).plates);
		const up = await upload(id, midFile());
		const [k1, k2] = keys(up);
		// The apply updates `builds` before it finishes the upload: a trigger on that update discards the upload
		// right there, inside the apply's own transaction (the same state a discard committed by another
		// connection after the apply read the row would leave). The test database is a private clone.
		await db.execute(
			sql.raw(`
			CREATE FUNCTION late_discard_fn() RETURNS trigger AS $$
			BEGIN UPDATE build_uploads SET status = 'discarded' WHERE id = '${up.uploadId}'; RETURN NEW; END
			$$ LANGUAGE plpgsql`)
		);
		await db.execute(
			sql`CREATE TRIGGER late_discard AFTER UPDATE ON builds FOR EACH ROW EXECUTE FUNCTION late_discard_fn()`
		);
		expect(
			await status(() => apply(id, up.uploadId, { mapping: { [k1]: 'handle-left', [k2]: slug } }))
		).toBe(409);
		await db.execute(sql`DROP TRIGGER late_discard ON builds`);
		// the whole apply rolled back, including the discard the trigger wrote: the upload is as it was
		expect(await rowStatus(up.uploadId)).toBe('parsed');
		expect(JSON.stringify((await view(id)).plates)).toBe(before);
		expect(existsSync(uploadDir(up.uploadId))).toBe(true);
	});
});
