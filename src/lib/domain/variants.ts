/**
 * Variant helpers (pure). A template's `VariantGroup`s list alternative parts for
 * one function; a build stores one chosen option per group. Parts of options that
 * are not chosen are inactive. Parts in no option are always active.
 */
import type { VariantGroup } from './types.ts';

/** One choice per group: the stored choice when it names a real option, else the group's default. */
export function resolveChoices(
	groups: VariantGroup[],
	choices?: Record<string, string> | null
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const g of groups) {
		const c = choices?.[g.key];
		out[g.key] = g.options.some((o) => o.key === c) ? (c as string) : g.defaultOption;
	}
	return out;
}

/** Slugs of parts whose option is not the chosen one in its group. */
export function inactiveSlugs(
	groups: VariantGroup[],
	choices?: Record<string, string> | null
): Set<string> {
	const chosen = resolveChoices(groups, choices);
	const out = new Set<string>();
	for (const g of groups)
		for (const o of g.options) if (o.key !== chosen[g.key]) for (const s of o.parts) out.add(s);
	// A slug listed in the chosen option of any group stays active.
	for (const g of groups)
		for (const o of g.options) if (o.key === chosen[g.key]) for (const s of o.parts) out.delete(s);
	return out;
}

/** part slug → the variant group/option it belongs to (the first option that lists it, when several share a part). */
export function variantOfPart(
	groups: VariantGroup[]
): Map<string, { group: string; option: string }> {
	const m = new Map<string, { group: string; option: string }>();
	for (const g of groups)
		for (const o of g.options)
			for (const s of o.parts) if (!m.has(s)) m.set(s, { group: g.key, option: o.key });
	return m;
}

/** Validates a choices object from a client; unknown groups/options throw the message. */
export function validateChoices(
	groups: VariantGroup[],
	choices: Record<string, unknown>
): string | null {
	for (const [k, v] of Object.entries(choices)) {
		const g = groups.find((x) => x.key === k);
		if (!g) return `Unknown variant group "${k}"`;
		if (typeof v !== 'string' || !g.options.some((o) => o.key === v))
			return `Unknown option for "${g.name}"`;
	}
	return null;
}

/*
 * Stand-in parts (3D preview only).
 *
 * DISPLAY ONLY: when a build or design picks a non-default variant option whose
 * parts have no 3D geometry (e.g. the foaming bucket seat), or the build marks a
 * replacing part Not printing even though it has its own model (e.g. the one-piece
 * push handle), the viewer draws the replaced default parts' shapes in that place,
 * in the replacing part's colour, and a tap selects the replacing part. The shape
 * stays in the chair. Nothing server-side, no printing, plates,
 * parts lists or accounting reads any of this. Parts are never re-oriented: the
 * viewer reuses the replaced part's own placed geometry as is (CLAUDE.md hard rule).
 */

/** One group whose chosen option differs from its default, with the parts that swap. */
export interface VariantReplacement {
	group: string;
	option: string;
	/** Parts of the chosen option that the default option does not list, in option order. */
	replacing: string[];
	/** Parts of the default option that the chosen option does not list and no other chosen option keeps active. */
	replaced: string[];
}

/**
 * For every group whose resolved choice is not its default: which parts replace which.
 * Entries with nothing on either side are skipped (a "none" option leaves the gap).
 */
export function replacementsOf(
	groups: VariantGroup[],
	choices?: Record<string, string> | null
): VariantReplacement[] {
	const chosen = resolveChoices(groups, choices);
	const inactive = inactiveSlugs(groups, choices);
	const out: VariantReplacement[] = [];
	for (const g of groups) {
		if (chosen[g.key] === g.defaultOption) continue;
		const def = g.options.find((o) => o.key === g.defaultOption);
		const opt = g.options.find((o) => o.key === chosen[g.key]);
		if (!def || !opt) continue;
		const replacing = opt.parts.filter((s) => !def.parts.includes(s));
		const replaced = def.parts.filter((s) => !opt.parts.includes(s) && inactive.has(s));
		if (replacing.length && replaced.length)
			out.push({ group: g.key, option: opt.key, replacing, replaced });
	}
	return out;
}

/**
 * replaced part slug → replacing part slug that stands in for it in the preview.
 *
 * Owners of a group are its replacing parts that have no geometry OR that
 * `isSkipped` reports as Not printing (option order; `isSkipped` defaults to
 * "nothing skipped"). A model-less owner owns the replaced shapes whether or not
 * it is printed (maintainer, 2026-12-13); a part with its own model owns them
 * only while the build marks it Not printing (maintainer, 2026-12-15: the chair
 * never shows a gap for a chosen option that has parts). When no replacing part
 * is an owner (every one has a model and is printing) the real shapes are drawn
 * and the group maps nothing. A part shared by both options is neither replacing
 * nor replaced, so never an owner; an option with no parts maps nothing.
 * Each replaced part that has geometry maps to an owner, spread in order
 * (replaced[i] -> owners[i % n]) so every owner is reachable by tap. Replaced
 * parts without geometry are left out.
 */
export function standInMap(
	groups: VariantGroup[],
	choices: Record<string, string> | null | undefined,
	hasGeometry: (slug: string) => boolean,
	isSkipped: (slug: string) => boolean = () => false
): Map<string, string> {
	const map = new Map<string, string>();
	for (const r of replacementsOf(groups, choices)) {
		const owners = r.replacing.filter((s) => !hasGeometry(s) || isSkipped(s));
		if (!owners.length) continue;
		r.replaced
			.filter((s) => hasGeometry(s))
			.forEach((s, i) => {
				if (!map.has(s)) map.set(s, owners[i % owners.length]);
			});
	}
	return map;
}

/**
 * For the kit admin editor, independent of any choice: replacing part slug → the
 * default-option parts it would replace (those not shared with its own option),
 * in option order. Only parts of non-default options that the default option does
 * not list appear.
 */
export function replacedByPart(groups: VariantGroup[]): Map<string, string[]> {
	const out = new Map<string, string[]>();
	for (const g of groups) {
		const def = g.options.find((o) => o.key === g.defaultOption);
		if (!def) continue;
		for (const o of g.options) {
			if (o.key === g.defaultOption) continue;
			const replaced = def.parts.filter((s) => !o.parts.includes(s));
			if (!replaced.length) continue;
			for (const s of o.parts) {
				if (def.parts.includes(s)) continue;
				const list = out.get(s) ?? [];
				for (const r of replaced) if (!list.includes(r)) list.push(r);
				out.set(s, list);
			}
		}
	}
	return out;
}
