import { describe, expect, it } from 'vitest';
import { teamMessage } from './team-wording.ts';

describe('teamMessage', () => {
	it('maps the known Better Auth errors', () => {
		expect(teamMessage('User is already a member of this organization')).toBe(
			'That person is already on this team.'
		);
		expect(teamMessage('You cannot leave the organization without an owner')).toBe(
			'A team needs at least one owner. Make someone else an owner first.'
		);
	});
	it('never lets the word organization through', () => {
		expect(teamMessage('Something about the Organization went wrong')).toBe(
			'Something about the Team went wrong'
		);
		expect(teamMessage('No organizations here')).not.toMatch(/organization/i);
	});
	it('falls back when empty', () => {
		expect(teamMessage('', 'Nope')).toBe('Nope');
	});
});
