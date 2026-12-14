import { describe, expect, it } from 'vitest';
import { colorOrToken, safeCssColor } from './safe-color';

describe('safeCssColor', () => {
	it.each([
		['#fff', '#fff'],
		['#FFAA00', '#ffaa00'],
		['#ffaa0080', '#ffaa0080'],
		['ffaa00', '#ffaa00'],
		[' #AbC ', '#abc']
	])('accepts %s', (i, o) => expect(safeCssColor(i)).toBe(o));

	it.each([
		'red',
		'#ff',
		'#ffff',
		'#fffff',
		'#ggg',
		'0xffaa00',
		'rgb(1,2,3)',
		'var(--x)',
		'#fff;background:url(x)',
		'url(http://x/y)',
		'',
		undefined,
		null,
		42
	])('rejects %s', (i) => expect(safeCssColor(i)).toBeNull());

	it('falls back to a token', () => {
		expect(colorOrToken('nope')).toBe('var(--line)');
		expect(colorOrToken('#abc', 'var(--ink)')).toBe('#abc');
	});
});
