/**
 * The plan write routes are open to demo users (the demo lets people try moves and pins), so they must be
 * bounded like every other write: the per-user write rate covers every plan path, and pins overwrite
 * (one row per plate, however many moves) while the activity log is pruned per build.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { dropTestDb } from '../db/testing';
import { activity, buildPlatePlans } from '../db/schema';
import { MAX_ACTIVITY_PER_BUILD } from '../quota';
import { resetWriteRate, writeRateResponse } from '../write-rate';
import { assignPlanned } from './actions';
import { movePlate, unpinPlates } from './plan-moves';
import { makeWorld, type World } from './plan-world.fixture';

let w: World | undefined;
afterEach(async () => {
	if (w) await dropTestDb(w.db);
	w = undefined;
	vi.unstubAllEnvs();
});
beforeEach(() => {
	resetWriteRate();
	vi.stubEnv('TMT_MODE', 'public');
	vi.stubEnv('PUBLIC_URL', 'https://example.test');
});

describe('plan writes and the write rate', () => {
	it.each([
		['POST', '/api/builds/b1/plan/move'],
		['POST', '/api/builds/b1/plan/swap'],
		['POST', '/api/builds/b1/plan/unpin'],
		['PUT', '/api/builds/b1/plan/assign']
	])('%s %s is refused with 429 once the burst is used', async (method, path) => {
		const user = { id: `demo-${path}`, email: 'demo@example.test', emailVerified: false };
		let refused: Response | null = null;
		for (let i = 0; i < 61 && !refused; i++)
			refused = await writeRateResponse(user, method, path, () => false, 1_000_000);
		expect(refused?.status).toBe(429);
	});
});

describe('plan writes do not grow rows', () => {
	it('many moves, pins and unpins leave one pin row per plate and a pruned activity log', async () => {
		w = await makeWorld({ builds: 1 });
		const [A] = w.builds;
		const plate = w.plates.get(A)![0];
		for (let i = 0; i < 40; i++) {
			await movePlate(w.db, A, 'owner', {
				plate,
				printerId: i % 2 ? 'p1' : 'p2',
				confirm: true
			});
			await assignPlanned(w.db, A, 'owner', { plates: [plate], printerId: 'p1' });
			if (i % 5 === 0) await unpinPlates(w.db, A, 'owner', { plates: [plate] });
		}
		const rows = await w.db.select().from(buildPlatePlans).where(eq(buildPlatePlans.buildId, A));
		expect(rows.filter((r) => r.plateNumber === plate && r.pinned).length).toBeLessThanOrEqual(1);
		expect(rows.length).toBeLessThanOrEqual(w.plates.get(A)!.length);
		const acts = await w.db.select().from(activity).where(eq(activity.buildId, A));
		expect(acts.length).toBeLessThanOrEqual(MAX_ACTIVITY_PER_BUILD + 250);
	});
});
