/**
 * A small world for the planner tests: workspaces with printers and builds of the first seeded kit. Not a
 * test file itself (the `.fixture.ts` suffix keeps vitest from running it).
 */
import { first, type Db } from '../db';
import { createTestDb } from '../db/testing';
import { buildPlatePlans, member, organization, printers, templates, user } from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import { createBuild } from './create';
import { loadBuildView } from './view';

export interface World {
	db: Db;
	templateId: string;
	/** Builds of 'org1', by creation order. */
	builds: string[];
	/** Builds of 'org2' (printers 'q1', 'q2'). */
	otherBuilds: string[];
	/** Plate numbers of each build. */
	plates: Map<string, number[]>;
}

/** Workspace 'org1' (owner, editor, viewer, demo; printers p1..), 'org2' (owner 'solo'; printers q1, q2). */
export async function makeWorld(
	opts: { max?: number; builds?: number; otherBuilds?: number; printers?: number } = {}
): Promise<World> {
	const db = await createTestDb(opts.max ? { max: opts.max } : {});
	await seedTemplates(db, templateSeeds);
	const templateId = (await first(db.select({ id: templates.id }).from(templates)))!.id;
	for (const o of ['org1', 'org2'])
		await db.insert(organization).values({ id: o, name: o, slug: o, createdAt: new Date() });
	for (const [id, org, role] of [
		['owner', 'org1', 'owner'],
		['editor', 'org1', 'editor'],
		['viewer', 'org1', 'viewer'],
		['demo', 'org1', 'editor'],
		['solo', 'org2', 'owner'],
		['out', null, '']
	] as const) {
		await db
			.insert(user)
			.values({ id, name: id, email: `${id}@example.test`, isDemo: id === 'demo' });
		if (org)
			await db
				.insert(member)
				.values({ id: `m-${id}`, organizationId: org, userId: id, role, createdAt: new Date() });
	}
	const n = opts.printers ?? 2;
	for (let i = 1; i <= n; i++)
		await db.insert(printers).values({
			id: `p${i}`,
			organizationId: 'org1',
			name: `Printer ${i}`,
			kind: 'manual',
			host: 'manual'
		});
	for (const id of ['q1', 'q2'])
		await db.insert(printers).values({
			id,
			organizationId: 'org2',
			name: `Other ${id}`,
			kind: 'manual',
			host: 'manual'
		});
	const world: World = { db, templateId, builds: [], otherBuilds: [], plates: new Map() };
	const mk = async (name: string, org: string, as: string, kind?: string) =>
		createBuild(db, { organizationId: org, templateId, designId: null, name, kind } as never, as);
	for (let i = 0; i < (opts.builds ?? 2); i++)
		world.builds.push(await mk(`Build ${i + 1}`, 'org1', 'owner'));
	for (let i = 0; i < (opts.otherBuilds ?? 0); i++)
		world.otherBuilds.push(await mk(`Other ${i + 1}`, 'org2', 'solo'));
	for (const id of world.builds)
		world.plates.set(
			id,
			(await loadBuildView(db, id, 'owner', { livePlan: false }))!.plates.map((p) => p.number)
		);
	for (const id of world.otherBuilds)
		world.plates.set(
			id,
			(await loadBuildView(db, id, 'solo', { livePlan: false }))!.plates.map((p) => p.number)
		);
	return world;
}

/** Every row of the plan table (all builds), in a stable order. */
export async function allPlanRows(db: Db) {
	return (await db.select().from(buildPlatePlans)).sort(
		(a, b) =>
			a.buildId.localeCompare(b.buildId) ||
			a.plateSig.localeCompare(b.plateSig) ||
			a.plateNumber - b.plateNumber
	);
}
