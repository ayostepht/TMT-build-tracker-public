import { expect, test } from './fixtures';
import { createChapter, ownerWithBuild, shot, SHOTS_ON } from './helpers';

// Visual review of the one Printers place: the list, one printer's page and the add page at phone
// and desktop width, light and dark. Runs only with SHOTS_DIR set; pictures go to
// SHOTS_DIR/printers-one-place/. Link printers are saved disabled and never dialled.
test.skip(!SHOTS_ON, 'set SHOTS_DIR to write screenshots');

const DIR = 'printers-one-place';
const LINK = 'https://shared-e2eshots12345678.octoeverywhere.com';

test('printers one-place screenshots', async ({ page }) => {
	test.setTimeout(240_000);
	await page.setViewportSize({ width: 1440, height: 900 });
	const { chapterUrl, buildId } = await ownerWithBuild(page, 'opl-shots');
	const org = (
		(await (await page.request.get(`/api/builds/${buildId}/printer-jobs`)).json()) as {
			organizationId: string;
		}
	).organizationId;
	const origin = { origin: new URL(page.url()).origin };
	const make = async (data: object) => {
		const r = await page.request.post('/api/printers', {
			data: { organizationId: org, ...data },
			headers: origin
		});
		expect(r.ok(), await r.text()).toBe(true);
		return ((await r.json()) as { printer: { id: string } }).printer.id;
	};
	await make({ name: 'Garage printer', kind: 'manual' });
	const linkId = await make({
		name: 'Shop Klipper',
		kind: 'moonraker',
		enabled: false,
		secrets: { shareLink: LINK, apiKey: 'KEY' }
	});
	// A second team, so the switcher is shown and follows the team being viewed.
	await createChapter(page, `Second ${Date.now().toString(36)}`);

	const pages: [string, string][] = [
		['list', `${chapterUrl}/printers`],
		['printer', `${chapterUrl}/printers/${linkId}`],
		['add', `${chapterUrl}/printers/new`]
	];
	for (const [w, h] of [
		[390, 844],
		[1440, 900]
	]) {
		await page.setViewportSize({ width: w, height: h });
		for (const scheme of ['light', 'dark'] as const) {
			await page.emulateMedia({ colorScheme: scheme });
			for (const [name, url] of pages) {
				await page.goto(url);
				await page.waitForLoadState('networkidle');
				await shot(page, `${DIR}/${name}-${w}-${scheme}.png`, { fullPage: true });
			}
		}
	}
});

test('a stopped printer page screenshots', async ({ page }) => {
	test.setTimeout(120_000);
	const { chapterUrl, buildId } = await ownerWithBuild(page, 'opl-stopshots');
	const org = (
		(await (await page.request.get(`/api/builds/${buildId}/printer-jobs`)).json()) as {
			organizationId: string;
		}
	).organizationId;
	const r = await page.request.post('/api/printers', {
		data: {
			organizationId: org,
			name: 'Stopped bench',
			kind: 'elegoo-sdcp',
			enabled: false,
			secrets: { shareLink: LINK }
		},
		headers: { origin: new URL(page.url()).origin }
	});
	expect(r.ok(), await r.text()).toBe(true);
	const id = ((await r.json()) as { printer: { id: string } }).printer.id;
	for (const [w, h] of [
		[390, 844],
		[1440, 900]
	]) {
		await page.setViewportSize({ width: w, height: h });
		await page.goto(`${chapterUrl}/printers/${id}`);
		await expect(page.getByTestId('printer-stopped')).toBeVisible();
		await shot(page, `${DIR}/stopped-${w}.png`, { fullPage: true });
	}
});
