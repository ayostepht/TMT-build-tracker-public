/**
 * "Next up" on the chapter page. One rule for what is next on a printer, shared with the Print tab's Next up
 * line and the Plan: the plan's order.
 *
 * The server's live plan (`attachPlan`, from `planPrints`) puts each plate on a printer and gives it a
 * `plannedRank` (its position among that printer's rows, 0 = next). The card takes, per printer, the plate
 * with the smallest rank that still has a part to print. The Print tab's line reads the first row of the
 * same plan's lane for that printer, so the two cannot disagree (a reprint is planned first, see
 * planner.ts "Reprint priority").
 *
 * Fallback, when a plate has no rank (no plan, or a failing plan): the same ordering rule without times, a
 * plate waiting for a reprint first (oldest failure first), then the lowest plate number. Pure.
 */
import { reprintTime } from '#lib/domain/plan-input.ts';
import type { BuildView, Plate } from '#lib/domain/types.ts';

function ready(view: BuildView, plate: Plate): boolean {
	const states = plate.parts.map((s) => view.state[s]?.status).filter(Boolean);
	if (states.includes('Printing')) return false;
	return states.some((s) => s === 'To print' || s === 'Reprint');
}

/** The ordering rule without a plan: reprints first (oldest failure first), then plate number. */
function fallbackOrder(view: BuildView): (a: Plate, b: Plate) => number {
	const at = new Map(view.plates.map((p) => [p.number, reprintTime(view, p.parts) ?? Infinity]));
	return (a, b) => at.get(a.number)! - at.get(b.number)! || a.number - b.number;
}

/** The plan's order first (smallest rank), then the fallback for plates without a rank. */
function planOrder(view: BuildView): (a: Plate, b: Plate) => number {
	const fb = fallbackOrder(view);
	return (a, b) => {
		const ra = a.plannedRank;
		const rb = b.plannedRank;
		if (ra != null && rb != null && ra !== rb) return ra - rb;
		if ((ra == null) !== (rb == null)) return ra == null ? 1 : -1;
		return fb(a, b);
	};
}

/**
 * The build's next plate: the plan's order, else the fallback. With a `printerId` the plates planned for that
 * printer come first, in plan order; when none of them has anything left the rule falls back to the default,
 * so a printer with no plan still gets a suggestion. Without a `printerId` the planned printer is not used.
 */
export function nextUpPlate(view: BuildView, printerId?: string | null): Plate | null {
	if (printerId) {
		const planned = view.plates
			.filter((p) => p.plannedPrinterId === printerId && ready(view, p))
			.sort(planOrder(view))[0];
		if (planned) return planned;
	}
	return view.plates.filter((p) => ready(view, p)).sort(planOrder(view))[0] ?? null;
}

/**
 * One entry per workspace printer that has a planned plate with something left to print: that printer's
 * first plate in plan order. Printers keep the order of `view.planPrinters`; empty when nothing is planned
 * (the card then shows only the plain "Next up").
 */
export function nextUpByPrinter(
	view: BuildView
): { printer: string; name: string; plate: Plate }[] {
	const order = planOrder(view);
	const out: { printer: string; name: string; plate: Plate }[] = [];
	for (const pr of view.planPrinters ?? []) {
		const plate = view.plates
			.filter((p) => p.plannedPrinterId === pr.id && ready(view, p))
			.sort(order)[0];
		if (plate) out.push({ printer: pr.id, name: pr.name, plate });
	}
	return out;
}
