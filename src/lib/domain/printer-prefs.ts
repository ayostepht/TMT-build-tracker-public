/**
 * Print planner: per-printer preferences ("Prefer TPU on this one"). Soft: the planner favours a printer
 * that matches a plate but uses another one when that finishes it meaningfully sooner
 * (`PREFER_SLACK_MS` in planner.ts). Stored with the printer's schedule (`PrinterSchedule.prefer`,
 * `settings.planner.printers[id]` in the org settings). Pure: no DB, Svelte or Node imports, and no import of
 * planner.ts (it matches on the structural `PrefUnit`).
 */

/** What a printer prefers. Every list is optional; a plate matches when ANY entry of ANY list matches. */
export interface PrinterPrefs {
	/** Material families, upper case ("TPU", "PETG", "PLA"). A plate's "TPU 95A" or "PLA+" matches by family. */
	materials?: string[];
	/** Colours as '#rrggbb' (lower case). A plate matches a filament within `COLOR_NEAR` of it. */
	colors?: string[];
	/** Colour slots (role keys of the build: "primary", "accent", "soft", "tire", or a custom key). */
	roles?: string[];
	/** Part slugs. */
	parts?: string[];
}

export const MAX_PREF_ITEMS = 12;
/** RGB distance up to which two colours count as the same filament colour. */
export const COLOR_NEAR = 30;

/** What a plate shows to the matcher: the structural slice of a `PlanUnit`. */
export interface PrefUnit {
	slugs?: string[];
	filaments?: { role: string; name: string; material?: string; hex?: string }[];
}

/** One reason a plate matches a printer's preferences. `label` is ready to put in a sentence ("TPU", "Galaxy Black"). */
export interface PrefMatch {
	kind: 'material' | 'color' | 'role' | 'part';
	label: string;
}

export type PrefsCheck = { ok: true; prefs: PrinterPrefs | null } | { ok: false; error: string };

const HEX = /^#?([0-9a-fA-F]{6})$/;
const KEY = /^[A-Za-z0-9][A-Za-z0-9 _.+-]{0,39}$/;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** "TPU 95A" -> "TPU", "pla+" -> "PLA", "PETG-CF" -> "PETG"; '' when there is no letter. */
export function materialKey(m: string | null | undefined): string {
	return /^[A-Z]+/.exec((m ?? '').trim().toUpperCase())?.[0] ?? '';
}

export function normHex(h: string | null | undefined): string | null {
	const m = HEX.exec((h ?? '').trim());
	return m ? `#${m[1].toLowerCase()}` : null;
}

export function colorDistance(a: string, b: string): number {
	const x = normHex(a);
	const y = normHex(b);
	if (!x || !y) return Infinity;
	let d = 0;
	for (const i of [1, 3, 5])
		d += (parseInt(x.slice(i, i + 2), 16) - parseInt(y.slice(i, i + 2), 16)) ** 2;
	return Math.sqrt(d);
}

/** True when something is preferred (false for an absent or empty object). */
export function hasPrefs(p: PrinterPrefs | null | undefined): p is PrinterPrefs {
	return !!p && !!(p.materials?.length || p.colors?.length || p.roles?.length || p.parts?.length);
}

/**
 * Check and normalise preferences from the wire. `null`, `{}` and all-empty lists give `prefs: null` (clear).
 * Unknown keys are dropped; duplicates are removed; each list holds at most `MAX_PREF_ITEMS`.
 */
export function validatePrefs(input: unknown): PrefsCheck {
	if (input == null) return { ok: true, prefs: null };
	if (typeof input !== 'object' || Array.isArray(input))
		return { ok: false, error: 'prefer must be an object.' };
	const o = input as Record<string, unknown>;
	const out: PrinterPrefs = {};
	const field = (
		k: keyof PrinterPrefs,
		norm: (s: string) => string | null,
		what: string
	): string | null => {
		const v = o[k];
		if (v == null) return null;
		if (!Array.isArray(v) || v.length > MAX_PREF_ITEMS)
			return `${k} must be a list of at most ${MAX_PREF_ITEMS} ${what}.`;
		const seen = new Set<string>();
		for (const x of v) {
			const n = typeof x === 'string' ? norm(x) : null;
			if (n == null) return `${k}: "${String(x).slice(0, 40)}" is not a valid entry.`;
			seen.add(n);
		}
		if (seen.size) out[k] = [...seen];
		return null;
	};
	const bad =
		field(
			'materials',
			(s) => (KEY.test(s.trim()) && materialKey(s) ? materialKey(s) : null),
			'materials'
		) ??
		field('colors', normHex, 'colours (#rrggbb)') ??
		field('roles', (s) => (KEY.test(s.trim()) ? s.trim() : null), 'colour slots') ??
		field('parts', (s) => (SLUG.test(s.trim()) ? s.trim() : null), 'part ids');
	if (bad) return { ok: false, error: bad };
	return { ok: true, prefs: hasPrefs(out) ? out : null };
}

/** Why `u` matches `prefs`, in a stable order (materials, colours, colour slots, parts); [] = no match. */
export function unitPrefMatches(u: PrefUnit, prefs: PrinterPrefs | null | undefined): PrefMatch[] {
	if (!hasPrefs(prefs)) return [];
	const out: PrefMatch[] = [];
	const seen = new Set<string>();
	const add = (m: PrefMatch) => {
		const k = `${m.kind}:${m.label}`;
		if (!seen.has(k)) {
			seen.add(k);
			out.push(m);
		}
	};
	const fil = u.filaments ?? [];
	for (const m of prefs.materials ?? [])
		if (fil.some((f) => materialKey(f.material) === materialKey(m)))
			add({ kind: 'material', label: materialKey(m) });
	for (const c of prefs.colors ?? []) {
		const hit = fil.find((f) => f.hex && colorDistance(f.hex, c) <= COLOR_NEAR);
		if (hit) add({ kind: 'color', label: hit.name || c });
	}
	for (const r of prefs.roles ?? [])
		if (fil.some((f) => f.role === r)) add({ kind: 'role', label: `the ${r} colour` });
	for (const s of prefs.parts ?? [])
		if (u.slugs?.includes(s)) add({ kind: 'part', label: s.replace(/[-_]+/g, ' ') });
	return out;
}

/** "TPU, Galaxy Black and the tire colour". */
export function listLabels(labels: readonly string[]): string {
	const l = [...new Set(labels)];
	return l.length <= 1 ? (l[0] ?? '') : `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`;
}

/** What a printer prefers as a phrase ("TPU, #ff0000 and the tire colour"); '' when nothing. */
export function describePrefs(p: PrinterPrefs | null | undefined): string {
	if (!hasPrefs(p)) return '';
	return listLabels([
		...(p.materials ?? []),
		...(p.colors ?? []),
		...(p.roles ?? []).map((r) => `the ${r} colour`),
		...(p.parts ?? []).map((s) => s.replace(/[-_]+/g, ' '))
	]);
}
