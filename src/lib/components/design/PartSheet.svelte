<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import { resolve } from '$app/paths';
	import { roleLabel, sortRoles } from '#lib/domain/labels.ts';
	import { roleOptions, symmetryPeers } from '#lib/domain/index.ts';
	import type { BuildView, PartDef } from '#lib/domain/types.ts';
	import Swatch from '#lib/components/Swatch.svelte';
	import InfoTip from '#lib/components/InfoTip.svelte';

	/**
	 * The selected part, as a compact floating chip with a slot-swatch strip. Mounted over the
	 * bottom of the 3D stage, so it never moves the pinned stage, the tabs or the list.
	 */
	let {
		view,
		part,
		bothSides = $bindable(true),
		noPreview = false,
		borrowedFrom = [],
		onmove,
		onlock,
		onskip,
		onrestore,
		onclose,
		oncolors
	}: {
		view: BuildView;
		part: PartDef;
		bothSides?: boolean;
		noPreview?: boolean;
		/** Names of the parts whose shape the 3D preview shows for this part (it has no model of its own). */
		borrowedFrom?: string[];
		onmove: (role: string) => void;
		/** "Lock part color" toggled: only this part keeps its filament when a palette is applied. */
		onlock?: (locked: boolean) => void;
		/** "Not printing this part" (kit parts of builds and drafts; editors). */
		onskip?: () => void;
		/** "Bring back" a part that is not printing. */
		onrestore?: () => void;
		onclose: () => void;
		/** A custom part's sheet: open the list where its color is set. */
		oncolors?: () => void;
	} = $props();

	const options = $derived(roleOptions(part, view.filaments));
	const current = $derived(view.filaments.find((f) => f.key === part.role));
	const peers = $derived(symmetryPeers(view, part.slug).filter((p) => p.slug !== part.slug));
	const inactive = $derived(!view.parts.some((p) => p.slug === part.slug));
	const notPrinting = $derived(view.skipped.some((s) => s.slug === part.slug));
	const draft = $derived(view.build.kind === 'draft');
	/** Printing parts (and any on a live printer job) cannot be set aside; the server checks it too. */
	const printing = $derived(view.state[part.slug]?.status === 'Printing');
	/** Where a skipped part comes back: the button here, and the list that holds it (drafts have no Print tab). */
	const notPrintingNote = $derived(
		!view.canEdit
			? 'Not printing: left out of the totals.'
			: draft
				? 'Not printing: left out of the totals until it is brought back, here or in the Not printing list under the parts.'
				: 'Not printing: left out of the totals until it is brought back, here or on the Print tab.'
	);
	const lockHint = $derived(
		part.locked
			? 'Locked: applying a palette leaves this part on its current filament. Only this part is locked.'
			: 'Lock to keep this part’s filament when a palette is applied. Only this part is locked, not its matching parts.'
	);
	const slotName = $derived(roleLabel(part.role, current, view.filaments));
	const guide = $derived(part.guideRefs.map((g) => `p. ${g.page}`).join(', '));
	const mats = $derived(part.allowedMaterials.join(' or '));
	const limited = $derived(options.some((o) => !o.ok));
</script>

<section class="sheet" aria-label="Part: {part.name}" data-testid="part-sheet">
	<div class="cardtop">
		{#if current}<Swatch hex={current.hex} tpu={current.tpu} size="mini" />{/if}
		<span class="title" title="{part.name} · {slotName}">
			<b>{part.name}</b><span class="muted">&nbsp;· {slotName}</span>
		</span>
		{#if part.locked}
			<span
				class="ps-lock ds-badge ds-badge--sm"
				data-testid="part-locked"
				title="Part color locked"
			>
				{@render lockIcon()}<span class="ps-lock-text">Locked</span>
			</span>
		{/if}
		{#if limited}<span class="only" title="{part.name} needs {mats}">{mats} only</span>{/if}
		{#if view.canEdit && peers.length}
			<label class="both" title="Apply to both sides ({peers.map((p) => p.name).join(', ')})">
				<input
					type="checkbox"
					bind:checked={bothSides}
					aria-label="Apply to both sides ({peers.map((p) => p.name).join(', ')})"
				/>
				<span><span class="wide">Both sides</span><span class="narrow">Both</span></span>
			</label>
		{/if}
		{#if part.guideRefs.length}
			<a
				class="pill-link guide"
				href={resolve('/(app)/builds/[id]/print', { id: view.build.id })}
				title="Open the Print tab (guide {guide})"><span class="wide">Guide </span>{guide}</a
			>
		{/if}
		<button type="button" class="x" onclick={onclose} aria-label="Close part details">
			<Icon name="close" size={18} />
		</button>
	</div>
	{#if borrowedFrom.length}
		<p class="note muted" data-testid="part-borrowed">
			Preview uses the shape of {borrowedFrom.join(', ')}
		</p>
	{/if}
	{#if part.custom}
		<p class="note muted" data-testid="part-custom">
			Custom part: its color is set under Custom parts on the Parts tab.
			{#if oncolors}<button type="button" class="ps-lockbtn" onclick={oncolors}
					>Show custom parts</button
				>{/if}
		</p>
	{:else if noPreview || inactive}
		<p class="note muted">
			{#if noPreview}No 3D preview for this part. Its color still counts.{/if}
			{#if notPrinting}{notPrintingNote}{:else if inactive}Not used by the current options, so it is
				hidden in 3D and left out of the totals.{/if}
		</p>
	{/if}
	{#if part.custom}
		<!-- No slot, lock or "not printing" controls: those act on the kit's design, not on a custom part. -->
	{:else if view.canEdit}
		<div class="opts" role="group" aria-label="Move to a slot">
			{#each sortRoles(options, (x) => x.filament.key) as o (o.filament.key)}
				<button
					type="button"
					class="slotbtn"
					class:cur={o.filament.key === part.role}
					disabled={!o.ok}
					aria-pressed={o.filament.key === part.role}
					data-role={o.filament.key}
					title={o.reason ?? undefined}
					onclick={() => onmove(o.filament.key)}
				>
					<span class="lab">
						<Swatch hex={o.filament.hex} tpu={o.filament.tpu} size="mini" />
						<span class="rl">{roleLabel(o.filament.key, o.filament, view.filaments)}</span>
					</span>
				</button>
			{/each}
		</div>
		<div class="ps-actions">
			<button
				type="button"
				class="ps-lockbtn"
				data-testid="part-lock"
				aria-pressed={part.locked}
				aria-describedby="ps-lock-hint"
				onclick={() => onlock?.(!part.locked)}
			>
				{@render lockIcon()}
				<span>Lock part color</span>
			</button>
			{#if notPrinting && onrestore}
				<button
					type="button"
					class="ps-lockbtn"
					data-testid="part-bring-back"
					onclick={() => onrestore()}
				>
					<span>Bring back</span>
				</button>
			{:else if onskip && !inactive}
				<button
					type="button"
					class="ps-lockbtn"
					data-testid="part-not-printing"
					disabled={printing}
					title={printing ? 'Printing now: stop the print on the Print tab first' : undefined}
					onclick={() => onskip()}
				>
					<span>Not printing this part</span>
				</button>
			{/if}
			<InfoTip label="About locking a part color">{lockHint}</InfoTip>
		</div>
		{#if printing && onskip}
			<p class="note muted" data-testid="part-skip-hint">
				Printing now. Stop the print on the Print tab to set this part aside.
			</p>
		{/if}
		<span class="sr-only" id="ps-lock-hint">{lockHint}</span>
	{:else}
		<p class="note muted">View-only access: colors cannot be changed.</p>
	{/if}
</section>

{#snippet lockIcon()}
	<svg class="ps-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
		<rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor" />
		<path
			d="M5 7V5a3 3 0 0 1 6 0v2"
			fill="none"
			stroke="currentColor"
			stroke-width="1.6"
			stroke-linecap="round"
		/>
	</svg>
{/snippet}

<style>
	.sheet {
		background: var(--card);
		border: 1px solid var(--accent);
		border-radius: var(--r-lg);
		padding: var(--sp-3) var(--sp-3);
		display: grid;
		gap: var(--sp-3);
		box-shadow: var(--shadow-1);
		max-width: 100%;
		box-sizing: border-box;
	}
	.cardtop {
		display: flex;
		gap: var(--sp-4);
		align-items: center;
		min-width: 0;
	}
	.title {
		flex: 1 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: var(--fs-md);
	}
	.both {
		display: flex;
		gap: var(--sp-2);
		align-items: center;
		font-size: var(--fs-sm);
		flex: none;
		min-height: 32px;
		cursor: pointer;
	}
	.guide {
		flex: none;
		font-size: var(--fs-sm);
		white-space: nowrap;
	}
	.x {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex: none;
		width: 32px;
		height: 32px;
		border: 1px solid var(--line);
		border-radius: 50%;
		background: var(--paper);
		color: var(--ink);
		font: 600 var(--fs-lg)/1 var(--f-body);
		cursor: pointer;
		padding: 0;
	}
	.x:hover {
		border-color: var(--accent);
	}
	.note {
		margin: 0;
		font-size: var(--fs-xs);
	}
	.opts {
		display: flex;
		gap: var(--sp-3);
		overflow-x: auto;
		overscroll-behavior-x: contain;
		scrollbar-width: thin;
	}
	.slotbtn {
		flex: 1 1 0;
		min-width: 74px;
		display: flex;
		align-items: center;
		text-align: left;
		padding: var(--sp-2) var(--sp-3);
		min-height: 44px;
		border: 1px solid var(--line);
		border-radius: var(--r-lg);
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		font-size: var(--fs-xs);
		cursor: pointer;
	}
	.lab {
		display: flex;
		gap: var(--sp-3);
		align-items: center;
		min-width: 0;
	}
	.rl {
		line-height: 1.1;
		overflow-wrap: anywhere;
		font-weight: 600;
	}
	.slotbtn:hover:not(:disabled) {
		border-color: var(--accent);
	}
	.slotbtn.cur {
		border-color: var(--accent);
		background: var(--accent-soft);
	}
	.slotbtn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}
	.ps-lock {
		flex: none;
		gap: var(--sp-2);
	}
	.ps-icon {
		flex: none;
	}
	.ps-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-3);
	}
	.ps-lockbtn {
		justify-self: start;
		display: inline-flex;
		gap: var(--sp-3);
		align-items: center;
		min-height: 36px;
		padding: var(--sp-2) var(--sp-5);
		border: 1px solid var(--line);
		border-radius: var(--r-pill);
		background: var(--paper);
		color: var(--ink);
		font: 600 var(--fs-sm) / 1 var(--f-body);
		cursor: pointer;
	}
	.ps-lockbtn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}
	.ps-lockbtn:hover:not(:disabled) {
		border-color: var(--accent);
	}
	.ps-lockbtn[aria-pressed='true'] {
		border-color: var(--accent);
		background: var(--accent-soft);
	}
	.ps-lockbtn:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	@media (pointer: coarse) {
		.ps-lockbtn {
			min-height: 44px;
		}
	}
	@media (max-width: 760px) {
		.ps-lock-text {
			display: none;
		}
	}
	.only {
		flex: none;
		font: 600 var(--fs-xs)/1 var(--f-body);
		padding: var(--sp-2) var(--sp-3);
		border-radius: var(--r-pill);
		border: 1px solid var(--warn);
		color: var(--warn);
		white-space: nowrap;
	}
	/* Touch screens: grow the hit area of the small close button and guide link to 44 px without
	   changing the chip's layout. */
	@media (pointer: coarse) {
		.x,
		.guide {
			position: relative;
		}
		.x::after,
		.guide::after {
			content: '';
			position: absolute;
			inset: -6px;
		}
	}
	.narrow {
		display: none;
	}
	@media (max-width: 760px) {
		.wide {
			display: none;
		}
		.narrow {
			display: inline;
		}
		.title b {
			font-size: var(--fs-sm);
		}
	}
	@media (min-width: 900px) {
		.sheet {
			max-width: 640px;
		}
	}
</style>
