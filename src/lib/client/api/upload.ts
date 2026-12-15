/** Upload a raw file as the request body with upload progress (fetch cannot report it). */
export const uploadFile = <T>(
	url: string,
	file: File,
	contentType: string,
	onProgress?: (fraction: number) => void,
	answer?: { answerMs: number; answerMessage: string }
) =>
	sendRaw<T>({
		url,
		body: file,
		contentType,
		onProgress,
		...answer,
		tooLarge: 'The file is too large for the server (see BODY_SIZE_LIMIT in the README)'
	});

/** No byte sent for this long: the upload is cancelled with a message (a refused body can leave the browser stuck). */
export const UPLOAD_STALL_MS = 90_000;
/** After the last byte went out, the server may scan G-code for minutes; give up after this. */
export const UPLOAD_ANSWER_MS = 6 * 60_000;
/** The print-geometry import runs inside the request (a large kit takes many minutes), so it may answer late. */
export const GEOMETRY_IMPORT_ANSWER_MS = 30 * 60_000;

// Not via call(): fetch has no upload progress, so this uses XMLHttpRequest; it also does not clear private caches on a 401.
/**
 * POST a raw body with progress. Never hangs silently: no progress for `UPLOAD_STALL_MS`, no answer
 * for `UPLOAD_ANSWER_MS` after the last byte, a network error, an abort or a timeout each reject with
 * a sentence. The server's own message is used for any error response.
 */
export function sendRaw<T>(o: {
	url: string;
	body: Blob;
	contentType: string;
	onProgress?: (fraction: number) => void;
	/** Message for a 413 without a server message. */
	tooLarge: string;
	stallMs?: number;
	answerMs?: number;
	/** Sentence for the answer timeout; defaults to the generic one. */
	answerMessage?: string;
}): Promise<T> {
	const stallMs = o.stallMs ?? UPLOAD_STALL_MS;
	const answerMs = o.answerMs ?? UPLOAD_ANSWER_MS;
	return new Promise<T>((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		let timer: ReturnType<typeof setTimeout> | undefined;
		let over = false;
		const finish = (fn: () => void) => {
			if (over) return;
			over = true;
			clearTimeout(timer);
			fn();
		};
		const arm = (ms: number, msg: string) => {
			clearTimeout(timer);
			timer = setTimeout(() => {
				finish(() => reject(new Error(msg)));
				try {
					xhr.abort();
				} catch {
					/* already done */
				}
			}, ms);
		};
		const armStall = () =>
			arm(
				stallMs,
				`The upload stopped moving: no data went out for ${Math.round(stallMs / 1000)} seconds, so it was cancelled. Check the connection and try again.`
			);
		xhr.open('POST', o.url);
		xhr.setRequestHeader('content-type', o.contentType);
		xhr.upload.onprogress = (e) => {
			armStall();
			if (e.lengthComputable) o.onProgress?.(e.loaded / e.total);
		};
		xhr.upload.onload = () =>
			arm(
				answerMs,
				o.answerMessage ?? 'The server took too long to answer. Try again in a few minutes.'
			);
		xhr.onerror = () =>
			finish(() => reject(new Error('Upload failed. Check the connection and try again.')));
		xhr.onabort = () => finish(() => reject(new Error('The upload was cancelled.')));
		xhr.ontimeout = () =>
			finish(() => reject(new Error('The upload timed out. Check the connection and try again.')));
		xhr.onload = () =>
			finish(() => {
				let data: { error?: string } & Record<string, unknown> = {};
				try {
					data = JSON.parse(xhr.responseText);
				} catch {
					/* non-JSON body, e.g. a proxy error page */
				}
				if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
				else
					reject(
						new Error(
							data.error ?? (xhr.status === 413 ? o.tooLarge : `Upload failed (${xhr.status})`)
						)
					);
			});
		armStall();
		xhr.send(o.body);
	});
}
