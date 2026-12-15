import { and, eq, gt } from 'drizzle-orm';
import { first, type Db } from './db';
import { invitation } from './db/schema';

/**
 * Invitation ids are made by Better Auth's `generateId`: 32 random characters from a-z, A-Z and
 * 0-9 (about 190 bits). Anything outside this charset (control characters, a NUL, other symbols) is
 * never a real id, so it never reaches the database; the length cap is generous.
 */
const INVITE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The invitation id inside a validated redirect value (`/invite/<encoded id>`, as the invite
 * page builds it), or null for any other target. Pass it the result of `safeRedirect`, never a
 * raw query value.
 */
export function inviteIdFromRedirect(redirectTo: string | null | undefined): string | null {
	const m = /^\/invite\/([^/?#]+)\/?$/.exec(redirectTo ?? '');
	if (!m) return null;
	try {
		const id = decodeURIComponent(m[1]);
		return INVITE_ID.test(id) ? id : null;
	} catch {
		return null;
	}
}

const DOTS = '•••';

/**
 * A hint at an email address that does not give it away: the first character of the local part,
 * three dots (always three, whatever the length), then the full domain. A one-character local part
 * shows only the dots and the domain. Anything that is not `local@domain` gives the dots alone.
 * Counts code points, not UTF-16 units.
 */
export function maskEmail(address: string | null | undefined): string {
	const s = (address ?? '').trim();
	const at = s.lastIndexOf('@');
	if (at < 1 || at === s.length - 1) return DOTS;
	const local = s.slice(0, at);
	const domain = s.slice(at + 1);
	if (/\s/.test(domain) || local.includes('@')) return DOTS;
	const chars = Array.from(local);
	return `${chars.length > 1 ? chars[0] : ''}${DOTS}@${domain}`;
}

/** The masked form for display, or null when the address is malformed (dots alone say nothing). */
export function emailHint(address: string | null | undefined): string | null {
	const masked = maskEmail(address);
	return masked.includes('@') ? masked : null;
}

/**
 * A masked hint of the address a pending, unexpired invitation was sent to, for the sign-in page
 * of someone who followed that invitation link. The full address is never returned from here.
 * Any other id (unknown, accepted, declined, canceled, expired) gives null, so nothing is
 * revealed about it.
 */
export async function invitedEmailHintFromRedirect(
	db: Db,
	redirectTo: string | null | undefined,
	now = new Date()
): Promise<string | null> {
	const id = inviteIdFromRedirect(redirectTo);
	if (!id) return null;
	try {
		const row = await first(
			db
				.select({ email: invitation.email })
				.from(invitation)
				.where(
					and(
						eq(invitation.id, id),
						eq(invitation.status, 'pending'),
						gt(invitation.expiresAt, now)
					)
				)
		);
		return row ? emailHint(row.email) : null;
	} catch {
		// A hint is a convenience: a failed lookup must never break the sign-in page.
		return null;
	}
}
