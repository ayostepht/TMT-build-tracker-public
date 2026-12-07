<script lang="ts">
	import { untrack } from 'svelte';
	import { printerStoreFor } from '#lib/client/printer-store.svelte.ts';
	import { jobAction } from '#lib/client/api.ts';
	import { copiesOnlyPart } from '#lib/domain/index.ts';
	import type { PrinterExpectedView, PrinterJobView } from '#lib/printers/status.ts';
	import { getBuildCtx, type BuildCtx } from './build-context.svelte.ts';
	import CopiesCountSheet from './CopiesCountSheet.svelte';
	import UnloggedNotice from './UnloggedNotice.svelte';
	import { runChoices, runOptionLabel } from './run-label.ts';

	/**
	 * "Confirm Plate 13 · Wheel rims is printing on <printer>?": the user sent this plate to the
	 * printer ("Start on <printer>") and the printer now runs a job nobody has linked. One tap links it.
	 */
	let {
		exp,
		onother,
		ctx: ctxProp,
		onlinked,
		jobs: jobsProp
	}: {
		exp: PrinterExpectedView;
		onother: () => void;
		/** Outside a build page (the Printers page) the build's context is passed in. */
		ctx?: BuildCtx;
		onlinked?: () => void | Promise<void>;
		/** Jobs to look for an unlogged print of the same plate in (default: the build's store). */
		jobs?: PrinterJobView[];
	} = $props();
	const ctx = untrack(() => ctxProp ?? getBuildCtx());
	const store = untrack(() =>
		onlinked ? null : printerStoreFor(ctx, ctx.view.build.organizationId, ctx.view.build.id)
	);

	const plate = $derived(ctx.view.plates.find((p) => p.number === exp.plateNumber));
	// A plate of copies (the tires): the number in this print is shown and can be changed here, so a
	// suggestion that names no pieces never links "all of them" unseen.
	const copies = $derived(
		!exp.partSlugs?.length || exp.partSlugs.length === 1
			? copiesOnlyPart(ctx.view, exp.plateNumber)
			: null
	);
	let counted = $state<number | null>(null);
	let countOpen = $state(false);
	const howMany = $derived(
		copies ? (counted ?? (exp.comps?.length ? exp.comps.length : copies.left.length)) : 0
	);
	const label = $derived.by(() => {
		let t = `Plate ${exp.plateNumber}${plate?.name ? ` · ${plate.name}` : ''}`;
		if (copies) return `${t} · ${howMany} of ${copies.of} pieces`;
		const slug = exp.partSlugs?.[0];
		const part = slug ? ctx.view.parts.find((x) => x.slug === slug) : null;
		if (part && exp.comps?.length) {
			// some pieces of one part ("Print some pieces…")
			return `${t} · ${exp.comps.length} of ${part.components.length} pieces`;
		}
		const c = slug ? runChoices(ctx.view, exp.plateNumber).find((x) => x.slug === slug) : null;
		if (c) t += ` · ${runOptionLabel(ctx, c)}`;
		else if (plate && !plate.perPartRuns && exp.partSlugs?.length) {
			// some parts of a single-run plate ("Print some parts…")
			const all = plate.parts.filter((s) => ctx.view.state[s]).length;
			if (exp.partSlugs.length < all) t += ` · ${exp.partSlugs.length} of ${all} parts`;
		}
		return t;
	});

	let busy = $state(false);
	let err = $state('');
	async function confirm() {
		busy = true;
		err = '';
		try {
			await jobAction(exp.jobId, {
				action: 'link',
				buildId: ctx.id,
				plateNumber: exp.plateNumber,
				partSlugs: exp.partSlugs ?? undefined,
				// a changed number is resolved by the server; otherwise what the suggestion carries
				...(counted !== null
					? { count: counted }
					: { comps: exp.comps?.length ? exp.comps : undefined })
			});
			await ctx.refresh();
			if (onlinked) await onlinked();
			else await store?.load();
		} catch (e) {
			err = e instanceof Error ? e.message : 'That did not work.';
		}
		busy = false;
	}
</script>

<div class="exp-confirm" data-testid="expected-confirm">
	<p class="exp-q">Confirm <b>{label}</b> is printing on {exp.printerName}?</p>
	<UnloggedNotice
		jobs={jobsProp ?? store?.jobs ?? []}
		buildId={ctx.id}
		plateNumber={exp.plateNumber}
		partSlugs={exp.partSlugs}
		exceptJobId={exp.jobId}
		testid="expected-unlogged"
	/>
	<div class="exp-actions">
		<button
			class="btn sm primary"
			type="button"
			data-testid="expected-confirm-go"
			disabled={busy}
			onclick={confirm}>Confirm</button
		>
		{#if copies}
			<button
				class="btn sm"
				type="button"
				data-testid="expected-count"
				onclick={() => (countOpen = true)}>Change number…</button
			>
		{/if}
		<button class="btn sm" type="button" data-testid="expected-other" onclick={onother}
			>Different plate</button
		>
	</div>
	{#if err}<div class="error" role="alert" style="white-space:normal">{err}</div>{/if}
	{#if copies}
		<CopiesCountSheet
			bind:open={countOpen}
			testid="copies-pick-exp"
			view={ctx.view}
			plateNumber={exp.plateNumber}
			initial={howMany}
			confirmText={(n, of, noun) => `Use ${n} of ${of} ${noun}`}
			onpick={(count) => (counted = count)}
		/>
	{/if}
</div>

<style>
	.exp-confirm {
		display: grid;
		gap: var(--sp-4);
		flex-basis: 100%;
		width: 100%;
	}
	.exp-q {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.exp-actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-4);
	}
</style>
