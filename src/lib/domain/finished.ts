import type { BuildView } from './types.ts';

/**
 * "Finished" build, the one definition the build lists share: handed off (or set to the `done`
 * phase by hand) and nothing left to print. A part that is Printing, Reprint or To print is not
 * Printed, so `printed >= total` already covers "no part on a printer". A build in `done` that
 * gets a part printed again (or an undo) is not finished any more and returns to the active lists.
 */
export function isFinishedBuild(b: { phase: string; printed: number; total: number }): boolean {
	return b.phase === 'done' && b.printed >= b.total;
}

/**
 * Parts that count towards "left to print": active (not an inactive variant option) and not
 * "Not printing", i.e. `view.parts`; printed = status Printed. Same rows as the lists count.
 */
export function printCounts(view: BuildView): { printed: number; total: number } {
	let printed = 0;
	for (const p of view.parts) if (view.state[p.slug]?.status === 'Printed') printed++;
	return { printed, total: view.parts.length };
}

/**
 * The phase a finished build goes back to when it has something to print again: `printing`.
 * Applied by `mutateBuild` after any mutation.
 */
export const REOPEN_PHASE = 'printing' as const;

/**
 * Does a mutation reopen a finished build? Yes when the build was finished (`done` with nothing
 * left to print) before it, the mutation did not set the phase itself (still `done` after), and
 * something is left to print now. So a handoff or a hand-set `done` with parts left is never
 * undone (the build was not finished before), and a hand-set phase change is respected.
 */
export function shouldReopen(before: BuildView, after: BuildView): boolean {
	if (before.build.kind === 'draft' || after.build.kind === 'draft') return false;
	if (!isFinishedBuild({ phase: before.build.phase, ...printCounts(before) })) return false;
	if (after.build.phase !== before.build.phase) return false;
	const c = printCounts(after);
	return c.printed < c.total;
}
