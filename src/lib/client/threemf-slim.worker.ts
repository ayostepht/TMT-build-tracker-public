/**
 * Web Worker around `slimThreeMf` so reading a 1 GB sliced project never blocks the page.
 * One job per worker: the page posts `{ file, measure }`, gets `progress` messages, then `done`
 * (the slim Blob, which references slices of the original file) or `error`.
 */
import { SlimError, slimThreeMf, type SlimResult } from './threemf-slim-core.ts';

export type SlimWorkerIn = { file: Blob; measure: boolean };
export type SlimWorkerOut =
	| { type: 'progress'; fraction: number }
	| { type: 'done'; result: SlimResult }
	| { type: 'error'; message: string; known: boolean };

const post = (m: SlimWorkerOut) => (self as unknown as Worker).postMessage(m);

self.onmessage = async (e: MessageEvent<SlimWorkerIn>) => {
	let last = -1;
	try {
		const result = await slimThreeMf(e.data.file, {
			measure: e.data.measure,
			onProgress: (fraction) => {
				const pct = Math.floor(fraction * 200); // at most 200 messages
				if (pct === last) return;
				last = pct;
				post({ type: 'progress', fraction });
			}
		});
		post({ type: 'done', result });
	} catch (err) {
		post({
			type: 'error',
			message: err instanceof Error ? err.message : String(err),
			known: err instanceof SlimError
		});
	}
};
