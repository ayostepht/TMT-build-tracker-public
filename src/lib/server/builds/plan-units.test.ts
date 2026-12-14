import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { member, organization, templates, user } from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { createBuild } from './create';
import {
	clearPlanUnitsCache,
	MAX_MEMO_ENTRIES,
	MAX_MEMO_PER_WORKSPACE,
	planUnitsCacheSize,
	TtlMemo,
	workspacePlanUnitsCached
} from './plan-units';

describe('TtlMemo per-workspace cap', () => {
	it('one workspace past its cap evicts only its own oldest entries', () => {
		const m = new TtlMemo<number>(10_000, 100, 3);
		m.set('o2\u0001a', 1, 1);
		m.set('o2\u0001b', 2, 1);
		for (let i = 0; i < 10; i++) m.set(`o1\u0001${i}`, i, 2 + i);
		expect(m.get('o2\u0001a', 20)).toBe(1);
		expect(m.get('o2\u0001b', 20)).toBe(2);
		expect(m.get('o1\u00019', 20)).toBe(9);
		expect(m.get('o1\u00018', 20)).toBe(8);
		expect(m.get('o1\u00017', 20)).toBe(7);
		expect(m.get('o1\u00016', 20)).toBeUndefined();
		expect(m.size).toBe(5);
	});

	it('re-setting a key in a full workspace keeps the others, and the global cap still holds', () => {
		const m = new TtlMemo<number>(10_000, 6, 3);
		for (const k of ['a', 'b', 'c']) m.set(`o1\u0001${k}`, 1, 1);
		m.set('o1\u0001a', 2, 2);
		expect(m.size).toBe(3);
		expect(m.get('o1\u0001b', 3)).toBe(1);
		for (let o = 2; o < 6; o++) for (const k of ['a', 'b', 'c']) m.set(`o${o}\u0001${k}`, 1, 3 + o);
		expect(m.size).toBeLessThanOrEqual(6);
		expect(m.get('o5\u0001c', 20)).toBe(1);
	});

	it('the shared memo is capped per workspace below the global cap', () => {
		expect(MAX_MEMO_PER_WORKSPACE).toBeLessThan(MAX_MEMO_ENTRIES);
	});
});

describe('the per-workspace cap with the in-flight map', () => {
	let db: Db;
	const buildIds: string[] = [];
	const N = MAX_MEMO_PER_WORKSPACE + 3;

	beforeAll(async () => {
		db = await createTestDb();
		await seedTemplates(db, templateSeeds);
		const templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
		for (const o of ['big', 'small'])
			await db.insert(organization).values({ id: o, name: o, slug: o, createdAt: new Date() });
		await db.insert(user).values({ id: 'owner', name: 'owner', email: 'owner@example.test' });
		for (const o of ['big', 'small'])
			await db.insert(member).values({
				id: `m-${o}`,
				organizationId: o,
				userId: 'owner',
				role: 'owner',
				createdAt: new Date()
			});
		for (let i = 0; i < N; i++)
			buildIds.push(
				await createBuild(
					db,
					{ organizationId: 'big', templateId, designId: null, name: `B${i}` },
					'owner'
				)
			);
	}, 120_000);
	afterAll(async () => {
		clearPlanUnitsCache();
		await dropTestDb(db);
	});

	it('a workspace with many builds stays under its cap and leaves another workspace alone', async () => {
		clearPlanUnitsCache();
		const now = Date.now();
		const small = await workspacePlanUnitsCached(db, 'small', 'owner', null, now);
		for (const id of buildIds) await workspacePlanUnitsCached(db, 'big', 'owner', id, now);
		expect(planUnitsCacheSize()).toBe(MAX_MEMO_PER_WORKSPACE + 1);
		// the other workspace's entry is still served from the memo
		expect(await workspacePlanUnitsCached(db, 'small', 'owner', null, now)).toBe(small);
		// the oldest key of the big workspace was evicted: asking again computes a fresh answer, and
		// concurrent asks for that evicted key still share one computation
		const [a, b] = await Promise.all([
			workspacePlanUnitsCached(db, 'big', 'owner', buildIds[0], now),
			workspacePlanUnitsCached(db, 'big', 'owner', buildIds[0], now)
		]);
		expect(a).toBe(b);
		expect(planUnitsCacheSize()).toBe(MAX_MEMO_PER_WORKSPACE + 1);
	}, 120_000);
});
