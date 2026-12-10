/**
 * A plate signature: a short string that identifies "the same plate" across re-arranges (plate numbers
 * change when plates are rewritten). Same sorted parts, same pieces per part, same runs and the same
 * per-part-runs flag give the same signature, mirroring the "same parts, same runs" rule of
 * `matchesOwnPlate`. Pure; no Node imports (it runs in the browser too).
 */
import type { Plate } from './types.ts';

type SigPlate = Pick<Plate, 'parts' | 'runs' | 'perPartRuns' | 'partPieces'>;

/** cyrb53: a fast, well-spread 53-bit string hash (not cryptographic; collisions only merge plans of look-alike plates). */
function cyrb53(str: string): number {
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let i = 0; i < str.length; i++) {
		const ch = str.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** The plate's signature, 11 base-36 characters at most. */
export function plateSig(plate: SigPlate): string {
	const parts = [...plate.parts].sort();
	const pieces = parts.map((slug) => {
		const idx = plate.partPieces?.[slug];
		return idx?.length ? `${slug}[${[...idx].sort((a, b) => a - b).join(',')}]` : slug;
	});
	const key = `${pieces.join('|')}#${plate.runs}#${plate.perPartRuns ? 1 : 0}`;
	return cyrb53(key).toString(36);
}
