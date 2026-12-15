import { redirect } from '@sveltejs/kit';
import { accountsPaused, loginErrorMessage } from '#lib/server/auth-policy.ts';
import { enabledProviderIds } from '#lib/server/config.ts';
import { getDb } from '#lib/server/db/index.ts';
import { invitedEmailHintFromRedirect } from '#lib/server/invite-email.ts';
import { safeRedirect } from '#lib/server/teams.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url, setHeaders }) => {
	// The page differs per query (error, notice) and per session: never share it.
	setHeaders({ 'cache-control': 'private, no-cache' });
	const to = safeRedirect(url.searchParams.get('redirect'));
	// A signed-in real account goes on; a demo visitor may sign in for real (that starts a fresh account).
	if (locals.user && !(locals.user as { isDemo?: boolean }).isDemo)
		redirect(303, to ?? '/workspace');
	return {
		providers: enabledProviderIds(),
		accountsPaused: await accountsPaused(getDb()),
		redirectTo: to,
		inDemo: !!locals.user,
		// A masked hint, only for someone who came from a pending invitation link (`to` already passed
		// safeRedirect); the full address never reaches the page or a URL.
		invitedEmailHint: await invitedEmailHintFromRedirect(getDb(), to),
		// Fixed texts only: the query string never reaches the page as text.
		notice:
			url.searchParams.get('notice') === 'deleted'
				? 'Your account was deleted.'
				: url.searchParams.get('notice') === 'demo-ended'
					? 'The demo was deleted.'
					: null,
		authError: loginErrorMessage(url.searchParams.get('error'))
	};
};
