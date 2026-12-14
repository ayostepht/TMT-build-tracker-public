<script lang="ts">
	import Icon from './Icon.svelte';

	/**
	 * The phone's "⋯" menu on a plan row: Move…, Pin here / Unpin, Why here? (and Start…). A small native
	 * popover (top layer, light dismiss, Escape closes) placed under the button, kept inside the viewport.
	 * Pointer events stop here, so a tap never starts a block drag. Items carry `testid` for tests.
	 */
	export interface RowMenuItem {
		label: string;
		testid: string;
		disabled?: boolean;
		run: () => void;
	}
	let { label, items }: { label: string; items: RowMenuItem[] } = $props();

	const uid = $props.id();
	let btn: HTMLButtonElement | undefined = $state();
	let pop: HTMLDivElement | undefined = $state();
	let open = $state(false);

	function place() {
		if (!btn || !pop) return;
		const m = 8;
		const b = btn.getBoundingClientRect();
		const vw = document.documentElement.clientWidth;
		const vh = window.innerHeight;
		const w = pop.offsetWidth;
		const h = pop.offsetHeight;
		const left = Math.min(Math.max(m, b.right - w), Math.max(m, vw - w - m));
		let top = b.bottom + 4;
		if (top + h > vh - m && b.top - 4 - h >= m) top = b.top - 4 - h;
		pop.style.left = `${left}px`;
		pop.style.top = `${Math.max(m, top)}px`;
	}
	function toggle() {
		if (!pop) return;
		if (open) pop.hidePopover();
		else {
			pop.showPopover();
			place();
		}
	}
	function pick(it: RowMenuItem) {
		pop?.hidePopover();
		it.run();
	}
</script>

<span class="prm">
	<button
		bind:this={btn}
		type="button"
		class="btn ghost prm-btn"
		aria-label={label}
		aria-haspopup="menu"
		aria-expanded={open}
		aria-controls="{uid}-menu"
		data-testid="plan-row-menu"
		onpointerdown={(e) => e.stopPropagation()}
		onclick={toggle}><Icon name="more" size={20} /></button
	>
	<div
		bind:this={pop}
		id="{uid}-menu"
		class="prm-pop"
		popover="auto"
		role="menu"
		ontoggle={(e) => {
			open = (e as ToggleEvent).newState === 'open';
			if (open) place();
		}}
	>
		{#each items as it (it.testid)}
			<button
				type="button"
				role="menuitem"
				class="prm-item"
				data-testid={it.testid}
				disabled={it.disabled}
				onclick={() => pick(it)}>{it.label}</button
			>
		{/each}
	</div>
</span>

<style>
	.prm {
		display: inline-flex;
	}
	.prm-btn {
		min-width: 44px;
		min-height: 44px;
		padding: 0;
		color: var(--muted);
	}
	.prm-pop {
		position: fixed;
		inset: auto;
		margin: 0;
		box-sizing: border-box;
		min-width: 168px;
		padding: var(--sp-2);
		border: 1px solid var(--line);
		border-radius: var(--r-lg);
		background: var(--card);
		color: var(--ink);
		box-shadow: var(--shadow-2);
	}
	.prm-pop:popover-open {
		display: grid;
	}
	.prm-item {
		min-height: 44px;
		padding: 0 var(--sp-6);
		border: 0;
		border-radius: var(--r-md);
		background: transparent;
		color: inherit;
		font: 500 var(--fs-md) / 1.2 var(--f-body);
		text-align: left;
		cursor: pointer;
	}
	.prm-item:hover:not(:disabled) {
		background: var(--accent-soft);
	}
	.prm-item:disabled {
		opacity: 0.55;
		cursor: default;
	}
</style>
