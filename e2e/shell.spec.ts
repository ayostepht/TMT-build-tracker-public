import { expect, newClientContext, test } from './fixtures';
import {
	closeTip,
	createBuild,
	filamentRow,
	openFilament,
	openTip,
	invite,
	joinViaInvite,
	startBuild,
	toSetupStep,
	createChapter,
	openNav,
	ownerWithBuild,
	rows,
	signUp,
	uniqueEmail,
	shot,
	SHOTS_ON
} from './helpers';
import { badgeOf, chooseStatus, closeSheets } from './status-helpers';
import type { Page } from '@playwright/test';

// Phone shell (Stage 2): one-row top bar, one-line build header, bottom tab bar, error page,
// "All builds", completed steps folded on Finish. Screenshots (SHOTS_DIR set) go to the stage2-app-shell folder.
const SHOTS = 'stage2-app-shell';

const overflow = (page: Page) =>
	page.evaluate(() => ({
		scroll: document.documentElement.scrollWidth,
		client: document.documentElement.clientWidth
	}));

test.describe('phone', () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

	test('top bar is one row, the build header a title row and four cards, eight tabs sit in a bottom bar', async ({
		page
	}) => {
		const { buildId } = await ownerWithBuild(page, 'shell');
		await page.goto(`/builds/${buildId}/print`);
		await page.waitForLoadState('networkidle');

		const m = await page.evaluate(() => {
			const r = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
			const bar = r('.tb-in');
			const links = [...document.querySelectorAll('.tb-in a')].map((a) => {
				const b = a.getBoundingClientRect();
				return { l: b.left, r: b.right, w: b.width, h: b.height };
			});
			const first = document.querySelector('section[id^="plate-"] h2')!.getBoundingClientRect();
			const tool = r('[role="toolbar"]');
			return {
				vh: innerHeight,
				topbar: r('.topbar').height,
				header: r('header.head').height,
				barTop: bar.top,
				barH: bar.height,
				links,
				firstContentTop: Math.round(first.top + scrollY),
				toolbarH: Math.round(tool.height)
			};
		});
		console.log('PRINT-METRICS', JSON.stringify(m));
		expect(m.topbar, 'one-row top bar').toBeLessThanOrEqual(56);
		expect(m.header, 'title row plus the four cards').toBeLessThanOrEqual(130);
		expect(m.links).toHaveLength(8);
		expect(m.toolbarH, 'the Print tab toolbar is measured and has height').toBeGreaterThan(0);
		for (const l of m.links) {
			expect(l.l).toBeGreaterThanOrEqual(0);
			expect(l.r).toBeLessThanOrEqual(390.5);
			expect(l.h).toBeGreaterThanOrEqual(40);
			expect(l.w).toBeGreaterThanOrEqual(40);
		}
		// The bar hugs the bottom edge of the screen.
		expect(Math.round(m.barTop + m.barH)).toBe(m.vh);
		// Content share while scrolled: the bottom bar and the sticky toolbar are the pinned parts.
		const share = (m.vh - m.barH - m.toolbarH) / m.vh;
		console.log('PRINT-CONTENT-SHARE', share.toFixed(3));
		await shot(page, `${SHOTS}/print-390-light.png`);
	});

	test('"About this build" opens on tap; menu panel reaches every nav item', async ({ page }) => {
		const { buildId } = await ownerWithBuild(page, 'shellmenu');
		await page.goto(`/builds/${buildId}`);
		await page.waitForLoadState('networkidle');
		// Nothing printing, nothing to reprint: the tip holds the facts but no printing / reprint line.
		const idle = await openTip(page, 'About this build');
		await expect(page.getByTestId('header-details-list')).not.toContainText('printing');
		await expect(page.getByTestId('header-details-list')).not.toContainText('to reprint');
		await closeTip(page, idle);
		await page.goto(`/builds/${buildId}/print`);
		await page.waitForLoadState('networkidle');
		await page.getByTestId('plate-start').first().click();
		await expect(page.locator('.toast').first()).toBeVisible();
		await page.goto(`/builds/${buildId}`);
		await page.waitForLoadState('networkidle');
		await expect(page.getByTestId('header-details-list')).toBeHidden();
		const tip = await openTip(page, 'About this build');
		await expect(page.getByTestId('header-details-list')).toContainText('1 printing');
		await expect(tip).toBeVisible();
		await shot(page, `${SHOTS}/overview-details-390-light.png`);
		// A second tap on the button closes it again.
		await page.getByRole('button', { name: 'About this build', exact: true }).click();
		await expect(page.getByTestId('header-details-list')).toBeHidden();

		await expect(page.getByTestId('nav-studio')).toBeHidden();
		await openNav(page);
		for (const id of ['builds-menu', 'nav-studio', 'nav-designs', 'account-menu'])
			await expect(page.getByTestId(id)).toBeVisible();
		await shot(page, `${SHOTS}/menu-390-light.png`);
		// A tap outside closes the panel.
		await page.mouse.click(195, 770);
		await expect(page.getByTestId('nav-studio')).toBeHidden();
	});

	for (const width of [360, 390]) {
		test(`no sideways scroll at ${width}px on Overview, Print, Files, Finish, Activity, Settings`, async ({
			page
		}) => {
			const { buildId } = await ownerWithBuild(page, `ov${width}`);
			await page.setViewportSize({ width, height: 844 });
			for (const path of ['', '/print', '/files', '/finish', '/activity', '/settings']) {
				await page.goto(`/builds/${buildId}${path}`);
				await page.waitForLoadState('networkidle');
				const o = await overflow(page);
				expect(o.scroll, `${path || 'overview'} at ${width}`).toBeLessThanOrEqual(o.client);
				const links = await page.locator('.tb-in a').evaluateAll((els) =>
					els.map((e) => {
						const b = e.getBoundingClientRect();
						return { l: b.left, r: b.right, h: b.height };
					})
				);
				expect(links).toHaveLength(8);
				for (const l of links) {
					expect(l.l).toBeGreaterThanOrEqual(0);
					expect(l.r).toBeLessThanOrEqual(width + 0.5);
					expect(l.h).toBeGreaterThanOrEqual(40);
				}
			}
			await shot(page, `${SHOTS}/settings-${width}-light.png`);
		});
	}
});

test('error page: styled 404 inside the app and outside it, no stack trace', async ({
	page,
	browser
}) => {
	await signUp(page, 'Erin Error', uniqueEmail('err'));
	await page.goto('/builds/no-such-build');
	const err = page.getByTestId('error-page');
	await expect(err).toBeVisible();
	await expect(err.getByRole('heading', { name: 'Page not found' })).toBeVisible();
	await expect(err.getByTestId('error-home')).toHaveText('Back to builds');
	// The app's top bar stays.
	await expect(
		page.getByRole('banner').getByRole('link', { name: 'TMT Build Tracker' })
	).toBeVisible();
	await expect(err).not.toContainText(/at \w+ \(|\.ts:\d+|Error:/);
	await shot(page, `${SHOTS}/error-1440-light.png`);
	await page.setViewportSize({ width: 390, height: 844 });
	await shot(page, `${SHOTS}/error-390-light.png`);
	await page.emulateMedia({ colorScheme: 'dark' });
	await shot(page, `${SHOTS}/error-390-dark.png`);
	await err.getByTestId('error-home').click();
	await expect(page).toHaveURL(/\/teams\//);

	// Signed out, on a URL no route matches: the same page, with a way to sign in.
	const ctx = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': '10.8.8.8' } });
	const anon = await ctx.newPage();
	const res = await anon.goto('/no/such/page');
	expect(res?.status()).toBe(404);
	await expect(anon.getByTestId('error-page')).toBeVisible();
	await expect(anon.getByTestId('error-login')).toBeVisible();
	await ctx.close();
});

test('All builds lists every chapter and My builds, grouped; Designs is in the nav', async ({
	page
}) => {
	await signUp(page, 'Gale Groups', uniqueEmail('groups'));
	await createBuild(page, 'Solo chair', null);
	await createChapter(page, 'Group chapter');
	await createBuild(page, 'Shared chair', null);

	await page.goto('/builds');
	await page.waitForLoadState('networkidle');
	const groups = page.getByTestId('builds-group');
	await expect(groups).toHaveCount(2);
	await expect(groups.nth(0)).toContainText('Group chapter');
	await expect(groups.nth(0)).toContainText('Shared chair');
	await expect(groups.nth(1)).toContainText('My builds');
	await expect(groups.nth(1)).toContainText('Solo chair');
	await shot(page, `${SHOTS}/all-builds-1440-light.png`);

	await page.getByTestId('builds-menu').click();
	await page.getByTestId('all-builds').click();
	await expect(page).toHaveURL(/\/builds$/);
	await expect(page.getByTestId('builds-menu')).toHaveClass(/\bon\b/);
	await page.getByTestId('nav-designs').click();
	await expect(page).toHaveURL(/\/designs/);
	await expect(page.getByTestId('nav-designs')).toHaveAttribute('aria-current', 'page');
});

test('Finish folds steps that were done when the page opened', async ({ page }) => {
	const { buildId } = await ownerWithBuild(page, 'fold');
	await page.goto(`/builds/${buildId}/finish`);
	await page.waitForLoadState('networkidle');
	await expect(page.getByTestId('toggle-done-steps')).toHaveCount(0);
	const step = page.locator('.astep').first();
	const key = await step.getAttribute('data-step');
	await step.getByRole('button', { name: 'Mark step done' }).click();
	await step.getByRole('button', { name: 'Mark done anyway' }).click();
	// Still there right after the tap, so the tap visibly worked.
	await expect(step).toHaveAttribute('data-done', 'true');
	await page.reload();
	await page.waitForLoadState('networkidle');
	const toggle = page.getByTestId('toggle-done-steps');
	await expect(toggle).toHaveText('Show 1 completed step');
	await expect(page.locator(`.astep[data-step="${key}"]`)).toHaveCount(0);
	await toggle.click();
	await expect(toggle).toHaveText('Hide completed steps');
	await expect(page.locator(`.astep[data-step="${key}"]`)).toBeVisible();
});

// Screenshots of the shell across sizes and themes: SHOTS_DIR=<folder> npx playwright test shell
test('screenshots: builds list, Overview, Print, error, toast', async ({ page }) => {
	test.skip(!SHOTS_ON, 'set SHOTS_DIR to write screenshots');
	test.setTimeout(240_000);
	const { buildId, chapterUrl } = await ownerWithBuild(page, 'shots');
	const sizes: [number, number][] = [
		[390, 844],
		[360, 800],
		[1440, 900],
		[1920, 1080],
		[2560, 1440]
	];
	for (const scheme of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme: scheme });
		for (const [w, h] of sizes) {
			if (scheme === 'dark' && w === 360) continue;
			await page.setViewportSize({ width: w, height: h });
			const tag = `${w}-${scheme}`;
			for (const [name, url] of [
				['builds', chapterUrl],
				['all-builds', '/builds'],
				['overview', `/builds/${buildId}`],
				['print', `/builds/${buildId}/print`],
				['finish', `/builds/${buildId}/finish`],
				['error', '/builds/nope']
			]) {
				await page.goto(url);
				await page.waitForLoadState('networkidle');
				await shot(page, `${SHOTS}/${name}-${tag}.png`);
			}
		}
	}
	// A toast on Print (phone and desktop).
	for (const [w, h] of [
		[390, 844],
		[1440, 900]
	]) {
		await page.setViewportSize({ width: w, height: h });
		await page.emulateMedia({ colorScheme: 'light' });
		await page.goto(`/builds/${buildId}/print`);
		await page.waitForLoadState('networkidle');
		// a part's own status is in its details sheet; the toast needs the sheet closed again
		await chooseStatus(await badgeOf(rows(page).first()), 'Printed');
		await closeSheets(page);
		await expect(page.locator('.toast').first()).toBeVisible();
		await shot(page, `${SHOTS}/toast-${w}-light.png`);
		await page.locator('.toast-x').first().click();
	}
});

// ---- Stage 2 wave B ----
const SHOTS_B = 'stage2b-app-shell';

test('invites default to editor, copy the link, and removing a member asks first', async ({
	page,
	browser,
	context
}) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
	const { chapterUrl } = await ownerWithBuild(page, 'invites');
	await page.goto(chapterUrl);
	await page.getByRole('link', { name: 'Members', exact: true }).click();
	await page.waitForLoadState('networkidle');
	await expect(page.locator('form[action="?/invite"]').getByLabel('Role')).toHaveValue('editor');
	await shot(page, `${SHOTS_B}/invite-form-${page.viewportSize()!.width}.png`);

	const email = uniqueEmail('invitee');
	const link = await invite(page, email, 'editor');
	await page.getByTestId('copy-invite').click();
	await expect(page.getByTestId('copy-invite')).toHaveText('Copied');
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
	await shot(page, `${SHOTS_B}/invite-copied-${page.viewportSize()!.width}.png`);

	const joined = await joinViaInvite(browser, link, 'Ed Editor', email);
	await joined.context.close();
	await page.reload();
	const row = page.getByTestId('member-row').filter({ hasText: 'Ed Editor' });
	await row.getByTestId('remove-member').click();
	const dlg = page.getByTestId('remove-member-dialog');
	await expect(dlg).toContainText('Remove Ed Editor?');
	// Destructive dialog: Cancel has focus, so a stray Enter cancels and the member stays.
	await expect(dlg.getByRole('button', { name: 'Cancel' })).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(dlg).toHaveCount(0);
	await expect(row).toHaveCount(1);
	await expect(row.getByTestId('remove-member')).toBeFocused();
	await row.getByTestId('remove-member').click();
	await shot(page, `${SHOTS_B}/remove-member-${page.viewportSize()!.width}.png`);
	await dlg.getByRole('button', { name: 'Cancel' }).click();
	await expect(dlg).toHaveCount(0);
	await expect(row).toHaveCount(1);
	await expect(row.getByTestId('remove-member')).toBeFocused();
	await row.getByTestId('remove-member').click();
	await expect(page.getByTestId('confirm-remove-member')).toHaveClass(/danger/);
	await page.getByTestId('confirm-remove-member').click();
	await expect(page.getByTestId('member-row').filter({ hasText: 'Ed Editor' })).toHaveCount(0);
});

test('invite link: a masked hint of the invited address on the invite and sign-in pages', async ({
	page,
	browser
}) => {
	const { chapterUrl } = await ownerWithBuild(page, 'invhint');
	await page.goto(chapterUrl);
	const email = uniqueEmail('hint');
	const link = await invite(page, email, 'viewer');
	const path = new URL(link).pathname;
	const loginUrl = `/login?redirect=${encodeURIComponent(path)}`;
	const [local, domain] = email.split('@');
	const masked = `${local[0]}•••@${domain}`;

	const ctx = await newClientContext(browser);
	const guest = await ctx.newPage();
	// The full address is in neither the served HTML nor the page's serialized data.
	const noFullAddress = async (url: string) => {
		const [pathname, query] = url.split('?');
		const html = await guest.request.get(url);
		expect(await html.text()).not.toContain(email);
		const data = await guest.request.get(`${pathname}/__data.json${query ? `?${query}` : ''}`);
		if (data.ok()) expect(await data.text()).not.toContain(email);
	};
	const hintIsMasked = async () => {
		const hint = guest.getByTestId('invite-email-hint');
		await expect(hint).toContainText(masked);
		await expect(hint).not.toContainText(email);
		expect(await guest.content()).not.toContain(email);
		expect(decodeURIComponent(guest.url())).not.toContain(email);
	};

	// The invite page, signed out: only the masked hint.
	await guest.goto(path);
	await guest.waitForLoadState('networkidle');
	await hintIsMasked();
	await noFullAddress(path);

	// Sign in from the invite link: the sign-in page shows the hint too.
	await guest.getByRole('link', { name: 'Sign in' }).click();
	await expect(guest).toHaveURL(/\/login\?redirect=/);
	await guest.waitForLoadState('networkidle');
	await hintIsMasked();
	await noFullAddress(loginUrl);

	// Plain sign-in: no hint.
	await guest.goto('/login');
	await guest.waitForLoadState('networkidle');
	await expect(guest.getByTestId('invite-email-hint')).toHaveCount(0);

	// An unknown invitation id: no hint on either page.
	for (const unknown of [
		'/invite/no-such-invite',
		`/login?redirect=${encodeURIComponent('/invite/no-such-invite')}`
	]) {
		await guest.goto(unknown);
		await guest.waitForLoadState('networkidle');
		await expect(guest.getByTestId('invite-email-hint')).toHaveCount(0);
	}

	// A different signed-in account keeps the masked address, not the hint wording.
	const other = await newClientContext(browser);
	const op = await other.newPage();
	await signUp(op, 'Otto Other', uniqueEmail('hint-other'), path);
	await expect(op.getByTestId('invite-masked-email')).toHaveText(masked);
	expect(await op.content()).not.toContain(email);
	await other.close();
	await ctx.close();

	// Once the invitation is accepted, neither page shows a hint.
	const joined = await joinViaInvite(browser, link, 'Pat Hint', email);
	await joined.context.close();
	const anon = await newClientContext(browser);
	const used = await anon.newPage();
	for (const url of [path, loginUrl]) {
		await used.goto(url);
		await used.waitForLoadState('networkidle');
		await expect(used.getByTestId('invite-email-hint')).toHaveCount(0);
		expect(await used.content()).not.toContain(email);
	}
	await anon.close();
});

test('members: an owner changes a role and sees it confirmed; no Remove on their own row', async ({
	page,
	browser
}) => {
	const { chapterUrl, buildId } = await ownerWithBuild(page, 'roles');
	await page.goto(chapterUrl);
	const email = uniqueEmail('rolee');
	const link = await invite(page, email, 'editor');
	const joined = await joinViaInvite(browser, link, 'Rae Roles', email);
	await page.reload();
	await page.waitForLoadState('networkidle');

	// Role names are capitalised in the select; the signed-in owner has no Remove button.
	const own = page.getByTestId('member-row').filter({ hasText: 'Olive Owner' });
	await expect(own.getByTestId('remove-member')).toHaveCount(0);
	const sel = page.getByRole('combobox', { name: 'Role of Rae Roles' });
	await expect(sel.getByRole('option')).toHaveText(['Owner', 'Editor', 'Viewer']);
	await expect(sel).toHaveValue('editor');
	await expect(page.getByTestId('role-changed')).toHaveCount(0);

	await sel.selectOption('viewer');
	await expect(page.getByTestId('role-changed')).toHaveText('Role changed');
	await expect(sel).toHaveValue('viewer');
	await page.reload();
	await expect(page.getByRole('combobox', { name: 'Role of Rae Roles' })).toHaveValue('viewer');

	// The member's own view of the change: a viewer sees the read-only notes in build Settings.
	await joined.page.goto(`/builds/${buildId}/settings`);
	await joined.page.waitForLoadState('networkidle');
	await expect(joined.page.getByTestId('setup-readonly-note')).toBeVisible();
	await expect(joined.page.getByTestId('rerun-setup')).toHaveCount(0);
	await expect(joined.page.getByTestId('delete-owner-note')).toBeVisible();
	// ...and the members page tells a non-owner why there is nothing to change.
	await joined.page.goto(`${new URL(chapterUrl).pathname}/members`);
	await expect(joined.page.getByTestId('members-owner-note')).toBeVisible();
	await expect(joined.page.getByRole('combobox', { name: /^Role of / })).toHaveCount(0);
	await joined.context.close();
});

test('members: a role change that the server refuses snaps back and shows the error', async ({
	page
}) => {
	const { chapterUrl } = await ownerWithBuild(page, 'lastowner');
	await page.goto(chapterUrl);
	await page.getByRole('link', { name: 'Members', exact: true }).click();
	await expect(page).toHaveURL(/\/members$/);
	await page.waitForLoadState('networkidle');
	const sel = page.getByRole('combobox', { name: 'Role of Olive Owner' });
	await expect(sel).toHaveValue('owner');
	// The only owner cannot demote themselves.
	await sel.selectOption('viewer');
	await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toBeVisible();
	await expect(page.getByTestId('role-changed')).toHaveCount(0);
	await expect(sel).toHaveValue('owner');
});

test('wizard: the default MakeGood profile counts as the bed, so Continue works without a printer', async ({
	page
}) => {
	await signUp(page, 'Wanda Wizard', uniqueEmail('wizard-block'));
	await startBuild(page, 'Profile chair');
	await toSetupStep(page, 4);
	await expect(page.getByTestId('layout-name')).toContainText("MakeGood's Bambu X1 / P1 / A1");
	await expect(page.getByTestId('layout-bed')).toContainText('Bambu X1 / P1 / A1 (256 × 256 mm)');
	await expect(page.getByTestId('printer-line')).not.toContainText('No bed chosen yet');
	await expect(page.getByTestId('wizard-blocker')).toHaveCount(0);
	await expect(page.getByTestId('wizard-next')).toBeEnabled();
	await shot(page, `${SHOTS_B}/wizard-profile-bed-${page.viewportSize()!.width}.png`);
	// Continue reaches Export, and the wizard can finish.
	await page.getByTestId('wizard-next').click();
	await expect(page.getByTestId('wizard-done')).toBeEnabled();
	await page.getByTestId('wizard-done').click();
	await expect(page.getByTestId('setup-done')).toBeVisible();
	// "Arrange for my bed" still takes a real printer.
	await page.goto(`${page.url().split('?')[0]}?step=4`);
	await page.waitForLoadState('networkidle');
	await page.getByTestId('plate-layout').selectOption({ label: 'Arrange for my bed' });
	await page.getByTestId('bed-preset-256x256').click();
	await page.getByTestId('arrange-bed').click();
	await expect(page.getByTestId('layout-name')).toContainText('Arranged for');
	await expect(page.getByTestId('wizard-next')).toBeEnabled();
});

test('a build started from a design goes through the setup wizard', async ({ page }) => {
	const { buildId } = await ownerWithBuild(page, 'design-wizard');
	const saved = await page.request.post('/api/designs', {
		data: { buildId, name: `Wizard design ${Date.now().toString(36)}` }
	});
	expect(saved.ok()).toBe(true);
	const { id: designId } = (await saved.json()) as { id: string };
	const view0 = (await (await page.request.get(`/api/builds/${buildId}/view`)).json()) as {
		build: { organizationId: string; templateId: string };
	};
	const res = await page.request.post('/api/builds', {
		data: {
			organizationId: view0.build.organizationId,
			templateId: view0.build.templateId,
			designId,
			name: 'From a design'
		}
	});
	expect(res.ok()).toBe(true);
	const { id } = (await res.json()) as { id: string };
	const view = (await (await page.request.get(`/api/builds/${id}/view`)).json()) as {
		build: { setupStep: number | null };
	};
	// Colors come from the design, so the wizard starts at Options or Files, not Template.
	expect([2, 4]).toContain(view.build.setupStep);
	await page.goto(`/builds/${id}/setup`);
	await page.waitForLoadState('networkidle');
	await expect(page.getByTestId('setup-wizard')).toBeVisible();
	await expect(page.getByTestId('setup-step-1')).toHaveClass(/done/);
});

test('Settings: spools fit their card, colors point to Design', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	const { buildId } = await ownerWithBuild(page, 'settings');
	await page.goto(`/builds/${buildId}/settings`);
	await page.waitForLoadState('networkidle');
	await expect(page.getByTestId('change-colors')).toBeVisible();
	const bad = await page.evaluate(() => {
		const card = document
			.querySelector('[data-testid="settings-filament"]')!
			.getBoundingClientRect();
		return [...document.querySelectorAll('[data-testid="settings-filament"] input')].filter(
			(i) => i.getBoundingClientRect().right > card.right + 0.5
		).length;
	});
	expect(bad).toBe(0);
	if (SHOTS_ON) {
		for (const scheme of ['light', 'dark'] as const) {
			await page.emulateMedia({ colorScheme: scheme });
			await shot(page, `${SHOTS_B}/settings-1440-${scheme}.png`, { fullPage: true });
		}
		await page.setViewportSize({ width: 390, height: 844 });
		await shot(page, `${SHOTS_B}/settings-390-dark.png`, { fullPage: true });
		await page.emulateMedia({ colorScheme: 'light' });
		await shot(page, `${SHOTS_B}/settings-390-light.png`, { fullPage: true });
	}
});

test.describe('toast on a phone', () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

	test('sits just above the bottom bar, never over it or the build header', async ({ page }) => {
		const { buildId } = await ownerWithBuild(page, 'toast');
		await page.goto(`/builds/${buildId}/print`);
		await page.waitForLoadState('networkidle');
		await page.getByTestId('plate-start').first().click();
		const toast = page.locator('.toast').first();
		await expect(toast).toBeVisible();
		const m = await page.evaluate(() => {
			const t = document.querySelector('.toast')!.getBoundingClientRect();
			const bar = document.querySelector('nav.tabs[data-bottom] .tb-in')!.getBoundingClientRect();
			const head = document.querySelector('header.head')!.getBoundingClientRect();
			return { toastTop: t.top, toastBottom: t.bottom, barTop: bar.top, headBottom: head.bottom };
		});
		expect(m.toastBottom).toBeLessThanOrEqual(m.barTop);
		expect(m.toastBottom).toBeGreaterThan(m.barTop - 24);
		expect(m.toastTop).toBeGreaterThan(m.headBottom);
		await shot(page, `${SHOTS_B}/toast-390-light.png`);
		if (SHOTS_ON) {
			await page.emulateMedia({ colorScheme: 'dark' });
			await shot(page, `${SHOTS_B}/toast-390-dark.png`);
		}
	});
});

test('the app mark sits beside the name and the top bar stays one row at 360 px', async ({
	page
}) => {
	test.setTimeout(90_000);
	const { buildId } = await ownerWithBuild(page, 'mark');
	const dir = 'stage3-app-shell';
	for (const [w, h] of [
		[360, 844],
		[390, 844],
		[1440, 900]
	] as const) {
		for (const scheme of ['light', 'dark'] as const) {
			await page.setViewportSize({ width: w, height: h });
			await page.emulateMedia({ colorScheme: scheme });
			await page.goto(`/builds/${buildId}/print`);
			await page.waitForLoadState('networkidle');
			const mark = page.locator('.topbar .app-mark');
			await expect(mark).toBeVisible();
			await expect
				.poll(() => mark.evaluate((i: HTMLImageElement) => i.naturalWidth))
				.toBeGreaterThan(0);
			const m = await page.evaluate(() => {
				const r = (s: string) => document.querySelector(s)!.getBoundingClientRect();
				const sel = document.querySelector('.chapter-slot')!.getBoundingClientRect();
				return {
					topbar: r('.topbar').height,
					mark: r('.topbar .app-mark').width,
					brandRight: r('.shell-brand').right,
					slotLeft: sel.left,
					toggleRight: r('.navtoggle').right
				};
			});
			if (w < 760) {
				expect(m.topbar, `one-row top bar at ${w}`).toBeLessThanOrEqual(56);
				expect(m.brandRight).toBeLessThanOrEqual(m.slotLeft + 0.5);
				expect(m.toggleRight).toBeLessThanOrEqual(w);
			}
			expect(m.mark).toBe(w >= 1440 ? 32 : 28);
			const o = await overflow(page);
			expect(o.scroll).toBeLessThanOrEqual(o.client);
			await shot(page, `${dir}/topbar-${w}-${scheme}.png`, {
				clip: { x: 0, y: 0, width: w, height: 140 }
			});
		}
	}
});

const rootScrollPadding = (page: Page) =>
	page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingBottom);

// r47: footer links and the compact Overview filament list.
test.describe('footer and compact Overview (phone)', () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

	test('footer links resolve and sit above the bottom tab bar', async ({ page }) => {
		const { buildId } = await ownerWithBuild(page, 'footer');
		await page.goto(`/builds/${buildId}`);
		await page.waitForLoadState('networkidle');
		const footer = page.getByTestId('app-footer');
		await footer.scrollIntoViewIfNeeded();
		await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
		for (const id of ['footer-help', 'footer-about', 'footer-privacy', 'footer-terms'])
			await expect(page.getByTestId(id)).toBeVisible();
		const m = await page.evaluate(() => ({
			footerBottom: document.querySelector('[data-testid="app-footer"]')!.getBoundingClientRect()
				.bottom,
			barTop: document.querySelector('.tb-in')!.getBoundingClientRect().top,
			linkH: document.querySelector('[data-testid="footer-help"]')!.getBoundingClientRect().height
		}));
		expect(m.footerBottom, 'footer is not under the tab bar').toBeLessThanOrEqual(m.barTop + 0.5);
		expect(m.linkH).toBeGreaterThanOrEqual(44);
		await page.getByTestId('footer-about').click();
		await expect(page).toHaveURL(/\/about$/);
		await page.goBack();
		await page.getByTestId('footer-terms').click();
		await expect(page).toHaveURL(/\/terms$/);
	});

	test('scroll padding keeps a scrolled-to or focused element above the bottom tab bar', async ({
		page
	}) => {
		const { buildId, chapterUrl } = await ownerWithBuild(page, 'scrollpad');
		await page.goto(`/builds/${buildId}/print`);
		await page.waitForLoadState('networkidle');
		const barTop = () =>
			page.evaluate(
				() => document.querySelector('nav.tabs[data-bottom] .tb-in')!.getBoundingClientRect().top
			);
		const padding = () =>
			page.evaluate(() => {
				const bar = document.querySelector('nav.tabs[data-bottom] .tb-in')!.getBoundingClientRect();
				return {
					pad: parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom),
					bar: bar.height
				};
			});
		await expect(page.locator('nav.tabs[data-bottom] .tb-in')).toBeVisible();
		const p = await padding();
		expect(p.pad, 'scroll-padding-bottom covers the bar').toBeGreaterThanOrEqual(p.bar);

		const terms = page.getByTestId('footer-terms');
		await expect(terms).toBeAttached();
		const bottomAfter = async (how: 'scroll' | 'focus') => {
			await page.evaluate(() => window.scrollTo(0, 0));
			await terms.evaluate((el, h) => {
				if (h === 'scroll') el.scrollIntoView({ block: 'nearest' });
				else (el as HTMLElement).focus();
			}, how);
			return terms.evaluate((el) => el.getBoundingClientRect().bottom);
		};
		for (const how of ['scroll', 'focus'] as const) {
			const bottom = await bottomAfter(how);
			expect(bottom, `${how}: the link ends above the tab bar`).toBeLessThanOrEqual(
				(await barTop()) + 0.5
			);
		}

		// No bar on a page without the build tabs: no scroll padding.
		await page.goto(chapterUrl);
		await page.waitForLoadState('networkidle');
		await expect(page.locator('nav.tabs[data-bottom]')).toHaveCount(0);
		expect(await rootScrollPadding(page)).toMatch(/^(auto|0px)$/);

		// Desktop width, same build page: the bar is gone and so is the padding.
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`/builds/${buildId}/print`);
		await page.waitForLoadState('networkidle');
		expect(await rootScrollPadding(page)).toMatch(/^(auto|0px)$/);
	});

	test('Overview: compact filament rows, spool + opens from the row and saves', async ({
		page
	}) => {
		const { buildId } = await ownerWithBuild(page, 'ovspool');
		await page.goto(`/builds/${buildId}`);
		await page.waitForLoadState('networkidle');
		const rows = page.getByTestId('filament-tile');
		expect(await rows.count()).toBeGreaterThanOrEqual(2);
		const first = rows.first();
		expect((await first.boundingBox())!.height, 'about two lines').toBeLessThanOrEqual(92);
		const o = await overflow(page);
		expect(o.scroll).toBeLessThanOrEqual(o.client);
		await expect(filamentRow(first)).toHaveAttribute('aria-expanded', 'false');
		// Phones keep the spool controls behind the row.
		await expect(first.getByTestId('spool-add')).toHaveCount(0);
		await expect(first.getByTestId('spool-total')).toHaveCount(0);
		// A tap that lands before the page has hydrated is lost: openFilament retries until the row is open.
		await openFilament(first);
		await expect(first.getByTestId('spool-total')).toBeVisible();
		await expect(first.getByTestId('spool-add')).toBeVisible();
		const o1 = await overflow(page);
		expect(o1.scroll, 'opened row fits').toBeLessThanOrEqual(o1.client);
		const before = await first.getByTestId('spool-total').innerText();
		await first.getByTestId('spool-add').click();
		await expect(first.getByTestId('spool-form')).toBeVisible();
		await first.getByTestId('spool-kg').fill('2');
		await first.getByTestId('spool-save').click();
		await expect(first.getByTestId('spool-add-row')).toHaveCount(1);
		await expect(first.getByTestId('spool-total')).not.toHaveText(before);
		const o2 = await overflow(page);
		expect(o2.scroll).toBeLessThanOrEqual(o2.client);
	});
});

test('Overview on desktop shows the spools total and + in every filament row', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	const { buildId } = await ownerWithBuild(page, 'ovwide');
	await page.goto(`/builds/${buildId}`);
	await page.waitForLoadState('networkidle');
	const rows = page.getByTestId('filament-tile');
	const n = await rows.count();
	expect(n).toBeGreaterThanOrEqual(2);
	for (let i = 0; i < n - 1; i++) await expect(rows.nth(i).getByTestId('spool-add')).toBeVisible();
	expect((await rows.first().boundingBox())!.height).toBeLessThanOrEqual(80);
	// The total, stock and switch are in the expanded row, not on the compact one.
	await expect(rows.first().getByTestId('spool-total')).toHaveCount(0);
	await openFilament(rows.first());
	await expect(rows.first().getByTestId('spool-total')).toBeVisible();
	await expect(rows.first().getByTestId('filament-on-hand')).toBeVisible();
});

test('Help is a top-level item after Stats on phones, 44px tall, current on /help', async ({
	page
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await signUp(page, 'Help Nav', uniqueEmail('helpnav390'));
	await openNav(page);
	const labels = await page.locator('nav[aria-label="Main"] > a').allInnerTexts();
	expect(labels.at(-1)).toBe('Help');
	expect(labels.slice(-2, -1)[0]).toBe('Stats');
	expect(labels.slice(-3, -2)[0]).toMatch(/^Printers/);
	for (const link of await page.locator('nav[aria-label="Main"] .navlink').all())
		expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
	await expect(page.locator('#menu-account a', { hasText: /^(Help|About)$/ })).toHaveCount(0);
	await page.getByTestId('help-link').click();
	await expect(page).toHaveURL(/\/help$/);
	await openNav(page);
	await expect(page.getByTestId('help-link')).toHaveAttribute('aria-current', 'page');
});

// The bar sits in a max-width container, so the fit follows the bar, not the viewport. A long
// chapter name and a long user name must stay on one row.
test.describe('desktop top bar fit', () => {
	test('one row at 1024, 1100, 1280, 1440 and 1920 px', async ({ page }) => {
		test.setTimeout(150_000);
		const OUT = 'r49-shots-shell';
		await page.setViewportSize({ width: 1440, height: 900 });
		await signUp(page, 'Helpful Maker With Long Name', uniqueEmail('helpfit'));
		await createChapter(page, 'Northern Valley Volunteers Chapter of Makers');

		for (const w of [761, 800, 900, 1024, 1100, 1280, 1440, 1920]) {
			await page.setViewportSize({ width: w, height: 800 });
			await page.goto('/help');
			await page.waitForLoadState('networkidle');
			const m = await page.locator('header.topbar').evaluate((el) => {
				const tops: number[] = [];
				for (const c of el.querySelectorAll('.navlink, .shell-brand, .chapter-slot')) {
					const r = c.getBoundingClientRect();
					if (r.width) tops.push(Math.round(r.top));
				}
				return {
					spread: Math.max(...tops) - Math.min(...tops),
					h: el.getBoundingClientRect().height,
					bar: Math.round(el.getBoundingClientRect().width),
					selectW: Math.round(
						el.querySelector('.chapter select')?.getBoundingClientRect().width ?? 0
					),
					sw: document.documentElement.scrollWidth
				};
			});
			await shot(page, `${OUT}/topbar-${w}.png`, { clip: { x: 0, y: 0, width: w, height: 140 } });
			if (w >= 1440)
				expect
					.soft(m.selectW, `chapter select uses the spare room at ${w}`)
					.toBeGreaterThanOrEqual(160);
			expect.soft(m.sw, `no sideways scroll at ${w}`).toBeLessThanOrEqual(w);
			expect.soft(m.spread, `one row at ${w} (bar ${m.bar}px)`).toBeLessThanOrEqual(8);
			expect.soft(m.h, `bar height at ${w}`).toBeLessThanOrEqual(64);
		}
	});
});

test('r48 shell shots', async ({ page }) => {
	test.skip(!SHOTS_ON, 'set SHOTS_DIR to write screenshots');
	const OUT = 'r48-shots-shell';
	await signUp(page, 'Helpful Maker With Long Name', uniqueEmail('r48shots'));
	await createChapter(page, 'Northern Valley Volunteers Chapter of Makers');
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/builds');
	await page.waitForLoadState('networkidle');
	await openNav(page);
	await shot(page, `${OUT}/phone-menu-390.png`);
	for (const w of [1024, 1280, 1440]) {
		await page.setViewportSize({ width: w, height: 700 });
		await page.goto('/help');
		await page.waitForLoadState('networkidle');
		await shot(page, `${OUT}/topbar-${w}.png`, { clip: { x: 0, y: 0, width: w, height: 140 } });
	}
});

test('r49 Help shots', async ({ page }) => {
	test.skip(!SHOTS_ON, 'set SHOTS_DIR to write screenshots');
	await signUp(page, 'Help Shots', uniqueEmail('r49help'));
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/help#connect-printer');
	await page.waitForLoadState('networkidle');
	await page.locator('#connect-printer').scrollIntoViewIfNeeded();
	await shot(page, 'r49-shots-shell/help-connect-390.png', { fullPage: false });
	await shot(page.locator('#connect-printer'), 'r49-shots-shell/help-connect-section-390.png');
});
