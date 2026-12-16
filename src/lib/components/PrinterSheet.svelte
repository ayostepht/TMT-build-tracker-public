<script lang="ts">
	import type { Snippet } from 'svelte';
	import Icon from './Icon.svelte';

	/**
	 * A sheet on the Printers pages: a native `<dialog>` (bottom sheet on a phone) with a title, a
	 * close button, a body and an optional footer of buttons. Focus returns to the control that
	 * opened it. The content is only rendered while open, so a form starts fresh each time.
	 */
	let {
		open = $bindable(false),
		title,
		testid,
		children,
		foot
	}: {
		open?: boolean;
		title: string;
		testid?: string;
		children: Snippet;
		foot?: Snippet;
	} = $props();

	const uid = $props.id();
	let dlg = $state<HTMLDialogElement>();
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
</script>

<dialog
	bind:this={dlg}
	class="ds-modal ds-modal--sheet ps"
	aria-labelledby="{uid}-t"
	data-testid={testid}
	{onclose}
	onclick={(e) => e.target === dlg && (open = false)}
>
	{#if open}
		<header class="ds-modal__head ps-head">
			<h2 id="{uid}-t">{title}</h2>
			<button class="ps-x ds-hit" type="button" aria-label="Close" onclick={() => (open = false)}
				><Icon name="close" size={20} /></button
			>
		</header>
		<div class="ds-modal__body ps-body">{@render children()}</div>
		{#if foot}<footer class="ds-modal__foot">{@render foot()}</footer>{/if}
	{/if}
</dialog>

<style>
	.ps {
		width: min(560px, calc(100vw - 32px));
	}
	.ps-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--sp-5);
	}
	.ps-head h2 {
		margin: 0;
		font-size: var(--fs-xl);
		overflow-wrap: anywhere;
	}
	.ps-x {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex: none;
		width: 36px;
		height: 36px;
		padding: 0;
		border: 1px solid var(--line);
		border-radius: var(--r-md);
		background: var(--card);
		color: var(--ink);
		cursor: pointer;
	}
	.ps-body {
		display: grid;
		gap: var(--sp-6);
		min-width: 0;
	}
	.ps-body :global(p) {
		margin: 0;
	}
	@media (max-width: 760px) {
		.ps {
			width: 100%;
		}
	}
</style>
