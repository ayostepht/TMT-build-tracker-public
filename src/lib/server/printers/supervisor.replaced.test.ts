/**
 * A status from a connection that is no longer the printer's current one (type switch, edit,
 * delete) is dropped: it must not write `last_status`, feed the job lifecycle or reach the bus.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PrinterStatus } from '#lib/printers/status.ts';
import { first, type Db } from '../db';
import { createTestDb, dropTestDb } from '../db/testing';
import { organization, printerJobs, printers, user } from '../db/schema';
import { subscribePrinterEvents } from './bus';
import { createPrinter, updatePrinter } from './store';
import { Supervisor } from './supervisor';
import type { AdapterHandle, ConnectFn, StatusCallback } from './types';

const st = (file: string): PrinterStatus => ({
	state: 'printing',
	progress: 10,
	fileName: file,
	elapsedSec: 60
});

/** A handle that ignores unsub and close, like a buggy adapter with a callback still queued. */
function fakeAdapter() {
	const handles: { cb: StatusCallback | null; closed: boolean }[] = [];
	const connect: ConnectFn = () => {
		const h = { cb: null as StatusCallback | null, closed: false };
		handles.push(h);
		const handle: AdapterHandle = {
			status$: (cb) => {
				h.cb = cb; // never cleared by unsub
				return () => {};
			},
			close: () => {
				h.closed = true;
			}
		};
		return handle;
	};
	return { handles, connect };
}

let db: Db;
let id: string;
const LINK = 'https://shared-aaaaaaaa1111.octoeverywhere.com';
const row = async () => (await first(db.select().from(printers).where(eq(printers.id, id))))!;

beforeEach(async () => {
	db = await createTestDb();
	await db.insert(user).values({ id: 'u1', name: 'U', email: 'u@example.test' });
	await db.insert(organization).values({ id: 'o', name: 'O', slug: 'o', createdAt: new Date() });
	id = (
		await createPrinter(db, 'o', 'u1', {
			name: 'P',
			kind: 'octoprint',
			secrets: { shareLink: LINK }
		})
	).id;
});
afterEach(() => dropTestDb(db));

function supervisorWith(a: ReturnType<typeof fakeAdapter>) {
	return new Supervisor(db, {
		'elegoo-sdcp': a.connect,
		moonraker: a.connect,
		octoprint: a.connect,
		manual: a.connect
	});
}

describe('Supervisor drops statuses of a replaced connection', () => {
	it('a late status after a type switch changes nothing; the new connection still works', async () => {
		const a = fakeAdapter();
		const sup = supervisorWith(a);
		const events: string[] = [];
		const off = subscribePrinterEvents('o', (e) => events.push(e.type));
		await sup.refresh(id);
		const [oldH] = a.handles;
		oldH.cb!(st('one.gcode'));
		await sup.idle();
		expect(await db.select().from(printerJobs)).toHaveLength(1);

		// type switch: row committed, then the supervisor refreshed (as the route does)
		await updatePrinter(db, id, 'o', { kind: 'moonraker', secrets: { shareLink: LINK } });
		await sup.refresh(id);
		expect(oldH.closed).toBe(true);
		events.length = 0;
		oldH.cb!(st('stale.gcode'));
		await sup.idle();
		const r = await row();
		expect(r.lastStatus).toBeNull();
		expect(r.lastSeenAt).toBeNull();
		expect((await db.select().from(printerJobs)).map((j) => j.fileName)).toEqual(['one.gcode']);
		expect(events).toEqual([]);

		a.handles[1].cb!(st('two.gcode'));
		await sup.idle();
		expect((await row()).lastStatus).toMatchObject({ fileName: 'two.gcode' });
		expect(events).toContain('status');
		off();
		sup.stop();
	});

	it('a status after the printer was removed is dropped', async () => {
		const a = fakeAdapter();
		const sup = supervisorWith(a);
		await sup.refresh(id);
		sup.remove(id);
		a.handles[0].cb!(st('late.gcode'));
		await sup.idle();
		expect(await db.select().from(printerJobs)).toHaveLength(0);
		expect((await row()).lastStatus).toBeNull();
	});
});

describe('Supervisor tells the job lifecycle when the printer was last seen', () => {
	const idle: PrinterStatus = { state: 'idle', progress: null };

	it('after a restart only the stored lastSeenAt is known: a long gap reads "unseen"', async () => {
		const a = fakeAdapter();
		const sup = supervisorWith(a);
		await sup.refresh(id);
		a.handles[0].cb!(st('one.gcode'));
		await sup.idle();
		// A server restart: a new supervisor, an empty memory, an old stored time.
		sup.stop();
		await db
			.update(printers)
			.set({ lastSeenAt: new Date(Date.now() - 60 * 60_000) })
			.where(eq(printers.id, id));
		const a2 = fakeAdapter();
		const sup2 = supervisorWith(a2);
		await sup2.refresh(id);
		a2.handles[0].cb!(idle);
		await sup2.idle();
		expect((await first(db.select().from(printerJobs)))!.status).toBe('unseen');
		sup2.stop();
	});

	it('a printer seen a moment ago that goes idle is "cancelled" (the write does not reset the gap)', async () => {
		const a = fakeAdapter();
		const sup = supervisorWith(a);
		await sup.refresh(id);
		a.handles[0].cb!(st('one.gcode'));
		await sup.idle();
		a.handles[0].cb!(idle);
		await sup.idle();
		expect((await first(db.select().from(printerJobs)))!.status).toBe('cancelled');
		sup.stop();
	});
});
