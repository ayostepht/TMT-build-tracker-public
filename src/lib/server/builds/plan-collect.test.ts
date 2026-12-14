/** `collectPlan` loads the other builds' views in groups on the pool; the answer equals the sequential one. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dropTestDb } from '../db/testing';
import { collectPlan, MAX_PLAN_BUILDS, PLAN_LOAD_GROUP } from './plan-units';
import { makeWorld, type World } from './plan-world.fixture';

let w: World;
beforeAll(async () => {
	w = await makeWorld({ builds: MAX_PLAN_BUILDS + 3, printers: 3 });
}, 120_000);
afterAll(() => dropTestDb(w.db));

const NOW = 1_800_000_000_000;

describe('collectPlan: grouped loading equals sequential loading', () => {
	it('names the group size', () => expect(PLAN_LOAD_GROUP).toBe(4));

	it.each([null, 2, 5])(
		'a workspace over the build cap (exclude index %s): same units, order, stock, printers, truncated',
		async (ex) => {
			const exclude = ex === null ? null : w.builds[ex];
			const seq = await collectPlan(w.db, 'org1', 'owner', exclude, NOW, { group: 1 });
			const grouped = await collectPlan(w.db, 'org1', 'owner', exclude, NOW, { group: 4 });
			const dflt = await collectPlan(w.db, 'org1', 'owner', exclude, NOW);
			expect(seq.truncated).toBe(true);
			expect(seq.order.filter((o) => !o.self)).toHaveLength(MAX_PLAN_BUILDS);
			expect(seq.units.length).toBeGreaterThan(0);
			expect(grouped).toEqual(seq);
			expect(dflt).toEqual(seq);
		}
	);

	it('inside a transaction it stays sequential and gives the same answer', async () => {
		const seq = await collectPlan(w.db, 'org1', 'owner', w.builds[1], NOW, { group: 1 });
		const inTx = await w.db.transaction((tx) => collectPlan(tx, 'org1', 'owner', w.builds[1], NOW));
		expect(inTx).toEqual(seq);
	});
});
