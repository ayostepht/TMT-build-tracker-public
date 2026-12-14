import { expect, test } from './fixtures';
import {
	closeTip,
	openRunFields,
	openTip,
	ownerWithBuild,
	plateBlock,
	row,
	rows,
	setGroupBy
} from './helpers';
import { chooseStatus, openPartSheet } from './status-helpers';

test('Marking Printing works from the Print tab: plate grouping and part detail', async ({
	page
}) => {
	await ownerWithBuild(page);
	await page.getByRole('link', { name: 'Print', exact: true }).click();
	await expect(page).toHaveURL(/\/print$/);
	// The old "Ready to print" section is gone.
	await expect(page.getByTestId('ready-to-print')).toHaveCount(0);

	// Group by plate: each plate block has its own primary Start button, and the statuses in "more".
	await setGroupBy(page, 'plate');
	const startable = page
		.locator('section[id^="plate-"]')
		.filter({ has: page.locator('[data-testid="plate-status"][data-status="To print"]') });
	await expect(startable.first()).toBeVisible();
	const plateNo = ((await startable.first().getAttribute('id')) as string).replace('plate-', '');
	const first = plateBlock(page, plateNo);
	// The state is a plain word now, not a button.
	await expect(first.getByTestId('plate-status')).toHaveText('To print');
	await expect(first.getByTestId('plate-status')).not.toHaveAttribute('aria-haspopup', /.*/);
	await first.getByTestId('plate-start').click();
	await expect(first.getByTestId('plate-status')).toHaveAttribute('data-status', 'Printing');
	await expect(rows(page, 'Printing').first()).toBeVisible();
	// A plate on the printer offers Log result as its primary action instead of Start.
	await expect(first.getByTestId('plate-log-result')).toBeVisible();
	await expect(first.getByTestId('plate-start')).toHaveCount(0);

	await page.getByRole('link', { name: 'Overview' }).click();
	await expect(page.getByRole('heading', { name: 'Now printing' })).toBeVisible();
	await expect(page.getByTestId('now-card')).toContainText(`Plate ${plateNo}`);
	// The header's count of what is on the printer lives in the "About this build" tip.
	const tip = await openTip(page, 'About this build');
	await expect(page.getByTestId('header-details-list')).toContainText('1 printing');
	await closeTip(page, tip);

	// Start a second plate from its "more" menu (Change status > Printing).
	await page.getByRole('link', { name: 'Print', exact: true }).click();
	await expect(startable.first()).toBeVisible();
	await chooseStatus(startable.first().getByTestId('plate-more'), 'Printing');
	await expect.poll(() => rows(page, 'Printing').count()).toBeGreaterThan(1);

	// Grouped by filament there is no plate heading: a part's sheet offers its plate too.
	await setGroupBy(page, 'role');
	const todo = rows(page, 'To print').first();
	const slug = (await todo.getAttribute('data-id')) as string;
	const sheet = await openPartSheet(page, slug);
	const plateBadge = sheet.getByTestId('plate-status');
	await expect(plateBadge).toHaveAccessibleName(/^Plate \d+ status: To print\. Change status$/);
	await chooseStatus(plateBadge, 'Printing');
	await expect(row(page, slug)).toHaveAttribute('data-s', 'Printing');
});

test('Now printing card: the run sentence, Edit reveals the three run fields, a saved slicer time updates the sentence', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'nowrun');
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');
	await page.locator('section[id^="plate-"]').first().getByTestId('plate-start').click();
	await page.getByRole('link', { name: 'Overview' }).click();
	const card = page.getByTestId('now-card');
	await expect(card).toHaveCount(1);

	// The sentence replaces the old "1 · Sent to printer" step; no printer job, so the state word is the card's own.
	const line = card.getByTestId('now-run-line');
	await expect(line).toContainText(/Started .* · .* in/);
	await expect(card).not.toContainText('Sent to printer');
	await expect(card.getByTestId('now-state')).toHaveText('Printing');
	await expect(card.getByTestId('plate-log-result')).toBeVisible();
	await expect(card.getByTestId('plate-more')).toBeVisible();

	// The fields are in the page (so their values read) but hidden until Edit is pressed.
	const fields = [
		card.getByLabel('Started'),
		card.getByLabel('Slicer grams'),
		card.getByLabel('Slicer time')
	];
	for (const f of fields) await expect(f).toBeHidden();
	const edit = card.getByRole('button', { name: 'Edit', exact: true });
	await expect(edit).toHaveAttribute('aria-expanded', 'false');
	await openRunFields(card);
	for (const f of fields) await expect(f).toBeVisible();
	await expect(card.getByRole('button', { name: 'Done', exact: true })).toHaveAttribute(
		'aria-expanded',
		'true'
	);

	// Saving a slicer time changes the sentence.
	await expect(line).not.toContainText('2h 30m');
	await card.getByLabel('Slicer time').fill('2h 30m');
	await card.getByLabel('Slicer time').blur();
	await expect(line).toContainText('2h 30m');
	await expect(line).toContainText('done about');

	// Done closes the fields again; the sentence stays.
	await card.getByRole('button', { name: 'Done', exact: true }).click();
	for (const f of fields) await expect(f).toBeHidden();
	await expect(line).toContainText('2h 30m');
});
