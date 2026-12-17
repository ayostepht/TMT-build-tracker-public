import { describe, expect, it } from 'vitest';
import {
	JOB_STATUS_LABEL,
	monitoringStoppedLabel,
	splitTeamJobs,
	unloggedEndedJobs,
	unloggedNotice,
	unloggedNoticeAll,
	unloggedNoticeOwners,
	type PrinterJobView
} from './status.ts';

const job = (id: string, over: Partial<PrinterJobView>): PrinterJobView => ({
	id,
	printerId: 'p',
	printerName: 'Shop printer',
	buildId: null,
	plateNumber: null,
	partSlugs: null,
	fileName: `${id}.gcode`,
	status: 'done',
	progress: 100,
	startedAt: null,
	finishedAt: null,
	runId: null,
	pendingConfirm: false,
	...over
});

describe('splitTeamJobs', () => {
	it('lists linked and running jobs, hides older unlinked ones', () => {
		const { shown, other } = splitTeamJobs([
			job('linked', { buildId: 'b', plateNumber: 2 }),
			job('running', { status: 'printing' }),
			job('paused', { status: 'paused' }),
			job('cancelled', { status: 'cancelled' }),
			job('failed', { status: 'failed' }),
			job('done', {})
		]);
		expect(shown.map((j) => j.id)).toEqual(['linked', 'running', 'paused']);
		expect(other.map((j) => j.id)).toEqual(['cancelled', 'failed', 'done']);
	});
	it('has nothing in other when every job is linked', () => {
		expect(splitTeamJobs([job('a', { buildId: 'b' })]).other).toEqual([]);
	});
});

describe('unloggedEndedJobs', () => {
	const ended = (id: string, over: Partial<PrinterJobView> = {}) =>
		job(id, { buildId: 'b1', plateNumber: 9, status: 'failed', pendingConfirm: true, ...over });

	it('finds unlogged ended jobs on the same build and plate', () => {
		const jobs = [
			ended('a'),
			ended('logged', { pendingConfirm: false, runId: 'r1' }),
			ended('dismissed', { pendingConfirm: false, runId: 'dismissed' }),
			ended('other-plate', { plateNumber: 8 }),
			ended('other-build', { buildId: 'b2' }),
			job('running', { buildId: 'b1', plateNumber: 9, status: 'printing' })
		];
		expect(unloggedEndedJobs(jobs, 'b1', 9).map((j) => j.id)).toEqual(['a']);
	});
	it('needs overlapping parts when both sides name some', () => {
		const jobs = [ended('x', { partSlugs: ['left'] }), ended('y', { partSlugs: ['right'] })];
		expect(unloggedEndedJobs(jobs, 'b1', 9, ['right']).map((j) => j.id)).toEqual(['y']);
		expect(unloggedEndedJobs(jobs, 'b1', 9).map((j) => j.id)).toEqual(['x', 'y']);
		expect(unloggedEndedJobs([ended('z')], 'b1', 9, ['left']).map((j) => j.id)).toEqual(['z']);
	});
	it('skips the job being linked', () => {
		expect(unloggedEndedJobs([ended('a')], 'b1', 9, null, 'a')).toEqual([]);
	});
	it('words the notice by how the job ended', () => {
		expect(unloggedNotice(ended('a'), '4:04 PM')).toBe(
			'Plate 9 has an unlogged failed print from 4:04 PM.'
		);
		expect(unloggedNotice(ended('a', { status: 'done' }), '')).toBe(
			'Plate 9 has an unlogged earlier print.'
		);
		expect(unloggedNotice(ended('a', { status: 'unseen' }), '4:04 PM')).toBe(
			'Plate 9 has an unlogged print whose end was not seen.'
		);
	});
});

describe('unloggedNoticeOwners', () => {
	const ended = (id: string, over: Partial<PrinterJobView> = {}) =>
		job(id, { buildId: 'b1', plateNumber: 9, status: 'failed', pendingConfirm: true, ...over });
	const running = (id: string, over: Partial<PrinterJobView> = {}) =>
		job(id, { buildId: 'b1', plateNumber: 9, status: 'printing', ...over });

	it('says it once when two linked jobs share a plate', () => {
		const jobs = [ended('e'), running('r1'), running('r2')];
		const owners = unloggedNoticeOwners([jobs[1], jobs[2]], jobs);
		expect([...owners.keys()]).toEqual(['r1']);
		expect(owners.get('r1')!.map((j) => j.id)).toEqual(['e']);
	});
	it('names every unlogged print in the one notice', () => {
		const jobs = [ended('e1'), ended('e2'), running('r1'), running('r2')];
		const owners = unloggedNoticeOwners([jobs[2], jobs[3]], jobs);
		expect(owners.size).toBe(1);
		expect(owners.get('r1')!.map((j) => j.id)).toEqual(['e1', 'e2']);
	});
	it('gives each plate its own notice', () => {
		const jobs = [
			ended('e9'),
			ended('e8', { plateNumber: 8 }),
			running('r9'),
			running('r8', { plateNumber: 8 })
		];
		const owners = unloggedNoticeOwners([jobs[2], jobs[3]], jobs);
		expect(owners.get('r9')!.map((j) => j.id)).toEqual(['e9']);
		expect(owners.get('r8')!.map((j) => j.id)).toEqual(['e8']);
	});
	it('keeps the parts rule: other parts of the plate are another notice', () => {
		const jobs = [
			ended('l', { partSlugs: ['left'] }),
			ended('r', { partSlugs: ['right'] }),
			running('rl', { partSlugs: ['left'] }),
			running('rr', { partSlugs: ['right'] })
		];
		const owners = unloggedNoticeOwners([jobs[2], jobs[3]], jobs);
		expect(owners.get('rl')!.map((j) => j.id)).toEqual(['l']);
		expect(owners.get('rr')!.map((j) => j.id)).toEqual(['r']);
	});
	it('skips unlinked jobs and a job is not its own earlier print', () => {
		const self = ended('s', { status: 'printing' });
		expect(unloggedNoticeOwners([self, job('x', { status: 'printing' })], [self]).size).toBe(0);
	});
});

describe('unloggedNoticeAll', () => {
	const ended = (id: string, over: Partial<PrinterJobView> = {}) =>
		job(id, { buildId: 'b1', plateNumber: 9, status: 'failed', pendingConfirm: true, ...over });
	it('uses the single wording for one print', () => {
		expect(unloggedNoticeAll([ended('a')], () => '4:04 PM')).toBe(
			'Plate 9 has an unlogged failed print from 4:04 PM.'
		);
	});
	it('names all prints in one sentence', () => {
		const t: Record<string, string> = { a: '4:04 PM', b: '5:10 PM' };
		expect(unloggedNoticeAll([ended('a'), ended('b', { status: 'done' })], (j) => t[j.id])).toBe(
			'Plate 9 has 2 unlogged prints: failed from 4:04 PM, earlier from 5:10 PM.'
		);
	});
});

describe('JOB_STATUS_LABEL', () => {
	it('has a capitalised maker word for every job state', () => {
		expect(JOB_STATUS_LABEL).toEqual({
			printing: 'Printing',
			paused: 'Paused',
			done: 'Finished',
			failed: 'Failed',
			cancelled: 'Cancelled',
			unseen: 'End not seen'
		});
	});
});

describe('monitoringStoppedLabel', () => {
	it('names the stored progress, rounded, when there is one', () => {
		expect(monitoringStoppedLabel(8.6)).toBe('Monitoring stopped at 9%');
		expect(monitoringStoppedLabel(0)).toBe('Monitoring stopped at 0%');
		expect(monitoringStoppedLabel(null)).toBe('Monitoring stopped');
	});
});
