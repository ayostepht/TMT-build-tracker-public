/**
 * Saving Settings → Build details sends every field. Only fields that really change are recorded:
 * empty to empty logs nothing, and a save that changes nothing writes no activity row and emits no event.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { activity, builds, member, organization, templates, user } from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { subscribeBuildEvents } from '../events';
import { updateBuild } from './actions';
import { createBuild } from './create';

let db: Db;
let id: string;

afterEach(() => dropTestDb(db));

beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	const templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	await db
		.insert(organization)
		.values({ id: 'org1', name: 'Team', slug: 'team', createdAt: new Date() });
	await db.insert(user).values({ id: 'owner', name: 'Owen', email: 'owner@example.test' });
	await db.insert(member).values({
		id: 'm1',
		organizationId: 'org1',
		userId: 'owner',
		role: 'owner',
		createdAt: new Date()
	});
	id = await createBuild(
		db,
		{ organizationId: 'org1', templateId, designId: null, name: 'B' },
		'owner'
	);
});

const rows = async () =>
	(await db.select().from(activity).where(eq(activity.buildId, id))).filter(
		(r) => r.kind === 'build.update'
	);
const phase = async () =>
	(await first(db.select({ p: builds.phase }).from(builds).where(eq(builds.id, id))))!.p;
const form = async (over: Record<string, unknown> = {}) => ({
	name: 'B',
	recipient: null,
	hospital: null,
	deliveryDate: null,
	phase: await phase(),
	...over
});

describe('updateBuild records only real changes', () => {
	it('a save of already-empty fields writes no row and emits no event', async () => {
		const events: unknown[] = [];
		const body = await form();
		const off = subscribeBuildEvents(id, (e) => events.push(e));
		await updateBuild(db, id, 'owner', body);
		off();
		expect(await rows()).toHaveLength(0);
		expect(events).toHaveLength(0);
	});

	it('logs only the fields that changed', async () => {
		await updateBuild(db, id, 'owner', await form({ recipient: 'Sam' }));
		await updateBuild(db, id, 'owner', await form({ recipient: 'Sam', hospital: 'General' }));
		const payloads = (await rows()).map((r) => r.payload);
		expect(payloads).toHaveLength(2);
		expect(payloads[1]).toEqual({ hospital: 'General' });
		await updateBuild(db, id, 'owner', await form({ recipient: 'Sam', hospital: 'General' }));
		expect(await rows()).toHaveLength(2);
	});

	it('clearing a set field is still logged', async () => {
		await updateBuild(db, id, 'owner', await form({ recipient: 'Sam' }));
		await updateBuild(db, id, 'owner', await form());
		expect((await rows()).map((r) => r.payload)).toEqual([
			{ recipient: 'Sam' },
			{ recipient: null }
		]);
	});
});
