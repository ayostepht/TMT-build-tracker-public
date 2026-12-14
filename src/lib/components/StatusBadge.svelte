<script lang="ts">
	import Icon from './Icon.svelte';

	/**
	 * One status badge that is also the control: a button that opens a small menu of the statuses
	 * valid from here (`options`, in order; the current one shows as checked). Used for a plate
	 * (PlateControl) and for a part row (PartRow). With nothing to change to, or for viewers
	 * (`interactive` false), it is a plain badge: same look, no button, no menu.
	 *
	 * The menu is a manual popover (top layer), so no card with `overflow: hidden` can clip it; it is
	 * placed with fixed coordinates under the badge (flipped above when there is no room) and kept
	 * on screen. Keyboard: Enter/Space/ArrowDown opens, arrows/Home/End move, Enter picks, Escape
	 * closes and returns focus to the badge, Tab closes. `extras` are actions, not statuses ("Print
	 * some parts…"): listed below the statuses after a separator, plain menu items that never get the
	 * check mark; picking one closes the menu, returns focus to the badge and runs its `run`. `onpick` runs after the menu has closed
	 * and focus is back on the badge, so a dialog opened from it restores focus here.
	 *
	 * `more`: the trigger is a "more" icon button (the Print tab's plate heading) instead of the status
	 * badge. The menu is the same (statuses under `optionsLabel`, then `extras`), the plate's state is
	 * shown elsewhere as a `.ds-state` word; with nothing to offer it renders nothing.
	 */
	let {
		label,
		status,
		options = [],
		onpick,
		interactive = true,
		testid,
		optionPrefix = 'status-option',
		small = false,
		extras = [],
		more = false,
		optionsLabel = ''
	}: {
		/** What the badge is for, in the accessible name: "Plate 2", "Handle Right". */
		label: string;
		/** The status text shown on the badge. */
		status: string;
		/** Statuses offered in the menu. */
		options?: string[];
		onpick?: (status: string) => void;
		interactive?: boolean;
		testid: string;
		optionPrefix?: string;
		small?: boolean;
		/** Actions listed below the statuses (optional): `testid` goes on the menu item. */
		extras?: { label: string; testid: string; ariaLabel?: string; run: () => void }[];
		/** The trigger is a "more" icon button, not the status badge. */
		more?: boolean;
		/** `more` only: a small heading above the statuses ("Change status"). */
		optionsLabel?: string;
	} = $props();

	const uid = $props.id();
	let open = $state(false);
	let btn = $state<HTMLButtonElement>();

	const tone = $derived(
		status === 'Printing'
			? 'ds-badge--run'
			: status === 'Printed'
				? 'ds-badge--ok'
				: status === 'Reprint'
					? 'ds-badge--bad'
					: status === 'Partly printed'
						? 'ds-badge--warn'
						: ''
	);
	const live = $derived(interactive && (options.some((o) => o !== status) || extras.length > 0));

	function close(back: boolean) {
		open = false;
		if (back) btn?.focus({ preventScroll: true });
	}
	function pick(s: string) {
		close(true);
		if (s !== status) onpick?.(s);
	}
	function act(run: () => void) {
		close(true);
		run();
	}
	const ITEMS = '[role="menuitemradio"], [role="menuitem"]';

	/** Place the popover under the badge, on screen, then focus the checked (else first) item. */
	function popup(node: HTMLElement) {
		node.showPopover();
		const a = btn!.getBoundingClientRect();
		const w = node.offsetWidth;
		const h = node.offsetHeight;
		const vw = document.documentElement.clientWidth;
		const vh = window.innerHeight;
		const left = Math.max(8, Math.min(a.left, vw - w - 8));
		const below = a.bottom + 4;
		const top = below + h + 8 <= vh || a.top - h - 4 < 8 ? below : a.top - h - 4;
		node.style.left = `${left}px`;
		node.style.top = `${Math.max(8, top)}px`;
		const items = node.querySelectorAll<HTMLElement>(ITEMS);
		(node.querySelector<HTMLElement>('[aria-checked="true"]') ?? items[0])?.focus({
			preventScroll: true
		});
		return {
			destroy() {
				if (node.matches(':popover-open')) node.hidePopover();
			}
		};
	}

	function onmenukey(e: KeyboardEvent) {
		const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(ITEMS)];
		const i = items.indexOf(document.activeElement as HTMLElement);
		const go = (n: number) => {
			e.preventDefault();
			items[(n + items.length) % items.length]?.focus();
		};
		if (e.key === 'ArrowDown') go(i + 1);
		else if (e.key === 'ArrowUp') go(i - 1);
		else if (e.key === 'Home') go(0);
		else if (e.key === 'End') go(items.length - 1);
		else if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			close(true);
		} else if (e.key === 'Tab') close(false);
	}
	function onbtnkey(e: KeyboardEvent) {
		if (e.key === 'ArrowDown' && !open) {
			e.preventDefault();
			open = true;
		}
	}
	function outside(e: Event) {
		if (!open) return;
		const t = e.target as Node;
		if (btn?.contains(t) || document.getElementById(`${uid}-menu`)?.contains(t)) return;
		close(false);
	}
</script>

<svelte:window onpointerdown={outside} onresize={() => close(false)} />

{#snippet optionItems()}
	{#each options as o (o)}
		<button
			class="sb-item"
			type="button"
			role="menuitemradio"
			aria-checked={o === status}
			data-testid="{optionPrefix}-{o}"
			onclick={() => pick(o)}
		>
			<span class="sb-mark" aria-hidden="true"
				>{#if o === status}<Icon name="check" size={14} />{/if}</span
			>{o}
		</button>
	{/each}
{/snippet}

{#snippet extraItems()}
	{#each extras as x (x.testid)}
		<button
			class="sb-item sb-extra"
			type="button"
			role="menuitem"
			aria-label={x.ariaLabel}
			data-testid={x.testid}
			onclick={() => act(x.run)}
		>
			<span class="sb-mark" aria-hidden="true"></span>{x.label}
		</button>
	{/each}
{/snippet}

{#snippet menu()}
	{#if open}
		<div
			id="{uid}-menu"
			class="sb-menu"
			popover="manual"
			role="menu"
			aria-label={more ? `More for ${label}` : `${label} status`}
			tabindex="-1"
			data-testid="status-menu"
			use:popup
			onkeydown={onmenukey}
		>
			{#if more}
				<!-- actions first, then the statuses under their own small heading -->
				{@render extraItems()}
				{#if extras.length && options.length}<div class="sb-sep" role="separator"></div>{/if}
				{#if options.length && optionsLabel}<div class="sb-label" aria-hidden="true">
						{optionsLabel}
					</div>{/if}
				{@render optionItems()}
			{:else}
				{@render optionItems()}
				{#if extras.length}
					{#if options.length}<div class="sb-sep" role="separator"></div>{/if}
					{@render extraItems()}
				{/if}
			{/if}
		</div>
	{/if}
{/snippet}

{#if live && more}
	<button
		bind:this={btn}
		class="btn sb-more"
		type="button"
		aria-haspopup="menu"
		aria-expanded={open}
		aria-controls={open ? `${uid}-menu` : undefined}
		aria-label="More for {label}"
		data-testid={testid}
		data-status={status}
		onclick={() => (open ? close(false) : (open = true))}
		onkeydown={onbtnkey}><Icon name="more" size={18} /></button
	>
	{@render menu()}
{:else if more}
	<!-- nothing to offer: no button -->
{:else if live}
	<button
		bind:this={btn}
		class="ds-badge sb-badge {tone}"
		class:sb-sm={small}
		type="button"
		aria-haspopup="menu"
		aria-expanded={open}
		aria-controls={open ? `${uid}-menu` : undefined}
		aria-label="{label} status: {status}. Change status"
		data-testid={testid}
		data-status={status}
		onclick={() => (open ? close(false) : (open = true))}
		onkeydown={onbtnkey}
		><span>{status}</span><span class="sb-caret" aria-hidden="true"
			><Icon name="chevron-down" size={12} /></span
		></button
	>
	{@render menu()}
{:else}
	<span
		class="ds-badge sb-badge sb-static {tone}"
		class:sb-sm={small}
		data-testid={testid}
		data-status={status}
		title="{label} status: {status}">{status}</span
	>
{/if}

<style>
	.sb-badge {
		box-sizing: border-box;
		font-weight: 600;
		white-space: nowrap;
		min-height: 30px;
	}
	.sb-sm {
		padding-block: var(--sp-2);
		font-size: var(--fs-sm);
		min-height: 28px;
	}
	.sb-caret {
		font-size: 0.8em;
		opacity: 0.8;
	}
	@media (pointer: coarse), (max-width: 760px) {
		button.sb-badge {
			min-height: 44px;
			padding-inline: var(--sp-7);
		}
	}
	.sb-menu {
		position: fixed;
		inset: auto;
		margin: 0;
		padding: var(--sp-2);
		min-width: 11rem;
		max-width: calc(100vw - 16px);
		background: var(--card);
		color: var(--ink);
		border: 1px solid var(--line);
		border-radius: var(--r-lg);
		box-shadow: var(--shadow-2, 0 8px 24px rgb(0 0 0 / 0.22));
		display: grid;
		gap: 2px;
	}
	.sb-item {
		display: flex;
		align-items: center;
		gap: var(--sp-4);
		text-align: left;
		border: 0;
		background: transparent;
		color: inherit;
		font: 600 var(--fs-base) / 1.2 var(--f-body);
		padding: var(--sp-5) var(--sp-6);
		min-height: 36px;
		border-radius: var(--r-md);
		cursor: pointer;
	}
	@media (pointer: coarse), (max-width: 760px) {
		.sb-item {
			min-height: 44px;
		}
	}
	.sb-item:hover,
	.sb-item:focus-visible {
		background: var(--accent-soft);
		outline: none;
	}
	.sb-item:focus-visible {
		box-shadow: inset 0 0 0 2px var(--accent);
	}
	.sb-sep {
		height: 1px;
		margin: var(--sp-2) var(--sp-3);
		background: var(--line);
	}
	.sb-label {
		padding: var(--sp-3) var(--sp-6) var(--sp-1);
		font: 600 var(--fs-xs) / 1.2 var(--f-body);
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: var(--muted);
	}
	.sb-more {
		box-sizing: border-box;
		padding: 0;
		width: 36px;
		min-height: 32px;
		color: var(--muted);
	}
	.sb-more[aria-expanded='true'] {
		background: var(--accent-soft);
		color: var(--accent);
	}
	@media (pointer: coarse), (max-width: 760px) {
		.sb-more {
			width: 44px;
			min-height: 44px;
		}
	}
	.sb-mark {
		display: inline-block;
		width: 1em;
		color: var(--accent);
	}
</style>
