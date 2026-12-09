import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { first, type Db } from './db';
import { createTestDb, dropTestDb } from './db/testing';
import { organization, organizationSettings, printers } from './db/schema';
import {
	getExpected,
	getOrgSettings,
	getPlannerBuildOrder,
	getPrinterSchedules,
	savePrinterSchedule,
	setExpected,
	setOrgSettings,
	setPlannerBuildOrder,
	setPrinterSchedule,
	setScheduleOverride,
	updatePlannerBuildOrder
} from './org-settings';

let db: Db;
afterEach(() => dropTestDb(db));
beforeEach(async () => {
	db = await createTestDb();
	await db.insert(organization).values({ id: 'org1', name: 'T', slug: 't', createdAt: new Date() });
	// Schedules are only returned for printers of the workspace.
	for (const id of ['p1', 'p2'])
		await db
			.insert(printers)
			.values({ id, organizationId: 'org1', name: id, kind: 'manual', host: 'manual' });
});

describe('org settings', () => {
	it('auto-log is off until it is turned on', async () => {
		expect((await getOrgSettings(db, 'org1')).autoLogPrints).toBe(false);
		await setOrgSettings(db, 'org1', { autoLogPrints: true });
		expect((await getOrgSettings(db, 'org1')).autoLogPrints).toBe(true);
	});
	it('keeps the expected plate per printer and clears it', async () => {
		expect(await getExpected(db, 'org1', 'p1')).toBeNull();
		await setExpected(db, 'org1', 'p1', { buildId: 'b', plate: 2, at: 1 });
		expect(await getExpected(db, 'org1', 'p1')).toMatchObject({ buildId: 'b', plate: 2 });
		await setExpected(db, 'org1', 'p1', null);
		expect(await getExpected(db, 'org1', 'p1')).toBeNull();
	});
});

describe('concurrent writes', () => {
	it('two writers of different keys do not lose each other (serialised per workspace)', async () => {
		await Promise.all([
			setOrgSettings(db, 'org1', { autoLogPrints: true }),
			setExpected(db, 'org1', 'p1', { buildId: 'b', plate: 1, at: 1 }),
			setExpected(db, 'org1', 'p2', { buildId: 'b', plate: 2, at: 2 })
		]);
		expect((await getOrgSettings(db, 'org1')).autoLogPrints).toBe(true);
		expect(await getExpected(db, 'org1', 'p1')).toMatchObject({ plate: 1 });
		expect(await getExpected(db, 'org1', 'p2')).toMatchObject({ plate: 2 });
	});
});

describe('setScheduleOverride', () => {
	const NOW = Date.UTC(2026, 11, 8, 18, 0);
	// Reads (getPrinterSchedules -> validateSchedule) prune against the real clock, so pin Date too.
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(NOW);
	});
	afterEach(() => {
		vi.useRealTimers();
	});
	const base = { tz: 'America/Chicago', windows: [{ days: [1], start: '07:00', end: '08:00' }] };
	it('sets, replaces and removes one date, leaving the weekly windows', async () => {
		await setPrinterSchedule(db, 'org1', 'p1', base);
		const set = (date: string, w: unknown) =>
			setScheduleOverride(db, 'org1', 'p1', date, w, { now: NOW });
		expect(await set('2026-12-12', [])).toMatchObject({ ok: true, changed: true });
		expect(await set('2026-12-10', [{ start: '10:00', end: '12:00' }])).toMatchObject({ ok: true });
		expect((await getPrinterSchedules(db, 'org1')).p1.overrides?.map((o) => o.date)).toEqual([
			'2026-12-10',
			'2026-12-12'
		]);
		expect(await set('2026-12-12', [{ start: '09:00', end: '10:00' }])).toMatchObject({
			changed: true
		});
		expect(await set('2026-12-12', [{ start: '09:00', end: '10:00' }])).toMatchObject({
			changed: false
		});
		expect((await getPrinterSchedules(db, 'org1')).p1.windows).toEqual(base.windows);
		await set('2026-12-10', null);
		await set('2026-12-12', null);
		expect((await getPrinterSchedules(db, 'org1')).p1).toEqual(base);
		expect(await set('2026-12-12', null)).toMatchObject({ ok: true, changed: false });
	});
	it('refuses bad input and dates too far back, and keeps the 120 cap', async () => {
		await setPrinterSchedule(db, 'org1', 'p1', base);
		const set = (date: unknown, w: unknown) =>
			setScheduleOverride(db, 'org1', 'p1', date, w, { now: NOW });
		expect(await set('2026-12-1', [])).toMatchObject({ ok: false });
		expect(await set('2026-12-12', undefined)).toMatchObject({ ok: false });
		expect(await set('2026-12-12', [{ start: '08:00', end: '08:00' }])).toMatchObject({
			ok: false
		});
		expect(await set('2026-11-30', [])).toMatchObject({ ok: false });
		expect(await set('2026-12-01', [])).toMatchObject({ ok: true });
		for (let i = 0; i < 119; i++)
			await set(new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10), []);
		expect((await getPrinterSchedules(db, 'org1')).p1.overrides).toHaveLength(120);
		expect(await set('2028-01-01', [])).toMatchObject({ ok: false });
		expect(await set('2027-01-01', [])).toMatchObject({ ok: true, changed: false }); // replace, not add
	});
	it('a printer without a schedule needs a zone to get one; removing does nothing', async () => {
		const run = (w: unknown, tz?: string) =>
			setScheduleOverride(db, 'org1', 'p2', '2026-12-12', w, { tz, now: NOW });
		expect(await run([])).toMatchObject({ ok: false });
		expect(await run([], 'Mars/Olympus')).toMatchObject({ ok: false });
		expect(await run(null)).toEqual({ ok: true, schedule: null, changed: false });
		expect((await getPrinterSchedules(db, 'org1')).p2).toBeUndefined();
		expect(await run([], 'UTC')).toMatchObject({ ok: true, changed: true });
		expect((await getPrinterSchedules(db, 'org1')).p2).toEqual({
			tz: 'UTC',
			windows: [],
			overrides: [{ date: '2026-12-12', windows: [] }]
		});
	});
	it('old overrides are pruned when the schedule is read', async () => {
		await setPrinterSchedule(db, 'org1', 'p1', {
			...base,
			overrides: [{ date: '2000-01-01', windows: [] }]
		});
		expect((await getPrinterSchedules(db, 'org1')).p1.overrides).toBeUndefined();
	});
	it('concurrent overrides for different dates both survive (one lock per workspace)', async () => {
		await setPrinterSchedule(db, 'org1', 'p1', base);
		const dates = ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];
		await Promise.all(dates.map((d) => setScheduleOverride(db, 'org1', 'p1', d, [], { now: NOW })));
		expect((await getPrinterSchedules(db, 'org1')).p1.overrides?.map((o) => o.date)).toEqual(dates);
	});
});

describe('planner build order', () => {
	it('is empty until saved, de-duplicated, and kept next to the printer schedules', async () => {
		expect(await getPlannerBuildOrder(db, 'org1')).toEqual([]);
		const base = { tz: 'UTC', windows: [{ days: [1], start: '07:00', end: '08:00' }] };
		await setPrinterSchedule(db, 'org1', 'p1', base);
		await setPlannerBuildOrder(db, 'org1', ['b2', 'b1', 'b2']);
		expect(await getPlannerBuildOrder(db, 'org1')).toEqual(['b2', 'b1']);
		expect((await getPrinterSchedules(db, 'org1')).p1).toBeTruthy();
		// a later schedule write does not drop the order
		await setPrinterSchedule(db, 'org1', 'p1', null);
		expect(await getPlannerBuildOrder(db, 'org1')).toEqual(['b2', 'b1']);
	});
	it('ignores anything that is not a list of strings', async () => {
		await db
			.insert(organizationSettings)
			.values({ organizationId: 'org1', settings: { planner: { buildOrder: 'x' } } });
		expect(await getPlannerBuildOrder(db, 'org1')).toEqual([]);
	});
});

describe('printer schedule reads and the locked save', () => {
	const base = { tz: 'UTC', windows: [{ days: [1], start: '07:00', end: '08:00' }] };
	it('does not return an entry whose printer is gone or belongs to another workspace', async () => {
		await db
			.insert(organization)
			.values({ id: 'org2', name: 'U', slug: 'u', createdAt: new Date() });
		await db
			.insert(printers)
			.values({ id: 'px', organizationId: 'org2', name: 'px', kind: 'manual', host: 'manual' });
		await setPrinterSchedule(db, 'org1', 'p1', base);
		await setPrinterSchedule(db, 'org1', 'ghost', base);
		await setPrinterSchedule(db, 'org1', 'px', base);
		expect(Object.keys(await getPrinterSchedules(db, 'org1'))).toEqual(['p1']);
	});
	it('a save for a printer that was deleted writes nothing', async () => {
		const r = await savePrinterSchedule(db, 'org1', 'ghost', base);
		expect(r).toEqual({ schedule: null, printerGone: true });
		const raw = await first(db.select().from(organizationSettings));
		expect(JSON.stringify(raw?.settings ?? {})).not.toContain('ghost');
		// a clear never needs the printer
		expect((await savePrinterSchedule(db, 'org1', 'ghost', null)).printerGone).toBe(false);
	});
	it('a concurrent save (keeping overrides) and override edit both survive', async () => {
		const NOW = Date.UTC(2026, 11, 8, 18, 0);
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(NOW);
		try {
			await setPrinterSchedule(db, 'org1', 'p1', base);
			const dates = ['2026-12-10', '2026-12-11', '2026-12-12'];
			await Promise.all([
				savePrinterSchedule(
					db,
					'org1',
					'p1',
					{ ...base, changeoverMin: 20 },
					{ keepOverrides: true }
				),
				...dates.map((d) => setScheduleOverride(db, 'org1', 'p1', d, [], { now: NOW })),
				savePrinterSchedule(
					db,
					'org1',
					'p1',
					{ ...base, changeoverMin: 30 },
					{ keepOverrides: true }
				)
			]);
			const s = (await getPrinterSchedules(db, 'org1')).p1;
			expect(s.overrides?.map((o) => o.date)).toEqual(dates);
			expect(s.changeoverMin).toBe(30);
		} finally {
			vi.useRealTimers();
		}
	});
	it('updatePlannerBuildOrder computes under the lock: concurrent merges keep every id', async () => {
		await Promise.all(
			['a', 'b', 'c'].map((id) =>
				updatePlannerBuildOrder(db, 'org1', async (saved) => [...saved, id])
			)
		);
		expect([...(await getPlannerBuildOrder(db, 'org1'))].sort()).toEqual(['a', 'b', 'c']);
	});
});
