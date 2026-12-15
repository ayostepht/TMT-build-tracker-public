/**
 * Pure helpers for stand-in parts (display only): a replacing part without a 3D model is shown as the
 * shape of the part it replaces. Nothing here touches placements, orientation or any stored data.
 */
import { aabbUnion, centre, type Aabb, type Vec3 } from '#lib/domain/standins.ts';

/** The slug a mesh answers to for hiding, colour, selection and picking: its stand-in owner, else itself. */
export function effectiveSlug(standIns: ReadonlyMap<string, string>, slug: string): string {
	return standIns.get(slug) ?? slug;
}

/**
 * Whether the mesh of `slug` is hidden. A stand-in shape (a key of `standIns`) is never hidden by its
 * owner's membership in `hidden`: that is how a replacing part the build marks as not printing (and so
 * lists as hidden) still has the replaced shapes drawn, so the chair looks complete. The owner's own
 * mesh (when it has one, e.g. a one-piece handle set to Not printing) is not a key, so it follows its
 * own slug and stays hidden. Every other mesh follows its own slug.
 */
export function isMeshHidden(
	standIns: ReadonlyMap<string, string>,
	hidden: ReadonlySet<string>,
	slug: string
): boolean {
	return standIns.has(slug) ? false : hidden.has(slug);
}

/** Same map content, regardless of key order (cheap change detection for the viewer prop). */
export function sameStandIns(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>) {
	if (a.size !== b.size) return false;
	for (const [k, v] of a) if (b.get(k) !== v) return false;
	return true;
}

/**
 * New translation (mm) for a part placed by the column-major 4x4 `matrix`: its current translation plus
 * the offset from the centre of `own` (the part's world box with that matrix as it is now) to the centre
 * of the union of `replaced` (their boxes as placed). Valid for the matrix's current rotation, mirror and
 * scale, which are never touched: only entries 12-14 change. Null without a box on either side.
 */
export function centreTranslation(
	matrix: ArrayLike<number>,
	own: Aabb | null,
	replaced: (Aabb | null | undefined)[]
): Vec3 | null {
	const target = aabbUnion(replaced);
	if (!own || !target || matrix.length !== 16) return null;
	const a = centre(own);
	const b = centre(target);
	return [matrix[12] + b[0] - a[0], matrix[13] + b[1] - a[1], matrix[14] + b[2] - a[2]];
}
