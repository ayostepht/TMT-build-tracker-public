import { expect, test } from './fixtures';
import { closeTip, openTip, ownerWithBuild } from './helpers';
import type { Page } from '@playwright/test';

// Regression: the sticky strip Options / Colors / Palettes / Parts on the build Design tab has an
// opaque page-colour background, so panel content never shows through it once it is pinned; and
// the descriptions that moved behind info tips behave (a tip never selects an option).

const PANELS = ['Options', 'Colors', 'Palettes', 'Parts'] as const;

async function openDesign(page: Page, label: string) {
	const { buildId } = await ownerWithBuild(page, label);
	await page.goto(`/builds/${buildId}/design`);
	await page.waitForLoadState('networkidle');
	await expect(page.getByRole('tablist', { name: 'Design panel' })).toBeVisible();
	return buildId;
}

/** Scroll the page to its end, then check the pinned strip against content scrolling under it. */
async function checkStrip(page: Page, panel: string): Promise<boolean> {
	let scrolledAny = false;
	await page.getByRole('tab', { name: panel, exact: true }).click();
	await expect(page.getByRole('tab', { name: panel, exact: true })).toHaveAttribute(
		'aria-selected',
		'true'
	);
	// Scroll down in steps so the strip is pinned over whatever the panel holds.
	for (const frac of [0.5, 1]) {
		// The page scrolls on phones; on desktop the panel column scrolls on its own: move the one
		// that scrolls the strip's content (the window only when no column does).
		await page.evaluate((f) => {
			let box = document.querySelector('[role="tablist"][aria-label="Design panel"]')!
				.parentElement as HTMLElement | null;
			while (box && box !== document.body) {
				const oy = getComputedStyle(box).overflowY;
				if ((oy === 'auto' || oy === 'scroll') && box.scrollHeight > box.clientHeight) {
					box.scrollTop = (box.scrollHeight - box.clientHeight) * f;
					return;
				}
				box = box.parentElement;
			}
			window.scrollTo(0, (document.documentElement.scrollHeight - window.innerHeight) * f);
		}, frac);
		await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));

		const res = await page.evaluate(() => {
			const strip = document.querySelector('[role="tablist"][aria-label="Design panel"]')!;
			const r = strip.getBoundingClientRect();
			const bg = getComputedStyle(strip).backgroundColor;
			const bodyBg = getComputedStyle(document.body).backgroundColor;
			const htmlBg = getComputedStyle(document.documentElement).backgroundColor;
			const transparent = (c: string) => c === 'transparent' || /rgba\(.*,\s*0\)$/.test(c);
			const pageBg = transparent(bodyBg) ? htmlBg : bodyBg;
			const xs = [r.left + 2, r.left + r.width / 2, r.right - 2];
			const ys = [r.top + 2, r.top + r.height / 2, r.bottom - 2];
			const hits: string[] = [];
			for (const x of xs)
				for (const y of ys) {
					const el = document.elementFromPoint(x, y);
					if (!el || !(strip === el || strip.contains(el)))
						hits.push(`${x.toFixed(0)},${y.toFixed(0)} -> ${el?.tagName}.${el?.className}`);
				}
			return {
				bg,
				pageBg,
				bgTransparent: transparent(bg),
				top: r.top,
				hits,
				overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
				scrolled: window.scrollY + ((strip.parentElement as HTMLElement | null)?.scrollTop ?? 0)
			};
		});
		expect(res.bgTransparent, `${panel}: strip background ${res.bg}`).toBe(false);
		expect(res.bg, `${panel}: strip background equals the page`).toBe(res.pageBg);
		expect(res.hits, `${panel}: points on the strip that hit other content`).toEqual([]);
		expect(res.overflow, `${panel}: horizontal overflow`).toBeLessThanOrEqual(0);
		// Once the page has scrolled the strip is pinned below the top of the viewport, not scrolled away.
		if (res.scrolled > 0) scrolledAny = true;
		if (res.scrolled > 0)
			expect(res.top, `${panel}: strip stays in view`).toBeGreaterThanOrEqual(0);
	}
	await page.evaluate(() => window.scrollTo(0, 0));
	return scrolledAny;
}

/** Every panel in turn; at least the Colors and Parts panels are long enough to really pin the strip. */
async function checkAllPanels(page: Page) {
	const pinned: string[] = [];
	for (const p of PANELS) if (await checkStrip(page, p)) pinned.push(p);
	expect(pinned.length, 'at least one panel scrolled under the pinned strip').toBeGreaterThan(0);
}

test.describe('design tab strip on a phone', () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

	test('the pinned strip is opaque and nothing shows through it', async ({ page }) => {
		await openDesign(page, 'dtsl');
		await checkAllPanels(page);
	});

	test('360 px: strip stays opaque, no sideways scroll', async ({ page }) => {
		await page.setViewportSize({ width: 360, height: 740 });
		await openDesign(page, 'dtsn');
		await checkAllPanels(page);
	});

	test('an option tip opens without selecting the option', async ({ page }) => {
		await openDesign(page, 'dtso');
		const opts = page.getByTestId('design-options');
		await expect(opts).toBeVisible();
		await expect(opts.getByRole('heading', { name: 'Options', level: 2 })).toBeVisible();

		const desc = 'Skip the optional headrest: nothing to print or assemble for it.';
		const none = opts.getByRole('radio', { name: /No headrest/ });
		const withIt = opts.getByRole('radio', { name: /With headrest/ });
		await expect(withIt).toBeChecked();
		await expect(none).not.toBeChecked();
		// The description is still part of the radio's accessible name.
		await expect(opts.getByRole('radio', { name: new RegExp(desc.slice(0, 30)) })).toHaveCount(1);
		// ...but is not shown on the card until the tip is opened.
		const tip = opts.getByRole('button', { name: 'About No headrest', exact: true });
		const note = page.locator(`[id="${await tip.getAttribute('aria-controls')}"]`);
		await expect(tip).toHaveAttribute('aria-expanded', 'false');
		await expect(note).toBeHidden();

		await tip.tap();
		await expect(note).toBeVisible();
		await expect(note).toContainText(desc);
		await expect(none).not.toBeChecked();
		await expect(withIt).toBeChecked();
		await closeTip(page, note);
		await expect(withIt).toBeChecked();

		// Selecting through the label still works.
		await opts.locator('label.opt-pick', { hasText: 'No headrest' }).click();
		await expect(none).toBeChecked();
		await expect(withIt).not.toBeChecked();
	});

	test('the move-a-part hint is behind its tip', async ({ page }) => {
		await openDesign(page, 'dtsh');
		await page.getByRole('tab', { name: 'Colors', exact: true }).click();
		const hint = /to move it to another color slot|Pick a slot in the part card/;
		const tip = page.getByRole('button', { name: 'About moving a part to another color' });
		await expect(tip).toHaveCount(1);
		await expect(tip).toHaveAttribute('aria-expanded', 'false');
		const note = page.locator(`[id="${await tip.getAttribute('aria-controls')}"]`);
		await expect(note).toBeHidden();
		await openTip(page, 'About moving a part to another color');
		await expect(note).toContainText(hint);
		await closeTip(page, note);
	});
});

test.describe('design tab strip, dark', () => {
	test.use({
		viewport: { width: 390, height: 844 },
		hasTouch: true,
		isMobile: true,
		colorScheme: 'dark'
	});

	test('the pinned strip matches the dark page', async ({ page }) => {
		await openDesign(page, 'dtsd');
		await checkAllPanels(page);
	});
});

test.describe('design tab strip, desktop', () => {
	test.use({ viewport: { width: 1440, height: 900 } });

	test('the strip is opaque at 1440 px', async ({ page }) => {
		await openDesign(page, 'dtsw');
		await checkAllPanels(page);
	});
});
