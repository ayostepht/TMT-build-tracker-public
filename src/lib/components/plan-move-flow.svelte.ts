/**
 * Print planner, manual moves: the one place that runs a move, a swap or an unpin for the Plan screen, so
 * the Gantt's drag and drop, the block popover and the list view all ask, confirm and fail the same way.
 *
 * A move is checked on the client first (`live.checkMove`: hard issues stop it with the reason, soft ones
 * ask the maker to confirm) and then sent; the server checks again, so a 400 `move-refused` shows its
 * issues and a 409 `move-needs-confirm` (a manual printer with no bed size always does) opens the same
 * confirm step. Create it once, in the component that owns the popover, during component initialisation.
 */
import { moveIssues } from '#lib/client/api.ts';
import {
	issueText,
	type MoveCheck,
	type MoveIssue,
	type SwapSuggestion
} from '#lib/domain/plan-move.ts';
import { getBuildCtx } from './build-context.svelte.ts';
import type { PlanLive } from './plan-live.svelte.ts';
import { toasts } from './toast.svelte.ts';

/** A move waiting for the maker's yes: the soft messages and what to do once they confirm. */
export interface PendingMove {
	/** "Move plate 7 to Bench" (dialog title). */
	title: string;
	/** The button: "Move anyway" / "Swap anyway". */
	action: string;
	soft: MoveIssue[];
	go: () => Promise<void>;
}

export interface MoveNotice {
	tone: 'ok' | 'bad';
	text: string;
}

export type MoveFlow = ReturnType<typeof createMoveFlow>;

export function createMoveFlow(live: PlanLive) {
	const ctx = getBuildCtx();
	let pending = $state<PendingMove | null>(null);
	let notice = $state<MoveNotice | null>(null);
	let busy = $state(false);

	const printerName = (id: string) => live.printers.find((p) => p.id === id)?.name ?? 'the printer';

	/** Check, ask when needed, send. `check` null = nothing to check on the client (the server still does). */
	async function run(
		what: { title: string; action: string; done: string },
		call: (confirm: boolean) => Promise<unknown>,
		check: MoveCheck | null
	): Promise<void> {
		notice = null;
		if (check && !check.ok) {
			pending = null;
			notice = { tone: 'bad', text: issueText(check.hard) };
			return;
		}
		if (check?.soft.length) {
			pending = {
				title: what.title,
				action: what.action,
				soft: check.soft,
				go: () => send(what, call, true)
			};
			return;
		}
		await send(what, call, false);
	}

	async function send(
		what: { title: string; action: string; done: string },
		call: (confirm: boolean) => Promise<unknown>,
		confirm: boolean
	): Promise<void> {
		if (busy) return;
		busy = true;
		try {
			await call(confirm);
			pending = null;
			await ctx.refresh();
			toasts.push(what.done);
		} catch (e) {
			const m = moveIssues(e);
			if (m?.kind === 'confirm' && !confirm) {
				pending = {
					title: what.title,
					action: what.action,
					soft: m.issues,
					go: () => send(what, call, true)
				};
			} else {
				pending = null;
				notice = {
					tone: 'bad',
					text: m?.issues.length
						? issueText(m.issues)
						: e instanceof Error
							? e.message
							: 'That did not save.'
				};
			}
		} finally {
			busy = false;
		}
	}

	/** Move one of this build's plates to `position` on `printerId` (0 = next) and pin it there. */
	function move(plate: number, printerId: string, position: number, check?: MoveCheck) {
		const pn = printerName(printerId);
		return run(
			{
				title: `Move plate ${plate} to ${pn}`,
				action: 'Move anyway',
				done: `Plate ${plate} moved to ${pn}${position === 0 ? ': next' : ''}. Pinned there.`
			},
			(confirm) => live.moveTo(plate, printerId, position, confirm),
			check ?? live.checkMove({ plate }, printerId)
		);
	}

	/** "Print this next" on the plate's own printer. */
	const next = (plate: number, printerId: string) => move(plate, printerId, 0);

	function swap(plate: number, other: SwapSuggestion) {
		const ref = { buildId: other.buildId, plate: other.plate };
		const checks = live.checkSwap({ plate }, ref);
		const soft = checks ? [...checks.a.soft, ...checks.b.soft] : [];
		const hard = checks ? [...checks.a.hard, ...checks.b.hard] : [];
		return run(
			{
				title: `Swap plate ${plate} with plate ${other.plate}`,
				action: 'Swap anyway',
				done: `Plate ${plate} and plate ${other.plate} swapped. Both are pinned.`
			},
			(confirm) => live.swapWith(plate, ref, confirm),
			{ ok: !hard.length, hard, soft }
		);
	}

	async function unpin(plate: number) {
		notice = null;
		try {
			await live.unpin([plate]);
			await ctx.refresh();
			toasts.push(`Plate ${plate} unpinned. The plan decides again.`);
		} catch (e) {
			notice = { tone: 'bad', text: e instanceof Error ? e.message : 'Could not unpin.' };
		}
	}

	return {
		get pending() {
			return pending;
		},
		get notice() {
			return notice;
		},
		get busy() {
			return busy;
		},
		move,
		next,
		swap,
		unpin,
		dismiss() {
			notice = null;
		},
		cancel() {
			pending = null;
		},
		/** The confirm dialog's yes. */
		confirm: () => pending?.go() ?? Promise.resolve()
	};
}
