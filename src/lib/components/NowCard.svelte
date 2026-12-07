<script lang="ts">
	import {
		fmt,
		fmtH,
		fmtDur,
		fmtHM,
		paceOf,
		parseDur,
		toLocalInput,
		nowPrinting,
		copiesOnlyPart,
		printingPieces
	} from '#lib/domain/index.ts';
	import { resolve } from '$app/paths';
	import { jobAction, printing, updatePlate } from '#lib/client/api.ts';
	import { getBuildCtx } from './build-context.svelte.ts';
	import type { Plate } from '#lib/domain/types.ts';
	import CopiesCountSheet from './CopiesCountSheet.svelte';
	import RoleChip from './RoleChip.svelte';
	import PlateControl from './PlateControl.svelte';
	import PlateTime from './PlateTime.svelte';
	import PlateGrams from './PlateGrams.svelte';
	import PrinterLive from './PrinterLive.svelte';
	import { printerStoreFor } from '#lib/client/printer-store.svelte.ts';

	type Item = ReturnType<typeof nowPrinting>[number];
	/** compact: the glance version for the landing (no start/slicer inputs, no explainer, a Details link to the Print tab). */
	let { item, compact = false }: { item: Item; compact?: boolean } = $props();

	const ctx = getBuildCtx();
	const slugs = $derived(item.parts.map((p) => p.slug));
	const plate = $derived(ctx.view.plates.find((p) => p.number === item.plate));
	// While printing, the header shows this run's time (printer- or user-set), not the plate's file time.
	function headPlate(p: Plate): Plate {
		return {
			...p,
			estSeconds: item.estSeconds ?? p.estSeconds,
			estSource: item.estSource === 'template' ? 'profile' : (item.estSource ?? p.estSource)
		};
	}
	const fid = $derived(`now-${item.plate}`);
	const pstore = printerStoreFor(ctx, ctx.view.build.organizationId, ctx.view.build.id);
	$effect(() => pstore.acquire());
	// Safety net: a running linked job whose plate has no card here (its plate was removed, or the view
	// still shows another plate of a split part) shows on the first card holding one of its parts.
	const cards = $derived(nowPrinting(ctx.view));
	function orphan(j: { plateNumber: number | null; partSlugs: string[] | null }): boolean {
		if (cards.some((c) => c.plate === j.plateNumber)) return false;
		const mine = cards.find((c) => c.parts.some((p) => (j.partSlugs ?? []).includes(p.slug)));
		return mine?.plate === item.plate;
	}
	const liveJobs = $derived(
		pstore.jobs.filter(
			(j) =>
				j.buildId === ctx.id &&
				(j.status === 'printing' || j.status === 'paused') &&
				(j.plateNumber === item.plate || orphan(j))
		)
	);

	// A plate of nothing but copies (the tires) on the printer: how many of them are in this print
	// (all that are left unless a number was chosen), with "Change…" for editors.
	const copies = $derived(
		!item.jobOnly && item.parts.length === 1 && item.parts[0].copies
			? copiesOnlyPart(ctx.view, item.plate)
			: null
	);
	const copiesOn = $derived(
		copies ? (printingPieces(ctx.view, copies.slug)?.length ?? copies.left.length) : 0
	);
	let changeOpen = $state(false);
	/** Change the number: a running job linked to the plate carries it (the server updates its part too); else the part. */
	async function changeCount(count: number) {
		if (!copies) return;
		const job = liveJobs.find((j) => j.partSlugs?.length === 1 && j.partSlugs[0] === copies.slug);
		await ctx.act(() =>
			job
				? jobAction(job.id, {
						action: 'link',
						buildId: ctx.id,
						plateNumber: item.plate,
						partSlugs: [copies.slug],
						count
					})
				: printing(ctx.id, { action: 'setPieces', slugs: [copies.slug], count })
		);
		if (job) await pstore.load();
	}

	const slicerShown = $derived(item.slicerGrams);
	const gramsHint = $derived(
		item.gramsPerRun
			? `${item.gramsSource === 'bom' ? 'BOM ' : item.gramsUnknown.length ? '≥ ' : ''}~${fmt(item.gramsPerRun)}`
			: 'g'
	);
	const elapsedMs = $derived(item.startedAt ? ctx.now - Date.parse(item.startedAt) : 0);
	// Pace-adjusted when the time is the slicer's, learned or an estimate and no printer reports its own.
	const pace = $derived(
		!liveJobs.length && ['manual', 'slicer', 'learned', 'estimate'].includes(item.estSource ?? '')
			? paceOf(ctx.view)
			: null
	);
	const estMs = $derived((item.estSeconds ?? 0) * 1000 * (pace?.ratio ?? 1));
	const leftMs = $derived(estMs - elapsedMs);
	const etaTxt = $derived.by(() => {
		if (!item.startedAt || !estMs) return '';
		const eta = new Date(Date.parse(item.startedAt) + estMs);
		const same = eta.toDateString() === new Date(ctx.now).toDateString();
		return (
			eta.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) +
			(same ? '' : ' ' + eta.toLocaleDateString([], { weekday: 'short' }))
		);
	});
	function setStart(v: string) {
		if (!v) return;
		const when = new Date(v);
		if (isNaN(when.getTime())) return;
		const iso = new Date(Math.min(when.getTime(), Date.now())).toISOString();
		ctx.act(() => printing(ctx.id, { action: 'setStart', slugs, when: iso }));
	}
	function setEstimate(v: string) {
		const seconds = parseDur(v);
		ctx.act(() =>
			printing(ctx.id, { action: 'setEstimate', slugs, seconds: seconds ?? undefined })
		);
	}
	function saveSlicer(v: number | null) {
		if (!plate) return;
		if (plate.perPartRuns) {
			const by = { ...plate.slicerByPart };
			for (const s of slugs) {
				if (v == null) delete by[s];
				else by[s] = v;
			}
			ctx.act(() => updatePlate(ctx.id, plate.number, { slicerByPart: by }));
		} else {
			ctx.act(() => updatePlate(ctx.id, plate.number, { slicerGrams: v }));
		}
	}
</script>

<article
	class="ds-card nc-card"
	data-testid="now-card"
	style="border-left-color:{ctx.filament(item.roles[0])?.hex ?? 'var(--accent)'}"
>
	<div class="now-head">
		<div>
			<div class="now-plate">
				Plate {item.plate}{#if item.run}<span class="ds-badge ds-badge--sm ds-badge--warn nc-run"
						>Run {item.run.run} of {item.run.of}</span
					>{/if}
			</div>
			<h3>{item.name}</h3>
		</div>
		<div class="now-meta">
			{#each item.roles as r (r)}<RoleChip filament={ctx.filament(r)} role={r} />{/each}
			{#if plate}
				{#if item.subset}
					<span class="meta num" data-testid="now-subset"
						>{item.gramsPerRun
							? `${item.gramsApprox || item.gramsUnknown.length ? '~' : ''}${fmt(item.gramsPerRun)} g · `
							: ''}{item.pieces.length
							? item.pieces.map((x) => `${x.picked.length} of ${x.of} pieces`).join(' · ')
							: `${item.parts.length} of ${plate.parts.length} parts`}</span
					>
				{:else}<PlateGrams {plate} />{/if}<PlateTime plate={headPlate(plate)} />
			{/if}
		</div>
	</div>
	<div class="now-parts">
		{#each item.parts as p (p.slug)}
			<button
				class="now-part"
				type="button"
				title="Open in the build guide"
				onclick={() => ctx.openGuide(p.slug)}
				>{p.name}{p.qty && p.qty > 1 ? ` ×${p.qty}` : ''}</button
			>
		{/each}
	</div>
	{#if copies}
		<p class="nc-pieces" data-testid="now-pieces">
			<strong>{copiesOn} of {copies.of} pieces</strong>
			{#if ctx.canEdit}
				<button
					class="btn sm ghost"
					type="button"
					data-testid="now-copies-change"
					onclick={() => (changeOpen = true)}>Change…</button
				>
			{/if}
		</p>
		{#if ctx.canEdit}
			<CopiesCountSheet
				bind:open={changeOpen}
				testid="copies-pick-change"
				view={ctx.view}
				plateNumber={item.plate}
				initial={copiesOn}
				confirmText={(n, of, noun) => `Change to ${n} of ${of} ${noun}`}
				onpick={(count) => void changeCount(count)}
			/>
		{/if}
	{/if}
	{#each copies ? [] : item.pieces as x (x.slug)}
		<p class="nc-pieces" data-testid="now-pieces">
			<strong>{x.picked.length} of {x.of} pieces:</strong>
			{x.picked.join(', ')}
		</p>
	{/each}

	{#each liveJobs as j (j.id)}<PrinterLive job={j} store={pstore} />{/each}
	{#if pstore.error}
		<p class="muted" role="status" data-testid="printer-status-error">
			Printer status unavailable ·
			<button type="button" class="btn sm" onclick={() => void pstore.load()}>Retry</button>
		</p>
	{/if}

	{#if item.jobOnly}
		<p class="nc-jobonly" data-testid="now-job-only">
			The printer is still running this plate, but none of its parts is marked Printing here (a
			print was logged or taken off while it ran). Its progress is shown above; nothing needs
			starting or finishing.
		</p>
	{/if}

	{#if !compact && !item.jobOnly}
		<div class="now-step">
			<div class="now-step-title">1 · Sent to printer</div>
			<div class="now-grid">
				<label for="{fid}-st"
					>Started
					<input
						type="datetime-local"
						id="{fid}-st"
						value={item.startedAt ? toLocalInput(new Date(item.startedAt)) : ''}
						disabled={!ctx.canEdit}
						onchange={(e) => setStart(e.currentTarget.value)}
					/>
				</label>
				{#if !item.subset}
					<label for="{fid}-sg"
						>Slicer grams
						<input
							type="number"
							id="{fid}-sg"
							min="0"
							step="1"
							value={slicerShown ?? ''}
							placeholder={gramsHint}
							disabled={!ctx.canEdit}
							onchange={(e) => {
								const raw = e.currentTarget.value;
								saveSlicer(raw === '' ? null : Math.max(0, Number(raw)));
							}}
						/>
					</label>
				{/if}
				<label for="{fid}-se"
					>Slicer time
					<input
						type="text"
						id="{fid}-se"
						inputmode="text"
						value={item.estSource === 'slicer' && item.estSeconds ? fmtHM(item.estSeconds) : ''}
						placeholder={item.estSeconds ? `e.g. ${fmtHM(item.estSeconds)}` : 'e.g. 12h 30m'}
						disabled={!ctx.canEdit}
						onchange={(e) => setEstimate(e.currentTarget.value)}
					/>
				</label>
			</div>
			{#if !item.startedAt && ctx.canEdit}
				<button
					class="btn ghost sm"
					type="button"
					onclick={() => setStart(toLocalInput(new Date()))}>Started just now</button
				>
			{/if}
		</div>
	{/if}

	{#if !item.jobOnly}
		<div class="now-timer">
			{#if item.startedAt}
				<span class="now-elapsed">{fmtDur(elapsedMs)}</span> elapsed ·
				{#if estMs}
					{#if leftMs > 0}~{fmtDur(leftMs)} left{pace ? ' at your pace' : ''}, done around {etaTxt}{:else}past
						the ~{fmtH(estMs / 1000)} estimate{/if}
				{/if}
			{:else}
				Estimate {item.estSource === 'manual'
					? 'you entered'
					: item.estSource === 'slicer'
						? 'from your slicer'
						: item.estSource === 'learned'
							? 'from your slice'
							: "from the template's profile"}: ~{fmtH(estMs / 1000)}. Set the start time to see a
				countdown.
			{/if}
		</div>
	{/if}

	<div class="now-foot" class:nc-empty={item.jobOnly && !compact}>
		{#if !compact && !item.jobOnly}
			{#if item.pieces.length}
				<span
					>Only these pieces are on the printer; grams and time are their share by piece count, so
					they are approximate. A success ticks just these pieces and the rest of the part stays to
					print; a failure flags the part for reprint.</span
				>
			{:else}
				<span
					>{item.subset
						? `Only these ${item.parts.length} parts of the plate are on the printer. `
						: ''}A success marks these printed{item.run ? ' once all runs are in' : ''}; a failure
					flags them for reprint.</span
				>
			{/if}
		{/if}
		{#if plate}
			<div class="now-actions">
				{#if !item.jobOnly}<PlateControl {plate} size="md" />{/if}
				{#if compact}
					<a
						class="btn ghost nc-text"
						href={resolve('/(app)/builds/[id]/print', { id: ctx.id })}
						data-testid="now-details">Details</a
					>
				{/if}
			</div>
		{/if}
	</div>
</article>

<style>
	/* ds-card plus what is specific to a running plate: the filament-coloured left edge and halo. */
	.nc-card {
		background: var(--card);
		border: 1px solid var(--line);
		border-left: 6px solid var(--accent);
		border-radius: var(--r-lg);
		display: grid;
		min-width: 0;
		box-shadow: 0 0 0 3px var(--run-soft);
		padding: var(--sp-7);
		gap: var(--sp-5);
		/* One shrinkable column: a grid's implicit auto column would grow to the min-content of
		   the widest child (a long <select> option, an iOS datetime-local) and spill past the card. */
		grid-template-columns: minmax(0, 1fr);
	}
	.nc-card > :global(*) {
		min-width: 0;
		max-width: 100%;
	}
	.nc-run {
		background: var(--warn-soft);
		color: var(--warn);
		padding: var(--sp-2) var(--sp-4);
		border-radius: var(--r-pill);
		letter-spacing: 0.02em;
		text-transform: none;
	}
	.nc-empty {
		display: none;
	}
	.nc-jobonly {
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.nc-pieces {
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.nc-pieces strong {
		color: var(--ink);
	}
	.now-actions {
		display: flex;
		gap: var(--sp-4);
		align-items: center;
		flex-wrap: wrap;
	}
	@media (pointer: coarse), (max-width: 760px) {
		.now-actions :global(.btn) {
			box-sizing: border-box;
			min-height: 44px;
		}
	}
	/* Text-style link in the action row: no inline padding, so it lines up like the other text actions. */
	.now-actions :global(.btn.nc-text) {
		padding-inline: 0;
		/* with the row gap: 16px between a text action and whatever follows it */
		margin-inline-end: var(--sp-4);
		min-width: 44px;
		justify-content: flex-start;
	}
</style>
