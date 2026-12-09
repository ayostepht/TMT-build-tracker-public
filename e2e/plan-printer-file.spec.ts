import { expect, newClientContext, test } from './fixtures';
import { invite, joinViaInvite, ownerWithBuild, uniqueEmail } from './helpers';
import { makeProjectThreeMf } from '../src/lib/server/threemf/fixtures';
import type { Page } from '@playwright/test';

// Print planner, Phase 2: times for another printer. An upload "for printer B" adds figures only (plates
// unchanged), a typed per-printer time works without a file, a viewer cannot, a foreign printer is a 404.
// Files are generated here (no MakeGood or personal data); every test makes its own user and workspace.

const HANDLE = [{ name: '3DTMT A1 HANDLE LEFT REV A.STEP' }];
const WING = [{ name: '3DTMT C1 WING LEFT REV B.step' }];

const base = {
	sliced: true,
	app: 'ElegooSlicer-1.0.0',
	printerModel: 'Elegoo Centauri Carbon',
	printerSettingsId: 'Elegoo Centauri Carbon 0.4 nozzle',
	filamentTypes: ['PETG']
};
/** The build's own plates, from the first printer's slice: 1 = handle, 2 = wing. */
const ownFile = () =>
	Buffer.from(
		makeProjectThreeMf({
			...base,
			plates: [
				{ name: 'HANDLE', prediction: 7200, weight: 60, filaments: { 1: 60 }, objects: HANDLE },
				{ name: 'WING', prediction: 3600, weight: 40, filaments: { 1: 40 }, objects: WING }
			]
		})
	);
/** The same plates sliced for another printer: numbered the other way round, plus one plate that is not ours. */
const otherFile = () =>
	Buffer.from(
		makeProjectThreeMf({
			...base,
			printerModel: 'Bambu Lab P1S',
			printerSettingsId: 'Bambu Lab P1S 0.4 nozzle',
			plates: [
				{ name: 'WING', prediction: 3000, weight: 38, filaments: { 1: 38 }, objects: WING },
				{ name: 'HANDLE', prediction: 33840, weight: 58, filaments: { 1: 58 }, objects: HANDLE },
				{
					name: 'GADGET',
					prediction: 600,
					weight: 5,
					filaments: { 1: 5 },
					objects: [{ name: 'Mystery gadget' }]
				}
			]
		})
	);

const settled = (page: Page) => page.waitForLoadState('networkidle');

async function addPrinter(page: Page, buildId: string, name: string, catalogId: string | null) {
	const org = (
		(await (await page.request.get(`/api/builds/${buildId}/printer-jobs`)).json()) as {
			organizationId: string;
		}
	).organizationId;
	const r = await page.request.post('/api/printers', {
		data: { organizationId: org, name, kind: 'manual', catalogId },
		headers: { origin: new URL(page.url()).origin }
	});
	expect(r.ok()).toBe(true);
	return ((await r.json()) as { printer: { id: string } }).printer.id;
}

/** Make plates 1 (handle) and 2 (wing) through the API, like "Use these plates" with the defaults. */
async function seedPlates(page: Page, buildId: string) {
	const origin = new URL(page.url()).origin;
	const up = await page.request.post(`/api/builds/${buildId}/plates/upload?name=mine.3mf`, {
		data: ownFile(),
		headers: { origin, 'content-type': 'application/octet-stream' }
	});
	expect(up.ok()).toBe(true);
	const j = (await up.json()) as {
		uploadId: string;
		suggestions: { mapping: Record<string, string | null>; filamentMap: Record<string, string> };
	};
	const r = await page.request.post(`/api/builds/${buildId}/plates/upload/${j.uploadId}/apply`, {
		data: {
			mapping: j.suggestions.mapping,
			filamentMap: j.suggestions.filamentMap,
			partPieces: {}
		},
		headers: { origin }
	});
	expect(r.ok()).toBe(true);
}

const plateNumbers = async (page: Page, buildId: string) => {
	const v = (await (await page.request.get(`/api/builds/${buildId}/view`)).json()) as {
		plates?: { number: number; parts: string[]; estSeconds: number | null }[];
		view?: { plates: { number: number; parts: string[]; estSeconds: number | null }[] };
	};
	return (v.plates ?? v.view?.plates ?? []).map((p) => [p.number, p.parts.join(','), p.estSeconds]);
};

async function setup(page: Page, label: string) {
	await page.setViewportSize({ width: 390, height: 844 });
	const { buildId, chapterUrl } = await ownerWithBuild(page, label);
	const stamp = Date.now().toString(36);
	const garage = `Garage Centauri ${stamp}`;
	const shop = `Shop Centauri ${stamp}`;
	const p1s = `P1S ${stamp}`;
	const idGarage = await addPrinter(page, buildId, garage, 'elegoo-centauri-carbon');
	const idShop = await addPrinter(page, buildId, shop, 'elegoo-centauri-carbon');
	const idP1s = await addPrinter(page, buildId, p1s, 'bambu-lab-p1s');
	await seedPlates(page, buildId);
	return { buildId, chapterUrl, garage, shop, p1s, idGarage, idShop, idP1s };
}

test('a file sliced for another printer adds times only; unmatched plates are ignored', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, p1s, idP1s, shop, idGarage, idShop } = await setup(page, 'ppf-up');
	await page.goto(`/builds/${buildId}/files`);
	await settled(page);
	const cards = page.locator('section.plate-card');
	await expect(cards).toHaveCount(2);
	const before = await plateNumbers(page, buildId);

	const dlg = page.getByRole('dialog', { name: 'Use my own sliced file' });
	await page.getByTestId('use-own-sliced').click();
	await dlg.getByTestId('3mf-file').setInputFiles({
		name: 'for-p1s.3mf',
		mimeType: 'model/3mf',
		buffer: otherFile()
	});
	await expect(dlg.getByText('What should this file do?')).toBeVisible();
	await dlg.getByTestId('outcome-printer').check();

	// The file names a Bambu P1S: that printer is offered first.
	const pick = dlg.getByTestId('printer-pick');
	await expect(pick).toHaveValue(idP1s);
	const lines = dlg.getByTestId('figure-line');
	await expect(lines).toHaveCount(3);
	await expect(lines.nth(0)).toContainText('File plate 1 → your Plate 2 (50 min)');
	await expect(lines.nth(1)).toContainText('File plate 2 → your Plate 1 (9 h 24 min)');
	await expect(lines.nth(2)).toContainText('File plate 3: not one of your plates (ignored)');
	// The P1S has no sibling of the same model; a Centauri has one.
	await expect(dlg.getByTestId('also-same-model')).toHaveCount(0);
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth
	);
	expect(overflow).toBeLessThanOrEqual(0);

	await dlg.getByTestId('apply-upload').click();
	await expect(
		page.getByRole('status').filter({ hasText: `Times for ${p1s} added from for-p1s.3mf` })
	).toBeVisible();
	await expect(
		page.getByRole('status').filter({ hasText: '1 not one of your plates (ignored)' })
	).toBeVisible();

	// Plates did not change (count, numbers, parts, times); the figures are on them.
	await expect(cards).toHaveCount(2);
	expect(await plateNumbers(page, buildId)).toEqual(before);
	const plate1 = page.locator('#plate-1');
	await plate1.getByText('Per printer').click();
	const row = plate1.locator(`[data-testid="per-printer-row"][data-printer="${idP1s}"]`);
	await expect(row.locator('input')).toHaveValue('9h 24m');
	await expect(row.getByTestId('per-printer-source')).toContainText('from for-p1s.3mf');

	// A second file for a Centauri, also used for the other Centauri of the same model.
	await page.getByTestId('use-own-sliced').click();
	await dlg.getByTestId('3mf-file').setInputFiles({
		name: 'for-centauri.3mf',
		mimeType: 'model/3mf',
		buffer: ownFile()
	});
	await dlg.getByTestId('outcome-printer').check();
	await dlg.getByTestId('printer-pick').selectOption(idGarage);
	await dlg.getByTestId('also-same-model').check();
	await expect(
		dlg.getByText(`Also use for other Centauri Carbon printers (${shop})`)
	).toBeVisible();
	await dlg.getByTestId('apply-upload').click();
	await expect(page.getByRole('status').filter({ hasText: `and ${shop} added` })).toBeVisible();
	expect(await plateNumbers(page, buildId)).toEqual(before);
	const view = (await (await page.request.get(`/api/builds/${buildId}/view`)).json()) as {
		view?: {
			plates: { number: number; printerFigures?: Record<string, { estSeconds: number }> }[];
		};
		plates?: { number: number; printerFigures?: Record<string, { estSeconds: number }> }[];
	};
	const figs = (view.plates ?? view.view!.plates).find((p) => p.number === 1)!.printerFigures!;
	expect(figs[idGarage].estSeconds).toBe(7200);
	expect(figs[idShop].estSeconds).toBe(7200);
	expect(figs[idP1s].estSeconds).toBe(33840);

	// Plate 1 now has three printers' times: the compact line lists them (and wraps on a phone).
	await page.reload();
	await settled(page);
	const line = page.locator('#plate-1').getByTestId('plate-figure-line');
	await expect(line).toContainText('2 h on');
	await expect(line).toContainText(`9 h 24 min on ${p1s}`);
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth
		)
	).toBeLessThanOrEqual(0);
});

test('a typed time per printer shows on the plate and the Print tab; clearing removes it', async ({
	page
}) => {
	test.setTimeout(120_000);
	const { buildId, garage, p1s, idGarage, idP1s } = await setup(page, 'ppf-typed');
	await page.goto(`/builds/${buildId}/files`);
	await settled(page);
	const plate1 = page.locator('#plate-1');
	await plate1.getByText('Per printer').click();
	const typeFor = async (id: string, text: string) => {
		const input = plate1.locator(`[data-testid="per-printer-row"][data-printer="${id}"] input`);
		await input.fill(text);
		await input.press('Enter');
	};
	await typeFor(idGarage, '2h 30m');
	await typeFor(idP1s, '1h 45m');
	await expect(plate1.getByTestId('plate-figure-line')).toContainText(`2 h 30 min on ${garage}`);
	await expect(plate1.getByTestId('plate-figure-line')).toContainText(`1 h 45 min on ${p1s}`);
	await expect(
		plate1.locator(`[data-printer="${idP1s}"]`).getByTestId('per-printer-source')
	).toHaveText('typed');

	// The Print tab's plate heading carries the same line.
	await page.goto(`/builds/${buildId}/print`);
	await settled(page);
	const by = page.getByLabel('Group by');
	if (await by.isVisible()) await by.selectOption('plate');
	await expect(page.locator('#plate-1').getByTestId('plate-figure-line')).toContainText(
		`1 h 45 min on ${p1s}`
	);

	// Clearing one leaves a single figure: no line any more.
	await page.goto(`/builds/${buildId}/files`);
	await settled(page);
	await page.locator('#plate-1').getByText('Per printer').click();
	const input = page
		.locator('#plate-1')
		.locator(`[data-testid="per-printer-row"][data-printer="${idP1s}"] input`);
	await input.fill('');
	await input.press('Enter');
	await expect(page.locator('#plate-1').getByTestId('plate-figure-line')).toHaveCount(0);
});

test('a viewer cannot type a time or upload for a printer; a foreign printer is not found', async ({
	page,
	browser
}) => {
	test.setTimeout(150_000);
	const { buildId, chapterUrl, idGarage } = await setup(page, 'ppf-perm');
	const origin = new URL(page.url()).origin;

	const other = await newClientContext(browser);
	const op = await other.newPage();
	let foreignId: string;
	try {
		const ob = await ownerWithBuild(op, 'ppf-foreign');
		foreignId = await addPrinter(op, ob.buildId, 'Foreign printer', null);
	} finally {
		await other.close();
	}
	const put = (p: Page, printerId: string, o: string) =>
		p.request.put(`/api/builds/${buildId}/plates/1/printer-time`, {
			data: { printerId, seconds: 600 },
			headers: { origin: o }
		});
	expect((await put(page, foreignId, origin)).status()).toBe(404);

	// An upload for a foreign printer is a 404 too, and leaves the upload pending.
	const up = await page.request.post(`/api/builds/${buildId}/plates/upload?name=x.3mf`, {
		data: otherFile(),
		headers: { origin, 'content-type': 'application/octet-stream' }
	});
	const j = (await up.json()) as {
		uploadId: string;
		suggestions: { mapping: Record<string, string | null> };
	};
	const apply = (p: Page, printerId: string | undefined, o: string) =>
		p.request.post(`/api/builds/${buildId}/plates/upload/${j.uploadId}/apply`, {
			data: { mapping: j.suggestions.mapping, filamentMap: {}, mode: 'printer', printerId },
			headers: { origin: o }
		});
	expect((await apply(page, foreignId, origin)).status()).toBe(404);
	expect((await apply(page, undefined, origin)).status()).toBe(400);

	await page.goto(chapterUrl);
	const email = uniqueEmail('ppf-viewer');
	const link = await invite(page, email, 'viewer');
	const v = await joinViaInvite(browser, link, 'Vera Viewer', email);
	try {
		const vo = new URL(v.page.url()).origin;
		expect((await put(v.page, idGarage, vo)).status()).toBe(403);
		expect((await apply(v.page, idGarage, vo)).status()).toBe(403);
		await v.page.goto(`/builds/${buildId}/files`);
		await settled(v.page);
		await expect(v.page.getByTestId('per-printer-times')).toHaveCount(0);
	} finally {
		await v.context.close();
	}
	// the owner's apply still works: the refusals changed nothing
	expect((await apply(page, idGarage, origin)).ok()).toBe(true);
});
