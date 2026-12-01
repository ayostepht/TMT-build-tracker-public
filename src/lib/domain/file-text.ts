/**
 * Text that comes from an uploaded file or a form, made safe to store and show. Pure: no DB, Svelte or Node
 * imports, so the 3MF reader and the custom-piece code share one implementation.
 */

/**
 * Characters that are never shown as text, as code points (the `u` flag): C0 and C1 controls, soft hyphen,
 * Arabic letter mark, Mongolian vowel separator, zero-width and direction marks, line/paragraph separators,
 * bidi embeddings, the whole U+2060-U+206F block (word joiner, invisible operators, isolates, deprecated
 * formatting), interlinear annotation marks, the tag characters U+E0000-U+E007F, and lone surrogates (with the
 * `u` flag a surrogate pair is one code point, so only unpaired halves match). NBSP and U+202F are not here:
 * they are spaces and the `\s` pass below folds them.
 */
const UNSAFE = new RegExp(
	// eslint-disable-next-line no-control-regex
	'[\\u0000-\\u001f\\u007f-\\u009f\\u00ad\\u061c\\u180e\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufff9-\\ufffb\\u{e0000}-\\u{e007f}\\ud800-\\udfff]+',
	'gu'
);

/**
 * Text from a file or a form: control, invisible and bidi characters dropped, spaces collapsed, at most `max`
 * characters (UTF-16 units; a character is never cut in half, the result is always well formed).
 */
export function cleanText(v: unknown, max: number): string {
	if (typeof v !== 'string') return '';
	let s = v.replace(UNSAFE, ' ').replace(/\s+/g, ' ').trim();
	if (s.length > max) {
		s = s.slice(0, max);
		// the cut may have split a surrogate pair: drop the dangling first half
		const last = s.charCodeAt(s.length - 1);
		if (last >= 0xd800 && last <= 0xdbff) s = s.slice(0, -1);
		s = s.trim();
	}
	return s;
}

/** Longest own name of one plate inside a label (and of a plate name read from a file). */
export const PLATE_NAME_MAX = 80;
/** Longest object or filament name read from a file. */
export const OBJECT_NAME_MAX = 120;
