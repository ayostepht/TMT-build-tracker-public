import { expect, test } from './fixtures';
import {
	closePlanSettings,
	invite,
	joinViaInvite,
	openPlanSettings,
	ownerWithBuild,
	uniqueEmail
} from './helpers';
import type { Page } from '@playwright/test';

// Print planner: Plan settings > Hours (PlanCalendar + PlanUsualHours). One calendar for the workspace: marking
// a day out or changing its hours applies to every printer; the usual weekly hours are saved on all of them.
// Printers are "Not connected" ones.

const originOf = (page: Page) => new URL(page.url()).origin;

async function addPrinter(page: Page, org: string, name: string): Promise<string> {
	const r = await page.request.post('/api/printers', {
		data: { organizationId: org, name, kind: 'manual' },
		headers: { origin: originOf(page) }
	});
	expect(r.ok()).toBe(true);
	return ((await r.json()) as { printer: { id: string } }).printer.id;
}

async function setup(page: Page, label: string, printers = 1) {
	const { buildId, chapterUrl } = await ownerWithBuild(page, label);
	const org = (
		(await (await page.request.get(`/api/builds/${buildId}/printer-jobs`)).json()) as {
			organizationId: string;
		}
	).organizationId;
	const tag = Date.now().toString(36);
	const ids: string[] = [];
	for (let i = 0; i < printers; i++) ids.push(await addPrinter(page, org, `Cal${i} ${tag}`));
	return { buildId, chapterUrl, ids };
}

const tzOf = (page: Page) => page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
const openPlan = async (page: Page, buildId: string) => {
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');
	await page.getByTestId('print-view-plan').click();
	await expect(page.getByTestId('plan-settings-open')).toBeVisible();
};
const scheduleOf = async (page: Page, id: string) =>
	(await (await page.request.get(`/api/printers/${id}/schedule`)).json()) as {
		schedule: {
			windows: { days: number[]; start: string; end: string }[];
			overrides?: { date: string; windows: unknown[] }[];
		} | null;
	};

test('with no hours the calendar still shows every day as always available, and a day can be marked out', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, ids } = await setup(page, 'plancal-none', 2);
	await openPlan(page, buildId);
	await expect(page.getByTestId('plan-settings-summary')).toContainText(
		'Not set: always available'
	);

	await openPlanSettings(page, 'hours');
	const cal = page.getByTestId('plan-calendar');
	await expect(cal.getByTestId('pcal-day')).toHaveCount(7);
	await expect(cal.getByTestId('pcal-empty')).toContainText('No hours set');
	const day = cal.locator('[data-testid="pcal-day"]:not([disabled])').last();
	await expect(day).toHaveAccessibleName(/always available/);

	await day.click();
	const sheet = page.getByTestId('pcal-sheet');
	await sheet.getByTestId('pcal-out').click();
	await sheet.getByTestId('pcal-save').click();
	await expect(sheet).toBeHidden();
	await expect(day).toHaveAccessibleName(/out/);
	// Every printer got the day off, with no weekly hours.
	for (const id of ids) {
		const s = (await scheduleOf(page, id)).schedule;
		expect(s?.overrides?.length).toBe(1);
		expect(s?.windows).toEqual([]);
	}
	await closePlanSettings(page);
	await expect(page.getByTestId('plan-settings-summary')).toContainText('1 day off this week');
});

test('usual hours are set for all printers at once, keep the days that are out, and the calendar follows', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, ids } = await setup(page, 'plancal-usual', 2);
	const tz = await tzOf(page);
	// One printer already has its own weekly hours; the other has none: they differ.
	const put = await page.request.put(`/api/printers/${ids[0]}/schedule`, {
		data: {
			schedule: {
				tz,
				windows: [{ days: [0, 1, 2, 3, 4, 5, 6], start: '18:00', end: '22:00' }],
				slots: 4
			}
		},
		headers: { origin: originOf(page) }
	});
	expect(put.ok()).toBe(true);
	await openPlan(page, buildId);
	await expect(page.getByTestId('plan-settings-summary')).toContainText('Every day 18:00–22:00');

	await openPlanSettings(page, 'hours');
	const cal = page.getByTestId('plan-calendar');
	const day = cal.locator('[data-testid="pcal-day"]:not([disabled])').last();
	await day.click();
	await page.getByTestId('pcal-sheet').getByTestId('pcal-out').click();
	await page.getByTestId('pcal-sheet').getByTestId('pcal-save').click();
	await expect(page.getByTestId('pcal-sheet')).toBeHidden();

	await page.getByTestId('ps-hours-usual').click();
	const usual = page.getByTestId('plan-usual');
	await expect(usual.getByTestId('usual-differs')).toContainText('different usual hours');
	await expect(usual.getByTestId('usual-window')).toHaveCount(1);
	await usual.getByTestId('usual-start').fill('08:00');
	await usual.getByTestId('usual-end').fill('12:00');
	await usual.getByTestId('usual-save').click();
	await expect(usual.getByTestId('usual-saved')).toBeVisible();

	for (const id of ids) {
		const s = (await scheduleOf(page, id)).schedule;
		expect(s?.windows).toEqual([{ days: [0, 1, 2, 3, 4, 5, 6], start: '08:00', end: '12:00' }]);
		expect(s?.overrides?.length).toBe(1); // the day that is out survives
	}
	await page.getByTestId('ps-hours-week').click();
	await expect(
		cal.getByTestId('pcal-day').filter({ hasText: '08:00–12:00' }).first()
	).toBeVisible();
	await expect(day).toHaveAccessibleName(/out/);
});

test('with no hours the usual-hours editor suggests some and saves nothing until Save', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, ids } = await setup(page, 'plancal-suggest', 1);
	await openPlan(page, buildId);
	await openPlanSettings(page, 'hours');
	await page.getByTestId('pcal-setup').click();
	const usual = page.getByTestId('plan-usual');
	await expect(usual).toContainText('Suggested hours');
	await expect(usual.getByTestId('usual-window')).toHaveCount(2);
	await expect(usual.getByTestId('usual-start').first()).toHaveValue('17:00');
	expect((await scheduleOf(page, ids[0])).schedule).toBeNull();
	await usual.getByTestId('usual-save').click();
	await expect(usual.getByTestId('usual-saved')).toBeVisible();
	const s = (await scheduleOf(page, ids[0])).schedule;
	expect(s?.windows.map((w) => w.start)).toEqual(['17:00', '09:00']);
	await closePlanSettings(page);
	await expect(page.getByTestId('plan-settings-summary')).toContainText('Weekdays 17:00–22:00');
});

test('the calendar changes one day, resets it, and the week navigation is bounded', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, ids } = await setup(page, 'plancal-day', 1);
	const put = await page.request.put(`/api/printers/${ids[0]}/schedule`, {
		data: {
			schedule: {
				tz: await tzOf(page),
				windows: [{ days: [0, 1, 2, 3, 4, 5, 6], start: '18:00', end: '22:00' }]
			}
		},
		headers: { origin: originOf(page) }
	});
	expect(put.ok()).toBe(true);
	await openPlan(page, buildId);
	await openPlanSettings(page, 'hours');
	const cal = page.getByTestId('plan-calendar');
	await expect(cal.getByTestId('pcal-day')).toHaveCount(7);
	await expect(cal.getByTestId('pcal-prev')).toBeDisabled();

	const day = cal.locator('[data-testid="pcal-day"]:not([disabled])').last();
	await expect(day).toHaveAccessibleName(/18:00–22:00/);
	const sheet = page.getByTestId('pcal-sheet');

	await day.click();
	await sheet.getByTestId('pcal-out').click();
	await expect(sheet.getByTestId('pcal-out')).toHaveAttribute('aria-pressed', 'true');
	await sheet.getByTestId('pcal-save').click();
	await expect(sheet).toBeHidden();
	await expect(day).toHaveAccessibleName(/out/);

	await day.click();
	await sheet.getByTestId('pcal-out').click(); // back to hours
	await sheet.getByTestId('pcal-start').first().fill('09:00');
	await sheet.getByTestId('pcal-end').first().fill('12:00');
	await sheet.getByTestId('pcal-save').click();
	await expect(day).toHaveAccessibleName(/09:00–12:00, changed/);

	await day.click();
	await sheet.getByTestId('pcal-reset').click();
	await expect(day).toHaveAccessibleName(/18:00–22:00$/);

	await cal.getByTestId('pcal-next').click();
	await expect(cal.getByTestId('pcal-prev')).toBeEnabled();
	for (let i = 0; i < 8; i++)
		if (await cal.getByTestId('pcal-next').isEnabled()) await cal.getByTestId('pcal-next').click();
	await expect(cal.getByTestId('pcal-next')).toBeDisabled();
});

test('a viewer can open Plan settings and read the hours, with nothing to edit', async ({
	page,
	browser
}) => {
	test.setTimeout(150_000);
	const { buildId, chapterUrl, ids } = await setup(page, 'plancal-viewer', 1);
	const put = await page.request.put(`/api/printers/${ids[0]}/schedule`, {
		data: {
			schedule: {
				tz: await tzOf(page),
				windows: [{ days: [0, 1, 2, 3, 4, 5, 6], start: '18:00', end: '22:00' }]
			}
		},
		headers: { origin: originOf(page) }
	});
	expect(put.ok()).toBe(true);
	await page.goto(chapterUrl);
	const email = uniqueEmail('plancal-v');
	const link = await invite(page, email, 'viewer');
	const vw = await joinViaInvite(browser, link, 'Vera Viewer', email);
	try {
		await openPlan(vw.page, buildId);
		await expect(vw.page.getByTestId('plan-settings-summary')).toContainText(
			'Every day 18:00–22:00'
		);
		await openPlanSettings(vw.page, 'hours');
		const cal = vw.page.getByTestId('plan-calendar');
		await expect(cal.getByTestId('pcal-day')).toHaveCount(7);
		await expect(vw.page.getByTestId('ps-hours-usual')).toHaveCount(0);
		await cal.locator('[data-testid="pcal-day"]:not([disabled])').last().click();
		const sheet = vw.page.getByTestId('pcal-sheet');
		await expect(sheet).toBeVisible();
		await expect(sheet.getByTestId('pcal-out')).toHaveCount(0);
		await expect(sheet.getByTestId('pcal-save')).toHaveCount(0);
		await vw.page.keyboard.press('Escape');
		await expect(sheet).toBeHidden();
		// Printers: read-only text
		await vw.page.getByTestId('ps-tab-printers').click();
		await expect(vw.page.getByTestId('printer-save')).toHaveCount(0);
	} finally {
		await vw.context.close();
	}
});
