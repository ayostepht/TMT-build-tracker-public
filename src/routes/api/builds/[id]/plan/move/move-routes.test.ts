import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Db } from '#lib/server/db/index.ts';
import { dropTestDb } from '#lib/server/db/testing.ts';
import {
	activity,
	buildPlatePlans,
	member,
	organization,
	printers
} from '#lib/server/db/schema.ts';
import { createBuild } from '#lib/server/builds/create.ts';
import { loadBuildView } from '#lib/server/builds/view.ts';
import { makeWorld, type World } from '#lib/server/builds/plan-world.fixture.ts';
import { planUnitsCacheSize, workspacePlanUnitsCached } from '#lib/server/builds/plan-units.ts';
import { savePrinterSchedule } from '#lib/server/org-settings.ts';
import { subscribeBuildEvents } from '#lib/server/events.ts';
import { POST as MOVE } from './+server.ts';
import { POST as UNPIN } from '../unpin/+server.ts';
import { POST as SWAP } from '../swap/+server.ts';
import { PUT as ASSIGN } from '../assign/+server.ts';

// Print planner, manual moves: access (401/404/403), validation (400), confirm (409), the stored place
// (pin_pos, pin_after), unpin, swap across two builds, drafts, the demo (allowed on its own sandbox build),
// activity rows, and printers / builds of another workspace answering like unknown ones.

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('#lib/server/db/index.ts', async (orig) => ({
	...(await orig<object>()),
	getDb: () => h.db
}));
const getDb = () => h.db as Db;

const ev = (as: string | null, id: string, body: unknown, method = 'POST') =>
	({
		request: new Request('http://x.test/api', {
			method,
			body: JSON.stringify(body),
			headers: { 'content-type': 'application/json' }
		}),
		locals: { user: as ? { id: as, isDemo: as === 'demo' } : null },
		params: { id },
		url: new URL('http://x.test/api')
	}) as never;
const call = async (p: Promise<Response> | Response) => {
	const r = await p;
	return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};

let w: World;
let b1 = '';
let b2 = '';
let other = '';
let draft = '';
let plates1: number[] = [];
let plates2: number[] = [];

beforeAll(async () => {
	w = await makeWorld({ builds: 2, otherBuilds: 1 });
	h.db = w.db;
	[b1, b2] = w.builds;
	[other] = w.otherBuilds;
	draft = await createBuild(
		w.db,
		{
			organizationId: 'org1',
			templateId: w.templateId,
			designId: null,
			name: 'Draft',
			kind: 'draft'
		} as never,
		'owner'
	);
	plates1 = w.plates.get(b1)!;
	plates2 = w.plates.get(b2)!;
});
afterAll(() => dropTestDb(w.db));

const rowsOf = (id: string) =>
	getDb().select().from(buildPlatePlans).where(eq(buildPlatePlans.buildId, id));
const acts = async (id: string, kind: string) =>
	(await getDb().select().from(activity).where(eq(activity.buildId, id))).filter(
		(a) => a.kind === kind
	);
const viewOf = async (id: string) => (await loadBuildView(getDb(), id, 'owner'))!;

describe('POST /plan/move', () => {
	it('refuses anonymous (401), outsiders and other workspaces (404), viewers (403)', async () => {
		const body = { plate: plates1[0], printerId: 'p1', confirm: true };
		expect((await call(MOVE(ev(null, b1, body)))).status).toBe(401);
		expect((await call(MOVE(ev('out', b1, body)))).status).toBe(404);
		expect((await call(MOVE(ev('solo', b1, body)))).status).toBe(404);
		expect((await call(MOVE(ev('owner', 'nope', body)))).status).toBe(404);
		expect((await call(MOVE(ev('viewer', b1, body)))).status).toBe(403);
		expect(await rowsOf(b1)).toHaveLength(0);
	});

	it('validates the body with 400 and a printer of another workspace with 404', async () => {
		const bad: unknown[] = [
			null,
			{},
			{ plate: 9999, printerId: 'p1' },
			{ plate: 'x', printerId: 'p1' },
			{ plate: plates1[0] },
			{ plate: plates1[0], printerId: 5 },
			{ plate: plates1[0], printerId: 'p'.repeat(81) },
			{ plate: plates1[0], printerId: 'p1', after: 'x' },
			{ plate: plates1[0], printerId: 'p1', after: { buildId: b1 } },
			{ plate: plates1[0], printerId: 'p1', after: { buildId: b1, unitKey: '../../x' } },
			{ plate: plates1[0], printerId: 'p1', after: { buildId: 'b'.repeat(81), unitKey: '1:1' } },
			{ plate: plates1[0], printerId: 'p1', after: { buildId: b1, unitKey: `${plates1[0]}:1` } },
			{ plate: plates1[0], printerId: 'p1', confirm: 'yes' }
		];
		for (const b of bad) expect((await call(MOVE(ev('owner', b1, b)))).status).toBe(400);
		const foreign = await call(
			MOVE(ev('owner', b1, { plate: plates1[0], printerId: 'q1', confirm: true }))
		);
		const unknown = await call(
			MOVE(ev('owner', b1, { plate: plates1[0], printerId: 'nope', confirm: true }))
		);
		expect(foreign.status).toBe(404);
		expect(foreign).toEqual(unknown);
		expect(await rowsOf(b1)).toHaveLength(0);
	});

	it('an anchor build of another workspace answers exactly like an unknown one', async () => {
		const at = (buildId: string) =>
			call(
				MOVE(
					ev('owner', b1, {
						plate: plates1[0],
						printerId: 'p1',
						after: { buildId, unitKey: '1:1' },
						confirm: true
					})
				)
			);
		const foreign = await at(other);
		const unknown = await at('nope');
		expect(foreign.status).toBe(400);
		expect(foreign).toEqual(unknown);
		expect(await rowsOf(b1)).toHaveLength(0);
	});

	it('refuses a draft with 400', async () => {
		const n = (await loadBuildView(getDb(), draft, 'owner'))!.plates[0]?.number ?? 1;
		expect(
			(await call(MOVE(ev('owner', draft, { plate: n, printerId: 'p1', confirm: true })))).status
		).toBe(400);
		expect(await rowsOf(draft)).toHaveLength(0);
	});

	it('asks for confirmation when something is only a warning (409), then moves it', async () => {
		const body = { plate: plates1[0], printerId: 'p1' };
		const first = await call(MOVE(ev('editor', b1, body)));
		// a manual printer has no bed size: warned, not refused
		expect(first.status).toBe(409);
		expect(first.body.code).toBe('move-needs-confirm');
		expect(Array.isArray(first.body.issues)).toBe(true);
		expect(await rowsOf(b1)).toHaveLength(0);
		const done = await call(MOVE(ev('editor', b1, { ...body, confirm: true })));
		expect(done.status).toBe(200);
		expect(done.body.warnings).toEqual(first.body.issues);
		const r = await rowsOf(b1);
		expect(r).toHaveLength(1);
		expect(r[0]).toMatchObject({ printerId: 'p1', pinned: true, pinPos: 0, pinAfter: null });
		const pl = (await viewOf(b1)).plates.find((p) => p.number === plates1[0])!;
		expect(pl).toMatchObject({ plannedPrinterId: 'p1', plannedPinned: true, plannedPinPos: 0 });
		expect(await acts(b1, 'plan.move')).toHaveLength(1);
		expect((await acts(b1, 'plan.move'))[0].payload).toMatchObject({
			plate: plates1[0],
			printer: 'Printer 1',
			next: true
		});
	});

	it('"next" goes in front of the pins already on that printer, "after" behind them; the anchor is stored', async () => {
		const ok = (b: Record<string, unknown>, id = b1) =>
			call(MOVE(ev('owner', id, { ...b, confirm: true })));
		expect((await ok({ plate: plates1[1], printerId: 'p1' })).status).toBe(200);
		expect((await rowsOf(b1)).find((r) => r.plateNumber === plates1[1])!.pinPos).toBe(-1);
		const after = { buildId: b1, unitKey: `${plates1[1]}:1` };
		expect((await ok({ plate: plates1[2], printerId: 'p1', after })).status).toBe(200);
		const r3 = (await rowsOf(b1)).find((r) => r.plateNumber === plates1[2])!;
		expect(r3.pinPos).toBe(1);
		expect(JSON.parse(r3.pinAfter!)).toEqual({ b: b1, k: after.unitKey });
		expect((await viewOf(b1)).plates.find((p) => p.number === plates1[2])!.plannedPinAfter).toEqual(
			after
		);
		// positions are workspace wide: another build's "next" on the same printer goes in front of all of them
		expect((await ok({ plate: plates2[0], printerId: 'p1' }, b2)).status).toBe(200);
		expect((await rowsOf(b2))[0].pinPos).toBe(-2);
		// the same move again changes nothing and writes no activity row
		const n = (await acts(b1, 'plan.move')).length;
		expect((await ok({ plate: plates1[2], printerId: 'p1', after })).status).toBe(200);
		expect(await acts(b1, 'plan.move')).toHaveLength(n);
		expect((await acts(b1, 'plan.move')).at(-1)!.payload).toMatchObject({ afterPlate: plates1[1] });
	});

	it('the demo user may move, swap and unpin plates of its own build, like it may assign them', async () => {
		// the demo holds few builds per workspace: its own sandbox workspace, with a printer
		const db = getDb();
		await db
			.insert(organization)
			.values({ id: 'orgd', name: 'orgd', slug: 'orgd', createdAt: new Date() });
		await db.insert(member).values({
			id: 'm-demo-d',
			organizationId: 'orgd',
			userId: 'demo',
			role: 'owner',
			createdAt: new Date()
		});
		for (const id of ['d1', 'd2'])
			await db
				.insert(printers)
				.values({ id, organizationId: 'orgd', name: id, kind: 'manual', host: 'manual' });
		const mine = await createBuild(
			db,
			{ organizationId: 'orgd', templateId: w.templateId, designId: null, name: 'Demo build' },
			'demo'
		);
		const [n, m] = (await loadBuildView(db, mine, 'demo'))!.plates.map((p) => p.number);
		const ok = async (r: Promise<Response> | Response) => expect((await call(r)).status).toBe(200);
		await ok(MOVE(ev('demo', mine, { plate: n, printerId: 'd1', confirm: true })));
		await ok(ASSIGN(ev('demo', mine, { plates: [n], printerId: 'd2' }, 'PUT')));
		await ok(UNPIN(ev('demo', mine, { plates: [n] })));
		await ok(
			SWAP(
				ev('demo', mine, {
					a: { plate: n, printerId: 'd1', after: null },
					b: { plate: m, printerId: 'd2', after: null },
					confirm: true
				})
			)
		);
		expect((await rowsOf(mine)).map((r) => r.printerId).sort()).toEqual(['d1', 'd2']);
	});

	it('unpin: viewers 403, bad bodies 400, and it undoes a move; asking again writes nothing', async () => {
		expect((await call(UNPIN(ev('viewer', b1, { plates: [plates1[0]] })))).status).toBe(403);
		expect((await call(UNPIN(ev('out', b1, { plates: [plates1[0]] })))).status).toBe(404);
		expect((await call(UNPIN(ev('owner', b1, { plates: [] })))).status).toBe(400);
		expect((await call(UNPIN(ev('owner', b1, { plates: [9999] })))).status).toBe(400);
		expect(
			(
				await call(
					UNPIN(ev('owner', b1, { plates: Array.from({ length: 101 }, (_, i) => plates1[0] + i) }))
				)
			).status
		).toBe(400);
		expect((await call(UNPIN(ev('editor', b1, { plates: [plates1[0]] })))).status).toBe(200);
		// the plan decides again: nothing is saved for an unpinned plate
		expect((await rowsOf(b1)).some((r) => r.plateNumber === plates1[0])).toBe(false);
		expect(await acts(b1, 'plan.unpin')).toHaveLength(1);
		expect((await call(UNPIN(ev('editor', b1, { plates: [plates1[0]] })))).status).toBe(200);
		expect(await acts(b1, 'plan.unpin')).toHaveLength(1);
		expect((await call(UNPIN(ev('owner', draft, { plates: [1] })))).status).toBe(400);
	});

	it('refuses (400, move-refused) a printer that cannot print the plate, whatever confirm says', async () => {
		await savePrinterSchedule(getDb(), 'org1', 'p2', { tz: 'UTC', windows: [], tpu: false });
		// a plate with a TPU part: the kit's tire plates
		const v = await viewOf(b2);
		const tpuPlate = v.plates.find((p) =>
			p.parts.some((s) =>
				v.parts.find((x) => x.slug === s && v.filaments.find((f) => f.key === x.role)?.tpu)
			)
		);
		expect(tpuPlate).toBeTruthy();
		if (!tpuPlate) return;
		const r = await call(
			MOVE(ev('owner', b2, { plate: tpuPlate.number, printerId: 'p2', confirm: true }))
		);
		expect(r.status).toBe(400);
		expect(r.body.code).toBe('move-refused');
		expect((r.body.issues as { code: string }[])[0].code).toBe('no-tpu');
	});
});

describe('POST /plan/swap', () => {
	const target = (printerId: string, after: unknown = null) => ({ printerId, after });

	it('checks access on both builds and the workspace', async () => {
		const body = {
			a: { plate: plates1[3], ...target('p2') },
			b: { plate: plates2[1], buildId: b2, ...target('p1') },
			confirm: true
		};
		expect((await call(SWAP(ev(null, b1, body)))).status).toBe(401);
		expect((await call(SWAP(ev('viewer', b1, body)))).status).toBe(403);
		expect((await call(SWAP(ev('out', b1, body)))).status).toBe(404);
		// the other build is in another workspace: as good as unknown
		const cross = await call(SWAP(ev('owner', b1, { ...body, b: { ...body.b, buildId: other } })));
		const unknown = await call(
			SWAP(ev('owner', b1, { ...body, b: { ...body.b, buildId: 'nope' } }))
		);
		expect(cross.status).toBe(404);
		expect(cross).toEqual(unknown);
		expect((await call(SWAP(ev('owner', b1, { a: body.a })))).status).toBe(400);
		expect(
			(await call(SWAP(ev('owner', b1, { a: body.a, b: { ...body.a, plate: body.a.plate } }))))
				.status
		).toBe(400);
		expect((await rowsOf(b2)).some((r) => r.plateNumber === plates2[1])).toBe(false);
	});

	it('swaps two plates of two builds in one step and writes a row on each', async () => {
		const body = {
			a: { plate: plates1[3], ...target('p2') },
			b: {
				plate: plates2[1],
				buildId: b2,
				...target('p1', { buildId: b1, unitKey: `${plates1[2]}:1` })
			},
			confirm: true
		};
		const r = await call(SWAP(ev('editor', b1, body)));
		expect(r.status).toBe(200);
		const a = (await rowsOf(b1)).find((x) => x.plateNumber === plates1[3])!;
		const b = (await rowsOf(b2)).find((x) => x.plateNumber === plates2[1])!;
		expect(a).toMatchObject({ printerId: 'p2', pinned: true });
		expect(b).toMatchObject({ printerId: 'p1', pinned: true });
		expect(JSON.parse(b.pinAfter!)).toEqual({ b: b1, k: `${plates1[2]}:1` });
		expect((await acts(b1, 'plan.swap'))[0].payload).toMatchObject({
			plate: plates1[3],
			printer: 'Printer 2',
			withPlate: plates2[1],
			withPrinter: 'Printer 1',
			withBuild: 'Build 2'
		});
		expect((await acts(b2, 'plan.swap'))[0].payload).toMatchObject({
			plate: plates2[1],
			withBuild: 'Build 1'
		});
	});

	it('changes nothing when one half is refused (confirm missing)', async () => {
		const before = [(await rowsOf(b1)).length, (await rowsOf(b2)).length];
		const r = await call(
			SWAP(
				ev('owner', b1, {
					a: { plate: plates1[4], ...target('p1') },
					b: { plate: plates2[2], buildId: b2, ...target('p2') }
				})
			)
		);
		expect([409, 400]).toContain(r.status);
		expect([(await rowsOf(b1)).length, (await rowsOf(b2)).length]).toEqual(before);
	});

	it('refuses a draft on either side before anything is written or published', async () => {
		const seen: string[] = [];
		const off = subscribeBuildEvents(b1, (e) => seen.push(e.type));
		const body = {
			a: { plate: plates1[3], ...target('p2') },
			b: { plate: 1, buildId: draft, ...target('p1') },
			confirm: true
		};
		const before = (await rowsOf(b1)).length;
		const swaps = (await acts(b1, 'plan.swap')).length;
		expect((await call(SWAP(ev('owner', b1, body)))).status).toBe(400);
		off();
		expect(seen).toEqual([]);
		expect(await rowsOf(b1)).toHaveLength(before);
		expect(await acts(b1, 'plan.swap')).toHaveLength(swaps);
	});

	it('clears the plan-units cache of the workspace', async () => {
		await workspacePlanUnitsCached(getDb(), 'org1', 'owner', b1, Date.now());
		expect(planUnitsCacheSize()).toBeGreaterThan(0);
		const r = await call(
			MOVE(ev('owner', b1, { plate: plates1[0], printerId: 'p2', confirm: true }))
		);
		expect(r.status).toBe(200);
		expect(planUnitsCacheSize()).toBe(0);
	});
});

describe('plan/assign next to manual moves', () => {
	it('a plain pin through assign keeps a manual place where it is and drops it elsewhere; unpinning through assign removes the row', async () => {
		const n = plates2[2];
		const put = (body: unknown) => ASSIGN(ev('owner', b2, body, 'PUT'));
		const mv = await call(
			MOVE(ev('owner', b2, { plate: n, printerId: 'p1', after: null, confirm: true }))
		);
		expect(mv.status).toBe(200);
		const pos = (await rowsOf(b2)).find((r) => r.plateNumber === n)!.pinPos;
		expect(pos).not.toBeNull();
		expect((await put({ plates: [n], printerId: 'p1' })).status).toBe(200);
		// pinning where it already is keeps the manual place; a plain pin elsewhere drops it
		expect((await rowsOf(b2)).find((r) => r.plateNumber === n)).toMatchObject({
			printerId: 'p1',
			pinned: true,
			pinPos: pos
		});
		expect((await put({ plates: [n], printerId: 'p2' })).status).toBe(200);
		expect((await rowsOf(b2)).find((r) => r.plateNumber === n)).toMatchObject({
			printerId: 'p2',
			pinned: true,
			pinPos: null,
			pinAfter: null
		});
		expect((await put({ plates: [n], printerId: 'p1', pinned: false })).status).toBe(200);
		expect((await rowsOf(b2)).some((r) => r.plateNumber === n)).toBe(false);
		// a printer of another workspace is a 404, like an unknown one
		const foreign = await call(put({ plates: [n], printerId: 'q1' }));
		expect(foreign.status).toBe(404);
		expect(foreign).toEqual(await call(put({ plates: [n], printerId: 'nope' })));
	});
});
