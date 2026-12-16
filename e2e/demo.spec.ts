import { expect, test } from './fixtures';
import { openNav, openPlanSettings, shot, SHOTS_ON } from './helpers';
import { withE2eDb } from './db';
import type { Page } from '@playwright/test';

// The demo sandbox: /demo starts a private, throwaway workspace with a sample build, no account.
// Restrictions are enforced on the server, so most checks here call the API directly.

const SHOTS = 'wave3-demo';
const settled = (page: Page) => page.waitForLoadState('networkidle');

async function startDemo(page: Page): Promise<string> {
	await page.goto('/demo');
	await settled(page);
	await page.getByTestId('demo-start').click();
	await expect(page).toHaveURL(/\/builds\/[^/]+\/print$/, { timeout: 30_000 });
	return new URL(page.url()).pathname.split('/')[2];
}

async function shots(page: Page, name: string) {
	if (!SHOTS_ON) return;
	for (const scheme of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme: scheme });
		for (const [w, h] of [
			[390, 844],
			[1440, 900]
		] as const) {
			await page.setViewportSize({ width: w, height: h });
			await shot(page, `${SHOTS}/${name}-${w}-${scheme}.png`, { fullPage: true });
		}
	}
}

test('without Turnstile keys the demo shows no challenge and the privacy page says nothing about one', async ({
	page
}) => {
	await page.goto('/demo');
	await settled(page);
	await expect(page.getByTestId('demo-turnstile')).toHaveCount(0);
	await expect(page.getByTestId('demo-start')).toBeEnabled();
	expect(await page.content()).not.toContain('challenges.cloudflare.com');
	const csp = (await page.request.get('/demo')).headers()['content-security-policy'] ?? '';
	expect(csp).not.toContain('challenges.cloudflare.com');
	await page.goto('/privacy');
	await expect(page.getByTestId('privacy-turnstile')).toHaveCount(0);
});

test('the demo page says what you get and starts a demo with tracking first', async ({ page }) => {
	await page.goto('/demo');
	await settled(page);
	await expect(page.getByRole('heading', { level: 1 })).toContainText('Track a sample chair build');
	await expect(page.locator('main')).toContainText('24 hours');
	await expect(page.locator('main')).not.toContainText(/Discord/);
	await shots(page, 'demo-page');
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.emulateMedia({ colorScheme: 'light' });

	const buildId = await startDemo(page);
	await settled(page);
	await expect(page.getByTestId('demo-banner')).toContainText("You're in a demo");
	await expect(page.getByTestId('demo-banner')).toContainText(/deleted in \d+ hours?/);
	await expect(page.getByTestId('demo-sign-in')).toHaveAttribute('href', '/login');
	// the sample build is under way: a plate is printing and parts are printed
	await expect(page.locator('main')).toContainText('Sample chair');
	await expect(page.locator('main')).toContainText(/Printing/);
	await expect(page.locator('main')).toContainText(/Printed/);
	await shots(page, 'demo-build');

	// nav: the gallery link is there, and the demo has no team or account controls
	await page.setViewportSize({ width: 1280, height: 900 });
	await openNav(page);
	await expect(page.getByTestId('nav-gallery')).toHaveAttribute('href', '/gallery');
	await expect(page.getByRole('link', { name: 'Create a team' })).toHaveCount(0);

	// everything else works: mark a part
	const res = await page.request.get(`/api/builds/${buildId}/photos`);
	expect(res.status()).toBe(200);
});

test('starting a demo claims a ready-made spare and the pool makes the next one', async ({
	page
}) => {
	const spareIds = () =>
		withE2eDb(
			(sql) =>
				sql`select id from "user" where is_demo and email like 'spare-ready-%'` as Promise<
					{ id: string }[]
				>
		);
	await expect.poll(async () => (await spareIds()).length, { timeout: 60_000 }).toBeGreaterThan(0);
	const before = new Set((await spareIds()).map((r) => r.id));
	const buildId = await startDemo(page);
	// The claimed spare is now an ordinary demo (renamed, counted live) with this session, and owns the build.
	const claimed = await withE2eDb(
		(sql) => sql`
			select u.id, u.email from "user" u
			join member m on m.user_id = u.id
			join builds b on b.organization_id = m.organization_id
			where b.id = ${buildId}`
	);
	expect(claimed).toHaveLength(1);
	expect(before.has(claimed[0].id)).toBe(true);
	expect(claimed[0].email).toMatch(/^demo-.+@demo\.invalid$/);
	await expect(page.getByTestId('demo-banner')).toContainText("You're in a demo");
	// The next spare is made in the background.
	await expect
		.poll(async () => (await spareIds()).some((r) => !before.has(r.id)), { timeout: 60_000 })
		.toBe(true);
});

test('the server refuses uploads, printers, teams, invitations and export to a demo', async ({
	page
}) => {
	const buildId = await startDemo(page);
	const origin = new URL(page.url()).origin;
	const headers = { origin };
	const statuses: Record<string, number> = {};
	const post = async (name: string, path: string, data: unknown = {}, method = 'post') => {
		const res = await page.request.fetch(path, {
			method,
			headers,
			data: data as never
		});
		statuses[name] = res.status();
		return res;
	};
	await post('photo', `/api/builds/${buildId}/photos`, { x: 1 });
	await post('plates', `/api/builds/${buildId}/plates/upload?name=a.3mf`, 'PK');
	await post('printer', '/api/printers', { organizationId: 'x', name: 'p' });
	await post('printer-test', '/api/printers/test', { organizationId: 'x' });
	await post('camera-test', '/api/printers/camera-test', { organizationId: 'x' });
	await post('printer-edit', '/api/printers/x', { name: 'p' }, 'patch');
	await post('printer-delete', '/api/printers/x', {}, 'delete');
	await post('printer-settings', '/api/printers/settings', { organizationId: 'x' }, 'put');
	await post('printer-expect', '/api/printers/x/expect', {});
	await post('printer-job', '/api/printers/jobs/x', { action: 'dismiss' });
	await post('share', '/api/designs/x/share');
	await post('guide', '/api/templates/x/guide/pages/1', 'x');
	await post('model', '/api/templates/x/model', 'x');
	await post('geometry', '/api/templates/x/print-geometry', 'x');
	await post('snapshot', '/api/designs/x/snapshot', 'x', 'put');
	await post('org', '/api/auth/organization/create', { name: 'My team', slug: 'my-team' });
	const exp = await page.request.get('/api/account/export');
	statuses.export = exp.status();
	for (const [name, status] of Object.entries(statuses))
		expect([401, 403], `${name} -> ${status}`).toContain(status);
	for (const name of [
		'photo',
		'plates',
		'printer',
		'printer-test',
		'camera-test',
		'printer-edit',
		'printer-delete',
		'printer-settings',
		'printer-expect',
		'printer-job',
		'share',
		'snapshot',
		'org',
		'export'
	])
		expect(statuses[name], name).toBe(403);
	// a team really was not created
	await withE2eDb(async (sql) => {
		const rows = await sql`select 1 from organization where slug = 'my-team'`;
		expect(rows).toHaveLength(0);
	});
	// the account page is not for demos
	await page.goto('/account');
	await expect(page).toHaveURL(/\/workspace|\/teams\//);
});

test('signing out of the demo deletes it at once', async ({ page }) => {
	const buildId = await startDemo(page);
	await settled(page);
	const count = () =>
		withE2eDb(async (sql) => {
			const [r] = await sql<
				{ n: number }[]
			>`select count(*)::int as n from builds where id = ${buildId}`;
			return r.n;
		});
	expect(await count()).toBe(1);
	await openNav(page);
	await page.getByTestId('account-menu').click();
	await page.getByRole('button', { name: 'Sign out' }).click();
	await expect(page).toHaveURL(/\/\?notice=demo-ended/);
	await expect(page.getByTestId('home-notice')).toHaveText('The demo was deleted.');
	expect(await count()).toBe(0);
	// the old session is gone
	await page.goto('/workspace');
	await expect(page).toHaveURL(/\/login/);
});

test('a visitor with a demo can open the login page and sign in for real', async ({ page }) => {
	await startDemo(page);
	await page.goto('/login');
	await settled(page);
	await expect(page.getByText(/You are in the demo/)).toBeVisible();
	await expect(page.getByTestId('sign-in-google')).toBeVisible();
});

test('a demo may browse the gallery and copy a design, but never share one', async ({ page }) => {
	const buildId = await startDemo(page);
	const origin = new URL(page.url()).origin;
	// the demo's own sample design (seeded with the build)
	const [own] = await withE2eDb(
		(sql) => sql<{ id: string; slug: string; author: string }[]>`
			select d.id, d.slug, d.author_user_id as author from color_designs d
			join member m on m.user_id = d.author_user_id
			join builds b on b.organization_id = m.organization_id
			where b.id = ${buildId} and d.name = 'Sample colors'`
	);
	expect(own).toBeTruthy();

	const share = await page.request.post(`/api/designs/${own.id}/share`, { headers: { origin } });
	expect(share.status()).toBe(403);
	expect((await share.json()).error).toContain('not available in the demo');
	await withE2eDb(async (sql) => {
		const [r] = await sql<{ shared: boolean }[]>`
			select shared_at is not null as shared from color_designs where id = ${own.id}`;
		expect(r.shared).toBe(false);
	});

	// A design someone else shared (listed here directly): the demo sees it and may copy it.
	const [other] = await withE2eDb(
		(sql) => sql<{ id: string; slug: string }[]>`
			insert into color_designs (id, template_id, slug, name, author_user_id, roles, part_roles,
				shared_at, shared_by)
			select gen_random_uuid()::text, template_id, ${'demo-gallery-' + Date.now().toString(36)}, 'Demo gallery pick',
				null, roles, part_roles, now(), null
			from color_designs where id = ${own.id}
			returning id, slug`
	);
	try {
		await page.goto('/gallery');
		await expect(page.locator(`[data-gallery-design="${other.slug}"]`)).toBeVisible();
		const copy = await page.request.post(`/api/designs/${other.id}/copy`, { headers: { origin } });
		expect(copy.status()).toBe(200);
		const { id } = (await copy.json()) as { id: string };
		await withE2eDb(async (sql) => {
			const [r] = await sql<{ author: string; shared: boolean }[]>`
				select author_user_id as author, shared_at is not null as shared
				from color_designs where id = ${id}`;
			expect(r).toEqual({ author: own.author, shared: false });
		});
	} finally {
		await withE2eDb((sql) => sql`delete from color_designs where id = ${other.id}`);
	}
});

// The refreshed sample: two sample printers with hours, a plan across both, filament on hand with one
// color short, a saved custom part, and a second, finished build with its hand-off filled in.

const demoOrigin = (page: Page) => ({ origin: new URL(page.url()).origin });

/** The demo's own workspace id and its finished build id, read from the database. */
async function demoWorkspace(buildId: string) {
	return withE2eDb(async (sql) => {
		const [ws] = await sql<{ org: string }[]>`
			select organization_id as org from builds where id = ${buildId}`;
		const [fin] = await sql<{ id: string }[]>`
			select id from builds where organization_id = ${ws.org} and name = 'Finished sample chair'`;
		return { org: ws.org, finishedId: fin.id };
	});
}

test('the demo plans across two sample printers, failed plate first as a reprint, and filament is partly short', async ({
	page
}) => {
	test.setTimeout(120_000);
	const buildId = await startDemo(page);
	await page.setViewportSize({ width: 1440, height: 900 });
	await settled(page);

	// Print page: the Plan view is offered and has plates on both printers
	await page.getByTestId('print-view-plan').click();
	await expect(page.getByTestId('plan-view')).toBeVisible();
	const lanes = page.getByTestId('plan-printer');
	await expect(lanes).toHaveCount(2);
	await expect(lanes.filter({ hasText: 'Printer 1' })).toHaveCount(1);
	await expect(lanes.filter({ hasText: 'Printer 2' })).toHaveCount(1);
	for (const lane of await lanes.all())
		await expect(lane.getByTestId('plan-row').first()).toBeVisible();
	// The timeline (the default), and its text list, carry plates for both printers too
	await expect(page.getByTestId('plan-timeline')).toBeVisible();
	await expect(page.getByTestId('plan-tl-block').first()).toBeVisible();

	// the failed plate (every part waiting for a reprint) is the first thing planned
	const view = (await (await page.request.get(`/api/builds/${buildId}/view`)).json()) as {
		plates: { number: number; parts: string[] }[];
		state: Record<string, { status?: string }>;
	};
	const failed = view.plates.find(
		(p) => p.parts.length > 0 && p.parts.every((s) => view.state[s]?.status === 'Reprint')
	);
	expect(failed, 'a plate waiting for a reprint').toBeTruthy();
	await expect(page.getByTestId('plan-tl-list').locator('li').first()).toContainText(
		`Plate ${failed!.number}`
	);
	await expect(
		page.locator(`[data-testid="plan-row"][data-plate="${failed!.number}"]`).first()
	).toBeVisible();
	// Printer 2 has no hours (attended around the clock), so whatever the time of day its first plate
	// starts now. Printer 1 only runs on weekdays 07:00 to 22:00 UTC, so its first plate may start later:
	// nothing here depends on the clock for Printer 1.
	await expect(
		lanes.filter({ hasText: 'Printer 2' }).getByTestId('plan-row').first()
	).toContainText(/now to/);

	// the calendar of printer hours is in Plan settings, with the demo note on the read-only tabs
	await openPlanSettings(page, 'hours');
	await expect(page.getByTestId('plan-calendar')).toBeVisible();
	for (const tab of ['hours', 'printers', 'builds'] as const) {
		await openPlanSettings(page, tab);
		await expect(page.getByTestId('plan-demo-note')).toContainText(
			'This is not available in the demo'
		);
	}
	await page.getByTestId('plan-settings-done').click();
	await shots(page, 'demo-plan');

	// Overview: filament on hand, most colors covered and one short; deliver-by is a readable date
	await page.goto(`/builds/${buildId}`);
	await settled(page);
	const tiles = page.getByTestId('filament-tile');
	await expect(tiles.filter({ hasText: /\bshort\b/ })).toHaveCount(1);
	await expect(tiles.filter({ hasText: /\bspare\b/ }).first()).toBeVisible();
	await expect(page.getByTestId('deliver-by')).toContainText(/Deliver by \w{3} \d{1,2} \w{3}/);
	await expect(page.getByTestId('deliver-by')).not.toContainText(/\d{4}-\d{2}-\d{2}/);
	await shots(page, 'demo-overview');

	// the plan overview on the workspace page shows the reprint and the next plates per printer
	await page.goto('/workspace');
	await settled(page);
	await expect(page.locator('main')).toContainText('Reprint');
	await expect(page.locator('main')).toContainText(/Next on Printer 1/);
	await expect(page.locator('main')).toContainText(/Next on Printer 2/);
});

test('the Plan page fits a phone', async ({ page }) => {
	test.setTimeout(90_000);
	await startDemo(page);
	for (const width of [390, 360]) {
		await page.setViewportSize({ width, height: 844 });
		await page.getByTestId('print-view-plan').click();
		await expect(page.getByTestId('plan-view')).toBeVisible();
		// on a phone the text list is tucked under "List view"; the timeline carries the plates
		await expect(page.getByTestId('plan-timeline')).toBeVisible();
		const over = await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth
		);
		expect(over, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(1);
	}
});

test('the demo has a saved custom part, a finished build with its hand-off, and no way to make a team', async ({
	page
}) => {
	test.setTimeout(120_000);
	const buildId = await startDemo(page);
	const { org, finishedId } = await demoWorkspace(buildId);
	const lib = await page.request.get(`/api/custom-library?organizationId=${org}`);
	expect(lib.status()).toBe(200);
	const pieces = ((await lib.json()) as { pieces: { name: string }[] }).pieces;
	expect(pieces.map((p) => p.name)).toEqual(['Cup holder']);

	// the second build: finished, with the hand-off and a summary
	await page.goto('/workspace');
	await settled(page);
	await expect(page.locator('main')).toContainText('Finished (1)');
	await expect(page.locator('main')).not.toContainText(/\b\d{4}-\d{2}-\d{2}\b/);
	await page.goto(`/builds/${finishedId}/finish#handoff`);
	await settled(page);
	await expect(page.getByTestId('build-phase')).toHaveText('Handed off');
	await expect(page.getByLabel('Recipient name')).toHaveValue('Sample recipient');
	await expect(page.getByLabel('Location')).toHaveValue('Sample location');
	await expect(page.getByLabel('Notes (fitting, adjustments, follow-up)')).toHaveValue(
		/spare set of bolts/
	);
	await page.getByTestId('open-summary').click();
	await expect(page).toHaveURL(/\/summary$/);
	await expect(page.locator('main')).toContainText('Finished sample chair');
	await expect(page.locator('main')).toContainText('Sample recipient');
	await expect(page.locator('main')).toContainText('Sample location');
	await shots(page, 'demo-summary');

	// teams: the card says it is not available instead of offering the create-team form
	await page.goto('/workspace');
	await settled(page);
	await expect(page.getByTestId('teams-demo-note')).toContainText(
		'This is not available in the demo'
	);
	await expect(page.getByRole('link', { name: 'Create a team' })).toHaveCount(0);
	await page.goto('/onboarding');
	await settled(page);
	await expect(page.locator('main')).toContainText('This is not available in the demo');
	await expect(page.getByRole('button', { name: /create/i })).toHaveCount(0);
	await expect(page.locator('main form')).toHaveCount(0);
});

test('a demo cannot add or change printers or the build order, but may move a plate on the plan', async ({
	page
}) => {
	test.setTimeout(120_000);
	const buildId = await startDemo(page);
	const headers = demoOrigin(page);
	const { org } = await demoWorkspace(buildId);
	await page.goto(`/builds/${buildId}/print`);
	await settled(page);
	await page.getByTestId('print-view-plan').click();
	await expect(page.getByTestId('plan-printer').first()).toBeVisible();
	const printerIds = await page
		.getByTestId('plan-printer')
		.evaluateAll((els) => els.map((e) => e.getAttribute('data-printer') ?? ''));
	expect(printerIds).toHaveLength(2);

	// refused: a new printer, an edit of a sample printer, and a new build order
	const create = await page.request.post('/api/printers', {
		data: { organizationId: org, name: 'Printer 3', kind: 'manual' },
		headers
	});
	expect(create.status()).toBe(403);
	const edit = await page.request.patch(`/api/printers/${printerIds[0]}`, {
		data: { name: 'Renamed' },
		headers
	});
	expect(edit.status()).toBe(403);
	const order = await page.request.put(`/api/workspaces/${org}/plan-order`, {
		data: { order: [buildId] },
		headers
	});
	expect(order.status()).toBe(403);
	await withE2eDb(async (sql) => {
		const rows = await sql`select name from printers where organization_id = ${org} order by name`;
		expect(rows.map((r) => r.name)).toEqual(['Printer 1', 'Printer 2']);
	});

	// allowed: pin a waiting plate to the other printer
	const row = page.getByTestId('plan-printer').first().getByTestId('plan-row').first();
	const plate = Number(await row.getAttribute('data-plate'));
	const lane = await page.getByTestId('plan-printer').first().getAttribute('data-printer');
	const target = printerIds.find((id) => id !== lane)!;
	const move = await page.request.post(`/api/builds/${buildId}/plan/move`, {
		data: { plate, printerId: target, confirm: true },
		headers
	});
	expect(move.status()).toBe(200);
});
