import { expect, test } from './fixtures';
import {
	closeTip,
	createChapter,
	openTip,
	ownerWithBuild,
	signUp,
	uniqueEmail,
	unknownWeightNotes,
	shot,
	SHOTS_ON
} from './helpers';
import type { Page } from '@playwright/test';

/**
 * The build header shows one line of four facts (parts, time, filament, finish) on every build tab
 * (not on drafts), each a link to the Stats tab with the full sentence as its name; the "About this
 * build" tip repeats them. Screenshots go to SHOTS_DIR/header-kpis when SHOTS_DIR is set.
 */
const SHOTS = 'header-kpis';
test.use({ deviceScaleFactor: SHOTS_ON ? 2 : 1 });
const origin = (page: Page) => ({ origin: new URL(page.url()).origin });

function day(back: number) {
	const d = new Date();
	d.setDate(d.getDate() - back);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function logRun(page: Page, buildId: string, data: Record<string, unknown>) {
	const res = await page.request.post(`/api/builds/${buildId}/runs`, {
		headers: origin(page),
		data: {
			partSlug: null,
			partSlugs: null,
			grams: null,
			printer: 'Header printer',
			note: '',
			...data
		}
	});
	expect(res.ok(), await res.text()).toBe(true);
}

async function seed(page: Page, buildId: string) {
	const v = (await (await page.request.get(`/api/builds/${buildId}/view`)).json()) as {
		plates: { number: number; parts: string[]; perPartRuns: boolean }[];
	};
	const whole = v.plates.filter((p) => !p.perPartRuns && p.parts.length >= 1);
	const [a, b] = whole;
	await logRun(page, buildId, {
		plateNumber: a.number,
		date: day(5),
		result: 'Success',
		grams: 100,
		hours: 12
	});
	await logRun(page, buildId, {
		plateNumber: a.number,
		date: day(4),
		result: 'Failed',
		grams: 20,
		hours: 1.5
	});
	await logRun(page, buildId, {
		plateNumber: b.number,
		date: day(3),
		result: 'Success',
		grams: 150,
		hours: 14
	});
}

const snap = async (page: Page, name: string) => {
	await shot(page, `${SHOTS}/${name}.png`);
};

test('build header: one line of four facts on every build tab, live, linking to Stats', async ({
	page
}) => {
	test.setTimeout(180_000);
	const { buildId } = await ownerWithBuild(page, 'hdrkpi');

	// A fresh build: the facts are there with zeros and no estimate.
	await page.goto(`/builds/${buildId}`);
	await page.waitForLoadState('networkidle');
	const strip = page.getByTestId('header-kpis');
	for (const k of ['parts', 'time', 'filament', 'finish'])
		await expect(page.getByTestId(`header-kpi-${k}`)).toBeVisible();
	await expect(page.getByTestId('header-kpi-parts')).toHaveText(/^\s*0 of 33 parts\s*$/);
	await expect(page.getByTestId('header-kpi-time')).toHaveText(/^\s*0 of ~[\d,.]+ h\s*$/);
	await expect(page.getByTestId('header-kpi-filament')).toHaveText(
		/^\s*[\d.]+ k?g of ~[\d,.]+ kg\s*$/
	);
	await expect(page.getByTestId('header-kpi-finish')).toHaveText(/^\s*finish \S.*$/);
	// Parts still to print without a weight are left out of the filament estimate: the fact's name and
	// the "About this build" tip say how many (the visible line stays short).
	const unweighed = new Set(
		(await unknownWeightNotes(page)).flatMap((n) => n.hrefs).map((h) => new URL(h).hash)
	).size;
	expect(unweighed, 'the fresh build has parts without weight').toBeGreaterThan(0);
	const hint = new RegExp(`${unweighed} parts? (has|have) no weight.* Print tab`);
	await expect(page.getByTestId('header-kpi-filament')).toHaveAccessibleName(hint);
	await expect(page.getByTestId('header-kpi-filament')).not.toContainText('unweighed');

	// "About this build" holds the kicker and every fact's full sentence, including the hint.
	const tip = await openTip(page, 'About this build');
	await expect(tip).toContainText('MakeGood 3D TMT');
	const list = page.getByTestId('header-details-list');
	await expect(list).toContainText('33 parts to go · 0 failed prints');
	await expect(list).toContainText('0 h good · 0 h failed');
	await expect(list).toContainText(hint);
	await closeTip(page, tip);
	// The progress bar has its own accessible label.
	await expect(
		page.getByRole('img', { name: '0 of 33 parts printed, 0 printing, 0 to reprint' })
	).toBeVisible();

	await page.setViewportSize({ width: 390, height: 844 });
	// Phones: the facts take their own line and the filament fact leaves (the tip keeps it).
	await expect(page.getByTestId('header-kpi-filament')).toBeHidden();
	for (const k of ['parts', 'time', 'finish']) {
		const box = (await page.getByTestId(`header-kpi-${k}`).boundingBox())!;
		expect(box.x + box.width, `${k} fact inside the phone`).toBeLessThanOrEqual(390);
	}
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth
		)
	).toBeLessThanOrEqual(0);
	const phoneTip = await openTip(page, 'About this build');
	await expect(phoneTip).toContainText(hint);
	await closeTip(page, phoneTip);
	await snap(page, 'fresh-390-light');
	await page.setViewportSize({ width: 1440, height: 900 });
	await snap(page, 'fresh-1440-light');

	await seed(page, buildId);
	await page.reload();
	await page.waitForLoadState('networkidle');
	await expect(page.getByTestId('header-kpi-time')).toHaveText(/^\s*27\.5 of ~[\d,.]+ h\s*$/);
	await expect(page.getByTestId('header-kpi-time')).toHaveAccessibleName(
		/Printing time: 27\.5 h logged/
	);
	await expect(page.getByTestId('header-kpi-filament')).toHaveText(/^\s*0\.27 kg of ~/);
	await expect(page.getByTestId('header-kpi-filament')).toHaveAccessibleName(
		/Filament used: 270 g/
	);

	// Desktop: the four facts share one line (one top offset, none cut off) and the full sentences are
	// in each fact's name.
	for (const w of [1440, 1920]) {
		await page.setViewportSize({ width: w, height: 900 });
		const tops = await Promise.all(
			['parts', 'time', 'filament', 'finish'].map(async (k) => {
				const f = page.getByTestId(`header-kpi-${k}`);
				await expect(f).toBeVisible();
				expect(await f.evaluate((e) => e.scrollWidth <= e.clientWidth), `${k} fits at ${w}`).toBe(
					true
				);
				return Math.round((await f.boundingBox())!.y);
			})
		);
		expect(new Set(tops).size, `one line of facts at ${w}`).toBe(1);
	}
	await expect(page.getByTestId('header-kpi-parts')).toHaveAccessibleName(
		/^Parts printed: \d+ of 33\. \d+ parts? to go · 1 failed print\. Open Stats$/
	);
	await expect(page.getByTestId('header-kpi-finish')).toHaveText(/^\s*finish \S.*$/);
	await expect(page.getByTestId('header-kpi-finish')).toHaveAccessibleName(
		/About [\d,.]+ h left at [\d.]+ h a day/
	);

	// Phones show the facts on Overview only (the other tabs are work areas), none of the tabs scrolls
	// sideways at 360 px; the wide screen shows them on every tab (checked below).
	for (const tab of [
		'',
		'/print',
		'/files',
		'/design',
		'/finish',
		'/stats',
		'/activity',
		'/settings'
	]) {
		await page.setViewportSize({ width: 360, height: 800 });
		await page.goto(`/builds/${buildId}${tab}`);
		await page.waitForLoadState('networkidle');
		if (tab === '') await expect(strip, 'overview').toBeVisible();
		else await expect(strip, tab).toBeHidden();
		expect(
			await page.evaluate(
				() => document.documentElement.scrollWidth - document.documentElement.clientWidth
			),
			`${tab} sideways scroll`
		).toBeLessThanOrEqual(0);
	}

	// On a wide screen every tab shows the facts.
	await page.setViewportSize({ width: 1440, height: 900 });
	for (const tab of ['/print', '/design', '/stats']) {
		await page.goto(`/builds/${buildId}${tab}`);
		await page.waitForLoadState('networkidle');
		await expect(strip, tab).toBeVisible();
	}

	// A fact is a link with a name, and it opens the Stats tab.
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');
	const card = page.getByRole('link', { name: /^Printing time: .* logged/ });
	await expect(card).toHaveAttribute('href', `/builds/${buildId}/stats`);
	await card.click();
	await expect(page).toHaveURL(new RegExp(`/builds/${buildId}/stats$`));
	await expect(page.getByTestId('header-kpis')).toBeVisible();

	// Live: a run logged through the API shows in the header without a reload.
	await page.goto(`/builds/${buildId}`);
	await page.waitForLoadState('networkidle');
	const before = await page.getByTestId('header-kpi-parts').innerText();
	const v = (await (await page.request.get(`/api/builds/${buildId}/view`)).json()) as {
		plates: { number: number; perPartRuns: boolean; parts: string[] }[];
	};
	const c = v.plates.filter((p) => !p.perPartRuns && p.parts.length >= 1)[2];
	await logRun(page, buildId, {
		plateNumber: c.number,
		date: day(0),
		result: 'Success',
		grams: 80,
		hours: 3
	});
	await expect(page.getByTestId('header-kpi-parts')).not.toHaveText(before);

	for (const [w, h, scheme, name, scale] of [
		[390, 844, 'light', '390-light', 1],
		[360, 800, 'light', '360-light', 1],
		[390, 844, 'dark', '390-dark', 1],
		[1440, 900, 'light', '1440-light', 1],
		[1440, 900, 'dark', '1440-dark', 1],
		[1920, 1080, 'light', '1920-light', 1]
	] as const) {
		await page.setViewportSize({ width: w, height: h });
		await page.emulateMedia({ colorScheme: scheme });
		await page.waitForTimeout(150);
		await snap(page, `seeded-${name}`);
		void scale;
	}
	await page.setViewportSize({ width: 390, height: 844 });
	await page.emulateMedia({ colorScheme: 'light' });
	await page.goto(`/builds/${buildId}/stats`);
	await page.waitForLoadState('networkidle');
	await snap(page, 'stats-390-light');
	await page.goto(`/builds/${buildId}/design`);
	await page.waitForLoadState('networkidle');
	await snap(page, 'design-390-light');
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.waitForTimeout(150);
	await snap(page, 'design-1440-light');
});

test('the filament fact drops the "no weight" hint once every part has a weight', async ({
	page
}) => {
	test.setTimeout(120_000);
	// Weights typed on a part belong to this build only (no template-level data to restore).
	const { buildId } = await ownerWithBuild(page, 'hdrweigh');
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto(`/builds/${buildId}`);
	await page.waitForLoadState('networkidle');
	const card = page.getByTestId('header-kpi-filament');

	/** Slugs of the parts the Overview says have no weight (each tile links to `#part-<slug>`). */
	const unknownSlugs = async () => [
		...new Set(
			(await unknownWeightNotes(page))
				.flatMap((n) => n.hrefs)
				.map((h) => new URL(h).hash.replace(/^#part-/, ''))
		)
	];
	const weigh = async (slug: string) => {
		const res = await page.request.patch(`/api/builds/${buildId}/parts/${slug}`, {
			headers: origin(page),
			data: { manualGrams: 40 }
		});
		expect(res.ok(), await res.text()).toBe(true);
	};

	// Positive case: some parts have no weight, so the hint names how many.
	const slugs = await unknownSlugs();
	expect(slugs.length, 'the fresh build has parts without weight').toBeGreaterThan(1);
	await expect(card).toHaveAccessibleName(
		new RegExp(`${slugs.length} parts have no weight.* Print tab`)
	);
	const tip = await openTip(page, 'About this build');
	await expect(tip).toContainText(`${slugs.length} parts have no weight`);
	await closeTip(page, tip);

	// All but one weighed: the hint counts the last one, in the singular.
	for (const slug of slugs.slice(1)) await weigh(slug);
	await page.reload();
	await page.waitForLoadState('networkidle');
	await expect(card).toHaveAccessibleName(/1 part has no weight.* Print tab/);

	// Negative case: every part has a weight, so no hint anywhere.
	await weigh(slugs[0]);
	await page.reload();
	await page.waitForLoadState('networkidle');
	expect(await unknownWeightNotes(page)).toHaveLength(0);
	await expect(card).toHaveText(/^\s*[\d.]+ k?g of ~[\d,.]+ kg\s*$/);
	await expect(card).not.toHaveAccessibleName(/no weight/);
	await expect(card).not.toHaveAccessibleName(/not counted/);
	const clean = await openTip(page, 'About this build');
	await expect(clean).not.toContainText('no weight');
	await closeTip(page, clean);
});

test('drafts keep the simple header with no cards', async ({ page }) => {
	await signUp(page, 'Dora Draft', uniqueEmail('hdrdraft'));
	await createChapter(page, `Draft chapter ${Date.now().toString(36)}`);
	await page.goto('/studio');
	await page.waitForLoadState('networkidle');
	await page.getByTestId('new-draft').click();
	await page.getByTestId('create-draft').click();
	await expect(page).toHaveURL(/\/builds\/[^/]+\/design/);
	await page.waitForLoadState('networkidle');
	await expect(page.getByTestId('header-kpis')).toHaveCount(0);
});

test.describe('large desktop at 150%', () => {
	test.use({ viewport: { width: 1707, height: 900 }, deviceScaleFactor: 1.5 });
	test('header at 2560 px wide, 150% scale', async ({ page }) => {
		test.skip(!SHOTS_ON, 'set SHOTS_DIR to write screenshots');
		test.setTimeout(120_000);
		const { buildId } = await ownerWithBuild(page, 'hdrxl');
		await seed(page, buildId);
		await page.goto(`/builds/${buildId}`);
		await page.waitForLoadState('networkidle');
		await snap(page, 'seeded-2560-150');
	});
});

test.describe('workspace Stats builds table on a phone', () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
	test('scroll shadow strength', async ({ page }) => {
		test.skip(!SHOTS_ON, 'set SHOTS_DIR to write screenshots');
		test.setTimeout(120_000);
		const { buildId, chapterUrl } = await ownerWithBuild(page, 'hdrws');
		await seed(page, buildId);
		await page.goto(`${chapterUrl.replace(/\/$/, '')}/stats`);
		await page.waitForLoadState('networkidle');
		await page.getByTestId('workspace-stats').scrollIntoViewIfNeeded();
		await page.evaluate(() => {
			const t = [...document.querySelectorAll('table')].pop();
			t?.scrollIntoView({ block: 'center' });
		});
		await snap(page, 'workspace-stats-table-390');
	});
});

test('time and filament facts carry the estimate; other tabs hide the facts on phones', async ({
	page
}) => {
	test.setTimeout(120_000);
	const { buildId } = await ownerWithBuild(page, 'hdrest');
	await page.goto(`/builds/${buildId}`);
	await page.waitForLoadState('networkidle');
	await expect(page.getByTestId('header-kpi-parts')).toHaveText(/^\s*0 of 33 parts\s*$/);
	await expect(page.getByTestId('header-kpi-time')).toHaveText(/\d+(\.\d)? of ~[\d,.]+ h/);
	await expect(page.getByTestId('header-kpi-filament')).toHaveText(/[\d.]+ k?g of ~[\d,.]+ kg/);
	await page.setViewportSize({ width: 390, height: 844 });
	// Phones: the facts line is never cut off (the filament fact leaves, the tip keeps it).
	const strip = page.getByTestId('header-kpis');
	expect(await strip.evaluate((e) => e.scrollWidth <= e.clientWidth), 'facts fit').toBe(true);
	await expect(page.getByTestId('header-kpi-time')).toHaveText(/of ~[\d,.]+ h/);
	await expect(page.getByTestId('header-kpi-filament')).toBeHidden();
	for (const tab of ['/design', '/print']) {
		await page.goto(`/builds/${buildId}${tab}`);
		await page.waitForLoadState('networkidle');
		await expect(page.getByTestId('header-kpis'), tab).toBeHidden();
	}
	await page.setViewportSize({ width: 1440, height: 900 });
	await expect(page.getByTestId('header-kpis')).toBeVisible();
});
