import { describe, expect, it } from 'vitest';
import { defaultFigurePrinter, figureItems, figureLine, fmtHMin } from './printer-figures';

const printers = [
	{ id: 'a', name: 'Garage Centauri', catalogId: 'elegoo-centauri-carbon' },
	{ id: 'b', name: 'P1S', catalogId: 'bambu-p1s' },
	{ id: 'c', name: 'Hand built', catalogId: null }
];
const modelOf = (id: string) => (id === 'bambu-p1s' ? 'P1S' : 'Centauri Carbon');

describe('printer figures helpers', () => {
	it('formats a time', () => {
		expect(fmtHMin(33840)).toBe('9 h 24 min');
		expect(fmtHMin(7200)).toBe('2 h');
		expect(fmtHMin(2700)).toBe('45 min');
	});
	it('builds the line only for two or more printers, in printer order', () => {
		const plate = {
			printerFigures: {
				b: {
					estSeconds: 28080,
					grams: null,
					filamentGrams: {},
					source: 'file' as const,
					fileName: null
				},
				a: {
					estSeconds: 33840,
					grams: null,
					filamentGrams: {},
					source: 'user' as const,
					fileName: null
				},
				c: {
					estSeconds: null,
					grams: 5,
					filamentGrams: {},
					source: 'user' as const,
					fileName: null
				}
			}
		};
		const items = figureItems(plate, printers);
		expect(figureLine(items)).toBe('9 h 24 min on Garage Centauri · 7 h 48 min on P1S');
		expect(figureLine(items.slice(0, 1))).toBeNull();
	});
	it('defaults to the most planned printer, else the model the file names', () => {
		const planned = [
			{ plannedPrinterId: 'b' },
			{ plannedPrinterId: 'b' },
			{ plannedPrinterId: 'a' }
		];
		expect(defaultFigurePrinter(printers, planned, null, modelOf)).toBe('b');
		expect(defaultFigurePrinter(printers, [], 'Elegoo Centauri Carbon', modelOf)).toBe('a');
		expect(defaultFigurePrinter(printers, [{}], 'Bambu Lab P1S 0.4 nozzle', modelOf)).toBe('b');
		expect(defaultFigurePrinter(printers, [], 'Mystery', modelOf)).toBeNull();
		expect(
			defaultFigurePrinter(printers, [{ plannedPrinterId: 'gone' }], null, modelOf)
		).toBeNull();
	});
});
