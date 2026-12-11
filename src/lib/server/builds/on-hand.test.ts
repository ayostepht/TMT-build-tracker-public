import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { activity, member, organization, templates, user } from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { setFilamentOnHand } from './actions';
import { createBuild } from './create';
import { loadBuildView } from './view';
import { describeActivity } from '../../domain/activity';

// "Not on hand" on a colour slot: who may set it, what is stored, drafts, activity.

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
	for (const u of ['owner', 'editor', 'viewer', 'out']) {
		await db.insert(user).values({ id: u, name: `User ${u}`, email: `${u}@example.test` });
		if (u !== 'out')
			await db
				.insert(member)
				.values({ id: `m-${u}`, organizationId: orgId, userId: u, role: u, createdAt: new Date() });
	}
});

const mk = (kind: 'build' | 'draft' = 'build', name = 'B') =>
	createBuild(db, { organizationId: orgId, templateId, designId: null, name, kind }, 'owner');
const view = async (id: string) => (await loadBuildView(db, id, 'owner'))!;
const status = async (fn: () => Promise<unknown>) => {
	try {
		await fn();
	} catch (e) {
		return (e as { status?: number }).status;
	}
	return 0;
};
/** 'YYYY-MM-DD' of `days` days from today (UTC). */
const day = (days: number) => new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);

describe('setFilamentOnHand', () => {
	it('marks and unmarks a color, with a date kept only while it is marked', async () => {
		const id = await mk();
		const key = (await view(id)).filaments[0].key;
		expect((await view(id)).filaments[0]).toMatchObject({ notOnHand: false, backOn: null });
		await setFilamentOnHand(db, id, 'editor', key, { notOnHand: true, backOn: day(3) });
		expect((await view(id)).filaments[0]).toMatchObject({ notOnHand: true, backOn: day(3) });
		await setFilamentOnHand(db, id, 'owner', key, { notOnHand: true });
		expect((await view(id)).filaments[0]).toMatchObject({ notOnHand: true, backOn: null });
		await setFilamentOnHand(db, id, 'owner', key, { notOnHand: true, backOn: day(3) });
		await setFilamentOnHand(db, id, 'owner', key, { notOnHand: false, backOn: day(3) });
		expect((await view(id)).filaments[0]).toMatchObject({ notOnHand: false, backOn: null });
	});

	it('clears a date in the past; today and tomorrow stay', async () => {
		const id = await mk();
		const key = (await view(id)).filaments[0].key;
		await setFilamentOnHand(db, id, 'owner', key, { notOnHand: true, backOn: day(-5) });
		expect((await view(id)).filaments[0]).toMatchObject({ notOnHand: true, backOn: null });
		await setFilamentOnHand(db, id, 'owner', key, { notOnHand: true, backOn: day(0) });
		expect((await view(id)).filaments[0].backOn).toBe(day(0));
	});

	it('refuses bad input with 400 and an unknown color with 404', async () => {
		const id = await mk();
		const key = (await view(id)).filaments[0].key;
		const bad = (body: unknown) => status(() => setFilamentOnHand(db, id, 'owner', key, body));
		expect(await bad(null)).toBe(400);
		expect(await bad({})).toBe(400);
		expect(await bad({ notOnHand: 'yes' })).toBe(400);
		expect(await bad({ notOnHand: true, backOn: '2026-02-30' })).toBe(400);
		expect(await bad({ notOnHand: true, backOn: 'tomorrow' })).toBe(400);
		expect(await bad({ notOnHand: true, backOn: 20261212 })).toBe(400);
		expect(
			await status(() => setFilamentOnHand(db, id, 'owner', 'nope', { notOnHand: true }))
		).toBe(404);
	});

	it('is for owners and editors; viewers 403, outsiders 404, drafts 400', async () => {
		const id = await mk();
		const key = (await view(id)).filaments[0].key;
		expect(await status(() => setFilamentOnHand(db, id, 'viewer', key, { notOnHand: true }))).toBe(
			403
		);
		expect(await status(() => setFilamentOnHand(db, id, 'out', key, { notOnHand: true }))).toBe(
			404
		);
		expect((await view(id)).filaments[0].notOnHand).toBe(false);
		const draft = await mk('draft');
		const dkey = (await view(draft)).filaments[0].key;
		expect(
			await status(() => setFilamentOnHand(db, draft, 'owner', dkey, { notOnHand: true }))
		).toBe(400);
		expect((await view(draft)).filaments[0].notOnHand).toBe(false);
	});

	it('writes an activity row that reads as a sentence', async () => {
		const id = await mk();
		const v = await view(id);
		const key = v.filaments[0].key;
		await setFilamentOnHand(db, id, 'editor', key, { notOnHand: true, backOn: day(3) });
		await setFilamentOnHand(db, id, 'editor', key, { notOnHand: false });
		const rows = (await db.select().from(activity).where(eq(activity.buildId, id))).filter(
			(a) => a.kind === 'filament.on-hand'
		);
		expect(rows).toHaveLength(2);
		expect(rows[0].payload).toMatchObject({ role: key, notOnHand: true, backOn: day(3) });
		expect(rows[1].payload).toMatchObject({ role: key, notOnHand: false });
		const text = describeActivity(
			{ kind: rows[1].kind, userName: 'Ed', payload: rows[1].payload } as never,
			v
		);
		expect(text).toContain('as on hand again');
	});
});
