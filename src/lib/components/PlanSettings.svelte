<script lang="ts">
	import { page } from '$app/state';
	import { getBuildCtx } from './build-context.svelte.ts';
	import type { PlanLive } from './plan-live.svelte.ts';
	import PlanBuildOrder from './PlanBuildOrder.svelte';
	import PlanCalendar from './PlanCalendar.svelte';
	import PlanNotPlanned from './PlanNotPlanned.svelte';
	import PlanPrinters from './PlanPrinters.svelte';
	import { prefOptions } from './plan-prefs.ts';
	import PlanUsualHours from './PlanUsualHours.svelte';
	import PlanWaiting from './PlanWaiting.svelte';
	import { hoursSummary } from './plan-calendar.ts';
	import { waitGroups } from './plan-view.ts';

	/**
	 * "Plan settings": a button at the top of the Plan view with a one-line summary, opening a dialog (a
	 * sheet on phones, a centred modal from 761 px) with three tabs: Hours (the week calendar and, for
	 * editors, the usual weekly hours), Builds (the workspace's plan order) and Printers (slots, TPU and
	 * changeover). The store reloads on every save, so the plan behind the dialog re-plans as you go.
	 * Test ids: `plan-settings-open`, `plan-settings`, `ps-tab-hours|builds|printers`, `ps-hours-week`,
	 * `ps-hours-usual`.
	 */
	let {
		live,
		printersHref,
		onplate
	}: { live: PlanLive; printersHref: string | null; onplate?: (plate: number) => void } = $props();
	const ctx = getBuildCtx();
	const uid = $props.id();
	const store = $derived(live.store);
	// Printer hours, date overrides and the build order are refused for a demo sandbox user by the server.
	const canEdit = $derived(ctx.canEdit && (page.data as { isDemo?: boolean }).isDemo !== true);

	function zone(): string {
		try {
			return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
		} catch {
			return 'UTC';
		}
	}
	const tz = zone();
	const cal = $derived(
		store.printers.map((p) => ({ id: p.id, name: p.name, schedule: p.planner.schedule }))
	);
	const builds = $derived(live.order?.length ?? 1);
	const summary = $derived(hoursSummary(cal, live.tick, tz, builds));

	type Tab = 'hours' | 'printers' | 'builds' | 'filament' | 'notplanned' | 'how';
	const TABS: { id: Tab; label: string }[] = [
		{ id: 'hours', label: 'Hours' },
		{ id: 'printers', label: 'Printers' },
		{ id: 'builds', label: 'Builds' },
		{ id: 'filament', label: 'Filament' },
		{ id: 'notplanned', label: 'Not planned' },
		{ id: 'how', label: 'How it works' }
	];

	// What the plan leaves out, counted so nothing is hidden silently.
	const waitPlates = $derived(
		new Set(waitGroups(live.plan.waiting, ctx.view).flatMap((g) => g.plates.map((p) => p.plate)))
			.size
	);
	const cantCount = $derived(live.plan.unplaced.length);
	const beyondCount = $derived(live.plan.beyondHorizon.length);
	let tab = $state<Tab>('hours');
	let sub = $state<'week' | 'usual'>('week');

	let dlg = $state<HTMLDialogElement>();
	let open = $state(false);
	let trigger: HTMLElement | null = null;
	/** Open the dialog, on a tab when given. */
	export function show(to?: Tab) {
		if (to) tab = to;
		trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		open = true;
	}
	$effect(() => {
		if (!dlg) return;
		if (open && !dlg.open) dlg.showModal();
		else if (!open && dlg.open) dlg.close();
	});
	function onclose() {
		open = false;
		if (trigger?.isConnected) trigger.focus();
		trigger = null;
	}

	/** Arrow keys move between tabs (roving tabindex). */
	function tabKey(
		e: KeyboardEvent,
		list: readonly string[],
		cur: string,
		set: (id: string) => void
	) {
		const i = list.indexOf(cur);
		const last = list.length - 1;
		const next: Record<string, number> = {
			ArrowRight: i === last ? 0 : i + 1,
			ArrowLeft: i === 0 ? last : i - 1,
			Home: 0,
			End: last
		};
		if (!(e.key in next)) return;
		e.preventDefault();
		set(list[next[e.key]]);
		queueMicrotask(() =>
			(e.currentTarget as HTMLElement).parentElement
				?.querySelector<HTMLElement>('[aria-selected="true"]')
				?.focus()
		);
	}
	const reload = () => void store.load();
</script>

<div class="pst" data-testid="plan-settings-bar">
	<button
		type="button"
		class="btn pst-open"
		aria-haspopup="dialog"
		data-testid="plan-settings-open"
		onclick={() => show()}>Plan settings</button
	>
	<span class="pst-sum" data-testid="plan-settings-summary">{summary}</span>
	{#if waitPlates || cantCount || beyondCount}
		<p class="pst-counts" data-testid="plan-settings-counts">
			{#if waitPlates}<button
					type="button"
					class="pst-count"
					data-testid="count-filament"
					onclick={() => show('filament')}
					>{waitPlates} {waitPlates === 1 ? 'plate' : 'plates'} waiting for filament</button
				>{/if}{#if cantCount}{#if waitPlates}
					·
				{/if}<button
					type="button"
					class="pst-count"
					data-testid="count-cant"
					onclick={() => show('notplanned')}>{cantCount} can't be planned</button
				>{/if}{#if beyondCount}{#if waitPlates || cantCount}
					·
				{/if}<button
					type="button"
					class="pst-count"
					data-testid="count-beyond"
					onclick={() => show('notplanned')}>{beyondCount} too far out</button
				>{/if}
		</p>
	{/if}
</div>

<dialog
	bind:this={dlg}
	class="ds-modal ds-modal--sheet pst-modal"
	aria-labelledby="{uid}-t"
	data-testid="plan-settings"
	{onclose}
	onclick={(e) => e.target === dlg && (open = false)}
>
	{#if open}
		<header class="ds-modal__head pst-head">
			<h2 id="{uid}-t">Plan settings</h2>
			<button class="pst-x" type="button" aria-label="Close" onclick={() => (open = false)}
				>×</button
			>
		</header>
		<div class="ds-modal__body pst-body">
			<div class="pst-tabs" role="tablist" aria-label="Plan settings">
				{#each TABS as t (t.id)}
					<button
						type="button"
						role="tab"
						class="pst-tab"
						id="{uid}-tab-{t.id}"
						aria-selected={tab === t.id}
						aria-controls="{uid}-panel"
						tabindex={tab === t.id ? 0 : -1}
						data-testid="ps-tab-{t.id}"
						onclick={() => (tab = t.id)}
						onkeydown={(e) =>
							tabKey(
								e,
								TABS.map((x) => x.id),
								tab,
								(id) => (tab = id as Tab)
							)}>{t.label}</button
					>
				{/each}
			</div>

			<div
				id="{uid}-panel"
				class="pst-panel"
				role="tabpanel"
				aria-labelledby="{uid}-tab-{tab}"
				tabindex="-1"
			>
				{#if tab === 'hours'}
					{#if canEdit}
						<div class="pst-sub" role="group" aria-label="Hours">
							<button
								type="button"
								class="pst-subtab"
								aria-pressed={sub === 'week'}
								data-testid="ps-hours-week"
								onclick={() => (sub = 'week')}>This week</button
							>
							<button
								type="button"
								class="pst-subtab"
								aria-pressed={sub === 'usual'}
								data-testid="ps-hours-usual"
								onclick={() => (sub = 'usual')}>Usual hours</button
							>
						</div>
					{/if}
					<div hidden={sub !== 'week' && canEdit}>
						<PlanCalendar
							printers={store.printers}
							{canEdit}
							now={live.tick}
							viewerTz={tz}
							hideTitle
							onusual={() => (sub = 'usual')}
							onsaved={reload}
						/>
					</div>
					{#if canEdit && sub === 'usual'}
						<PlanUsualHours printers={store.printers} viewerTz={tz} onsaved={reload} />
					{/if}
				{:else if tab === 'builds'}
					{#if builds > 1}
						<PlanBuildOrder {live} />
					{:else}
						<p class="pst-note" data-testid="plan-builds-single">
							Only this build is being planned right now.
						</p>
					{/if}
				{:else if tab === 'filament'}
					<PlanWaiting
						{live}
						onplate={(n) => {
							open = false;
							onplate?.(n);
						}}
					/>
				{:else if tab === 'notplanned'}
					<PlanNotPlanned {live} />
				{:else if tab === 'how'}
					<div class="pst-how" data-testid="plan-how">
						<p>
							It is a quick estimate, not a solver. It plans the whole build, as far out as it takes
							(it stops only at a safety limit of a year). It fills each printer in turn with the
							print that wastes the least time waiting for someone, and prefers the printer that
							prints a plate fastest. When the workspace has other active builds they share the
							printers: the first build goes first and the others fill the gaps. It does not know
							about failed prints or spool swaps, or who is tending which printer. There is nothing
							to accept: the plan simply follows what is left to print and changes as prints finish
							early or late.
						</p>
						<p>
							You can change it by hand. Drag a plate on the timeline to another printer or another
							place in a printer's queue (or open it and use "Print this next", "Move to…" or "Swap
							with…", which also work on a phone). A plate you move is pinned there and the rest of
							the plan flows around it; "Unpin" lets the plan decide again. A swap trades two plates
							of the same filament color and about the same time, so the loaded filament stays. A
							move that breaks a rule (a plate too big for the bed, TPU on a printer that does not
							print it) is refused with the reason; one that only deserves a look asks you to
							confirm.
						</p>
						<p>
							Under Printers you can tell the plan what each printer prefers ("Prefer TPU on this
							one"): materials, colors, color slots or parts. It is a preference, not a rule: the
							plan favors that printer for a matching plate, but uses another one when it would
							finish the plate more than four hours sooner, and the plate's details say why.
						</p>
						<p>
							It does know about filament. As it places prints it keeps a running total of the grams
							left of each color (the Filament card's own numbers: the spools you entered minus what
							you used). A plate that would use more than is left is not planned: it waits in
							"Waiting for filament" with how much is left. A color with no stock entered is never
							counted as short. Mark a color "Not on hand" (on the Overview's Filament card or right
							here) and the plan skips prints that need it: until the date you give, counted from
							local midnight, or, with no date, until you switch it back. Each build counts its own
							spools.
						</p>
					</div>
				{:else}
					<PlanPrinters
						printers={store.printers}
						{canEdit}
						viewerTz={tz}
						{printersHref}
						prefOptions={prefOptions(live.units, ctx.view)}
						onsaved={reload}
					/>
				{/if}
			</div>
		</div>
		<footer class="ds-modal__foot">
			<button
				class="btn primary"
				type="button"
				data-testid="plan-settings-done"
				onclick={() => (open = false)}>Done</button
			>
		</footer>
	{/if}
</dialog>

<style>
	.pst {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-3) var(--sp-5);
		min-width: 0;
	}
	.pst-open {
		min-height: 44px;
	}
	.pst-sum {
		min-width: 0;
		flex: 1 1 14ch;
		font-size: var(--fs-sm);
		color: var(--muted);
		overflow-wrap: anywhere;
	}
	.pst-modal {
		width: min(960px, calc(100vw - 32px));
		min-width: 0;
	}
	@media (max-width: 760px) {
		.pst-modal {
			width: 100%;
			height: calc(100dvh - var(--sp-8));
		}
	}
	.pst-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--sp-4);
	}
	.pst-head h2 {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-xl);
	}
	.pst-x {
		border: 0;
		background: transparent;
		color: var(--muted);
		font-size: var(--fs-xl);
		line-height: 1;
		padding: var(--sp-2) var(--sp-5);
		cursor: pointer;
	}
	.pst-body {
		display: grid;
		gap: var(--sp-6);
		min-width: 0;
		align-content: start;
	}
	.pst-tabs {
		overflow-x: auto;
		scrollbar-width: thin;
	}
	.pst-tabs .pst-tab {
		flex: 1 0 auto;
		white-space: nowrap;
	}
	.pst-how {
		display: grid;
		gap: var(--sp-5);
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.pst-how p {
		margin: 0;
	}
	.pst-counts {
		flex: 1 0 100%;
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.pst-count {
		border: 0;
		padding: var(--sp-2) 0;
		background: none;
		color: var(--ink);
		font: inherit;
		text-decoration: underline;
		cursor: pointer;
		min-height: 32px;
	}
	.pst-tabs,
	.pst-sub {
		display: flex;
		gap: var(--sp-2);
		padding: var(--sp-2);
		border-radius: var(--r-md);
		background: var(--accent-soft);
	}
	.pst-sub {
		width: fit-content;
		max-width: 100%;
		margin-bottom: var(--sp-5);
	}
	.pst-tab,
	.pst-subtab {
		white-space: nowrap;
		flex: 1 1 0;
		min-height: 44px;
		padding: 0 var(--sp-5);
		border: 0;
		border-radius: var(--r-md);
		background: transparent;
		color: var(--ink);
		font: inherit;
		font-weight: 600;
		cursor: pointer;
	}
	.pst-tab[aria-selected='true'],
	.pst-subtab[aria-pressed='true'] {
		background: var(--card);
		color: var(--accent);
		box-shadow: inset 0 0 0 1px var(--accent);
	}
	.pst-tab:focus-visible,
	.pst-subtab:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	.pst-panel {
		min-width: 0;
	}
	.pst-note {
		margin: 0;
		color: var(--muted);
	}
</style>
