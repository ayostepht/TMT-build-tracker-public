import { withE2eDb } from './db';
import { expect, test } from './fixtures';
import {
	closeFilter,
	keepPrintedVisible,
	openFilter,
	ownerWithBuild,
	plateBlock,
	rows,
	setGroupBy
} from './helpers';
import {
	chooseExtra,
	chooseStatus,
	closePartSheet,
	logSheet,
	partBadge,
	plateMenu,
	plateNo,
	toPrintPlates,
	openSheetOf
} from './status-helpers';
import type { Locator, Page } from '@playwright/test';

// Touch targets on the Print tab. Makers update status from a phone at the printer, so on a coarse
// pointer at 390 px every tappable control of the tab (Plates view, Parts view, an expanded part
// row, plates in each status) must offer a hit area of at least 44 x 44 px, and neighbouring hit
// areas must not overlap.
//
// Scope of the first test: everything inside `.pp`, the Print tab's own content block (its toolbar,
// the plate and part rows, "Not printing"). Excluded because they sit outside it: the global top
// navigation, the build header and the bottom tab bar. The Plan view is not covered. The second
// test measures what a maker taps next, each surface on its own: the plate menu, a part's details
// sheet and its status menu, a plate's print history, "Not printing" and the Filter sheet. The page
// behind a sheet or menu is not a neighbour: only the controls inside that surface are measured.
//
// How the hit area is measured: the real thing, not a CSS guess. For each control the page gets a
// stylesheet that turns pointer events off for every element except that control (and its
// descendants and pseudo-elements); then `document.elementFromPoint` is walked outwards from the
// centre of the control in the four directions, in whole pixels and then bisected to 1/64 px (checked
// against a box of known size), until it stops hitting the control. That covers `.ds-hit` / `.pill-link` style `::after` bands, negative-margin padding,
// anything that really takes the tap, and ignores whatever lies on top of it. The border box is
// measured separately and the hit area is the union of the two. Overlap is checked on those hit
// rectangles, laid out with the page scrolled to the top.

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

type Measured = {
	desc: string;
	label: string;
	box: { x: number; y: number; w: number; h: number };
	hit: { x: number; y: number; w: number; h: number };
	centreMissed: boolean;
	// A checkbox or radio inside a measured <label>: the label is the tap target and is judged itself.
	inLabel: boolean;
};

const MIN = 44;
const TOLERANCE = 0.5;

async function measure(scopeEl: Locator): Promise<Measured[]> {
	return scopeEl.evaluate((scope) => {
		const sel =
			'button, a[href], input, select, summary, [role="button"], [role="tab"], label:has(input, select, textarea)';
		const visible = (el: HTMLElement) => {
			const r = el.getBoundingClientRect();
			if (!r.width || !r.height) return false;
			for (let n: HTMLElement | null = el; n; n = n.parentElement) {
				const cs = getComputedStyle(n);
				if (cs.display === 'none' || cs.visibility === 'hidden') return false;
				if (n.hasAttribute('inert') || n.hidden) return false;
			}
			return true;
		};
		const els = [...scope.querySelectorAll<HTMLElement>(sel)].filter(visible);

		const style = document.createElement('style');
		style.textContent =
			'body * { pointer-events: none !important; }' +
			'[data-hit-probe], [data-hit-probe] * { pointer-events: auto !important; }';
		document.head.append(style);
		window.scrollTo(0, 0);
		const boxes = els.map((el) => el.getBoundingClientRect());
		const describe = (el: HTMLElement) => {
			const cls = [...el.classList].map((c) => `.${c}`).join('');
			const tid = el.getAttribute('data-testid');
			return `${el.tagName.toLowerCase()}${cls}${tid ? ` [data-testid=${tid}]` : ''}`;
		};
		// How far a hit area reaches beyond one edge of the border box, exact to 1/64 px: whole
		// pixels first, then a bisection inside the first missed pixel. `at(d)` asks whether the point
		// d px beyond that edge hits the control. Whole pixels alone read a true 44 px band as 43.
		// The browser tests a point as a 1 px square, which overstates the reach at the top and left
		// edges by almost 1 px; `bias` is that overstatement, measured below on a box of known size.
		const reach = (at: (offset: number) => boolean, bias: number) => {
			let n = 0;
			while (n < 80 && at(n + 1)) n++;
			if (n >= 80) return n;
			let lo = n;
			let hi = n + 1;
			for (let i = 0; i < 6; i++) {
				const mid = (lo + hi) / 2;
				if (at(mid)) lo = mid;
				else hi = mid;
			}
			return Math.max(0, lo - bias);
		};
		// Calibration: a 50 x 50 box at a whole-pixel position has a hit area of exactly its own size,
		// so whatever `reach` finds beyond its edges is the browser's own bias in that direction. It is
		// added inside the scope, because a modal sheet makes everything outside it unreachable.
		const ref = document.createElement('div');
		ref.setAttribute('data-hit-probe', '');
		ref.style.cssText =
			'position:fixed;left:100px;top:100px;width:50px;height:50px;z-index:2147483647';
		scope.append(ref);
		const rr = ref.getBoundingClientRect();
		const onRef = (x: number, y: number) => document.elementFromPoint(x, y) === ref;
		if (!onRef(rr.left + 25, rr.top + 25))
			throw new Error('hit-area calibration box is not hittable');
		const bias = {
			left: reach((d) => onRef(rr.left - d, rr.top + 25), 0),
			right: reach((d) => onRef(rr.right + d, rr.top + 25), 0),
			up: reach((d) => onRef(rr.left + 25, rr.top - d), 0),
			down: reach((d) => onRef(rr.left + 25, rr.bottom + d), 0)
		};
		ref.remove();
		const out = els.map((el, i) => {
			const b = boxes[i];
			const label = (
				el.getAttribute('aria-label') ||
				(el as HTMLInputElement).value ||
				el.innerText ||
				el.getAttribute('title') ||
				''
			)
				.replace(/\s+/g, ' ')
				.trim()
				.slice(0, 40);
			el.setAttribute('data-hit-probe', '');
			el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
			const r = el.getBoundingClientRect();
			const cx = r.left + r.width / 2;
			const cy = r.top + r.height / 2;
			const on = (x: number, y: number) => {
				const t = document.elementFromPoint(x, y);
				return !!t && (t === el || el.contains(t));
			};
			const centreHit = on(cx, cy);
			let left = 0;
			let right = 0;
			let up = 0;
			let down = 0;
			if (centreHit) {
				left = reach((d) => on(cx - r.width / 2 - d, cy), bias.left);
				right = reach((d) => on(cx + r.width / 2 + d, cy), bias.right);
				up = reach((d) => on(cx, cy - r.height / 2 - d), bias.up);
				down = reach((d) => on(cx, cy + r.height / 2 + d), bias.down);
			}
			el.removeAttribute('data-hit-probe');
			// Walking starts at the border box edge; the first miss ends it, so left/right/up/down
			// are the outsets beyond the border box (0 when the box itself is the target).
			return {
				desc: describe(el),
				label,
				box: { x: b.left, y: b.top, w: b.width, h: b.height },
				hit: {
					x: b.left - left,
					y: b.top - up,
					w: b.width + left + right,
					h: b.height + up + down
				},
				centreMissed: !centreHit,
				inLabel: el.tagName !== 'LABEL' && els.includes(el.closest('label') as HTMLElement)
			};
		});
		style.remove();
		window.scrollTo(0, 0);
		return out;
	});
}

const r1 = (n: number) => Math.round(n * 10) / 10;

function report(view: string, items: Measured[]): string[] {
	const fails: string[] = [];
	for (const m of items) {
		const small = m.hit.w < MIN - TOLERANCE || m.hit.h < MIN - TOLERANCE;
		if ((small || m.centreMissed) && !m.inLabel)
			fails.push(
				`${view} | ${m.desc} | "${m.label}" | border box ${r1(m.box.w)}x${r1(m.box.h)} | hit area ${r1(m.hit.w)}x${r1(m.hit.h)}${m.centreMissed ? ' (centre not hittable, border box used)' : ''}`
			);
	}
	for (let i = 0; i < items.length; i++) {
		for (let j = i + 1; j < items.length; j++) {
			const a = items[i];
			const b = items[j];
			// Identical rectangles are one control seen twice (a label and its input): not a pair.
			const ox = Math.min(a.hit.x + a.hit.w, b.hit.x + b.hit.w) - Math.max(a.hit.x, b.hit.x);
			const oy = Math.min(a.hit.y + a.hit.h, b.hit.y + b.hit.h) - Math.max(a.hit.y, b.hit.y);
			if (ox <= TOLERANCE || oy <= TOLERANCE) continue;
			// One control inside the other (a label around its input, a row around its button).
			const inside = (p: Measured, q: Measured) =>
				p.box.x >= q.box.x - TOLERANCE &&
				p.box.y >= q.box.y - TOLERANCE &&
				p.box.x + p.box.w <= q.box.x + q.box.w + TOLERANCE &&
				p.box.y + p.box.h <= q.box.y + q.box.h + TOLERANCE;
			if (inside(a, b) || inside(b, a)) continue;
			fails.push(
				`${view} | OVERLAP ${a.desc} "${a.label}" (hit ${r1(a.hit.w)}x${r1(a.hit.h)}) with ${b.desc} "${b.label}" (hit ${r1(b.hit.w)}x${r1(b.hit.h)}) by ${r1(ox)}x${r1(oy)}`
			);
		}
	}
	return fails;
}

test('every control on the Print tab has a 44 x 44 px hit area on a phone, none overlap', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId } = await ownerWithBuild(page, 'touchprint');
	await keepPrintedVisible(page, buildId);
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');
	expect(
		await page.evaluate(() => matchMedia('(pointer: coarse)').matches),
		'touch context is a coarse pointer'
	).toBe(true);
	const fails: string[] = [];
	const check = async (view: string) => {
		const items = await measure(page.locator('.pp'));
		expect(items.length, `${view}: controls found`).toBeGreaterThan(0);
		fails.push(...report(view, items));
	};

	// Plates view: parts grouped by plate, every plate still To print.
	await setGroupBy(page, 'plate');
	await expect(toPrintPlates(page).first()).toBeVisible();
	await check('Plates (all To print)');

	// Plates in the other states: one Printing, one Printed, one Reprint (a failed run).
	const plates = toPrintPlates(page);
	const [printing, printed, failed] = await Promise.all(
		[0, 1, 2].map((i) => plateNo(plates.nth(i)))
	);
	await chooseStatus(plateBlock(page, printing).getByTestId('plate-more'), 'Printing');
	// Marking a plate Printed opens the log sheet (Success is preselected).
	await chooseStatus(plateBlock(page, printed).getByTestId('plate-more'), 'Printed');
	const sheet = logSheet(page);
	await sheet.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(sheet).toBeHidden();
	await plateMenu(plateBlock(page, failed), 'plate-log');
	await sheet.getByRole('button', { name: 'Failed', exact: true }).click();
	await sheet.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(sheet).toBeHidden();
	await expect(
		plateBlock(page, failed).getByTestId('plate-status').and(page.locator('[data-status]'))
	).toBeVisible();
	await expect(plateBlock(page, printing).getByTestId('plate-status')).toHaveAttribute(
		'data-status',
		'Printing'
	);
	await expect(plateBlock(page, printed).getByTestId('plate-status')).toHaveAttribute(
		'data-status',
		'Printed'
	);
	await expect(plateBlock(page, failed).getByTestId('plate-status')).toHaveAttribute(
		'data-status',
		'Reprint'
	);
	await check('Plates (Printing, Printed, Reprint, To print)');

	// Parts view: grouped by filament, no plate headings.
	await setGroupBy(page, 'role');
	await expect(rows(page).first()).toBeVisible();
	await check('Parts');

	// Parts view with one part row that has pieces expanded.
	const withPieces = page
		.locator('[data-id][data-s]')
		.filter({ has: page.locator('[data-testid="print-part-row"][aria-expanded]') })
		.first();
	const toggle = withPieces.getByTestId('print-part-row');
	await toggle.click();
	await expect(toggle).toHaveAttribute('aria-expanded', 'true');
	await check('Parts (one row expanded)');

	expect(fails, `Print tab controls under 44 px or overlapping:\n${fails.join('\n')}`).toEqual([]);
});

test('what a maker taps next has 44 x 44 px hit areas too: menus, sheets, history, Not printing', async ({
	page
}) => {
	test.setTimeout(180_000);
	const { buildId } = await ownerWithBuild(page, 'touchnext');
	await keepPrintedVisible(page, buildId);
	await page.goto(`/builds/${buildId}/print`);
	await page.waitForLoadState('networkidle');
	const fails: string[] = [];
	const check = async (view: string, scope: Locator) => {
		await expect(scope, `${view}: surface is visible`).toBeVisible();
		const items = await measure(scope);
		expect(items.length, `${view}: controls found`).toBeGreaterThan(0);
		fails.push(...report(view, items));
	};
	const menu = page.getByTestId('status-menu');
	const closeMenu = async () => {
		await page.keyboard.press('Escape');
		await expect(menu).toBeHidden();
	};
	// Open a plate's "more" menu, measure it, close it again.
	const checkPlateMenu = async (view: string, n: string) => {
		await plateBlock(page, n).getByTestId('plate-more').click();
		await check(view, menu);
		await closeMenu();
	};
	const saveLog = async () => {
		const sheet = logSheet(page);
		await sheet.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(sheet).toBeHidden();
	};

	await setGroupBy(page, 'plate');
	const plates = toPrintPlates(page);
	await expect(plates.first()).toBeVisible();
	const [printing, printed, failed, skipped] = await Promise.all(
		[0, 1, 2, 3].map((i) => plateNo(plates.nth(i)))
	);

	// 1. The plate menu of a To print plate.
	await checkPlateMenu('Plate menu (To print)', printing);

	// 2. A part's details sheet (To print part) and its status menu.
	const openPart = (n: string) =>
		openSheetOf(plateBlock(page, n).locator('[data-id][data-s]').first());
	let sheet = await openPart(printing);
	await check('Part details sheet (To print part)', sheet);
	await partBadge(sheet).click();
	await check('Part status menu (To print part)', menu);
	await closeMenu();
	await closePartSheet(sheet);

	// 3. Plate menus in the other states.
	await chooseStatus(plateBlock(page, printing).getByTestId('plate-more'), 'Printing');
	await expect(plateBlock(page, printing).getByTestId('plate-status')).toHaveAttribute(
		'data-status',
		'Printing'
	);
	await checkPlateMenu('Plate menu (Printing)', printing);
	await chooseStatus(plateBlock(page, printed).getByTestId('plate-more'), 'Printed');
	await saveLog();
	await expect(plateBlock(page, printed).getByTestId('plate-status')).toHaveAttribute(
		'data-status',
		'Printed'
	);
	await checkPlateMenu('Plate menu (Printed)', printed);
	await plateMenu(plateBlock(page, failed), 'plate-log');
	await logSheet(page).getByRole('button', { name: 'Failed', exact: true }).click();
	await saveLog();
	await expect(plateBlock(page, failed).getByTestId('plate-status')).toHaveAttribute(
		'data-status',
		'Reprint'
	);
	await checkPlateMenu('Plate menu (Reprint)', failed);

	// 4. The part sheet of a printed part: print log, status menu.
	sheet = await openPart(printed);
	await check('Part details sheet (Printed part)', sheet);
	await partBadge(sheet).click();
	await check('Part status menu (Printed part)', menu);
	await closeMenu();
	await closePartSheet(sheet);
	// A part that is printing.
	sheet = await openPart(printing);
	await check('Part details sheet (Printing part)', sheet);
	await partBadge(sheet).click();
	await check('Part status menu (Printing part)', menu);
	await closeMenu();
	await closePartSheet(sheet);

	// 5. Plate history, opened from the plate menu (it lists the logged run and its edit/delete buttons).
	await plateMenu(plateBlock(page, printed), 'plate-history-toggle');
	await check('Plate history (Printed plate)', page.getByTestId(`plate-history-${printed}`));
	await plateMenu(plateBlock(page, failed), 'plate-history-toggle');
	await check('Plate history (Reprint plate)', page.getByTestId(`plate-history-${failed}`));

	// 6. "Not printing": one plate set aside, folded group opened, then its buttons measured.
	await chooseExtra(plateBlock(page, skipped).getByTestId('plate-more'), 'plate-skip');
	const group = page.getByTestId('not-printing');
	await expect(group).toBeVisible();
	await group.locator('summary').click();
	await expect(group.getByTestId('bring-back').first()).toBeVisible();
	await check('Not printing (opened)', group);

	// 7. The quick-add weight form of a plate whose parts have no weight (plate 9, the KIT caster mounts).
	await plateBlock(page, '9').getByTestId('plate-grams-flag').click();
	await check('Quick-add weight form', plateBlock(page, '9').getByTestId('plate-grams-form'));

	// 8. The Filter sheet.
	await check('Filter sheet', await openFilter(page));
	await closeFilter(page);

	expect(fails, `Print tab surfaces under 44 px or overlapping:\n${fails.join('\n')}`).toEqual([]);
});

const origin = (page: Page) => ({ origin: new URL(page.url()).origin });

/** A job row as the supervisor would have recorded it (the one seam: see now-job-split-plate.spec.ts). */
async function insertJob(
	printerId: string,
	job: { status: string; buildId?: string; plate?: number; fileName: string }
) {
	const id = crypto.randomUUID();
	await withE2eDb(async (sql) => {
		await sql`
			insert into printer_jobs (id, printer_id, build_id, plate_number, file_name, status, progress, started_at, finished_at)
			values (${id}, ${printerId}, ${job.buildId ?? null}, ${job.plate ?? null}, ${job.fileName}, ${job.status}, 42,
				now() - interval '2 hours', ${job.status === 'printing' ? null : sql`now() - interval '1 hour'`})`;
	});
	return id;
}

test('the unlogged-print notice is said once per plate, and what it adds to the page is tappable', async ({
	page
}) => {
	test.setTimeout(150_000);
	const { buildId, chapterUrl } = await ownerWithBuild(page, 'touchnotice');
	const orgId = (
		(await (await page.request.get(`/api/builds/${buildId}/printer-jobs`)).json()) as {
			organizationId: string;
		}
	).organizationId;
	const created = await page.request.post('/api/printers', {
		headers: origin(page),
		data: { organizationId: orgId, name: 'Touch Centauri', kind: 'manual' }
	});
	expect(created.ok(), await created.text()).toBe(true);
	const printerId = ((await created.json()) as { printer: { id: string } }).printer.id;

	const view = (await (await page.request.get(`/api/builds/${buildId}/view`)).json()) as {
		plates: { number: number; parts: string[]; runs: number; perPartRuns?: boolean }[];
	};
	const plate = view.plates.find((p) => p.parts.length > 0 && p.runs === 1 && !p.perPartRuns)!;
	expect(plate).toBeTruthy();

	// Two jobs running on the plate, one failed and one finished print on it that nobody logged.
	const running = [
		await insertJob(printerId, { status: 'printing', fileName: 'touch-a.gcode' }),
		await insertJob(printerId, { status: 'printing', fileName: 'touch-b.gcode' })
	];
	for (const id of running) {
		const res = await page.request.post(`/api/printers/jobs/${id}`, {
			headers: origin(page),
			data: { action: 'link', buildId, plateNumber: plate.number }
		});
		expect(res.ok(), await res.text()).toBe(true);
	}
	await insertJob(printerId, {
		status: 'failed',
		buildId,
		plate: plate.number,
		fileName: 'touch-failed.gcode'
	});
	await insertJob(printerId, {
		status: 'done',
		buildId,
		plate: plate.number,
		fileName: 'touch-done.gcode'
	});
	// A finished print that was never linked to a plate: it sits behind "Other prints on this printer".
	await insertJob(printerId, { status: 'done', fileName: 'touch-other.gcode' });

	// Overview: one notice for the plate, naming both unlogged prints, not one per running job.
	await page.goto(`/builds/${buildId}`);
	await page.waitForLoadState('networkidle');
	const notice = page.getByTestId('linked-unlogged');
	await expect(notice.first()).toBeVisible({ timeout: 20_000 });
	await expect(notice).toHaveCount(1);
	await expect(page.getByTestId('linked-unlogged-open')).toHaveCount(1);
	await expect(notice).toContainText(`Plate ${plate.number} has 2 unlogged prints`);
	const fails: string[] = [];
	fails.push(...report('Unlogged notice (Overview)', await measure(notice)));

	// The team's Printers page puts the notice on the printer's card (once for the printer, not per
	// running job), and the "Other prints" row is a 44 px target.
	await page.goto(`${chapterUrl}/printers`);
	await page.waitForLoadState('networkidle');
	await expect(page.getByTestId('printer-unlogged')).toBeVisible({ timeout: 20_000 });
	await expect(page.getByTestId('printer-unlogged')).toHaveCount(1);
	await expect(page.getByTestId('linked-unlogged')).toHaveCount(0);
	const other = page.getByTestId('other-jobs');
	await expect(other).toBeVisible();
	const sum = other.locator('summary');
	expect((await sum.boundingBox())!.height).toBeGreaterThanOrEqual(44 - TOLERANCE);
	fails.push(
		...report(
			'Unlogged notice (Printers page)',
			await measure(page.getByTestId('printer-unlogged'))
		)
	);
	// Folded away until opened; its row and the rows inside are then measured with the notice's page.
	await sum.click();
	await expect(page.getByTestId('other-job-list')).toBeVisible();
	fails.push(...report('Other prints (opened)', await measure(other)));

	expect(
		fails,
		`Notice and Printers page controls under 44 px or overlapping:\n${fails.join('\n')}`
	).toEqual([]);
});
