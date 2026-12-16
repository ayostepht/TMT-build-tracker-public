import { expect, test } from './fixtures';
import {
	ownerWithBuild,
	openNav,
	keepPrintedVisible,
	plateBlock,
	setGroupBy,
	shot
} from './helpers';
import { loggablePlates, logSheet, plateMenu, plateNo } from './status-helpers';
import type { Locator, Page } from '@playwright/test';

// Shell accessibility guard (no axe dependency): landmarks, headings, skip link, accessible
// names, top-bar menu behaviour and dialog focus handling, at phone and desktop widths.
const SHOTS = 'stage4-app-shell';

/** Whether a click at the element's centre would reach it (an inert element behind a modal is skipped by hit testing). */
async function reachable(loc: Locator): Promise<boolean> {
	return loc.evaluate((el) => {
		el.scrollIntoView({ block: 'center' });
		const r = el.getBoundingClientRect();
		const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
		return !!hit && el.contains(hit);
	});
}

/** Roughly the accessible name: aria-label, labelledby, visible text, title, associated label. */
async function unnamed(page: Page, scope: string): Promise<string[]> {
	return page.evaluate((sel) => {
		const out: string[] = [];
		const nameOf = (el: Element): string => {
			const al = el.getAttribute('aria-label');
			if (al?.trim()) return al.trim();
			const by = el.getAttribute('aria-labelledby');
			if (by) {
				const t = by
					.split(/\s+/)
					.map((id) => document.getElementById(id)?.textContent ?? '')
					.join(' ')
					.trim();
				if (t) return t;
			}
			if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) {
				const l = (el.labels ?? [])[0]?.textContent?.trim();
				if (l) return l;
			}
			const txt = (el as HTMLElement).innerText?.trim() || el.textContent?.trim();
			if (txt) return txt;
			return el.getAttribute('title')?.trim() ?? '';
		};
		for (const root of document.querySelectorAll(sel)) {
			for (const el of root.querySelectorAll('button, a[href], select, input:not([type=hidden])')) {
				if (!nameOf(el)) out.push(`${el.tagName.toLowerCase()}.${el.className}`);
			}
		}
		return out;
	}, scope);
}

for (const [width, height] of [
	[390, 844],
	[1440, 900]
] as const) {
	test.describe(`shell a11y at ${width}px`, () => {
		test.use({ viewport: { width, height } });

		test('landmarks, one h1, skip link, names, menus, dialog', async ({ page }) => {
			test.setTimeout(150_000);
			const { buildId, chapterUrl } = await ownerWithBuild(page, 'a11y');

			// One <main> and one <h1> on every main route, with a distinct title.
			const titles = new Map<string, string>();
			for (const path of [
				'/workspace',
				`/builds/${buildId}`,
				`/builds/${buildId}/design`,
				`/builds/${buildId}/print`,
				`/builds/${buildId}/files`,
				`/builds/${buildId}/finish`,
				`/builds/${buildId}/settings`,
				`/builds/${buildId}/stats`,
				`${new URL(chapterUrl).pathname.replace(/\/$/, '')}/stats`,
				'/builds',
				'/designs',
				'/studio',
				'/account',
				'/onboarding',
				'/help',
				'/about'
			]) {
				await page.goto(path);
				await page.waitForLoadState('networkidle');
				await expect(page.locator('main'), path).toHaveCount(1);
				await expect(page.locator('main#main'), path).toHaveCount(1);
				await expect(page.locator('h1:visible'), path).toHaveCount(1);
				const t = await page.title();
				expect(t, `${path} title`).not.toBe('TMT Build Tracker');
				const clash = titles.get(t);
				// Tabs of one build and its workspace page may share a name; routes must not.
				if (clash) expect(clash, `title ${t} reused by ${path} and ${clash}`).toBe(path);
				titles.set(t, path);
			}

			// Build tab bar: labelled, exactly one aria-current.
			await page.goto(`/builds/${buildId}/files`);
			const tabs = page.getByRole('navigation', { name: 'Build sections' });
			await expect(tabs.locator('[aria-current="page"]')).toHaveCount(1);
			await expect(tabs.locator('[aria-current="page"]')).toHaveText(/Files/);

			// Names on everything in the top bar and the tab bars.
			await openNav(page);
			expect(await unnamed(page, 'header.topbar, nav')).toEqual([]);

			// Skip link: first focusable, visible on focus, moves focus to main.
			await page.goto(`/builds/${buildId}`);
			await page.waitForLoadState('networkidle');
			await page.keyboard.press('Tab');
			const skip = page.getByRole('link', { name: 'Skip to content' });
			await expect(skip).toBeFocused();
			const box = await skip.boundingBox();
			expect(box && box.y >= 0 && box.y + box.height <= height).toBe(true);
			await shot(page, `${SHOTS}/skip-link-${width}.png`);
			await page.keyboard.press('Enter');
			await expect(page.locator('main#main')).toBeFocused();
			// Next Tab lands inside the page content, not the top bar.
			await page.keyboard.press('Tab');
			expect(await page.evaluate(() => !!document.activeElement?.closest('main'))).toBe(true);

			// Tab order of the top bar: skip link, brand, then the rest in DOM order.
			await page.goto(`/builds/${buildId}`);
			await page.waitForLoadState('networkidle');
			await page.keyboard.press('Tab');
			await page.keyboard.press('Tab');
			await expect(page.locator('a.shell-brand')).toBeFocused();

			// Menus: disclosure, Escape closes and returns focus, focus leaving closes.
			await openNav(page);
			const builds = page.getByTestId('builds-menu');
			await builds.click();
			await expect(builds).toHaveAttribute('aria-expanded', 'true');
			await expect(builds).toHaveAttribute('aria-controls', 'menu-builds');
			await expect(page.locator('#menu-builds')).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(builds).toHaveAttribute('aria-expanded', 'false');
			await expect(builds).toBeFocused();
			await builds.click();
			await page.getByTestId('account-menu').focus();
			await expect(builds).toHaveAttribute('aria-expanded', 'false');
			await page.getByTestId('account-menu').click();
			await expect(page.getByTestId('account-menu')).toHaveAttribute('aria-expanded', 'true');
			await page.mouse.click(width - 3, height - 100);
			await expect(page.getByTestId('account-menu')).toHaveAttribute('aria-expanded', 'false');
			if (width < 760) {
				const toggle = page.getByTestId('nav-toggle');
				await openNav(page);
				await page.keyboard.press('Escape');
				await expect(toggle).toHaveAttribute('aria-expanded', 'false');
				await expect(toggle).toBeFocused();
				const box = await toggle.boundingBox();
				expect(box!.width).toBeGreaterThanOrEqual(40);
				expect(box!.height).toBeGreaterThanOrEqual(40);
			}

			// A modal (the shared Dialog, a native <dialog>): focus moves in, Tab never reaches the page
			// behind (the browser may hand focus to its own chrome at the ends, so focus is inside the
			// dialog or nowhere), Escape closes and focus returns to the trigger.
			await page.goto('/account');
			await page.waitForLoadState('networkidle');
			const open = page.getByTestId('delete-account-open');
			await open.focus();
			await page.keyboard.press('Enter');
			const dlg = page.getByRole('dialog', { name: 'Delete my account' });
			await expect(dlg).toBeVisible();
			expect(await dlg.evaluate((d) => d.contains(document.activeElement))).toBe(true);
			const behind = () =>
				page.evaluate(() => {
					const a = document.activeElement;
					return !!a && a !== document.body && !a.closest('dialog[open]');
				});
			for (let i = 0; i < 12; i++) {
				await page.keyboard.press('Tab');
				expect(await behind()).toBe(false);
			}
			for (let i = 0; i < 12; i++) {
				await page.keyboard.press('Shift+Tab');
				expect(await behind()).toBe(false);
			}
			// The page behind the modal is inert (top bar and the rest of the page); the dialog is
			// not; closing the dialog lifts it again. Toasts are inert too (see the Undo test below).
			expect(await reachable(page.locator('header.topbar'))).toBe(false);
			expect(await reachable(page.locator('main h1'))).toBe(false);
			expect(await reachable(dlg.getByRole('button').first())).toBe(true);
			await shot(page, `${SHOTS}/dialog-${width}.png`);
			await page.keyboard.press('Escape');
			await expect(dlg).toHaveCount(0);
			await expect(open).toBeFocused();
			expect(await reachable(page.locator('main h1'))).toBe(true);

			// Inline confirm (build Settings, delete): Escape cancels and focus returns to the trigger.
			await page.goto(`/builds/${buildId}/settings`);
			await page.waitForLoadState('networkidle');
			const del = page.getByRole('button', { name: 'Delete this build…' });
			await del.click();
			const confirm = page.getByRole('alertdialog');
			await expect(confirm).toBeVisible();
			await expect(confirm.getByLabel('Build name')).toBeFocused();
			await page.keyboard.press('Escape');
			await expect(confirm).toHaveCount(0);
			await expect(del).toBeFocused();
		});
	});
}

test('a toast raised before a modal opens is shown but not reachable while the modal is open', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'toastundo');
	await keepPrintedVisible(page, buildId);
	await page.getByRole('link', { name: 'Print', exact: true }).click();
	const head = plateBlock(page, await plateNo(loggablePlates(page).first()));
	await plateMenu(head, 'plate-log');
	const sheet = logSheet(page);
	await sheet.getByRole('button', { name: 'Failed', exact: true }).click();
	await sheet.getByRole('button', { name: 'Save', exact: true }).click();
	const undo = page.locator('.toasts').getByRole('button', { name: 'Undo' });
	await expect(undo).toBeVisible();
	// A second modal over the live toast: the toast stays painted above the backdrop (top layer)...
	await plateMenu(head, 'plate-log');
	await expect(page.getByRole('dialog')).toBeVisible();
	await expect(undo).toBeVisible();
	// ...but, as everything outside a modal dialog, it is inert: Undo cannot be clicked.
	expect(await reachable(undo)).toBe(false);
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog')).toHaveCount(0);
	expect(await reachable(undo)).toBe(true);
});

test('build guide viewer: Close, Escape and a backdrop click return focus to the opener', async ({
	page
}) => {
	const { buildId } = await ownerWithBuild(page, 'guidefocus');
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');
	const opener = page.locator('.ptb-guide').first();
	const dlg = page.getByRole('dialog');
	for (const close of [
		() => page.getByRole('button', { name: 'Close guide' }).click(),
		() => page.keyboard.press('Escape'),
		() => dlg.click({ position: { x: 2, y: 2 } })
	]) {
		await opener.click();
		await expect(dlg).toBeVisible();
		await close();
		await expect(dlg).toBeHidden();
		await expect(opener).toBeFocused();
	}
});

// Touch targets: on a coarse pointer every visible .btn is at least 44 px high; the desktop
// density (fine pointer) is unchanged.
type Small = { text: string; h: number };
async function smallButtons(page: Page): Promise<Small[]> {
	return page.evaluate(() =>
		[...document.querySelectorAll<HTMLElement>('.btn')].flatMap((el) => {
			const r = el.getBoundingClientRect();
			const cs = getComputedStyle(el);
			if (!r.width || !r.height || cs.visibility === 'hidden' || cs.display === 'none') return [];
			if (r.height >= 44 - 0.5) return [];
			const text = (el.innerText || el.getAttribute('aria-label') || el.tagName).trim();
			return [{ text: text.replace(/\s+/g, ' ').slice(0, 40), h: Math.round(r.height * 10) / 10 }];
		})
	);
}

test.describe('touch targets', () => {
	test.use({ hasTouch: true });

	test('every visible .btn is at least 44 px high on touch, at 390 and 1024 px', async ({
		page
	}) => {
		test.setTimeout(150_000);
		const offenders: string[] = [];
		const check = async (label: string, path: string) => {
			for (const width of [390, 1024]) {
				await page.setViewportSize({ width, height: 900 });
				await page.goto(path);
				await page.waitForLoadState('networkidle');
				expect(
					await page.evaluate(() => matchMedia('(pointer: coarse)').matches),
					'touch context is a coarse pointer'
				).toBe(true);
				for (const b of await smallButtons(page))
					offenders.push(`${label} @${width}: "${b.text}" ${b.h}px`);
			}
		};

		// Landing is for signed-out visitors, so it goes first.
		await check('landing', '/');
		const { chapterUrl, buildId } = await ownerWithBuild(page, 'touch');
		await check('overview', `/builds/${buildId}`);
		await check('print', `/builds/${buildId}/print`);
		await check('files', `/builds/${buildId}/files`);
		await check('settings', `/builds/${buildId}/settings`);
		await check('printers', `${new URL(chapterUrl).pathname}/printers`);
		await check('printers-new', `${new URL(chapterUrl).pathname}/printers/new`);
		const org = (
			(await (await page.request.get(`/api/builds/${buildId}/printer-jobs`)).json()) as {
				organizationId: string;
			}
		).organizationId;
		const printer = await page.request.post('/api/printers', {
			data: { organizationId: org, name: 'Touch printer', kind: 'manual' },
			headers: { origin: new URL(page.url()).origin }
		});
		expect(printer.ok()).toBe(true);
		const printerId = ((await printer.json()) as { printer: { id: string } }).printer.id;
		await check('printer', `${new URL(chapterUrl).pathname}/printers/${printerId}`);
		await check('account', '/account');
		expect(offenders, `.btn under 44 px:\n${offenders.join('\n')}`).toEqual([]);
	});
});

test('on a fine pointer at 1440 px a plain .btn stays under 44 px (desktop density)', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	const { buildId } = await ownerWithBuild(page, 'fine');
	await page.goto(`/builds/${buildId}/settings`);
	await page.waitForLoadState('networkidle');
	expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(false);
	const small = await smallButtons(page);
	expect(small.length, 'some visible .btn is below 44 px').toBeGreaterThan(0);
});

// Field borders use --field-line, not the card border --line, in both colour schemes.
for (const scheme of ['light', 'dark'] as const) {
	test(`form fields have their own border colour, not the card border (${scheme})`, async ({
		page
	}) => {
		await page.emulateMedia({ colorScheme: scheme });
		await page.setViewportSize({ width: 1440, height: 900 });
		const { buildId } = await ownerWithBuild(page, `field-${scheme}`);
		const colours = (loc: Locator) =>
			loc.first().evaluate((el) => {
				const probe = document.createElement('div');
				probe.style.borderTop = '1px solid var(--line)';
				document.body.append(probe);
				const line = getComputedStyle(probe).borderTopColor;
				probe.remove();
				return { field: getComputedStyle(el).borderTopColor, line };
			});

		await page.goto(`/builds/${buildId}/settings`);
		await page.waitForLoadState('networkidle');
		const text = await colours(page.locator('main input:not([type]), main input[type="text"]'));
		expect(text.field).not.toBe(text.line);

		// The log sheet: a plate's select when the sheet has one, else its print-time field.
		await page.goto(`/builds/${buildId}/print`);
		await page.waitForLoadState('networkidle');
		await setGroupBy(page, 'plate');
		await plateMenu(loggablePlates(page).first(), 'plate-log');
		const sheet = logSheet(page);
		await expect(sheet).toBeVisible();
		const sel = sheet.locator('select');
		const sheetField = await colours(
			(await sel.count()) ? sel : sheet.getByLabel('Total print time')
		);
		expect(sheetField.field).not.toBe(sheetField.line);
	});
}
