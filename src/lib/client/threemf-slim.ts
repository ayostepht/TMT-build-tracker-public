/**
 * The browser side of uploading a 3MF that is bigger than the server accepts (`MAX_3MF_MB`).
 *
 * `prepareThreeMfBody` returns the file itself when it fits; otherwise it slims it on this device
 * (`threemf-slim-core.ts`, in a worker: measures the G-code, drops it and the meshes, keeps the
 * rest byte for byte) and returns the small Blob to upload. When that is not possible, or the
 * slim file is still over the limit, it throws an Error whose message is one plain sentence for
 * the maker: an upload the server would refuse is never started.
 *
 * The limit comes from the server (`maxThreeMfBytes` in the root layout data) through
 * `setThreeMfLimit`; unknown (null) means "do not pre-check, let the server decide".
 */
import type { SlimWorkerIn, SlimWorkerOut } from './threemf-slim.worker.ts';
import type { SlimResult } from './threemf-slim-core.ts';

let limit: number | null = null;
/** Called once by the root layout with the server's limit in bytes. */
export function setThreeMfLimit(bytes: number | null | undefined) {
	limit = typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0 ? bytes : null;
}
export const threeMfLimit = () => limit;

const mb = (bytes: number) => Math.max(1, Math.round(bytes / 1048576));

/** What to do when a file cannot be sent: the one fix that always works. */
const ADVICE =
	'Upload the project saved without G-code instead: plate times and grams stay exact, only the per-part split is estimated.';

/** The slim file (or the file itself) is still over the limit. */
export const tooLargeMessage = (name: string, size: number, max: number) =>
	`${name} is ${mb(size)} MB, over the ${mb(max)} MB this site accepts, even with the G-code left out. ${ADVICE}`;

/** The browser could not slim the file. `why` is a short phrase like "it is a zip64 file". */
export const cannotSlimMessage = (name: string, size: number, max: number, why: string) =>
	`${name} is ${mb(size)} MB, over the ${mb(max)} MB this site accepts, and your browser could not shrink it (${why}). ${ADVICE}`;

/** Whether this browser can run the slimmer at all. */
export function canSlimHere(): boolean {
	return (
		typeof Worker === 'function' &&
		typeof DecompressionStream === 'function' &&
		typeof Blob === 'function'
	);
}

export interface PrepareOptions {
	/** Scan the G-code for per-object numbers (default); off when only plate totals are needed. */
	measure?: boolean;
	/** 0..1 while the file is read on this device. */
	onReading?: (fraction: number) => void;
}

function runWorker(
	file: Blob,
	measure: boolean,
	onReading?: (f: number) => void
): Promise<SlimResult> {
	return new Promise((resolve, reject) => {
		let worker: Worker;
		try {
			worker = new Worker(new URL('./threemf-slim.worker.ts', import.meta.url), {
				type: 'module'
			});
		} catch {
			reject(new Error('this browser could not start its background reader'));
			return;
		}
		const done = (fn: () => void) => {
			worker.terminate();
			fn();
		};
		worker.onmessage = (e: MessageEvent<SlimWorkerOut>) => {
			const m = e.data;
			if (m.type === 'progress') onReading?.(m.fraction);
			else if (m.type === 'done') done(() => resolve(m.result));
			else done(() => reject(new Error(m.known ? m.message : 'the reader stopped unexpectedly')));
		};
		worker.onerror = () => done(() => reject(new Error('its background reader failed to run')));
		worker.onmessageerror = () => done(() => reject(new Error('its background reader failed')));
		const msg: SlimWorkerIn = { file, measure };
		worker.postMessage(msg);
	});
}

/**
 * The body to POST for `file`: the file when it is within the limit (or the limit is unknown),
 * else the slimmed Blob. Throws an Error with a sentence for the maker when neither works.
 */
export async function prepareThreeMfBody(
	file: File,
	opts: PrepareOptions = {},
	/** Test seam: the slimmer. */
	run: typeof runWorker = runWorker
): Promise<Blob> {
	const max = limit;
	if (max === null || file.size <= max) return file;
	if (!canSlimHere())
		throw new Error(cannotSlimMessage(file.name, file.size, max, 'it lacks a feature this needs'));
	let res: SlimResult;
	try {
		res = await run(file, opts.measure !== false, opts.onReading);
	} catch (e) {
		const why = e instanceof Error && e.message ? e.message : 'it could not be read';
		throw new Error(cannotSlimMessage(file.name, file.size, max, why), { cause: e });
	}
	if (res.blob.size > max) throw new Error(tooLargeMessage(file.name, file.size, max));
	return res.blob;
}
