import { withE2eDb } from './db';
import { expect, test } from './fixtures';
import { keepPrintedVisible, ownerWithBuild, row } from './helpers';

/**
 * A part on two plates (Harness and Straps, split over plates 17 and 18): the Print tab grouped by
 * plate lists it under each plate, each row's chip names its own heading's plate, and the
 * `#part-harness` jump anchor exists once. The split is written into this spec's own build.
 */

const SLUG = 'harness';
const FIRST = 17;
const SECOND = 18;

test('a part on two plates shows under both plate headings', async ({ page }) => {
	const { buildId } = await ownerWithBuild(page, 'split');

	await withE2eDb(async (sql) => {
		const [r] = await sql<{ parts: string[] }[]>`
			select parts from build_plates where build_id = ${buildId} and number = ${FIRST}`;
		const parts = r.parts.includes(SLUG) ? r.parts : [...r.parts, SLUG];
		await sql`
			update build_plates set parts = ${sql.json(parts)}
			where build_id = ${buildId} and number = ${FIRST}`;
	});

	await keepPrintedVisible(page, buildId);
	await page.evaluate((id) => {
		const k = `tmt-ui:${id}`;
		const u = JSON.parse(localStorage.getItem(k) ?? '{}');
		u.group = 'plate';
		localStorage.setItem(k, JSON.stringify(u));
	}, buildId);

	for (const width of [1280, 390, 360]) {
		await page.setViewportSize({ width, height: 900 });
		await page.goto(`/builds/${buildId}/print`);
		await page.waitForLoadState('networkidle');

		for (const plate of [FIRST, SECOND]) {
			const group = page.locator('.group').filter({
				has: page.locator('.group-head h2', { hasText: new RegExp(`Plate ${plate}(?!\\d)`) })
			});
			await expect(group, `plate ${plate} heading at ${width}px`).toHaveCount(1);
			const rows = group.locator(`.row[data-id="${SLUG}"]`);
			await expect(rows, `${SLUG} row under plate ${plate} at ${width}px`).toHaveCount(1);
			await expect(rows.locator('.pset.plate')).toHaveText(`Plate ${plate}`);
		}

		await expect(row(page, SLUG)).toHaveCount(2);
		await expect(page.locator(`#part-${SLUG}`)).toHaveCount(1);

		const overflow = await page.evaluate(
			() => document.documentElement.scrollWidth - document.documentElement.clientWidth
		);
		expect(overflow, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
	}
});
