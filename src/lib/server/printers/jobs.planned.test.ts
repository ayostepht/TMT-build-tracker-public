/** Job-to-plate linking tie-break: a plate planned for this printer wins among file-name matches. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { member, organization, printers, templates, user } from '../db/schema';
import { createBuild } from '../builds/create';
import { assignPlanned } from '../builds/actions';
import { loadBuildView } from '../builds/view';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { createPrinter } from './store';
import { findPlateForFile } from './jobs';

let db: Db;
let a: string;
let b: string;
let p1: string;
let p2: string;

const row = async (id: string) =>
	(await first(db.select().from(printers).where(eq(printers.id, id))))!;
const firstPlate = async (id: string) => (await loadBuildView(db, id, 'owner'))!.plates[0];

beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	await db.insert(user).values({ id: 'owner', name: 'Olive', email: 'o@example.test' });
	await db
		.insert(organization)
		.values({ id: 'org1', name: 'Chapter', slug: 'chapter', createdAt: new Date() });
	await db.insert(member).values({
		id: 'm1',
		organizationId: 'org1',
		userId: 'owner',
		role: 'owner',
		createdAt: new Date()
	});
	const templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	const mk = (name: string) =>
		createBuild(db, { organizationId: 'org1', templateId, designId: null, name }, 'owner');
	a = await mk('Alpha');
	b = await mk('Bravo');
	const mkPrinter = async (name: string, shareLink: string) =>
		(
			await createPrinter(db, 'org1', 'owner', {
				name,
				kind: 'elegoo-sdcp',
				secrets: { shareLink }
			})
		).id;
	p1 = await mkPrinter('Shop One', 'https://shared-aaaaaaaa1111.octoeverywhere.com');
	p2 = await mkPrinter('Shop Two', 'https://shared-bbbbbbbb2222.octoeverywhere.com');
});

afterEach(async () => {
	await dropTestDb(db);
});

describe('findPlateForFile planned-printer tie-break', () => {
	it('prefers the build whose plate is planned for this printer', async () => {
		const n = (await firstPlate(a)).number;
		expect((await firstPlate(b)).number).toBe(n);
		const file = `Plate ${n}.gcode`;
		// Same name match in both builds: ambiguous, never guessed.
		expect(await findPlateForFile(db, await row(p1), file)).toBeNull();
		await assignPlanned(db, b, 'owner', { plates: [n], printerId: p1 });
		const hit = await findPlateForFile(db, await row(p1), file);
		expect(hit?.view.build.id).toBe(b);
		expect(hit?.plate).toBe(n);
		// Planned for another printer: no help for this one.
		expect(await findPlateForFile(db, await row(p2), file)).toBeNull();
	});

	it('does not break the tie when both are planned for this printer', async () => {
		const n = (await firstPlate(a)).number;
		await assignPlanned(db, a, 'owner', { plates: [n], printerId: p1 });
		await assignPlanned(db, b, 'owner', { plates: [n], printerId: p1 });
		expect(await findPlateForFile(db, await row(p1), `Plate ${n}.gcode`)).toBeNull();
	});

	it('never links without a file-name match, plan or not', async () => {
		const n = (await firstPlate(a)).number;
		await assignPlanned(db, a, 'owner', { plates: [n], printerId: p1 });
		expect(await findPlateForFile(db, await row(p1), 'mystery.gcode')).toBeNull();
	});
});
