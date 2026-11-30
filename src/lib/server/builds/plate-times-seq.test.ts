import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { timeStats } from '#lib/domain/accounting.ts';
import { first, type Db } from '../db';
import { strToU8, unzipSync } from 'fflate';
import { createTestDb, dropTestDb } from '../db/testing';
import { member, organization, templates, user } from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { makeElegooSlicedThreeMf, makeProjectThreeMf } from '../threemf/fixtures';
import { parseThreeMfBytes } from '../threemf';
import { slimThreeMf } from '#lib/client/threemf-slim-core.ts';
import { createBuild } from './create';
import { applyUpload, createUpload } from './plates';
import { loadBuildView } from './view';
import { SLICE } from './plate-times.fixture';

/** Plates whose part the kit has twice (hub caps, push brace, front caster mounts): two copies on the plate. */
const QTY2 = new Set([14, 18, 21]);
let db: Db;
let templateId: string;
afterEach(async () => dropTestDb(db));

beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	await db.insert(organization).values({ id: 'org1', name: 'C', slug: 'c', createdAt: new Date() });
	await db
		.insert(user)
		.values({ id: 'owner', name: 'O', email: 'o@example.test', createdAt: new Date() });
	await db.insert(member).values({
		id: 'm1',
		organizationId: 'org1',
		userId: 'owner',
		role: 'owner',
		createdAt: new Date()
	});
});
/** What a real export carries besides metadata: a G-code per plate and a mesh file. */
const withBulk = () => ({
	filamentTypes: ['PETG'],
	extra: {
		'3D/Objects/object_1.model': strToU8('<model>' + 'x'.repeat(20000) + '</model>'),
		...Object.fromEntries(
			SLICE.map((_, i) => [
				`Metadata/plate_${i + 1}.gcode`,
				strToU8('; no object markers\nG1 X1\n')
			])
		)
	}
});
const view = async (id: string) => (await loadBuildView(db, id, 'owner'))!;
async function up(id: string, bytes: Uint8Array) {
	const parsed = await parseThreeMfBytes(bytes);
	return createUpload(
		db,
		id,
		'owner',
		{ name: 'f.3mf', size: bytes.length },
		parsed,
		await view(id)
	);
}
const plateRows = async (id: string) =>
	(await view(id)).plates.map((p) => ({ n: p.number, sec: p.estSeconds, src: p.estSource }));

/** The sliced file as the browser sends a big one: G-code and meshes dropped, only the metadata kept. */
async function slimmed(bytes: Uint8Array): Promise<Uint8Array> {
	const r = await slimThreeMf(new Blob([bytes as BlobPart]));
	return new Uint8Array(await r.blob.arrayBuffer());
}

async function unslicedThenTemplate(
	id: string,
	rim = false,
	prepare: (b: Uint8Array) => Promise<Uint8Array> = async (b) => b
) {
	const objs = (o: string, i: number) => ({
		name: o.replace(/_/g, ' '),
		instances: QTY2.has(i + 1) ? 2 : 1
	});
	const unsliced = makeProjectThreeMf({
		plates: [
			...(rim
				? [{ name: 'WHEEL RIM (PRINT X4)', objects: [{ name: '3DTMT O WHEEL RIM REV B.STEP' }] }]
				: []),
			...SLICE.map(([o], i) => ({
				name: i === 0 ? 'HANDLE LEFT' : undefined,
				objects: [objs(o, i)]
			}))
		]
	});
	const u1 = await up(id, unsliced);
	await applyUpload(db, id, 'owner', u1.uploadId, {
		mapping: u1.suggestions.mapping,
		variantChoices: u1.suggestions.variantChoices
	});
	const sliced = makeElegooSlicedThreeMf(
		[
			...(rim
				? [
						{
							name: 'WHEEL RIM (PRINT X4)',
							prediction: 35000,
							weight: 66,
							objects: ['3DTMT_O_WHEEL_RIM_REV_B.STEP']
						}
					]
				: []),
			...SLICE.map(([o, s, g], i) => ({
				prediction: s,
				weight: g,
				objects: QTY2.has(i + 1) ? [o, o] : [o]
			}))
		],
		withBulk()
	);
	const u2 = await up(id, await prepare(sliced));
	await applyUpload(db, id, 'owner', u2.uploadId, {
		mapping: u2.suggestions.mapping,
		filamentMap: u2.suggestions.filamentMap,
		mode: 'template'
	});
}

describe('an unsliced project applied as plates, then the sliced file as print template', () => {
	it('before the template the plates have no time', async () => {
		const id = await createBuild(
			db,
			{ organizationId: 'org1', templateId, designId: null, name: 'B' },
			'owner'
		);
		const u1 = await up(
			id,
			makeProjectThreeMf({ plates: [{ objects: [{ name: '3DTMT A1 HANDLE LEFT REV A.STEP' }] }] })
		);
		await applyUpload(db, id, 'owner', u1.uploadId, { mapping: u1.suggestions.mapping });
		expect(await plateRows(id)).toEqual([{ n: 1, sec: null, src: null }]);
		expect(timeStats(await view(id)).totalSec).toBe(0);
	});

	it('every plate takes its learned time ("from your slice"); the total is the file\'s', async () => {
		const id = await createBuild(
			db,
			{ organizationId: 'org1', templateId, designId: null, name: 'B' },
			'owner'
		);
		await unslicedThenTemplate(id);
		const v = await view(id);
		expect(v.plates).toHaveLength(24);
		for (const [i, [, seconds]] of SLICE.entries()) {
			const pl = v.plates.find((p) => p.number === i + 1)!;
			expect(pl.estSeconds, `plate ${pl.number}`).toBe(seconds);
			expect(pl.estSource).toBe('learned');
			expect(pl.gramsSource).toBe('slice');
		}
		// exact: one object per plate, so the learned shares add back to the plate's seconds (no rounding drift)
		expect(timeStats(v).totalSec).toBe(1_158_384);
		expect(timeStats(v).learned).toBe(true);
	});

	it('a plate that has its own slicer seconds keeps them', async () => {
		const id = await createBuild(
			db,
			{ organizationId: 'org1', templateId, designId: null, name: 'B' },
			'owner'
		);
		const sliced = makeElegooSlicedThreeMf(
			SLICE.map(([o, s, g]) => ({ prediction: s, weight: g, objects: [o] }))
		);
		const u = await up(id, sliced);
		await applyUpload(db, id, 'owner', u.uploadId, {
			mapping: u.suggestions.mapping,
			filamentMap: u.suggestions.filamentMap,
			variantChoices: u.suggestions.variantChoices
		});
		const u2 = await up(id, sliced);
		await applyUpload(db, id, 'owner', u2.uploadId, {
			mapping: u2.suggestions.mapping,
			filamentMap: u2.suggestions.filamentMap,
			mode: 'template'
		});
		expect((await view(id)).plates.every((p) => p.estSource === 'slicer')).toBe(true);
	});

	it('a twin (per-part-run) plate shows the learned time of one print, and the total stays right', async () => {
		const id = await createBuild(
			db,
			{ organizationId: 'org1', templateId, designId: null, name: 'B' },
			'owner'
		);
		await unslicedThenTemplate(id, true);
		const rim = (await view(id)).plates.find((p) => p.number === 1)!;
		expect(rim).toMatchObject({ perPartRuns: true, runs: 2, estSource: 'learned' });
		expect(rim.estSeconds).toBe(35000);
		// 2 rim halves x 2 runs, each print 35000 s, plus the 24 other plates
		expect(timeStats(await view(id)).totalSec).toBe(35000 * 4 + 1_158_384);
	});
});

const createBuildArgs = () => ({
	organizationId: 'org1',
	templateId,
	designId: null,
	name: 'B'
});

describe('the same sequence with the sliced file sent through the browser slim path', () => {
	it('the slim file really drops the G-code and the meshes', async () => {
		const full = makeElegooSlicedThreeMf(
			SLICE.map(([o, sec, g]) => ({ prediction: sec, weight: g, objects: [o] })),
			withBulk()
		);
		const slim = await slimmed(full);
		expect(slim.length).toBeLessThan(full.length);
		expect(Object.keys(unzipSync(full)).some((n) => n.endsWith('.gcode'))).toBe(true);
		const names = Object.keys(unzipSync(slim));
		expect(names.some((n) => n.endsWith('.gcode') || n.startsWith('3D/Objects/'))).toBe(false);
		expect(names).toContain('Metadata/slice_info.config');
	});

	it("every plate takes its learned time and the total is the file's, as with the full file", async () => {
		const full = createBuildArgs();
		const a = await createBuild(db, full, 'owner');
		await unslicedThenTemplate(a);
		const b = await createBuild(db, full, 'owner');
		await unslicedThenTemplate(b, false, slimmed);
		const ra = await plateRows(a);
		const rb = await plateRows(b);
		expect(rb).toEqual(ra);
		expect(rb.every((r) => r.src === 'learned')).toBe(true);
		const vb = await view(b);
		expect(timeStats(vb).totalSec).toBe(1_158_384);
		expect(timeStats(vb).learned).toBe(true);
	});

	it('a twin plate keeps its learned time of one print on the slim path too', async () => {
		const id = await createBuild(db, createBuildArgs(), 'owner');
		await unslicedThenTemplate(id, true, slimmed);
		const rim = (await view(id)).plates.find((p) => p.number === 1)!;
		expect(rim).toMatchObject({
			perPartRuns: true,
			runs: 2,
			estSource: 'learned',
			estSeconds: 35000
		});
		expect(timeStats(await view(id)).totalSec).toBe(35000 * 4 + 1_158_384);
	});
});
