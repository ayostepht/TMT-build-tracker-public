import { beforeAll, describe, expect, it } from 'vitest';
import { pinLocale } from './plan-view.ts';
import type { PlanRow } from '#lib/domain/planner.ts';
import type { TlBlock } from './plan-timeline.ts';
import {
	currentPosition,
	dropEstimate,
	dropPosition,
	dropText,
	dropX,
	positionChoices,
	queueBlocks,
	swapDiffLabel,
	swapDiffWords
} from './plan-move-ui.ts';

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 8, 18, 0);
const blk = (plate: number, startH: number, lenH: number, over: Partial<TlBlock> = {}): TlBlock => {
	const start = NOW + startH * H;
	const end = start + lenH * H;
	return {
		id: `own:${plate}:1`,
		kind: 'plan',
		printerId: 'a',
		start,
		end,
		row: { plate, unitKey: `${plate}:1`, start, end, freeAt: end + 600_000 } as PlanRow,
		plate,
		name: `P${plate}`,
		hex: null,
		tpu: false,
		pinned: false,
		manual: false,
		prefer: [],
		...over
	};
};
const run = (endH: number): TlBlock =>
	blk(0, 0, endH, { id: 'run:a', kind: 'run', plate: null, row: undefined });
const lane = (blocks: TlBlock[]) => ({ blocks });

beforeAll(() => pinLocale('en-US'));

describe('drop position', () => {
	const l = lane([run(2), blk(1, 2, 3), blk(2, 5, 3), blk(3, 8, 3)]);
	it('queues among planned prints only, without the moving plate', () => {
		expect(queueBlocks(l, 2).map((b) => b.plate)).toEqual([1, 3]);
		expect(queueBlocks(l, 9).map((b) => b.plate)).toEqual([1, 2, 3]);
	});
	it('counts the prints whose middle is before the pointer', () => {
		const q = queueBlocks(l, 2);
		expect(dropPosition(q, NOW)).toBe(0);
		expect(dropPosition(q, NOW + 3 * H)).toBe(0);
		expect(dropPosition(q, NOW + 4 * H)).toBe(1);
		expect(dropPosition(q, NOW + 40 * H)).toBe(2);
	});
	it('knows where a plate sits now', () => {
		expect(currentPosition(l, 1)).toBe(0);
		expect(currentPosition(l, 2)).toBe(1);
		expect(currentPosition(l, 3)).toBe(2);
		expect(currentPosition(l, 99)).toBeNull();
		expect(currentPosition(lane([blk(1, 0, 1)]), 1)).toBe(0);
	});
	it('does not treat another build with the same number as the moving plate', () => {
		const other = blk(2, 5, 3, { kind: 'other', id: 'B:2:1' });
		expect(queueBlocks(lane([blk(1, 2, 3), other]), 2)).toHaveLength(2);
	});
});

describe('drop estimate and marker', () => {
	const l = lane([run(2), blk(1, 2, 3), blk(3, 8, 3)]);
	const q = queueBlocks(l, 9);
	it('starts after the print before it, or as the first queued print', () => {
		expect(dropEstimate(l, q, 0, NOW)).toBe(NOW + 2 * H);
		expect(dropEstimate(l, q, 1, NOW)).toBe(NOW + 5 * H + 600_000);
		expect(dropEstimate(l, q, 9, NOW)).toBe(NOW + 11 * H + 600_000);
		expect(dropEstimate(lane([]), [], 0, NOW)).toBe(NOW);
		expect(dropEstimate(lane([run(3)]), [], 0, NOW)).toBe(NOW + 3 * H);
	});
	it('puts the marker before the first print or after the one before', () => {
		const x = (ms: number) => (ms - NOW) / H;
		expect(dropX(q, 0, x, NOW)).toBe(2);
		expect(dropX(q, 1, x, NOW)).toBe(5);
		expect(dropX(q, 2, x, NOW)).toBe(11);
		expect(dropX([], 0, x, NOW)).toBe(0);
	});
	it('words a drop', () => {
		const base = { printerName: 'Bench', position: 0, start: NOW + 2 * H, now: NOW, tz: 'UTC' };
		expect(dropText({ ...base, hard: [], soft: [] })).toBe(
			'Bench, next: starts about Today 8:00 PM'
		);
		expect(
			dropText({
				...base,
				position: 2,
				hard: [],
				soft: [{ severity: 'soft', code: 'unconfirmed', message: 'x' }]
			})
		).toContain('place 3: starts about Today 8:00 PM (asks you to confirm)');
		expect(
			dropText({
				...base,
				hard: [{ severity: 'hard', code: 'no-tpu', message: 'Bench does not print TPU.' }],
				soft: []
			})
		).toBe('Not allowed on Bench: Bench does not print TPU.');
	});
});

describe('position choices', () => {
	const rows = [
		{ plate: 1, label: 'Plate 1', start: NOW, end: NOW + H, freeAt: NOW + H },
		{ plate: 2, label: 'Plate 2', start: NOW + 2 * H, end: NOW + 3 * H, freeAt: NOW + 3 * H },
		{
			plate: 3,
			label: 'Plate 3',
			start: NOW + 4 * H,
			end: NOW + 5 * H,
			freeAt: NOW + 5 * H,
			buildName: 'B'
		}
	] as PlanRow[];
	it('lists next, each place after a print and the end, leaving the moving plate out', () => {
		const c = positionChoices(rows, 2, NOW, 'UTC', 1);
		expect(c.map((x) => x.position)).toEqual([0, 1, 2]);
		expect(c[0].label).toBe('Next, before Plate 1');
		expect(c[1].label).toBe('After Plate 1');
		expect(c[2].label).toBe('At the end, after Plate 3 (B)');
		expect(c.filter((x) => x.current).map((x) => x.position)).toEqual([1]);
	});
	it('has one choice for an empty printer', () => {
		const c = positionChoices([], 2, NOW, 'UTC', null);
		expect(c).toHaveLength(1);
		expect(c[0].label).toContain('nothing else is queued');
	});
});

describe('swap wording', () => {
	it('signs the difference', () => {
		expect(swapDiffLabel(30 * 60)).toBe('+30 min');
		expect(swapDiffLabel(-15 * 60)).toBe('−15 min');
		expect(swapDiffLabel(65 * 60)).toBe('+1 h 05 min');
		expect(swapDiffLabel(-120 * 60)).toBe('−2 h');
		expect(swapDiffLabel(20)).toBe('same length');
		expect(swapDiffWords(-15 * 60)).toMatch(/shorter$/);
		expect(swapDiffWords(30 * 60)).toMatch(/longer$/);
	});
});
