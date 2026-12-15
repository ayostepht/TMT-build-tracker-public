import { expect, test } from './fixtures';
import { keepPrintedVisible, ownerWithBuild, plateBlock, rows, shot, SHOTS_ON } from './helpers';
import { chooseStatus, loggablePlates, plateMenu, plateNo, toPrintPlates } from './status-helpers';

// Visual guard for the Stage 4 second wave (build-state components). Runs only with
// SHOTS_DIR set (pictures go to SHOTS_DIR/stage4b-build-state/<phase>; STAGE4_SHOTS=before|after picks the phase, default after).
const PHASE = process.env.STAGE4_SHOTS === 'before' ? 'before' : 'after';
const DIR = `stage4b-build-state/${PHASE}`;
test.skip(!SHOTS_ON, 'set SHOTS_DIR to write screenshots');

test('stage 4b build-state screenshots', async ({ page }) => {
	test.setTimeout(300_000);
	await page.setViewportSize({ width: 1440, height: 900 });
	const { buildId, chapterUrl } = await ownerWithBuild(page, 's4b');
	await keepPrintedVisible(page, buildId);
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');

	// one plate logged (Success) and one failed part run, another plate started
	const logged = await plateNo(loggablePlates(page).first());
	await plateMenu(loggablePlates(page).first(), 'plate-log');
	await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page.getByRole('dialog')).toBeHidden();
	await chooseStatus(toPrintPlates(page).first().getByTestId('plate-more'), 'Printing');
	await expect(
		page.locator('[data-testid="plate-status"][data-status="Printing"]').first()
	).toBeVisible();

	for (const scheme of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme: scheme });
		for (const { w, h } of [
			{ w: 390, h: 844 },
			{ w: 1440, h: 900 }
		]) {
			await page.setViewportSize({ width: w, height: h });
			const snap = async (name: string, full = false) => {
				await page.waitForTimeout(350);
				await shot(page, `${DIR}/${name}-${w}-${scheme}.png`, { fullPage: full });
			};
			await page.goto(`/builds/${buildId}/print`);
			await page.waitForLoadState('networkidle');
			await plateMenu(plateBlock(page, logged), 'plate-history-toggle');
			await rows(page)
				.first()
				.getByRole('button', { name: /^Details for / })
				.click();
			await snap('print', true);
			if (w === 390) {
				await page.getByTestId('print-filter-open').click();
				await snap('filter-sheet');
				await page.getByRole('button', { name: 'Done' }).click();
			}
			// log sheet (quick, from the Finish button)
			await page.getByTestId('plate-log-result').first().click();
			await snap('log-sheet');
			await page.keyboard.press('Escape');
			// edit sheet and delete confirmation
			await page.getByRole('button', { name: 'Edit entry' }).first().click();
			await snap('edit-sheet');
			await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
			await snap('delete-confirm');
			await page.getByRole('button', { name: 'Keep it' }).click();
			await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).last().click();
			// overview + landing
			await page.goto(`/builds/${buildId}`);
			await page.waitForLoadState('networkidle');
			await snap('overview', true);
			await page.goto(chapterUrl);
			await page.waitForLoadState('networkidle');
			await snap('landing', true);
		}
	}
});
