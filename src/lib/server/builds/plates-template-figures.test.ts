import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { buildPlates, member, organization, templates, user } from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { parseThreeMfBytes } from '../threemf';
import { makeProjectThreeMf } from '../threemf/fixtures';
import { updatePlate } from './actions';
import { createBuild } from './create';
import { applyUpload, createUpload } from './plates';
import { loadBuildView } from './view';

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

const mk = (plateLayout?: string) =>
	createBuild(
		db,
		{ organizationId: orgId, templateId, designId: null, name: 'B', plateLayout },
		'owner'
	);
const view = async (id: string) => (await loadBuildView(db, id, 'owner'))!;

const HARNESS = [
	{ name: '3DTMT Harness Strap Long.step' },
	{ name: '3DTMT Harness Strap Short.step' }
];
const WING = [{ name: '3DTMT C1 WING LEFT REV B.step' }];

/** Plates 1 and 2: the same multi-piece part (harness) on both; plate 3: the wing. */
const file = (sliced: boolean) =>
	makeProjectThreeMf({
		sliced,
		filamentTypes: ['TPU'],
		plates: [
			{ name: 'H1', prediction: 14400, weight: 120, filaments: { 1: 120 }, objects: HARNESS },
			{ name: 'H2', prediction: 10800, weight: 67, filaments: { 1: 67 }, objects: HARNESS },
			{ name: 'W', prediction: 3600, weight: 50, filaments: { 1: 50 }, objects: WING }
		]
	});

async function apply(id: string, sliced: boolean, mode: 'plates' | 'template') {
	const bytes = file(sliced);
	const up = await createUpload(
		db,
		id,
		'owner',
		{ name: 'mine.3mf', size: bytes.length },
		await parseThreeMfBytes(bytes),
		await view(id)
	);
	const mapping = Object.fromEntries(
		Object.entries(up.suggestions.mapping).map(([k, v]) => [
			k,
			k.startsWith('1:') || k.startsWith('2:') ? 'harness' : v
		])
	);
	const role = (await view(id)).parts.find((p) => p.slug === 'harness')!.role;
	return applyUpload(db, id, 'owner', up.uploadId, { mapping, filamentMap: { '1': role }, mode });
}

const plate = async (id: string, n: number) => (await view(id)).plates.find((p) => p.number === n)!;
const rowOf = async (id: string, n: number) =>
	(await db.select().from(buildPlates).where(eq(buildPlates.buildId, id))).find(
		(x) => x.number === n
	)!;

describe('"Keep my plates": uploaded plates take their own file plate figures', () => {
	it('an unsliced split, then the sliced file as template: each plate has its own time and grams', async () => {
		const id = await mk();
		await apply(id, false, 'plates');
		// before: no figures of their own, so the learned total is shared out evenly
		expect((await plate(id, 1)).estSeconds).toBe((await plate(id, 2)).estSeconds);
		const res = await apply(id, true, 'template');
		expect(res.ownFigurePlates).toBe(3);
		const [a, b, w] = [await plate(id, 1), await plate(id, 2), await plate(id, 3)];
		expect(a.estSource).toBe('slicer');
		expect(b.estSource).toBe('slicer');
		expect(a.estSeconds).toBe(14400);
		expect(b.estSeconds).toBe(10800);
		expect(a.slicerGrams).toBe(120);
		expect(b.slicerGrams).toBe(67);
		expect(a.gramsSource).toBe('file');
		expect(a.estSeconds).not.toBe(b.estSeconds);
		expect(a.slicerGrams! + b.slicerGrams! + w.slicerGrams!).toBe(237);
		expect(a.estSeconds! + b.estSeconds! + w.estSeconds!).toBe(28800);
	});

	it('a plate with another number or other parts is untouched', async () => {
		const id = await mk();
		await apply(id, false, 'plates');
		await db
			.update(buildPlates)
			.set({ parts: ['harness', 'wing-left'] })
			.where(eq(buildPlates.number, 1));
		await db.update(buildPlates).set({ number: 7 }).where(eq(buildPlates.number, 2));
		const res = await apply(id, true, 'template');
		expect(res.ownFigurePlates).toBe(1); // only plate 3
		for (const n of [1, 7]) {
			const r = await rowOf(id, n);
			expect(r.estSeconds).toBeNull();
			expect(r.slicerGrams).toBeNull();
		}
		expect((await rowOf(id, 3)).estSeconds).toBe(3600);
	});

	it('typed grams and a manual time survive; other figures are replaced', async () => {
		const id = await mk();
		await apply(id, false, 'plates');
		await updatePlate(db, id, 'owner', 1, { slicerGrams: 99, manualEstSeconds: 5000 });
		await apply(id, true, 'template');
		const a = await plate(id, 1);
		expect(a.slicerGrams).toBe(99);
		expect(a.gramsSource).toBe('user');
		expect(a.estSeconds).toBe(5000); // the manual time wins in the view
		const row = await rowOf(id, 1);
		expect(row.manualEstSeconds).toBe(5000);
		expect(row.estSeconds).toBe(14400);
		expect((await plate(id, 2)).slicerGrams).toBe(67);
	});

	it('a plate that already has slicer figures gets the new file figures', async () => {
		const id = await mk();
		await apply(id, true, 'plates');
		await db
			.update(buildPlates)
			.set({ estSeconds: 1, slicerGrams: 2 })
			.where(eq(buildPlates.number, 2));
		await apply(id, true, 'template');
		expect((await plate(id, 2)).estSeconds).toBe(10800);
		expect((await plate(id, 2)).slicerGrams).toBe(67);
	});

	it('kit layout plates still read learned', async () => {
		const id = await mk('xpa');
		const res = await apply(id, true, 'template');
		expect(res.ownFigurePlates).toBe(0);
		const v = await view(id);
		expect(v.plates.every((p) => !p.source?.startsWith('upload:'))).toBe(true);
		expect(v.plates.find((p) => p.parts.includes('wing-left'))!.estSource).toBe('learned');
	});
});
