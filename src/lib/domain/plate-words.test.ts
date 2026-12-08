import { describe, expect, it } from 'vitest';
import { platesWords } from './plate-words.ts';

describe('platesWords', () => {
	it('names every plate', () => {
		expect(platesWords([])).toBe('');
		expect(platesWords([2])).toBe('Plate 2');
		expect(platesWords([5, 2])).toBe('Plates 2 and 5');
		expect(platesWords([7, 2, 5, 2])).toBe('Plates 2, 5 and 7');
	});
});
