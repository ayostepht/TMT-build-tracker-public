/** Print planner Phase 1: `plan.assign`, plan rows read by plate signature, workspace scoping. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import {
	activity,
	buildPlatePlans,
	member,
	organization,
	printers,
	templates,
	user
} from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { assignPlanned } from './actions';
import { createBuild } from './create';
import { loadBuildView } from './view';

let db: Db;
let templateId: string;

afterEach(() => dropTestDb(db));

async function addPrinter(id: string, org: string, name: string, kind = 'manual') {
	await db
		.insert(printers)
		.values({ id, organizationId: org, name, kind, host: 'x', createdAt: new Date() });
}

beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	for (const [o, slug] of [
		['org1', 'one'],
		['org2', 'two']
	])
		await db.insert(organization).values({ id: o, name: o, slug, createdAt: new Date() });
	for (const [u, role] of [
		['owner', 'owner'],
		['viewer', 'viewer']
	]) {
		await db
			.insert(user)
			.values({ id: u, name: u, email: `${u}@example.test`, createdAt: new Date() });
		await db
			.insert(member)
			.values({ id: `m-${u}`, organizationId: 'org1', userId: u, role, createdAt: new Date() });
	}
	await addPrinter('p1', 'org1', 'Garage Centauri');
	await addPrinter('p2', 'org1', 'P1S', 'moonraker');
	await addPrinter('px', 'org2', 'Other workspace');
});

const mk = () =>
	createBuild(db, { organizationId: 'org1', templateId, designId: null, name: 'B' }, 'owner');
const view = async (id: string) => (await loadBuildView(db, id, 'owner'))!;
const planned = async (id: string, n: number) =>
	(await view(id)).plates.find((p) => p.number === n)?.plannedPrinterId;
const planRows = () => db.select().from(buildPlatePlans);

describe('plan.assign', () => {
	it('lists the workspace printers (manual too) and no one else', async () => {
		const v = await view(await mk());
		expect(v.planPrinters?.map((p) => p.name)).toEqual(['Garage Centauri', 'P1S']);
		expect(v.planPrinters?.find((p) => p.id === 'p1')?.manual).toBe(true);
	});

	it('assigns, reads back, re-assigns and clears', async () => {
		const id = await mk();
		const first = (await view(id)).plates[0].number;
		await assignPlanned(db, id, 'owner', { plates: [first], printerId: 'p1' });
		expect(await planned(id, first)).toBe('p1');
		await assignPlanned(db, id, 'owner', { plates: [first], printerId: 'p2' });
		expect(await planned(id, first)).toBe('p2');
		await assignPlanned(db, id, 'owner', { plates: [first], printerId: null });
		// no saved pin any more (the plate still shows where the live plan puts it)
		expect(await planRows()).toHaveLength(0);
		const kinds = await db
			.select({ k: activity.kind })
			.from(activity)
			.where(eq(activity.buildId, id));
		expect(kinds.filter((k) => k.k === 'plan.assign')).toHaveLength(3);
	});

	it('writes nothing for an unchanged assignment', async () => {
		const id = await mk();
		const n = (await view(id)).plates[0].number;
		await assignPlanned(db, id, 'owner', { plates: [n], printerId: 'p1' });
		const before = (await db.select().from(activity).where(eq(activity.buildId, id))).length;
		await assignPlanned(db, id, 'owner', { plates: [n], printerId: 'p1' });
		expect((await db.select().from(activity).where(eq(activity.buildId, id))).length).toBe(before);
	});

	it('refuses a foreign printer with 404, a viewer with 403, bad input with 400', async () => {
		const id = await mk();
		const n = (await view(id)).plates[0].number;
		await expect(assignPlanned(db, id, 'owner', { plates: [n], printerId: 'px' })).rejects.toThrow(
			/Not found/
		);
		await expect(assignPlanned(db, id, 'viewer', { plates: [n], printerId: 'p1' })).rejects.toThrow(
			/cannot edit/
		);
		await expect(
			assignPlanned(db, id, 'owner', { plates: [9999], printerId: 'p1' })
		).rejects.toThrow(/Unknown plate/);
		await expect(assignPlanned(db, id, 'owner', { plates: [], printerId: 'p1' })).rejects.toThrow();
		await expect(
			assignPlanned(db, id, 'owner', {
				plates: Array.from({ length: 101 }, (_, i) => i + 1),
				printerId: 'p1'
			})
		).rejects.toThrow(/At most 100/);
		expect(await planRows()).toHaveLength(0);
	});

	it('ignores a pin on a printer of another workspace and a row matching no plate, and replaces them on the next write', async () => {
		const id = await mk();
		const n = (await view(id)).plates[0].number;
		await assignPlanned(db, id, 'owner', { plates: [n], printerId: 'p1' });
		await db
			.insert(buildPlatePlans)
			.values({ buildId: id, plateSig: 'nope', plateNumber: 1, printerId: 'px', pinned: true });
		const planned = (await view(id)).plates;
		expect(planned.find((p) => p.number === n)?.plannedPrinterId).toBe('p1');
		expect(planned.some((p) => p.plannedPrinterId === 'px')).toBe(false);
		// the next write replaces the build's pins (the stale one is pinned, so it may go)
		await assignPlanned(db, id, 'owner', { plates: [n], printerId: 'p2' });
		expect(await planRows()).toHaveLength(1);
	});
});
