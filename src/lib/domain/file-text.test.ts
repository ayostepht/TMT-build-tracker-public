import { describe, expect, it } from 'vitest';
import { cleanText, OBJECT_NAME_MAX, PLATE_NAME_MAX } from './file-text';
import { decodeEntities } from './threemf';

const cp = (...c: number[]) => String.fromCodePoint(...c);
const wellFormed = (s: string) => s === s.toWellFormed();

describe('cleanText', () => {
	it('is empty for anything that is not a string', () => {
		for (const v of [undefined, null, 5, {}, ['a']]) expect(cleanText(v, 10)).toBe('');
	});

	it('keeps printable text, including non-ASCII, emoji and ordinary punctuation', () => {
		const s = 'Ünïcode 部品 😀 (x4) [v2] "q" & -_.';
		expect(cleanText(s, 200)).toBe(s);
		expect(OBJECT_NAME_MAX).toBeGreaterThan(PLATE_NAME_MAX);
	});

	it('folds NBSP, narrow NBSP and other spaces into one space', () => {
		expect(cleanText(`a${cp(0xa0)}${cp(0x202f)}  b${cp(0x3000)}c`, 50)).toBe('a b c');
	});

	it('drops each class of invisible character, as a separator', () => {
		const classes: [string, number[]][] = [
			['C0 and DEL', [0x00, 0x1f, 0x7f]],
			['C1', [0x80, 0x85, 0x9f]],
			['soft hyphen', [0xad]],
			['Arabic letter mark', [0x61c]],
			['Mongolian vowel separator', [0x180e]],
			['zero width and direction marks', [0x200b, 0x200c, 0x200d, 0x200e, 0x200f]],
			['line and paragraph separators, bidi embeddings', [0x2028, 0x2029, 0x202a, 0x202e]],
			['word joiner and invisible operators', [0x2060, 0x2061, 0x2062, 0x2063, 0x2064]],
			['reserved and deprecated formatting', [0x2065, 0x206a, 0x206f]],
			['isolates', [0x2066, 0x2067, 0x2068, 0x2069]],
			['interlinear annotation', [0xfff9, 0xfffa, 0xfffb]],
			['tag characters', [0xe0000, 0xe0001, 0xe0041, 0xe007f]]
		];
		for (const [what, points] of classes)
			for (const p of points) {
				const out = cleanText(`ab${cp(p)}cd`, 50);
				expect(out, `${what} U+${p.toString(16)}`).toBe('ab cd');
			}
		// next to nothing printable: only the fallback decides
		expect(cleanText(cp(0x202e, 0x2060, 0xe0041, 0xfffa), 50)).toBe('');
	});

	it('does not touch the characters just outside the removed ranges', () => {
		for (const p of [0xa0 + 1, 0x2010, 0x2030, 0x205f + 0, 0x2070, 0xfff8 - 0, 0xfffc, 0xe0080]) {
			const out = cleanText(`a${cp(p)}b`, 50);
			// U+205F is a space (folded), the rest stay as typed
			expect(out).toBe(p === 0x205f ? 'a b' : `a${cp(p)}b`);
		}
	});

	it('never cuts an emoji in half at the cap', () => {
		const emoji = cp(0x1f600);
		// 4 letters + emoji: the emoji occupies units 4 and 5, so a cap of 5 would cut it
		const out = cleanText(`abcd${emoji}tail`, 5);
		expect(out).toBe('abcd');
		expect(wellFormed(out)).toBe(true);
		expect(cleanText(`abc${emoji}tail`, 5)).toBe(`abc${emoji}`);
		expect(cleanText(`${emoji}${emoji}${emoji}`, 3)).toBe(emoji);
		expect(cleanText(`${emoji}${emoji}`, 1)).toBe('');
	});

	it('removes a lone surrogate, however it got there (an entity, a raw half)', () => {
		const fromEntity = decodeEntities('A&#xD83D;B&#xDE00;C');
		expect(wellFormed(fromEntity)).toBe(false);
		expect(cleanText(fromEntity, 50)).toBe('A B C');
		expect(cleanText(`x${cp(0xd83d)}`, 50)).toBe('x');
		expect(cleanText(`${cp(0xde00)}x`, 50)).toBe('x');
		// a proper pair stays
		expect(cleanText(`a${cp(0xd83d)}${cp(0xde00)}b`, 50)).toBe(`a${cp(0x1f600)}b`);
		for (const s of [fromEntity, `x${cp(0xd83d)}`, `${cp(0xde00)}x`])
			expect(wellFormed(cleanText(s, 3))).toBe(true);
	});

	it('trims after the cut', () => {
		expect(cleanText('abc   def', 4)).toBe('abc');
	});

	it('is linear time on long hostile input', () => {
		const n = 2_000_000;
		const t0 = performance.now();
		cleanText(`${cp(0x200b)} `.repeat(n / 2), 80);
		cleanText(`a${cp(0xd83d)}`.repeat(n / 2), 80);
		cleanText(' '.repeat(n) + 'x', 80);
		cleanText(cp(0xe0041).repeat(n / 2), 80);
		expect(performance.now() - t0).toBeLessThan(3000);
	});
});
