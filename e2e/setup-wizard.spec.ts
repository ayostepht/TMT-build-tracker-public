import { expect, newClientContext, test } from './fixtures';
import { openNav, ownerWithBuild, signUp, startBuild, uniqueEmail, shot } from './helpers';
import { registerSyntheticGeometry, removeSyntheticGeometry } from './print-geometry-helper';

const SHOTS = 'shots-ia';

// The e2e DB is shared across specs; don't leave synthetic geometry behind for them.
test.afterAll(() => removeSyntheticGeometry());

const heading = (page: import('@playwright/test').Page, name: string) =>
	page.getByRole('heading', { name, exact: true });

test('new build walks the setup wizard: template, options, colors, files, export, done', async ({
	page
}) => {
	test.setTimeout(180_000);
	await signUp(page, 'Wendy Wizard', uniqueEmail('wizard'));
	const id = await startBuild(page, 'Wizard chair');
	await page.waitForLoadState('networkidle');

	// Step 1: the built-in kit is chosen. In e2e the bundled MakeGood files are absent, which the
	// step handles: it says so and still lets you carry on.
	await expect(heading(page, 'Choose build template')).toBeVisible();
	await expect(page.getByTestId('tpl-makegood')).toBeChecked();
	const status = page.getByTestId('makegood-status');
	await expect(status).toBeVisible();
	await expect(status).toHaveAttribute('data-state', /^(missing|partial|installing|ready)$/);
	await expect(page.getByTestId('makegood-missing')).toBeVisible();
	// Admins see the drop zone, everyone else is told to ask.
	await expect(page.getByTestId('kit-drop').or(page.getByTestId('kit-ask-admin'))).toBeVisible();
	for (const line of [
		'3MF: plates, painted supports and slicer export (required)',
		'STEP: 3D preview in the designer (optional)',
		'PDF: assembly guide pictures (optional)'
	])
		await expect(page.getByText(line)).toBeVisible();
	await shot(page, `${SHOTS}/wizard-step1-template.png`, { fullPage: true });

	// Leaving and coming back: Overview offers to continue.
	await page.goto(`/builds/${id}`);
	await expect(page.getByTestId('continue-setup')).toContainText('Continue setup (step 1 of 5)');
	await page.getByRole('link', { name: /Continue setup/ }).click();
	await expect(page).toHaveURL(/\/setup$/);
	await page.waitForLoadState('networkidle');

	// Steps after the furthest one reached are not reachable yet.
	await expect(page.getByTestId('setup-step-3')).toBeDisabled();
	await page.getByTestId('wizard-next').click();

	// Step 2: options.
	await expect(heading(page, 'Options')).toBeVisible();
	await expect(page).toHaveURL(/step=2/);
	// The wizard's own Options step shows the chosen option (the default, Cushions).
	await expect(page.getByRole('radio', { name: /Cushions/ })).toBeChecked();
	await page.getByTestId('wizard-next').click();

	// Step 3: colors. The full design workspace is embedded (no link out to the Design tab).
	await expect(heading(page, 'Colors').first()).toBeVisible();
	await expect(page.getByTestId('open-designer')).toHaveCount(0);
	await expect(page.getByTestId('design-workspace')).toBeVisible();
	await expect(page.getByTestId('no-model').or(page.locator('canvas').first())).toBeVisible();
	await page.waitForLoadState('networkidle');
	// Options live in the wizard's own step, so the embedded designer has no Options tab and
	// opens on Colors.
	await expect(page.getByTestId('design-tab-options')).toHaveCount(0);
	await expect(page.getByTestId('design-options')).toHaveCount(0);
	await expect(page.getByRole('tab', { name: 'Colors' })).toHaveAttribute('aria-selected', 'true');
	await page.getByRole('tab', { name: 'Palettes' }).click();
	await page.getByTestId('readymade-toggle').locator('summary').click();
	await page.locator('[data-palette="fire-truck"]').click();
	await page.getByTestId('palette-bar').getByRole('button', { name: 'Apply' }).click();
	await expect(page.getByText('Applied Fire Truck')).toBeVisible();
	// Move a part between slots right here, then save-as-design is on offer too.
	await page.getByRole('tab', { name: 'Parts' }).click();
	const wing = page.locator('[data-testid="part-row"][data-slug="wing-left"]');
	const wingBefore = await wing.innerText();
	await wing.click();
	const sheet = page.getByTestId('part-sheet');
	await expect(sheet).toContainText('Wing Left');
	await sheet.locator('button[data-role="primary"]:not([aria-pressed="true"])').click();
	await expect(page.locator('[data-testid="part-row"][data-slug="wing-left"]')).not.toHaveText(
		wingBefore
	);
	await expect(page.getByTestId('wizard-next')).toBeVisible();
	await page.getByTestId('wizard-next').click();

	// Step 4: files. Choose the 256 mm bed preset and arrange.
	await expect(heading(page, 'Files').first()).toBeVisible();
	await page.waitForLoadState('networkidle');
	await page.getByTestId('plate-layout').selectOption({ label: 'Arrange for my bed' });
	await page.getByTestId('bed-preset-256x256').click();
	await page.getByTestId('arrange-bed').click();
	await expect(page.getByTestId('layout-name')).toContainText('Arranged for');
	await expect(page.getByTestId('plate-diagram').first()).toBeVisible();
	await shot(page, `${SHOTS}/wizard-step4-print.png`, { fullPage: false });

	// Done steps can be revisited from the step bar.
	await page.getByTestId('setup-step-2').click();
	await expect(heading(page, 'Options')).toBeVisible();
	await page.getByTestId('setup-step-4').click();
	await expect(page.getByTestId('layout-name')).toContainText('Arranged for');
	await page.getByTestId('wizard-next').click();

	// Step 5: export. Synthetic geometry stands in for the MakeGood print files.
	await expect(heading(page, 'Export').first()).toBeVisible();
	await registerSyntheticGeometry();
	const re = await page.request.post(`/api/builds/${id}/plates/arrange`, {
		data: { convertRuns: true }
	});
	expect(re.ok()).toBe(true);
	await page.reload();
	await expect(page.getByTestId('export-count')).toBeVisible();
	await expect(page.getByTestId('export-download')).toBeVisible();
	await shot(page, `${SHOTS}/wizard-step5-export.png`, { fullPage: false });

	// Finish: the Done screen, then the build's Overview without the continue banner.
	await page.getByTestId('wizard-done').click();
	await expect(page.getByTestId('setup-done')).toBeVisible();
	await page.getByTestId('setup-finish').click();
	await expect(page).toHaveURL(new RegExp(`/builds/${id}$`));
	await expect(page.getByTestId('continue-setup')).toHaveCount(0);
	await expect(page.getByTestId('header-kpis')).toBeVisible();
});

test('"Upload your own files" makes a workspace-owned copy of the kit', async ({
	page,
	browser
}) => {
	test.setTimeout(90_000);
	await signUp(page, 'Olga Own', uniqueEmail('own'));
	const id = await startBuild(page, 'Remix chair');
	await page.waitForLoadState('networkidle');
	const view = async () =>
		(await (await page.request.get(`/api/builds/${id}/view`)).json()) as {
			build: { templateId: string; templateOwned: boolean };
			parts: unknown[];
		};
	const before = await view();
	expect(before.build.templateOwned).toBe(false);

	await page.getByTestId('tpl-own').check();
	await expect(page.getByTestId('own-files')).toBeVisible();
	// The workspace owner may import into their own copy: the drop zone is there.
	await expect(page.getByTestId('kit-drop')).toBeVisible();
	const own = await view();
	expect(own.build.templateOwned).toBe(true);
	expect(own.build.templateId).not.toBe(before.build.templateId);
	expect(own.parts).toHaveLength(before.parts.length);
	await shot(page, `${SHOTS}/wizard-step1-own-files.png`, { fullPage: true });

	// Import rights: the owner passes the guard for their copy (a junk file is a 400, not a 404);
	// the built-in kit stays site-admin only and outsiders get a 404 on the copy.
	const junk = { data: Buffer.from('not a 3mf') };
	const mine = await page.request.post(
		`/api/templates/${own.build.templateId}/print-geometry?name=x.3mf`,
		junk
	);
	expect(mine.status()).not.toBe(404);
	expect(
		(await page.request.get(`/api/templates/${own.build.templateId}/kit-status`)).status()
	).toBe(200);
	const ctx = await newClientContext(browser);
	try {
		const other = await ctx.newPage();
		await signUp(other, 'Otto Outsider', uniqueEmail('outsider'));
		const theirs = await other.request.post(
			`/api/templates/${own.build.templateId}/print-geometry?name=x.3mf`,
			junk
		);
		expect(theirs.status()).toBe(404);
		// Another workspace's copy is not even readable.
		expect(
			(await other.request.get(`/api/templates/${own.build.templateId}/kit-status`)).status()
		).toBe(404);
		expect(
			(await other.request.get(`/api/templates/${own.build.templateId}/model.glb`)).status()
		).toBe(404);
	} finally {
		await ctx.close();
	}

	// Back to the built-in kit and again to the same copy.
	await page.getByTestId('tpl-makegood').check();
	await expect(page.getByTestId('makegood-status')).toBeVisible();
	await expect.poll(async () => (await view()).build.templateOwned).toBe(false);
	await page.getByTestId('tpl-own').check();
	await expect.poll(async () => (await view()).build.templateOwned).toBe(true);
	expect((await view()).build.templateId).toBe(own.build.templateId);
});

test('old /parts, /plates, /assembly and /handoff URLs are gone (404)', async ({ page }) => {
	const { buildId } = await ownerWithBuild(page, 'gone-tabs');
	const b = `/builds/${buildId}`;
	for (const old of ['parts', 'plates', 'assembly', 'handoff']) {
		const r = await page.request.get(`${b}/${old}`, { maxRedirects: 0 });
		expect(r.status(), old).toBe(404);
	}
});

test('old /print anchors move on to /files', async ({ page }) => {
	const { buildId } = await ownerWithBuild(page, 'print-anchors');
	const b = `/builds/${buildId}`;
	// /print was the plates view: its old anchors (bookmarks) move on to /files.
	for (const h of ['plates', 'export', 'settings']) {
		await page.goto(`${b}/print#${h}`);
		await expect(page).toHaveURL(new RegExp(`${b}/files#${h}$`));
		await expect(page.getByTestId('print-settings')).toBeVisible();
	}
	await page.goto(`${b}/print`);
	await expect(page).toHaveURL(new RegExp(`${b}/print$`));
});

test('setup wizard: ?step= accepts numbers and names, including the old "print"', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'step-names');
	for (const s of ['4', 'files', 'print']) {
		await page.goto(`/builds/${buildId}/setup?step=${s}`);
		await expect(page.getByTestId('plate-layout')).toBeVisible();
	}
});

test('setup wizard: a double-tapped Continue advances once and the buttons look busy meanwhile', async ({
	page
}) => {
	await signUp(page, 'Dora Tapper', uniqueEmail('double-tap'));
	const buildId = await startBuild(page, 'Double tap chair');
	await page.waitForLoadState('networkidle');
	let saves = 0;
	// A slow answer keeps the first step change in flight while the second tap arrives.
	await page.route(`**/api/builds/${buildId}/setup`, async (route) => {
		if (route.request().method() === 'PATCH') {
			saves++;
			await new Promise((r) => setTimeout(r, 1500));
		}
		await route.continue();
	});
	const next = page.getByTestId('wizard-next');
	await next.click({ noWaitAfter: true });
	await next.click({ noWaitAfter: true, force: true });
	await expect(next).toBeDisabled();
	await expect(page).toHaveURL(/step=2/);
	await expect(heading(page, 'Options')).toBeVisible();
	await expect(next).toBeEnabled();
	await expect(page).toHaveURL(/step=2/);
	expect(saves).toBe(1);
});

test('navigation: Builds menu, back to the build on phones, chapter tabs', async ({ page }) => {
	const { chapterUrl, buildId } = await ownerWithBuild(page, 'nav');
	await page.setViewportSize({ width: 390, height: 844 });
	await page.waitForLoadState('networkidle');

	// Build tabs.
	await page.goto(`/builds/${buildId}`);
	const tabs = page.getByRole('navigation', { name: 'Build sections' });
	for (const t of [
		'Overview',
		'Design',
		'Print',
		'Files',
		'Finish',
		'Activity',
		'Stats',
		'Settings'
	])
		await expect(tabs.getByRole('link', { name: t, exact: true })).toBeVisible();
	await expect(tabs.getByRole('link', { name: 'Plates' })).toHaveCount(0);
	// Order: Overview, Design, Print, Files, Finish, Activity, Stats, Settings.
	expect((await tabs.getByRole('link').allTextContents()).map((t) => t.trim())).toEqual([
		'Overview',
		'Design',
		'Print',
		'Files',
		'Finish',
		'Activity',
		'Stats',
		'Settings'
	]);
	// A phone's bottom bar fits all eight without sideways scroll, targets at least 40px.
	const boxes = await tabs.getByRole('link').evaluateAll((els) =>
		els.map((e) => {
			const r = e.getBoundingClientRect();
			return { l: r.left, r: r.right, h: r.height };
		})
	);
	for (const b of boxes) {
		expect(b.l).toBeGreaterThanOrEqual(0);
		expect(b.r).toBeLessThanOrEqual(390.5);
		expect(b.h).toBeGreaterThanOrEqual(40);
	}
	await expect(tabs.getByRole('link', { name: 'Parts' })).toHaveCount(0);

	// The Builds menu lists this build with its progress, All builds and New build.
	await openNav(page);
	await page.getByTestId('builds-menu').click();
	const menu = page.getByTestId('builds-menu-panel');
	await expect(menu).toContainText('Test chair');
	await expect(menu.getByTestId('all-builds')).toBeVisible();
	await expect(menu.getByTestId('menu-new-build')).toBeVisible();
	await shot(page, `${SHOTS}/nav-builds-menu-390.png`);
	await page.getByTestId('builds-menu').click();
	await expect(page.getByRole('banner').getByTestId('nav-printers')).toBeVisible();
	await expect(page.getByRole('banner').getByTestId('nav-designs')).toBeVisible();
	await expect(menu).toHaveCount(0);
	// The Builds item is the highlighted one while inside a build.
	await expect(page.getByTestId('builds-menu')).toHaveClass(/\bon\b/);

	// On a phone the bottom bar leads back to the Overview from other tabs; Studio and Designs are
	// in the menu and lead back to the build.
	await page.goto(`/builds/${buildId}/print`);
	await expect(page.getByTestId('back-to-build')).toHaveCount(0);
	await tabs.getByRole('link', { name: 'Overview', exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`/builds/${buildId}$`));
	await openNav(page);
	await page.getByRole('banner').getByRole('link', { name: 'Studio' }).click();
	await expect(page).toHaveURL(/\/studio\?from=/);
	await expect(page.getByTestId('back-to-build-link')).toContainText('Test chair');
	await page.getByTestId('back-to-build-link').click();
	await expect(page).toHaveURL(new RegExp(`/builds/${buildId}$`));

	// Chapter page tabs.
	await page.goto(chapterUrl);
	const ct = page.getByRole('navigation', { name: 'Team sections' });
	for (const t of ['Builds', 'Members', 'Printers', 'Integrations'])
		await expect(ct.getByRole('link', { name: t, exact: true })).toBeVisible();
	await ct.getByRole('link', { name: 'Integrations' }).click();
	await expect(page.getByTestId('integrations-printers')).toBeVisible();
	await ct.getByRole('link', { name: 'Printers' }).click();
	await expect(page.getByTestId('printers-manage').first()).toBeVisible();
	await ct.getByRole('link', { name: 'Members' }).click();
	await expect(page.getByRole('heading', { name: 'Invite', exact: true })).toBeVisible();
});

test('the wizard header fits on phones: Skip setup is whole and nothing scrolls sideways', async ({
	page
}) => {
	await signUp(page, 'Wendy Narrow', uniqueEmail('wizfit'));
	await startBuild(page, 'Hospital-Memorial-Pediatric-Rehabilitation-Chair-Number-Seven');
	await page.waitForLoadState('networkidle');
	// Step 2 shows both Back and Continue, the widest the bar gets.
	await page.getByTestId('wizard-next').click();
	await expect(page).toHaveURL(/step=2/);
	await expect(page.getByTestId('wizard-back')).toBeVisible();
	await page.waitForLoadState('networkidle');
	for (const [w, scheme] of [
		[390, 'light'],
		[360, 'light'],
		[360, 'dark']
	] as const) {
		await page.emulateMedia({ colorScheme: scheme });
		await page.setViewportSize({ width: w, height: 800 });
		await page.waitForTimeout(100);
		// The Back / Continue bar stays inside the screen.
		const bar = (await page.getByTestId('wizard-next').locator('xpath=..').boundingBox())!;
		expect(bar.x, `button bar left edge at ${w}`).toBeGreaterThanOrEqual(0);
		expect(bar.x + bar.width, `button bar right edge at ${w}`).toBeLessThanOrEqual(w);
		await shot(page, `${SHOTS}/wizard-bar-${w}-${scheme}.png`);
		const skip = page.getByTestId('skip-setup');
		await expect(skip).toBeVisible();
		const box = (await skip.boundingBox())!;
		expect(box.x, `skip left edge at ${w}`).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width, `skip right edge at ${w}`).toBeLessThanOrEqual(w);
		expect(
			await skip.evaluate((e) => e.scrollWidth <= e.clientWidth),
			`skip text whole at ${w}`
		).toBe(true);
		expect(
			await page.evaluate(
				() => document.documentElement.scrollWidth - document.documentElement.clientWidth
			),
			`sideways scroll at ${w}`
		).toBeLessThanOrEqual(0);
	}
});
