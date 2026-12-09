<script lang="ts">
	import { page } from '$app/state';
	import { applyPlan, pinPlanned } from '#lib/client/api.ts';
	import type { PlanRow } from '#lib/domain/planner.ts';
	import { printersHrefFor } from '#lib/workspace-links.ts';
	import { getBuildCtx } from './build-context.svelte.ts';
	import type { PlanLive } from './plan-live.svelte.ts';
	import PlanSettings from './PlanSettings.svelte';
	import PlanTimeline from './PlanTimeline.svelte';
	import { onMount } from 'svelte';
	import PlanSheet from './PlanSheet.svelte';
	import StartOnPrinter from './StartOnPrinter.svelte';
	import {
		acceptAssignments,
		clockLabel,
		dateLabel,
		busyLabel,
		durLabel,
		heldLine,
		startTarget,
		whenLabel
	} from './plan-view.ts';
	import type { Plate } from '#lib/domain/types.ts';

	/**
	 * The Print tab's "Plan" view (print planner Phase 3c): the proposed plan, computed live in the browser
	 * from the build view and the printer store, never stored until someone accepts it. Phone: one card
	 * per printer with its next three prints. Desktop (1440 px and up): the same data as lanes over a
	 * 7-day axis with the attended windows shaded, above the cards. Viewers see it read-only.
	 * Nothing here ever sends anything to a printer. Test ids: `plan-view`, `plan-printer`, `plan-state`,
	 * `plan-row`, `plan-start`, `plan-pin`, `plan-move`, `plan-accept`, `plan-projected`, `plan-lanes`, `plan-full`.
	 * The settings (hours, printers, builds, filament, not planned, how it works) live in the Plan settings dialog.
	 */
	let { live, onplate }: { live: PlanLive; onplate?: (plate: number) => void } = $props();
	const ctx = getBuildCtx();
	const store = $derived(live.store);
	const tz = $derived(live.tz);
	const tick = $derived(live.tick);
	const inputs = $derived(live.inputs);
	const plan = $derived(live.plan);
	const cards = $derived(live.cards);
	const changes = $derived(live.changes);
	let showChanges = $state(false);
	const toAccept = $derived(acceptAssignments(plan, ctx.view));
	const anyRows = $derived(plan.lanes.some((l) => l.rows.length));
	const plateOf = (n: number) => ctx.view.plates.find((p) => p.number === n);
	const printersHref = $derived(
		printersHrefFor(
			(page.data as { teams?: { id: string; slug: string }[] }).teams,
			ctx.view.build.organizationId
		)
	);

	// ---- expand ("Show full plan"), per printer
	let full = $state<Record<string, boolean>>({});

	// ---- actions
	let busy = $state(false);
	async function accept() {
		if (busy || !toAccept.length) return;
		busy = true;
		await ctx.act(() => applyPlan(ctx.id, toAccept));
		busy = false;
	}
	async function acceptChanges() {
		if (busy || !changes.length) return;
		busy = true;
		await ctx.act(() =>
			applyPlan(
				ctx.id,
				changes.map((c) => ({ plate: c.plate, printerId: c.toId }))
			)
		);
		busy = false;
	}
	const printerName = (id: string) => store.printers.find((p) => p.id === id)?.name ?? 'a printer';
	async function pin(row: PlanRow, printerId: string, on: boolean) {
		if (busy) return;
		busy = true;
		await ctx.act(() => pinPlanned(ctx.id, [row.plate], printerId, on));
		busy = false;
	}
	let movePlate = $state<Plate | null>(null);
	let moveOpen = $state(false);
	function move(row: PlanRow) {
		movePlate = plateOf(row.plate) ?? null;
		moveOpen = !!movePlate;
	}
	let startFor = $state<{
		plate: number;
		slugs: string[];
		label: string;
		printerId: string;
	} | null>(null);
	let startOpen = $state(false);
	function start(row: PlanRow, printerId: string) {
		const pl = plateOf(row.plate);
		if (!pl) return;
		const t = startTarget(ctx.view, pl, row.unitKey);
		if (!t.slugs.length) return;
		startFor = { plate: pl.number, slugs: t.slugs, label: t.label, printerId };
		startOpen = true;
	}
	const pinnedHere = (row: PlanRow, printerId: string) => {
		const pl = plateOf(row.plate);
		return !!pl?.plannedPinned && pl.plannedPrinterId === printerId;
	};

	// The text list of printers: open on desktop, tucked under "List view" on a phone (the timeline covers it).
	let listOpen = $state(true);
	onMount(() => {
		listOpen = window.matchMedia('(min-width: 761px)').matches;
	});
	function showList() {
		listOpen = true;
		queueMicrotask(() =>
			document.querySelector('.plv-list')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
		);
	}
	/** Only the first print of a free printer can start from the timeline, like the card's Start…. */
	const canStartRow = (row: PlanRow) => {
		const c = cards.find((x) => x.lane.printerId === row.printerId);
		return !!c && c.canStart && c.lane.rows[0]?.unitKey === row.unitKey;
	};
</script>

<section class="plv" data-testid="plan-view" aria-labelledby="plv-t">
	<div class="plv-head">
		<h2 id="plv-t">Plan</h2>
		<p class="plv-lead">
			A proposal, worked out live from your printers, their schedules and what is left to print.
			Nothing is sent to a printer.
		</p>
	</div>

	{#if !store.loaded && !store.printers.length}
		<p class="empty" data-testid="plan-loading">Loading printers…</p>
	{:else if !inputs.printers.length}
		<p class="empty" data-testid="plan-no-printers">
			This workspace has no printers to plan for yet.
			{#if printersHref}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
				Add one on the <a href={printersHref}>Printers page</a>.{/if}
		</p>
	{:else}
		{#if changes.length}
			<div class="plv-changed" data-testid="plan-changed" role="status">
				<p class="plv-changed-t">
					The plan has changed since it was accepted: {changes.length} plate{changes.length === 1
						? ''
						: 's'} would move.
				</p>
				<div class="plv-acts">
					<button
						class="btn sm ghost"
						type="button"
						data-testid="plan-changed-show"
						aria-expanded={showChanges}
						onclick={() => (showChanges = !showChanges)}>{showChanges ? 'Hide' : 'Show'}</button
					>
					{#if ctx.canEdit && ctx.view.build.kind === 'build'}
						<button
							class="btn sm primary"
							type="button"
							data-testid="plan-changed-accept"
							disabled={busy}
							onclick={acceptChanges}>Accept the new plan</button
						>
					{/if}
				</div>
				{#if showChanges}
					<ul class="plv-changed-list" data-testid="plan-changed-list">
						{#each changes as c (c.plate)}
							<li>Plate {c.plate}: {printerName(c.fromId)} to {c.toName}</li>
						{/each}
					</ul>
				{/if}
			</div>
		{/if}
		<div class="plv-bar">
			<p class="plv-proj" data-testid="plan-projected">
				{#if plan.projectedFinish != null}
					Projected: all plates done <strong>{dateLabel(plan.projectedFinish, tz)}</strong>
					<span class="plv-muted">{clockLabel(plan.projectedFinish, tz)}</span>{#if !plan.complete}
						<span class="plv-muted"> (plates that can be planned)</span>{/if}
				{:else if anyRows}
					Projected: nothing left to wait for.
				{:else}
					Nothing left to plan.
				{/if}
			</p>
			{#if ctx.canEdit && ctx.view.build.kind === 'build'}
				<button
					class="btn primary"
					type="button"
					data-testid="plan-accept"
					disabled={busy || !toAccept.length}
					onclick={accept}
					>{toAccept.length
						? `Accept plan (${toAccept.length} plate${toAccept.length === 1 ? '' : 's'})`
						: anyRows
							? 'Plan accepted'
							: 'Accept plan'}</button
				>
			{/if}
		</div>

		<PlanSettings {live} {printersHref} {onplate} />

		<PlanTimeline
			{live}
			canAct={ctx.canEdit}
			startable={canStartRow}
			{pinnedHere}
			onstart={start}
			onpin={pin}
			onmove={move}
			onlist={showList}
		/>

		<details class="plv-list" bind:open={listOpen}>
			<summary>List view</summary>
			<div class="plv-cards">
				{#each cards as c (c.lane.printerId)}
					{@const rows = full[c.lane.printerId] ? c.lane.rows : c.lane.rows.slice(0, 3)}
					{@const held = heldLine(c.state, c.busy, tick, tz)}
					<article class="plv-card" data-testid="plan-printer" data-printer={c.lane.printerId}>
						<header class="plv-card-head">
							<h3>{c.lane.name}</h3>
							<span class="plv-state" data-testid="plan-state">{held.text}</span>
							{#if c.state.notConnected && c.state.text !== 'Not connected'}
								<span class="plv-tag">Not connected</span>
							{/if}
						</header>
						{#if held.rest.length}
							<p class="plv-busy" data-testid="plan-busy">
								Busy with {held.rest
									.slice(0, 3)
									.map((b) => busyLabel(b, tick, tz))
									.join('; ')}{held.rest.length > 3 ? `; ${held.rest.length - 3} more` : ''}
							</p>
						{/if}
						{#if rows.length}
							<ol class="plv-rows">
								{#each rows as r, i (r.unitKey)}
									<li class="plv-row" data-testid="plan-row" data-plate={r.plate}>
										<div class="plv-r1">
											<strong>{r.label}</strong>
											<span class="plv-dur"
												>{durLabel(r.end - r.start)}{r.approx ? ' (about)' : ''}</span
											>
										</div>
										<div class="plv-r2">
											Starts {r.start <= tick + 60_000 ? 'now' : whenLabel(r.start, tick, tz)} · done
											{whenLabel(r.end, tick, tz)}
										</div>
										<p class="plv-why">{r.reason}</p>
										{#if ctx.canEdit && ctx.view.build.kind === 'build'}
											<div class="plv-acts">
												{#if i === 0 && c.canStart}
													<button
														class="btn go"
														type="button"
														data-testid="plan-start"
														onclick={() => start(r, c.lane.printerId)}
														>Start… <span class="btn-arrow" aria-hidden="true">→</span></button
													>
												{/if}
												{#if pinnedHere(r, c.lane.printerId)}
													<button
														class="btn sm ghost"
														type="button"
														data-testid="plan-pin"
														aria-pressed="true"
														disabled={busy}
														onclick={() => pin(r, c.lane.printerId, false)}
														>Pinned here · Unpin</button
													>
												{:else}
													<button
														class="btn sm ghost"
														type="button"
														data-testid="plan-pin"
														aria-pressed="false"
														disabled={busy}
														onclick={() => pin(r, c.lane.printerId, true)}
														>Pin to this printer</button
													>
												{/if}
												<button
													class="btn sm ghost"
													type="button"
													data-testid="plan-move"
													onclick={() => move(r)}>Move to…</button
												>
											</div>
										{/if}
									</li>
								{/each}
							</ol>
							{#if c.lane.rows.length > 3}
								<button
									class="btn sm ghost plv-full"
									type="button"
									data-testid="plan-full"
									aria-expanded={!!full[c.lane.printerId]}
									onclick={() => (full[c.lane.printerId] = !full[c.lane.printerId])}
									>{full[c.lane.printerId]
										? 'Show fewer'
										: `Show full plan (${c.lane.rows.length})`}</button
								>
							{/if}
						{:else}
							<p class="plv-none">Nothing planned for this printer.</p>
						{/if}
					</article>
				{/each}
			</div>
		</details>

		{#if inputs.printingSomewhere.length}
			<p class="plv-note" data-testid="plan-somewhere">
				Printing on a printer that is not tracked here: {inputs.printingSomewhere
					.map((s) => `plate ${s.plate} (done ${whenLabel(s.until, tick, tz)})`)
					.join(', ')}.
			</p>
		{/if}
	{/if}
</section>

{#if ctx.canEdit}
	{#if movePlate}<PlanSheet bind:open={moveOpen} plate={movePlate} pin />{/if}
	{#if startFor}
		<StartOnPrinter
			bind:open={startOpen}
			slugs={startFor.slugs}
			plateNumber={startFor.plate}
			label={startFor.label}
			preselect={startFor.printerId}
		/>
	{/if}
{/if}

<style>
	.plv {
		display: grid;
		gap: var(--sp-8);
		padding: var(--sp-8) 0;
	}
	.plv-head h2 {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-xl);
	}
	.plv-lead,
	.plv-muted,
	.plv-note {
		margin: 0;
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	.plv-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--sp-6) var(--sp-8);
	}
	.plv-proj {
		margin: 0;
		font-size: var(--fs-base);
	}
	.plv-changed {
		display: grid;
		gap: var(--sp-4);
		padding: var(--sp-6) var(--sp-8);
		border: 1px solid var(--line);
		border-left: 4px solid var(--plan-bar-edge);
		border-radius: var(--r-xl);
		background: var(--card);
	}
	.plv-changed-t {
		margin: 0;
		font-size: var(--fs-base);
	}
	.plv-changed-list {
		margin: 0;
		padding-left: var(--sp-9);
		font-size: var(--fs-sm);
		display: grid;
		gap: var(--sp-2);
	}
	.plv-cards {
		display: grid;
		gap: var(--sp-8);
		grid-template-columns: minmax(0, 1fr);
	}
	.plv-card {
		border: 1px solid var(--line);
		border-radius: var(--r-xl);
		background: var(--card);
		padding: var(--sp-8);
		display: grid;
		gap: var(--sp-6);
		align-content: start;
		min-width: 0;
	}
	.plv-card-head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: var(--sp-2) var(--sp-6);
	}
	.plv-card-head h3 {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-lg);
	}
	.plv-state {
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.plv-tag {
		font-size: var(--fs-xs);
		color: var(--muted);
		border: 1px solid var(--line);
		border-radius: var(--r-pill);
		padding: 0 var(--sp-4);
	}
	.plv-rows {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--sp-6);
	}
	.plv-row {
		display: grid;
		gap: var(--sp-2);
		padding-top: var(--sp-6);
		border-top: 1px solid var(--line);
	}
	.plv-r1 {
		display: flex;
		justify-content: space-between;
		gap: var(--sp-6);
	}
	.plv-dur,
	.plv-r2 {
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.plv-why {
		margin: 0;
		font-size: var(--fs-sm);
	}
	.plv-acts {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-4);
		margin-top: var(--sp-2);
	}
	.plv-full {
		justify-self: start;
	}
	.plv-none {
		margin: 0;
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	.plv-busy {
		margin: 0;
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	@media (min-width: 761px) {
		.plv-cards {
			grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
		}
	}
	.plv-list > summary {
		cursor: pointer;
		min-height: 32px;
		font-family: var(--f-display);
		font-size: var(--fs-lg);
		font-weight: 600;
	}
	.plv-list[open] > summary {
		margin-bottom: var(--sp-5);
	}
</style>
