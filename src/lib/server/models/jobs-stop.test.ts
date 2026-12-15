import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { type Db } from '../db';
import { createTestDb } from '../db/testing';
import { templateModelJobs, templateModels, templates } from '../db/schema';
import { templateSeeds } from '../seed';
import { seedTemplates } from '../seed/run';
import {
	createJob,
	failStaleModelJobs,
	getJob,
	kickQueue,
	resetModelQueueStopForTests,
	runQueue,
	setConverter,
	stopModelQueue,
	type Converter
} from './jobs';
import type { ConvertResult } from './convert';

let db: Db;
let tid: string;
let dir: string;

const result: ConvertResult = {
	version: 'abc123',
	size: 1,
	slugs: ['seat-center'],
	triangles: 1,
	ms: 1,
	report: [{ file: 'a.step', slug: 'seat-center', status: 'ok' }]
};
const zip = (name: string) => {
	const p = join(dir, name);
	writeFileSync(p, 'PK');
	return p;
};
const add = (templateId: string, name: string) =>
	createJob(db, { templateId, inputPath: zip(name), userId: null, fileName: name });

/** A converter that stays pending until the test settles it or the stop signal fires. */
function hanging() {
	const h = {
		started: Promise.withResolvers<void>(),
		killed: false,
		calls: 0,
		resolve: undefined as unknown as (r: ConvertResult) => void,
		reject: undefined as unknown as (e: Error) => void
	};
	const fn: Converter = (_zip, _t, onProgress, signal) => {
		h.calls++;
		h.started.resolve();
		onProgress(40, 'Converting');
		return new Promise<ConvertResult>((res, rej) => {
			h.resolve = res;
			h.reject = rej;
			signal?.addEventListener('abort', () => {
				h.killed = true;
				rej(new Error('killed'));
			});
		});
	};
	return { h, fn };
}

beforeEach(async () => {
	db = await createTestDb();
	await seedTemplates(db, templateSeeds);
	tid = (await db.select().from(templates))[0]!.id;
	dir = mkdtempSync(join(tmpdir(), 'tmt-jobs-stop-'));
	resetModelQueueStopForTests();
});
afterEach(() => {
	setConverter(null);
	resetModelQueueStopForTests();
	vi.restoreAllMocks();
});

describe('stopModelQueue', () => {
	it('kills the running conversion and leaves the job as the next start would', async () => {
		const { h, fn } = hanging();
		setConverter(fn);
		const job = await add(tid, 'a.zip');
		const drain = runQueue(db);
		await h.started.promise;
		expect((await getJob(db, tid, job.id))!.status).toBe('running');

		await stopModelQueue(db);
		expect(h.killed).toBe(true);
		const j = (await getJob(db, tid, job.id))!;
		expect(j.status).toBe('failed');
		expect(j.message).toBe('Interrupted by a server restart');
		expect(j.finishedAt).toBeTruthy();
		expect(existsSync(job.inputPath)).toBe(false);

		await drain;
		expect((await getJob(db, tid, job.id))!.message).toBe('Interrupted by a server restart');
		// Nothing left for the next start to repair.
		expect(await failStaleModelJobs(db)).toBe(0);
	});

	it('takes no further job and leaves queued ones queued', async () => {
		const { h, fn } = hanging();
		setConverter(fn);
		const [base] = await db.select().from(templates);
		const [other] = await db
			.insert(templates)
			.values({ ...base!, id: 'other-kit', slug: 'other-kit' })
			.returning();
		const a = await add(tid, 'a.zip');
		const b = await add(other!.id, 'b.zip');
		// Same-instant inserts may tie on createdAt: make `a` the oldest so the order is fixed.
		await db
			.update(templateModelJobs)
			.set({ createdAt: new Date(Date.now() - 60_000) })
			.where(eq(templateModelJobs.id, a.id));
		const drain = runQueue(db);
		await h.started.promise;
		await stopModelQueue(db);
		await drain;
		expect(h.calls).toBe(1);
		expect((await getJob(db, other!.id, b.id))!.status).toBe('queued');
		expect(existsSync(b.inputPath)).toBe(true);
		expect((await getJob(db, tid, a.id))!.status).toBe('failed');
		kickQueue(db);
		await Promise.resolve();
		expect(h.calls).toBe(1);
	});

	it('writes nothing when the converter settles after the stop', async () => {
		const { h, fn } = hanging();
		setConverter(fn);
		const job = await add(tid, 'a.zip');
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		const drain = runQueue(db);
		await h.started.promise;
		await stopModelQueue(db);
		const before = (await getJob(db, tid, job.id))!;
		// The late resolve (a result that raced the kill) and the late reject must both be ignored.
		h.resolve(result);
		h.reject(new Error('late'));
		await expect(drain).resolves.toBeUndefined();
		expect(await getJob(db, tid, job.id)).toEqual(before);
		expect(await db.select().from(templateModels)).toHaveLength(0);
		expect(errors).not.toHaveBeenCalled();
	});

	it('does not touch the database after the stop settled', async () => {
		const { h, fn } = hanging();
		setConverter(fn);
		await add(tid, 'a.zip');
		const drain = runQueue(db);
		await h.started.promise;
		await stopModelQueue(db);
		const update = vi.spyOn(db, 'update');
		const transaction = vi.spyOn(db, 'transaction');
		const select = vi.spyOn(db, 'select');
		h.resolve(result);
		await drain;
		expect(update).not.toHaveBeenCalled();
		expect(transaction).not.toHaveBeenCalled();
		expect(select).not.toHaveBeenCalled();
	});

	it('is a no-op without a running job, and idempotent', async () => {
		await expect(stopModelQueue(db)).resolves.toBeUndefined();
		await expect(stopModelQueue(db)).resolves.toBeUndefined();
		const queued = await add(tid, 'q.zip');
		expect((await getJob(db, tid, queued.id))!.status).toBe('queued');
	});

	it('does not overwrite a job that already finished', async () => {
		setConverter(async () => result);
		const job = await add(tid, 'd.zip');
		await runQueue(db);
		await stopModelQueue(db);
		expect((await getJob(db, tid, job.id))!.status).toBe('done');
	});

	it('does not fail the stop when the write fails, and still removes the upload', async () => {
		const { h, fn } = hanging();
		setConverter(fn);
		const job = await add(tid, 'a.zip');
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		const drain = runQueue(db);
		await h.started.promise;
		vi.spyOn(db, 'update').mockImplementation(() => {
			throw new Error('pool closed');
		});
		await expect(stopModelQueue(db)).resolves.toBeUndefined();
		expect(errors).toHaveBeenCalledTimes(1);
		expect(existsSync(job.inputPath)).toBe(false);
		await drain;
	});

	it('takes no job once stopped, even if the stop came first', async () => {
		const { h, fn } = hanging();
		setConverter(fn);
		const job = await add(tid, 'a.zip');
		await stopModelQueue(db);
		await runQueue(db);
		expect(h.calls).toBe(0);
		expect((await getJob(db, tid, job.id))!.status).toBe('queued');
	});
});
