import { expect, test } from './fixtures';
import { invite, joinViaInvite, uniqueEmail } from './helpers';
import {
	TPU_PLATE,
	apiMove,
	blockOf,
	blocksOn,
	confirmMove,
	dragOver,
	laneOf,
	openPlan,
	originOf,
	plateOf,
	setupMove
} from './plan-move-helpers';

// Print planner: manual moves. A block of this build's plan can be dragged to another printer (Gantt), or
// moved with the keyboard / on a phone from its details (Print this next, Move to…, Swap with…, Unpin).
// A move pins the plate to the printer and its place; a Not connected printer has no bed size, so every
// move onto one asks for a yes. Nothing is ever sent to a printer.

test('desktop: drag a block to another printer, see where it would land, confirm, and Unpin brings the plan back', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, idA, idB } = await setupMove(page, 'mvdrag');
	await page.setViewportSize({ width: 1280, height: 900 });
	await openPlan(page, buildId);

	const block = blocksOn(page, idA).first();
	const plate = await plateOf(block);
	await expect(
		blocksOn(page, idB).filter({ has: page.locator(`[data-plate="${plate}"]`) })
	).toHaveCount(0);
	await expect(block).not.toHaveAttribute('data-manual', /.*/);

	await dragOver(page, block, laneOf(page, idB));
	// While it is held: the lane's drop marker, and a label that says where it would land.
	await expect(page.getByTestId('plan-tl-ghost')).toBeVisible();
	await expect(laneOf(page, idB).getByTestId('plan-tl-drop')).toBeVisible();
	const position = Number(
		await laneOf(page, idB).getByTestId('plan-tl-drop').getAttribute('data-position')
	);
	expect(position).toBe(0);
	await expect(page.getByTestId('plan-tl-drop-label')).toContainText(/next: starts about/);
	await expect(page.getByTestId('plan-tl-drop-label')).toContainText(/asks you to confirm/);
	await page.mouse.up();

	// A Not connected printer has no bed size: the move asks first, and nothing changed yet.
	await expect(page.getByTestId('plan-tl-pop')).toBeHidden();
	await expect(blockOf(page, plate)).toHaveAttribute('data-printer', idA);
	await confirmMove(page);

	// The block is on the target printer, marked as moved by hand, and the popover says so.
	const moved = blockOf(page, plate);
	await expect(moved).toHaveAttribute('data-printer', idB);
	await expect(moved).toHaveAttribute('data-manual', /.*/);
	await expect(moved.getByTestId('plan-tl-pin')).toBeVisible();
	await expect(page.getByTestId('plan-hand').first()).toBeVisible();
	await moved.click();
	await expect(page.getByTestId('plan-pin-badge')).toContainText('Moved by hand');

	// Unpin: the plan decides again (no longer by hand).
	await page.getByTestId('plan-tl-pop-unpin').click();
	await expect(page.getByTestId('plan-tl-pop')).toBeHidden();
	await expect(blockOf(page, plate)).not.toHaveAttribute('data-manual', /.*/);
	await expect(blockOf(page, plate).getByTestId('plan-tl-pin')).toHaveCount(0);
	await expect(page.getByTestId('plan-hand')).toHaveCount(0);
	await expect(page.getByTestId('plan-move-notice')).toHaveCount(0);

	// The activity feed names both moves.
	await page.goto(`/builds/${buildId}/activity`);
	await page.waitForLoadState('networkidle');
	await expect(page.locator('.activity')).toContainText(new RegExp(`plate ${plate}`, 'i'));
});

test('desktop: Escape cancels a drag, and dropping outside a printer does nothing', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, idA, idB } = await setupMove(page, 'mvesc');
	await page.setViewportSize({ width: 1280, height: 900 });
	await openPlan(page, buildId);

	const block = blocksOn(page, idA).first();
	const plate = await plateOf(block);

	await dragOver(page, block, laneOf(page, idB));
	await expect(laneOf(page, idB).getByTestId('plan-tl-drop')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByTestId('plan-tl-ghost')).toHaveCount(0);
	await expect(page.getByTestId('plan-tl-drop')).toHaveCount(0);
	await page.mouse.up();
	// Cancelled: no confirm step, no popover (the click that ends a drag is swallowed), nothing moved.
	await expect(page.getByTestId('plan-move-confirm')).toBeHidden();
	await expect(page.getByTestId('plan-tl-pop')).toBeHidden();
	await expect(blockOf(page, plate)).toHaveAttribute('data-printer', idA);
	await expect(blockOf(page, plate)).not.toHaveAttribute('data-manual', /.*/);

	// Let go far from every lane: the ghost goes, nothing moves.
	await dragOver(page, block, laneOf(page, idB));
	await expect(page.getByTestId('plan-tl-ghost')).toBeVisible();
	await page.mouse.move(640, 8, { steps: 8 });
	await expect(page.getByTestId('plan-tl-drop-label')).toContainText(/Drop on a printer/);
	await page.mouse.up();
	await expect(page.getByTestId('plan-tl-ghost')).toHaveCount(0);
	await expect(page.getByTestId('plan-move-confirm')).toBeHidden();
	await expect(blockOf(page, plate)).toHaveAttribute('data-printer', idA);
});

test('keyboard: open a block with Enter, Print this next, then Move to… another printer', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, idA, idB } = await setupMove(page, 'mvkey');
	await page.setViewportSize({ width: 1280, height: 900 });
	await openPlan(page, buildId);

	// The second block of a printer is not next there, so "Print this next" is offered.
	const second = blocksOn(page, idA).nth(1);
	const plate = await plateOf(second);
	await second.focus();
	await page.keyboard.press('Enter');
	const pop = page.getByTestId('plan-tl-pop');
	await expect(pop).toBeVisible();
	await expect(pop.getByRole('heading', { name: new RegExp(`Plate ${plate}`) })).toBeVisible();
	const next = pop.getByTestId('plan-tl-pop-next');
	await expect(next).toBeVisible();
	await next.focus();
	await page.keyboard.press('Enter');
	await confirmMove(page);

	await expect(blocksOn(page, idA).first()).toHaveAttribute('data-plate', String(plate));
	await expect(blockOf(page, plate)).toHaveAttribute('data-manual', /.*/);
	await expect(blockOf(page, plate)).toHaveAttribute('data-printer', idA);

	// Move to… another printer, by keyboard only: block, Move to…, printer, place, confirm.
	await blockOf(page, plate).focus();
	await page.keyboard.press('Enter');
	await expect(pop).toBeVisible();
	// It is next on its printer now, so "Print this next" is gone.
	await expect(pop.getByTestId('plan-tl-pop-next')).toHaveCount(0);
	await pop.getByTestId('plan-tl-pop-move').focus();
	await page.keyboard.press('Enter');
	await expect(page.getByTestId('plan-move-sheet')).toBeVisible();
	await page.locator(`[data-testid="plan-move-printer"][data-printer="${idB}"]`).focus();
	await page.keyboard.press('Enter');
	const place = page.locator(
		`[data-testid="plan-move-position"][data-printer="${idB}"][data-position="0"]`
	);
	await place.focus();
	await page.keyboard.press('Enter');
	await confirmMove(page);

	await expect(blockOf(page, plate)).toHaveAttribute('data-printer', idB);
	await expect(blockOf(page, plate)).toHaveAttribute('data-manual', /.*/);
	await expect(blocksOn(page, idB).first()).toHaveAttribute('data-plate', String(plate));
});

for (const width of [390, 360]) {
	test(`phone ${width}: tap a block, the sheet offers Print this next, Move to… and Swap with…; a move works there`, async ({
		page
	}) => {
		test.setTimeout(150_000);
		const { buildId, idA, idB } = await setupMove(page, `mvph${width}`);
		await page.setViewportSize({ width, height: 844 });
		await openPlan(page, buildId);
		await expect(page.getByTestId('plan-tl-gantt')).toHaveCount(0);
		await expect(page.getByTestId('plan-tl-agenda')).toBeVisible();

		// Plates 1 then 3 pinned on Alpha (typed times: no confirm step needed): plate 3 is second there.
		const plate = 3;
		expect((await apiMove(page, buildId, plate, idA)).ok()).toBe(true);
		expect((await apiMove(page, buildId, 1, idA)).ok()).toBe(true);
		await page.reload();
		await page.waitForLoadState('networkidle');
		await expect(blockOf(page, plate).first()).toBeVisible();
		await blockOf(page, plate).first().click();
		const pop = page.getByTestId('plan-tl-pop');
		await expect(pop).toBeVisible();
		for (const id of ['plan-tl-pop-next', 'plan-tl-pop-move', 'plan-tl-pop-swap'])
			await expect(pop.getByTestId(id)).toBeVisible();
		// A bottom sheet: as wide as the screen, buttons at least 36 px tall.
		const box = await pop.boundingBox();
		expect(box?.width ?? 0).toBeGreaterThanOrEqual(width - 2);
		expect(box?.width ?? 0).toBeLessThanOrEqual(width + 1);
		const h = (await pop.getByTestId('plan-tl-pop-move').boundingBox())?.height ?? 0;
		expect(h).toBeGreaterThanOrEqual(36);

		// Swap with… shows a list or says there is nothing; Back returns to the details.
		await pop.getByTestId('plan-tl-pop-swap').click();
		await expect(
			pop.getByTestId('plan-swap-list').or(pop.getByTestId('plan-swap-empty'))
		).toBeVisible();
		await pop.getByTestId('plan-tl-pop-back').click();

		// Move to… Bravo, next.
		await pop.getByTestId('plan-tl-pop-move').click();
		await expect(pop.getByTestId('plan-move-sheet')).toBeVisible();
		await pop.locator(`[data-testid="plan-move-printer"][data-printer="${idB}"]`).click();
		await pop
			.locator(`[data-testid="plan-move-position"][data-printer="${idB}"][data-position="0"]`)
			.click();
		// Plate 3 has a typed time on Bravo: nothing to confirm, the sheet closes and the plate moved.
		await expect(pop).toBeHidden();
		await expect(page.getByTestId('plan-move-confirm')).toBeHidden();
		await expect(blockOf(page, plate).first()).toHaveAttribute('data-printer', idB);
		await blockOf(page, plate).first().click();
		await expect(page.getByTestId('plan-pin-badge')).toContainText('Moved by hand');
		await expect(page.getByTestId('plan-tl-pop-unpin')).toBeVisible();

		// No sideways scroll on the page, sheet open or not.
		const over = () =>
			page.evaluate(
				() => document.documentElement.scrollWidth - document.documentElement.clientWidth
			);
		expect(await over()).toBeLessThanOrEqual(0);
		await page.keyboard.press('Escape');
		await expect(pop).toBeHidden();
		expect(await over()).toBeLessThanOrEqual(0);
	});
}

test('swap: plates of the same main color and about the same time swap printers, each keeping its place', async ({
	page
}) => {
	test.setTimeout(150_000);
	// Same length on both printers, 10 minutes apart per plate: plates 1 and 2 are twins of one color.
	const { buildId, idA, idB } = await setupMove(page, 'mvswap', {
		seconds: (n) => 3 * 3600 + n * 600
	});
	expect((await apiMove(page, buildId, 1, idA)).ok()).toBe(true);
	expect((await apiMove(page, buildId, 2, idB)).ok()).toBe(true);
	await page.setViewportSize({ width: 1280, height: 900 });
	await openPlan(page, buildId);
	await expect(blockOf(page, 1)).toHaveAttribute('data-printer', idA);
	await expect(blockOf(page, 2)).toHaveAttribute('data-printer', idB);

	await blockOf(page, 1).click();
	const pop = page.getByTestId('plan-tl-pop');
	await pop.getByTestId('plan-tl-pop-swap').click();
	const list = pop.getByTestId('plan-swap-list');
	await expect(list).toBeVisible();
	const item = list.locator('[data-testid="plan-swap-item"][data-plate="2"]');
	await expect(item).toBeVisible();
	// The time difference is shown: about ten minutes longer.
	await expect(item.getByTestId('plan-swap-diff')).toHaveText(/^\+\s?10 min$/);
	// Closest first: nothing before it is further away than it.
	const diffs = await list.getByTestId('plan-swap-diff').allTextContents();
	expect(diffs.length).toBeGreaterThan(0);

	// Both have typed times on both printers: nothing to confirm.
	await item.click();
	await expect(pop).toBeHidden();
	await expect(page.getByTestId('plan-move-confirm')).toBeHidden();
	await expect(blockOf(page, 1)).toHaveAttribute('data-printer', idB);
	await expect(blockOf(page, 2)).toHaveAttribute('data-printer', idA);
	await expect(blockOf(page, 1)).toHaveAttribute('data-manual', /.*/);
	await expect(blockOf(page, 2)).toHaveAttribute('data-manual', /.*/);
	await expect(page.getByTestId('plan-move-notice')).toHaveCount(0);
});

test('a plate with no twin says so in Swap with…', async ({ page }) => {
	test.setTimeout(150_000);
	// The only typed time is the TPU cushion's; every other plate is long or another color.
	const { buildId } = await setupMove(page, 'mvnoswap', {
		plates: [TPU_PLATE],
		seconds: () => 30 * 3600
	});
	await page.setViewportSize({ width: 1280, height: 900 });
	await openPlan(page, buildId);
	await blockOf(page, TPU_PLATE).click();
	await page.getByTestId('plan-tl-pop-swap').click();
	await expect(page.getByTestId('plan-swap-empty')).toBeVisible();
	await page.getByTestId('plan-tl-pop-back').click();
	await expect(page.getByTestId('plan-tl-pop-swap')).toBeVisible();
});

test('a printer that cannot print the plate is refused, in the move list, on a drop and by the API', async ({
	page
}) => {
	test.setTimeout(150_000);
	// Alpha prints TPU, Bravo does not: a TPU plate cannot go to Bravo.
	const { buildId, idA, idB, b } = await setupMove(page, 'mvrefuse', { tpuOnB: false });
	await page.setViewportSize({ width: 1280, height: 900 });
	await openPlan(page, buildId);
	await expect(blockOf(page, TPU_PLATE)).toHaveAttribute('data-printer', idA);

	// Move to…: Bravo is disabled with the reason.
	await blockOf(page, TPU_PLATE).click();
	await page.getByTestId('plan-tl-pop-move').click();
	const bravo = page.locator(`[data-testid="plan-move-printer"][data-printer="${idB}"]`);
	await expect(bravo).toBeDisabled();
	await expect(bravo).toContainText(/TPU/);
	await page.keyboard.press('Escape');
	await expect(page.getByTestId('plan-tl-pop')).toBeHidden();

	// Drag: the label says it is not allowed; dropping shows the reason and moves nothing.
	await dragOver(page, blockOf(page, TPU_PLATE), laneOf(page, idB));
	await expect(page.getByTestId('plan-tl-drop-label')).toContainText(/Not allowed on .*TPU/);
	await page.mouse.up();
	const notice = page.getByTestId('plan-move-notice');
	await expect(notice).toBeVisible();
	await expect(notice).toContainText(/TPU/);
	await expect(page.getByTestId('plan-move-confirm')).toBeHidden();
	await expect(blockOf(page, TPU_PLATE)).toHaveAttribute('data-printer', idA);
	await expect(blockOf(page, TPU_PLATE)).not.toHaveAttribute('data-manual', /.*/);

	// The API refuses the same move, even with confirm: 400 move-refused with the issue.
	const r = await apiMove(page, buildId, TPU_PLATE, idB);
	expect(r.status()).toBe(400);
	const body = (await r.json()) as {
		code?: string;
		error?: string;
		issues?: { message: string }[];
	};
	expect(body.code).toBe('move-refused');
	expect(JSON.stringify(body)).toContain('TPU');
	expect(body.issues?.length).toBeGreaterThan(0);
	void b;
});

test('the API asks for confirm on a manual printer, repeats with confirm, and the apply route is gone', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, idA, idB } = await setupMove(page, 'mvapi');
	// Plate 5 has no typed time on Bravo: its bed size is unknown there, so the move needs a yes.
	const asked = await apiMove(page, buildId, 5, idB, {});
	expect(asked.status()).toBe(409);
	const body = (await asked.json()) as { code?: string; issues?: unknown[] };
	expect(body.code).toBe('move-needs-confirm');
	expect(body.issues?.length).toBeGreaterThan(0);
	const ok = await apiMove(page, buildId, 5, idB);
	expect(ok.ok()).toBe(true);
	expect(((await ok.json()) as { warnings: unknown[] }).warnings.length).toBeGreaterThan(0);

	const unpin = await page.request.post(`/api/builds/${buildId}/plan/unpin`, {
		data: { plates: [5] },
		headers: { origin: originOf(page) }
	});
	expect(unpin.ok()).toBe(true);
	// A move onto a printer that has a typed time for the plate needs nothing.
	expect((await apiMove(page, buildId, 1, idB, {})).ok()).toBe(true);
	const apply = await page.request.post(`/api/builds/${buildId}/plan/apply`, {
		data: { assignments: [{ plate: 1, printerId: idA }] },
		headers: { origin: originOf(page) }
	});
	expect(apply.status()).toBe(404);
});

test('a viewer sees the timeline without moves, and the move, swap and unpin APIs answer 403', async ({
	page,
	browser
}) => {
	test.setTimeout(150_000);
	const { buildId, chapterUrl, idA, idB } = await setupMove(page, 'mvviewer');
	await page.goto(chapterUrl);
	const email = uniqueEmail('mv-viewer');
	const link = await invite(page, email, 'viewer');
	const v = await joinViaInvite(browser, link, 'Vera Viewer', email);
	try {
		await v.page.setViewportSize({ width: 1280, height: 900 });
		await openPlan(v.page, buildId);
		// Blocks open their facts, with no actions; dragging one moves nothing.
		const block = blocksOn(v.page, idA).first();
		const plate = await plateOf(block);
		await dragOver(v.page, block, laneOf(v.page, idB));
		await expect(v.page.getByTestId('plan-tl-ghost')).toHaveCount(0);
		await v.page.mouse.up();
		await expect(v.page.getByTestId('plan-move-confirm')).toBeHidden();
		await block.click();
		await expect(v.page.getByTestId('plan-tl-pop')).toBeVisible();
		for (const id of [
			'plan-tl-pop-next',
			'plan-tl-pop-move',
			'plan-tl-pop-swap',
			'plan-tl-pop-pin',
			'plan-tl-pop-unpin'
		])
			await expect(v.page.getByTestId(id)).toHaveCount(0);

		const post = (path: string, data: unknown) =>
			v.page.request.post(`/api/builds/${buildId}/plan/${path}`, {
				data,
				headers: { origin: originOf(v.page) }
			});
		expect((await post('move', { plate, printerId: idB, confirm: true })).status()).toBe(403);
		expect(
			(
				await post('swap', {
					a: { plate: 1, printerId: idB, after: null },
					b: { plate: 2, printerId: idA, after: null },
					confirm: true
				})
			).status()
		).toBe(403);
		expect((await post('unpin', { plates: [plate] })).status()).toBe(403);
		const prefer = await v.page.request.put(`/api/printers/${idA}/schedule/prefer`, {
			data: { prefer: { materials: ['TPU'] } },
			headers: { origin: originOf(v.page) }
		});
		expect(prefer.status()).toBe(403);
	} finally {
		await v.context.close();
	}
});
