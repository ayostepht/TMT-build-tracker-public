<script lang="ts">
	import { filamentLabel } from '#lib/domain/index.ts';
	import type { Snippet } from 'svelte';
	import { getBuildCtx } from './build-context.svelte.ts';
	import Icon from './Icon.svelte';
	import Swatch from './Swatch.svelte';

	type By = 'role' | 'section' | 'plate';

	/**
	 * The Print tab's toolbar, one row at every width and sticky under the build's tabs: the Parts/Plan
	 * switch (`lead`) on the left; on the right a short summary of what narrows the list, the Filter
	 * button and "Open build guide". The filters (filament, Hide printed, Printer, Group by) live in
	 * one sheet behind the Filter button at every width, so the bar costs one line. The summary drops
	 * out on phones; the button then says what is narrowed ("printed hidden", "2 on").
	 */
	let {
		role,
		hide,
		by,
		printer = 'all',
		onrole,
		onhide,
		onby,
		onprinter,
		lead
	}: {
		/** Filament role key shown, or 'all'. */
		role: string;
		hide: boolean;
		by: By;
		onrole: (k: string) => void;
		onhide: (v: boolean) => void;
		onby: (v: By) => void;
		/** Planned-printer filter: 'all', 'none' (unplanned) or a workspace printer id. */
		printer?: string;
		onprinter?: (v: string) => void;
		/** The Parts/Plan switch (only on builds that offer the Plan view). */
		lead?: Snippet;
	} = $props();
	const ctx = getBuildCtx();
	const uid = $props.id();

	let dlg = $state<HTMLDialogElement>();
	let open = $state(false);
	let trigger: HTMLElement | null = null;
	$effect(() => {
		if (!dlg) return;
		if (open && !dlg.open) {
			trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			dlg.showModal();
		} else if (!open && dlg.open) dlg.close();
	});
	function onclose() {
		open = false;
		if (trigger?.isConnected) trigger.focus();
		trigger = null;
	}

	const BY_LABEL: Record<By, string> = { role: 'Filament', section: 'Section', plate: 'Plate' };
	const roleName = $derived(
		role === 'all' ? '' : filamentLabel(ctx.view.filaments.find((f) => f.key === role))
	);
	// Phone summary next to the button: what is narrowing the list right now.
	const planPrinters = $derived(ctx.view.planPrinters ?? []);
	const printerName = $derived(
		printer === 'all'
			? ''
			: printer === 'none'
				? 'Unplanned'
				: (planPrinters.find((p) => p.id === printer)?.name ?? '')
	);
	const summary = $derived(
		[hide ? 'Printed hidden' : '', roleName, printerName, `by ${BY_LABEL[by]}`]
			.filter(Boolean)
			.join(' · ')
	);
	const active = $derived((hide ? 1 : 0) + (role !== 'all' ? 1 : 0) + (printerName ? 1 : 0));
	// Short words on the button (it must fit a 390 px bar): what is hidden or narrowed, or how many are on.
	const activeLabel = $derived(
		active > 1
			? `${active} on`
			: hide
				? 'printed hidden'
				: role !== 'all'
					? 'one filament'
					: printer === 'none'
						? 'unplanned only'
						: printerName
							? 'one printer'
							: ''
	);
</script>

{#snippet controls(prefix: string)}
	<div class="ptb-chips">
		<button
			class="ds-badge"
			type="button"
			aria-pressed={role === 'all'}
			onclick={() => onrole('all')}>All filament</button
		>
		{#each ctx.view.filaments as f (f.key)}
			<button
				class="ds-badge"
				type="button"
				aria-pressed={role === f.key}
				onclick={() => onrole(f.key)}
			>
				<Swatch hex={f.hex} tpu={f.tpu} size="mini" />
				{filamentLabel(f)}
			</button>
		{/each}
	</div>
	<label class="ptb-tog" for="{prefix}-hide"
		><input
			id="{prefix}-hide"
			type="checkbox"
			checked={hide}
			onchange={(e) => onhide(e.currentTarget.checked)}
		/> Hide printed</label
	>
	{#if onprinter && planPrinters.length}
		<label class="ptb-tog" for="{prefix}-printer"
			>Printer
			<select
				id="{prefix}-printer"
				data-testid="print-printer-filter"
				value={printerName ? printer : 'all'}
				onchange={(e) => onprinter(e.currentTarget.value)}
			>
				<option value="all">All printers</option>
				{#each planPrinters as p (p.id)}
					<option value={p.id}>{p.name}</option>
				{/each}
				<option value="none">Unplanned</option>
			</select>
		</label>
	{/if}
	<label class="ptb-tog" for="{prefix}-by"
		>Group by
		<select id="{prefix}-by" value={by} onchange={(e) => onby(e.currentTarget.value as By)}>
			<option value="role">Filament</option>
			<option value="section">Section</option>
			<option value="plate">Plate</option>
		</select>
	</label>
{/snippet}

<div class="ptb" role="toolbar" aria-label="Filter parts">
	{#if lead}{@render lead()}{/if}
	<span class="ptb-sp"></span>
	<span class="ptb-sum" data-testid="print-filter-summary">{summary}</span>
	<button
		class="btn sm"
		type="button"
		data-testid="print-filter-open"
		aria-haspopup="dialog"
		onclick={() => (open = true)}>Filter{activeLabel ? ` · ${activeLabel}` : ''}</button
	>
	<button class="btn sm ptb-guide" type="button" onclick={() => ctx.openGuide(null)}
		>Open build guide</button
	>
</div>

<dialog
	bind:this={dlg}
	class="ds-modal ds-modal--sheet"
	aria-labelledby="{uid}-t"
	{onclose}
	onclick={(e) => e.target === dlg && (open = false)}
>
	{#if open}
		<div class="ptb-body">
			<header class="ptb-head">
				<h2 id="{uid}-t">Filter parts</h2>
				<button
					class="btn ghost ptb-x"
					type="button"
					aria-label="Close"
					onclick={() => (open = false)}><Icon name="close" size={18} /></button
				>
			</header>
			{@render controls(`${uid}-s`)}
			<button class="btn primary" type="button" onclick={() => (open = false)}>Done</button>
		</div>
	{/if}
</dialog>

<style>
	/* Sticky under the build's tab bar (desktop); on phones the tab bar is at the bottom, so the
	   toolbar pins to the top edge. The page background keeps rows from showing through and a 1px
	   hairline (always on, like the Design tab's strip) marks its lower edge. */
	.ptb {
		position: sticky;
		top: 47px;
		z-index: 5;
		display: flex;
		align-items: center;
		gap: var(--sp-4) var(--sp-5);
		padding: var(--sp-4) 0;
		background: var(--paper);
		box-shadow: 0 1px 0 var(--line);
		min-width: 0;
	}
	.ptb-sp {
		flex: 1 1 0;
	}
	.ptb-sum {
		font-size: var(--fs-sm);
		color: var(--muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		min-width: 0;
	}
	.ptb .btn {
		flex: none;
		white-space: nowrap;
	}
	.ptb-tog {
		display: flex;
		align-items: center;
		gap: var(--sp-3);
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.ptb-tog select {
		padding: var(--sp-2) var(--sp-3);
		border-radius: var(--r-md);
		border: 1px solid var(--field-line);
		background: var(--card);
		color: var(--ink);
	}
	.ptb-chips {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-3);
	}
	.ptb-body {
		display: grid;
		gap: var(--sp-7);
		padding: var(--sp-8);
	}
	.ptb-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.ptb-body h2 {
		margin: 0;
		font-family: var(--f-display);
		font-size: var(--fs-xl);
	}
	.ptb-x {
		padding: 0;
		width: 36px;
		min-height: 36px;
	}
	.ptb-body .ptb-tog {
		min-height: 40px;
		font-size: var(--fs-base);
		color: var(--ink);
	}
	.ptb-body .ptb-tog select {
		min-height: 40px;
		font-size: var(--fs-field);
	}
	.ptb-body .ptb-tog input {
		width: 20px;
		height: 20px;
	}
	@media (max-width: 760px) {
		:global(:root:has(nav.tabs[data-bottom])) .ptb {
			top: 0;
		}
	}
	@media (max-width: 760px) {
		.ptb-sum {
			display: none;
		}
		.ptb-sp {
			flex: 1 1 0;
		}
	}
	@media (pointer: coarse) {
		.ptb-x {
			width: 44px;
			min-height: 44px;
		}
	}
	/* Touch and phone width: the Filter sheet has room, so chips, toggles and selects are a real 44 px
	   tall (not a hit band) and wrapped chip rows keep their gap. The inline toolbar has none of these,
	   and desktop keeps the compact sizes. */
	@media (pointer: coarse), (max-width: 760px) {
		.ptb-body .ptb-chips .ds-badge,
		.ptb-body .ptb-tog,
		.ptb-body .ptb-tog select {
			min-height: 44px;
		}
	}
</style>
