import { expect, test } from './fixtures';
import { ownerWithBuild, shot, SHOTS_ON } from './helpers';

// Files tab scrolled to the very bottom on phones: nothing hidden behind the fixed bottom tab bar.
// Off unless SHOTS_DIR is set (pictures go to SHOTS_DIR/stage2b-plates).
const SHOTS = 'stage2b-plates';
test.skip(!SHOTS_ON, 'set SHOTS_DIR to write screenshots');

test('Files tab bottom clears the phone tab bar at 360 and 390', async ({ page }) => {
	test.setTimeout(120_000);
	const { buildId } = await ownerWithBuild(page, 'stage2b');
	for (const w of [360, 390]) {
		await page.setViewportSize({ width: w, height: 844 });
		await page.goto(`/builds/${buildId}/files`);
		await page.waitForLoadState('networkidle');
		await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
		await page.waitForTimeout(300);
		const m = await page.evaluate(() => {
			const bar = document.querySelector('nav.tabs[data-bottom] .tb-in');
			const barTop = bar ? bar.getBoundingClientRect().top : window.innerHeight;
			const last = [...document.querySelectorAll('.plate-card, .card, .anchor')].pop()!;
			return { barTop, lastBottom: last.getBoundingClientRect().bottom, found: !!bar };
		});
		console.log(`BOTTOM ${w}px`, JSON.stringify(m));
		expect(m.lastBottom).toBeLessThanOrEqual(m.barTop + 1);
		await shot(page, `${SHOTS}/files-bottom-${w}.png`);
	}
});
