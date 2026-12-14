/**
 * Measurement, not a test: what the live plan adds to a build view. Skipped unless `PLAN_PERF=1`; it asserts
 * nothing about time. Run: `PLAN_PERF=1 npx vitest run src/lib/server/builds/plan-perf.test.ts`.
 *
 * "Before" is the old code path: a view without the live plan (`{ livePlan: false }`, which is what every view
 * cost before the live plan existed). "After, cold" clears the plan caches before each run; "after, warm" reads
 * the cached plan. Besides time it counts SQL statements and sequential waves (a wave = statements issued
 * while none was still running = one round trip on a remote database; a wave bigger than the pool costs
 * more round trips on the wire, shown as `wire`).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dropTestDb } from '../db/testing';
import { clearPlanUnitsCache } from './plan-units';
import { makeWorld, type World } from './plan-world.fixture';
import { loadBuildView } from './view';

const RUNS = 12;
const POOL = 10; // production's default DATABASE_POOL_MAX: how many statements one round trip can carry
let w: World;

beforeAll(async () => {
	if (!process.env.PLAN_PERF) return;
	w = await makeWorld({ builds: 5, printers: 3, max: POOL });
});
afterAll(async () => {
	if (w) await dropTestDb(w.db);
});

type Meter = { statements: number; waves: number; wire: number };
function meter(db: World['db']) {
	const client = db.$client as unknown as { unsafe: (...a: unknown[]) => unknown };
	const orig = client.unsafe.bind(client);
	let inflight = 0;
	let wave = 0;
	const m: Meter = { statements: 0, waves: 0, wire: 0 };
	const closeWave = () => {
		if (wave) m.wire += Math.ceil(wave / POOL);
		wave = 0;
	};
	client.unsafe = (...a: unknown[]) => {
		const q = orig(...a) as { then: (...x: unknown[]) => unknown };
		const then = q.then.bind(q);
		q.then = (res: unknown, rej: unknown) => {
			m.statements++;
			if (inflight === 0) {
				closeWave();
				m.waves++;
			}
			wave++;
			inflight++;
			const done = () => {
				inflight--;
			};
			return then(
				(v: unknown) => {
					done();
					return (res as ((v: unknown) => unknown) | undefined)?.(v) ?? v;
				},
				(e: unknown) => {
					done();
					if (rej) return (rej as (e: unknown) => unknown)(e);
					throw e;
				}
			);
		};
		return q;
	};
	return {
		reset: () => {
			m.statements = m.waves = m.wire = 0;
			wave = 0;
		},
		read: () => {
			closeWave();
			return { ...m };
		},
		restore: () => (client.unsafe = orig)
	};
}

const stats = (xs: number[]) => {
	const s = [...xs].sort((a, b) => a - b);
	return `median ${s[Math.floor(s.length / 2)].toFixed(1)} ms, worst ${s.at(-1)!.toFixed(1)} ms`;
};

describe.skipIf(!process.env.PLAN_PERF)('what the live plan adds to a build view', () => {
	it('prints times, statements and waves', async () => {
		const id = w.builds[2];
		const m = meter(w.db);
		const lines: string[] = [];
		const run = async (label: string, fn: () => Promise<unknown>, before?: () => void) => {
			const times: number[] = [];
			let last: Meter = { statements: 0, waves: 0, wire: 0 };
			await fn(); // warm the connections and the planner
			for (let i = 0; i < RUNS; i++) {
				before?.();
				m.reset();
				const t = performance.now();
				await fn();
				times.push(performance.now() - t);
				last = m.read();
			}
			lines.push(
				`${label.padEnd(34)} ${stats(times)} | ${last.statements} statements, ${last.waves} waves (${last.wire} on the wire with a pool of ${POOL})`
			);
		};
		await run('before (no live plan)', () => loadBuildView(w.db, id, 'owner', { livePlan: false }));
		await run(
			'after, cold (plan computed)',
			() => loadBuildView(w.db, id, 'owner'),
			() => clearPlanUnitsCache()
		);
		await run('after, warm (plan cached)', () => loadBuildView(w.db, id, 'owner'));
		m.restore();
		process.stdout.write(`\n${lines.join('\n')}\n`);
		expect(lines).toHaveLength(3); // the measurement ran; no timing is asserted
	}, 120_000);
});
