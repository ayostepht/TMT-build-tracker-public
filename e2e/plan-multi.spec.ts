import { expect, test } from './fixtures';
import {
	closePlanSettings,
	createBuild,
	invite,
	joinViaInvite,
	openPlanSettings,
	ownerWithBuild,
	uniqueEmail
} from './helpers';
import type { Page } from '@playwright/test';

// One shared plan per workspace: two builds in one workspace plan around each other on a printer, the
// first build goes first, and reordering ("Builds in this plan") changes which build starts first.
// Printers are Not connected manual ones and nothing is ever sent to a printer.

const settled = (page: Page) => page.waitForLoadState('networkidle');
const originOf = (page: Page) => new URL(page.url()).origin;

async function orgOf(page: Page, buildId: string) {
	return (
		(await (await page.request.get(`/api/builds/${buildId}/printer-jobs`)).json()) as {
			organizationId: string;
		}
	).organizationId;
}

async function openPlan(page: Page, buildId: string) {
	await page.goto(`/builds/${buildId}/print`);
	await settled(page);
	await page.getByTestId('print-view-plan').click();
	await expect(page.getByTestId('plan-view')).toBeVisible();
	await expect(page.getByTestId('plan-printer').first()).toBeVisible();
}

async function twoBuilds(page: Page) {
	const { buildId: first, chapterUrl } = await ownerWithBuild(page, 'planmulti');
	const org = await orgOf(page, first);
	// One printer is enough now: the plan covers the whole build, however long it takes.
	const tag = Date.now().toString(36);
	for (const name of ['Alpha']) {
		const r = await page.request.post('/api/printers', {
			data: { organizationId: org, name: `${name} ${tag}`, kind: 'manual' },
			headers: { origin: originOf(page) }
		});
		expect(r.ok()).toBe(true);
	}
	await page.goto(chapterUrl);
	const second = await createBuild(page, 'Second chair');
	return { org, first, second, chapterUrl };
}

test('two builds share the printer: the first goes first, reordering swaps them, the plans never overlap', async ({
	page
}) => {
	test.setTimeout(180_000);
	const { org, first, second } = await twoBuilds(page);

	// The second build's plan: it waits for the first build's prints on the one printer.
	await openPlan(page, second);
	await openPlanSettings(page, 'builds');
	const order = page.getByTestId('plan-builds');
	await expect(order).toBeVisible();
	await expect(page.getByTestId('plan-build')).toHaveCount(2);
	await expect(page.getByTestId('plan-build').nth(1)).toContainText('(this build)');
	await expect(page.getByTestId('plan-state').first()).toContainText(
		'Planned for Test chair until'
	);
	await expect(page.getByTestId('plan-state').first()).not.toContainText('Free now');
	await expect(page.getByTestId('plan-row').first().locator('.plv-r2')).not.toContainText(
		'Starts now'
	);

	// The server's units never overlap with this build's: the first build's units are tagged and ordered.
	const api = (await (
		await page.request.get(`/api/workspaces/${org}/plan-units?exclude=${second}`)
	).json()) as {
		units: { buildId: string; priority: number }[];
		selfPriority: number;
	};
	expect(api.selfPriority).toBe(1);
	expect(new Set(api.units.map((u) => u.buildId))).toEqual(new Set([first]));
	expect(new Set(api.units.map((u) => u.priority))).toEqual(new Set([0]));

	// Move this build up (in the dialog, the plan updates behind it): it now goes first and the other build is what it waits behind.
	await page.getByTestId('plan-build-up').nth(1).click();
	await expect(page.getByTestId('plan-build').first()).toContainText('(this build)');
	await expect(page.getByTestId('plan-row').first().locator('.plv-r2')).toContainText('Starts now');
	await expect(page.getByTestId('plan-busy').first()).toContainText('Busy with Test chair');
	await expect(page.getByTestId('plan-busy').first()).toContainText(' to ');

	// The other build's plan agrees after a reload: it is second now.
	await openPlan(page, first);
	await openPlanSettings(page, 'builds');
	await expect(page.getByTestId('plan-build').nth(1)).toContainText('(this build)');
	await expect(page.getByTestId('plan-state').first()).toContainText('Planned for Second chair');
	await expect(page.getByTestId('plan-row').first().locator('.plv-r2')).not.toContainText(
		'Starts now'
	);

	// Moving it back restores the first order; the first Move up button of the top build is disabled.
	await expect(page.getByTestId('plan-build-up').first()).toBeDisabled();
	await page.getByTestId('plan-build-up').nth(1).click();
	await expect(page.getByTestId('plan-build').first()).toContainText('(this build)');
	await expect(page.getByTestId('plan-row').first().locator('.plv-r2')).toContainText('Starts now');
	await closePlanSettings(page);
});

test('the order is for editors: a viewer reads the list without buttons and the API refuses the write', async ({
	page,
	browser
}) => {
	test.setTimeout(150_000);
	const { org, second, chapterUrl } = await twoBuilds(page);
	const bad = await page.request.put(`/api/workspaces/${org}/plan-order`, {
		data: { order: 'nope' },
		headers: { origin: originOf(page) }
	});
	expect(bad.status()).toBe(400);
	await page.goto(chapterUrl);
	const email = uniqueEmail('planmulti-v');
	const link = await invite(page, email, 'viewer');
	const v = await joinViaInvite(browser, link, 'Vera Viewer', email);
	try {
		await openPlan(v.page, second);
		await openPlanSettings(v.page, 'builds');
		await expect(v.page.getByTestId('plan-build')).toHaveCount(2);
		for (const id of ['plan-build-up', 'plan-build-down'])
			await expect(v.page.getByTestId(id)).toHaveCount(0);
		const r = await v.page.request.put(`/api/workspaces/${org}/plan-order`, {
			data: { order: [second] },
			headers: { origin: originOf(v.page) }
		});
		expect(r.status()).toBe(403);
	} finally {
		await v.context.close();
	}
});
