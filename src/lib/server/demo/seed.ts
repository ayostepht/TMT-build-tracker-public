import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db';
import { first } from '../db';
import { buildFilaments, builds, templates } from '../db/schema';
import {
	addRun,
	printingAction,
	setPartStatus,
	updateBuild,
	updateFilament
} from '../builds/actions';
import { setAssemblyItem } from '../builds/assembly';
import { createBuild } from '../builds/create';
import { markHandedOff } from '../builds/handoff';
import { loadBuildView } from '../builds/view';
import { createLibraryPiece } from '../custom-library';
import { createDesign } from '../designs/designs';
import { setPrinterSchedule } from '../org-settings';
import { createPrinter } from '../printers/store';
import { findPersonalWorkspace } from '../teams';
import type { PrinterSchedule } from '#lib/domain/schedule-windows.ts';

/** The sample palette: the same colors the public home page shows. */
const SAMPLE_COLORS: Record<string, { name: string; hex: string }> = {
	primary: { name: 'Deep teal', hex: '#2f5d62' },
	accent: { name: 'Ochre', hex: '#e0a458' },
	soft: { name: 'Sand', hex: '#efe6d2' },
	tire: { name: 'Charcoal', hex: '#3a3631' }
};

/**
 * Which sample a spare demo was made from. Spares carry it in their address (`spares.ts`), so after a
 * deploy that changes this seed the spares of the older one are recycled instead of being handed out.
 * Raise it whenever what `seedDemoBuild` makes changes.
 */
export const DEMO_SEED_VERSION = 3;

const DEFAULT_TEMPLATE_SLUG = 'makegood-tmt-revb';

/** The finished sample's colors: a second palette, so the two builds are told apart at a glance. */
const FINISHED_COLORS: Record<string, { name: string; hex: string }> = {
	primary: { name: 'Slate blue', hex: '#3d5a80' },
	accent: { name: 'Coral', hex: '#e07a5f' },
	soft: { name: 'Cream', hex: '#f4f1de' },
	tire: { name: 'Charcoal', hex: '#3a3631' }
};

/**
 * The two sample printers: "not connected" (manual) printers, which nothing ever dials (the supervisor
 * skips them and a demo user cannot edit them: the printer routes refuse demos). Hours are in UTC
 * (the app shows a visitor's own zone; a seed cannot know it). The first has weekday hours; the
 * second runs around the clock, so whatever the hour a visitor comes, something starts right away.
 */
const SAMPLE_PRINTERS: { name: string; catalogId: string; schedule: PrinterSchedule }[] = [
	{
		name: 'Printer 1',
		catalogId: 'bambu-lab-p1s',
		schedule: {
			tz: 'UTC',
			windows: [{ days: [1, 2, 3, 4, 5], start: '07:00', end: '22:00' }]
		}
	},
	{
		name: 'Printer 2',
		catalogId: 'bambu-lab-a1',
		// No weekly windows: attended around the clock, every day, so the plan always has work "now".
		schedule: { tz: 'UTC', windows: [] }
	}
];

const day = (daysAgo: number) =>
	new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);

/**
 * Give a demo user a small sample workspace, through the same functions the app uses (`createBuild`,
 * `updateFilament`, `addRun`, `printingAction`, `setAssemblyItem`, `markHandedOff`, `createDesign`,
 * `createPrinter`, `createLibraryPiece`), so the seed stays valid as the rules change:
 * - two not-connected printers with their hours, so the Plan has something to plan across;
 * - "Sample chair", under way: a few plates printed, one that failed and waits for a reprint, one
 *   printing now, parts of another marked for reprint, two assembly items ticked, the colors saved as
 *   a design, and filament on hand for most colors (one a spool short);
 * - one saved custom part in the workspace library;
 * - a second, finished build with its hand-off filled in, for the Finish tab and the summary page.
 * No personal data. Returns the id of "Sample chair", the build the demo opens on (it is the workspace's
 * oldest build, which is how a claimed spare finds it). The caller deletes the user if this throws.
 */
export async function seedDemoBuild(db: Db, userId: string): Promise<string> {
	const ws = await findPersonalWorkspace(db, userId);
	if (!ws) throw new Error('demo user has no personal workspace');
	const tpl =
		(await first(
			db
				.select({ id: templates.id })
				.from(templates)
				.where(and(eq(templates.slug, DEFAULT_TEMPLATE_SLUG), isNull(templates.ownerOrgId)))
		)) ??
		(await first(
			db.select({ id: templates.id }).from(templates).where(isNull(templates.ownerOrgId))
		));
	if (!tpl) throw new Error('no built-in kit to seed the demo from');

	const names: string[] = [];
	for (const p of SAMPLE_PRINTERS) {
		const row = await createPrinter(db, ws.id, userId, {
			name: p.name,
			kind: 'manual',
			catalogId: p.catalogId
		});
		await setPrinterSchedule(db, ws.id, row.id, p.schedule);
		names.push(row.name);
	}
	const [mainPrinter, otherPrinter] = names;

	const buildId = await seedUnderWay(db, userId, ws.id, tpl.id, mainPrinter, otherPrinter);
	await createLibraryPiece(db, userId, ws.id, {
		name: 'Cup holder',
		templateId: tpl.id,
		plates: [{ name: 'Cup holder', role: 'accent', estSeconds: 5400, grams: 38 }]
	});
	await seedFinished(db, userId, ws.id, tpl.id, mainPrinter);
	return buildId;
}

/** "Sample chair": the build the demo opens on. */
async function seedUnderWay(
	db: Db,
	userId: string,
	orgId: string,
	templateId: string,
	printer: string,
	otherPrinter: string
): Promise<string> {
	const deliver = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
	const buildId = await createBuild(
		db,
		{
			organizationId: orgId,
			templateId,
			designId: null,
			name: 'Sample chair',
			deliveryDate: deliver
		},
		userId
	);

	// Each query is a round trip to the database and the seed makes hundreds, so it reads only what
	// it needs: the color slots straight from their table (not through the whole build view), and
	// the view once, for its plates and assembly steps.
	const slots = await db
		.select({ key: buildFilaments.roleKey })
		.from(buildFilaments)
		.where(eq(buildFilaments.buildId, buildId));
	const present = new Set(slots.map((r) => r.key));
	for (const [key, c] of Object.entries(SAMPLE_COLORS)) {
		if (present.has(key))
			await updateFilament(db, buildId, userId, key, { name: c.name, hex: c.hex });
	}
	await updateBuild(db, buildId, userId, { phase: 'printing' });

	const view = (await loadBuildView(db, buildId, userId, { livePlan: false }))!;
	// Filament on hand: the kit's recommended spools for most colors, one color a spool short, so the
	// Filament card shows both "covered" and "short". (Stock is entered in kg, one spool being 1 kg.)
	const shortKey = present.has('accent') ? 'accent' : view.filaments[0]?.key;
	for (const f of view.filaments) {
		const need = Math.max(1, Math.ceil(f.recommendedSpools));
		const have = f.key === shortKey ? (need > 1 ? need - 1 : 0.5) : need;
		if (present.has(f.key)) await updateFilament(db, buildId, userId, f.key, { spools: have });
	}
	// Single-run plates with parts, in plate order.
	const plates = view.plates.filter((p) => p.runs === 1 && !p.perPartRuns && p.parts.length > 0);
	if (plates.length < 6) throw new Error('the demo kit needs at least six single-run plates');
	// Plates 1 and 3 printed, plate 2 failed and waits for a reprint, plate 4 printing now, plate 5
	// partly marked for reprint, plate 6 printed on the other printer.
	const [a, b, c, d, e, f] = plates;
	await addRun(db, buildId, userId, {
		plateNumber: a.number,
		date: day(9),
		result: 'Success',
		grams: 212,
		hours: 13.1,
		printer,
		note: 'First try, no supports trouble.'
	});
	await addRun(db, buildId, userId, {
		plateNumber: b.number,
		date: day(8),
		result: 'Failed',
		grams: 64,
		hours: 4.2,
		printer,
		note: 'Lifted off the bed corner. Needs a reprint once the plate is cleaned.'
	});
	await addRun(db, buildId, userId, {
		plateNumber: c.number,
		date: day(4),
		result: 'Success',
		grams: 198,
		hours: 12.4,
		printer
	});
	await addRun(db, buildId, userId, {
		plateNumber: f.number,
		date: day(2),
		result: 'Success',
		grams: 205,
		hours: 12.9,
		printer: otherPrinter
	});
	// One part of the fifth plate came out badly: mark it to reprint.
	if (e.parts[0]) await setPartStatus(db, buildId, userId, e.parts[0], { status: 'Reprint' });
	// The fourth plate is on the printer right now, started two hours ago.
	await printingAction(db, buildId, userId, { action: 'start', slugs: d.parts, printer });
	await printingAction(db, buildId, userId, {
		action: 'setStart',
		slugs: d.parts,
		when: new Date(Date.now() - 2 * 3_600_000).toISOString()
	});

	let ticked = 0;
	for (const step of view.assembly.steps) {
		if (ticked >= 2) break;
		await setAssemblyItem(db, buildId, userId, step.key, { done: true });
		ticked++;
	}

	// Save the sample colors as a design so the Designs page has one too.
	await createDesign(db, userId, { buildId, name: 'Sample colors' });
	return buildId;
}

/** A finished build: every plate logged, assembly and safety checks done, handed off. */
async function seedFinished(
	db: Db,
	userId: string,
	orgId: string,
	templateId: string,
	printer: string
): Promise<void> {
	const buildId = await createBuild(
		db,
		{
			organizationId: orgId,
			templateId,
			designId: null,
			name: 'Finished sample chair',
			recipient: 'Sample recipient',
			deliveryDate: day(1)
		},
		userId
	);
	// Started about three weeks ago, so its dates run: started, then the prints, then the hand-off.
	await db
		.update(builds)
		.set({ createdAt: new Date(Date.now() - 24 * 86_400_000) })
		.where(eq(builds.id, buildId));
	const slots = await db
		.select({ key: buildFilaments.roleKey })
		.from(buildFilaments)
		.where(eq(buildFilaments.buildId, buildId));
	const present = new Set(slots.map((r) => r.key));
	for (const [key, c] of Object.entries(FINISHED_COLORS)) {
		if (present.has(key))
			await updateFilament(db, buildId, userId, key, { name: c.name, hex: c.hex });
	}
	await updateBuild(db, buildId, userId, { phase: 'printing' });

	let view = (await loadBuildView(db, buildId, userId, { livePlan: false }))!;
	// One successful print per plate, oldest first, then whatever a plate's own repeat count leaves.
	for (const [i, plate] of view.plates.entries()) {
		await addRun(db, buildId, userId, {
			plateNumber: plate.number,
			date: day(Math.max(4, 22 - Math.floor(i * 0.75))),
			result: 'Success',
			// the plate's own estimate, so the summary's print time is a believable figure
			hours: Math.round(((plate.estSeconds ?? 36_000) / 3600) * 10) / 10,
			printer
		});
	}
	view = (await loadBuildView(db, buildId, userId, { livePlan: false }))!;
	for (const p of view.parts) {
		if (view.state[p.slug]?.status === 'Printed') continue;
		await addRun(db, buildId, userId, {
			partSlug: p.slug,
			date: day(4),
			result: 'Success',
			hours: 4,
			printer
		});
	}
	for (const step of view.assembly.steps) {
		await setAssemblyItem(db, buildId, userId, step.key, { done: true });
		for (const c of step.checks)
			await setAssemblyItem(db, buildId, userId, `${step.key}:check:${c.key}`, { done: true });
	}
	await markHandedOff(db, buildId, userId, {
		recipientName: 'Sample recipient',
		organization: 'Sample organization',
		location: 'Sample location',
		notes: 'Handed over with the assembly notes and a spare set of bolts.',
		handedOffOn: day(2),
		safetyChecked: true
	});
}
