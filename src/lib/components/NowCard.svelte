<script lang="ts">
	import { colorOrToken } from '#lib/printers/safe-color.ts';
	import {
		fmt,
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
	import { getBuildCtx, filLabel } from './build-context.svelte.ts';
	import type { Plate } from '#lib/domain/types.ts';
	import CopiesCountSheet from './CopiesCountSheet.svelte';
	import InfoTip from './InfoTip.svelte';
	import Swatch from './Swatch.svelte';
	import { plateStatusWord, stateTone } from './plate-state.ts';
	import { runLineItems } from './now-run-line.ts';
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
			? item.gramsSource === 'bom'
				? `~${fmt(item.gramsPerRun)} g kit estimate`
				: `${item.gramsUnknown.length ? '≥ ' : ''}~${fmt(item.gramsPerRun)}`
			: 'g'
	);
	// Pace-adjusted when the time is the slicer's, learned or an estimate and no printer reports its own.
	const pace = $derived(
		!liveJobs.length && ['manual', 'slicer', 'learned', 'estimate'].includes(item.estSource ?? '')
			? paceOf(ctx.view)
			: null
	);
	const runLine = $derived(
		runLineItems({
			startedAt: item.startedAt,
			now: ctx.now,
			estSeconds: item.estSeconds,
			estSource: item.estSource,
			paceRatio: pace?.ratio ?? 1,
			paced: !!pace,
			slicerGrams: item.slicerGrams,
			gramsPerRun: item.gramsPerRun,
			gramsSource: item.gramsSource,
			gramsApprox: item.gramsApprox,
			gramsUnknown: item.gramsUnknown.length,
			subset: item.subset
		})
	);
	let editing = $state(false);
	// A partial run, said out loud next to the actions (it used to hide behind the figures): what is on
	// the printer and what Success / Failed will do with it (same rules as the log sheet and `logrun.ts`).
	const partialNote = $derived.by(() => {
		if (item.jobOnly) return '';
		if (item.pieces.length) {
			const x = item.pieces.length === 1 ? item.pieces[0] : null;
			const which = x ? `${x.picked.length} of ${x.of} pieces are` : 'some pieces are';
			return `Only ${which} printing. Success marks just those pieces printed and the rest stay to print; Failed flags the part for reprint.`;
		}
		if (item.subset && plate && item.parts.length < plate.parts.length)
			return `Only ${item.parts.length} of ${plate.parts.length} parts are printing. Success marks those parts printed; Failed sends them back to reprint.`;
		return '';
	});
	const status = $derived(plate ? plateStatusWord(ctx.view, plate) : 'Printing');
	// "Plate 12 · Connectors"; a plate with no name of its own is just "Plate 12".
	const named = $derived(item.name !== `Plate ${item.plate}`);
	const filaments = $derived(
		item.roles.map((r) => {
			const f = ctx.filament(r);
			return { key: r, hex: colorOrToken(f?.hex), tpu: !!f?.tpu, label: filLabel(f, r) };
		})
	);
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

<article class="ds-rules nc" data-testid="now-card">
	<header class="ds-rules__head nc-head">
		<h3 class="nc-title">
			{#if named}<span class="nc-no">Plate {item.plate} ·</span> {item.name}{:else}Plate {item.plate}{/if}
		</h3>
		<div class="ds-facts nc-facts">
			{#if plate && !liveJobs.length && !item.jobOnly}
				<span class="ds-state {stateTone(status)}" data-testid="now-state">{status}</span>
			{/if}
			{#if item.run}<span class="num">Run {item.run.run} of {item.run.of}</span>{/if}
			{#if plate}
				{#if item.subset}
					<span class="num" data-testid="now-subset"
						>{item.gramsPerRun
							? `${item.gramsApprox || item.gramsUnknown.length ? '~' : ''}${fmt(item.gramsPerRun)} g · `
							: ''}{item.pieces.length
							? item.pieces.map((x) => `${x.picked.length} of ${x.of} pieces`).join(' · ')
							: `${item.parts.length} of ${plate.parts.length} parts`}</span
					>
				{:else}<PlateGrams {plate} plain />{/if}<PlateTime plate={headPlate(plate)} />
			{/if}
		</div>
		<p class="nc-sub">
			{#each filaments as f (f.key)}<span class="nc-fil"
					><Swatch hex={f.hex} tpu={f.tpu} size="mini" />{f.label}</span
				>{/each}
			<span class="nc-parts">
				{#each item.parts as p, i (p.slug)}{i ? ', ' : ''}<button
						class="nc-part"
						type="button"
						data-testid="now-part"
						title="Open in the build guide"
						onclick={() => ctx.openGuide(p.slug)}
						>{p.name}{p.qty && p.qty > 1 ? ` ×${p.qty}` : ''}</button
					>{/each}
			</span>
		</p>
		{#if copies}
			<p class="nc-sub nc-pieces" data-testid="now-pieces">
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
		{/if}
		{#each copies ? [] : item.pieces as x (x.slug)}
			<p class="nc-sub nc-pieces" data-testid="now-pieces">
				<strong>{x.picked.length} of {x.of} pieces:</strong>
				{x.picked.join(', ')}
			</p>
		{/each}
	</header>
	{#if copies && ctx.canEdit}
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

	{#if liveJobs.length || pstore.error}
		<div class="nc-row nc-live">
			{#each liveJobs as j (j.id)}<PrinterLive job={j} store={pstore} />{/each}
			{#if pstore.error}
				<p class="nc-note" role="status" data-testid="printer-status-error">
					Printer status unavailable ·
					<button type="button" class="btn sm" onclick={() => void pstore.load()}>Retry</button>
				</p>
			{/if}
		</div>
	{/if}

	{#if item.jobOnly}
		<p class="nc-row nc-note" data-testid="now-job-only">
			The printer is still running this plate, but none of its parts is marked Printing here (a
			print was logged or taken off while it ran). Its progress is shown above; nothing needs
			starting or finishing.
		</p>
	{/if}

	{#if partialNote}
		<p class="nc-row nc-note nc-partial" data-testid="now-partial">{partialNote}</p>
	{/if}

	{#if !item.jobOnly || (compact && plate)}
		<div class="nc-row nc-ra">
			{#if !item.jobOnly}
				<p class="nc-line num" data-testid="now-run-line">
					{#each runLine as it, i (i)}{i ? ' · ' : ''}{#each it as s, j (j)}{#if s.b}<b>{s.t}</b
								>{:else}{s.t}{/if}{/each}{/each}
					{#if !compact && ctx.canEdit}
						<button
							class="btn ghost nc-editbtn"
							type="button"
							aria-expanded={editing}
							aria-controls="{fid}-edit"
							onclick={() => (editing = !editing)}>{editing ? 'Done' : 'Edit'}</button
						>
						{#if !item.startedAt}
							<button
								class="btn ghost nc-editbtn"
								type="button"
								onclick={() => setStart(toLocalInput(new Date()))}>Started just now</button
							>
						{/if}
					{/if}
				</p>
				{#if !compact}
					<!-- Always in the page (hidden while closed) so the fields keep their typed value and name. -->
					<div class="nc-edit" id="{fid}-edit" hidden={!editing}>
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
				{/if}
			{/if}
			{#if plate}<div class="nc-acts">
					{#if !item.jobOnly}
						{#if compact}<PlateControl {plate} size="md" />{:else}<PlateControl {plate} head />{/if}
					{/if}
					{#if compact}
						<a
							class="btn ghost nc-text"
							href={resolve('/(app)/builds/[id]/print', { id: ctx.id })}
							data-testid="now-details">Details</a
						>
					{:else if !item.jobOnly}
						<InfoTip label="About logging a result">
							{#if item.pieces.length}
								Only these pieces are on the printer; grams and time are their share by piece count,
								so they are approximate. A success ticks just these pieces and the rest of the part
								stays to print; a failure flags the part for reprint.
							{:else}
								{item.subset
									? `Only these ${item.parts.length} parts of the plate are on the printer. `
									: ''}A success marks these printed{item.run ? ' once all runs are in' : ''}; a
								failure flags them for reprint.
							{/if}
						</InfoTip>
					{/if}
				</div>{/if}
		</div>
	{/if}
</article>

<style>
	/* ds-rules gives the one flat surface; the rows below are hairline-separated lines, not boxes. */
	.nc {
		display: block;
	}
	.nc-head {
		display: flex;
		align-items: baseline;
		gap: var(--sp-1) var(--sp-6);
	}
	.nc-title {
		font-size: var(--fs-lg);
		line-height: 1.2;
		overflow-wrap: anywhere;
	}
	.nc-no {
		color: var(--muted);
		font-weight: 500;
	}
	.nc-facts {
		align-items: center;
	}
	.nc-sub {
		flex: 1 1 100%;
		margin: 0;
		color: var(--muted);
		font-size: var(--fs-sm);
		overflow-wrap: anywhere;
	}
	.nc-fil {
		display: inline-flex;
		align-items: center;
		gap: var(--sp-2);
		margin-inline-end: var(--sp-3);
		white-space: nowrap;
	}
	/* Parts are text; where they open the build guide they are quiet inline buttons. */
	.nc-part {
		appearance: none;
		background: none;
		border: 0;
		padding: 0;
		font: inherit;
		color: inherit;
		cursor: pointer;
		text-decoration: underline;
		text-decoration-style: dotted;
		text-decoration-color: color-mix(in srgb, currentColor 55%, transparent);
		text-underline-offset: 2px;
	}
	.nc-part:hover {
		color: var(--accent);
		text-decoration-color: var(--accent);
	}
	@media (pointer: coarse) {
		.nc-part {
			padding-block: 12px;
			margin-block: -12px;
		}
	}
	.nc-pieces strong {
		color: var(--ink);
	}
	.nc-row {
		margin: 0;
		border-top: 1px solid var(--line);
		padding: var(--sp-4) var(--sp-4) var(--sp-4) var(--sp-7);
		min-width: 0;
	}
	/* PrinterLive draws its own status; this is only a plain place for it. */
	.nc-live {
		display: grid;
		gap: var(--sp-4);
	}
	.nc-note {
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	/* The sentence, its (hidden) fields and the actions: one row on desktop, stacked on a phone. */
	.nc-ra {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		grid-template-areas: 'line acts' 'edit edit';
		align-items: center;
		gap: var(--sp-4) var(--sp-6);
	}
	.nc-line {
		grid-area: line;
	}
	.nc-edit {
		grid-area: edit;
	}
	.nc-line {
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.nc-line b {
		color: var(--ink);
		font-weight: 600;
	}
	.nc-editbtn {
		position: relative;
		min-height: 0;
		padding: 0 var(--sp-3);
		font: inherit;
		font-weight: 600;
		vertical-align: baseline;
	}
	/* a thumb-sized hit area without the height */
	.nc-editbtn::after {
		content: '';
		position: absolute;
		inset: -12px -6px;
	}
	.nc-edit {
		display: grid;
		grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, 1fr);
		gap: var(--sp-4);
	}
	.nc-edit[hidden] {
		display: none;
	}
	.nc-edit label {
		min-width: 0;
		display: grid;
		gap: var(--sp-2);
		font-size: var(--fs-xs);
		color: var(--muted);
	}
	.nc-edit input {
		width: 100%;
		max-width: 100%;
		min-width: 0;
		box-sizing: border-box;
		padding: var(--sp-3) var(--sp-4);
		border: 1px solid var(--field-line);
		border-radius: var(--r-md);
		background: var(--card);
		font-size: var(--fs-md);
		font-variant-numeric: tabular-nums;
	}
	/* iOS Safari gives datetime-local its own intrinsic width and centres the text; let the grid size it. */
	.nc-edit input[type='datetime-local'] {
		-webkit-appearance: none;
		appearance: none;
		min-height: 34px;
		text-align: left;
	}
	.nc-edit input[type='datetime-local']::-webkit-date-and-time-value {
		text-align: left;
		min-width: 0;
	}
	@media (pointer: coarse) {
		.nc-edit input {
			font-size: 16px;
		}
	}
	@media (max-width: 760px) {
		.nc-edit {
			grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
		}
		.nc-edit label:first-child {
			grid-column: 1 / -1;
		}
		.nc-ra {
			grid-template-columns: minmax(0, 1fr);
			grid-template-areas: 'line' 'edit' 'acts';
		}
	}
	.nc-acts {
		grid-area: acts;
		justify-self: end;
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-4);
		align-items: center;
	}
	@media (pointer: coarse), (max-width: 760px) {
		.nc-acts :global(.btn) {
			box-sizing: border-box;
			min-height: 44px;
		}
	}
	@media (max-width: 760px) {
		.nc-acts {
			justify-self: start;
		}
	}
	/* Phones: the action row comes right after the title, above the printer status and camera, so
	   "Log result" is not pushed under the bottom tab bar by a tall camera. */
	@media (max-width: 760px) {
		.nc {
			display: flex;
			flex-direction: column;
		}
		.nc-head {
			order: -2;
		}
		.nc-partial,
		.nc-ra {
			order: -1;
		}
	}
	/* Text-style link in the action row: no inline padding, so it lines up like the other text actions. */
	.nc-acts :global(.btn.nc-text) {
		padding-inline: 0;
		min-width: 44px;
		justify-content: flex-start;
	}
</style>
