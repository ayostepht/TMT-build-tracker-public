import { expect, test } from './fixtures';
import {
	keepPrintedVisible,
	ownerWithBuild,
	plateBlock,
	row,
	setGroupBy,
	unknownWeightNotes
} from './helpers';
import { closePartSheet, logSheet, openPartSheet, plateMenu } from './status-helpers';
import type { Page } from '@playwright/test';

const SLUG = 'rear-caster-left'; // "Rear Caster Mount Left (KIT)": the kit gives it no weight

async function openPrint(page: Page, buildId: string) {
	await keepPrintedVisible(page, buildId);
	await page.waitForLoadState('networkidle');
	await page.getByRole('link', { name: 'Print', exact: true }).click();
	await expect(page).toHaveURL(/\/print$/);
	await page.waitForLoadState('networkidle');
}

/** Parts still to print without a weight, summed over the filament rows on Overview (each is opened in turn). */
const unweighed = async (page: Page) => {
	const notes = await unknownWeightNotes(page);
	return notes.reduce((a, n) => a + Number(/^\s*(\d+) parts? without weight/.exec(n.text)![1]), 0);
};

test('Add weight on a part with no weight flows into the part row, the plate log and Overview', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page);

	// Overview first: the parts without a weight are counted, not treated as 0 g.
	await page.getByRole('link', { name: 'Overview' }).click();
	const before = await unweighed(page);
	expect(before).toBeGreaterThan(0);
	expect((await unknownWeightNotes(page))[0].text).toContain('not counted');
	await expect(page.getByText(/≥ [\d,]+ g/).first()).toBeVisible();

	await openPrint(page, buildId);
	const r = row(page, SLUG);
	// The row says so in words; entering a weight lives in the part's details sheet.
	await expect(r.getByTestId('part-weight')).toHaveCount(0);
	await expect(r.getByTestId('part-weight-none')).toHaveText('no weight yet');
	const sheet = await openPartSheet(page, SLUG);
	await expect(sheet.getByTestId('add-weight')).toBeVisible();

	// Typing something invalid is refused inline.
	await sheet.getByTestId('add-weight').click();
	const input = sheet.getByTestId('weight-input');
	await input.fill('abc');
	await expect(sheet.getByRole('alert')).toContainText('number');
	await expect(sheet.getByTestId('weight-save')).toBeDisabled();

	await input.fill('62');
	await sheet.getByTestId('weight-save').click();
	await expect(sheet.getByTestId('part-weight-sheet')).toContainText(
		/^\s*62 g\s+all copies, your entry/
	);
	await expect(sheet.getByTestId('add-weight')).toHaveCount(0);
	await closePartSheet(sheet);
	await expect(r.getByTestId('part-weight')).toHaveText('62 g');
	await expect(r.getByTestId('part-weight')).toHaveAttribute('title', /your entry/);
	await expect(r.getByTestId('part-weight-none')).toHaveCount(0);

	// It persists across a reload.
	await page.reload();
	await page.waitForLoadState('networkidle');
	await expect(row(page, SLUG).getByTestId('part-weight')).toHaveText('62 g');

	// The plate log sheet shows the plate's known total (62 g; the other mount is still unknown).
	await setGroupBy(page, 'plate');
	await plateMenu(plateBlock(page, 9), 'plate-log');
	const log = logSheet(page);
	await expect(log.getByLabel('Filament used (g)')).toHaveAttribute('placeholder', /62/);
	await log.getByRole('button', { name: 'Cancel' }).first().click();
	await expect(log).toBeHidden();

	// Overview now counts one part less without a weight.
	await page.getByRole('link', { name: 'Overview' }).click();
	await expect.poll(() => unweighed(page)).toBe(before - 1);

	// Clearing the entry puts it back to "Add weight".
	await openPrint(page, buildId);
	const again = await openPartSheet(page, SLUG);
	await again.getByRole('button', { name: 'Change weight' }).click();
	await again.getByRole('button', { name: 'Use the estimate' }).click();
	await expect(again.getByTestId('add-weight')).toBeVisible();
	await closePartSheet(again);
	await expect(row(page, SLUG).getByTestId('part-weight-none')).toBeVisible();
});

test('A kit weight shows as an estimate, and a typed one replaces it', async ({ page }) => {
	const { buildId } = await ownerWithBuild(page, 'est');
	await openPrint(page, buildId);
	const r = row(page, 'push-top'); // 251 g in the kit
	await expect(r.getByTestId('part-weight')).toHaveText('~251 g');
	const sheet = await openPartSheet(page, 'push-top');
	await expect(sheet.getByTestId('part-weight-sheet')).toContainText('~251 g');
	await sheet.getByRole('button', { name: 'Enter weight' }).click();
	await sheet.getByTestId('weight-input').fill('260,5');
	await sheet.getByTestId('weight-save').click();
	await expect(sheet.getByTestId('part-weight-sheet')).toContainText('your entry');
	await closePartSheet(sheet);
	await expect(r.getByTestId('part-weight')).toHaveText('261 g');
	await expect(r.getByTestId('part-weight')).toHaveAttribute('title', /your entry/);
});
