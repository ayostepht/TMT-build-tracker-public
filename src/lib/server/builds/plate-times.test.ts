/**
 * An Elegoo/Orca "export all sliced file" (.gcode.3mf, 24 plates, plates without model instances, objects
 * and times only in slice_info.config) must give every plate its own slicer seconds and the build the
 * sum of them, whatever the build looked like before (printer, arranged plates, a print template,
 * typed times) and however the filaments are mapped. The numbers are the maintainer's report
 * (13 d 9 h 41 m in the slicer), the objects are mapped to kit parts; no real file is involved.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { timeStats } from '#lib/domain/accounting.ts';
import type { BuildPrinter } from '#lib/domain/types.ts';
import { catalogPrinter } from '#lib/printers/catalog.ts';
import { printerFromCatalog } from '#lib/printers/printer.ts';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { member, organization, templates, user } from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { makeElegooSlicedThreeMf } from '../threemf/fixtures';
import { parseThreeMfBytes } from '../threemf';
import { updatePlate } from './actions';
import { createBuild } from './create';
import { applyUpload, createUpload } from './plates';
import { loadBuildView } from './view';

let db: Db;
let templateId: string;
const orgId = 'org1';

const cc = printerFromCatalog(catalogPrinter('elegoo-centauri-carbon')!, 0);
const bed: BuildPrinter = {
	...cc,
	catalogId: null,
	name: 'Custom',
	bedX: 256,
	bedY: 256,
	mmSlots: 1
};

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

/** Plate k+1: object, `prediction` seconds, `weight` grams. */
const SLICE: [string, number, number][] = [
	['3DTMT_A1_HANDLE_LEFT_REV_A.STEP', 48774, 419.55],
	['3DTMT_A2_HANDLE_RIGHT_REV_A.STEP', 48552, 418.52],
	['3DTMT_C1_WING_LEFT_REV_B.step', 59430, 533.49],
	['3DTMT_C2_WING_RIGHT_REV_B.step', 59430, 534.86],
	['3DTMT_B1_WHEEL_MOUNT_LEFT_REV_A.STEP', 45810, 393.03],
	['3DTMT_B2_WHEEL_MOUNT_RIGHT_REV_A.STEP', 45700, 392.65],
	['3DTMT_H_SEAT_CENTER_REV_A.STEP', 59532, 537.96],
	['3DTMT_F_SEAT_BACK_CENTER_TOP_REV_A.STEP', 59665, 540.32],
	['3DTMT_G_SEAT_BACK_CENTER_BOTTOM_REV_A.STEP', 26930, 236.4],
	['3DTMT_D1_STORAGE_LEFT_REV_A.STEP', 20289, 171.51],
	['3DTMT_D2_STORAGE_RIGHT_REV_A.STEP', 44913, 422.07],
	['3DTMT_I1_FOOTREST_FRONT_REV_A.STEP', 36823, 319.52],
	['3DTMT_I2_FOOTREST_REAR_REV_A.STEP', 43699, 354.78],
	['3DTMT_S_BOLT_CAP_REV_A.STEP', 14436, 124.68],
	['3DTMT_XX_HEADREST_MOUNT_REV_A.STEP', 18179, 67.26],
	['3DTMT_XX_PUSH_HANDLE_TOP_REV_B.STEP', 40239, 150.83],
	['3DTMT_XX_PUSH_HANDLE_BOTTOM_REV_B_V3.step', 16039, 60.65],
	['3DTMT_XX_PUSH_HANDLE_BRACE_REV_B.STEP', 16264, 60.15],
	['3DTMT_P_TIRE_REV_A.STEP', 176701, 666.46],
	['3DTMT_XX_PUSH_HANDLE_PIN_REV_B.STEP', 54662, 498.34],
	['3D_TMT_K_FRONT_CASTER_MOUNT_REV_C.step', 76236, 291.67],
	['3DTMT_E1_CASTER_MOUNT_REAR_LEFT_REV_A_KIT.step', 52493, 453.53],
	['MG_2_PART_CUSHION_TOP.step', 62478, 595.49],
	['MG_2_PART_CUSHION_BASE.step', 31110, 119.86]
];
const FILE_SECONDS = SLICE.reduce((a, [, s]) => a + s, 0);

const fileBytes = () =>
	makeElegooSlicedThreeMf(
		SLICE.map(([o, s, g], i) => ({
			name: i === 0 ? 'HANDLE LEFT' : undefined,
			prediction: s,
			weight: g,
			objects: [o]
		})),
		{ filamentTypes: ['PETG'] }
	);

async function upload(id: string, bytes: Uint8Array = fileBytes()) {
	const parsed = await parseThreeMfBytes(bytes);
	return createUpload(
		db,
		id,
		'owner',
		{ name: 'all sliced.gcode.3mf', size: bytes.length },
		parsed,
		(await loadBuildView(db, id, 'owner'))!
	);
}
const mk = async (printer?: BuildPrinter) =>
	await createBuild(
		db,
		{
			organizationId: orgId,
			templateId,
			designId: null,
			name: 'B',
			...(printer ? { printer } : {})
		},
		'owner'
	);
const view = async (id: string) => (await loadBuildView(db, id, 'owner'))!;

/** Applies the file's plates the way the review screen does: its suggestions, all accepted. */
async function usePlates(id: string, extra: Record<string, unknown> = {}) {
	const up = await upload(id);
	return await applyUpload(db, id, 'owner', up.uploadId, {
		mapping: up.suggestions.mapping,
		filamentMap: up.suggestions.filamentMap,
		variantChoices: up.suggestions.variantChoices,
		confirm: true,
		convertRuns: true,
		...extra
	});
}

async function expectFileTimes(id: string, except: number[] = []) {
	const v = await view(id);
	expect(v.plates).toHaveLength(24);
	for (const [i, [, seconds]] of SLICE.entries()) {
		const pl = v.plates.find((p) => p.number === i + 1)!;
		if (except.includes(pl.number)) continue;
		expect(pl.estSeconds, `plate ${pl.number}`).toBe(seconds);
		expect(pl.estSource, `plate ${pl.number}`).toBe('slicer');
		expect(pl.runs).toBe(1);
	}
	return timeStats(v);
}

describe('an all-plates sliced file: every plate keeps its own time, the build its sum', () => {
	it('parses 24 plates with their predictions and weights', async () => {
		const parsed = await parseThreeMfBytes(fileBytes());
		expect(parsed.plates.map((p) => p.estSeconds)).toEqual(SLICE.map(([, s]) => s));
		expect(parsed.plates.map((p) => p.grams)).toEqual(SLICE.map(([, , g]) => g));
		expect(FILE_SECONDS).toBe(1_158_384);
	});

	it('on a fresh build: 24 plates, total 1,158,384 s', async () => {
		const id = await mk();
		const r = await usePlates(id);
		expect(r).toMatchObject({ plates: 24, skipped: 0, warnings: [] });
		const t = await expectFileTimes(id);
		expect(t.totalSec).toBe(FILE_SECONDS);
		expect(t.known).toBe(true);
		expect(t.estimated).toBe(false);
	});

	it('plates printed in runs count their runs, a twin object counts every part', async () => {
		const id = await mk();
		const bytes = makeElegooSlicedThreeMf([
			{
				prediction: 35000,
				weight: 66,
				objects: ['3DTMT_O_WHEEL_RIM_REV_B.STEP'],
				name: 'RIM (PRINT X4)'
			},
			{ prediction: 48774, weight: 419.55, objects: ['3DTMT_A1_HANDLE_LEFT_REV_A.STEP'] }
		]);
		const up = await upload(id, bytes);
		await applyUpload(db, id, 'owner', up.uploadId, {
			mapping: up.suggestions.mapping,
			filamentMap: up.suggestions.filamentMap,
			variantChoices: up.suggestions.variantChoices
		});
		const v = await view(id);
		const rim = v.plates.find((p) => p.number === 1)!;
		expect(rim).toMatchObject({ estSeconds: 35000, perPartRuns: true, runs: 2 });
		expect(rim.parts).toHaveLength(2);
		// 2 rim halves x 2 runs each, each print the plate's 35000 s
		expect(timeStats(v).totalSec).toBe(35000 * 4 + 48774);
	});

	for (const withPrinter of [false, true])
		it(`after "Use as print template" (${withPrinter ? 'arranged for a printer, re-arranged with it' : 'no printer'})`, async () => {
			const id = await mk(withPrinter ? bed : undefined);
			const up = await upload(id);
			await applyUpload(db, id, 'owner', up.uploadId, {
				mapping: up.suggestions.mapping,
				filamentMap: up.suggestions.filamentMap,
				mode: 'template',
				arrange: withPrinter
			});
			expect((await view(id)).partProfiles?.['handle-left']?.secondsPerCopy).toBe(48774);
			await usePlates(id);
			const t = await expectFileTimes(id);
			expect(t.totalSec).toBe(FILE_SECONDS);
			expect((await view(id)).plates.every((p) => p.source.startsWith('upload:'))).toBe(true);
		});

	it('on a build with a printer and arranged plates', async () => {
		const id = await mk(bed);
		expect((await view(id)).plates.every((p) => p.source === 'arranged')).toBe(true);
		await usePlates(id);
		expect((await expectFileTimes(id)).totalSec).toBe(FILE_SECONDS);
	});

	it('with every filament left on "Not tracked"', async () => {
		const id = await mk();
		await usePlates(id, { filamentMap: {} });
		expect((await expectFileTimes(id)).totalSec).toBe(FILE_SECONDS);
		expect((await view(id)).plates[0].slicerGrams).toBe(419.55);
	});

	it('typed manual times on the old plates win only on their own plate', async () => {
		const id = await mk();
		await usePlates(id);
		await updatePlate(db, id, 'owner', 3, { manualEstSeconds: 40000 });
		await usePlates(id);
		const v = await view(id);
		expect(v.plates.find((p) => p.number === 3)).toMatchObject({
			estSeconds: 40000,
			estSource: 'manual',
			baseEstSeconds: 59430,
			baseEstSource: 'slicer'
		});
		await expectFileTimes(id, [3]);
		expect(timeStats(v).totalSec).toBe(FILE_SECONDS - 59430 + 40000);
	});

	it('with G-code object stats attached (exact), then as a template', async () => {
		const id = await mk();
		const parsed = await parseThreeMfBytes(fileBytes());
		for (const pl of parsed.plates)
			pl.exact = pl.objects.map((o) => ({
				name: o.name,
				seconds: Math.round((pl.estSeconds ?? 0) * 0.97),
				mm: { '1': 1000 }
			}));
		const bytes = fileBytes();
		const up = await createUpload(
			db,
			id,
			'owner',
			{ name: 'a.gcode.3mf', size: bytes.length },
			parsed,
			await view(id)
		);
		await applyUpload(db, id, 'owner', up.uploadId, {
			mapping: up.suggestions.mapping,
			filamentMap: up.suggestions.filamentMap,
			variantChoices: up.suggestions.variantChoices
		});
		const v = await view(id);
		expect(v.printTemplate?.method).toBe('exact');
		expect(v.partProfiles?.['handle-left']?.secondsPerCopy).toBe(48774);
		expect((await expectFileTimes(id)).totalSec).toBe(FILE_SECONDS);
	});
});
