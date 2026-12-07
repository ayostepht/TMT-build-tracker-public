/**
 * "Keep my plates" with pieces of a part per plate: the maker confirms in the review which pieces of a
 * multi-piece part sit on which of their own plates, and the apply records them (`partPieces` in template mode)
 * without replacing or renumbering any plate. Nothing is recorded unless the body carries the confirmed
 * assignment; the server decides what may be recorded (every holding plate matched by a file plate, printing
 * once, the part untouched) and refuses the rest with a 400 that rolls the whole apply back.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import {
	activity,
	buildPlates,
	buildUploads,
	member,
	organization,
	printerJobs,
	templates,
	user
} from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { parseThreeMfBytes } from '../threemf';
import { makeProjectThreeMf, type FixtureObject } from '../threemf/fixtures';
import { ApiError } from '../access';
import { createBuild } from './create';
import { applyUpload, createUpload } from './plates';
import { addRun, setPartStatus, updatePart } from './actions';
import { setPartPieces } from './part-pieces';
import { createPrinter } from '../printers/store';
import { loadBuildView } from './view';
import { platePieces } from '../../domain/plate-pieces';
import { objectKey } from '../../domain/plates-match';

let db: Db;
let templateId: string;
const orgId = 'org1';
const H = 'harness';

afterEach(async () => dropTestDb(db));

beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	await db
		.insert(organization)
		.values({ id: orgId, name: 'Team', slug: 'team', createdAt: new Date() });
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

const P1: FixtureObject[] = [
	{ name: 'TMT3D - HARNESS RIGHT' },
	{ name: 'TMT3D - HARNESS LEFT' },
	{ name: 'TMT3D - BUCKLE HOLDER.step', instances: 5 },
	{ name: '3DTMT - HARNESS STRAP LONG' }
];
const P2: FixtureObject[] = [
	{ name: '3DTMT - HARNESS STRAP MEDIUM' },
	{ name: '3DTMT - HARNESS STRAP SHORT' },
	{ name: '3DTMT - LAP STRAP' },
	{ name: '3DTMT - STORAGE STRAP' },
	{ name: '3DTMT - FOOTREST STRAP', instances: 3 }
];
const A = [0, 1, 2, 3];
const B = [4, 5, 6, 7, 8];
const SAME = { 1: { [H]: A }, 2: { [H]: B } };

const mk = () =>
	createBuild(db, { organizationId: orgId, templateId, designId: null, name: 'B' }, 'owner');
const view = async (id: string) => (await loadBuildView(db, id, 'owner'))!;

interface FilePlate {
	name?: string;
	objects: FixtureObject[];
}
async function upload(id: string, plates: FilePlate[], grams = 1) {
	const bytes = makeProjectThreeMf({
		sliced: true,
		filamentTypes: ['TPU'],
		plates: plates.map((p, i) => ({
			name: p.name ?? `H${i + 1}`,
			prediction: 10000 * (i + 1) * grams,
			weight: 50 * (i + 1) * grams,
			filaments: { 1: 50 * (i + 1) * grams },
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
async function applyFile(
	id: string,
	up: Awaited<ReturnType<typeof upload>>,
	extra: Record<string, unknown>,
	mapping: Record<string, string | null> = up.suggestions.mapping
) {
	const role = (await view(id)).parts.find((p) => p.slug === H)!.role;
	return applyUpload(db, id, 'owner', up.uploadId, {
		mapping,
		filamentMap: { '1': role },
		...extra
	});
}
const keep = (
	id: string,
	up: Awaited<ReturnType<typeof upload>>,
	extra: Record<string, unknown> = {},
	mapping?: Record<string, string | null>
) => applyFile(id, up, { mode: 'template', ...extra }, mapping);

/** A build whose two plates both hold the harness, as "Use these plates" made them (pieces `{}`). */
async function twoPlateBuild(plates: FilePlate[] = [{ objects: P1 }, { objects: P2 }]) {
	const id = await mk();
	await applyFile(id, await upload(id, plates), { mode: 'plates' });
	return id;
}
const harnessFile = (id: string, grams = 1) =>
	upload(id, [{ objects: P1 }, { objects: P2 }], grams);

const stored = async (id: string) =>
	Object.fromEntries(
		(await db.select().from(buildPlates).where(eq(buildPlates.buildId, id))).map((r) => [
			r.number,
			r.partPieces
		])
	);
const plateFacts = async (id: string) =>
	(await db.select().from(buildPlates).where(eq(buildPlates.buildId, id)))
		.sort((a, b) => a.number - b.number)
		.map((r) => ({
			number: r.number,
			name: r.name,
			source: r.source,
			parts: r.parts,
			runs: r.runs,
			estSeconds: r.estSeconds,
			slicerGrams: r.slicerGrams
		}));
const refused = async (p: Promise<unknown>) => {
	try {
		await p;
	} catch (e) {
		return e as ApiError;
	}
	return null;
};
const uploadStatus = async (up: { uploadId: string }) =>
	(await first(db.select().from(buildUploads).where(eq(buildUploads.id, up.uploadId))))!.status;

describe('records the confirmed pieces', () => {
	it('stores each plate its pieces, keeps numbers and sources, and updates the plates from their own file plate', async () => {
		const id = await twoPlateBuild();
		const before = await plateFacts(id);
		const up = await harnessFile(id, 2);
		const r = await keep(id, up, { partPieces: SAME });
		expect(r).toMatchObject({ mode: 'template', ownFigurePlates: 2, pieceParts: 1, plates: 0 });
		expect(await stored(id)).toEqual({ 1: { [H]: A }, 2: { [H]: B } });
		const after = await plateFacts(id);
		// same plates, numbers, names, sources and parts; only the figures moved to the new file's
		const identity = (ps: typeof after) =>
			ps.map((p) => [p.number, p.name, p.source, p.parts, p.runs]);
		expect(identity(after)).toEqual(identity(before));
		expect(after.map((p) => [p.estSeconds, p.slicerGrams])).toEqual([
			[20000, 100],
			[40000, 200]
		]);
		const v = await view(id);
		expect(platePieces(v, 1, H)).toEqual(A);
		expect(platePieces(v, 2, H)).toEqual(B);
		expect(await uploadStatus(up)).toBe('applied');
	});

	it('without partPieces, with an empty one, or with the plates figures only, nothing is recorded', async () => {
		const id = await twoPlateBuild();
		const r1 = await keep(id, await harnessFile(id));
		expect(r1).toMatchObject({ ownFigurePlates: 2, pieceParts: 0 });
		expect(await stored(id)).toEqual({ 1: {}, 2: {} });
		const r2 = await keep(id, await harnessFile(id), { partPieces: {} });
		expect(r2.pieceParts).toBe(0);
		expect(await stored(id)).toEqual({ 1: {}, 2: {} });
	});

	it('the activity row carries the count', async () => {
		const id = await twoPlateBuild();
		await keep(id, await harnessFile(id), { partPieces: SAME });
		const rows = await db.select().from(activity).where(eq(activity.buildId, id));
		const row = rows.find((x) => x.kind === 'plates.template')!;
		expect(row.payload).toMatchObject({ pieceParts: 1 });
	});

	it("leaves other parts' entries on the same plates alone", async () => {
		// the harness and the connectors on both plates; the connectors were split by hand earlier
		const J = { name: '3DTMT J FRAME PIN REV A.STEP' };
		const L = { name: '3DTMT L FRONT CASTER PIN REV A.STEP' };
		const plates = [{ objects: [...P1, J] }, { objects: [...P2, L] }];
		const id = await mk();
		const up0 = await upload(id, plates);
		const fix = (up: typeof up0) => {
			const m = { ...up.suggestions.mapping };
			for (const pl of up.summary.plates)
				for (const o of pl.objects)
					if (/FRAME PIN|CASTER PIN/.test(o.name)) m[objectKey(pl.index, o.id)] = 'connectors';
			return m;
		};
		await applyFile(id, up0, { mode: 'plates' }, fix(up0));
		let v = await view(id);
		const n = v.parts.find((p) => p.slug === 'connectors')!.components.length;
		expect(n).toBeGreaterThan(2);
		expect(v.plates.map((p) => p.parts.slice().sort())).toEqual([
			['connectors', H],
			['connectors', H]
		]);
		await setPartPieces(db, id, 'owner', {
			slug: 'connectors',
			assignment: { 1: [0], 2: Array.from({ length: n - 1 }, (_, i) => i + 1) }
		});
		const before = await stored(id);
		const up = await upload(id, plates);
		const r = await keep(id, up, { partPieces: SAME }, fix(up));
		expect(r).toMatchObject({ ownFigurePlates: 2, pieceParts: 1 });
		const after = await stored(id);
		expect(after[1].connectors).toEqual(before[1].connectors);
		expect(after[2].connectors).toEqual(before[2].connectors);
		expect(after[1][H]).toEqual(A);
		expect(after[2][H]).toEqual(B);
		v = await view(id);
		expect(platePieces(v, 1, 'connectors')).toEqual([0]);
	});
});

describe('an existing split', () => {
	const split = { slug: H, assignment: { 1: A, 2: B } };

	it('stays when the body has no partPieces', async () => {
		const id = await twoPlateBuild();
		await setPartPieces(db, id, 'owner', split);
		const r = await keep(id, await harnessFile(id));
		expect(r.pieceParts).toBe(0);
		expect(await stored(id)).toEqual({ 1: { [H]: A }, 2: { [H]: B } });
	});

	it('confirming it unchanged writes nothing new', async () => {
		const id = await twoPlateBuild();
		await setPartPieces(db, id, 'owner', split);
		const r = await keep(id, await harnessFile(id), { partPieces: SAME });
		expect(r.pieceParts).toBe(0);
		expect(await stored(id)).toEqual({ 1: { [H]: A }, 2: { [H]: B } });
	});

	it('can be changed in the picker', async () => {
		const id = await twoPlateBuild();
		await setPartPieces(db, id, 'owner', split);
		const next = { 1: { [H]: [0, 1, 2] }, 2: { [H]: [3, ...B] } };
		const r = await keep(id, await harnessFile(id), { partPieces: next });
		expect(r.pieceParts).toBe(1);
		expect(await stored(id)).toEqual({ 1: { [H]: [0, 1, 2] }, 2: { [H]: [3, ...B] } });
	});
});

describe('refused, and the whole apply rolls back', () => {
	/** The request fails with 400 and says why; the plates, their figures and the upload are as they were. */
	async function expect400(id: string, partPieces: unknown, why: RegExp, grams = 3) {
		const before = await plateFacts(id);
		const pieces = await stored(id);
		const up = await harnessFile(id, grams);
		const e = await refused(keep(id, up, { partPieces }));
		expect(e?.status, e?.message).toBe(400);
		expect(e!.message).toMatch(why);
		expect(await plateFacts(id)).toEqual(before);
		expect(await stored(id)).toEqual(pieces);
		expect(await uploadStatus(up)).toBe('parsed');
	}

	it('a part that is Printing', async () => {
		const id = await twoPlateBuild();
		await setPartStatus(db, id, 'owner', H, { status: 'Printing' });
		await expect400(id, SAME, /printing now.*Pieces on this plate/);
	});

	it('a part on a live printer job', async () => {
		const id = await twoPlateBuild();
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
			plateNumber: 1,
			partSlugs: [H],
			status: 'printing',
			startedAt: new Date()
		});
		await expect400(id, SAME, /printing now/);
	});

	it('a part with a piece ticked by hand', async () => {
		const id = await twoPlateBuild();
		await updatePart(db, id, 'owner', H, { comps: { '0': true } });
		await expect400(id, SAME, /partly ticked off/);
	});

	it('a part marked Printed by hand, with no log and no tick', async () => {
		const id = await twoPlateBuild();
		await setPartStatus(db, id, 'owner', H, { status: 'Printed' });
		await expect400(id, SAME, /already marked printed/);
	});

	it('a part with a whole-plate log', async () => {
		const id = await twoPlateBuild();
		await addRun(db, id, 'owner', { plateNumber: 1, date: '2026-03-01', result: 'Failed' });
		const v = await view(id);
		expect(v.state[H].status).toBe('Reprint');
		await expect400(id, SAME, /in the print log/);
	});

	it('a part with a piece log', async () => {
		const id = await twoPlateBuild();
		await setPartPieces(db, id, 'owner', { slug: H, assignment: { 1: A, 2: B } });
		await addRun(db, id, 'owner', {
			plateNumber: 1,
			partSlug: H,
			comps: A,
			date: '2026-03-01',
			result: 'Failed'
		});
		await expect400(id, SAME, /in the print log/);
	});

	it('a part that is also on a plate the file does not match', async () => {
		const id = await twoPlateBuild([
			{ objects: P1 },
			{ objects: P2 },
			{ name: 'H3', objects: [{ name: '3DTMT - LAP STRAP' }] }
		]);
		expect((await view(id)).plates.map((p) => p.parts)).toEqual([[H], [H], [H]]);
		await expect400(id, SAME, /also on plate 3, which this file does not match/);
	});

	it('a part on a plate that does not come from an upload', async () => {
		const id = await twoPlateBuild();
		await db.update(buildPlates).set({ source: 'arranged' }).where(eq(buildPlates.buildId, id));
		await expect400(id, SAME, /not on two or more plates this file matches/);
	});

	it('a part on a plate that prints more than once', async () => {
		const plates = [
			{ name: 'H1', objects: P1 },
			{ name: 'H2 (x2)', objects: P2 }
		];
		const id = await twoPlateBuild(plates);
		const up = await upload(id, plates);
		expect((await view(id)).plates.map((p) => p.runs)).toEqual([1, 2]);
		const before = await stored(id);
		const e = await refused(keep(id, up, { partPieces: SAME }));
		expect(e?.status).toBe(400);
		expect(e!.message).toMatch(/plate 2, which prints more than once/);
		expect(await stored(id)).toEqual(before);
	});

	it('pieces that do not add up to the whole part', async () => {
		const id = await twoPlateBuild();
		await expect400(id, { 1: { [H]: A }, 2: { [H]: [4, 5, 6, 7] } }, /on no plate \(Footrest/);
		await expect400(id, { 1: { [H]: [...A, 4] }, 2: { [H]: B } }, /plates 1 and 2/);
		await expect400(id, { 1: { [H]: A } }, /plate 2 has no piece/);
		await expect400(id, { 1: { [H]: A }, 2: { [H]: [] } }, /plate 2 has no piece/);
	});

	it('a plate that does not hold the part, or does not exist', async () => {
		const id = await twoPlateBuild();
		await expect400(id, { ...SAME, 9: { [H]: [0] } }, /not on plate 9/);
	});

	it('a part that is not in the build, or has no pieces', async () => {
		const id = await twoPlateBuild();
		await expect400(id, { ...SAME, 1: { [H]: A, nope: [0] } }, /Unknown part/);
		await expect400(
			id,
			{ 1: { [H]: A, 'wing-left': [0] }, 2: { [H]: B } },
			/not on two or more plates this file matches/
		);
	});

	it('a body of the wrong shape', async () => {
		const id = await twoPlateBuild();
		await expect400(id, [1, 2], /partPieces must be an object/);
		await expect400(id, { 1: { [H]: 'x' } }, /whole piece numbers/);
		await expect400(id, { 1: { [H]: [0.5] } }, /whole piece numbers/);
	});
});

describe('"arrange now" takes no pieces', () => {
	it('is refused when the body names pieces', async () => {
		const id = await twoPlateBuild();
		const up = await harnessFile(id);
		const e = await refused(keep(id, up, { arrange: true, partPieces: SAME }));
		expect(e?.status).toBe(400);
		expect(e!.message).toMatch(/re-arranged/);
		expect(await stored(id)).toEqual({ 1: {}, 2: {} });
	});
});

describe('"Use these plates" is unchanged', () => {
	it('still takes partPieces as before', async () => {
		const id = await mk();
		const up = await harnessFile(id);
		await applyFile(id, up, { mode: 'plates', partPieces: SAME });
		expect(await stored(id)).toEqual({ 1: { [H]: A }, 2: { [H]: B } });
	});
});
