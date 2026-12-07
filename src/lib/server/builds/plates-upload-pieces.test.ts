/**
 * "Use these plates" with a part on several plates: the request's `partPieces` is checked and stored per plate;
 * "Re-arrange my plates now" records the arranger's own pieces; layouts record none.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { buildPlates, member, organization, templates, user } from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { parseThreeMfBytes } from '../threemf';
import { makeProjectThreeMf } from '../threemf/fixtures';
import { ApiError } from '../access';
import { createBuild } from './create';
import { applyUpload, arrangeForPrinter, createUpload, setPlateLayout } from './plates';
import { catalogPrinter } from '#lib/printers/catalog.ts';
import { printerFromCatalog } from '#lib/printers/printer.ts';
import { loadBuildView } from './view';
import { platePieces } from '../../domain/plate-pieces';

let db: Db;
let templateId: string;
const orgId = 'org1';

afterEach(async () => dropTestDb(db));

beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	await db
		.insert(organization)
		.values({ id: orgId, name: 'Chapter', slug: 'chapter', createdAt: new Date() });
	await db
		.insert(user)
		.values({ id: 'owner', name: 'Owen', email: 'owner@example.test', createdAt: new Date() });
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

// the file names of the kit's harness objects; plate 1 holds four pieces, plate 2 five
const P1 = [
	{ name: 'TMT3D - HARNESS RIGHT' },
	{ name: 'TMT3D - HARNESS LEFT' },
	{ name: 'TMT3D - BUCKLE HOLDER.step', instances: 5 },
	{ name: '3DTMT - HARNESS STRAP LONG' }
];
const P2 = [
	{ name: '3DTMT - HARNESS STRAP MEDIUM' },
	{ name: '3DTMT - HARNESS STRAP SHORT' },
	{ name: '3DTMT - LAP STRAP' },
	{ name: '3DTMT - STORAGE STRAP' },
	{ name: '3DTMT - FOOTREST STRAP', instances: 3 }
];
const A = [0, 1, 2, 3];
const B = [4, 5, 6, 7, 8];

async function upload(
	id: string,
	plates: { name: string; objects: { name: string; instances?: number }[]; runs?: boolean }[]
) {
	const bytes = makeProjectThreeMf({
		sliced: true,
		filamentTypes: ['TPU'],
		plates: plates.map((p, i) => ({
			name: p.name,
			prediction: 10000 * (i + 1),
			weight: 50 * (i + 1),
			filaments: { 1: 50 * (i + 1) },
			objects: p.objects
		}))
	});
	return createUpload(
		db,
		id,
		'owner',
		{ name: 'mine.3mf', size: bytes.length },
		await parseThreeMfBytes(bytes),
		await view(id)
	);
}
const harnessFile = (id: string) =>
	upload(id, [
		{ name: 'H1', objects: P1 },
		{ name: 'H2', objects: P2 }
	]);

async function apply(
	id: string,
	up: Awaited<ReturnType<typeof upload>>,
	extra: Record<string, unknown> = {}
) {
	const role = (await view(id)).parts.find((p) => p.slug === 'harness')!.role;
	return applyUpload(db, id, 'owner', up.uploadId, {
		mapping: up.suggestions.mapping,
		filamentMap: { '1': role },
		mode: 'plates',
		...extra
	});
}
const rows = async (id: string) =>
	Object.fromEntries(
		(await db.select().from(buildPlates).where(eq(buildPlates.buildId, id))).map((r) => [
			r.number,
			r.partPieces
		])
	);
const refused = async (p: Promise<unknown>) => {
	try {
		await p;
	} catch (e) {
		return e as ApiError;
	}
	return null;
};

describe('the file names suggest the harness on both plates', () => {
	it('maps every object of both plates to the harness', async () => {
		const id = await mk();
		const up = await harnessFile(id);
		expect(new Set(Object.values(up.suggestions.mapping))).toEqual(new Set(['harness']));
	});
});

describe('"Use these plates" with pieces per plate', () => {
	it('stores each plate its own pieces, and each plate keeps its own file time and grams', async () => {
		const id = await mk();
		const up = await harnessFile(id);
		await apply(id, up, { partPieces: { 1: { harness: A }, 2: { harness: B } } });
		expect(await rows(id)).toEqual({ 1: { harness: A }, 2: { harness: B } });
		const v = await view(id);
		expect(platePieces(v, 1, 'harness')).toEqual(A);
		expect(platePieces(v, 2, 'harness')).toEqual(B);
		expect(v.plates.map((p) => p.estSeconds)).toEqual([10000, 20000]);
		expect(v.plates.map((p) => p.slicerGrams)).toEqual([50, 100]);
	});
	it('sorts and de-duplicates the lists', async () => {
		const id = await mk();
		const up = await harnessFile(id);
		await apply(id, up, { partPieces: { 1: { harness: [3, 0, 2, 1, 1] }, 2: { harness: B } } });
		expect((await rows(id))[1]).toEqual({ harness: A });
	});
	it('refuses a missing piece with a sentence naming it, and changes nothing', async () => {
		const id = await mk();
		const up = await harnessFile(id);
		const e = await refused(
			apply(id, up, { partPieces: { 1: { harness: A }, 2: { harness: [4, 5, 6, 7] } } })
		);
		expect(e?.status).toBe(400);
		expect(e?.message).toMatch(/Footrest Strap ×3/);
		expect((await view(id)).plates.some((p) => p.source.startsWith('upload:'))).toBe(false);
	});
	it('refuses a doubled piece', async () => {
		const id = await mk();
		const up = await harnessFile(id);
		const e = await refused(
			apply(id, up, { partPieces: { 1: { harness: [...A, 4] }, 2: { harness: B } } })
		);
		expect(e?.status).toBe(400);
		expect(e?.message).toMatch(/Harness Strap Medium is on plates 1 and 2/);
	});
	it('refuses a plate with no list when partPieces is sent', async () => {
		const id = await mk();
		const up = await harnessFile(id);
		const e = await refused(apply(id, up, { partPieces: {} }));
		expect(e?.status).toBe(400);
		expect(e?.message).toMatch(/plate 1 has no piece/);
	});
	it('refuses a list of the wrong shape', async () => {
		const id = await mk();
		const up = await harnessFile(id);
		expect((await refused(apply(id, up, { partPieces: [1] })))?.status).toBe(400);
		expect((await refused(apply(id, up, { partPieces: { 1: { harness: ['a'] } } })))?.status).toBe(
			400
		);
	});
	it('without partPieces the part counts whole, as before', async () => {
		const id = await mk();
		const up = await harnessFile(id);
		await apply(id, up);
		expect(await rows(id)).toEqual({ 1: {}, 2: {} });
	});
	it('no entry for a part on one plate, and a list for it is refused', async () => {
		const id = await mk();
		const up = await upload(id, [
			{ name: 'H1', objects: P1 },
			{ name: 'W', objects: [{ name: '3DTMT C1 WING LEFT REV B.step' }] }
		]);
		await apply(id, up, { partPieces: {} });
		expect(await rows(id)).toEqual({ 1: {}, 2: {} });
		const again = await upload(id, [
			{ name: 'H1', objects: P1 },
			{ name: 'W', objects: [{ name: '3DTMT C1 WING LEFT REV B.step' }] }
		]);
		const e = await refused(apply(id, again, { partPieces: { 1: { harness: A } } }));
		expect(e?.status).toBe(400);
	});
	it('"Keep my plates" refuses partPieces for parts the file does not match to plates, and records none (see plates-keep-pieces.test.ts)', async () => {
		const id = await mk();
		const up = await harnessFile(id);
		const e = await refused(
			apply(id, up, { mode: 'template', partPieces: { 1: { harness: [0] } } })
		);
		expect(e?.status).toBe(400);
		expect(Object.values(await rows(id)).every((r) => Object.keys(r).length === 0)).toBe(true);
	});
});

describe('plates the app makes itself', () => {
	it('a layout switch records no pieces', async () => {
		const id = await mk();
		await setPlateLayout(db, id, 'owner', { key: 'xpa' });
		expect(Object.values(await rows(id)).every((r) => Object.keys(r).length === 0)).toBe(true);
	});
});

describe('plates the app arranges itself', () => {
	const cc = printerFromCatalog(catalogPrinter('elegoo-centauri-carbon')!, 0);
	const bedBuild = (x: number, y: number) =>
		createBuild(
			db,
			{
				organizationId: orgId,
				templateId,
				designId: null,
				name: 'B',
				printer: { ...cc, catalogId: null, name: 'Custom', bedX: x, bedY: y, keepOut: [] }
			},
			'owner'
		);
	const harnessRows = async (id: string) =>
		(await view(id)).plates.filter((p) => p.parts.includes('harness')).map((p) => p.partPieces);

	it('records the pieces per plate when the harness lands on two plates (paired by name, not by index)', async () => {
		const id = await bedBuild(230, 256);
		await arrangeForPrinter(db, id, 'owner', {});
		// footprint pieces come in another order than the checklist: Storage Strap is footprint 3, component 7
		expect(await harnessRows(id)).toEqual([
			{ harness: [0, 2, 3, 6] },
			{ harness: [1, 4, 5, 7, 8] }
		]);
		const v = await view(id);
		const mine = v.plates.filter((p) => p.parts.includes('harness'));
		expect(platePieces(v, mine[0], 'harness')).toEqual([0, 2, 3, 6]);
	});
	it('reference bed 256 x 256: the Buckle Holder x5 (1 + 4 copies) goes with the plate holding most', async () => {
		const id = await bedBuild(256, 256);
		await arrangeForPrinter(db, id, 'owner', {});
		const h = await harnessRows(id);
		expect(h).toHaveLength(2);
		// every piece on exactly one plate
		const all = h.flatMap((r) => r?.harness ?? []).sort((a, b) => a - b);
		expect(all).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
		expect(h).toEqual([{ harness: [0, 1, 4, 8] }, { harness: [2, 3, 5, 6, 7] }]);
	});
	it('writes nothing when the harness is on one plate', async () => {
		const id = await bedBuild(600, 600);
		await arrangeForPrinter(db, id, 'owner', {});
		expect(await harnessRows(id)).toEqual([{}]);
	});
});
