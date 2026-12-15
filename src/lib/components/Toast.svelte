<script lang="ts">
	import Icon from './Icon.svelte';
	import { toasts, type ToastItem } from './toast.svelte.ts';

	let busy = $state<number | null>(null);
	let host = $state<HTMLElement>();

	// A manual popover lives in the top layer, so a toast raised while a modal <dialog> is open
	// is painted above the dialog's backdrop instead of under it.
	$effect(() => {
		if (!host) return;
		const open = host.matches(':popover-open');
		if (toasts.items.length && !open) host.showPopover();
		else if (!toasts.items.length && open) host.hidePopover();
	});

	// Keep the last content reachable: while a toast is up the page gets bottom padding the height of
	// the toast, so it can be scrolled clear of the controls underneath. Phones only (the toast is a
	// bottom bar there); restored when the toast goes.
	$effect(() => {
		if (!host || !toasts.items.length) return;
		const wide = window.matchMedia('(min-width: 900px)').matches;
		if (wide) return;
		const el = host.querySelector<HTMLElement>('.toast');
		if (!el) return;
		const body = document.body;
		const before = body.style.paddingBottom;
		body.style.paddingBottom = `${Math.ceil(el.getBoundingClientRect().height) + 16}px`;
		return () => {
			body.style.paddingBottom = before;
		};
	});

	async function act(id: number, run: NonNullable<ToastItem['action']>['run']) {
		busy = id;
		let failure: string | null = null;
		try {
			const r = await run();
			if (r === false) failure = 'Did not save; try again.';
			else if (typeof r === 'string') failure = r;
		} catch (e) {
			failure = e instanceof Error ? e.message : 'Did not save; try again.';
		}
		busy = null;
		// A failed action keeps its toast (and its button, to retry) and says so; success dismisses.
		if (failure) toasts.fail(id, failure);
		else toasts.dismiss(id);
	}
</script>

<div
	class="toasts"
	popover="manual"
	role="status"
	aria-live="polite"
	data-keep-active
	bind:this={host}
>
	{#each toasts.items as t (t.id)}
		<div
			class="toast"
			class:toast-err={t.kind === 'error'}
			role={t.kind === 'error' ? 'alert' : undefined}
			data-testid={t.kind === 'error' ? 'toast-error' : 'toast'}
		>
			<span>{t.text}</span>
			{#if t.action}
				{@const a = t.action}
				<button
					class="toast-act"
					type="button"
					disabled={busy === t.id}
					onclick={() => act(t.id, a.run)}>{a.label}</button
				>
			{/if}
			<button
				class="toast-x ds-hit"
				type="button"
				aria-label="Dismiss"
				onclick={() => toasts.dismiss(t.id)}><Icon name="close" size={18} /></button
			>
		</div>
	{/each}
</div>

<style>
	.toasts {
		position: fixed;
		left: 16px;
		right: 16px;
		/* Phones: just above the bottom tab bar (never over it), where the thumb is and the build header
		   stays readable. Stacked toasts are laid out in a column, never on top of each other. */
		bottom: calc(var(--bottom-bar-h, 0px) + 8px);
		display: grid;
		justify-items: center;
		gap: 8px;
		z-index: 2000;
		pointer-events: none;
		/* reset the popover UA box */
		top: auto;
		margin: 0;
		padding: 0;
		border: 0;
		background: transparent;
		color: inherit;
		overflow: visible;
		width: auto;
		height: auto;
		inset-block-start: auto;
	}
	/* A modal dialog or bottom sheet from the shared Dialog is open: its actions sit at the bottom, so
	   toasts move to the top until it closes. (Native <dialog> sheets sit above toasts anyway.) */
	@media (max-width: 899px) {
		:global(:root:has([aria-modal='true'], dialog[open])) .toasts {
			bottom: auto;
			top: calc(12px + env(safe-area-inset-top, 0px));
			inset-block-start: calc(12px + env(safe-area-inset-top, 0px));
		}
	}
	/* Desktop: bottom-left, away from the right-hand panel and its Apply / Cancel bar. */
	@media (min-width: 900px) {
		.toasts {
			top: auto;
			bottom: calc(16px + env(safe-area-inset-bottom, 0px));
			right: auto;
			max-width: min(440px, calc(100vw - 32px));
			justify-items: start;
		}
	}
	.toast {
		pointer-events: auto;
		display: flex;
		align-items: center;
		gap: 12px;
		max-width: 100%;
		background: var(--ink);
		color: var(--paper);
		padding: 10px 12px 10px 16px;
		border-radius: var(--r-lg);
		font-size: var(--fs-md);
		box-shadow: var(--shadow-2);
	}
	.toast-err {
		background: var(--bad-soft);
		color: var(--bad);
		border: 1px solid var(--bad);
	}
	.toast-act {
		border: 1px solid currentColor;
		border-radius: var(--r-pill);
		background: transparent;
		color: inherit;
		font: inherit;
		font-weight: 700;
		cursor: pointer;
		padding: 6px 14px;
		min-height: 36px;
	}
	@media (pointer: coarse), (max-width: 760px) {
		.toast-act {
			box-sizing: border-box;
			min-height: 44px;
			padding-inline: 18px;
		}
		.toast-x {
			min-width: 44px;
			min-height: 44px;
		}
	}
	.toast-act:hover:not(:disabled) {
		background: color-mix(in srgb, currentColor 18%, transparent);
	}
	.toast-x {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border: 0;
		background: transparent;
		color: inherit;
		opacity: 0.7;
		font-size: var(--fs-lg);
		line-height: 1;
		cursor: pointer;
		padding: 2px 6px;
	}
</style>
