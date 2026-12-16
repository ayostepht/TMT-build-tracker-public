import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from './db';
import { createTestDb, dropTestDb } from './db/testing';
import { invitation, organization, user } from './db/schema';
import { safeRedirect } from './teams';
import {
	emailHint,
	inviteIdFromRedirect,
	invitedEmailHintFromRedirect,
	maskEmail
} from './invite-email';

describe('inviteIdFromRedirect', () => {
	it('reads the id from the invite page path', () => {
		expect(inviteIdFromRedirect('/invite/abc123')).toBe('abc123');
		expect(inviteIdFromRedirect('/invite/Ab09_-')).toBe('Ab09_-');
		expect(inviteIdFromRedirect(`/invite/${'a'.repeat(32)}`)).toBe('a'.repeat(32));
	});
	it('ignores anything else', () => {
		for (const v of [
			null,
			undefined,
			'',
			'/',
			'/builds/x',
			'/invite/',
			'/invite/a/b',
			'/invite/%E0%A4%A',
			'/invite/%00',
			'/invite/%0a',
			'/invite/ab%00cd',
			'/invite/a%20b',
			'/invite/a.b',
			'/invite/%C3%A9',
			`/invite/${'a'.repeat(65)}`
		])
			expect(inviteIdFromRedirect(v)).toBeNull();
	});
});

describe('maskEmail', () => {
	it('keeps the first character, three dots and the domain', () => {
		expect(maskEmail('sam@example.com')).toBe('s•••@example.com');
		expect(maskEmail('sa@example.com')).toBe('s•••@example.com');
		expect(maskEmail('dana.smith@example.com')).toBe('d•••@example.com');
	});
	it('shows only the dots for a one-character local part', () => {
		expect(maskEmail('s@example.com')).toBe('•••@example.com');
	});
	it('uses the same three dots for a long local part', () => {
		expect(maskEmail('samantha.longname.example@example.com')).toBe('s•••@example.com');
	});
	it('handles plus-addresses, subdomains and uppercase', () => {
		expect(maskEmail('s+tag@x.org')).toBe('s•••@x.org');
		expect(maskEmail('sam@mail.team.example.org')).toBe('s•••@mail.team.example.org');
		expect(maskEmail('SAM@Example.COM')).toBe('S•••@Example.COM');
	});
	it('counts code points, so an astral character is one character', () => {
		expect(maskEmail('\u{1F600}@x.org')).toBe('•••@x.org');
		expect(maskEmail('\u{1F600}a@x.org')).toBe('\u{1F600}•••@x.org');
	});
	it('gives dots only for malformed input, without throwing', () => {
		for (const v of ['no-at-sign', '', '@x.org', 'sam@', null, undefined, 'a@b@c'])
			expect(maskEmail(v)).toBe('•••');
	});
});

describe('emailHint', () => {
	it('gives nothing for malformed input and the masked form otherwise', () => {
		expect(emailHint('nonsense')).toBeNull();
		expect(emailHint('')).toBeNull();
		expect(emailHint('sam@example.com')).toBe('s•••@example.com');
	});
});

describe('invitedEmailHintFromRedirect', () => {
	let db: Db;
	const now = new Date('2026-01-10T00:00:00Z');
	beforeEach(async () => {
		db = await createTestDb();
		await db.insert(user).values({
			id: 'u1',
			name: 'U',
			email: 'u1@example.test',
			emailVerified: true,
			createdAt: now,
			updatedAt: now
		});
		await db.insert(organization).values({ id: 'o1', name: 'Team', slug: 'team', createdAt: now });
		const add = (id: string, status: string, expiresAt: Date) =>
			db.insert(invitation).values({
				id,
				organizationId: 'o1',
				email: `${id}@example.test`,
				role: 'editor',
				status,
				expiresAt,
				inviterId: 'u1'
			});
		await add('ok', 'pending', new Date('2026-01-20T00:00:00Z'));
		await add('old', 'pending', new Date('2026-01-01T00:00:00Z'));
		await add('used', 'accepted', new Date('2026-01-20T00:00:00Z'));
		await add('nope2', 'rejected', new Date('2026-01-20T00:00:00Z'));
		await add('gone', 'canceled', new Date('2026-01-20T00:00:00Z'));
	});
	afterEach(() => dropTestDb(db));

	it('gives the masked address of a pending, unexpired invitation only', async () => {
		const hint = await invitedEmailHintFromRedirect(db, '/invite/ok', now);
		expect(hint).toBe('o•••@example.test');
		expect(hint).not.toContain('ok@');
	});
	it('gives nothing for expired, accepted, declined, canceled, unknown or non-invite targets', async () => {
		for (const to of [
			'/invite/old',
			'/invite/used',
			'/invite/nope2',
			'/invite/gone',
			'/invite/nope',
			'/builds/ok',
			'/invite/%00',
			'/invite/%0a',
			`/invite/${'a'.repeat(5000)}`,
			'/invite/a%20b',
			null
		])
			expect(await invitedEmailHintFromRedirect(db, to, now)).toBeNull();
	});
	it('never throws on malformed escapes or an encoded NUL, as /login and /signup call it', async () => {
		for (const raw of [
			'/invite/%E0%A4%A',
			'/invite/%',
			'/invite/%00',
			'/invite/ok%00',
			'/invite/%zz',
			'/invite/%C0%AE'
		]) {
			const to = safeRedirect(raw);
			await expect(invitedEmailHintFromRedirect(db, to, now)).resolves.toBeNull();
		}
		// And the query-string decoding the pages start from.
		for (const q of ['%E0%A4%A', '%00', '%', '/invite/%00', '/invite/%E0%A4%A'])
			await expect(
				invitedEmailHintFromRedirect(
					db,
					safeRedirect(new URL(`http://x/login?redirect=${q}`).searchParams.get('redirect')),
					now
				)
			).resolves.toBeNull();
	});
});
