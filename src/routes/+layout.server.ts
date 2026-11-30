import { analyticsForRequest } from '#lib/server/analytics.ts';
import { enabledProviderIds, maxThreeMfBytes } from '#lib/server/config.ts';
import type { LayoutServerLoad } from './$types';

/**
 * Tells the browser which cookieless analytics provider to load, if any (see `analytics.ts`),
 * which sign-in providers are enabled so page text names only those, and the largest 3MF the
 * server takes. Public values only.
 * Analytics is null when it is off or the visitor sends DNT / Sec-GPC.
 */
export const load: LayoutServerLoad = ({ request }) => ({
	analytics: analyticsForRequest(request.headers),
	signInProviders: enabledProviderIds(),
	// Lets the browser slim a sliced 3MF that is over the server's limit before uploading it.
	maxThreeMfBytes: maxThreeMfBytes()
});
