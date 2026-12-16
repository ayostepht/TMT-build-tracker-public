import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import {
	buildHandoff,
	builds,
	printRuns,
	printers,
	user,
	workspaceCustomPieces
} from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { ensurePersonalWorkspace } from '../teams';
import { loadBuildView } from '../builds/view';
import { collectPlan } from '../builds/plan-units';
import { getPrinterSchedules } from '../org-settings';
import { combineStock } from '#lib/domain/plan-input.ts';
import { planPrints } from '#lib/domain/planner.ts';
import { assemblyComplete, safetyComplete } from '#lib/domain/assembly.ts';
import { PRINTER_KINDS } from '#lib/printers/status.ts';
import { Supervisor } from '../printers/supervisor';
import type { ConnectFn } from '../printers/types';
import { MANUAL_HOST_PLACEHOLDER } from '#lib/printers/status.ts';
import { DEMO_SEEDED_FINISHED_BUILDS } from '../quota';
import { spareWorkspaceAndBuild } from './spares';
import { seedDemoBuild } from './seed';

let db: Db;
let orgId: string;
let sampleId: string;

beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	await db
		.insert(user)
		.values({ id: 'u1', name: 'Demo maker', email: 'd@demo.invalid', isDemo: true });
	orgId = (await ensurePersonalWorkspace(db, { id: 'u1', name: 'Demo maker' })).id;
	sampleId = await seedDemoBuild(db, 'u1');
});
afterEach(() => dropTestDb(db));

describe('the demo seed', () => {
	it('returns the sample chair, the build a claimed spare opens on', async () => {
		expect((await spareWorkspaceAndBuild(db, 'u1')).buildId).toBe(sampleId);
		expect((await db.select().from(builds).where(eq(builds.id, sampleId)))[0].name).toBe(
			'Sample chair'
		);
		expect((await db.select().from(builds)).map((b) => b.name).sort()).toEqual([
			'Finished sample chair',
			'Sample chair'
		]);
	});

	it('seeds the number of builds quota.ts assumes (one under way plus the finished samples)', async () => {
		const all = await db.select().from(builds);
		expect(all.filter((b) => b.phase === 'done')).toHaveLength(DEMO_SEEDED_FINISHED_BUILDS);
		expect(all).toHaveLength(1 + DEMO_SEEDED_FINISHED_BUILDS);
		// a spare opens on the sample chair whatever the creation times
		await db
			.update(builds)
			.set({ createdAt: new Date(0) })
			.where(eq(builds.name, 'Finished sample chair'));
		expect((await spareWorkspaceAndBuild(db, 'u1')).buildId).toBe(sampleId);
	});

	it('has two not-connected printers with hours, which nothing can dial', async () => {
		const rows = await db.select().from(printers).where(eq(printers.organizationId, orgId));
		expect(rows.map((p) => p.name).sort()).toEqual(['Printer 1', 'Printer 2']);
		for (const p of rows) {
			expect(p.kind).toBe('manual');
			expect(p.secretEnc).toBeNull();
			expect(p.cameraEnabled).toBe(false);
			expect(p.host).not.toMatch(/\d|\./); // a placeholder, never an address
		}
		const schedules = await getPrinterSchedules(db, orgId);
		expect(Object.keys(schedules).sort()).toEqual(rows.map((p) => p.id).sort());
		// Printer 1 has weekday hours; Printer 2 has none, which means around the clock
		const hours = rows.map((p) => schedules[p.id].windows.length).sort();
		expect(hours).toEqual([0, 1]);
	});

	it('plans the failed plate first, as a reprint, and uses both printers', async () => {
		const view = (await loadBuildView(db, sampleId, 'u1'))!;
		expect(view.planPrinters).toHaveLength(2);
		const now = Date.now();
		const c = await collectPlan(db, orgId, 'u1', null, now);
		const { stock, holds } = combineStock(c.stock, now, 'UTC');
		const plan = planPrints(c.units, c.printers, { now, stock, holds });
		const lanes = plan.lanes.filter((l) => l.rows.length > 0);
		expect(lanes).toHaveLength(2);
		expect(plan.unplaced).toEqual([]);
		// several plates are queued
		expect(plan.lanes.reduce((n, l) => n + l.rows.length, 0)).toBeGreaterThanOrEqual(8);
		// the failed plate (plate 2, waiting for a reprint) starts at the first moment on its printer
		const failed = view.plates.find((p) => p.number === 2)!;
		expect(failed.parts.every((s) => view.state[s]?.status === 'Reprint')).toBe(true);
		const row = plan.lanes.flatMap((l) => l.rows).find((r) => r.plate === 2)!;
		expect(row.start).toBe(Math.min(...plan.lanes.flatMap((l) => l.rows.map((r) => r.start))));
	});

	it('has work starting now on Printer 2 at any hour, while Printer 1 keeps weekday hours', async () => {
		const names = new Map(
			(await db.select().from(printers).where(eq(printers.organizationId, orgId))).map((p) => [
				p.id,
				p.name
			])
		);
		// the next Wednesday, at 03:00 and at 15:00 UTC
		const d = new Date();
		d.setUTCDate(d.getUTCDate() + ((3 - d.getUTCDay() + 7) % 7 || 7));
		for (const hour of [3, 15]) {
			const now = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour);
			const c = await collectPlan(db, orgId, 'u1', null, now);
			const { stock, holds } = combineStock(c.stock, now, 'UTC');
			const plan = planPrints(c.units, c.printers, { now, stock, holds });
			const first = Object.fromEntries(plan.lanes.map((l) => [names.get(l.printerId), l.rows[0]]));
			expect(first['Printer 2'].start, `printer 2 at ${hour}:00`).toBe(now);
			// Printer 1 starts inside its 07:00 to 22:00 hours
			const h1 = new Date(first['Printer 1'].start).getUTCHours();
			expect(h1 >= 7 && h1 < 22, `printer 1 at ${hour}:00 starts at ${h1}`).toBe(true);
		}
	});

	it('has filament on hand: some colors covered, one short', async () => {
		const view = (await loadBuildView(db, sampleId, 'u1', { livePlan: false }))!;
		const have = view.filaments.map((f) => ({
			key: f.key,
			need: f.recommendedSpools,
			have: f.spools
		}));
		expect(have.every((f) => f.have > 0)).toBe(true);
		expect(have.filter((f) => f.have >= Math.ceil(f.need)).length).toBeGreaterThanOrEqual(2);
		expect(have.filter((f) => f.have < f.need).length).toBe(1);
	});

	it('keeps one saved custom part in the workspace library', async () => {
		const rows = await db
			.select()
			.from(workspaceCustomPieces)
			.where(eq(workspaceCustomPieces.organizationId, orgId));
		expect(rows).toHaveLength(1);
		expect(rows[0].name).toBe('Cup holder');
	});

	it('has a finished build with its hand-off filled in and no real names', async () => {
		const b = (await db.select().from(builds)).find((x) => x.name === 'Finished sample chair')!;
		expect(b.phase).toBe('done');
		const view = (await loadBuildView(db, b.id, 'u1', { livePlan: false }))!;
		expect(view.parts.every((p) => view.state[p.slug]?.status === 'Printed')).toBe(true);
		expect(assemblyComplete(view)).toBe(true);
		expect(safetyComplete(view)).toBe(true);
		const h = (await first(db.select().from(buildHandoff).where(eq(buildHandoff.buildId, b.id))))!;
		expect(h).toMatchObject({
			recipientName: 'Sample recipient',
			organization: 'Sample organization',
			safetyChecked: true
		});
		expect(h.handedOffOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(b.recipient).toBe('Sample recipient');
		// dates run: started, then the prints, then the hand-off; and the prints have durations
		const runs = await db.select().from(printRuns).where(eq(printRuns.buildId, b.id));
		const started = b.createdAt.toISOString().slice(0, 10);
		expect(runs.every((r) => r.date > started && r.date < h.handedOffOn!)).toBe(true);
		expect(runs.reduce((n, r) => n + (r.hours ?? 0), 0)).toBeGreaterThan(100);
		// the Plan leaves a finished build out
		const c = await collectPlan(db, orgId, 'u1', null, Date.now());
		expect(c.units.every((u) => u.buildId === sampleId)).toBe(true);
	});

	it('the printer supervisor never opens a connection for the seeded printers', async () => {
		const rows = await db.select().from(printers).where(eq(printers.organizationId, orgId));
		expect(rows).toHaveLength(2);
		for (const p of rows) {
			// nothing to dial: manual kind, placeholder host, no credentials, no link, no camera
			expect(p.kind).toBe('manual');
			expect(p.host).toBe(MANUAL_HOST_PLACEHOLDER);
			expect(p.secretEnc).toBeNull();
			expect(p.cameraEnabled).toBe(false);
			expect(p.lastSeenAt).toBeNull();
		}
		const opened: string[] = [];
		const connect: ConnectFn = (cfg) => {
			opened.push(cfg.id);
			return { status$: () => () => {}, close: () => {} };
		};
		const adapters = Object.fromEntries(PRINTER_KINDS.map((k) => [k, connect])) as Record<
			(typeof PRINTER_KINDS)[number],
			ConnectFn
		>;
		const sup = new Supervisor(db, adapters);
		await sup.start();
		for (const p of rows) await sup.refresh(p.id);
		expect(opened).toEqual([]);
	});
});
