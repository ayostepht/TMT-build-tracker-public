import { test, expect } from './fixtures';
import type { Locator, Page } from '@playwright/test';
import {
	apiMove,
	blockOf,
	blocksOn,
	confirmMove,
	laneOf,
	openPlan,
	plateOf,
	setupMove
} from './plan-move-helpers';

// Dragging a Plan timeline block with real mouse input (page.mouse: move, down, many small moves, up), the
// way a person does on a Mac. Runs in Chromium and WebKit (playwright.config.ts). Where the press lands on the
// block (centre, its label text, near its left edge) must not matter.

async function dragAcross(
	page: Page,
	block: Locator,
	lane: Locator,
	start: 'centre' | 'label' | 'edge'
) {
	await block.scrollIntoViewIfNeeded();
	const b = await block.boundingBox();
	const l = await lane.boundingBox();
	if (!b || !l) throw new Error('block or lane has no box');
	const y = b.y + b.height / 2;
	let x = b.x + b.width / 2;
	if (start === 'edge') x = b.x + 4;
	if (start === 'label') {
		const t = await block.locator('.ptl-text').boundingBox();
		if (!t) throw new Error('block has no label');
		x = t.x + Math.min(t.width / 2, 20);
	}
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x + 30, y + 10, { steps: 10 });
	await page.mouse.move(l.x + 156, l.y + l.height / 2, { steps: 15 });
}

for (const start of ['centre', 'label', 'edge'] as const) {
	test(`real mouse drag from the block ${start} to another printer lane`, async ({
		page,
		browserName
	}) => {
		test.setTimeout(150_000);
		const { buildId, idA, idB } = await setupMove(page, `drag${start}${browserName}`.slice(0, 14));
		await page.setViewportSize({ width: 1280, height: 900 });
		await openPlan(page, buildId);

		const block = blocksOn(page, idA).first();
		const plate = await plateOf(block);
		await dragAcross(page, block, laneOf(page, idB), start);

		await expect(page.getByTestId('plan-tl-ghost')).toBeVisible();
		await expect(laneOf(page, idB).getByTestId('plan-tl-drop')).toBeVisible();
		await expect(page.getByTestId('plan-tl-drop-label')).toContainText(/next: starts about/);
		// No text selection was started by the drag.
		expect(await page.evaluate(() => (getSelection()?.toString() ?? '').length)).toBe(0);
		await page.mouse.up();

		await expect(page.getByTestId('plan-tl-ghost')).toHaveCount(0);
		await confirmMove(page);
		const moved = blockOf(page, plate);
		await expect(moved).toHaveAttribute('data-printer', idB);
		await expect(moved).toHaveAttribute('data-manual', /.*/);
	});
}

// Wrong-plate and early-POST regressions: a block that is not first in its lane (a pinned block comes first)
// is dragged to another lane. Nothing may be sent before the mouse is released and the confirm answered, then
// exactly one move for exactly the dragged plate; the reloaded plan shows that plate (and only it) moved by hand.

type Layout = { name: string; width: number; height: number; zoom: 'week' | 'build' | null };

async function dragNotFirst(
	page: Page,
	label: string,
	layout: Layout,
	pick: 'third' | 'narrowest'
) {
	const { buildId, idA, idB } = await setupMove(page, label.slice(0, 14), {
		plates: [1, 2, 3, 4, 5, 6, 19],
		seconds: (n, w) => (n === 5 ? 360 : (w === 'a' ? 6 : 8) * 3600 + n * 600)
	});
	await page.setViewportSize({ width: layout.width, height: layout.height });
	await openPlan(page, buildId);
	if (layout.zoom) await page.getByTestId(`plan-tl-zoom-${layout.zoom}`).click();
	const agenda = layout.zoom === null;
	await expect(page.getByTestId(agenda ? 'plan-tl-agenda' : 'plan-tl-gantt')).toBeVisible();

	// Pin the first block of Alpha's lane, so a stale "first block of the lane" would show.
	const first = blocksOn(page, idA).first();
	const firstPlate = await plateOf(first);
	expect((await apiMove(page, buildId, firstPlate, idA)).ok()).toBe(true);
	await page.reload();
	await page.waitForLoadState('networkidle');
	await page.getByTestId('print-view-plan').click();
	if (layout.zoom) await page.getByTestId(`plan-tl-zoom-${layout.zoom}`).click();
	await expect(page.getByTestId('plan-tl-block').first()).toBeVisible();
	const lane = blocksOn(page, idA);
	await expect(lane.first()).toHaveAttribute('data-pinned', /.*/);
	const before = await lane.evaluateAll((els) => els.map((e) => e.getAttribute('data-plate')));
	expect(before.length).toBeGreaterThan(2);

	let block: Locator;
	if (pick === 'third') {
		// A long block shows on every day card it spans: take the first card of the third distinct plate.
		const distinct = [...new Set(before)];
		block = blockOf(page, Number(distinct[2])).first();
	} else {
		let best: { plate: string; w: number } | null = null;
		for (const p of before.slice(1)) {
			const bx = await blockOf(page, Number(p)).first().boundingBox();
			if (bx && (!best || bx.width < best.w)) best = { plate: p!, w: bx.width };
		}
		expect(best).not.toBeNull();
		expect(best!.w).toBeLessThan(30);
		block = blockOf(page, Number(best!.plate));
	}
	const plate = await plateOf(block);
	expect(plate).not.toBe(firstPlate);

	const posts: { plate: number }[] = [];
	page.on('request', (r) => {
		if (r.method() === 'POST' && r.url().includes('/plan/move'))
			posts.push(r.postDataJSON() as { plate: number });
	});

	// Centre the block: scrollIntoViewIfNeeded leaves one at the bottom edge of the viewport, under the fixed
	// bottom tab bar on a phone-width page, and then the press lands on a tab link instead of the block.
	await block.evaluate((el) => el.scrollIntoView({ block: 'center' }));
	const b = await block.boundingBox();
	const targetLane = await (
		agenda
			? block
					.locator('xpath=ancestor::*[@data-testid="plan-tl-day"]')
					.locator(`[data-testid="plan-tl-alane"][data-printer="${idB}"]`)
			: laneOf(page, idB)
	).boundingBox();
	if (!b || !targetLane) throw new Error('no box');
	const x = b.x + b.width / 2;
	const y = b.y + b.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x + 5, y + 12, { steps: 8 });
	await page.mouse.move(x + 5, targetLane.y + targetLane.height / 2, { steps: 15 });
	await expect(page.getByTestId('plan-tl-ghost')).toBeVisible();
	await expect(page.getByTestId('plan-tl-ghost')).toContainText(`Plate ${plate}`);
	if (agenda) {
		// The day cards mark the lane under the pointer instead of drawing a drop line.
		await expect(
			page.locator(`[data-testid="plan-tl-alane"][data-printer="${idB}"].ptl-aover`)
		).toHaveCount(1);
	} else {
		await expect(page.getByTestId('plan-tl-drop')).toBeVisible();
	}
	expect(posts).toHaveLength(0);
	// The move's answer is awaited before the reload below: a reload while the request is in flight aborts it.
	const answered = page.waitForResponse(
		(r) => r.request().method() === 'POST' && r.url().includes('/plan/move')
	);
	await page.mouse.up();
	await expect(page.getByTestId('plan-tl-ghost')).toHaveCount(0);
	const dlg = page.getByTestId('plan-move-confirm');
	// Either the confirm step opens (nothing sent yet) or, when the bed size is known, the move is sent once.
	await expect.poll(async () => (await dlg.isVisible()) || posts.length > 0).toBe(true);
	if (await dlg.isVisible()) {
		expect(posts).toHaveLength(0);
		await expect(dlg).toContainText(`${plate}`);
		await dlg.getByTestId('plan-move-confirm-go').click();
		await expect(dlg).toBeHidden();
	}
	await expect.poll(() => posts.length).toBe(1);
	expect(posts[0]!.plate).toBe(plate);
	expect((await answered).ok()).toBe(true);
	await expect(page.getByTestId('plan-move-notice')).toHaveCount(0);

	// The server's view after a reload: the dragged plate is on Bravo, by hand; nothing else was moved by hand.
	await page.reload();
	await page.waitForLoadState('networkidle');
	await page.getByTestId('print-view-plan').click();
	await expect(page.getByTestId('plan-tl-block').first()).toBeVisible();
	const movedBlock = blockOf(page, plate).first();
	await expect(movedBlock).toHaveAttribute('data-printer', idB);
	// The day cards carry no data-manual; the label of a hand-moved block says so in both layouts.
	await expect(movedBlock).toHaveAttribute('aria-label', /moved by hand/);
	// By hand: the plate pinned first and the one dragged, nothing else.
	const manual = await page
		.locator('[data-testid="plan-tl-block"][data-kind="plan"][aria-label*="moved by hand"]')
		.evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute('data-plate')))].sort());
	expect(manual).toEqual([String(firstPlate), String(plate)].sort());
	await expect(blockOf(page, Number(firstPlate)).first()).toHaveAttribute('data-printer', idA);
}

const CASES: { title: string; layout: Layout; pick: 'third' | 'narrowest' }[] = [
	{
		title: 'week view 1440x900, third block of a lane with a pinned first block',
		layout: { name: 'week', width: 1440, height: 900, zoom: 'week' },
		pick: 'third'
	},
	{
		title: 'whole build 1920x1080, narrowest block',
		layout: { name: 'build', width: 1920, height: 1080, zoom: 'build' },
		pick: 'narrowest'
	},
	{
		title: 'day cards at 700 px wide with a mouse',
		layout: { name: 'cards', width: 700, height: 900, zoom: null },
		pick: 'third'
	}
];

for (const c of CASES) {
	test(`drag moves exactly the dragged plate, once, after the drop: ${c.title}`, async ({
		page,
		browserName
	}) => {
		test.setTimeout(180_000);
		await dragNotFirst(page, `nf${c.layout.name}${browserName}`, c.layout, c.pick);
	});
}

test.describe('device scale factor 1.5', () => {
	test.use({ deviceScaleFactor: 1.5 });
	test('whole build 1920x1080, narrowest block at 1.5x', async ({ page, browserName }) => {
		test.setTimeout(180_000);
		await dragNotFirst(
			page,
			`nfscale${browserName}`,
			{ name: 'build', width: 1920, height: 1080, zoom: 'build' },
			'narrowest'
		);
	});
});
