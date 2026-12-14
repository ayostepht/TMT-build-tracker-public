import { expect, test } from './fixtures';
import { closePlanSettings, invite, joinViaInvite, openPlanSettings, uniqueEmail } from './helpers';
import { TPU_PLATE, blockOf, openPlan, originOf, setupMove } from './plan-move-helpers';

// Print planner: printer preferences ("Prefer TPU on this one"). Set in Plan settings → Printers, saved with
// their own button, and soft: the plan favors the printer for a matching plate and says why in the plate's
// details. Workspace data only (nothing template-level), so there is nothing to restore.

test('Prefer TPU on a printer: saved in Plan settings, the TPU plate goes there and its details say why; clearing undoes it', async ({
	page,
	browser
}) => {
	test.setTimeout(180_000);
	// Alpha is much faster for the TPU cushion (3 h against 5 h), so it is where the plan puts it first.
	const { buildId, chapterUrl, idA, idB, b } = await setupMove(page, 'prefs', {
		plates: [TPU_PLATE]
	});
	await page.setViewportSize({ width: 1280, height: 900 });
	await openPlan(page, buildId);
	const before = await blockOf(page, TPU_PLATE).getAttribute('data-printer');
	await expect(blockOf(page, TPU_PLATE).getByTestId('plan-tl-pref')).toHaveCount(0);

	// Plan settings → Printers: open Bravo's preferences, prefer TPU, save.
	await openPlanSettings(page, 'printers');
	const item = page.locator(`[data-testid="plan-printer-settings"][data-printer="${idB}"]`);
	await item.getByTestId('prefs-open').click();
	const editor = item.getByTestId('prefs-editor');
	await expect(editor).toBeVisible();
	const tpu = editor.getByTestId('prefs-material-TPU');
	await expect(tpu).toHaveAttribute('aria-pressed', 'false');
	await tpu.click();
	await expect(tpu).toHaveAttribute('aria-pressed', 'true');
	// Bravo prints TPU (its schedule says so): no warning that the preference would do nothing.
	await expect(editor.getByTestId('prefs-tpu-warn')).toHaveCount(0);
	await editor.getByTestId('prefs-save').click();
	await expect(editor.getByTestId('prefs-saved')).toBeVisible();
	await expect(editor.getByTestId('prefs-error')).toHaveCount(0);
	await expect(item.getByTestId('prefs-open')).toContainText('TPU');
	await closePlanSettings(page);

	// The plan now favors Bravo for TPU (it is about 2 h slower, inside the 4 h slack): the plate sits there,
	// marked as preferred, and its details name the preference.
	const plate = blockOf(page, TPU_PLATE);
	await expect(plate).toHaveAttribute('data-printer', idB);
	await expect(plate.getByTestId('plan-tl-pref')).toBeVisible();
	await plate.click();
	const pop = page.getByTestId('plan-tl-pop');
	await expect(pop.getByTestId('plan-pref-note')).toContainText(`${b} is preferred for TPU`);
	await page.keyboard.press('Escape');

	// It is a preference, not a pin: the block is not marked as moved by hand.
	await expect(plate).not.toHaveAttribute('data-manual', /.*/);

	// It is saved with the printer: still there after a reload; a viewer reads it as a sentence.
	await page.reload();
	await page.waitForLoadState('networkidle');
	await page.getByTestId('print-view-plan').click();
	await expect(blockOf(page, TPU_PLATE)).toHaveAttribute('data-printer', idB);
	await page.goto(chapterUrl);
	const email = uniqueEmail('prefs-viewer');
	const link = await invite(page, email, 'viewer');
	const v = await joinViaInvite(browser, link, 'Vera Viewer', email);
	try {
		await openPlan(v.page, buildId);
		await openPlanSettings(v.page, 'printers');
		const vi = v.page.locator(`[data-testid="plan-printer-settings"][data-printer="${idB}"]`);
		await expect(vi).toContainText(/prefers .*TPU/i);
		await expect(v.page.getByTestId('prefs-save')).toHaveCount(0);
		await expect(v.page.getByTestId('prefs-material-TPU')).toHaveCount(0);
	} finally {
		await v.context.close();
	}

	// Clear: the plan is free again.
	await openPlan(page, buildId);
	await openPlanSettings(page, 'printers');
	const again = page.locator(`[data-testid="plan-printer-settings"][data-printer="${idB}"]`);
	await expect(again.getByTestId('prefs-editor')).toBeVisible();
	await again.getByTestId('prefs-clear').click();
	// The summary line loses "TPU" (the section folds shut once nothing is preferred).
	await expect(again.getByTestId('prefs-open')).not.toContainText('TPU');
	await closePlanSettings(page);
	await expect(blockOf(page, TPU_PLATE).getByTestId('plan-tl-pref')).toHaveCount(0);
	await expect(blockOf(page, TPU_PLATE)).toHaveAttribute('data-printer', before ?? idA);
});

test('a TPU preference on a printer that does not print TPU warns, and a bad save shows its error', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, idB } = await setupMove(page, 'prefswarn', { tpuOnB: false });
	await page.setViewportSize({ width: 1280, height: 900 });
	await openPlan(page, buildId);
	await openPlanSettings(page, 'printers');
	const item = page.locator(`[data-testid="plan-printer-settings"][data-printer="${idB}"]`);
	await item.getByTestId('prefs-open').click();
	const editor = item.getByTestId('prefs-editor');
	await editor.getByTestId('prefs-material-TPU').click();
	await expect(editor.getByTestId('prefs-tpu-warn')).toContainText(/set not to print TPU/);
	await closePlanSettings(page);

	// The API refuses nonsense with a reason (400), and a bad request changes nothing.
	const bad = await page.request.put(`/api/printers/${idB}/schedule/prefer`, {
		data: { prefer: { materials: 'TPU' } },
		headers: { origin: originOf(page) }
	});
	expect(bad.status()).toBe(400);
	const missing = await page.request.put(`/api/printers/${idB}/schedule/prefer`, {
		data: {},
		headers: { origin: originOf(page) }
	});
	expect(missing.status()).toBe(400);
});

test('"Prints TPU" Not set gives no TPU warning, No does, and Not set survives a save and reload', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, idB } = await setupMove(page, 'prefsunset');
	await page.setViewportSize({ width: 1280, height: 900 });
	await openPlan(page, buildId);
	await openPlanSettings(page, 'printers');
	const item = page.locator(`[data-testid="plan-printer-settings"][data-printer="${idB}"]`);
	const choice = (v: string) => item.getByTestId('plan-tpu').locator(`[data-value="${v}"]`);
	await item.getByTestId('prefs-open').click();
	const editor = item.getByTestId('prefs-editor');
	await editor.getByTestId('prefs-material-TPU').click();

	// The setup saved Yes; switch to Not set and save: no warning, and it is stored as unset.
	await expect(choice('yes')).toHaveAttribute('aria-pressed', 'true');
	await choice('unset').click();
	await expect(choice('unset')).toHaveAttribute('aria-pressed', 'true');
	await expect(editor.getByTestId('prefs-tpu-warn')).toHaveCount(0);
	await item.getByTestId('printer-save').click();
	await expect(item.getByText('Saved.')).toBeVisible();
	await expect(editor.getByTestId('prefs-tpu-warn')).toHaveCount(0);

	// An explicit No warns.
	await choice('no').click();
	await expect(editor.getByTestId('prefs-tpu-warn')).toContainText(/set not to print TPU/);
	await choice('unset').click();
	await expect(editor.getByTestId('prefs-tpu-warn')).toHaveCount(0);

	// Reload: Not set is what comes back.
	await page.reload();
	await page.waitForLoadState('networkidle');
	await page.getByTestId('print-view-plan').click();
	await openPlanSettings(page, 'printers');
	const again = page.locator(`[data-testid="plan-printer-settings"][data-printer="${idB}"]`);
	await expect(again.getByTestId('plan-tpu').locator('[data-value="unset"]')).toHaveAttribute(
		'aria-pressed',
		'true'
	);
});
