/**
 * Manual moves under concurrency (hosted runs requests at the same time):
 * - a swap across two builds is ONE transaction that takes both build locks in a fixed order, so opposite
 *   swaps queue instead of deadlocking, and a refusal leaves no half swap;
 * - positions on a printer are workspace-wide: two moves on different builds never get the same `pin_pos`;
 * - a mutation never waits on the pool for a second connection (pool of 2, many mutations at once);
 * - the plan caches are cleared after the commit, never inside the transaction, and events come after it.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { dropTestDb } from '../db/testing';
import { advisoryLock } from '../db';
import { activity, buildPlatePlans, builds, member } from '../db/schema';
import { subscribeBuildEvents } from '../events';
import { ApiError } from '../access';
import { assignPlanned, mutateBuild, setPartStatus } from './actions';
import { createBuild } from './create';
import { livePlannedPrinters } from './plan-live';
import { movePlate, swapPlates, unpinPlates } from './plan-moves';
import { planUnitsCacheSize, workspacePlanUnitsCached } from './plan-units';
import { allPlanRows, makeWorld, type World } from './plan-world.fixture';
import { loadBuildView } from './view';

let w: World;
afterEach(() => dropTestDb(w.db));

const pins = async (buildId: string) =>
	(await w.db.select().from(buildPlatePlans).where(eq(buildPlatePlans.buildId, buildId))).filter(
		(r) => r.pinned
	);
const pinOf = async (buildId: string, plate: number) =>
	(await pins(buildId)).find((r) => r.plateNumber === plate);
const acts = async (buildId: string, kind: string) =>
	(await w.db.select().from(activity).where(eq(activity.buildId, buildId))).filter(
		(a) => a.kind === kind
	);
const side = (plate: number, printerId: string, extra: object = {}) => ({
	plate,
	printerId,
	after: null,
	...extra
});
const errorOf = async (p: Promise<unknown>) =>
	p.then(
		() => null,
		(e: unknown) => e
	);

describe('swap across two builds', () => {
	it('opposite swaps fired together many times all succeed, with no deadlock and a consistent end state', async () => {
		w = await makeWorld({ builds: 2 });
		const [A, B] = w.builds;
		const a = w.plates.get(A)![0];
		const b = w.plates.get(B)![0];
		for (let i = 0; i < 30; i++) {
			const results = await Promise.allSettled([
				swapPlates(w.db, A, 'owner', {
					a: side(a, 'p2'),
					b: side(b, 'p1', { buildId: B }),
					confirm: true
				}),
				swapPlates(w.db, B, 'owner', {
					a: side(b, 'p2'),
					b: side(a, 'p1', { buildId: A }),
					confirm: true
				}),
				// a third request on the same two builds, in the middle of it
				swapPlates(w.db, A, 'editor', {
					a: side(a, 'p1'),
					b: side(b, 'p2', { buildId: B }),
					confirm: true
				})
			]);
			for (const r of results) {
				const code = (r.status === 'rejected' ? (r.reason as { code?: string }).code : '') ?? '';
				expect(code).not.toBe('40P01'); // deadlock detected
				expect(r.status).toBe('fulfilled');
			}
			const pa = await pinOf(A, a);
			const pb = await pinOf(B, b);
			expect(pa?.printerId).toBeDefined();
			expect(pb?.printerId).toBeDefined();
			expect([pa!.printerId, pb!.printerId].sort()).toEqual(['p1', 'p2']); // one each, never both
			expect(pa!.pinPos).not.toBeNull();
			expect(pb!.pinPos).not.toBeNull();
		}
		// every swap that changed something wrote a row on BOTH builds
		expect((await acts(A, 'plan.swap')).length).toBe((await acts(B, 'plan.swap')).length);
	});

	it('two concurrent "print this next" moves from two builds to one printer get different pin_pos', async () => {
		w = await makeWorld({ builds: 2 });
		const [A, B] = w.builds;
		const a = w.plates.get(A)![0];
		const b = w.plates.get(B)![0];
		for (let i = 0; i < 25; i++) {
			await w.db.delete(buildPlatePlans);
			await Promise.all([
				movePlate(w.db, A, 'owner', { plate: a, printerId: 'p1', confirm: true }),
				movePlate(w.db, B, 'owner', { plate: b, printerId: 'p1', confirm: true })
			]);
			const pa = (await pinOf(A, a))!.pinPos;
			const pb = (await pinOf(B, b))!.pinPos;
			expect(pa).not.toBeNull();
			expect(pb).not.toBeNull();
			expect(pa).not.toBe(pb);
		}
	});

	it('a swap and moves on the same printer at the same time never share a position either', async () => {
		w = await makeWorld({ builds: 3 });
		const [A, B, C] = w.builds;
		const [a, b, c] = [A, B, C].map((id) => w.plates.get(id)![0]);
		for (let i = 0; i < 10; i++) {
			await w.db.delete(buildPlatePlans);
			await Promise.all([
				swapPlates(w.db, A, 'owner', {
					a: side(a, 'p1'),
					b: side(b, 'p1', { buildId: B }),
					confirm: true
				}),
				movePlate(w.db, C, 'owner', { plate: c, printerId: 'p1', confirm: true })
			]);
			const all = await w.db.select().from(buildPlatePlans);
			const positions = all.map((r) => r.pinPos);
			expect(new Set(positions).size).toBe(positions.length);
		}
	});

	it('writes both pins and one activity row on each build, with the payloads of the swap', async () => {
		w = await makeWorld({ builds: 2 });
		const [A, B] = w.builds;
		const a = w.plates.get(A)![0];
		const b = w.plates.get(B)![0];
		const r = await swapPlates(w.db, A, 'editor', {
			a: side(a, 'p2'),
			b: side(b, 'p1', { buildId: B }),
			confirm: true
		});
		expect(Array.isArray(r.warnings)).toBe(true);
		expect(await pinOf(A, a)).toMatchObject({ printerId: 'p2', pinned: true });
		expect(await pinOf(B, b)).toMatchObject({ printerId: 'p1', pinned: true });
		expect((await acts(A, 'plan.swap'))[0].payload).toMatchObject({
			plate: a,
			printer: 'Printer 2',
			withPlate: b,
			withPrinter: 'Printer 1',
			withBuild: 'Build 2'
		});
		expect((await acts(B, 'plan.swap'))[0].payload).toMatchObject({
			plate: b,
			printer: 'Printer 1',
			withPlate: a,
			withPrinter: 'Printer 2',
			withBuild: 'Build 1'
		});
	});

	it('swaps two plates of one build with one row', async () => {
		w = await makeWorld({ builds: 1 });
		const [A] = w.builds;
		const [x, y] = w.plates.get(A)!;
		await swapPlates(w.db, A, 'owner', {
			a: side(x, 'p2'),
			b: side(y, 'p1'),
			confirm: true
		});
		expect(await pinOf(A, x)).toMatchObject({ printerId: 'p2' });
		expect(await pinOf(A, y)).toMatchObject({ printerId: 'p1' });
		const rows = await acts(A, 'plan.swap');
		expect(rows).toHaveLength(1);
		expect(rows[0].payload).not.toHaveProperty('withBuild');
		expect(
			(await errorOf(
				swapPlates(w.db, A, 'owner', { a: side(x, 'p1'), b: side(x, 'p2') })
			)) as ApiError
		).toMatchObject({
			status: 400
		});
	});

	it('refuses without a trace: a refused half, a draft, a viewer, another workspace', async () => {
		w = await makeWorld({ builds: 2, otherBuilds: 1 });
		const [A, B] = w.builds;
		const [O] = w.otherBuilds;
		const a = w.plates.get(A)![0];
		const b = w.plates.get(B)![0];
		const seen: string[] = [];
		const offs = [A, B].map((id) => subscribeBuildEvents(id, (e) => seen.push(`${id}:${e.type}`)));
		const before = await allPlanRows(w.db);
		const status = async (as: string, body: unknown, id = A) =>
			((await errorOf(swapPlates(w.db, id, as, body))) as ApiError | null)?.status ?? 200;
		const ok = { a: side(a, 'p2'), b: side(b, 'p1', { buildId: B }), confirm: true };
		expect(await status('viewer', ok)).toBe(403);
		expect(await status('out', ok)).toBe(404);
		expect(await status('solo', ok)).toBe(404); // a member of another workspace only
		expect(await status('owner', { ...ok, b: { ...ok.b, buildId: O } })).toBe(404); // another workspace
		expect(await status('owner', { ...ok, b: { ...ok.b, buildId: 'nope' } })).toBe(404);
		expect(await status('owner', { ...ok, b: { ...ok.b, buildId: 'x'.repeat(500) } })).toBe(404);
		// the second half names a printer of another workspace: 404 for the whole swap, nothing half written
		expect(await status('owner', { ...ok, b: { ...ok.b, printerId: 'q1' } })).toBe(404);
		// an anchor build of another workspace is as good as an unknown one
		const foreign = await errorOf(
			swapPlates(w.db, A, 'owner', {
				...ok,
				a: side(a, 'p2', { after: { buildId: O, unitKey: '1:1' } })
			})
		);
		const unknown = await errorOf(
			swapPlates(w.db, A, 'owner', {
				...ok,
				a: side(a, 'p2', { after: { buildId: 'nope', unitKey: '1:1' } })
			})
		);
		expect(foreign).toMatchObject({ status: 400, message: (unknown as Error).message });
		// without `confirm` a manual printer only warns: refused (409), and no half is written
		expect(await status('owner', { ...ok, confirm: undefined })).toBe(409);
		expect(await status('owner', { ...ok, confirm: 'yes' })).toBe(400);
		expect(await status('owner', { a: ok.a })).toBe(400);
		expect(await allPlanRows(w.db)).toEqual(before);
		expect(await acts(A, 'plan.swap')).toHaveLength(0);
		expect(await acts(B, 'plan.swap')).toHaveLength(0);
		expect(seen).toEqual([]);
		offs.forEach((off) => off());
	});

	it('refuses a draft on either side with 400 before anything is written or published', async () => {
		w = await makeWorld({ builds: 1 });
		const [A] = w.builds;
		const { createBuild } = await import('./create');
		const draft = await createBuild(
			w.db,
			{
				organizationId: 'org1',
				templateId: w.templateId,
				designId: null,
				name: 'D',
				kind: 'draft'
			} as never,
			'owner'
		);
		const a = w.plates.get(A)![0];
		const seen: string[] = [];
		const off = subscribeBuildEvents(A, (e) => seen.push(e.type));
		const body = { a: side(a, 'p2'), b: side(1, 'p1', { buildId: draft }), confirm: true };
		expect(((await errorOf(swapPlates(w.db, A, 'owner', body))) as ApiError).status).toBe(400);
		expect(
			(
				(await errorOf(
					swapPlates(w.db, draft, 'owner', {
						a: body.b,
						b: { ...body.a, buildId: A },
						confirm: true
					})
				)) as ApiError
			).status
		).toBe(400);
		off();
		expect(seen).toEqual([]);
		expect(await allPlanRows(w.db)).toEqual([]);
		expect(await acts(A, 'plan.swap')).toHaveLength(0);
	});

	it('events come after the commit: a listener already sees both pins', async () => {
		w = await makeWorld({ builds: 2 });
		const [A, B] = w.builds;
		const a = w.plates.get(A)![0];
		const b = w.plates.get(B)![0];
		const seen: { id: string; a: unknown; b: unknown }[] = [];
		const offs = [A, B].map((id) =>
			subscribeBuildEvents(id, () => {
				void Promise.all([pinOf(A, a), pinOf(B, b)]).then(([pa, pb]) =>
					seen.push({ id, a: pa?.printerId, b: pb?.printerId })
				);
			})
		);
		await swapPlates(w.db, A, 'owner', {
			a: side(a, 'p2'),
			b: side(b, 'p1', { buildId: B }),
			confirm: true
		});
		await new Promise((r) => setTimeout(r, 50));
		offs.forEach((off) => off());
		expect(seen.map((s) => s.id).sort()).toEqual([A, B].sort());
		for (const s of seen) expect(s).toMatchObject({ a: 'p2', b: 'p1' });
	});
});

describe('the plan caches are cleared after the commit', () => {
	it('mutateBuild: still warm inside the transaction, empty once it has committed', async () => {
		w = await makeWorld({ builds: 2 });
		const [A] = w.builds;
		await workspacePlanUnitsCached(w.db, 'org1', 'owner', null, Date.now());
		await livePlannedPrinters(w.db, 'org1');
		expect(planUnitsCacheSize()).toBeGreaterThan(0);
		let inside = -1;
		await mutateBuild(w.db, A, 'owner', async () => {
			inside = planUnitsCacheSize();
			return { kind: 'build.update', payload: {} };
		});
		expect(inside).toBeGreaterThan(0);
		expect(planUnitsCacheSize()).toBe(0);
	});

	it('a rolled-back mutation clears nothing', async () => {
		w = await makeWorld({ builds: 2 });
		await workspacePlanUnitsCached(w.db, 'org1', 'owner', null, Date.now());
		const warm = planUnitsCacheSize();
		expect(warm).toBeGreaterThan(0);
		await errorOf(
			mutateBuild(w.db, w.builds[0], 'owner', async () => {
				throw new ApiError(400, 'no');
			})
		);
		expect(planUnitsCacheSize()).toBe(warm);
	});

	it('swap, move, unpin and assign each clear the workspace caches', async () => {
		w = await makeWorld({ builds: 2 });
		const [A, B] = w.builds;
		const a = w.plates.get(A)![0];
		const b = w.plates.get(B)![0];
		const warm = async () => {
			await workspacePlanUnitsCached(w.db, 'org1', 'owner', null, Date.now());
			expect(planUnitsCacheSize()).toBeGreaterThan(0);
		};
		await warm();
		await movePlate(w.db, A, 'owner', { plate: a, printerId: 'p1', confirm: true });
		expect(planUnitsCacheSize()).toBe(0);
		await warm();
		await swapPlates(w.db, A, 'owner', {
			a: side(a, 'p2'),
			b: side(b, 'p1', { buildId: B }),
			confirm: true
		});
		expect(planUnitsCacheSize()).toBe(0);
		await warm();
		await unpinPlates(w.db, A, 'owner', { plates: [a] });
		expect(planUnitsCacheSize()).toBe(0);
		await warm();
		await assignPlanned(w.db, A, 'owner', { plates: [a], printerId: 'p1' });
		expect(planUnitsCacheSize()).toBe(0);
	});
});

describe('a mutation never waits on the pool for a second connection', () => {
	it('more concurrent mutations than the pool has connections (pool of 2) all finish, each result right', async () => {
		w = await makeWorld({ max: 2, builds: 4, printers: 3 });
		const total = 24;
		const started = Date.now();
		const wanted: { build: string; plate: number; printer: string; how: 'move' | 'assign' }[] = [];
		const slugs = new Map<string, string>();
		for (const id of w.builds) {
			const v = (await loadBuildView(w.db, id, 'owner', { livePlan: false }))!;
			slugs.set(id, Object.keys(v.state)[0]);
		}
		const ops: Promise<unknown>[] = [];
		const readers: Promise<unknown>[] = [];
		for (let i = 0; i < total; i++) {
			const build = w.builds[i % 4];
			const plate = w.plates.get(build)![Math.floor(i / 4)];
			const printer = `p${1 + (i % 3)}`;
			if (i % 3 === 0) {
				wanted.push({ build, plate, printer, how: 'move' });
				ops.push(movePlate(w.db, build, 'owner', { plate, printerId: printer, confirm: true }));
			} else if (i % 3 === 1) {
				wanted.push({ build, plate, printer, how: 'assign' });
				ops.push(assignPlanned(w.db, build, 'editor', { plates: [plate], printerId: printer }));
			} else {
				ops.push(setPartStatus(w.db, build, 'owner', slugs.get(build)!, { status: 'Printed' }));
			}
			// reads in between: live plan on the pool, competing with the mutations for connections
			if (i % 2 === 0) readers.push(loadBuildView(w.db, build, 'owner'));
		}
		// a swap in the middle of the burst too
		ops.push(
			swapPlates(w.db, w.builds[0], 'owner', {
				a: side(w.plates.get(w.builds[0])!.at(-1)!, 'p3'),
				b: side(w.plates.get(w.builds[1])!.at(-1)!, 'p1', { buildId: w.builds[1] }),
				confirm: true
			})
		);
		const [done, views] = await Promise.all([Promise.allSettled(ops), Promise.all(readers)]);
		expect(Date.now() - started).toBeLessThan(25_000);
		for (const r of done) expect(r.status).toBe('fulfilled');
		for (const v of views) expect(v).not.toBeNull();
		// each result is right
		for (const m of wanted) {
			const row = await pinOf(m.build, m.plate);
			expect(row, `${m.how} ${m.plate}`).toMatchObject({ printerId: m.printer, pinned: true });
			if (m.how === 'move') expect(row!.pinPos).not.toBeNull();
			else expect(row!.pinPos).toBeNull();
		}
		for (const id of w.builds) {
			const v = (await loadBuildView(w.db, id, 'owner'))!;
			expect(v.state[slugs.get(id)!].status).toBe('Printed');
		}
		// every move on a printer got its own position (workspace-wide)
		const byPrinter = new Map<string, (number | null)[]>();
		for (const r of await w.db.select().from(buildPlatePlans))
			if (r.pinPos != null)
				byPrinter.set(r.printerId, [...(byPrinter.get(r.printerId) ?? []), r.pinPos]);
		for (const list of byPrinter.values()) expect(new Set(list).size).toBe(list.length);
		// the activity rows are all there: one per mutation that changed something
		for (const id of w.builds) expect((await acts(id, 'part.status')).length).toBeGreaterThan(0);
	}, 60_000);
});

describe('plan/unpin and pins of a build', () => {
	it('unpin removes only the pin and nothing else of the build', async () => {
		w = await makeWorld({ builds: 1 });
		const [A] = w.builds;
		const [x, y] = w.plates.get(A)!;
		await movePlate(w.db, A, 'owner', { plate: x, printerId: 'p1', confirm: true });
		await movePlate(w.db, A, 'owner', { plate: y, printerId: 'p2', confirm: true });
		await unpinPlates(w.db, A, 'owner', { plates: [x] });
		expect(await pinOf(A, x)).toBeUndefined();
		expect(await pinOf(A, y)).toMatchObject({ printerId: 'p2' });
		const n = (await acts(A, 'plan.unpin')).length;
		await unpinPlates(w.db, A, 'owner', { plates: [x] }); // nothing left to unpin
		expect(await acts(A, 'plan.unpin')).toHaveLength(n);
		const done = await w.db
			.select()
			.from(buildPlatePlans)
			.where(and(eq(buildPlatePlans.buildId, A), eq(buildPlatePlans.pinned, true)));
		expect(done).toHaveLength(1);
	});
});

describe('drafts', () => {
	it('move, unpin and swap refuse a draft with 400 before any write, even when nothing would change; an ordinary no-op does not', async () => {
		w = await makeWorld({ builds: 1 });
		const draft = await createBuild(
			w.db,
			{
				organizationId: 'org1',
				templateId: w.templateId,
				designId: null,
				name: 'D',
				kind: 'draft'
			} as never,
			'owner'
		);
		const n = (await loadBuildView(w.db, draft, 'owner', { livePlan: false }))!.plates[0].number;
		const seen: string[] = [];
		const off = subscribeBuildEvents(draft, (e) => seen.push(e.type));
		const status = async (p: Promise<unknown>) =>
			((await errorOf(p)) as ApiError | null)?.status ?? 200;
		expect(
			await status(movePlate(w.db, draft, 'owner', { plate: n, printerId: 'p1', confirm: true }))
		).toBe(400);
		expect(await status(unpinPlates(w.db, draft, 'owner', { plates: [n] }))).toBe(400); // nothing to unpin
		expect(
			await status(
				swapPlates(w.db, draft, 'owner', {
					a: side(n, 'p1'),
					b: side(n + 1, 'p2'),
					confirm: true
				})
			)
		).toBe(400);
		off();
		expect(seen).toEqual([]);
		expect(await allPlanRows(w.db)).toEqual([]);
		// as on main: an ordinary mutation that changes nothing answers 200 on a draft
		expect(
			await status(assignPlanned(w.db, draft, 'owner', { plates: [n], printerId: null }))
		).toBe(200);
		// ... and one that would write is still refused
		expect(
			await status(assignPlanned(w.db, draft, 'owner', { plates: [n], printerId: 'p1' }))
		).toBe(400);
	});
});

describe('swap rechecks access once the locks are held', () => {
	/**
	 * The smallest honest way to land a change between the early access check and the swap's locks: a second
	 * transaction holds `build:<B>` first, so the swap passes its early check and then waits on that lock; the
	 * change is made and committed inside that transaction, which releases the lock to the waiting swap.
	 */
	const changeWhileSwapWaits = async (
		change: (tx: Parameters<Parameters<typeof w.db.transaction>[0]>[0]) => Promise<void>,
		B: string,
		swap: () => Promise<unknown>
	) => {
		let locked!: () => void;
		const ready = new Promise<void>((r) => (locked = r));
		const holder = w.db.transaction(async (tx) => {
			await advisoryLock(tx, `build:${B}`);
			locked();
			const pending = errorOf(swap()); // passes the early check, then waits for the lock
			await new Promise((r) => setTimeout(r, 300));
			await change(tx);
			return { pending }; // wrapped, so the transaction commits before the swap's result is awaited
		});
		await ready;
		return (await holder).pending;
	};

	it('a build moved to another workspace in the gap: 404, nothing written or published', async () => {
		w = await makeWorld({ builds: 2 });
		const [A, B] = w.builds;
		const a = w.plates.get(A)![0];
		const b = w.plates.get(B)![0];
		// the caller is a member of both workspaces, so only the workspace check can refuse
		await w.db.insert(member).values({
			id: 'm-owner-2',
			organizationId: 'org2',
			userId: 'owner',
			role: 'owner',
			createdAt: new Date()
		});
		const seen: string[] = [];
		const off = subscribeBuildEvents(A, (e) => seen.push(e.type));
		const err = await changeWhileSwapWaits(
			async (tx) => {
				await tx.update(builds).set({ organizationId: 'org2' }).where(eq(builds.id, B));
			},
			B,
			() =>
				swapPlates(w.db, A, 'owner', {
					a: side(a, 'p2'),
					b: side(b, 'p1', { buildId: B }),
					confirm: true
				})
		);
		off();
		expect(err).toMatchObject({ status: 404, message: 'Not found' });
		expect(await allPlanRows(w.db)).toEqual([]);
		expect(await acts(A, 'plan.swap')).toHaveLength(0);
		expect(seen).toEqual([]);
	});

	it('a caller demoted to viewer in the gap: 403, nothing written', async () => {
		w = await makeWorld({ builds: 2 });
		const [A, B] = w.builds;
		const a = w.plates.get(A)![0];
		const b = w.plates.get(B)![0];
		const err = await changeWhileSwapWaits(
			async (tx) => {
				await tx.update(member).set({ role: 'viewer' }).where(eq(member.id, 'm-editor'));
			},
			B,
			() =>
				swapPlates(w.db, A, 'editor', {
					a: side(a, 'p2'),
					b: side(b, 'p1', { buildId: B }),
					confirm: true
				})
		);
		expect(err).toMatchObject({ status: 403, message: 'Your role cannot edit' });
		expect(await allPlanRows(w.db)).toEqual([]);
		expect(await acts(B, 'plan.swap')).toHaveLength(0);
	});
});
