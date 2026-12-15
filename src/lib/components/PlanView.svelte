<script lang="ts">
	import { page } from '$app/state';
	import { pinPlanned } from '#lib/client/api.ts';
	import type { PlanRow } from '#lib/domain/planner.ts';
	import { integrationsHrefFor, printersHrefFor } from '#lib/workspace-links.ts';
	import { getBuildCtx } from './build-context.svelte.ts';
	import type { PlanLive } from './plan-live.svelte.ts';
	import Icon from './Icon.svelte';
	import InfoTip from './InfoTip.svelte';
	import PlanRowMenu from './PlanRowMenu.svelte';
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

	const integrationsHref = $derived(
		integrationsHrefFor(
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
		<InfoTip label="How the plan works">
			Worked out live from your printers, their schedules and what is left to print, so it changes
			by itself as prints finish. Move a plate to hold it where you want it. Nothing is sent to a
			printer.
		</InfoTip>
		{#if store.loaded || store.printers.length}
			{#if inputs.printers.length}<PlanSettings {live} {printersHref} {onplate} />{/if}
		{/if}
	</div>

	{#if !store.loaded && !store.printers.length}
		<p class="empty" data-testid="plan-loading">Loading printers…</p>
	{:else if !inputs.printers.length}
		<p class="empty" data-testid="plan-no-printers">
			This workspace has no printers to plan for yet.
			{#if integrationsHref}
				Add one on the
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
				<a href={integrationsHref} data-testid="plan-add-printer-link">Integrations page</a>.{/if}
		</p>
	{:else}
		<PlanTimeline
			bind:this={timeline}
			{live}
			canAct={ctx.canEdit}
			startable={canStartRow}
			{pinnedHere}
			onstart={start}
			onpin={pin}
			onlist={showList}
		>
			{#snippet lead()}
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
			{/snippet}
		</PlanTimeline>

		<details class="plv-list" bind:open={listOpen}>
			<summary>List view</summary>
			<div class="plv-cards">
				{#each cards as c (c.lane.printerId)}
					{@const rows = full[c.lane.printerId] ? c.lane.rows : c.lane.rows.slice(0, 3)}
					{@const held = heldLine(c.state, c.busy, tick, tz)}
					{@const editable = ctx.canEdit && ctx.view.build.kind === 'build'}
					<article class="ds-rules" data-testid="plan-printer" data-printer={c.lane.printerId}>
						<header class="ds-rules__head plv-card-head">
							<h3>{c.lane.name}</h3>
							<span class="ds-facts">
								<span data-testid="plan-state">{held.text}</span>
								{#if c.state.notConnected && c.state.text !== 'Not connected'}
									<span class="ds-state ds-state--todo">Not connected</span>
								{/if}
								{#if held.rest.length}
									<span data-testid="plan-busy"
										>Busy with {held.rest
											.slice(0, 3)
											.map((b) => busyLabel(b, tick, tz))
											.join('; ')}{held.rest.length > 3
											? `; ${held.rest.length - 3} more`
											: ''}</span
									>
								{/if}
							</span>
						</header>
						{#if rows.length}
							<ol class="plv-rows">
								{#each rows as r, i (r.unitKey)}
									{@const wk = `${c.lane.printerId}|${r.unitKey}`}
									{@const pinned = pinnedHere(r, c.lane.printerId)}
									{@const canStartHere = i === 0 && c.canStart}
									<li class="plv-item" data-testid="plan-row" data-plate={r.plate}>
										<div class="ds-rules__row plv-row">
											<span class="plv-name"
												><strong class="plv-label">{r.label}</strong>{#if r.manual}<span
														class="ds-badge ds-badge--sm ds-badge--accent"
														data-testid="plan-hand">Moved by hand</span
													>{/if}</span
											>
											<span class="plv-when"
												><span class="plv-dur"
													>{durLabel(r.end - r.start)}{r.approx ? ' (about)' : ''}</span
												><span class="plv-sep">&#32;·&#32;</span><span class="plv-range"
													><b>{r.start <= tick + 60_000 ? 'now' : whenLabel(r.start, tick, tz)}</b>
													to {whenLabel(r.end, tick, tz)}</span
												></span
											>
											<span class="plv-acts">
												{#if canStartHere && editable}
													<button
														class="btn primary sm plv-start"
														type="button"
														data-testid="plan-start"
														onclick={() => start(r, c.lane.printerId)}>Start…</button
													>
												{/if}
												<span class="plv-desk">
													<InfoTip label="Why here: {r.label}">{r.reason}</InfoTip>
													{#if editable}
														{#if pinned}
															<button
																class="btn ghost sm plv-pin"
																type="button"
																data-testid="plan-unpin"
																aria-label="Unpin"
																aria-pressed="true"
																title="Unpin"
																disabled={busy}
																onclick={() => pin(r, c.lane.printerId, false)}
																><Icon name="pin" size={16} /></button
															>
														{:else}
															<button
																class="btn ghost sm plv-pin"
																type="button"
																data-testid="plan-pin"
																aria-label="Pin here"
																aria-pressed="false"
																title="Pin here"
																disabled={busy}
																onclick={() => pin(r, c.lane.printerId, true)}
																><Icon name="pin" size={16} /></button
															>
														{/if}
														<button
															class="btn ghost sm"
															type="button"
															data-testid="plan-move"
															onclick={() => move(r)}>Move…</button
														>
													{/if}
												</span>
												<span class="plv-ph">
													<PlanRowMenu
														label="Actions: {r.label}"
														items={[
															...(editable
																? [
																		{
																			label: 'Move…',
																			testid: 'plan-menu-move',
																			run: () => move(r)
																		},
																		pinned
																			? {
																					label: 'Unpin',
																					testid: 'plan-menu-unpin',
																					disabled: busy,
																					run: () => void pin(r, c.lane.printerId, false)
																				}
																			: {
																					label: 'Pin here',
																					testid: 'plan-menu-pin',
																					disabled: busy,
																					run: () => void pin(r, c.lane.printerId, true)
																				}
																	]
																: []),
															{
																label: 'Why here?',
																testid: 'plan-menu-why',
																run: () => (why[wk] = !why[wk])
															}
														]}
													/>
												</span>
											</span>
										</div>
										{#if why[wk]}<p class="ds-rules__sub plv-why" data-testid="plan-why-text">
												{r.reason}
											</p>{/if}
									</li>
								{/each}
							</ol>
							{#if c.lane.rows.length > 3}
								<div class="ds-rules__row plv-foot">
									<button
										class="btn ghost sm"
										type="button"
										data-testid="plan-full"
										aria-expanded={!!full[c.lane.printerId]}
										onclick={() => (full[c.lane.printerId] = !full[c.lane.printerId])}
										>{full[c.lane.printerId]
											? 'Show fewer'
											: `Show full plan (${c.lane.rows.length})`}</button
									>
								</div>
							{/if}
						{:else}
							<p class="ds-rules__row plv-none">Nothing planned for this printer.</p>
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
		gap: var(--sp-6);
		padding: var(--sp-6) 0;
	}
	.plv-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-3) var(--sp-5);
	}
	.plv-head h2 {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-xl);
	}
	/* Plan settings: the button and its one-line summary sit to the right of the title. */
	.plv-head > :global(.pst) {
		flex: 1 1 260px;
	}
	@media (min-width: 761px) {
		.plv-head > :global(.pst) {
			justify-content: flex-end;
		}
	}
	.plv-muted,
	.plv-note {
		margin: 0;
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	.plv-proj {
		margin: 0;
		font-size: var(--fs-base);
	}
	.plv-cards {
		display: grid;
		gap: var(--sp-6);
		grid-template-columns: minmax(0, 1fr);
	}
	.plv-card-head h3 {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-lg);
		font-weight: 600;
	}
	.plv-rows {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	/* Desktop: one line per plate: when | name | length | actions. */
	.plv-row {
		display: grid;
		grid-template-columns: 196px minmax(0, 1fr) auto auto;
		gap: var(--sp-6);
		padding-right: var(--sp-3);
	}
	.plv-when {
		display: contents;
		font-size: var(--fs-sm);
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}
	.plv-range {
		grid-column: 1;
		grid-row: 1;
		white-space: nowrap;
	}
	.plv-range b {
		color: var(--ink);
		font-weight: 600;
	}
	.plv-sep {
		display: none;
	}
	.plv-dur {
		grid-column: 3;
		grid-row: 1;
		white-space: nowrap;
	}
	.plv-name {
		grid-column: 2;
		grid-row: 1;
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0 var(--sp-4);
		min-width: 0;
	}
	.plv-label {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: var(--fs-md);
		font-weight: 600;
	}
	.plv-acts {
		grid-column: 4;
		grid-row: 1;
		display: flex;
		align-items: center;
		gap: var(--sp-2);
	}
	.plv-desk {
		display: inline-flex;
		align-items: center;
		gap: var(--sp-1);
	}
	.plv-ph {
		display: none;
	}
	.plv-pin {
		padding-inline: var(--sp-3);
	}
	.plv-pin[aria-pressed='true'] {
		background: var(--accent-soft);
	}
	.plv-why {
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.plv-foot {
		padding-block: var(--sp-1);
	}
	.plv-none {
		margin: 0;
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	@media (pointer: coarse) {
		.plv-desk :global(.btn) {
			min-height: 44px;
			min-width: 44px;
		}
		.plv-start,
		.plv-foot :global(.btn) {
			min-height: 44px;
		}
	}
	@media (min-width: 761px) {
		.plv-cards {
			grid-template-columns: repeat(auto-fill, minmax(640px, 1fr));
		}
	}
	/* Phone: name on the first line, the time on the second, the actions behind one "⋯". */
	@media (max-width: 760px) {
		.plv-row {
			grid-template-columns: minmax(0, 1fr) auto;
			gap: 0 var(--sp-3);
			padding-block: var(--sp-3);
			padding-right: var(--sp-2);
		}
		.plv-name {
			grid-column: 1;
			grid-row: 1;
		}
		.plv-label {
			overflow: visible;
			white-space: normal;
		}
		.plv-when {
			grid-column: 1;
			grid-row: 2;
			display: flex;
			flex-wrap: wrap;
			align-items: baseline;
			min-width: 0;
		}
		.plv-range {
			order: -1;
			grid-column: auto;
			grid-row: auto;
			white-space: normal;
		}
		.plv-dur {
			grid-column: auto;
			grid-row: auto;
		}
		.plv-dur::before {
			content: ' · ';
			white-space: pre;
		}
		.plv-acts {
			grid-column: 2;
			grid-row: 1 / 3;
		}
		.plv-desk {
			display: none;
		}
		.plv-ph {
			display: inline-flex;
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
		margin-bottom: var(--sp-4);
	}
</style>
