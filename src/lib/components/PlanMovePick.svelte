<script lang="ts">
	import type { PlanRow } from '#lib/domain/planner.ts';
	import type { PlanLive } from './plan-live.svelte.ts';
	import { positionChoices } from './plan-move-ui.ts';
	import { issueText } from '#lib/domain/plan-move.ts';

	/**
	 * "Move to…": pick a printer, then the place in its queue. The plate is pinned there and the rest of the
	 * plan flows around it. A printer that cannot print the plate is disabled with the reason; one that needs
	 * a yes (a manual printer, a filament marked not on hand) says so, and the confirm step follows the pick.
	 * Test ids: `plan-move-sheet`, `plan-move-printer` (`data-printer`), `plan-move-position`
	 * (`data-printer`, `data-position`).
	 */
	let {
		live,
		row,
		onpick
	}: {
		live: PlanLive;
		/** One of this build's plan rows (the plate that moves). */
		row: PlanRow;
		onpick: (printerId: string, position: number) => void;
	} = $props();

	const uid = $props.id();
	const lanes = $derived(live.full.lanes);
	/** The printer's name is already the row's heading: "Garage: bed size unknown" reads "Bed size unknown". */
	const bare = (name: string, text: string) =>
		text.startsWith(`${name}: `)
			? text[name.length + 2].toUpperCase() + text.slice(name.length + 3)
			: text;
	const printers = $derived(
		lanes.map((l) => ({
			id: l.printerId,
			name: l.name,
			check: live.checkMove({ plate: row.plate }, l.printerId),
			here: l.rows.some((r) => r.plate === row.plate && !r.buildId)
		}))
	);
	// svelte-ignore state_referenced_locally
	let chosen = $state(row.printerId);
	const lane = $derived(lanes.find((l) => l.printerId === chosen));
	const currentAt = $derived.by(() => {
		const q = (lane?.rows ?? []).filter((r) => !(r.plate === row.plate && !r.buildId));
		const mine = (lane?.rows ?? []).find((r) => r.plate === row.plate && !r.buildId);
		return mine ? q.filter((r) => r.start < mine.start).length : null;
	});
	const choices = $derived(
		positionChoices(lane?.rows ?? [], row.plate, live.tick, live.tz, currentAt)
	);
</script>

<div class="pmp" data-testid="plan-move-sheet">
	<p class="pmp-lead">
		Pick a printer, then where it goes in that printer's queue. The plate is pinned there and the
		rest of the plan flows around it. Nothing is sent to a printer.
	</p>
	<div class="pmp-printers" role="group" aria-label="Printer">
		{#each printers as p (p.id)}
			<button
				type="button"
				class="pmp-p"
				aria-pressed={chosen === p.id}
				aria-describedby="{uid}-{p.id}"
				disabled={!p.check.ok}
				data-testid="plan-move-printer"
				data-printer={p.id}
				onclick={() => (chosen = p.id)}
			>
				<b>{p.name}</b>
				<span id="{uid}-{p.id}" class="pmp-note" class:pmp-bad={!p.check.ok}>
					{#if !p.check.ok}{bare(
							p.name,
							issueText(p.check.hard)
						)}{:else if p.check.soft.length}Needs a check: {bare(
							p.name,
							p.check.soft[0].message
						)}{:else if p.here}This plate is here now{:else}Fits{/if}
				</span>
			</button>
		{/each}
	</div>
	<h3 class="pmp-h" id="{uid}-pos">Place on {lane?.name ?? 'the printer'}</h3>
	<ul class="pmp-pos" aria-labelledby="{uid}-pos">
		{#each choices as c (c.position)}
			<li>
				<button
					type="button"
					class="pmp-c"
					data-testid="plan-move-position"
					data-printer={chosen}
					data-position={c.position}
					disabled={c.current}
					onclick={() => onpick(chosen, c.position)}
				>
					<span>{c.label}</span>
					<span class="pmp-note">{c.current ? 'Where it is now' : c.detail}</span>
				</button>
			</li>
		{/each}
	</ul>
</div>

<style>
	.pmp {
		display: grid;
		gap: var(--sp-5);
		min-width: 0;
	}
	.pmp-lead {
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.pmp-printers,
	.pmp-pos {
		display: grid;
		gap: var(--sp-3);
		grid-template-columns: minmax(0, 1fr);
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.pmp-p,
	.pmp-c {
		display: grid;
		gap: var(--sp-1);
		width: 100%;
		min-height: 48px;
		padding: var(--sp-4) var(--sp-5);
		border: 1px solid var(--line);
		border-radius: var(--r-md);
		background: var(--card);
		color: var(--ink);
		font: inherit;
		text-align: left;
		cursor: pointer;
		overflow-wrap: anywhere;
	}
	.pmp-p[aria-pressed='true'] {
		border-color: var(--accent);
		box-shadow: inset 0 0 0 1px var(--accent);
		background: var(--accent-soft);
	}
	.pmp-p:disabled {
		cursor: not-allowed;
		border-style: dashed;
		background: transparent;
	}
	.pmp-c:disabled {
		cursor: default;
		background: var(--accent-soft);
	}
	.pmp-p:focus-visible,
	.pmp-c:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	.pmp-c:not(:disabled):hover {
		border-color: var(--accent);
	}
	.pmp-note {
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.pmp-bad {
		color: var(--bad);
	}
	.pmp-h {
		margin: var(--sp-2) 0 0;
		font-family: var(--f-display);
		font-size: var(--fs-lg);
	}
</style>
