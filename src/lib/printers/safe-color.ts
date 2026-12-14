/**
 * Printer- and Spoolman-reported colours reach inline `style=` attributes. Only a plain hex
 * colour may do that: anything else (a CSS function, `url(...)`, a keyword, text with `;`)
 * is dropped. Accepts `#rgb`, `#rrggbb`, `#rrggbbaa` and the same without `#` (some
 * printers send bare hex); returns lower-case `#...` or `null`.
 */
const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function safeCssColor(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const m = HEX.exec(value.trim());
	return m ? `#${m[1].toLowerCase()}` : null;
}

/** The safe colour, or a design-token fallback (default the quiet line colour). */
export function colorOrToken(value: unknown, token = 'var(--line)'): string {
	return safeCssColor(value) ?? token;
}
