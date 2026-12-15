import { expect, test } from './fixtures';
import { ownerWithBuild } from './helpers';
import { resolvePalette } from '../src/lib/domain/palettes.ts';
import { swatches as serverSwatches } from '../src/lib/server/filaments/index.ts';

/** Open the Palettes tab. */
async function openPalettes(page: import('@playwright/test').Page) {
	await page.getByRole('tab', { name: 'Palettes' }).click();
	await expect(page.getByTestId('palettes-drawer')).toBeVisible();
}

/** The panel sticky Apply / Cancel bar. */
const bar = (page: import('@playwright/test').Page) => page.getByTestId('palette-bar');

/** Open the collapsed "Ready-made palettes" disclosure (no-op when already open). */
async function openReadyMade(page: import('@playwright/test').Page) {
	const list = page.getByRole('group', { name: 'Ready-made palettes' });
	if (!(await list.isVisible()))
		await page.getByTestId('readymade-toggle').locator('summary').click();
	await expect(list).toBeVisible();
	return list;
}

/** Open the collapsed "Build from your colors" disclosure and return the generator. */
async function openGenerator(page: import('@playwright/test').Page) {
	const gen = page.getByTestId('generator');
	if (!(await gen.isVisible()))
		await page.getByTestId('generator-toggle').locator('summary').click();
	await expect(gen).toBeVisible();
	return gen;
}

test('apply a pre-made palette: matched filaments show on Overview, Undo restores', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'palette');
	await page.goto(`/builds/${buildId}/design`);
	await page.waitForLoadState('networkidle');
	await page.getByRole('tab', { name: 'Colors' }).click();
	const original = await page
		.locator('li.slot[data-role="primary"]')
		.innerText()
		.then((t) => t.replace(/\s+/g, ' ').trim());

	await openPalettes(page);
	await openReadyMade(page);
	const card = page.locator('[data-palette="fire-truck"]');
	await expect(card).toBeVisible();
	const names = await card.locator('.nm').allInnerTexts();
	expect(names).toHaveLength(4);
	expect(names.every((n) => n !== 'No match')).toBe(true);

	// Preview recolors without saving.
	await card.click();
	await expect(card).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByTestId('preview-banner')).toContainText('Fire Truck');
	await expect(bar(page)).toContainText('Fire Truck');
	// Cancel reverts the preview; clicking the card again previews it.
	await bar(page).getByRole('button', { name: 'Cancel' }).click();
	await expect(page.getByTestId('preview-banner')).toHaveCount(0);
	await expect(card).toHaveAttribute('aria-pressed', 'false');
	await card.click();
	await expect(page.getByTestId('preview-banner')).toContainText('Fire Truck');
	// Leaving the tab drops the preview.
	await page.getByRole('tab', { name: 'Colors' }).click();
	await expect(page.getByTestId('preview-banner')).toHaveCount(0);
	await page.reload();
	await expect(page.locator('li.slot[data-role="primary"]')).toContainText(original);

	// Apply saves all four slots.
	await openPalettes(page);
	await openReadyMade(page);
	await page.locator('[data-palette="fire-truck"]').click();
	await bar(page).getByRole('button', { name: 'Apply' }).click();
	await expect(page.getByText('Applied Fire Truck')).toBeVisible();
	await page.goto(`/builds/${buildId}`);
	const filament = page.getByRole('region', { name: 'Filament' });
	for (const n of names) await expect(filament).toContainText(n);

	// Undo puts the old filaments back.
	await page.goto(`/builds/${buildId}/design`);
	await openPalettes(page);
	await openReadyMade(page);
	await page.locator('[data-palette="camo"]').click();
	await bar(page).getByRole('button', { name: 'Apply' }).click();
	await page.getByRole('button', { name: 'Undo' }).click();
	await page.getByRole('tab', { name: 'Colors' }).click();
	await expect(page.locator('li.slot[data-role="primary"]')).toContainText(names[0]);
});

test('re-applying a palette resets moved parts, keeps locked ones, and Undo restores all', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'reapply');
	// Wing Left sits on a non-default slot; Seat Center sits on Accent and gets locked below.
	const r = await page.request.patch(`/api/builds/${buildId}/design`, {
		data: { partRoles: { 'wing-left': 'primary', 'seat-center': 'accent' } }
	});
	expect(r.ok()).toBe(true);
	await page.goto(`/builds/${buildId}/design`);
	await page.waitForLoadState('networkidle');
	const partRow = (slug: string) => page.locator(`[data-testid="part-row"][data-slug="${slug}"]`);
	const slots = page.locator('li.slot');
	await page.getByRole('tab', { name: 'Colors' }).click();
	await expect(slots).toHaveCount(4);

	await page.getByRole('tab', { name: 'Parts' }).click();
	await expect(partRow('wing-left')).toContainText('Primary');
	await partRow('seat-center').click();
	await page.getByTestId('part-lock').click();
	await expect(page.getByTestId('part-lock')).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByTestId('design-announce')).toContainText('part color locked');
	await page.getByRole('button', { name: 'Close part details' }).click();
	await expect(partRow('seat-center').getByTestId('part-row-locked')).toBeVisible();

	await openPalettes(page);
	await openReadyMade(page);
	await page.locator('[data-palette="fire-truck"]').click();
	await expect(page.getByTestId('palette-reset-note')).toContainText(/Resets 1 part change/);
	await expect(page.getByTestId('palette-reset-note')).toContainText('1 locked kept');
	await bar(page).getByRole('button', { name: 'Apply' }).click();
	await expect(bar(page)).toHaveCount(0);

	// The moved part is back on its kit slot; the locked one keeps its filament on an added slot.
	await page.getByRole('tab', { name: 'Parts' }).click();
	await expect(partRow('wing-left')).toContainText('Accent');
	await expect(partRow('wing-left')).not.toContainText('Primary');
	await expect(partRow('seat-center').getByTestId('part-row-locked')).toBeVisible();
	await page.getByRole('tab', { name: 'Colors' }).click();
	await expect(slots).toHaveCount(5);

	// Undo restores the part, the filaments and the slot count.
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(slots).toHaveCount(4);
	await page.getByRole('tab', { name: 'Parts' }).click();
	await expect(partRow('wing-left')).toContainText('Primary');
	await expect(partRow('seat-center')).toContainText('Accent');
	await expect(partRow('seat-center').getByTestId('part-row-locked')).toBeVisible();
});

const PINK = '#ec407a';
const PURPLE = '#8e24aa';
const real = { petg: serverSwatches('petg'), tpu: serverSwatches('tpu') };

test('Lock part color locks only the tapped part, even with Both sides on', async ({ page }) => {
	const { buildId } = await ownerWithBuild(page, 'lock-one');
	// Wing Left and Wing Right share a symmetry group but sit on different slots.
	const r = await page.request.patch(`/api/builds/${buildId}/design`, {
		data: { partRoles: { 'wing-left': 'primary', 'wing-right': 'accent' } }
	});
	expect(r.ok()).toBe(true);
	await page.goto(`/builds/${buildId}/design`);
	await page.waitForLoadState('networkidle');
	const partRow = (slug: string) => page.locator(`[data-testid="part-row"][data-slug="${slug}"]`);
	await page.getByRole('tab', { name: 'Parts' }).click();
	await partRow('wing-left').click();
	await expect(page.getByTestId('part-lock')).toContainText('Lock part color');
	await page.getByTestId('part-lock').click();
	await expect(page.getByTestId('part-lock')).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByTestId('design-announce')).toContainText('Wing Left part color locked');
	await page.getByRole('button', { name: 'Close part details' }).click();
	await expect(partRow('wing-left').getByTestId('part-row-locked')).toBeVisible();
	await expect(partRow('wing-right').getByTestId('part-row-locked')).toHaveCount(0);

	// A palette adds at most one slot, and its name differs from the kit slot's.
	await openPalettes(page);
	await openReadyMade(page);
	await page.locator('[data-palette="fire-truck"]').click();
	await expect(page.getByTestId('palette-reset-note')).toContainText('1 locked kept');
	await bar(page).getByRole('button', { name: 'Apply' }).click();
	await expect(bar(page)).toHaveCount(0);
	await page.getByRole('tab', { name: 'Colors' }).click();
	await expect(page.locator('li.slot')).toHaveCount(5);
	await page.getByRole('tab', { name: 'Parts' }).click();
	await expect(partRow('wing-right').getByTestId('part-row-locked')).toHaveCount(0);
	await expect(partRow('wing-left')).toContainText('· added');
	await expect(page.locator('.pchip', { hasText: '· added' })).toHaveCount(1);
});

test('lock pink and purple, pick from auto-filled variations, preview, apply and undo', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'generate');
	await page.goto(`/builds/${buildId}/design`);
	await openPalettes(page);
	await expect(page.getByTestId('generator')).toBeHidden(); // collapsed by default
	const gen = await openGenerator(page);

	// Primary starts locked to the build's current primary; clear it, then quick swatches fill Primary, Accent.
	const tile = (slot: string) => gen.locator(`.ptile[data-slot="${slot}"]`);
	await expect(tile('primary')).toHaveClass(/locked/);
	await expect(tile('accent')).not.toHaveClass(/locked/);
	await gen.getByRole('button', { name: 'Clear Primary PETG (back to Auto)' }).click();
	await expect(tile('primary')).not.toHaveClass(/locked/);
	await gen.getByRole('button', { name: `Color ${PINK}` }).click();
	await gen.getByRole('button', { name: `Color ${PURPLE}` }).click();
	await expect(tile('primary')).toContainText(PINK);
	await expect(tile('accent')).toContainText(PURPLE);
	await expect(tile('soft')).toContainText('Auto');

	const cards = page.getByTestId('variations').locator('[data-variation]');
	await expect.poll(() => cards.count()).toBeGreaterThanOrEqual(4);
	// Every card keeps the filaments nearest to the two chosen colors, and marks them as yours.
	const want = resolvePalette(
		{ primary: PINK, accent: PURPLE, soft: '#888888', tire: '#222222' },
		real
	);
	const n = await cards.count();
	for (let i = 0; i < n; i++) {
		const names = await cards.nth(i).locator('.nm').allInnerTexts();
		expect(names[0]).toBe(want.primary!.name);
		expect(names[1]).toBe(want.accent!.name);
		await expect(cards.nth(i).getByTestId('yours-primary')).toHaveCount(1);
		await expect(cards.nth(i).getByTestId('yours-accent')).toHaveCount(1);
		await expect(cards.nth(i).getByTestId('yours-soft')).toHaveCount(0);
	}
	// The auto-filled soft/tire differ between variations.
	const softs = new Set<string>();
	for (let i = 0; i < n; i++) softs.add((await cards.nth(i).locator('.nm').allInnerTexts())[2]);
	expect(softs.size).toBeGreaterThan(1);

	// More variations appends the next set.
	await page.getByRole('button', { name: 'More variations' }).click();
	await expect.poll(() => cards.count()).toBeGreaterThan(n);

	// Preview one: the 3D preview label shows, and it follows the locked colors.
	// The first card: it survives locking another slot (a later card can become a duplicate and vanish).
	const second = cards.nth(0);
	await second.click();
	const banner = page.getByTestId('preview-banner');
	await expect(banner).toContainText(PINK);
	await expect(bar(page)).toContainText(PINK);
	const hexes = () => banner.getAttribute('data-hexes');
	const before = await hexes();
	await gen.getByRole('button', { name: `Color #e53935` }).click(); // fills the next Auto slot, Primary TPU
	await expect(tile('soft')).toContainText('#e53935');
	await expect.poll(hexes).not.toBe(before);
	await gen.getByRole('button', { name: /^Clear Primary TPU/ }).click();
	await expect(tile('soft')).toContainText('Auto');
	await bar(page).getByRole('button', { name: 'Cancel' }).click();
	await expect(banner).toHaveCount(0);

	// A theme filter shows that theme only; "All themes" brings the mix back.
	await gen.getByRole('button', { name: 'Triadic', exact: true }).click();
	await expect.poll(() => cards.count()).toBeGreaterThanOrEqual(3);
	for (const t of await cards.locator('.pname b').allInnerTexts()) expect(t).toMatch(/^Triadic/);
	await gen.getByRole('button', { name: 'All themes' }).click();

	// Apply the third variation: the build's primary and accent filaments change.
	const third = cards.nth(2);
	const applied = await third.locator('.nm').allInnerTexts();
	await third.click();
	await bar(page).getByRole('button', { name: 'Apply' }).click();
	await expect(page.getByText(/^Applied /)).toBeVisible();
	await page.getByRole('tab', { name: 'Colors' }).click();
	await expect(page.locator('li.slot[data-role="primary"]')).toContainText(applied[0]);
	await expect(page.locator('li.slot[data-role="accent"]')).toContainText(applied[1]);
	await page.goto(`/builds/${buildId}`);
	const filament = page.getByRole('region', { name: 'Filament' });
	for (const nm of applied) await expect(filament).toContainText(nm);

	// Undo restores the original primary.
	await page.goto(`/builds/${buildId}/design`);
	await openPalettes(page);
	await openGenerator(page);
	await page.getByTestId('variations').locator('[data-variation]').first().click();
	await bar(page).getByRole('button', { name: 'Apply' }).click();
	await page.getByRole('button', { name: 'Undo' }).click();
	await page.getByRole('tab', { name: 'Colors' }).click();
	await expect(page.locator('li.slot[data-role="primary"]')).toContainText(applied[0]);
});

test('slot tiles: select a slot for the next color, use current, clear back to Auto', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'tiles');
	await page.goto(`/builds/${buildId}/design`);
	await openPalettes(page);
	const gen = await openGenerator(page);
	const tile = (slot: string) => gen.locator(`.ptile[data-slot="${slot}"]`);
	await expect(tile('primary')).toHaveClass(/locked/);

	// Selecting Accent TPU sends the next quick color there instead of the first Auto slot.
	const tires = tile('tire').getByRole('button', { pressed: false }).first();
	await tires.click();
	await expect(tile('tire').locator('.tsel')).toHaveAttribute('aria-pressed', 'true');
	await gen.getByRole('button', { name: 'Color #212121' }).click();
	await expect(tile('tire')).toContainText('#212121');
	await expect(tile('accent')).toContainText('Auto');

	// Use current locks the accent to the build's current accent filament color.
	await tile('accent')
		.getByRole('button', { name: /^Use current/ })
		.click();
	await expect(tile('accent')).toHaveClass(/locked/);
	await expect(tile('accent').locator('.hexin')).toHaveValue(/^#[0-9a-f]{6}$/);

	// Clearing returns the slot to Auto and variations stay available.
	await tile('accent')
		.getByRole('button', { name: /^Clear Accent/ })
		.click();
	await expect(tile('accent')).not.toHaveClass(/locked/);
	await expect(tile('accent')).toContainText('Auto');
	await expect(tile('accent').locator('.hexin')).toHaveValue('');
	await expect(page.getByTestId('variations').locator('[data-variation]')).toHaveCount(6);
	await expect(page.getByTestId('yours-accent')).toHaveCount(0);
});

/** Tick brands in the compact "Prefer brand" multi-select (closes it again). */
async function preferBrands(page: import('@playwright/test').Page, brands: string[]) {
	const box = page.getByTestId('brand-pref');
	await box.locator('summary').click();
	for (const b of brands) await box.getByRole('checkbox', { name: b, exact: true }).check();
	await box.locator('summary').click();
}

test('several preferred brands can be chosen and are remembered', async ({ page }) => {
	const { buildId } = await ownerWithBuild(page, 'multibrand');
	await page.goto(`/builds/${buildId}/design`);
	await openPalettes(page);
	const box = page.getByTestId('brand-pref');
	await expect(box.locator('summary')).toContainText('Any brand');
	await preferBrands(page, ['Overture', 'Sunlu']);
	await expect(box.locator('summary')).toContainText('Overture +1');
	await page.reload();
	await openPalettes(page);
	await expect(box.locator('summary')).toContainText('Overture +1');
	await box.locator('summary').click();
	await expect(box.getByRole('checkbox', { name: 'Sunlu', exact: true })).toBeChecked();
	await box.getByRole('button', { name: 'Any brand' }).click();
	await expect(box.locator('summary')).toContainText('Any brand');
});

test('the old single preferred brand is migrated', async ({ page }) => {
	const { buildId } = await ownerWithBuild(page, 'migrate');
	await page.addInitScript(() => {
		if (!localStorage.getItem('tmt.preferredBrands.v2'))
			localStorage.setItem('tmt.preferredBrand.v1', 'Polymaker');
	});
	await page.goto(`/builds/${buildId}/design`);
	await openPalettes(page);
	await expect(page.getByTestId('brand-pref').locator('summary')).toContainText('Polymaker');
});

test('a previewed ready-made palette follows the preferred brand', async ({ page }) => {
	const { buildId } = await ownerWithBuild(page, 'brandfollow');
	await page.goto(`/builds/${buildId}/design`);
	await openPalettes(page);
	await openReadyMade(page);
	// (Ocean: a palette whose matches change with Overture preferred in the bundled catalog.)
	const card = page.locator('[data-palette="ocean"]');
	await card.click();
	const banner = page.getByTestId('preview-banner');
	await expect(banner).toContainText('Ocean');
	const before = await banner.getAttribute('data-hexes');
	await preferBrands(page, ['Overture']);
	await expect.poll(() => banner.getAttribute('data-hexes')).not.toBe(before);
});

test('a relaxed match explains itself under the swatch', async ({ page }) => {
	const { buildId } = await ownerWithBuild(page, 'relaxed');
	await page.goto(`/builds/${buildId}/design`);
	await openPalettes(page);
	await openReadyMade(page);
	// With Overture preferred, Columbus Blues has no close Overture soft TPU and falls back to another brand.
	await preferBrands(page, ['Overture']);
	const card = page.locator('[data-palette="columbus-blues"]');
	const note = card.getByTestId('relaxed-note');
	await expect(note).toHaveCount(1);
	await expect(note).toContainText(/No close (standard filament|Overture match)/);
	await expect(note).toContainText('Overture');
	// The note sits outside the filament name so the name stays clean.
	await expect(card.locator('.nm', { hasText: 'No close standard' })).toHaveCount(0);
	// Exact matches carry no note: not every ready-made card has one.
	const all = page.locator('[data-palette]');
	const withNote = page.locator('[data-palette]:has([data-testid="relaxed-note"])');
	expect(await withNote.count()).toBeLessThan(await all.count());
});

test('palette cards are one tab stop with arrow-key navigation and aria-pressed', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'a11y');
	await page.goto(`/builds/${buildId}/design`);
	await openPalettes(page);
	await openReadyMade(page);
	const cards = page.locator('[data-palette]');
	await expect(cards.first()).toBeVisible();
	await expect(page.locator('[data-palette][tabindex="0"]')).toHaveCount(1);
	await cards.first().focus();
	await page.keyboard.press('ArrowRight');
	await expect(cards.nth(1)).toBeFocused();
	await expect(cards.nth(1)).toHaveAttribute('tabindex', '0');
	await page.keyboard.press('Enter');
	await expect(cards.nth(1)).toHaveAttribute('aria-pressed', 'true');
	await expect(cards.first()).toHaveAttribute('aria-pressed', 'false');
	// Escape cancels the preview.
	await page.keyboard.press('Escape');
	await expect(page.getByTestId('palette-bar')).toHaveCount(0);
});

test('both palette sections start collapsed', async ({ page }) => {
	const { buildId } = await ownerWithBuild(page, 'collapsed');
	await page.goto(`/builds/${buildId}/design`);
	await openPalettes(page);
	for (const id of ['readymade-toggle', 'generator-toggle']) {
		await expect(page.getByTestId(id)).toBeVisible();
		await expect(page.getByTestId(id)).not.toHaveAttribute('open', /.*/);
	}
	await expect(page.locator('[data-palette]').first()).toBeHidden();
	await expect(page.getByTestId('generator')).toBeHidden();
	await page.getByTestId('readymade-toggle').locator('summary').click();
	await expect(page.locator('[data-palette]').first()).toBeVisible();
});

test('phone: the Apply / Cancel bar does not cover the last palette card', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 780 });
	const { buildId } = await ownerWithBuild(page, 'palbar');
	await page.goto(`/builds/${buildId}/design`);
	await page.waitForLoadState('networkidle');
	await openPalettes(page);
	const list = await openReadyMade(page);
	// The nav itself is zero-height; its fixed inner row is the visible bar.
	const tabBar = page.getByRole('navigation', { name: 'Build sections' }).locator(':scope > div');
	const rootPadding = () =>
		page.evaluate(() =>
			parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom || '0')
		);
	const barVar = () =>
		page.evaluate(() => document.documentElement.style.getPropertyValue('--palette-bar-h'));

	await list.locator('[data-palette]').first().click();
	await expect(bar(page)).toBeVisible();

	// The root's scroll padding covers the palette bar plus the bottom tab bar (the bar's height
	// arrives through a ResizeObserver, so poll).
	await expect
		.poll(async () => {
			const [padding, barBox, tabBox] = await Promise.all([
				rootPadding(),
				bar(page).boundingBox(),
				tabBar.boundingBox()
			]);
			return padding >= (barBox?.height ?? Infinity) + (tabBox?.height ?? Infinity);
		})
		.toBe(true);
	await expect.poll(barVar).not.toBe('');

	// The last card scrolled to the end of the viewport stops above the bar.
	await page.evaluate(() => window.scrollTo(0, 0));
	const last = list.locator('[data-palette]').last();
	await last.evaluate((el) => el.scrollIntoView({ block: 'end' }));
	await expect
		.poll(async () => {
			const [card, barBox] = await Promise.all([last.boundingBox(), bar(page).boundingBox()]);
			return card && barBox ? barBox.y - (card.y + card.height) : -Infinity;
		})
		.toBeGreaterThanOrEqual(0);

	// Cancel removes the variable; the padding falls back to the tab bar alone.
	await bar(page).getByRole('button', { name: 'Cancel' }).click();
	await expect(bar(page)).toHaveCount(0);
	await expect.poll(barVar).toBe('');
	const tabHeight = (await tabBar.boundingBox())?.height ?? Infinity;
	await expect.poll(rootPadding).toBeLessThan(tabHeight + 24);
});

const CLASH =
	'Accent PETG (TPU 95A) cannot take Seat Center: Seat Center needs PETG. Move it to another color first';

/** The build's filaments as the server holds them: key, name, material, hex. */
async function savedFilaments(page: import('@playwright/test').Page, buildId: string) {
	const v = await (await page.request.get(`/api/builds/${buildId}/view`)).json();
	return JSON.stringify(
		(v.filaments as { key: string; name: string; material: string; hex: string }[]).map((f) => [
			f.key,
			f.name,
			f.material,
			f.hex
		])
	);
}

test('a refused palette apply keeps the preview and the Apply bar and says why in the bar', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'palrefused');
	await page.goto(`/builds/${buildId}/design`);
	await page.waitForLoadState('networkidle');
	const before = await savedFilaments(page, buildId);
	await openPalettes(page);
	await openReadyMade(page);
	await page.locator('[data-palette="fire-truck"]').click();
	await expect(page.getByTestId('preview-banner')).toContainText('Fire Truck');
	// No small API setup makes the server refuse a ready-made palette (they keep each slot's material family),
	// so the refusal is the server's own 400 answer, served here.
	await page.route(`**/api/builds/${buildId}/design`, (route) =>
		route.request().method() === 'PATCH'
			? route.fulfill({
					status: 400,
					contentType: 'application/json',
					body: JSON.stringify({ error: CLASH })
				})
			: route.continue()
	);
	await bar(page).getByRole('button', { name: 'Apply' }).click();
	const err = bar(page).getByTestId('palette-error');
	await expect(err).toHaveText(CLASH);
	// Shown and announced once, in the bar: that element is the only alert and there is no page banner.
	await expect(err).toHaveAttribute('role', 'alert');
	await expect(page.getByRole('alert').filter({ hasText: CLASH })).toHaveCount(1);
	await expect(page.locator('.banner.bad')).toHaveCount(0);
	// Nothing was applied: the preview and the bar stay, no "Applied" toast, filaments as saved.
	await expect(bar(page).getByRole('button', { name: 'Apply' })).toBeVisible();
	await expect(page.getByTestId('preview-banner')).toContainText('Fire Truck');
	await expect(page.getByText('Applied Fire Truck')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0);
	expect(await savedFilaments(page, buildId)).toBe(before);
	// Cancel drops the sentence with the preview.
	await bar(page).getByRole('button', { name: 'Cancel' }).click();
	await expect(page.getByTestId('palette-error')).toHaveCount(0);
	await expect(bar(page)).toHaveCount(0);
});

test('an unrelated failed save on the Design tab shows an error toast first, then the page banner once the toast is dismissed', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'palbanner');
	await page.goto(`/builds/${buildId}/design`);
	await page.waitForLoadState('networkidle');
	await page.getByRole('tab', { name: 'Parts' }).click();
	// A part move saves through the design PATCH; the server's own 400 answer is served here.
	const SENTENCE = 'Only owners and editors can change the design.';
	await page.route(`**/api/builds/${buildId}/design`, (route) =>
		route.request().method() === 'PATCH'
			? route.fulfill({
					status: 400,
					contentType: 'application/json',
					body: JSON.stringify({ error: SENTENCE })
				})
			: route.continue()
	);
	await page.locator('[data-testid="part-row"][data-slug="wing-left"]').click();
	await page.getByTestId('part-sheet').locator('button[data-role="primary"]').click();
	const alerts = page.getByRole('alert').filter({ hasText: SENTENCE });
	// While the error toast shows the sentence it is the only alert: the sticky page banner stays hidden.
	const toast = page.getByTestId('toast-error');
	await expect(toast).toContainText(SENTENCE);
	await expect(toast).toHaveAttribute('role', 'alert');
	await expect(toast).toBeInViewport();
	await expect(page.getByTestId('build-error')).toHaveCount(0);
	await expect(alerts).toHaveCount(1);
	// Dismissing the toast hands the sentence to the page banner, still announced once.
	await toast.getByRole('button', { name: 'Dismiss' }).click();
	await expect(toast).toHaveCount(0);
	const banner = page.getByTestId('build-error');
	await expect(banner).toContainText(SENTENCE);
	await expect(banner).toHaveClass(/banner/);
	await expect(banner).toHaveAttribute('role', 'alert');
	await expect(alerts).toHaveCount(1);
});

test('a refused palette Undo says why in a toast, not again in the page banner', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'palundorefused');
	await page.goto(`/builds/${buildId}/design`);
	await page.waitForLoadState('networkidle');
	await openPalettes(page);
	await openReadyMade(page);
	await page.locator('[data-palette="fire-truck"]').click();
	await bar(page).getByRole('button', { name: 'Apply' }).click();
	await expect(page.getByText('Applied Fire Truck')).toBeVisible();
	const applied = await savedFilaments(page, buildId);
	await page.route(`**/api/builds/${buildId}/design`, (route) =>
		route.request().method() === 'PATCH'
			? route.fulfill({
					status: 400,
					contentType: 'application/json',
					body: JSON.stringify({ error: CLASH })
				})
			: route.continue()
	);
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(page.locator('.toast').filter({ hasText: CLASH })).toBeVisible();
	await expect(page.getByRole('status').filter({ hasText: CLASH })).toBeVisible();
	await expect(page.getByRole('alert')).toHaveCount(0);
	await expect(page.locator('.banner.bad')).toHaveCount(0);
	expect(await savedFilaments(page, buildId)).toBe(applied);
});

test('undoing a palette that added a slot for a locked part says so in Activity', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'palundoact');
	// Setup through the API: Seat Center sits on Accent and is locked, so the palette adds a slot for it.
	const set = await page.request.patch(`/api/builds/${buildId}/design`, {
		data: { partRoles: { 'seat-center': 'accent' } }
	});
	expect(set.ok()).toBe(true);
	const lock = await page.request.patch(`/api/builds/${buildId}/design`, {
		data: { lock: { slugs: ['seat-center'], locked: true } }
	});
	expect(lock.ok()).toBe(true);
	await page.goto(`/builds/${buildId}/design`);
	await page.waitForLoadState('networkidle');
	const slots = page.locator('li.slot');
	await page.getByRole('tab', { name: 'Colors' }).click();
	await expect(slots).toHaveCount(4);
	await openPalettes(page);
	await openReadyMade(page);
	await page.locator('[data-palette="fire-truck"]').click();
	await bar(page).getByRole('button', { name: 'Apply' }).click();
	await expect(page.getByText('Applied Fire Truck')).toBeVisible();
	await page.getByRole('tab', { name: 'Colors' }).click();
	await expect(slots).toHaveCount(5);
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(slots).toHaveCount(4);

	await page.getByRole('link', { name: 'Activity', exact: true }).click();
	await expect(page.locator('.activity li').first()).toContainText(
		'undid the palette change; removed 1 color slot added for locked parts'
	);
});
