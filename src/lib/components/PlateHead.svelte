<script lang="ts">
	import { colorOrToken } from '#lib/printers/safe-color.ts';
	import type { Plate } from '#lib/domain/types.ts';
	import { printerStoreFor } from '#lib/client/printer-store.svelte.ts';
	import { plateForPlanned } from '#lib/domain/plate-time-on.ts';
	import { getBuildCtx, filLabel } from './build-context.svelte.ts';
	import { plateStatusWord, stateTone } from './plate-state.ts';
	import PlateControl from './PlateControl.svelte';
	import PlateGrams from './PlateGrams.svelte';
	import PlateTime from './PlateTime.svelte';
	import PlateFigureLine from './PlateFigureLine.svelte';
	import PlateRuns from './PlateRuns.svelte';
	import Swatch from './Swatch.svelte';

	/**
	 * The Print tab's heading of one plate (the first line of its ruled block): "Plate N · Name" in the
	 * display face, then one facts line led by the plate's state word (with the printer's percent and a
	 * small meter while one reports it): grams, time, filament, the printer ("next on …" from the plan or
	 * the planned printer), failed prints. On the right ONE primary action that fits the state and a
	 * "more" menu with everything else the heading offers (`PlateControl head`): Log a print…, the
	 * plate's other actions, print history, the statuses. Phone: title and actions on line one, facts on
	 * line two; the filament, printer and per-printer times drop there (they are in the plate's menu and
	 * the Plan view).
	 *
	 * Test ids: `plate-status` (the state word, `data-status`), `plate-start`, `plate-log-result`,
	 * `plate-more`, `plate-planned`, `plate-next-chip`, `plate-failed`, `plate-history-toggle` (menu item).
	 */
	let {
		plate,
		title,
		meta = '',
		nextOn = null,
		showPlan = false,
		historyCount = 0,
		historyOpen = false,
		onhistory
	}: {
		plate: Plate;
		/** "Plate 12 · Connectors". */
		title: string;
		/** The group's "3/5 printed" count, shown when it says more than the state word. */
		meta?: string;
		/** The printer the live plan puts this plate on next (null: none or no plan). */
		nextOn?: string | null;
		/** The workspace has printers: offer the planned-printer chip. */
		showPlan?: boolean;
		historyCount?: number;
		historyOpen?: boolean;
		onhistory: () => void;
	} = $props();

	const ctx = getBuildCtx();
	const store = printerStoreFor(ctx, ctx.view.build.organizationId, ctx.view.build.id);
	const status = $derived(plateStatusWord(ctx.view, plate));

	// "Printing 42%": a printer's job linked to this plate that reports progress.
	const job = $derived(
		store.jobs.find(
			(j) =>
				j.plateNumber === plate.number &&
				(j.status === 'printing' || j.status === 'paused') &&
				j.progress != null
		)
	);
	const pct = $derived(
		status === 'Printing' && job?.progress != null
			? Math.round(Math.min(100, Math.max(0, job.progress)))
			: null
	);

	const failed = $derived(
		ctx.view.runs.filter((r) => r.plateNumber === plate.number && r.result === 'Failed').length
	);
	// The filaments the plate's parts use, once each.
	const filaments = $derived.by(() => {
		const seen: string[] = [];
		const out: { key: string; hex: string; tpu: boolean; label: string }[] = [];
		for (const s of plate.parts) {
			const role = ctx.view.parts.find((p) => p.slug === s)?.role;
			const f = role ? ctx.filament(role) : undefined;
			if (!role || seen.includes(role)) continue;
			seen.push(role);
			out.push({ key: role, hex: colorOrToken(f?.hex), tpu: !!f?.tpu, label: filLabel(f, role) });
		}
		return out;
	});

	let planOpen = $state(false);
	const canPlan = $derived(
		showPlan && ctx.canEdit && ctx.view.build.kind === 'build' && !!ctx.view.planPrinters?.length
	);
	const plannedName = $derived(
		plate.plannedPrinterId
			? (ctx.view.planPrinters?.find((p) => p.id === plate.plannedPrinterId)?.name ?? null)
			: null
	);
	const menuExtras = $derived(
		historyCount
			? [
					{
						label: historyOpen ? 'Hide print history' : `Print history (${historyCount})`,
						testid: 'plate-history-toggle',
						ariaLabel: `${historyOpen ? 'Hide' : 'Show'} the print history of plate ${plate.number} (${historyCount})`,
						run: onhistory
					}
				]
			: []
	);
	const splitAt = $derived(title.indexOf(' · '));
	// "3/5 printed" is shown once something is done; "0/3" adds nothing next to a To print state.
	const showMeta = $derived(!!meta && !meta.startsWith('0/'));
	const planned = $derived(plateForPlanned(plate));
</script>

<header class="ds-rules__head ph">
	<h2 class="ph-title">
		{#if splitAt > 0}<span class="ph-no">{title.slice(0, splitAt)} ·</span>
			{title.slice(splitAt + 3)}{:else}{title}{/if}
	</h2>
	<div class="ds-facts ph-facts">
		<span class="ph-state">
			<span class="ds-state {stateTone(status)}" data-testid="plate-status" data-status={status}
				>{status}{pct != null ? ` ${pct}%` : ''}</span
			>
			{#if pct != null}<span class="ph-meter" aria-hidden="true"><i style="width:{pct}%"></i></span
				>{/if}
		</span>
		<PlateGrams {plate} plain />
		<PlateTime plate={planned} />
		<PlateRuns {plate} plain />
		{#if showMeta}<span class="num">{meta}</span>{/if}
		{#if failed}<span class="num" data-testid="plate-failed"
				>{failed} failed {failed === 1 ? 'print' : 'prints'}</span
			>{/if}
		<span class="ph-wide ph-fil">
			{#each filaments as f (f.key)}
				<span class="ph-fil1"><Swatch hex={f.hex} tpu={f.tpu} size="mini" />{f.label}</span>
			{/each}
		</span>
		<PlateFigureLine {plate} />
		{#if nextOn}
			<span class="ph-wide" data-testid="plate-next-chip">Next on {nextOn}</span>
		{/if}
		{#if showPlan && plannedName}
			{#if canPlan}
				<button
					class="ph-wide ph-plan"
					type="button"
					data-testid="plate-planned"
					aria-label="Planned for {plannedName}. Change the planned printer of plate {plate.number}"
					onclick={() => (planOpen = true)}>{plannedName}</button
				>
			{:else}
				<span class="ph-wide ph-plan" data-testid="plate-planned">→ {plannedName}</span>
			{/if}
		{/if}
	</div>
	<div class="ph-actions">
		<PlateControl {plate} head plan bind:planOpen {menuExtras} />
	</div>
</header>

<style>
	.ph {
		display: grid;
		grid-template-columns: minmax(0, auto) minmax(0, 1fr) auto;
		align-items: center;
		gap: var(--sp-1) var(--sp-7);
	}
	.ph-title {
		font-size: var(--fs-lg);
		line-height: 1.2;
		overflow-wrap: anywhere;
		scroll-margin-top: 72px;
	}
	.ph-no {
		color: var(--muted);
		font-weight: 500;
	}
	.ph-facts {
		gap: var(--sp-1) var(--sp-6);
		align-items: center;
	}
	.ph-state {
		display: inline-flex;
		align-items: center;
		gap: var(--sp-3);
	}
	.ph-meter {
		display: inline-block;
		width: 56px;
		height: 4px;
		border-radius: var(--r-pill);
		background: var(--line);
		overflow: hidden;
	}
	.ph-meter i {
		display: block;
		height: 100%;
		background: var(--run);
	}
	.ph-fil {
		display: inline-flex;
		flex-wrap: wrap;
		gap: var(--sp-1) var(--sp-5);
	}
	.ph-fil1 {
		display: inline-flex;
		align-items: center;
		gap: var(--sp-2);
		white-space: nowrap;
	}
	.ph-fil:empty {
		display: none;
	}
	/* The planned printer: plain text; a button (same action as before) for editors. */
	.ph-plan {
		appearance: none;
		background: none;
		border: 0;
		padding: 0;
		font: inherit;
		color: var(--ink);
		max-width: min(100%, 16rem);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		text-decoration: underline;
		text-decoration-color: color-mix(in srgb, currentColor 35%, transparent);
		text-underline-offset: 2px;
		cursor: pointer;
	}
	@media (pointer: coarse) {
		.ph-plan {
			padding-block: 14px;
			margin-block: -14px;
		}
	}
	.ph-actions {
		justify-self: end;
	}
	@media (max-width: 760px) {
		.ph {
			grid-template-columns: minmax(0, 1fr) auto;
			padding-block: var(--sp-3);
		}
		.ph-facts {
			grid-column: 1 / -1;
			grid-row: 2;
		}
		.ph-wide {
			display: none;
		}
		/* the per-printer times sit in a component of their own: hide them by their test id class */
		.ph-facts :global(.pfl) {
			display: none;
		}
	}
</style>
