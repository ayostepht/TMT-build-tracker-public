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

	it('returns space and non-ASCII characters percent-encoded', () => {
		expect(safeRedirect('/a b')).toBe('/a%20b');
		expect(safeRedirect('/a\u0080b')).toBe('/a%C2%80b');
		expect(safeRedirect('/\u00e9?q=\u00e9#\u00e9')).toBe('/%C3%A9?q=%C3%A9#%C3%A9');
	});

	it.each(['/\u4e2d\u6587', '/b/\u{1F600}?x=\u{1F600}#\u4e2d', '/a b?c d#e f'])(
		'returns printable ASCII only for %j',
		(v) => {
			expect(safeRedirect(v)).toMatch(/^\/(?!\/)[\x21-\x7e]*$/);
		}
	);

	it.each([
		['/a/../b', '/b'],
		['/a/./b', '/a/b'],
		['/a/b/..', '/a/'],
		['/a/%2e%2e/b', '/b'],
		['/a/%2E/b', '/a/b'],
		['/a/.%2e/b?x=1#h', '/b?x=1#h'],
		['/../a', '/a']
	])('normalises dot segments in %j to %j', (v, expected) => {
		expect(safeRedirect(v)).toBe(expected);
	});

	it.each(['/..//x', '/a/..//x', '/.//x', '/%2e%2e//x', '/a/%2e%2e//x', '/.%2e//x'])(
		'returns null when the normalised form of %j would start with two slashes',
		(v) => {
			expect(safeRedirect(v)).toBeNull();
		}
	);

	it('does not throw on lone surrogates', () => {
		expect(() => safeRedirect('/\ud800')).not.toThrow();
		expect(() => safeRedirect('/a?x=\udc00#\ud800')).not.toThrow();
		expect(safeRedirect('/\ud800')).toMatch(/^\/[\x21-\x7e]*$/);
	});

	const odd = [
		'/',
		'/?',
		'/#',
		'/?#',
		'/%',
		'/%zz',
		'/%00',
		'/%5c',
		'/%2f/x',
		'/a%2f%2fb',
		'/ ',
		'/\u00a0',
		'/\u2028',
		'/\ufeff',
		'/\uffff',
		'/\u{10ffff}',
		'/\ud800',
		'/\udc00x',
		'/:',
		'/a:b',
		'/@x',
		'/..',
		'/.',
		'/...',
		'/a/../..',
		'/%2e%2e',
		'/%2e%2e/%2e%2e//x',
		'/?redirect=/x',
		'/?a=%',
		'/#%',
		'/\u4e2d?\u6587#\u{1F600}',
		'/' + 'a'.repeat(5000),
		'/' + '%2e%2e/'.repeat(500) + '/x'
	];

	const named = [...odd, '/a b', '/a/../b', '/a%20b?x=1#h', '/\u4e2d'].map(
		(v) => [v.slice(0, 40), v] as const
	);

	it.each(named)('never throws and gives null or a header-safe path for %j', (_n, v) => {
		let r: string | null = null;
		expect(() => {
			r = safeRedirect(v);
		}).not.toThrow();
		if (r !== null) {
			expect(r).toMatch(/^\/(?!\/)[\x21-\x7e]*$/);
			expect(r).not.toContain('\\');
		}
	});

	it.each(named)('is stable when applied twice to %j', (_n, v) => {
		const once = safeRedirect(v);
		expect(safeRedirect(once)).toBe(once);
	});
});
