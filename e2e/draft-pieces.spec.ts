import { expect, test } from './fixtures';
import {
	keepPrintedVisible,
	plateBlock,
	row,
	setGroupBy,
	signUp,
	uniqueEmail,
	TUNED_LAYOUT
} from './helpers';
import { makeProjectThreeMf } from '../src/lib/server/threemf/fixtures';
import type { Page } from '@playwright/test';

/**
 * Studio drafts where they meet pieces and prints. A draft is a sandbox with no tracking tabs, but its
 * plates are real: an uploaded multi-piece part (the harness, 9 pieces, on two plates) keeps the
 * pieces of each plate, and a plate's number of prints can be set. Making the draft a build keeps
 * both, and tracking then starts from zero: nothing is ticked, logged or printing. While it is a draft,
 * the API refuses every write that would track a print or a piece. The 3MF is generated here
 * (harness-like object names; no MakeGood or personal data). studio.spec.ts covers the draft chrome,
 * the tab bounce and a refused phase change; custom-parts-round2.spec.ts the custom parts.
 */

const SLUG = 'harness';
const OBJECTS_1 = [
	{ name: 'TMT3D - HARNESS RIGHT' },
	{ name: 'TMT3D - HARNESS LEFT' },
	{ name: 'TMT3D - BUCKLE HOLDER.step', instances: 5 },
	{ name: '3DTMT - HARNESS STRAP LONG' }
];
const OBJECTS_2 = [
	{ name: '3DTMT - HARNESS STRAP MEDIUM' },
	{ name: '3DTMT - HARNESS STRAP SHORT' },
	{ name: '3DTMT - LAP STRAP' },
	{ name: '3DTMT - STORAGE STRAP' },
	{ name: '3DTMT - FOOTREST STRAP', instances: 3 }
];
const PIECES_1 = [0, 1, 2, 3];
const PIECES_2 = [4, 5, 6, 7, 8];

const harness3mf = () =>
	Buffer.from(
		makeProjectThreeMf({
			sliced: true,
			filamentTypes: ['TPU'],
			plates: [
				{
					name: 'HARNESS 1',
					prediction: 14400,
					weight: 120,
					filaments: { 1: 120 },
					objects: OBJECTS_1
				},
				{
					name: 'HARNESS 2',
					prediction: 10800,
					weight: 67,
					filaments: { 1: 67 },
					objects: OBJECTS_2
				}
			]
		})
	);

interface ViewJson {
	build: { kind: string };
	plates: {
		number: number;
		parts: string[];
		runs: number;
		partPieces?: Record<string, number[]>;
	}[];
	runs: { id: string; plateNumber: number | null; result: string; comps?: number[] | null }[];
	state: Record<
		string,
		{ status: string; comps: Record<string, boolean>; printingComps?: number[] | null }
	>;
}

const view = async (page: Page, id: string) =>
	(await (await page.request.get(`/api/builds/${id}/view`)).json()) as ViewJson;

const ticked = (v: ViewJson, slug = SLUG) =>
	Object.entries(v.state[slug].comps)
		.filter(([, on]) => on)
		.map(([i]) => Number(i))
		.sort((a, b) => a - b);

const write = (page: Page, method: 'post' | 'patch', url: string, data: unknown) =>
	page.request[method](url, { data, headers: { origin: new URL(page.url()).origin } });

/** A fresh signed-in user with an empty Studio draft; returns the draft's id (the Design tab is open). */
async function newDraft(page: Page, label: string) {
	await signUp(page, 'Dora Draft', uniqueEmail(label));
	await page.goto('/studio');
	await page.waitForLoadState('networkidle');
	await page.getByTestId('new-draft').click();
	await page.getByTestId('create-draft').click();
	await expect(page).toHaveURL(/\/builds\/[^/]+\/design/);
	return new URL(page.url()).pathname.split('/')[2];
}

/** The draft's Files tab, own sliced harness file chosen, "Use these plates" applied. */
async function applyHarnessFile(page: Page, id: string) {
	await page.goto(`/builds/${id}/files`);
	await page.waitForLoadState('networkidle');
	await page.getByTestId('use-own-sliced').click();
	const dlg = page.getByRole('dialog', { name: 'Use my own sliced file' });
	await dlg.getByTestId('3mf-file').setInputFiles({
		name: 'harness.3mf',
		mimeType: 'model/3mf',
		buffer: harness3mf()
	});
	await expect(dlg.getByText('What should this file do?')).toBeVisible();
	await dlg.getByTestId('outcome-plates').check();
	const pickers = dlg.getByTestId('upload-pieces');
	await expect(pickers).toHaveCount(2);
	await dlg.getByTestId('apply-upload').click();
	await expect(
		page.getByRole('status').filter({ hasText: 'Plates organized from harness.3mf' })
	).toBeVisible();
}

const card = (page: Page, plate: number) => page.locator(`section.plate-card#plate-${plate}`);

test('a draft keeps the pieces of each uploaded plate, and making it a build starts tracking from zero', async ({
	page
}) => {
	test.setTimeout(180_000);
	const id = await newDraft(page, 'dppromote');
	await applyHarnessFile(page, id);

	// The draft's plates carry their own pieces; no tracking in sight.
	let v = await view(page, id);
	expect(v.build.kind).toBe('draft');
	expect(v.plates.map((p) => [p.number, p.partPieces?.[SLUG]])).toEqual([
		[1, PIECES_1],
		[2, PIECES_2]
	]);
	await page.reload();
	await page.waitForLoadState('networkidle');
	// The draft's plate cards count parts, not progress: no pieces count until it is a build.
	await expect(card(page, 1)).toBeVisible();
	await expect(card(page, 2)).toBeVisible();
	await expect(page.getByTestId('plate-pieces')).toHaveCount(0);
	await expect(page.getByRole('button', { name: /Log a print/ })).toHaveCount(0);
	expect(v.runs).toHaveLength(0);
	expect(ticked(v)).toEqual([]);

	// Make it a build: same plates, same pieces, still nothing printed.
	await page.getByTestId('make-build').click();
	await expect(page).toHaveURL(new RegExp(`/builds/${id}/setup\\?step=5`));
	v = await view(page, id);
	expect(v.build.kind).toBe('build');
	await page.goto(`/builds/${id}/files`);
	await page.waitForLoadState('networkidle');
	await expect(card(page, 1).getByTestId('plate-pieces')).toHaveText('0 of 4 pieces');
	await expect(card(page, 2).getByTestId('plate-pieces')).toHaveText('0 of 5 pieces');
	expect(v.plates.map((p) => [p.number, p.partPieces?.[SLUG]])).toEqual([
		[1, PIECES_1],
		[2, PIECES_2]
	]);
	expect(v.runs).toHaveLength(0);
	expect(ticked(v)).toEqual([]);
	expect(v.state[SLUG].status).toBe('To print');
	expect(v.state[SLUG].printingComps ?? null).toBeNull();

	// Tracking works on the new build: plate 1's log ticks plate 1's pieces and no others.
	await keepPrintedVisible(page, id);
	await page.goto(`/builds/${id}/print`);
	await page.waitForLoadState('networkidle');
	await setGroupBy(page, 'plate');
	const harness = (n: number) => plateBlock(page, n).locator(`[data-id="${SLUG}"][data-s]`);
	await expect(harness(1).getByTestId('part-pieces')).toHaveText('0 of 4 pieces');
	await expect(harness(2).getByTestId('part-pieces')).toHaveText('0 of 5 pieces');
	const run = await write(page, 'post', `/api/builds/${id}/runs`, {
		plateNumber: 1,
		date: new Date().toISOString().slice(0, 10),
		result: 'Success',
		grams: 120,
		hours: 4
	});
	expect(run.ok(), await run.text()).toBe(true);
	await page.reload();
	await page.waitForLoadState('networkidle');
	await expect(harness(1).getByTestId('part-pieces')).toHaveText('4 of 4 pieces');
	await expect(harness(2).getByTestId('part-pieces')).toHaveText('0 of 5 pieces');
	await expect(row(page, SLUG).first()).toBeVisible();
	v = await view(page, id);
	expect(ticked(v)).toEqual(PIECES_1);
	expect(v.state[SLUG].status).not.toBe('Printed');
});

test('a draft refuses every write that logs a print or ticks a piece, and nothing changes', async ({
	page
}) => {
	test.setTimeout(180_000);
	const id = await newDraft(page, 'dprefuse');
	await applyHarnessFile(page, id);
	const before = await view(page, id);
	expect(before.build.kind).toBe('draft');

	const refused: [string, Promise<{ status(): number; text(): Promise<string> }>][] = [
		[
			'a whole-plate run',
			write(page, 'post', `/api/builds/${id}/runs`, {
				plateNumber: 1,
				date: '2026-11-03',
				result: 'Success'
			})
		],
		[
			'a run of some pieces',
			write(page, 'post', `/api/builds/${id}/runs`, {
				plateNumber: 1,
				partSlug: SLUG,
				comps: [0, 1],
				date: '2026-11-03',
				result: 'Success'
			})
		],
		[
			'a piece start on the printer',
			write(page, 'post', `/api/builds/${id}/printing`, {
				action: 'start',
				slugs: [SLUG],
				comps: [0, 1]
			})
		],
		[
			'a piece ticked by hand',
			write(page, 'patch', `/api/builds/${id}/parts/${SLUG}`, { comp: { index: 0, on: true } })
		],
		[
			'a part marked Printed',
			write(page, 'post', `/api/builds/${id}/parts/${SLUG}/status`, { status: 'Printed' })
		],
		[
			'a new piece assignment',
			write(page, 'post', `/api/builds/${id}/plates/pieces`, {
				slug: SLUG,
				assignment: { 1: PIECES_2, 2: PIECES_1 }
			})
		]
	];
	for (const [what, res] of refused) {
		const r = await res;
		expect(r.status(), `${what}: ${await r.text()}`).toBe(400);
	}

	// The draft is exactly what it was.
	const after = await view(page, id);
	expect(after.runs).toHaveLength(0);
	expect(ticked(after)).toEqual([]);
	expect(after.state[SLUG]).toEqual(before.state[SLUG]);
	expect(after.plates.map((p) => p.partPieces)).toEqual(before.plates.map((p) => p.partPieces));
});

test('a plate set to print several times in a draft keeps that count when it becomes a build', async ({
	page
}) => {
	test.setTimeout(180_000);
	const id = await newDraft(page, 'dpruns');
	await page.goto(`/builds/${id}/files`);
	await page.waitForLoadState('networkidle');
	await page.getByTestId('plate-layout').selectOption({ label: TUNED_LAYOUT });
	await expect(page.getByTestId('layout-name')).toContainText("MakeGood's");

	// Connectors (7 pieces) is on plate 12 with two other parts. Allowed in a draft: the number of
	// prints decides what the draft would print.
	const connectors = (await view(page, id)).plates.find((p) => p.parts.includes('connectors'))!;
	const set = await write(page, 'patch', `/api/builds/${id}/plates/${connectors.number}`, {
		runs: 3
	});
	expect(set.ok(), await set.text()).toBe(true);
	expect((await view(page, id)).plates.find((p) => p.number === connectors.number)!.runs).toBe(3);

	await page.getByTestId('make-build').click();
	await expect(page).toHaveURL(new RegExp(`/builds/${id}/setup\\?step=5`));
	await keepPrintedVisible(page, id);
	await page.goto(`/builds/${id}/print`);
	await page.waitForLoadState('networkidle');
	await setGroupBy(page, 'plate');
	const head = plateBlock(page, connectors.number);
	await expect(head.getByTestId('plate-runs')).toHaveText('Print 3 times · 0 of 3 done');
	await expect(row(page, 'connectors').getByTestId('part-pieces')).toHaveText('0/7 pieces');

	// The first print of the build ticks the part's first share.
	const run = await write(page, 'post', `/api/builds/${id}/runs`, {
		plateNumber: connectors.number,
		date: new Date().toISOString().slice(0, 10),
		result: 'Success',
		grams: 10,
		hours: 1
	});
	expect(run.ok(), await run.text()).toBe(true);
	await page.reload();
	await page.waitForLoadState('networkidle');
	await expect(head.getByTestId('plate-runs')).toHaveText('Print 3 times · 1 of 3 done');
	await expect(row(page, 'connectors').getByTestId('part-pieces')).toHaveText('2/7 pieces');
});
