/**
 * Text that comes from an uploaded file or a form, made safe to store and show. Pure: no DB, Svelte or Node
 * imports, so the 3MF reader and the custom-piece code share one implementation.
 */

/** C0 and C1 controls, zero-width and direction marks, line/paragraph separators, bidi embeddings and isolates. */
const UNSAFE = new RegExp(
	// eslint-disable-next-line no-control-regex
	'[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2066-\\u2069]+',
	'g'
);

/** Text from a file or a form: control and bidi characters dropped, spaces collapsed, at most `max` characters. */
export function cleanText(v: unknown, max: number): string {
	return typeof v === 'string'
		? v.replace(UNSAFE, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim()
		: '';
}

/** Longest own name of one plate inside a label (and of a plate name read from a file). */
export const PLATE_NAME_MAX = 80;
