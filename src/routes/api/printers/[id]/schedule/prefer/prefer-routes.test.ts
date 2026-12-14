import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from '#lib/server/db/index.ts';
import { createTestDb, dropTestDb } from '#lib/server/db/testing.ts';
import { member, organization, printers, user } from '#lib/server/db/schema.ts';
import { getPrinterSchedules } from '#lib/server/org-settings.ts';
import { subscribePrinterEvents } from '#lib/server/printers/bus.ts';
import { PUT as SCHEDULE } from '../+server.ts';
import { PUT as OVERRIDE } from '../override/+server.ts';
import { PUT } from './+server.ts';

// Print planner, printer preferences: editors and owners write (viewers 403, outsiders and other workspaces
// 404, the demo 403 like the schedule), validated, and they live beside the hours without clobbering them
// (and the hours without them).

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('#lib/server/db/index.ts', async (orig) => ({
	...(await orig<object>()),
	getDb: () => h.db
}));
const getDb = () => h.db as Db;

const ev = (as: string | null, id: string, body?: unknown) =>
	({
		request: new Request('http://x.test/api', {
			method: 'PUT',
			body: JSON.stringify(body),
			headers: { 'content-type': 'application/json' }
		}),
		locals: { user: as ? { id: as, isDemo: as === 'demo' } : null },
		params: { id },
		url: new URL('http://x.test/api')
	}) as never;
const code = async (p: Promise<Response> | Response) => (await p).status;
const SCHED = {
	tz: 'America/Chicago',
	windows: [{ days: [1, 2, 3, 4, 5], start: '18:00', end: '22:00' }],
	slots: 4,
	tpu: true,
	changeoverMin: 5
};
const stored = async (id: string) => (await getPrinterSchedules(getDb(), 'org1'))[id];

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
	for (const [id, org] of [
		['pa', 'org1'],
		['pb', 'org1'],
		['px', 'org2']
	])
		await db
			.insert(printers)
			.values({ id, organizationId: org, name: id, kind: 'manual', host: 'manual' });
});

afterAll(async () => {
	await dropTestDb(getDb());
});

describe('PUT /api/printers/[id]/schedule/prefer', () => {
	const body = { prefer: { materials: ['tpu'], roles: ['tire'] } };
	it('refuses anonymous (401), outsiders and other workspaces (404), viewers (403)', async () => {
		expect(await code(PUT(ev(null, 'pa', body)))).toBe(401);
		expect(await code(PUT(ev('out', 'pa', body)))).toBe(404);
		expect(await code(PUT(ev('owner', 'px', { ...body, tz: 'UTC' })))).toBe(404);
		expect(await code(PUT(ev('owner', 'nope', body)))).toBe(404);
		expect(await code(PUT(ev('viewer', 'pa', body)))).toBe(403);
		expect(await getPrinterSchedules(getDb(), 'org1')).toEqual({});
	});
	it('a printer of another workspace answers exactly like an unknown one', async () => {
		const foreign = await PUT(ev('owner', 'px', { ...body, tz: 'UTC' }));
		const unknown = await PUT(ev('owner', 'nope', { ...body, tz: 'UTC' }));
		expect(foreign.status).toBe(unknown.status);
		expect(await foreign.json()).toEqual(await unknown.json());
		expect(await getPrinterSchedules(getDb(), 'org2')).toEqual({});
	});
	it('a demo user cannot save preferences (403), like the schedule', async () => {
		expect(await code(PUT(ev('demo', 'pa', { ...body, tz: 'UTC' })))).toBe(403);
		expect(await code(SCHEDULE(ev('demo', 'pa', { schedule: SCHED })))).toBe(403);
		expect(await getPrinterSchedules(getDb(), 'org1')).toEqual({});
	});
	it('validates: 400 for a bad body, a bad list, or no time zone for a printer with no schedule', async () => {
		for (const b of [null, {}, { prefer: 'TPU' }, { prefer: { colors: ['x'] }, tz: 'UTC' }, body])
			expect(await code(PUT(ev('owner', 'pa', b)))).toBe(400);
		expect(await code(PUT(ev('owner', 'pa', { ...body, tz: 'Not/AZone' })))).toBe(400);
		expect(await getPrinterSchedules(getDb(), 'org1')).toEqual({});
	});
	it('a printer with no schedule gets an entry with no windows; the event goes out', async () => {
		const seen: string[] = [];
		const off = subscribePrinterEvents('org1', (e) => seen.push(`${e.type}:${e.printerId}`));
		const res = await PUT(ev('editor', 'pa', { ...body, tz: 'America/Chicago' }));
		off();
		expect(res.status).toBe(200);
		expect(seen).toEqual(['config:pa']);
		expect(await res.json()).toMatchObject({
			prefer: { materials: ['TPU'], roles: ['tire'] },
			schedule: { tz: 'America/Chicago', windows: [] }
		});
		expect(await stored('pa')).toEqual({
			tz: 'America/Chicago',
			windows: [],
			prefer: { materials: ['TPU'], roles: ['tire'] }
		});
	});
	it('the hours, overrides and preferences do not clobber each other', async () => {
		// hours saved by the schedule sheet (no `prefer`, no `overrides`) keep the preferences
		expect(await code(SCHEDULE(ev('owner', 'pa', { schedule: SCHED })))).toBe(200);
		expect(await stored('pa')).toMatchObject({ ...SCHED, prefer: { materials: ['TPU'] } });
		// a date override keeps them
		const day = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
		expect(await code(OVERRIDE(ev('owner', 'pa', { date: day, windows: [] })))).toBe(200);
		expect((await stored('pa'))!.overrides).toEqual([{ date: day, windows: [] }]);
		expect((await stored('pa'))!.prefer).toEqual({ materials: ['TPU'], roles: ['tire'] });
		// new preferences keep the hours and the overrides
		expect(await code(PUT(ev('owner', 'pa', { prefer: { colors: ['#FF0000'] } })))).toBe(200);
		expect(await stored('pa')).toMatchObject({
			...SCHED,
			overrides: [{ date: day, windows: [] }],
			prefer: { colors: ['#ff0000'] }
		});
		// clearing the schedule keeps the preferences; sending `prefer` null removes them
		expect(await code(SCHEDULE(ev('owner', 'pa', { schedule: null })))).toBe(200);
		expect(await stored('pa')).toEqual({
			tz: 'America/Chicago',
			windows: [],
			prefer: { colors: ['#ff0000'] }
		});
		expect(await code(PUT(ev('owner', 'pa', { prefer: null })))).toBe(200);
		expect(await stored('pa')).toBeUndefined();
	});
	it('a schedule that names `prefer` replaces them', async () => {
		expect(
			await code(
				SCHEDULE(ev('owner', 'pb', { schedule: { ...SCHED, prefer: { materials: ['PETG'] } } }))
			)
		).toBe(200);
		expect((await stored('pb'))!.prefer).toEqual({ materials: ['PETG'] });
		expect(
			await code(
				SCHEDULE(ev('owner', 'pb', { schedule: { ...SCHED, prefer: { materials: [1] } } }))
			)
		).toBe(400);
		expect((await stored('pb'))!.prefer).toEqual({ materials: ['PETG'] });
	});
	it('two saves at the same time (preferences and hours) both survive', async () => {
		await Promise.all([
			PUT(ev('owner', 'pb', { prefer: { materials: ['PLA'] } })),
			SCHEDULE(ev('owner', 'pb', { schedule: { ...SCHED, changeoverMin: 33 } }))
		]);
		expect(await stored('pb')).toMatchObject({ changeoverMin: 33, prefer: { materials: ['PLA'] } });
	});
	it('preferences are not in a schedule of another workspace (no entry for a foreign printer)', async () => {
		expect(await getPrinterSchedules(getDb(), 'org2')).toEqual({});
	});
});
