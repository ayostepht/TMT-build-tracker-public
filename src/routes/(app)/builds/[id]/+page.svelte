<script lang="ts">
	import { resolve } from '$app/paths';
	import { describeActivitySegments } from '#lib/domain/activity.ts';
	import { filamentStats } from '#lib/domain/index.ts';
	import { getBuildCtx, ago } from '#lib/components/build-context.svelte.ts';
	import NowPrinting from '#lib/components/NowPrinting.svelte';
	import FilamentTiles from '#lib/components/FilamentTiles.svelte';
	import InfoTip from '#lib/components/InfoTip.svelte';
	import { calendarDayLabel } from '#lib/components/plan-view.ts';
	import PhaseSuggest from '#lib/components/PhaseSuggest.svelte';

	const ctx = getBuildCtx();
	const step = $derived(ctx.view.build.setupStep);
	const deliveryDate = $derived(ctx.view.build.deliveryDate);
	/** Parts still to print with no weight at all: the filament estimate leaves them out. */
	const unweighed = $derived(new Set(filamentStats(ctx.view).flatMap((s) => s.unknownParts)).size);
	const last = $derived(ctx.view.activity[0]);
	const lastText = $derived(
		last
			? describeActivitySegments(last, ctx.view)
					.map((s) => s.text)
					.join('')
			: ''
	);
</script>

{#if step !== null && ctx.canEdit}
	<div class="card cont" data-testid="continue-setup">
		<div>
			<strong>Finish setting up this build</strong>
			<div class="muted">Template, options, colors, printer and export.</div>
		</div>
		<a class="btn primary" href={resolve('/(app)/builds/[id]/setup', { id: ctx.id })}
			>Continue setup (step {step} of 5)</a
		>
	</div>
{/if}
<PhaseSuggest />
<NowPrinting />
{#if deliveryDate}
	<p class="ov-note" data-testid="deliver-by">
		Deliver by <b class="num">{calendarDayLabel(deliveryDate)}</b>
	</p>
{/if}
<section class="ov-fil" aria-labelledby="fil-h">
	<div class="ov-fil-head">
		<h2 id="fil-h">Filament</h2>
		<InfoTip label="About filament figures">
			<p>
				Estimates use each part's BOM weight until you enter slicer grams for a plate, then the
				slicer grams (per run where a plate prints more than once). Filament used only counts
				finished prints you log (failures included); a plate marked printed with no grams logged
				counts at its estimate.
			</p>
		</InfoTip>
	</div>
	<FilamentTiles />
	{#if unweighed}
		<p class="ov-note" data-testid="overview-unweighed">
			{unweighed}
			{unweighed === 1 ? 'part has' : 'parts have'} no weight and
			{unweighed === 1 ? 'is' : 'are'} not counted in the filament estimate. Add a weight on the
			<a href={resolve('/(app)/builds/[id]/print', { id: ctx.id })}>Print tab</a>.
		</p>
	{/if}
</section>
{#if last}
	<p class="last" data-testid="last-change">
		<span class="last-t">Last change: {lastText}</span>
		<time datetime={last.at}>{ago(last.at, ctx.now)}</time>
		<a class="pill-link" href={resolve('/(app)/builds/[id]/activity', { id: ctx.id })}
			>All activity <span class="btn-arrow" aria-hidden="true">→</span></a
		>
	</p>
{/if}

<style>
	.ov-fil {
		display: grid;
		gap: var(--sp-4);
		min-width: 0;
	}
	.ov-fil-head {
		display: flex;
		align-items: center;
		gap: var(--sp-4);
	}
	.ov-note {
		margin: 0;
		color: var(--muted);
		font-size: var(--fs-md);
	}
	.ov-note b {
		color: var(--ink);
		font-weight: 600;
	}
	.last {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 12px;
		margin: 0;
		color: var(--muted);
		font-size: var(--fs-md);
	}
	.last-t {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.last time {
		white-space: nowrap;
	}
	.cont {
		grid-auto-flow: column;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		border-color: var(--accent);
	}
	@media (max-width: 760px) {
		.cont {
			grid-auto-flow: row;
		}
	}
</style>
