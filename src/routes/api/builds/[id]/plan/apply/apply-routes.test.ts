import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { first, type Db } from '#lib/server/db/index.ts';
import { createTestDb, dropTestDb } from '#lib/server/db/testing.ts';
import {
	activity,
	buildPlatePlans,
	member,
	organization,
	printers,
	templates,
	user
} from '#lib/server/db/schema.ts';
import { templateSeeds } from '#lib/server/seed/index.ts';
import { seedTemplates } from '#lib/server/seed/run.ts';
import { createBuild } from '#lib/server/builds/create.ts';
import { loadBuildView } from '#lib/server/builds/view.ts';
import { REARRANGE_KINDS } from '#lib/server/builds/arrange-plan.ts';
import { POST } from './+server.ts';
import { PUT as ASSIGN } from '../assign/+server.ts';

// Print planner 3c: accept the plan. 401 anonymous, 404 non-member and foreign printers, 403 viewer,
// 400 bad input and drafts; pinned plates stay; one activity row for the lot.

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
		locals: { user: as ? { id: as } : null },
		params: { id },
		url: new URL('http://x.test/api')
	}) as never;
const code = async (p: Promise<Response> | Response) => (await p).status;

let build = '';
let draft = '';
let plates: number[] = [];

beforeAll(async () => {
	const db = await createTestDb();
	h.db = db;
	await seedTemplates(db, templateSeeds);
	const templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	for (const o of ['org1', 'org2'])
		await db.insert(organization).values({ id: o, name: o, slug: o, createdAt: new Date() });
	for (const id of ['owner', 'editor', 'viewer', 'out']) {
		await db.insert(user).values({ id, name: id, email: `${id}@example.test` });
		if (id !== 'out')
			await db.insert(member).values({
				id: `m-${id}`,
				organizationId: 'org1',
				userId: id,
				role: id,
				createdAt: new Date()
			});
	}
	for (const [id, org, name] of [
		['p1', 'org1', 'Garage Centauri'],
		['p2', 'org1', 'P1S'],
		['px', 'org2', 'Elsewhere']
	])
		await db
			.insert(printers)
			.values({ id, organizationId: org, name, kind: 'manual', host: 'manual' });
	build = await createBuild(
		db,
		{ organizationId: 'org1', templateId, designId: null, name: 'B' },
		'owner'
	);
	draft = await createBuild(
		db,
		{ organizationId: 'org1', templateId, designId: null, name: 'D', kind: 'draft' },
		'owner'
	);
	plates = (await loadBuildView(db, build, 'owner'))!.plates.map((p) => p.number);
});

afterAll(async () => {
	await dropTestDb(getDb());
});

const planCount = async () => (await getDb().select().from(buildPlatePlans)).length;
const applyRows = async () =>
	(await getDb().select().from(activity).where(eq(activity.buildId, build))).filter(
		(a) => a.kind === 'plan.apply'
	);

describe('POST /api/builds/[id]/plan/apply', () => {
	const body = () => ({
		assignments: [
			{ plate: plates[0], printerId: 'p1' },
			{ plate: plates[1], printerId: 'p2' },
			{ plate: plates[2], printerId: 'p1' }
		]
	});
	it('refuses anonymous (401), outsiders (404) and viewers (403) and writes nothing', async () => {
		expect(await code(POST(ev(null, build, body())))).toBe(401);
		expect(await code(POST(ev('out', build, body())))).toBe(404);
		expect(await code(POST(ev('owner', 'nope', body())))).toBe(404);
		expect(await code(POST(ev('viewer', build, body())))).toBe(403);
		expect(await planCount()).toBe(0);
	});
	it('refuses bad input with 400 and a foreign printer with 404', async () => {
		const bad: unknown[] = [
			{},
			{ assignments: [] },
			{ assignments: 'x' },
			{ assignments: [{ plate: 9999, printerId: 'p1' }] },
			{ assignments: [{ plate: plates[0] }] },
			{ assignments: [{ plate: plates[0], printerId: 5 }] },
			{ assignments: Array.from({ length: 501 }, () => ({ plate: plates[0], printerId: 'p1' })) }
		];
		for (const b of bad) expect(await code(POST(ev('owner', build, b)))).toBe(400);
		expect(
			await code(POST(ev('owner', build, { assignments: [{ plate: plates[0], printerId: 'px' }] })))
		).toBe(404);
		expect(await planCount()).toBe(0);
	});
	it('refuses a draft with 400', async () => {
		const v = (await loadBuildView(getDb(), draft, 'owner'))!;
		const n = v.plates[0]?.number ?? 1;
		expect(
			await code(POST(ev('owner', draft, { assignments: [{ plate: n, printerId: 'p1' }] })))
		).toBe(400);
	});
	it('editors accept the plan: one activity row, pinned plates untouched', async () => {
		// pin plate 2 to P1S first
		expect(
			await code(
				ASSIGN(ev('owner', build, { plates: [plates[1]], printerId: 'p2', pinned: true }, 'PUT'))
			)
		).toBe(200);
		const res = await POST(
			ev('editor', build, {
				assignments: [
					{ plate: plates[0], printerId: 'p1' },
					{ plate: plates[1], printerId: 'p1' }, // pinned: stays on p2
					{ plate: plates[2], printerId: 'p1' }
				]
			})
		);
		expect(res.status).toBe(200);
		const v = (await loadBuildView(getDb(), build, 'owner'))!;
		const on = (n: number) => v.plates.find((p) => p.number === n)!;
		expect(on(plates[0]).plannedPrinterId).toBe('p1');
		expect(on(plates[0]).plannedPinned).toBeFalsy();
		expect(on(plates[1]).plannedPrinterId).toBe('p2');
		expect(on(plates[1]).plannedPinned).toBe(true);
		expect(on(plates[2]).plannedPrinterId).toBe('p1');
		const rows = await applyRows();
		expect(rows).toHaveLength(1);
		expect(rows[0].payload).toEqual({ count: 2, printers: ['Garage Centauri'] });
	});
	it('an unchanged plan writes no second row; a later partial plan keeps the others', async () => {
		expect(
			await code(
				POST(
					ev('owner', build, {
						assignments: [
							{ plate: plates[0], printerId: 'p1' },
							{ plate: plates[2], printerId: 'p1' }
						]
					})
				)
			)
		).toBe(200);
		expect(await applyRows()).toHaveLength(1);
		expect(
			await code(POST(ev('owner', build, { assignments: [{ plate: plates[0], printerId: 'p2' }] })))
		).toBe(200);
		const v = (await loadBuildView(getDb(), build, 'owner'))!;
		expect(v.plates.find((p) => p.number === plates[0])!.plannedPrinterId).toBe('p2');
		expect(v.plates.find((p) => p.number === plates[2])!.plannedPrinterId).toBe('p1');
		expect(await applyRows()).toHaveLength(2);
	});
	it('is not a plates.* kind and never re-arranges', () => {
		expect('plan.apply'.startsWith('plates.')).toBe(false);
		expect(REARRANGE_KINDS.has('plan.apply')).toBe(false);
	});
});
