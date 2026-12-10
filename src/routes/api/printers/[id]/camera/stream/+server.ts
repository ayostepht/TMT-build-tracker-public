import { json } from '@sveltejs/kit';
import { requireUserId } from '#lib/server/api.ts';
import { onShutdown } from '#lib/server/shutdown.ts';
import { getDb } from '#lib/server/db/index.ts';
import { CameraError, streamResponse } from '#lib/server/printers/camera.ts';
import {
	cameraFail,
	printerForMember,
	sessionFor,
	sourceFor
} from '#lib/server/printers/camera-access.ts';
import type { RequestHandler } from './$types';

/** MJPEG (multipart/x-mixed-replace) passthrough of the shared camera connection (members). */
export const GET: RequestHandler = async (event) => {
	try {
		const db = getDb();
		const { row } = await printerForMember(db, event.params.id, requireUserId(event));
		if (!(await sourceFor(db, row.id))) return json({ error: 'No camera' }, { status: 404 });
		const session = await sessionFor(db, row.id);
		// Hold the connection while we confirm the camera answers, so a dead camera is a clean 502.
		const release = session.retain();
		// The wait also ends when the browser leaves or the server shuts down (not held up 10 s).
		const gone = new AbortController();
		const onGone = () => gone.abort(new CameraError('Shutting down'));
		event.request.signal.addEventListener('abort', onGone, { once: true });
		const offShutdown = onShutdown(onGone);
		try {
			await session.frame(3000, 10_000, gone.signal);
		} catch (e) {
			release();
			if (gone.signal.aborted && !event.request.signal.aborted)
				return json({ error: 'Shutting down' }, { status: 503 });
			throw e;
		} finally {
			event.request.signal.removeEventListener('abort', onGone);
			offShutdown();
		}
		const res = streamResponse(session, event.request.signal);
		release(); // the response holds its own watch now
		return res;
	} catch (e) {
		return cameraFail(e);
	}
};
