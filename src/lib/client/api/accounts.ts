import { call } from './core.ts';

export interface FoundAccount {
	id: string;
	name: string;
	email: string;
	isAdmin: boolean;
	canGrant: boolean;
}

/** Site admins only: accounts matching `q` (name or email), for the hand-over picker. */
export const searchAccounts = async (q: string) =>
	(await call<{ users?: FoundAccount[] }>('GET', `/api/account/users?q=${encodeURIComponent(q)}`))
		.users ?? [];
