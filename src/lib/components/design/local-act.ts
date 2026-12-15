import type { BuildCtx } from '#lib/components/build-context.svelte.ts';

/** How a save ended: worked, or refused with the server's sentence. */
export type LocalResult = { ok: true } | { ok: false; error: string };

/**
 * Like `ctx.act` (clear the old error, run, re-fetch the view whether it worked or not) but a failure is
 * handed back instead of raised on the page banner (`ctx.error`). For changes whose refusal is shown and
 * announced right where the maker is working (the pinned picker line, the Apply bar, a dialog, a toast),
 * so the sentence is never shown twice. Anything without such a place keeps using `ctx.act`.
 */
export async function localAct(ctx: BuildCtx, fn: () => Promise<unknown>): Promise<LocalResult> {
	ctx.error = null;
	try {
		await fn();
		await ctx.refresh();
		return { ok: true };
	} catch (e) {
		await ctx.refresh();
		return { ok: false, error: e instanceof Error ? e.message : 'That did not save.' };
	}
}
