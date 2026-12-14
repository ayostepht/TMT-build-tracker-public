import { expect } from './fixtures';
import { ownerWithBuild } from './helpers';
import type { Locator, Page } from '@playwright/test';

// Shared setup for plan-move.spec.ts and plan-prefs.spec.ts: one owner, one build and two Not connected
// printers with typed times (nothing is ever contacted). Not connected printers have no bed size, so every
// move onto one asks for a yes first (the confirm step).

export const originOf = (page: Page) => new URL(page.url()).origin;

export async function orgOf(page: Page, buildId: string): Promise<string> {
	return (
		(await (await page.request.get(`/api/builds/${buildId}/printer-jobs`)).json()) as {
			organizationId: string;
		}
	).organizationId;
}

export async function addManual(page: Page, org: string, name: string): Promise<string> {
	const r = await page.request.post('/api/printers', {
		data: { organizationId: org, name, kind: 'manual' },
		headers: { origin: originOf(page) }
	});
	expect(r.ok()).toBe(true);
	return ((await r.json()) as { printer: { id: string } }).printer.id;
}

export async function setSchedule(page: Page, printerId: string, tpu: boolean) {
	const r = await page.request.put(`/api/printers/${printerId}/schedule`, {
		data: { schedule: { tz: 'UTC', windows: [], tpu } },
		headers: { origin: originOf(page) }
	});
	expect(r.ok()).toBe(true);
}

async function typeTime(
	page: Page,
	buildId: string,
	plate: number,
	printerId: string,
	sec: number
) {
	const r = await page.request.put(`/api/builds/${buildId}/plates/${plate}/printer-time`, {
		data: { printerId, seconds: sec },
		headers: { origin: originOf(page) }
	});
	expect(r.ok()).toBe(true);
}

/** Plate 19 is the first TPU plate of the template (Cushion Base). */
export const TPU_PLATE = 19;

export interface MoveSetupOptions {
	/** Seconds a plate takes on a printer ('a' or 'b'); default: 3 h on Alpha, 5 h on Bravo, plus 10 min a plate. */
	seconds?: (plate: number, which: 'a' | 'b') => number;
	/** Whether Bravo prints TPU (Alpha always does). Default true. */
	tpuOnB?: boolean;
	/** Plates that get a typed time on both printers. */
	plates?: number[];
}

/** Owner, a build, printers Alpha and Bravo (both manual) and typed times. */
export async function setupMove(page: Page, label: string, opts: MoveSetupOptions = {}) {
	const { buildId, chapterUrl } = await ownerWithBuild(page, label);
	const org = await orgOf(page, buildId);
	const tag = Date.now().toString(36);
	const a = `Alpha ${tag}`;
	const b = `Bravo ${tag}`;
	const idA = await addManual(page, org, a);
	const idB = await addManual(page, org, b);
	await setSchedule(page, idA, true);
	await setSchedule(page, idB, opts.tpuOnB ?? true);
	const secs = opts.seconds ?? ((n, w) => (w === 'a' ? 3 : 5) * 3600 + n * 600);
	for (const n of opts.plates ?? [1, 2, 3, TPU_PLATE]) {
		await typeTime(page, buildId, n, idA, secs(n, 'a'));
		await typeTime(page, buildId, n, idB, secs(n, 'b'));
	}
	return { buildId, chapterUrl, org, a, b, idA, idB };
}

/** The Plan view with the timeline (the Gantt from 1024 px, the agenda below it). */
export async function openPlan(page: Page, buildId: string) {
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');
	await page.getByTestId('print-view-plan').click();
	await expect(page.getByTestId('plan-timeline')).toBeVisible();
	await expect(page.getByTestId('plan-tl-block').first()).toBeVisible();
}

/** This build's blocks on a printer (the Gantt and the agenda both carry data-plate and data-printer). */
export const blocksOn = (page: Page, printerId: string) =>
	page.locator(`[data-testid="plan-tl-block"][data-kind="plan"][data-printer="${printerId}"]`);
export const blockOf = (page: Page, plate: number) =>
	page.locator(`[data-testid="plan-tl-block"][data-kind="plan"][data-plate="${plate}"]`);
export const laneOf = (page: Page, printerId: string) =>
	page.locator(`[data-testid="plan-tl-lane"][data-printer="${printerId}"]`);

/** The plate number of a block. */
export async function plateOf(block: Locator): Promise<number> {
	return Number(await block.getAttribute('data-plate'));
}

/** Pin plates through the API (a manual move, confirmed). */
export async function apiMove(
	page: Page,
	buildId: string,
	plate: number,
	printerId: string,
	extra: Record<string, unknown> = { confirm: true }
) {
	return page.request.post(`/api/builds/${buildId}/plan/move`, {
		data: { plate, printerId, ...extra },
		headers: { origin: originOf(page) }
	});
}

/** The confirm step ("This is allowed, but check it first"): Move anyway. */
export async function confirmMove(page: Page) {
	const dlg = page.getByTestId('plan-move-confirm');
	await expect(dlg).toBeVisible();
	await expect(dlg.getByTestId('plan-move-confirm-issue').first()).toBeVisible();
	await dlg.getByTestId('plan-move-confirm-go').click();
	await expect(dlg).toBeHidden();
}

/** Press the mouse on a block, lift it (past the 6 px threshold) and carry it over a lane. Mouse stays down. */
export async function dragOver(page: Page, block: Locator, lane: Locator) {
	await block.scrollIntoViewIfNeeded();
	const b = await block.boundingBox();
	const l = await lane.boundingBox();
	if (!b || !l) throw new Error('block or lane has no box');
	const sx = b.x + Math.min(b.width / 2, 40);
	const sy = b.y + b.height / 2;
	await page.mouse.move(sx, sy);
	await page.mouse.down();
	await page.mouse.move(sx + 12, sy + 6, { steps: 3 });
	// Over the track's left end (the printer name column is 150 px wide; the pointer is 6 px into the track): "next".
	await page.mouse.move(l.x + 156, l.y + l.height / 2, { steps: 12 });
}
