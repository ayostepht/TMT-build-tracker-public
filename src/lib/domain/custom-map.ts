/**
 * Mapping a sliced file's plates onto a build's custom parts (the upload review and the apply route).
 *
 * A custom part has exactly one plate of its own (`build_plates.source = 'custom:<pieceId>'`, `parts = [slug]`),
 * so a file plate can be taken by a custom part only when every object mapped on it belongs to that one
 * part, and only one file plate can be. These two rules are checked here, once, for both the review screen
 * and the server. Pure: no DB, Svelte or Node imports.
 */

/** One file plate with the parts its mapped objects end up on (after twins are expanded). */
export interface MappedPlate {
	index: number;
	parts: string[];
}

/**
 * Problems of a plate → parts assignment, one sentence per plate number (the first problem of a plate).
 * `custom` maps a custom part's slug to its name.
 *
 * - A plate that holds a custom part together with any other part is refused: a custom plate is one part's plate.
 * - A custom part on a second plate is refused (the first plate in the file's order keeps it).
 */
export function customMapProblems(
	plates: MappedPlate[],
	custom: ReadonlyMap<string, string>
): Map<number, string> {
	const out = new Map<number, string>();
	const claimed = new Map<string, number>();
	for (const pl of [...plates].sort((a, b) => a.index - b.index)) {
		const mine = pl.parts.filter((s) => custom.has(s));
		if (!mine.length) continue;
		if (pl.parts.length > 1) {
			const names = mine.map((s) => `"${custom.get(s)}"`).join(' and ');
			out.set(
				pl.index,
				`This plate has objects on ${names} and on other parts. A custom part has a plate of its own: map all of this plate's objects to it, or map none of them to it.`
			);
			continue;
		}
		const slug = mine[0];
		const first = claimed.get(slug);
		if (first !== undefined) {
			out.set(
				pl.index,
				`"${custom.get(slug)}" is already on plate ${first}, and a custom part has one plate. Pick another part for the objects on this plate.`
			);
			continue;
		}
		claimed.set(slug, pl.index);
	}
	return out;
}

/** The custom part a plate's parts name, when the plate holds exactly that one part. */
export const soleCustomPart = (
	parts: string[],
	custom: ReadonlyMap<string, unknown>
): string | null => (parts.length === 1 && custom.has(parts[0]) ? parts[0] : null);
