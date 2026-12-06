/**
 * Changing a saved printer's connection type: the printer row (name, history, plate links) stays,
 * the old connection is dropped except the stored link's origin between two link types.
 * Database only: no socket, no DNS, nothing leaves the machine. The links are made up.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../access';
import { type Db } from '../db';
import { createTestDb } from '../db/testing';
import { member, organization, printers, user } from '../db/schema';
import { QuotaError } from '../quota';
import { decryptSecrets } from './secrets';
import {
	carriedLink,
	configFromInput,
	connectionTypeChanged,
	createPrinter,
	getPrinter,
	toPublic,
	updatePrinter
} from './store';

const L1 = 'https://shared-testtoken12345678.octoeverywhere.com';
const L2 = 'https://shared-othertoken87654321.octoeverywhere.com';

let db: Db;
vi.mock('#lib/server/db/index.ts', async (orig) => ({
	...(await orig<typeof import('#lib/server/db/index.ts')>()),
	getDb: () => db
}));
vi.mock('#lib/server/api.ts', async (orig) => ({
	...(await orig<typeof import('#lib/server/api.ts')>()),
	requireUserId: (e: { locals: { user?: { id: string } } }) => e.locals.user!.id
}));
const { PATCH } = await import('../../../routes/api/printers/[id]/+server.ts');

async function seed() {
	db = await createTestDb();
	for (const id of ['u1', 'u2'])
		await db.insert(user).values({ id, name: id, email: `${id}@example.test` });
	for (const id of ['o', 'other'])
		await db.insert(organization).values({ id, name: id, slug: id, createdAt: new Date() });
	await db
		.insert(member)
		.values({ id: 'm1', organizationId: 'o', userId: 'u1', role: 'editor', createdAt: new Date() });
	const elegoo = await createPrinter(db, 'o', 'u1', {
		name: 'Shop Elegoo',
		kind: 'elegoo-sdcp',
		catalogId: 'elegoo-centauri-carbon',
		secrets: { shareLink: L1, mainboardId: 'MB1' }
	});
	const octo = await createPrinter(db, 'o', 'u1', {
		name: 'Octo',
		kind: 'octoprint',
		secrets: { shareLink: L1, apiKey: 'OCTOKEY' }
	});
	const manual = await createPrinter(db, 'o', 'u1', { name: 'Bench', kind: 'manual' });
	// What the old connection last reported.
	for (const p of [elegoo, octo])
		await db
			.update(printers)
			.set({ lastStatus: { state: 'printing', progress: 40 }, lastSeenAt: new Date() })
			.where(eq(printers.id, p.id));
	return { elegoo, octo, manual };
}

beforeEach(async () => {
	vi.unstubAllEnvs();
});
afterEach(() => vi.unstubAllEnvs());

describe('helpers', () => {
	it('a type change is a change of kind only', () => {
		expect(connectionTypeChanged({ kind: 'elegoo-sdcp' }, 'moonraker')).toBe(true);
		expect(connectionTypeChanged({ kind: 'moonraker' }, 'moonraker')).toBe(false);
		expect(connectionTypeChanged({ kind: 'moonraker' }, 'manual')).toBe(true);
	});

	it('carriedLink: only the link origin, only between link kinds, a typed link wins', () => {
		const stored = {
			kind: 'octoprint' as const,
			secrets: { shareLink: `${L1}/`, apiKey: 'K' }
		};
		expect(carriedLink(stored, 'moonraker', undefined)).toEqual({ shareLink: L1 });
		expect(carriedLink(stored, 'manual', undefined)).toEqual({});
		expect(carriedLink(stored, 'moonraker', { shareLink: L2 })).toEqual({});
		expect(carriedLink(stored, 'moonraker', { shareLink: '' })).toEqual({});
		expect(carriedLink({ kind: 'manual', secrets: {} }, 'moonraker', undefined)).toEqual({});
	});
});

describe('link to link', () => {
	it('keeps the row, reuses only the link, drops the old key and mainboard id, clears the status', async () => {
		const { elegoo, octo } = await seed();
		const r = await updatePrinter(db, octo.id, 'o', { kind: 'moonraker' });
		expect(r).toMatchObject({
			id: octo.id,
			name: 'Octo',
			kind: 'moonraker',
			host: 'octoeverywhere',
			lastStatus: null,
			lastSeenAt: null
		});
		expect(decryptSecrets(r.secretEnc)).toEqual({ shareLink: L1 }); // no OCTOKEY
		const e = await updatePrinter(db, elegoo.id, 'o', {
			kind: 'octoprint',
			secrets: { apiKey: 'N' }
		});
		expect(decryptSecrets(e.secretEnc)).toEqual({ shareLink: L1, apiKey: 'N' }); // no mainboardId
		expect(e).toMatchObject({ name: 'Shop Elegoo', catalogId: 'elegoo-centauri-carbon' });
	});

	it('a typed link wins over the carried one, and nothing else of the old type rides along', async () => {
		const { octo } = await seed();
		const r = await updatePrinter(db, octo.id, 'o', {
			kind: 'elegoo-sdcp',
			secrets: { shareLink: L2 }
		});
		expect(decryptSecrets(r.secretEnc)).toEqual({ shareLink: L2 });
	});

	it('an explicit empty link means no link: the switch is refused', async () => {
		const { octo } = await seed();
		await expect(
			updatePrinter(db, octo.id, 'o', { kind: 'moonraker', secrets: { shareLink: '' } })
		).rejects.toThrow(/shared link/i);
		expect((await getPrinter(db, octo.id))?.kind).toBe('octoprint'); // untouched
	});

	it('an edit that keeps the type keeps its status and key', async () => {
		const { octo } = await seed();
		const r = await updatePrinter(db, octo.id, 'o', { kind: 'octoprint', name: 'Renamed' });
		expect(r.lastStatus).toMatchObject({ state: 'printing' });
		expect(decryptSecrets(r.secretEnc)).toEqual({ shareLink: L1, apiKey: 'OCTOKEY' });
	});

	it('a switch ignores a typed address or port: the link is the only destination', async () => {
		const { octo } = await seed();
		const r = await updatePrinter(db, octo.id, 'o', {
			kind: 'moonraker',
			host: '192.168.1.5',
			port: 7125,
			cameraUrl: 'http://192.168.1.5/stream'
		});
		expect(r.host).toBe('octoeverywhere');
		expect(decryptSecrets(r.secretEnc)).toEqual({ shareLink: L1 });
	});
});

describe('to and from Not connected', () => {
	it('to manual: secrets, camera and status are gone, the name stays', async () => {
		const { octo } = await seed();
		const r = await updatePrinter(db, octo.id, 'o', { kind: 'manual' });
		expect(r).toMatchObject({
			kind: 'manual',
			host: 'manual',
			name: 'Octo',
			secretEnc: null,
			cameraEnabled: false,
			lastStatus: null,
			lastSeenAt: null
		});
	});

	it('from manual: a link is needed, then it is stored encrypted', async () => {
		const { manual } = await seed();
		await expect(updatePrinter(db, manual.id, 'o', { kind: 'moonraker' })).rejects.toThrow(
			/shared link/i
		);
		await expect(
			updatePrinter(db, manual.id, 'o', {
				kind: 'moonraker',
				secrets: { shareLink: 'http://10.0.0.5' }
			})
		).rejects.toThrow(ApiError);
		const r = await updatePrinter(db, manual.id, 'o', {
			kind: 'moonraker',
			cameraEnabled: true,
			secrets: { shareLink: L1 }
		});
		expect(r).toMatchObject({ kind: 'moonraker', host: 'octoeverywhere', cameraEnabled: true });
		expect(decryptSecrets(r.secretEnc)).toEqual({ shareLink: L1 });
		expect(r.secretEnc).not.toContain('octoeverywhere'); // encrypted at rest
	});
});

describe('hosted caps do not count the printer itself again', () => {
	it('link to link at the link cap is allowed; manual to link at the cap is not', async () => {
		const { octo, manual } = await seed(); // two link printers in o
		vi.stubEnv('QUOTA_LINK_PRINTERS_PER_WORKSPACE', '2');
		const r = await updatePrinter(db, octo.id, 'o', { kind: 'moonraker' });
		expect(r.kind).toBe('moonraker');
		await expect(
			updatePrinter(db, manual.id, 'o', { kind: 'moonraker', secrets: { shareLink: L2 } })
		).rejects.toThrow(QuotaError);
		expect((await getPrinter(db, manual.id))?.kind).toBe('manual');
		vi.stubEnv('QUOTA_LINK_PRINTERS_PER_WORKSPACE', '3');
		const ok = await updatePrinter(db, manual.id, 'o', {
			kind: 'moonraker',
			secrets: { shareLink: L2 }
		});
		expect(ok.kind).toBe('moonraker');
	});

	it('the site-wide link cap counts the other printers only', async () => {
		const { octo } = await seed();
		vi.stubEnv('QUOTA_LINK_PRINTERS_TOTAL', '2');
		expect((await updatePrinter(db, octo.id, 'o', { kind: 'elegoo-sdcp' })).kind).toBe(
			'elegoo-sdcp'
		);
	});

	it('link to manual at the manual cap is refused; one below it is allowed', async () => {
		const { octo } = await seed(); // one manual printer already
		vi.stubEnv('QUOTA_MANUAL_PRINTERS_PER_WORKSPACE', '1');
		await expect(updatePrinter(db, octo.id, 'o', { kind: 'manual' })).rejects.toThrow(QuotaError);
		vi.stubEnv('QUOTA_MANUAL_PRINTERS_PER_WORKSPACE', '2');
		expect((await updatePrinter(db, octo.id, 'o', { kind: 'manual' })).kind).toBe('manual');
	});
});

describe('access', () => {
	it("another team's printer is 404, for the edit and the test", async () => {
		const { octo } = await seed();
		await expect(updatePrinter(db, octo.id, 'other', { kind: 'moonraker' })).rejects.toMatchObject({
			status: 404
		});
		await expect(
			configFromInput(db, 'other', { id: octo.id, kind: 'moonraker' })
		).rejects.toMatchObject({ status: 404 });
		expect((await getPrinter(db, octo.id))?.kind).toBe('octoprint');
	});
});

describe('the connection test before saving', () => {
	it('uses the carried link, and only that', async () => {
		const { octo } = await seed();
		const t = await configFromInput(db, 'o', { id: octo.id, kind: 'moonraker' });
		expect(t).toMatchObject({ id: octo.id, kind: 'moonraker', host: 'octoeverywhere' });
		expect(t.secrets).toEqual({ shareLink: L1 });
		const typed = await configFromInput(db, 'o', {
			id: octo.id,
			kind: 'moonraker',
			secrets: { shareLink: L2, apiKey: 'NEW' }
		});
		expect(typed.secrets).toEqual({ shareLink: L2, apiKey: 'NEW' });
		const same = await configFromInput(db, 'o', { id: octo.id, kind: 'octoprint' });
		expect(same.secrets).toEqual({ shareLink: L1, apiKey: 'OCTOKEY' }); // no type change: as saved
	});

	it('an empty typed link, or a manual printer with no link, has nothing to test', async () => {
		const { octo, manual } = await seed();
		await expect(
			configFromInput(db, 'o', { id: octo.id, kind: 'moonraker', secrets: { shareLink: '' } })
		).rejects.toThrow(/shared link/i);
		await expect(configFromInput(db, 'o', { id: manual.id, kind: 'moonraker' })).rejects.toThrow(
			/shared link/i
		);
		const m = await configFromInput(db, 'o', { id: octo.id, kind: 'manual' });
		expect(m).toMatchObject({ kind: 'manual', secrets: {} });
	});
});

describe('the switch never shows the link', () => {
	it('toPublic and the PATCH response of a link to link switch hold no link text', async () => {
		const { octo } = await seed();
		const res = await PATCH({
			locals: { user: { id: 'u1' } },
			params: { id: octo.id },
			request: new Request('http://localhost/x', {
				method: 'PATCH',
				body: JSON.stringify({ kind: 'moonraker' })
			}),
			url: new URL('http://localhost/x')
		} as never);
		expect(res.status).toBe(200);
		const text = await res.text();
		expect(text).toContain('"kind":"moonraker"');
		for (const s of [text, JSON.stringify(toPublic((await getPrinter(db, octo.id))!))]) {
			expect(s).not.toContain('shared-');
			expect(s).not.toContain('testtoken');
			expect(s).not.toContain('octoeverywhere.com');
			expect(s).not.toContain('OCTOKEY');
		}
		expect(JSON.parse(text).printer.secretsSet).toEqual(['shareLink']);
	});

	it('an error of a refused switch does not echo the link', async () => {
		const { octo } = await seed();
		const err = await updatePrinter(db, octo.id, 'o', {
			kind: 'moonraker',
			secrets: { shareLink: 'https://shared-leakytoken12345678.octoeverywhere.com/x' }
		}).catch((e: unknown) => e as Error);
		expect(err).toBeInstanceOf(ApiError);
		expect((err as Error).message).not.toContain('leakytoken');
	});
});

describe('access rules of the PATCH route', () => {
	it('a non-member gets 404 and a viewer is refused', async () => {
		const { octo } = await seed();
		const call = (userId: string) =>
			PATCH({
				locals: { user: { id: userId } },
				params: { id: octo.id },
				request: new Request('http://localhost/x', {
					method: 'PATCH',
					body: JSON.stringify({ kind: 'moonraker' })
				}),
				url: new URL('http://localhost/x')
			} as never);
		expect((await call('u2')).status).toBe(404);
		await db.insert(member).values({
			id: 'm2',
			organizationId: 'o',
			userId: 'u2',
			role: 'viewer',
			createdAt: new Date()
		});
		expect((await call('u2')).status).toBe(403);
		expect((await getPrinter(db, octo.id))?.kind).toBe('octoprint');
	});
});

describe('overlapping edits', () => {
	it('two concurrent switches and a create at the cap: the cap holds and the row is consistent', async () => {
		const { octo, manual } = await seed(); // two link printers in o, one manual
		vi.stubEnv('QUOTA_LINK_PRINTERS_PER_WORKSPACE', '2');
		const results = await Promise.allSettled([
			updatePrinter(db, octo.id, 'o', { kind: 'manual' }),
			updatePrinter(db, octo.id, 'o', { kind: 'moonraker', secrets: { shareLink: L2 } }),
			createPrinter(db, 'o', 'u1', {
				name: 'New',
				kind: 'octoprint',
				secrets: { shareLink: L1, apiKey: 'K' }
			}),
			updatePrinter(db, manual.id, 'o', { kind: 'moonraker', secrets: { shareLink: L1 } })
		]);
		expect(results.every((r) => r.status === 'fulfilled' || r.reason instanceof QuotaError)).toBe(
			true
		);
		const rows = await db.select().from(printers).where(eq(printers.organizationId, 'o'));
		expect(rows.filter((r) => r.host === 'octoeverywhere').length).toBeLessThanOrEqual(2);
		for (const r of rows) {
			const secrets = decryptSecrets(r.secretEnc);
			if (r.kind === 'manual') expect(r.secretEnc).toBeNull();
			else expect(secrets.shareLink).toMatch(/^https:\/\/shared-/);
			expect(r.host).toBe(r.kind === 'manual' ? 'manual' : 'octoeverywhere');
		}
	});

	it('a rename racing a switch cannot put the old secrets back', async () => {
		const { octo } = await seed();
		for (let i = 0; i < 5; i++) {
			await Promise.all([
				updatePrinter(db, octo.id, 'o', { kind: i % 2 ? 'octoprint' : 'manual' }).catch(() => {}),
				updatePrinter(db, octo.id, 'o', { name: `n${i}` })
			]);
			const r = (await getPrinter(db, octo.id))!;
			if (r.kind === 'manual') expect(r.secretEnc).toBeNull();
		}
	});
});

describe('supervisor: a replaced connection writes nothing', () => {
	it('an old connection status after a switch or refresh does not come back', async () => {
		const { octo } = await seed();
		const cbs: ((s: unknown) => void)[] = [];
		const fake = () => ({
			status$: (cb: (s: never) => void) => {
				cbs.push(cb as never);
				return () => {};
			},
			close: () => {}
		});
		const { Supervisor } = await import('./supervisor');
		const sup = new Supervisor(db, {
			'elegoo-sdcp': fake,
			moonraker: fake,
			octoprint: fake,
			manual: fake
		} as never);
		await sup.start(); // octo (octoprint) and elegoo connect; both enabled
		const oldCb = cbs[cbs.length - 1];
		await sup.refresh(octo.id);
		await updatePrinter(db, octo.id, 'o', { kind: 'moonraker' }); // switch, cleared status
		// The old connection reports late (before the supervisor was told): the type no longer matches.
		for (const cb of cbs) cb({ state: 'printing', progress: 10, fileName: 'x.gcode' });
		await sup.idle();
		void oldCb;
		const r = (await getPrinter(db, octo.id))!;
		expect(r.lastStatus).toBeNull();
		expect(r.lastSeenAt).toBeNull();
		sup.stop();
	});
});
