import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { createBuild, createChapter, openNav, signUp, uniqueEmail } from './helpers';

// A finished build (phase `done`, nothing left to print) is quiet in the lists: out of the nav Builds
// menu, in a closed "Finished (n)" group on the team page, after the active ones on /builds.
const settled = (page: Page) => page.waitForLoadState('networkidle');
const stamp = () => Date.now().toString(36);

const api = (page: Page, method: 'GET' | 'POST', url: string, data?: unknown) =>
	page.request.fetch(url, {
		method,
		data,
		headers: { origin: new URL(page.url()).origin }
	});

/** Every part of the build set to Printed, through the same endpoint the status badge uses. */
async function printEverything(page: Page, buildId: string) {
	const view = (await (await api(page, 'GET', `/api/builds/${buildId}/view`)).json()) as {
		state: Record<string, unknown>;
	};
	const slugs = Object.keys(view.state);
	for (const slug of slugs) {
		const r = await api(page, 'POST', `/api/builds/${buildId}/parts/${slug}/status`, {
			status: 'Printed'
		});
		expect(r.status(), `printing ${slug}`).toBe(200);
	}
	return slugs[0];
}

/** Hand the build off (phase `done`) the way the Finish tab's button does. */
async function handOff(page: Page, buildId: string) {
	const r = await api(page, 'POST', `/api/builds/${buildId}/handoff`, {});
	expect(r.status()).toBe(200);
	await page.goto(`/builds/${buildId}`);
	await expect(page.getByTestId('build-phase')).toHaveText('Handed off');
}

/** A fresh owner with a team; returns the team page's URL. */
async function newOwner(page: Page, label: string) {
	await signUp(page, 'Fin Owner', uniqueEmail(label));
	await createChapter(page, `Finished ${label} ${stamp()}`);
	return page.url();
}

/** One active build (a part printed) and one finished build, in a fresh team. */
async function teamWithBoth(page: Page, label: string) {
	const teamUrl = await newOwner(page, label);
	const active = `Active chair ${stamp()}`;
	const finished = `Finished chair ${stamp()}`;
	await page.goto(teamUrl);
	const activeId = await createBuild(page, active);
	const view = (await (await api(page, 'GET', `/api/builds/${activeId}/view`)).json()) as {
		state: Record<string, unknown>;
	};
	const some = await api(
		page,
		'POST',
		`/api/builds/${activeId}/parts/${Object.keys(view.state)[0]}/status`,
		{
			status: 'Printed'
		}
	);
	expect(some.status()).toBe(200);
	await page.goto(teamUrl);
	const finishedId = await createBuild(page, finished);
	const reopenSlug = await printEverything(page, finishedId);
	await handOff(page, finishedId);
	return { teamUrl, active, finished, activeId, finishedId, reopenSlug };
}

// Text, not role: a card inside the closed group is hidden, and role queries skip hidden elements.
const cardNamed = (page: Page, name: string) =>
	page.getByTestId('build-card').filter({ hasText: name });

async function openMenu(page: Page) {
	await openNav(page);
	await page.getByTestId('builds-menu').click();
	const panel = page.getByTestId('builds-menu-panel');
	await expect(panel).toBeVisible();
	return panel;
}

test('team page: the finished build sits in a closed group, the active one stays on top', async ({
	page
}) => {
	const { teamUrl, active, finished, finishedId } = await teamWithBoth(page, 'ws');
	await page.goto(teamUrl);
	await settled(page);

	await expect(cardNamed(page, active)).toBeVisible();
	const group = page.getByTestId('finished-builds');
	const toggle = page.getByTestId('finished-builds-toggle');
	await expect(toggle).toBeVisible();
	await expect(toggle).toHaveText('Finished (1)');
	await expect(group).toHaveJSProperty('open', false);
	// In the page, but hidden while the group is closed.
	await expect(cardNamed(page, finished)).toHaveCount(1);
	await expect(cardNamed(page, finished)).toBeHidden();
	await expect(page.getByTestId('no-active-builds')).toHaveCount(0);

	// Click opens it in place, a second click closes it again.
	await toggle.click();
	await expect(group).toHaveJSProperty('open', true);
	await expect(cardNamed(page, finished)).toBeVisible();
	await toggle.click();
	await expect(cardNamed(page, finished)).toBeHidden();

	// Keyboard: focus the summary, Enter opens it.
	await toggle.focus();
	await page.keyboard.press('Enter');
	await expect(group).toHaveJSProperty('open', true);
	await expect(cardNamed(page, finished)).toBeVisible();

	// The finished card still opens its build.
	await cardNamed(page, finished).getByRole('link', { name: finished, exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`/builds/${finishedId}$`));
	await expect(page.getByTestId('build-phase')).toHaveText('Handed off');
});

test('nav menu lists the active build only, and keeps All builds and New build', async ({
	page
}) => {
	const { active, finished } = await teamWithBoth(page, 'menu');
	await page.goto('/builds');
	await settled(page);
	const panel = await openMenu(page);
	await expect(panel.getByRole('link', { name: new RegExp(active) })).toBeVisible();
	await expect(panel.getByText(finished)).toHaveCount(0);
	await expect(page.getByTestId('builds-menu-none-active')).toHaveCount(0);
	await expect(panel.getByTestId('all-builds')).toBeVisible();
	await expect(panel.getByTestId('menu-new-build')).toBeVisible();
});

test('/builds shows both, the finished one after the "Finished (1)" label', async ({ page }) => {
	const { active, finished } = await teamWithBoth(page, 'all');
	await page.goto('/builds');
	await settled(page);
	const group = page.getByTestId('builds-group').filter({ hasText: finished });
	const label = group.getByTestId('builds-finished-label');
	await expect(label).toHaveText('Finished (1)');
	const activeLink = group.getByRole('link', { name: active, exact: true });
	const finishedLink = group.getByRole('link', { name: finished, exact: true });
	await expect(activeLink).toBeVisible();
	// Not collapsed here.
	await expect(finishedLink).toBeVisible();
	const [a, l, f] = await Promise.all([
		activeLink.boundingBox(),
		label.boundingBox(),
		finishedLink.boundingBox()
	]);
	expect(a!.y).toBeLessThan(l!.y);
	expect(l!.y).toBeLessThan(f!.y);
});

test('a part printed again brings the finished build back among the active ones', async ({
	page
}) => {
	const { teamUrl, finished, finishedId, reopenSlug } = await teamWithBoth(page, 'reopen');
	await page.goto(teamUrl);
	await settled(page);
	await expect(page.getByTestId('finished-builds')).toHaveCount(1);
	await expect(cardNamed(page, finished)).toBeHidden();

	// What a maker does when a print turns out bad: the part goes back to Reprint. The build moves back to printing.
	const r = await api(page, 'POST', `/api/builds/${finishedId}/parts/${reopenSlug}/status`, {
		status: 'Reprint'
	});
	expect(r.status()).toBe(200);

	await page.goto(teamUrl);
	await settled(page);
	await expect(page.getByTestId('finished-builds')).toHaveCount(0);
	await expect(cardNamed(page, finished)).toBeVisible();
	await expect(cardNamed(page, finished)).toContainText('Printing');
	await expect(cardNamed(page, finished)).not.toContainText('Handed off');

	const panel = await openMenu(page);
	await expect(panel.getByRole('link', { name: new RegExp(finished) })).toBeVisible();

	await page.goto('/builds');
	await expect(page.getByTestId('builds-finished-label')).toHaveCount(0);

	await page.goto(`/builds/${finishedId}`);
	await expect(page.getByTestId('build-phase')).toHaveText('Printing');
	await page.getByRole('link', { name: 'Activity', exact: true }).click();
	await expect(page.locator('.activity')).toContainText('moved back to the printing phase');
});

test('undoing a print log on a finished build moves it back to printing', async ({ page }) => {
	const teamUrl = await newOwner(page, 'undo');
	const name = `Undo chair ${stamp()}`;
	const id = await createBuild(page, name);
	type View = {
		state: Record<string, unknown>;
		plates: { number: number; perPartRuns?: boolean; parts: string[] }[];
	};
	const view = async () =>
		(await (await api(page, 'GET', `/api/builds/${id}/view`)).json()) as View;
	const plate = (await view()).plates.find((p) => !p.perPartRuns && p.parts.length >= 1)!;
	const logged = await api(page, 'POST', `/api/builds/${id}/runs`, {
		plateNumber: plate.number,
		date: '2026-11-03',
		result: 'Success',
		grams: 10
	});
	expect(logged.status()).toBe(200);
	const { id: runId } = (await logged.json()) as { id: string };
	await printEverything(page, id);
	await handOff(page, id);
	await page.goto(teamUrl);
	await settled(page);
	await expect(cardNamed(page, name)).toBeHidden();

	const parts = plate.parts.map((slug) => ({
		slug,
		status: 'To print',
		startedAt: null,
		printedOn: null,
		runEstSeconds: null,
		comps: {}
	}));
	const undo = await api(page, 'POST', `/api/builds/${id}/runs/${runId}/undo`, { parts });
	expect(undo.status()).toBe(200);

	await page.goto(`/builds/${id}`);
	await expect(page.getByTestId('build-phase')).toHaveText('Printing');
	await page.getByRole('link', { name: 'Activity', exact: true }).click();
	await expect(page.locator('.activity')).toContainText('moved back to the printing phase');
	await page.goto(teamUrl);
	await settled(page);
	await expect(cardNamed(page, name)).toBeVisible();
	await expect(page.getByTestId('finished-builds')).toHaveCount(0);
});

test('a user whose only build is finished sees "No builds in progress" and the group', async ({
	page
}) => {
	const teamUrl = await newOwner(page, 'only');
	const name = `Only chair ${stamp()}`;
	const id = await createBuild(page, name);
	await printEverything(page, id);
	await handOff(page, id);

	await page.goto(teamUrl);
	await settled(page);
	await expect(page.getByTestId('no-active-builds')).toHaveText('No builds in progress');
	await expect(page.getByTestId('build-card').filter({ visible: true })).toHaveCount(0);
	await expect(page.getByTestId('finished-builds-toggle')).toHaveText('Finished (1)');
	await page.getByTestId('finished-builds-toggle').click();
	await expect(cardNamed(page, name)).toBeVisible();
	// The empty-state card is for a team with no builds at all.
	await expect(page.getByTestId('landing-empty')).toHaveCount(0);

	const panel = await openMenu(page);
	await expect(page.getByTestId('builds-menu-none-active')).toHaveText('No builds in progress');
	await expect(panel.getByText(name)).toHaveCount(0);
	await expect(panel.getByText('No builds yet')).toHaveCount(0);
	await expect(panel.getByTestId('all-builds')).toBeVisible();
	await expect(panel.getByTestId('menu-new-build')).toBeVisible();
});

test('phone: no horizontal overflow with the finished group open', async ({ page }) => {
	test.setTimeout(120_000);
	const { teamUrl, finished } = await teamWithBoth(page, 'phone');

	for (const width of [390, 360]) {
		await page.setViewportSize({ width, height: 844 });
		await page.goto(teamUrl);
		await settled(page);
		await page.getByTestId('finished-builds-toggle').click();
		await expect(cardNamed(page, finished)).toBeVisible();
		const over = await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth
		);
		expect(over, `overflow at ${width}px`).toBeLessThanOrEqual(0);
		// The toggle is a comfortable tap target on a phone.
		const box = await page.getByTestId('finished-builds-toggle').boundingBox();
		expect(box!.height).toBeGreaterThanOrEqual(36);
	}
});
