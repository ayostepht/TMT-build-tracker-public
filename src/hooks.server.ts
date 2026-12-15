import { building } from '$app/env';
import type { Handle, ServerInit } from '@sveltejs/kit/hooks';
import type { RequestEvent } from '@sveltejs/kit';
import { getAuth } from '#lib/server/auth-instance.ts';
import { startup } from '#lib/server/startup.ts';
import { getSupervisor } from '#lib/server/printers/supervisor.ts';
import { closeDb, getDb, warmPool } from '#lib/server/db/index.ts';
import { startSparePool, stopSparePool } from '#lib/server/demo/spares.ts';
import { stopModelQueue } from '#lib/server/models/jobs.ts';
import { installShutdown, trackRequest } from '#lib/server/shutdown.ts';
import { compressResponse } from '#lib/server/compress.ts';
import {
	authRequestHeaders,
	shouldWarnUndeclaredProxy,
	UNDECLARED_PROXY_WARNING
} from '#lib/server/client-ip.ts';
import {
	bodyLimitWarning,
	bootProblems,
	trustedProxy,
	turnstileConfig,
	turnstileProblems
} from '#lib/server/config.ts';
import {
	bodyCapFor,
	declaredTooLarge,
	limitRequest,
	tooLargeResponse
} from '#lib/server/body-limits.ts';
import { withTurnstile, type PageCspSources } from '#lib/server/turnstile.ts';
import { analyticsConfig, analyticsCspSources, analyticsProblems } from '#lib/server/analytics.ts';
import { securityHeaders, withHeaders } from '#lib/server/security-headers.ts';
import { writeRateResponse } from '#lib/server/write-rate.ts';

export const init: ServerInit = async () => {
	if (building) return;
	// Fail at boot, not with a 500 on every request: a container with a bad secret or an
	// unsafe public-mode setup must not look healthy. Messages never contain the secret.
	const problems = bootProblems();
	if (problems.length) {
		console.error('[tmt] Refusing to start: configuration problems');
		for (const p of problems) console.error(`[tmt]   - ${p}`);
		process.exit(1);
	}
	for (const p of analyticsProblems()) console.warn(`[tmt] ${p}`);
	for (const p of turnstileProblems()) console.warn(`[tmt] ${p}`);
	const warning = bodyLimitWarning();
	if (warning) console.warn(`[tmt] ${warning}`);
	await startup();
	// Open a few database connections before the first visitor needs them (not awaited).
	warmPool();
	// Keep a few ready-made demos in reserve (background; off with DEMO_SPARES=0).
	startSparePool(getDb());
	// SIGTERM/SIGINT: end event and camera streams, stop printers and the demo pool, and, once
	// adapter-node reports the HTTP server closed, end the database pool and exit (hard exit at 8 s).
	installShutdown({
		stopBackground: () => {
			getSupervisor()?.stop();
			void stopSparePool();
			// Writes the running conversion's failed state; the shutdown awaits it before the pool closes.
			return stopModelQueue(getDb());
		},
		closeDb: () => closeDb()
	});
};

let lastClientIpWarning = 0;
let proxyHintLogged = false;

/**
 * Better Auth rate-limits per client IP from X-Forwarded-For; see `authRequestHeaders`.
 * Null means no trustworthy client address (proxy header missing, depth too large): the
 * auth request is refused instead of falling back to anything the client sent.
 */
function withClientIp(event: RequestEvent): Request | null {
	const headers = authRequestHeaders(event.request.headers, () => event.getClientAddress());
	if (!headers) return null;
	return new Request(event.request, { headers });
}

/** Runs the app: body cap, sign-in routing, session, page rendering and gzip. Headers are added by `handle`. */
const handleRequest: Handle = async ({ event, resolve }) => {
	// Cap the body before anything reads it. A declared length over the cap is refused outright;
	// otherwise the stream is wrapped so a chunked or lying client errors at the cap.
	const { cap } = bodyCapFor(event.request.method, event.url.pathname);
	const isApi = event.url.pathname.startsWith('/api/');
	if (event.request.body) {
		if (declaredTooLarge(event.request.headers, cap)) return tooLargeResponse(cap, isApi, true);
		const limited = limitRequest(event.request, cap);
		// `request` is typed read-only, but it is a plain property of the event object SvelteKit passes on.
		(event as { request: Request }).request = limited.request;
		const res = await handleLimited(event, resolve);
		// A handler that did not turn the stream error into a 413 (a form action: SvelteKit answers 500) still refuses.
		if (limited.exceeded() && res.status !== 413) return tooLargeResponse(cap, isApi, false);
		return res;
	}
	return handleLimited(event, resolve);
};

const handleLimited = async (
	event: RequestEvent,
	resolve: Parameters<Handle>[0]['resolve']
): Promise<Response> => {
	const auth = getAuth();
	if (shouldWarnUndeclaredProxy(event.request.headers, trustedProxy() !== null, proxyHintLogged)) {
		proxyHintLogged = true;
		console.warn(UNDECLARED_PROXY_WARNING);
	}
	if (event.url.pathname.startsWith('/api/auth/')) {
		const request = withClientIp(event);
		if (!request) {
			// Once a minute is enough to notice a misconfigured proxy; nothing client-controlled is logged.
			if (Date.now() - lastClientIpWarning > 60_000) {
				lastClientIpWarning = Date.now();
				console.error(
					'[tmt] auth request refused: no client address (check ADDRESS_HEADER / XFF_DEPTH and that the proxy sets the header)'
				);
			}
			return new Response('Bad request', { status: 400 });
		}
		return auth.handler(request);
	}

	const session = await auth.api.getSession({ headers: event.request.headers });
	event.locals.session = session?.session ?? null;
	event.locals.user = session?.user ?? null;
	const limited = await writeRateResponse(
		event.locals.user,
		event.request.method,
		event.url.pathname,
		undefined,
		undefined,
		event.request.headers,
		event.url.host
	);
	if (limited) return limited;
	return compressResponse(event.request, await resolve(event));
};

// Read once: the environment does not change while the server runs.
const analyticsSources = analyticsCspSources(analyticsConfig());

const turnstileOn = turnstileConfig() !== null;

/** Extra exact origins for the page CSP: analytics everywhere, Turnstile on the demo page only. */
function pageCspSources(pathname: string) {
	const sources: PageCspSources =
		turnstileOn && pathname === '/demo' ? withTurnstile(analyticsSources) : analyticsSources;
	return sources.scriptSrc.length || sources.frameSrc?.length ? sources : undefined;
}

export const handle: Handle = async (input) => {
	if (building) return input.resolve(input.event);
	// Counted until the Response is ready, so shutdown waits for it before closing the database.
	const done = trackRequest();
	let res: Response;
	try {
		res = await handleRequest(input);
	} finally {
		done();
	}
	return withHeaders(
		res,
		securityHeaders({
			pathname: input.event.url.pathname,
			// proxy-origin.mjs makes the URL's scheme the PUBLIC_URL scheme or the proxy's X-Forwarded-Proto.
			https: input.event.url.protocol === 'https:',
			contentType: res.headers.get('content-type'),
			hasCsp: res.headers.has('content-security-policy'),
			existingCsp: res.headers.get('content-security-policy'),
			extraSources: pageCspSources(input.event.url.pathname)
		})
	);
};
