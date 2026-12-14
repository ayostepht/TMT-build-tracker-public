import { describe, expect, it } from 'vitest';
import { safeRedirect } from './teams';

const controls: [string, string][] = [
	['tab', '\t'],
	['CR', '\r'],
	['LF', '\n'],
	['NUL', '\u0000'],
	['DEL', '\u007f']
];

describe('safeRedirect', () => {
	it.each([
		'/',
		'/builds/abc',
		'/invite/abc?x=1&y=2',
		'/builds/abc#plates',
		'/builds/abc?x=1#plates',
		'/a%20b'
	])('accepts %j unchanged', (v) => {
		expect(safeRedirect(v)).toBe(v);
	});

	it.each([null, undefined, ''])('returns null for %j', (v) => {
		expect(safeRedirect(v)).toBeNull();
	});

	it.each([
		'//example.com',
		'//example.com/path',
		'/\\example.com',
		'\\example.com',
		'/a\\b',
		'https://example.com',
		'example.com',
		'javascript:void(0)',
		'builds/abc'
	])('rejects %j', (v) => {
		expect(safeRedirect(v)).toBeNull();
	});

	describe.each(controls)('with %s', (_name, c) => {
		it.each([
			['directly after the leading slash', `/${c}example.com`],
			['at the very start', `${c}/builds/abc`],
			['in the middle of a path', `/builds${c}/abc`],
			['at the end', `/builds/abc${c}`]
		])('rejects the character %s', (_where, v) => {
			expect(safeRedirect(v)).toBeNull();
		});
	});

	it.each([
		['U+001F', '/a\u001fb'],
		['U+000B', '/a\u000bb']
	])('rejects %s in a path', (_name, v) => {
		expect(safeRedirect(v)).toBeNull();
	});

	it('accepts U+0020 and U+0080 range neighbours of the rejected set', () => {
		expect(safeRedirect('/a b')).toBe('/a b');
		expect(safeRedirect('/a\u0080b')).toBe('/a\u0080b');
	});
});
