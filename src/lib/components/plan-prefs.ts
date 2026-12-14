/**
 * Print planner, printer preferences ("Prefer TPU on this one"): what the preferences editor offers to pick
 * from, and how an edit is turned back into what `putPrinterPrefs` stores. The rules (what a preference
 * matches, the limits) live in `domain/printer-prefs.ts`. No DB, Svelte or Node imports.
 */
import { roleLabel } from '../domain/labels.ts';
import type { PlanUnit } from '../domain/planner.ts';
import {
	MAX_PREF_ITEMS,
	hasPrefs,
	materialKey,
	normHex,
	validatePrefs,
	type PrinterPrefs
} from '../domain/printer-prefs.ts';
import type { BuildView } from '../domain/types.ts';

/** The materials always offered; others in the workspace's builds are added. */
export const COMMON_MATERIALS = ['TPU', 'PETG', 'PLA', 'ABS', 'ASA', 'PA', 'PC'];

export interface PrefOptions {
	materials: string[];
	/** Colours of the workspace's builds, one per hex. */
	colors: { hex: string; name: string }[];
	/** This build's colour slots (role keys). */
	roles: { key: string; label: string; hex: string | null }[];
	/** This build's parts. */
	parts: { slug: string; name: string }[];
}

type ViewSlice = Pick<BuildView, 'filaments' | 'parts'>;

/**
 * What to pick from: materials (the common ones plus any in use), the colours of every build in the
 * workspace's plan (`units` carry each build's filaments), and this build's colour slots and parts. Roles are
 * the build's own slot keys: another build's custom slot only matches by that key.
 */
export function prefOptions(
	units: readonly Pick<PlanUnit, 'filaments'>[],
	view: ViewSlice | null
): PrefOptions {
	const materials = new Set(COMMON_MATERIALS);
	const colors = new Map<string, string>();
	const add = (hex: string | null | undefined, name: string, material?: string) => {
		const m = materialKey(material);
		if (m) materials.add(m);
		const h = normHex(hex);
		if (h && !colors.has(h)) colors.set(h, name);
	};
	for (const f of view?.filaments ?? []) add(f.hex, f.name, f.material);
	for (const u of units) for (const f of u.filaments ?? []) add(f.hex, f.name, f.material);
	return {
		materials: [...materials],
		colors: [...colors].map(([hex, name]) => ({ hex, name })),
		roles: (view?.filaments ?? []).map((f) => ({
			key: f.key,
			label: roleLabel(f.key, f, view?.filaments),
			hex: normHex(f.hex)
		})),
		parts: (view?.parts ?? []).map((p) => ({ slug: p.slug, name: p.name }))
	};
}

/** The editor's working copy: every list always present. */
export interface PrefDraft {
	materials: string[];
	colors: string[];
	roles: string[];
	parts: string[];
}

export const draftOf = (p: PrinterPrefs | null | undefined): PrefDraft => ({
	materials: [...(p?.materials ?? [])],
	colors: [...(p?.colors ?? [])],
	roles: [...(p?.roles ?? [])],
	parts: [...(p?.parts ?? [])]
});

/** Switch one entry on or off (no duplicates). */
export function toggled(list: readonly string[], item: string): string[] {
	return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

/** The draft as it is stored (normalised, empty = null), or the validation message. */
export function prefsFromDraft(
	d: PrefDraft
): { ok: true; prefs: PrinterPrefs | null } | { ok: false; error: string } {
	for (const [k, v] of Object.entries(d))
		if (v.length > MAX_PREF_ITEMS)
			return { ok: false, error: `Pick at most ${MAX_PREF_ITEMS} ${k}.` };
	const r = validatePrefs(d);
	return r.ok ? { ok: true, prefs: r.prefs } : r;
}

/** True when two preference sets mean the same thing (order and case aside). */
export function samePrefs(
	a: PrinterPrefs | null | undefined,
	b: PrinterPrefs | null | undefined
): boolean {
	const key = (p: PrinterPrefs | null | undefined) =>
		hasPrefs(p)
			? JSON.stringify([p.materials, p.colors, p.roles, p.parts].map((l) => [...(l ?? [])].sort()))
			: '';
	return key(a) === key(b);
}
