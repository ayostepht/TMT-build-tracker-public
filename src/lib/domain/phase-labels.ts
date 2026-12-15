import type { BuildPhase } from './types.ts';

/**
 * Maker-facing names for a build's phase. The ids stay lower-case in the database and the API;
 * these are only for display. They follow the words the build tabs and the Finish page use:
 * Design, the plates on the Files tab, Print, and the "Assembly" and "Handoff" sections of
 * Finish. A finished build says "Handed off", as the Handoff panel and workspace Stats do.
 */
export const PHASE_LABELS: Record<BuildPhase, string> = {
	design: 'Design',
	plates: 'Plates',
	printing: 'Printing',
	assembly: 'Assembly',
	handoff: 'Handoff',
	done: 'Handed off'
};

/** Label for a phase id; an unknown id (older data) is shown as it is. */
export function phaseLabel(phase: string): string {
	return (PHASE_LABELS as Record<string, string>)[phase] ?? phase;
}
