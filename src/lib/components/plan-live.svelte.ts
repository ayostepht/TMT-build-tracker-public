/**
 * The live plan of one build, shared by the Print tab's Plan view and the "Next up" strip on its Parts
 * view so the two never disagree (print planner Phase 3c/3d): one printer store, one minute tick, one
 * `planStable` (its "keep what is shown" memory included). Create it once, in the component that owns
 * both views, during component initialisation (it registers effects).
 *
 * One shared plan per workspace: the other active builds' units come from the server
 * (`/api/workspaces/[id]/plan-units`, refetched when the view, the printers or an org event changes it, and
 * every few minutes) and are planned together with this build's by `planPrints`. Everything the build's
 * screens show (`plan`, `cards`, `nextOn`) is this build's share of that plan; the other builds
 * only appear as `busy` spans on the printer cards. Manual moves, swaps and unpins write this build's plates only (a pin is the only thing stored).
 *
 * Filament: the plan keeps a running total of grams per filament and leaves out a plate that would run one
 * out (`plan.waiting`), and plates that need a filament marked "Not on hand" wait for its 'back on' date (local
 * midnight in this viewer's zone) or, with no date, sit in the same list. This build's stock comes from its
 * own view; the other builds' from the server (`stock`). Each build counts its own spools (see `stockKeyOf`;
 * the hosted edition has no Spoolman, so stock is never shared between builds).
 */
import { printerStoreFor } from '#lib/client/printer-store.svelte.ts';
import { getWorkspacePlanUnits, movePlan, swapPlan, unpinPlan } from '#lib/client/api.ts';
import { combineStock, planInputs, stockEntries, type StockEntry } from '#lib/domain/plan-input.ts';
import {
	moveTarget,
	suggestSwaps,
	swapTargets,
	validateMove,
	type MoveCheck,
	type PlateRef,
	type SwapSuggestion
} from '#lib/domain/plan-move.ts';
import type { PlanResult, PlanUnit } from '#lib/domain/planner.ts';
import { getBuildCtx } from './build-context.svelte.ts';
import {
	busySpans,
	inputPrinters,
	inZone,
	localZone,
	ownPlan,
	planJobs,
	planStable,
	printerNow
} from './plan-view.ts';

export type PlanLive = ReturnType<typeof createPlanLive>;

/** `enabled` false (no plan offered for this build) keeps the printer store released and the plan idle. */
export function createPlanLive(enabled: () => boolean = () => true) {
	const ctx = getBuildCtx();
	const store = printerStoreFor(ctx, ctx.view.build.organizationId, ctx.view.build.id);
	$effect(() => (enabled() ? store.acquire() : undefined));

	// A minute tick re-plans; the planner clock is rounded to the minute so the view does not shimmer.
	let tick = $state(Math.floor(Date.now() / 60_000) * 60_000);
	$effect(() => {
		if (!enabled()) return;
		const t = setInterval(() => (tick = Math.floor(Date.now() / 60_000) * 60_000), 60_000);
		return () => clearInterval(t);
	});
	const tz = localZone();

	const inputs = $derived(
		planInputs(ctx.view, inputPrinters(store.printers, tick), {
			now: tick,
			jobs: planJobs(store.jobs, store.printers, ctx.id)
		})
	);
	const zoned = $derived(inZone(inputs.printers, tz));
	const jobs = $derived(planJobs(store.jobs, store.printers, ctx.id));

	// ---- the workspace's other builds (units made by the server), kept for the build on screen only
	interface Others {
		buildId: string;
		units: PlanUnit[];
		selfPriority: number;
		order: { id: string; name: string; self: boolean }[];
		truncated: boolean;
		stock: StockEntry[];
	}
	let others = $state<Others | null>(null);
	let fetchSeq = 0;
	let inFlight = false;
	let again = false;
	/** One request at a time: a call made while one is out runs once more when it returns. */
	async function loadOthers() {
		if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
		if (inFlight) {
			again = true;
			return;
		}
		inFlight = true;
		try {
			do {
				again = false;
				await fetchOthers();
			} while (again);
		} finally {
			inFlight = false;
		}
	}
	async function fetchOthers() {
		const org = ctx.view.build.organizationId;
		const id = ctx.view.build.id;
		const my = ++fetchSeq;
		try {
			const r = await getWorkspacePlanUnits(org, id);
			if (my === fetchSeq) others = { buildId: id, ...r };
		} catch {
			/* keep the last answer: the plan of this build alone is still right for this build */
		}
	}
	let reloadTimer: ReturnType<typeof setTimeout> | undefined;
	$effect(() => {
		if (!enabled()) return;
		// Re-run when this build's view, the printers' list or a job changes (the org stream replaces them).
		void ctx.view;
		void store.printers;
		void store.jobs;
		clearTimeout(reloadTimer);
		// Printer events come in bursts and the answer is cached on the server for a few seconds anyway.
		reloadTimer = setTimeout(() => void loadOthers(), 3000);
		return () => clearTimeout(reloadTimer);
	});
	$effect(() => {
		if (!enabled()) return;
		const t = setInterval(() => void loadOthers(), 3 * 60_000);
		return () => clearInterval(t);
	});
	// An answer fetched for another build (the layout keeps one context across builds) is not used.
	const mine = $derived(others && others.buildId === ctx.view.build.id ? others : null);
	const allUnits = $derived.by(() => {
		if (!mine?.units.length) return inputs.units;
		return [...inputs.units.map((u) => ({ ...u, priority: mine.selfPriority })), ...mine.units];
	});

	/** Grams left and "not on hand" holds, this build's slots and the other builds' together. */
	const filament = $derived(
		combineStock([...stockEntries(ctx.view), ...(mine?.stock ?? [])], tick, tz)
	);

	// What is on screen, kept so a re-plan that is not clearly better leaves the order alone.
	let shown: PlanResult | null = null;
	const full = $derived.by(() => {
		const r = planStable(
			allUnits,
			zoned,
			{ now: tick, stock: filament.stock, holds: filament.holds, selfBuildId: ctx.view.build.id },
			shown
		);
		shown = r;
		return r;
	});
	/** When this build's own live jobs and manual prints end (its share of the projected finish). */
	const ownBusyEnd = $derived.by(() => {
		let end: number | null = null;
		for (const j of jobs)
			if (j.remainingSec != null) end = Math.max(end ?? 0, tick + j.remainingSec * 1000);
		for (const s of inputs.printingSomewhere) end = Math.max(end ?? 0, s.until);
		return end;
	});
	const plan = $derived(ownPlan(full, ownBusyEnd));

	const cards = $derived(
		plan.lanes.map((lane) => {
			const pub = store.printers.find((p) => p.id === lane.printerId)!;
			const pl = inputs.printers.find((p) => p.id === lane.printerId)!;
			const state = printerNow(pub, pl, tick, jobs, tz);
			const first = lane.rows[0];
			return {
				lane,
				pub,
				pl,
				state,
				/** Where other builds hold this printer in the plan (compact "Busy with …" line). */
				busy: busySpans(full.lanes.find((l) => l.printerId === lane.printerId)?.rows ?? []),
				canStart: state.freeNow && !!first && first.start <= tick + 60_000
			};
		})
	);
	/** plate number -> name of the printer whose lane the plan starts with that plate. */
	const nextOn = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- built and returned inside one $derived
		const m = new Map<number, string>();
		for (const c of cards) {
			const first = c.lane.rows[0];
			if (first && !m.has(first.plate)) m.set(first.plate, c.lane.name);
		}
		return m;
	});

	// ---- manual moves (pin and re-flow; semantics in the header of domain/planner.ts)
	const selfId = $derived(ctx.view.build.id);
	const unitsOfPlate = (p: PlateRef) =>
		allUnits.filter((u) => u.plate === p.plate && (u.buildId ?? selfId) === (p.buildId ?? selfId));
	/** May this plate (of this build or another's) go to `printerId`? Hard issues refuse, soft ones need a confirm. */
	function checkMove(plate: PlateRef, printerId: string): MoveCheck {
		return validateMove({
			units: unitsOfPlate(plate),
			printerId,
			printers: zoned,
			stock: filament.stock,
			holds: filament.holds,
			now: tick
		});
	}
	/**
	 * Move one of THIS build's plates to `position` on `printerId` (0 = next on it; the plate's own rows are not
	 * counted) and pin it there. Throws the server's `ApiError` ('move-refused' / 'move-needs-confirm': read it
	 * with `moveIssues`); call `checkMove` first to ask before sending.
	 */
	async function moveTo(plate: number, printerId: string, position: number, confirm = false) {
		const t = moveTarget(full, printerId, position, { plate }, selfId);
		const r = await movePlan(selfId, { plate, ...t }, confirm);
		void loadOthers();
		return r;
	}
	/** Plates to swap `plate` with: same main colour, similar duration, closest first (see `suggestSwaps`). */
	function swapSuggestions(plate: PlateRef, limit?: number): SwapSuggestion[] {
		return suggestSwaps(full, allUnits, plate, {
			printers: zoned,
			stock: filament.stock,
			holds: filament.holds,
			now: tick,
			selfBuildId: selfId,
			limit
		});
	}
	/** Both halves of a swap checked, before asking the maker to confirm. null when a plate is not in the plan. */
	function checkSwap(a: PlateRef, b: PlateRef): { a: MoveCheck; b: MoveCheck } | null {
		const t = swapTargets(full, a, b, selfId);
		return t && { a: checkMove(a, t.a.printerId), b: checkMove(b, t.b.printerId) };
	}
	/** Swap one of THIS build's plates (`a`) with a plate of this or another build of the workspace; each takes the other's printer and place. */
	async function swapWith(a: number, b: PlateRef, confirm = false) {
		const t = swapTargets(full, { plate: a }, b, selfId);
		if (!t) throw new Error('Both plates must be in the plan');
		const other = b.buildId && b.buildId !== selfId ? { buildId: b.buildId } : {};
		const r = await swapPlan(
			selfId,
			{ plate: a, ...t.a },
			{ ...other, plate: b.plate, ...t.b },
			confirm
		);
		void loadOthers();
		return r;
	}
	/** Take the pin and manual place off plates of this build (they keep their printer, unpinned). */
	async function unpin(plates: number[]) {
		await unpinPlan(selfId, plates);
		void loadOthers();
	}

	return {
		store,
		tz,
		get tick() {
			return tick;
		},
		get inputs() {
			return inputs;
		},
		get jobs() {
			return jobs;
		},
		get plan() {
			return plan;
		},
		/** The whole shared plan, every build's rows (rows of other builds carry `buildId`). */
		get full() {
			return full;
		},
		/** The workspace's builds in priority order (this one included); null until fetched. */
		get order() {
			return mine?.order ?? null;
		},
		get othersTruncated() {
			return !!mine?.truncated;
		},
		/** Refetch the other builds now (after the order was saved). */
		refresh: loadOthers,
		get cards() {
			return cards;
		},
		get nextOn() {
			return nextOn;
		},
		/** Every unit of the shared plan (this build's carry no `buildId`), and the planner's printers with their preferences. */
		get units() {
			return allUnits;
		},
		get printers() {
			return zoned;
		},
		checkMove,
		moveTo,
		swapSuggestions,
		checkSwap,
		swapWith,
		unpin
	};
}
