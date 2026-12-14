<script lang="ts">
	import { page } from '$app/state';
	import { pinPlanned } from '#lib/client/api.ts';
	import type { PlanRow } from '#lib/domain/planner.ts';
	import { printersHrefFor } from '#lib/workspace-links.ts';
	import { getBuildCtx } from './build-context.svelte.ts';
	import type { PlanLive } from './plan-live.svelte.ts';
	import PlanSettings from './PlanSettings.svelte';
	import PlanTimeline from './PlanTimeline.svelte';
	import { onMount } from 'svelte';
	import StartOnPrinter from './StartOnPrinter.svelte';
	import {
		clockLabel,
		dateLabel,
		busyLabel,
		durLabel,
		heldLine,
		startTarget,
		whenLabel
	} from './plan-view.ts';

	/**
	 * The Print tab's "Plan" view (print planner Phase 3c): the proposed plan, computed live in the browser
	 * from the build view and the printer store. There is nothing to accept: the plan simply follows what is
	 * left to print, and only a pin (a plate held on a printer, or moved by hand) is stored. Phone: one card
	 * per printer with its next three prints. Desktop (1440 px and up): the same data as lanes over a
	 * 7-day axis with the attended windows shaded, above the cards. Viewers see it read-only.
	 * Nothing here ever sends anything to a printer. Test ids: `plan-view`, `plan-printer`, `plan-state`,
	 * `plan-row`, `plan-start`, `plan-pin`, `plan-unpin`, `plan-move`, `plan-hand` (the "moved by hand" tag),
	 * `plan-projected`, `plan-lanes`, `plan-full`.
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
	// "i" next to a row: why the planner put it there
	let why = $state<Record<string, boolean>>({});

	// ---- actions
	let busy = $state(false);
	async function pin(row: PlanRow, printerId: string, on: boolean) {
		if (busy) return;
		busy = true;
		await ctx.act(() =>
			on ? pinPlanned(ctx.id, [row.plate], printerId) : live.unpin([row.plate])
		);
		busy = false;
	}
	let timeline = $state<PlanTimeline>();
	/** "Move…" on a list row: the same sheet as a tap on the block (printer and place, Swap with…, Unpin). */
	const move = (row: PlanRow) => timeline?.openFor(row, 'move');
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
		// A saved pin (plain or manual). `row.pinned` is no use: `planStable` pins every kept row to its printer.
		if (row.manual) return true;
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
			Worked out live from your printers, their schedules and what is left to print, so it changes
			by itself as prints finish. Move a plate to hold it where you want it. Nothing is sent to a
			printer.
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
		<div class="plv-bar">
			<p class="plv-proj" data-testid="plan-projected">
				{#if plan.projectedFinish != null}
					Projected: all plates done <strong>{dateLabel(plan.projectedFinish, tz)}</strong>
					<span class="plv-muted"
						>{clockLabel(plan.projectedFinish, tz)}{plan.complete
							? ''
							: ' (plates that can be planned)'}</span
					>
				{:else if anyRows}
					Projected: nothing left to wait for.
				{:else}
					Nothing left to plan.
				{/if}
			</p>
		</div>

		<PlanSettings {live} {printersHref} {onplate} />

		<PlanTimeline
			bind:this={timeline}
			{live}
			canAct={ctx.canEdit}
			startable={canStartRow}
			{pinnedHere}
			onstart={start}
			onpin={pin}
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
									{@const wk = `${c.lane.printerId}|${r.unitKey}`}
									<li class="plv-row" data-testid="plan-row" data-plate={r.plate}>
										<div class="plv-line">
											<strong class="plv-name">{r.label}</strong>
											<button
												type="button"
												class="plv-i"
												aria-label="Why here: {r.label}"
												aria-expanded={!!why[wk]}
												data-testid="plan-why"
												onclick={() => (why[wk] = !why[wk])}>i</button
											>

											<span class="plv-when"
												>{durLabel(r.end - r.start)}{r.approx ? ' (about)' : ''} · {r.start <=
												tick + 60_000
													? 'now'
													: whenLabel(r.start, tick, tz)} to {whenLabel(r.end, tick, tz)}</span
											>
											{#if r.manual}<span class="plv-hand" data-testid="plan-hand"
													>Moved by hand</span
												>{/if}
										</div>
										{#if why[wk]}<p class="plv-why">{r.reason}</p>{/if}
										{#if ctx.canEdit && ctx.view.build.kind === 'build'}
											<div class="plv-acts">
												{#if i === 0 && c.canStart}
													<button
														class="plv-act plv-go"
														type="button"
														data-testid="plan-start"
														onclick={() => start(r, c.lane.printerId)}>Start…</button
													>
												{/if}
												{#if pinnedHere(r, c.lane.printerId)}
													<button
														class="plv-act"
														type="button"
														data-testid="plan-unpin"
														disabled={busy}
														onclick={() => pin(r, c.lane.printerId, false)}>Unpin</button
													>
												{:else}
													<button
														class="plv-act"
														type="button"
														data-testid="plan-pin"
														disabled={busy}
														onclick={() => pin(r, c.lane.printerId, true)}>Pin here</button
													>
												{/if}
												<button
													class="plv-act"
													type="button"
													data-testid="plan-move"
													onclick={() => move(r)}>Move…</button
												>
											</div>
										{/if}
									</li>
								{/each}
							</ol>
							{#if c.lane.rows.length > 3}
								<button
									class="plv-act plv-full"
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
	.plv-cards {
		display: grid;
		gap: var(--sp-6) var(--sp-10);
		grid-template-columns: minmax(0, 1fr);
	}
	.plv-card {
		display: grid;
		align-content: start;
		min-width: 0;
		border-top: 2px solid var(--line);
		padding-top: var(--sp-3);
	}
	.plv-card-head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: var(--sp-1) var(--sp-5);
	}
	.plv-card-head h3 {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-md);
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
		margin: var(--sp-2) 0 0;
		padding: 0;
	}
	.plv-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0 var(--sp-4);
		padding: var(--sp-1) 0;
		border-top: 1px solid var(--line);
	}
	.plv-line {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0 var(--sp-4);
		min-width: 0;
		flex: 1 1 16rem;
	}
	.plv-name {
		font-size: var(--fs-sm);
	}
	.plv-when {
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.plv-why {
		flex: 1 1 100%;
		order: 3;
		margin: 0 0 var(--sp-2);
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.plv-hand {
		display: inline-block;
		padding: 0 var(--sp-4);
		border: 1px solid var(--plan-bar-edge);
		border-radius: var(--r-pill);
		background: var(--plan-bar-pinned);
		font-size: var(--fs-xs);
		font-weight: 600;
		white-space: nowrap;
	}
	.plv-i {
		width: 22px;
		height: 22px;
		padding: 0;
		border: 1px solid var(--line);
		border-radius: 50%;
		background: transparent;
		color: var(--muted);
		font: italic 700 var(--fs-xs) / 1 var(--f-body, inherit);
		cursor: pointer;
	}
	.plv-i[aria-expanded='true'] {
		background: var(--accent-soft);
		color: var(--ink);
	}
	.plv-acts {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-1);
		margin-left: auto;
	}
	.plv-act {
		min-height: 30px;
		padding: 0 var(--sp-4);
		border: 0;
		border-radius: var(--r-md);
		background: transparent;
		color: var(--accent);
		font: inherit;
		font-size: var(--fs-sm);
		font-weight: 600;
		cursor: pointer;
	}
	.plv-act:hover:not(:disabled) {
		background: var(--accent-soft);
	}
	.plv-act:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.plv-go {
		background: var(--accent);
		color: var(--paper);
	}
	.plv-go:hover:not(:disabled) {
		background: var(--accent);
		filter: brightness(1.08);
	}
	.plv-act:focus-visible,
	.plv-i:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}
	.plv-full {
		justify-self: start;
	}
	.plv-none {
		margin: var(--sp-2) 0 0;
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	.plv-busy {
		margin: 0;
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	@media (pointer: coarse) {
		.plv-act,
		.plv-i {
			min-height: 44px;
			min-width: 44px;
		}
		.plv-i {
			width: 44px;
			margin-block: -11px;
			border: 0;
			background: transparent;
		}
		.plv-acts {
			flex: 1 1 100%;
			justify-content: flex-end;
		}
	}
	@media (min-width: 761px) {
		.plv-cards {
			grid-template-columns: repeat(auto-fill, minmax(420px, 1fr));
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
