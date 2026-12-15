import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeView } from '#lib/domain/fixtures.ts';

const api = vi.hoisted(() => ({
	getView: vi.fn(),
	printing: vi.fn(),
	setPartStatus: vi.fn()
}));
vi.mock('#lib/client/api.ts', () => api);

import { ApiError, NETWORK_SAVE_MESSAGE } from '#lib/client/api/core.ts';
import { BuildCtx } from './build-context.svelte.ts';
import { toasts } from './toast.svelte.ts';

const slugOf = (v: ReturnType<typeof makeView>) => v.parts[0].slug;

describe('BuildCtx optimistic actions', () => {
	let ctx: BuildCtx;
	let slug: string;
	beforeEach(() => {
		const view = makeView();
		slug = slugOf(view);
		ctx = new BuildCtx(view);
		toasts.items = [];
		api.getView.mockReset().mockImplementation(async () => makeView());
		api.printing.mockReset().mockResolvedValue({});
		api.setPartStatus.mockReset().mockResolvedValue({});
	});

	it('updates the view before the server answers, then lets the re-fetched view replace it', async () => {
		let release!: () => void;
		api.setPartStatus.mockImplementation(() => new Promise<void>((r) => (release = r)));
		api.getView.mockImplementation(async () => {
			const v = makeView();
			v.state[slug] = { ...v.state[slug], status: 'Printed', printedOn: '2026-01-02' };
			return v;
		});
		const done = ctx.setPartStatus(slug, 'Printed');
		expect(ctx.view.state[slug].status).toBe('Printed'); // before the call returns
		release();
		expect(await done).toBe(true);
		expect(ctx.view.state[slug].printedOn).toBe('2026-01-02'); // server's copy wins
	});

	it('rolls back and shows the server sentence when the call fails', async () => {
		api.setPartStatus.mockRejectedValue(new Error('You can only view this build.'));
		let during: string | undefined;
		api.getView.mockImplementation(async () => {
			during = ctx.view.state[slug].status; // rollback happens before the re-fetch
			return makeView();
		});
		expect(await ctx.setPartStatus(slug, 'Printed')).toBe(false);
		expect(during).toBe('To print');
		expect(ctx.view.state[slug].status).toBe('To print');
		expect(ctx.error).toBe('You can only view this build.');
		// one failure toast, no Undo
		expect(toasts.items).toHaveLength(1);
		expect(toasts.items[0]).toMatchObject({ kind: 'error', text: 'You can only view this build.' });
		expect(toasts.items[0].action).toBeUndefined();
		expect(ctx.sync).toBe('connecting');
	});

	it('a network failure marks the connection off and raises one error toast', async () => {
		api.setPartStatus.mockRejectedValue(new ApiError(NETWORK_SAVE_MESSAGE, 0, { code: 'network' }));
		expect(await ctx.setPartStatus(slug, 'Printed')).toBe(false);
		expect(ctx.sync).toBe('off');
		expect(ctx.error).toBe(NETWORK_SAVE_MESSAGE);
		expect(toasts.items.map((t) => [t.kind, t.text])).toEqual([['error', NETWORK_SAVE_MESSAGE]]);
		expect(ctx.view.state[slug].status).toBe('To print');
		// the same failure again does not stack a second toast
		await ctx.setPartStatus(slug, 'Printed');
		expect(toasts.items).toHaveLength(1);
	});

	it('a failed Undo keeps its toast, says so, and adds no second toast', async () => {
		api.getView.mockImplementation(async () => ctx.view);
		await ctx.setPartStatus(slug, 'Printed');
		const t = toasts.items[0];
		api.setPartStatus.mockRejectedValue(new ApiError(NETWORK_SAVE_MESSAGE, 0, { code: 'network' }));
		const r = await t.action!.run();
		expect(r).toBe('No connection. Undo did not save; try again.');
		expect(toasts.items).toHaveLength(1);
	});

	it('offers Undo that restores the previous status', async () => {
		api.getView.mockImplementation(async () => ctx.view);
		await ctx.setPartStatus(slug, 'Printed');
		expect(toasts.items).toHaveLength(1);
		const t = toasts.items[0];
		expect(t.action?.label).toBe('Undo');
		await t.action!.run();
		expect(api.setPartStatus).toHaveBeenLastCalledWith(ctx.id, slug, 'To print', undefined);
		expect(ctx.view.state[slug].status).toBe('To print');
	});

	it('Undo of Printed to To print, then back to Printed, sends the snapshot printed date', async () => {
		ctx.view = {
			...ctx.view,
			state: {
				...ctx.view.state,
				[slug]: { ...ctx.view.state[slug], status: 'Printed', printedOn: '2026-01-02' }
			}
		};
		api.getView.mockImplementation(async () => ctx.view);
		const before = [{ ...ctx.view.state[slug], slug }];
		await ctx.setPartStatus(slug, 'To print');
		expect(ctx.view.state[slug].printedOn).toBeNull();
		expect(await ctx.restoreParts(before as never)).toBe(true);
		expect(api.setPartStatus).toHaveBeenLastCalledWith(ctx.id, slug, 'Printed', '2026-01-02');
		expect(ctx.view.state[slug].printedOn).toBe('2026-01-02');
	});

	it('Take off printer is optimistic and Undo puts the start time back', async () => {
		const started = '2026-01-01T08:00:00.000Z';
		ctx.view = {
			...ctx.view,
			state: {
				...ctx.view.state,
				[slug]: { ...ctx.view.state[slug], status: 'Printing', startedAt: started }
			}
		};
		api.getView.mockImplementation(async () => ctx.view);
		expect(await ctx.takeOffParts([slug], 'plate 1')).toBe(true);
		expect(ctx.view.state[slug].status).toBe('To print');
		await toasts.items[0].action!.run();
		expect(ctx.view.state[slug].status).toBe('Printing');
		expect(api.printing).toHaveBeenCalledWith(ctx.id, {
			action: 'setStart',
			slugs: [slug],
			when: started
		});
	});

	it('does nothing (and offers no Undo) when the domain rules predict no change', async () => {
		expect(await ctx.setPartStatus(slug, 'To print')).toBe(true);
		expect(api.setPartStatus).not.toHaveBeenCalled();
		expect(toasts.items).toHaveLength(0);
	});
});

describe('toasts', () => {
	it('fail() keeps the toast, marks it as an error and restarts the timer', () => {
		vi.useFakeTimers();
		toasts.items = [];
		const id = toasts.push('Started X', { label: 'Undo', run: () => {} }, 1000);
		toasts.fail(id, 'Undo did not save: nope');
		vi.advanceTimersByTime(5000);
		expect(toasts.items[0]).toMatchObject({ kind: 'error', text: 'Undo did not save: nope' });
		vi.advanceTimersByTime(30000);
		expect(toasts.items).toHaveLength(0);
		vi.useRealTimers();
	});
});
