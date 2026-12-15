import { expect, test } from './fixtures';
import { createBuild, ownerWithBuild } from './helpers';

test('custom filaments: add from the swatch picker, reuse on another build, edit, delete', async ({
	page
}) => {
	const { buildId, chapterUrl } = await ownerWithBuild(page, 'customfil');
	await page.goto(chapterUrl);
	const other = await createBuild(page, 'Second chair');

	// Open the picker on the primary slot and add a filament.
	await page.goto(`/builds/${buildId}/design`);
	await page.waitForLoadState('networkidle');
	await page.getByRole('tab', { name: 'Colors' }).click();
	await page
		.locator('li.slot[data-role="primary"]')
		.getByRole('button', { name: /^Change filament for/ })
		.first()
		.click();
	const picker = page.getByTestId('swatch-picker');
	await expect(picker).toBeVisible();
	await expect(picker.getByText('Add custom color')).toHaveCount(0);
	await picker.getByTestId('add-filament').click();
	const form = picker.getByTestId('custom-filament-form');
	await form.getByLabel('Brand', { exact: true }).fill('TestBrand');
	await form.getByLabel('Type', { exact: true }).selectOption('PETG HF');
	await form.getByLabel('Color name').fill('Lime Zest');
	await form.getByLabel('Color hex').fill('#7acc2e');
	await form.getByLabel('Finish', { exact: true }).selectOption('glossy');
	await form.getByRole('button', { name: 'Save and use' }).click();

	// Applied to the slot and listed under My filaments.
	const slot = page.locator('li.slot[data-role="primary"]');
	await expect(slot).toContainText('TestBrand Lime Zest');
	const mine = picker.getByTestId('my-filaments');
	await expect(mine).toContainText('TestBrand Lime Zest');
	await expect(mine).toContainText('PETG HF');
	await picker.getByRole('button', { name: 'Done' }).click();
	await page.goto(`/builds/${buildId}`);
	await expect(page.getByRole('region', { name: 'Filament' })).toContainText('TestBrand Lime Zest');

	// Another build in the same workspace sees it.
	await page.goto(`/builds/${other}/design`);
	await page.waitForLoadState('networkidle');
	await page.getByRole('tab', { name: 'Colors' }).click();
	await page
		.locator('li.slot[data-role="primary"]')
		.getByRole('button', { name: /^Change filament for/ })
		.first()
		.click();
	const picker2 = page.getByTestId('swatch-picker');
	await expect(picker2.getByTestId('my-filaments')).toContainText('TestBrand Lime Zest');

	// The same brand, type and name again is not added twice: the existing one is used.
	await picker2.getByTestId('add-filament').click();
	const form2 = picker2.getByTestId('custom-filament-form');
	await form2.getByLabel('Brand', { exact: true }).fill('testbrand');
	await form2.getByLabel('Type', { exact: true }).selectOption('Other…');
	await form2.getByLabel('Other type').fill('PETG HF');
	await form2.getByLabel('Color name').fill('lime zest');
	await form2.getByRole('button', { name: 'Save and use' }).click();
	await expect(picker2.getByTestId('my-filament')).toHaveCount(1);

	// Edit the name.
	await picker2.getByRole('button', { name: 'Edit TestBrand Lime Zest' }).click();
	const edit = picker2.getByTestId('custom-filament-form');
	await edit.getByLabel('Color name').fill('Lime Burst');
	await edit.getByRole('button', { name: 'Save changes' }).click();
	await expect(picker2.getByTestId('my-filaments')).toContainText('TestBrand Lime Burst');

	// Delete with a confirmation.
	await picker2.getByRole('button', { name: 'Delete TestBrand Lime Burst' }).click();
	await picker2.getByRole('button', { name: 'Keep', exact: true }).click();
	await expect(picker2.getByTestId('my-filament')).toHaveCount(1);
	await picker2.getByRole('button', { name: 'Delete TestBrand Lime Burst' }).click();
	await picker2.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(picker2.getByTestId('my-filament')).toHaveCount(0);

	// The first build keeps its own copy of the color.
	await page.goto(`/builds/${buildId}`);
	await expect(page.getByRole('region', { name: 'Filament' })).toContainText('TestBrand Lime Zest');
});

/** The refusal sentence: it starts with the filament that was asked for. */
const needs = (name: string) =>
	new RegExp(
		`^${name} \\(TPU 95A\\) cannot take .+: .+ needs PETG\\. Move (it|them) to another color first$`
	);

test('a filament change to a material the slot parts cannot take is refused by the server', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'fil-refuse-api');
	const view = async () => (await page.request.get(`/api/builds/${buildId}/view`)).json();
	const before = await view();
	const res = await page.request.patch(`/api/builds/${buildId}/filaments/primary`, {
		data: { name: 'Squishy', material: 'TPU 95A', hex: '#112233' }
	});
	expect(res.status()).toBe(400);
	// A request that sends a name is told with that name.
	expect((await res.json()).error).toMatch(needs('Squishy'));
	// A material-only request is told with the slot's current name.
	const materialOnly = await page.request.patch(`/api/builds/${buildId}/filaments/primary`, {
		data: { material: 'TPU 95A' }
	});
	expect(materialOnly.status()).toBe(400);
	const slotName = before.filaments.find((f: { key: string }) => f.key === 'primary').name;
	expect((await materialOnly.json()).error).toMatch(needs(slotName));
	const after = await view();
	expect(after.filaments).toEqual(before.filaments);
	expect(after.activity).toEqual(before.activity);
	// Same material family, other color: still fine.
	const ok = await page.request.patch(`/api/builds/${buildId}/filaments/primary`, {
		data: { name: 'Ocean', material: 'PETG', hex: '#0044cc' }
	});
	expect(ok.status()).toBe(200);
});

test('a refused My filaments pick shows the sentence once and keeps the saved color', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'fil-refuse-ui');
	const view = async () => (await page.request.get(`/api/builds/${buildId}/view`)).json();
	const slotButton = (role: string) =>
		page
			.locator(`li.slot[data-role="${role}"]`)
			.getByRole('button', { name: /^Change filament for/ })
			.first();
	await page.goto(`/builds/${buildId}/design`);
	await page.waitForLoadState('networkidle');
	await page.getByRole('tab', { name: 'Colors' }).click();

	// A TPU 95A filament of the team's own, added from the soft slot's picker (where it is allowed).
	await slotButton('soft').click();
	const picker = page.getByTestId('swatch-picker');
	await expect(picker).toBeVisible();
	await picker.getByTestId('add-filament').click();
	const form = picker.getByTestId('custom-filament-form');
	await form.getByLabel('Brand', { exact: true }).fill('RefuseBrand');
	await form.getByLabel('Type', { exact: true }).selectOption('TPU 95A');
	await form.getByLabel('Color name').fill('Squish Teal');
	await form.getByLabel('Color hex').fill('#118899');
	await form.getByRole('button', { name: 'Save and use' }).click();
	await expect(page.locator('li.slot[data-role="soft"]')).toContainText('RefuseBrand Squish Teal');
	await picker.getByRole('button', { name: 'Done' }).click();
	await expect(picker).toHaveCount(0);

	try {
		// The primary slot: a catalog pick works, then the TPU one is refused.
		await slotButton('primary').click();
		await expect(picker).toBeVisible();
		// Wait for the save to reach the server: the pressed state alone can show before it has.
		const savedPick = page.waitForResponse(
			(r) =>
				r.url().includes(`/api/builds/${buildId}/filaments/primary`) &&
				r.request().method() === 'PATCH' &&
				r.ok()
		);
		await picker.getByTestId('swatch').first().click();
		await savedPick;
		await expect(picker.locator('button.sw[aria-pressed="true"]').first()).toBeVisible();
		const saved = (await view()).filaments.find((f: { key: string }) => f.key === 'primary');
		const activityBefore = (await view()).activity.length;
		const detail = picker.getByTestId('swatch-detail');
		const detailBefore = await detail.innerText();

		await picker.getByRole('checkbox', { name: /Show all/ }).check();
		const mine = picker.getByTestId('my-filaments');
		await mine.getByRole('button', { name: /^Use RefuseBrand Squish Teal/ }).click();

		const err = page.getByTestId('picker-error');
		await expect(err).toHaveCount(1);
		// The sentence names the filament being picked, not the one the slot holds.
		expect(saved.name).not.toBe('RefuseBrand Squish Teal');
		await expect(err).toHaveText(
			/^RefuseBrand Squish Teal \(TPU 95A\) cannot take .+: .+ needs PETG\. Move (it|them) to another color first$/
		);
		// Shown and announced once, at the picker: it is the only alert and there is no page banner.
		await expect(err).toHaveAttribute('role', 'alert');
		await expect(page.getByRole('alert').filter({ hasText: /cannot take/ })).toHaveCount(1);
		await expect(page.locator('.banner.bad:not([data-testid="picker-error"])')).toHaveCount(0);
		await expect(detail).toHaveText(detailBefore);
		const now = await view();
		expect(now.filaments.find((f: { key: string }) => f.key === 'primary')).toEqual(saved);
		expect(now.activity.length).toBe(activityBefore);
	} finally {
		// The filament belongs to the chapter: remove it again.
		if (!(await picker.isVisible())) await slotButton('soft').click();
		await expect(picker).toBeVisible();
		await picker.getByRole('button', { name: 'Delete RefuseBrand Squish Teal' }).click();
		await picker.getByRole('button', { name: 'Delete', exact: true }).click();
		await expect(picker.getByTestId('my-filament')).toHaveCount(0);
	}
});
