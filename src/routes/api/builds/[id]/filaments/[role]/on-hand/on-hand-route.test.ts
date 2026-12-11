import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { first, type Db } from '#lib/server/db/index.ts';
import { createTestDb, dropTestDb } from '#lib/server/db/testing.ts';
import { member, organization, templates, user } from '#lib/server/db/schema.ts';
import { templateSeeds } from '#lib/server/seed/index.ts';
import { seedTemplates } from '#lib/server/seed/run.ts';
import { createBuild } from '#lib/server/builds/create.ts';
import { loadBuildView } from '#lib/server/builds/view.ts';
import { PUT } from './+server.ts';

// PUT /api/builds/[id]/filaments/[role]/on-hand: 401 signed out, 404 outsider or unknown color, 403 viewer,
// 400 bad body or a draft, 200 for editors and owners (a demo user keeps its sandbox: build writes are open).

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('#lib/server/db/index.ts', async (orig) => ({
	...(await orig<object>()),
	getDb: () => h.db
}));
const getDb = () => h.db as Db;

let buildId: string;
let draftId: string;
let role: string;

const ev = (as: string | null, params: Record<string, string>, body: unknown) =>
	({
		request: new Request('http://x.test/api', {
			method: 'PUT',
			body: JSON.stringify(body),
			headers: { 'content-type': 'application/json' }
		}),
		locals: { user: as ? { id: as } : null },
		params,
		url: new URL('http://x.test/api')
	}) as never;
const code = async (p: Promise<Response> | Response) => (await p).status;
const filament = async (id: string) => (await loadBuildView(getDb(), id, 'owner'))!.filaments[0];

beforeAll(async () => {
	const db = await createTestDb();
	h.db = db;
	await seedTemplates(db, templateSeeds);
	await db.insert(organization).values({ id: 'org1', name: 'C', slug: 'c', createdAt: new Date() });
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
	const templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	buildId = await createBuild(
		db,
		{ organizationId: 'org1', templateId, designId: null, name: 'B' },
		'owner'
	);
	draftId = await createBuild(
		db,
		{ organizationId: 'org1', templateId, designId: null, name: 'D', kind: 'draft' },
		'owner'
	);
	role = (await filament(buildId)).key;
});

afterAll(async () => {
	await dropTestDb(getDb());
});

describe('on-hand route', () => {
	const p = () => ({ id: buildId, role });
	it('needs a signed-in member: 401 signed out, 404 outsider or unknown build/color', async () => {
		expect(await code(PUT(ev(null, p(), { notOnHand: true })))).toBe(401);
		expect(await code(PUT(ev('out', p(), { notOnHand: true })))).toBe(404);
		expect(await code(PUT(ev('owner', { id: 'nope', role }, { notOnHand: true })))).toBe(404);
		expect(await code(PUT(ev('owner', { id: buildId, role: 'nope' }, { notOnHand: true })))).toBe(
			404
		);
	});
	it('viewers get 403', async () => {
		expect(await code(PUT(ev('viewer', p(), { notOnHand: true })))).toBe(403);
	});
	it('bad bodies and drafts get 400', async () => {
		expect(await code(PUT(ev('editor', p(), {})))).toBe(400);
		expect(await code(PUT(ev('editor', p(), { notOnHand: true, backOn: '2026-13-40' })))).toBe(400);
		const dRole = (await filament(draftId)).key;
		expect(await code(PUT(ev('owner', { id: draftId, role: dRole }, { notOnHand: true })))).toBe(
			400
		);
	});
	it('editors and owners get 200 and the view changes', async () => {
		expect(await code(PUT(ev('editor', p(), { notOnHand: true, backOn: '2099-01-01' })))).toBe(200);
		expect(await filament(buildId)).toMatchObject({ notOnHand: true, backOn: '2099-01-01' });
		expect(await code(PUT(ev('owner', p(), { notOnHand: false })))).toBe(200);
		expect(await filament(buildId)).toMatchObject({ notOnHand: false, backOn: null });
	});
});
