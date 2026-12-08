import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { templatePlateLayouts, templatePlates, templates } from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { kitRunsOf } from './kit-runs';

let db: Db;
let templateId: string;
afterEach(async () => dropTestDb(db));

beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	await db.delete(templatePlates).where(eq(templatePlates.templateId, templateId));
	await db.delete(templatePlateLayouts).where(eq(templatePlateLayouts.templateId, templateId));
});

const plate = (number: number, runs: number, parts: string[], perPartRuns = false) =>
	db
		.insert(templatePlates)
		.values({ templateId, number, name: `P${number}`, runs, parts, perPartRuns });

describe('kitRunsOf', () => {
	it('takes the runs of a plate that holds only that part', async () => {
		await plate(1, 2, ['tires']);
		expect((await kitRunsOf(db, templateId)).get('tires')).toBe(2);
	});

	it('ignores mixed plates, per-part-run plates and parts on no plate', async () => {
		await plate(1, 4, ['tires', 'frame']);
		await plate(2, 5, ['seat'], true);
		const m = await kitRunsOf(db, templateId);
		expect(m.has('tires')).toBe(false);
		expect(m.has('frame')).toBe(false);
		expect(m.has('seat')).toBe(false);
		expect(m.get('wheel')).toBeUndefined();
	});

	it('takes the largest across plates and layouts', async () => {
		await plate(1, 2, ['tires']);
		await db.insert(templatePlateLayouts).values({
			templateId,
			key: 'alt',
			name: 'Alt',
			plates: [{ number: 1, name: 'A', estSeconds: null, runs: 3, parts: ['tires'] }]
		});
		expect((await kitRunsOf(db, templateId)).get('tires')).toBe(3);
	});
});
