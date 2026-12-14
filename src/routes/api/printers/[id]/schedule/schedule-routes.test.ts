import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from '#lib/server/db/index.ts';
import { createTestDb, dropTestDb } from '#lib/server/db/testing.ts';
import { member, organization, printers, user } from '#lib/server/db/schema.ts';
import { getPrinterSchedules } from '#lib/server/org-settings.ts';
import { subscribePrinterEvents } from '#lib/server/printers/bus.ts';
import { GET as LIST } from '../../+server.ts';
import { DELETE as DELETE_PRINTER } from '../+server.ts';
import { GET, PUT } from './+server.ts';
import { PUT as OVERRIDE } from './override/+server.ts';
import { PATCH as PATCH_PRINTER } from '../+server.ts';
import { POST as POST_PRINTER } from '../../+server.ts';
import { planUnitsCacheSize, workspacePlanUnitsCached } from '#lib/server/builds/plan-units.ts';

// Print planner 3a: a printer's schedule. Members read; editors and owners write; viewers 403;
// another workspace's printer 404; validated; pruned with the printer; never in the secrets.

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('#lib/server/db/index.ts', async (orig) => ({
	...(await orig<object>()),
	getDb: () => h.db
}));
const getDb = () => h.db as Db;

const ev = (as: string | null, id: string, body?: unknown, org = 'org1') =>
	({
		request: new Request('http://x.test/api', {
			method: body === undefined ? 'GET' : 'PUT',
			body: body === undefined ? undefined : JSON.stringify(body),
			headers: { 'content-type': 'application/json' }
		}),
		locals: { user: as ? { id: as, isDemo: as === 'demo' } : null },
		params: { id },
		url: new URL(`http://x.test/api?org=${org}`)
	}) as never;
const code = async (p: Promise<Response> | Response) => (await p).status;
const SCHED = {
	tz: 'America/Chicago',
	windows: [
		{ days: [1, 2, 3, 4, 5], start: '07:00', end: '08:00' },
		{ days: [1, 2, 3, 4, 5], start: '18:00', end: '22:00' }
	],
	slots: 4,
	tpu: true,
	changeoverMin: 10
};

beforeAll(async () => {
	const db = await createTestDb();
	h.db = db;
	for (const o of ['org1', 'org2'])
		await db.insert(organization).values({ id: o, name: o, slug: o, createdAt: new Date() });
	for (const id of ['owner', 'editor', 'viewer', 'out', 'demo']) {
		await db
			.insert(user)
			.values({ id, name: id, email: `${id}@example.test`, isDemo: id === 'demo' });
		if (id !== 'out')
			await db.insert(member).values({
				id: `m-${id}`,
				organizationId: 'org1',
				userId: id,
				role: id === 'demo' ? 'editor' : id,
				createdAt: new Date()
			});
	}
	const rows: [string, string, string | null][] = [
		['pa', 'org1', 'elegoo-centauri-carbon'],
		['pb', 'org1', null],
		['px', 'org2', null]
	];
	for (const [id, org, catalogId] of rows)
		await db.insert(printers).values({
			id,
			organizationId: org,
			name: id,
			kind: 'manual',
			host: 'manual',
			catalogId
		});
});

afterAll(async () => {
	await dropTestDb(getDb());
});

describe('printer schedule route', () => {
	it('anonymous 401, outsiders and other workspaces 404, viewers read but cannot write', async () => {
		expect(await code(GET(ev(null, 'pa')))).toBe(401);
		expect(await code(GET(ev('out', 'pa')))).toBe(404);
		expect(await code(PUT(ev('out', 'pa', { schedule: SCHED })))).toBe(404);
		expect(await code(PUT(ev('owner', 'px', { schedule: SCHED })))).toBe(404); // org2's printer
		expect(await code(GET(ev('owner', 'nope')))).toBe(404);
		expect(await code(PUT(ev('viewer', 'pa', { schedule: SCHED })))).toBe(403);
		expect(await code(GET(ev('viewer', 'pa')))).toBe(200);
		expect(await getPrinterSchedules(getDb(), 'org1')).toEqual({});
	});
	it('a demo user cannot save a schedule', async () => {
		expect(await code(PUT(ev('demo', 'pa', { schedule: SCHED })))).toBe(403);
		expect(await code(OVERRIDE(ev('demo', 'pa', { date: '2099-01-01', windows: [] })))).toBe(403);
		expect(await getPrinterSchedules(getDb(), 'org1')).toEqual({});
	});
	it('editors and owners save, everyone in the workspace reads, and an event goes out', async () => {
		const seen: string[] = [];
		const off = subscribePrinterEvents('org1', (e) => seen.push(`${e.type}:${e.printerId}`));
		expect(await code(PUT(ev('editor', 'pa', { schedule: SCHED })))).toBe(200);
		expect(await code(PUT(ev('owner', 'pb', SCHED)))).toBe(200); // a bare schedule works too
		off();
		expect(seen).toEqual(['config:pa', 'config:pb']);
		const r = await (await GET(ev('viewer', 'pa'))).json();
		expect(r).toMatchObject({ schedule: SCHED, canEdit: false });
		expect(Object.keys(await getPrinterSchedules(getDb(), 'org1')).sort()).toEqual(['pa', 'pb']);
	});
	it('refuses invalid schedules and keeps the old one', async () => {
		const bad = [
			{ ...SCHED, tz: 'Mars/Olympus' },
			{ ...SCHED, windows: [{ days: [], start: '07:00', end: '08:00' }] },
			{ ...SCHED, windows: [{ days: [1], start: '7am', end: '08:00' }] },
			{ ...SCHED, windows: [{ days: [1], start: '08:00', end: '08:00' }] },
			{ ...SCHED, windows: Array.from({ length: 15 }, () => SCHED.windows[0]) },
			{ ...SCHED, slots: 0 },
			'weekdays'
		];
		for (const b of bad) expect(await code(PUT(ev('owner', 'pa', { schedule: b })))).toBe(400);
		expect((await getPrinterSchedules(getDb(), 'org1')).pa).toEqual(SCHED);
	});
	it('a window past midnight is accepted; null or empty clears', async () => {
		const night = { tz: 'UTC', windows: [{ days: [5, 6], start: '22:00', end: '06:00' }] };
		expect(await code(PUT(ev('owner', 'pa', { schedule: night })))).toBe(200);
		expect((await getPrinterSchedules(getDb(), 'org1')).pa).toEqual(night);
		expect(await code(PUT(ev('editor', 'pa', { schedule: null })))).toBe(200);
		expect((await getPrinterSchedules(getDb(), 'org1')).pa).toBeUndefined();
		await PUT(ev('owner', 'pa', { schedule: SCHED }));
		expect(await code(PUT(ev('owner', 'pa', {})))).toBe(200);
		expect((await getPrinterSchedules(getDb(), 'org1')).pa).toBeUndefined();
	});
	it('rides on the printers list with catalog defaults, for viewers too', async () => {
		await PUT(ev('owner', 'pa', { schedule: SCHED }));
		const r = await (await LIST(ev('viewer', 'pa'))).json();
		const pa = r.printers.find((p: { id: string }) => p.id === 'pa');
		const pb = r.printers.find((p: { id: string }) => p.id === 'pb');
		expect(pa.planner.schedule).toEqual(SCHED);
		expect(pa.planner.defaults).toEqual({ bed: { x: 256, y: 256 }, slots: 1, tpuDefault: true });
		expect(pb.planner.defaults).toEqual({ bed: null, slots: 1, tpuDefault: null });
		expect(JSON.stringify(r)).not.toMatch(/secretEnc/);
	});
	it('is pruned when the printer is deleted', async () => {
		expect((await getPrinterSchedules(getDb(), 'org1')).pb).toBeDefined();
		const res = await DELETE_PRINTER(ev('owner', 'pb'));
		expect(res.status).toBeLessThan(300);
		expect((await getPrinterSchedules(getDb(), 'org1')).pb).toBeUndefined();
		expect((await getPrinterSchedules(getDb(), 'org1')).pa).toBeDefined();
	});
});

describe('schedule date overrides', () => {
	const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
	beforeAll(async () => {
		await getDb()
			.insert(printers)
			.values({ id: 'pc', organizationId: 'org1', name: 'pc', kind: 'manual', host: 'manual' });
	});
	const D1 = day(10);
	const D2 = day(11);
	const AWAY = { date: D1, windows: [] };
	const sched = async (id: string) => (await getPrinterSchedules(getDb(), 'org1'))[id];

	it('authz: anonymous 401, outsiders and other workspaces 404, viewers 403', async () => {
		expect(await code(OVERRIDE(ev(null, 'pa', AWAY)))).toBe(401);
		expect(await code(OVERRIDE(ev('out', 'pa', AWAY)))).toBe(404);
		expect(await code(OVERRIDE(ev('owner', 'px', AWAY)))).toBe(404);
		expect(await code(OVERRIDE(ev('owner', 'nope', AWAY)))).toBe(404);
		expect(await code(OVERRIDE(ev('viewer', 'pa', AWAY)))).toBe(403);
		expect(await code(OVERRIDE(ev('viewer', 'pa', { ...AWAY, applyToAll: true })))).toBe(403);
	});
	it('editors set and remove one date; the weekly windows stay; one config event goes out', async () => {
		await PUT(ev('owner', 'pa', { schedule: SCHED }));
		const seen: string[] = [];
		const off = subscribePrinterEvents('org1', (e) => seen.push(`${e.type}:${e.printerId}`));
		const r = await (await OVERRIDE(ev('editor', 'pa', AWAY))).json();
		expect(r).toMatchObject({ changed: ['pa'], skipped: [] });
		expect(r.schedule.overrides).toEqual([{ date: D1, windows: [] }]);
		expect((await sched('pa'))!.windows).toEqual(SCHED.windows);
		await OVERRIDE(ev('owner', 'pa', { date: D2, windows: [{ start: '10:00', end: '14:00' }] }));
		const rm = await (await OVERRIDE(ev('owner', 'pa', { date: D1, windows: null }))).json();
		expect(rm.schedule.overrides).toEqual([
			{ date: D2, windows: [{ start: '10:00', end: '14:00' }] }
		]);
		// no change, no event
		const same = await (await OVERRIDE(ev('owner', 'pa', { date: D1, windows: null }))).json();
		expect(same.changed).toEqual([]);
		off();
		expect(seen).toEqual(['config:pa', 'config:pa', 'config:pa']);
		// viewers see it on the list
		const list = await (await LIST(ev('viewer', 'pa'))).json();
		expect(
			list.printers.find((p: { id: string }) => p.id === 'pa').planner.schedule.overrides
		).toHaveLength(1);
	});
	it('validates: 400 and nothing saved', async () => {
		const before = JSON.stringify(await sched('pa'));
		for (const b of [
			{ date: '2026-2-3', windows: [] },
			{ date: D1 },
			{ date: D1, windows: [{ start: '08:00', end: '08:00' }] },
			{ date: D1, windows: 'x' },
			{ date: '2001-01-01', windows: [] },
			'x'
		])
			expect(await code(OVERRIDE(ev('owner', 'pa', b)))).toBe(400);
		expect(JSON.stringify(await sched('pa'))).toBe(before);
	});
	it('a printer with no schedule needs tz; with it the schedule has no weekly windows', async () => {
		await PUT(ev('owner', 'pa', { schedule: null }));
		expect(await code(OVERRIDE(ev('owner', 'pa', AWAY)))).toBe(400);
		expect(await code(OVERRIDE(ev('owner', 'pa', { ...AWAY, tz: 'Mars/Olympus' })))).toBe(400);
		expect(await code(OVERRIDE(ev('owner', 'pa', { ...AWAY, tz: 'UTC' })))).toBe(200);
		expect(await sched('pa')).toEqual({
			tz: 'UTC',
			windows: [],
			overrides: [{ date: D1, windows: [] }]
		});
		expect(await code(OVERRIDE(ev('owner', 'pa', { date: D1, windows: null })))).toBe(200);
		expect(await sched('pa')).toEqual({ tz: 'UTC', windows: [] });
	});
	it('applyToAll: every printer of this workspace, never another; skips ones with no schedule and no tz', async () => {
		await PUT(ev('owner', 'pa', { schedule: SCHED }));
		await PUT(ev('owner', 'pc', { schedule: null }));
		const seen: string[] = [];
		const off = subscribePrinterEvents('org1', (e) => seen.push(e.printerId ?? ''));
		const r = await (await OVERRIDE(ev('editor', 'pa', { ...AWAY, applyToAll: true }))).json();
		expect(r.changed).toEqual(['pa']);
		expect(r.skipped).toEqual(['pc']);
		const r2 = await (
			await OVERRIDE(ev('editor', 'pa', { ...AWAY, applyToAll: true, tz: 'UTC' }))
		).json();
		expect(r2.changed).toEqual(['pc']); // pa already had it
		expect(r2.skipped).toEqual([]);
		off();
		expect(seen.sort()).toEqual(['pa', 'pc']);
		expect((await sched('pc'))!.overrides).toEqual([{ date: D1, windows: [] }]);
		expect((await getPrinterSchedules(getDb(), 'org2')).px).toBeUndefined();
		const rm = await (
			await OVERRIDE(ev('owner', 'pa', { date: D1, windows: null, applyToAll: true }))
		).json();
		expect(rm.changed.sort()).toEqual(['pa', 'pc']);
	});
	it('saving the weekly windows keeps saved overrides unless overrides is sent', async () => {
		await PUT(ev('owner', 'pa', { schedule: SCHED }));
		await OVERRIDE(ev('owner', 'pa', AWAY));
		await PUT(ev('owner', 'pa', { schedule: { ...SCHED, changeoverMin: 20 } }));
		expect(await sched('pa')).toMatchObject({
			changeoverMin: 20,
			overrides: [{ date: D1, windows: [] }]
		});
		await PUT(ev('owner', 'pa', { schedule: { ...SCHED, overrides: [] } }));
		expect((await sched('pa'))!.overrides).toBeUndefined();
	});
	it('a PUT and an override edit at the same time both survive', async () => {
		await PUT(ev('owner', 'pa', { schedule: SCHED }));
		await Promise.all([
			PUT(ev('owner', 'pa', { schedule: { ...SCHED, changeoverMin: 25 } })),
			OVERRIDE(ev('owner', 'pa', AWAY))
		]);
		expect(await sched('pa')).toMatchObject({
			changeoverMin: 25,
			overrides: [{ date: D1, windows: [] }]
		});
	});
	it('a PUT for a printer that was just deleted is a 404 and brings no entry back', async () => {
		await getDb().insert(printers).values({
			id: 'pz',
			organizationId: 'org1',
			name: 'pz',
			kind: 'manual',
			host: 'manual'
		});
		await DELETE_PRINTER(ev('owner', 'pz'));
		expect(await code(PUT(ev('owner', 'pz', { schedule: SCHED })))).toBe(404);
		expect((await getPrinterSchedules(getDb(), 'org1')).pz).toBeUndefined();
	});
});

// The planned printer of every plate comes from the cached live plan: anything that changes a planner
// input must forget it, or the plan lags by the cache's 5 s.
describe('planner cache is cleared by planner-input saves', () => {
	const seed = async () => {
		await workspacePlanUnitsCached(getDb(), 'org1', 'owner', null, Date.now());
		expect(planUnitsCacheSize()).toBeGreaterThan(0);
	};
	const send = (as: string, id: string, method: string, body: unknown) =>
		({
			request: new Request('http://x.test/api', {
				method,
				body: JSON.stringify(body),
				headers: { 'content-type': 'application/json' }
			}),
			locals: { user: { id: as } },
			params: { id },
			url: new URL('http://x.test/api')
		}) as never;
	it('schedule save, date override, printer update, create and delete', async () => {
		await seed();
		await PUT(ev('owner', 'pa', { schedule: SCHED }));
		expect(planUnitsCacheSize()).toBe(0);
		await seed();
		await OVERRIDE(ev('owner', 'pa', { date: '2031-01-05', windows: [] }));
		expect(planUnitsCacheSize()).toBe(0);
		await seed();
		expect(await code(PATCH_PRINTER(send('owner', 'pa', 'PATCH', { name: 'pa2' })))).toBe(200);
		expect(planUnitsCacheSize()).toBe(0);
		await seed();
		const made = await POST_PRINTER(
			send('owner', '', 'POST', {
				organizationId: 'org1',
				name: 'pn',
				kind: 'manual',
				host: 'manual'
			})
		);
		expect(made.status).toBe(200);
		const id = (await made.json()).printer.id;
		expect(planUnitsCacheSize()).toBe(0);
		await seed();
		expect(await code(DELETE_PRINTER(send('owner', id, 'DELETE', {})))).toBe(200);
		expect(planUnitsCacheSize()).toBe(0);
	});
});

// "Prints TPU" is three states: true / false / not set (the key is absent; the planner then falls back to
// the catalog default, and with none it places the plate with a "TPU not confirmed" caveat).
describe('schedule tpu: yes / no / not set', () => {
	const stored = async () => (await getPrinterSchedules(getDb(), 'org1'))['pt'];
	beforeAll(async () => {
		await getDb().insert(printers).values({
			id: 'pt',
			organizationId: 'org1',
			name: 'pt',
			kind: 'manual',
			host: 'manual',
			catalogId: null
		});
	});
	const withPrefer = { ...SCHED, prefer: { materials: ['TPU'] } };

	it('stores true and false, and null or an omitted key sets it back to not set', async () => {
		await PUT(ev('owner', 'pt', { schedule: null }));
		expect(await code(PUT(ev('owner', 'pt', { schedule: { ...SCHED, tpu: false } })))).toBe(200);
		expect((await stored())!.tpu).toBe(false);
		expect(await code(PUT(ev('owner', 'pt', { schedule: { ...SCHED, tpu: true } })))).toBe(200);
		expect((await stored())!.tpu).toBe(true);
		expect(await code(PUT(ev('owner', 'pt', { schedule: { ...SCHED, tpu: null } })))).toBe(200);
		expect(await stored()).not.toHaveProperty('tpu');
		expect(await stored()).toMatchObject({ slots: 4, changeoverMin: 10 });
		await PUT(ev('owner', 'pt', { schedule: { ...SCHED, tpu: true } }));
		const noTpu: Record<string, unknown> = { ...SCHED };
		delete noTpu.tpu;
		expect(await code(PUT(ev('owner', 'pt', { schedule: noTpu })))).toBe(200);
		expect(await stored()).not.toHaveProperty('tpu');
	});

	it('clearing tpu keeps the saved preferences and date overrides', async () => {
		const day = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
		await PUT(ev('owner', 'pt', { schedule: null }));
		await PUT(ev('owner', 'pt', { schedule: { ...withPrefer, tpu: true } }));
		await OVERRIDE(ev('owner', 'pt', { date: day, windows: [] }));
		// the Plan settings save sends the whole schedule without `prefer` or `overrides`
		expect(await code(PUT(ev('owner', 'pt', { schedule: { ...SCHED, tpu: null } })))).toBe(200);
		expect(await stored()).not.toHaveProperty('tpu');
		expect((await stored())!.prefer).toEqual({ materials: ['TPU'] });
		expect((await stored())!.overrides).toEqual([{ date: day, windows: [] }]);
		await PUT(ev('owner', 'pt', { schedule: null }));
	});

	it('refuses anything but true, false or null', async () => {
		await PUT(ev('owner', 'pt', { schedule: { ...SCHED, tpu: true } }));
		for (const tpu of ['yes', 'true', 1, 0, [], {}])
			expect(await code(PUT(ev('owner', 'pt', { schedule: { ...SCHED, tpu } })))).toBe(400);
		expect((await stored())!.tpu).toBe(true); // nothing was written
	});
});
