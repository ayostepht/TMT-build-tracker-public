<script lang="ts">
	import type { Snippet } from 'svelte';

	/**
	 * A small round "i" that holds helper text in a popover (native Popover API, top layer, so it
	 * is never clipped by an overflow container and needs no z-index).
	 * Usage: <InfoTip label="About plate times">Estimates come from the slicer file.</InfoTip>
	 * Opens on click or tap (a second tap, Escape or a press outside closes it); on a fine pointer
	 * it also opens on hover and on keyboard focus. Content is a snippet, so it may hold a short list.
	 * Visual size 20px; 44px hit area on coarse pointers. Placed under the button (above when it
	 * does not fit) and kept inside the viewport.
	 */
	let { label, children }: { label: string; children: Snippet } = $props();

	const uid = $props.id();
	let btn: HTMLButtonElement | undefined = $state();
	let pop: HTMLDivElement | undefined = $state();
	let open = $state(false);
	let pinned = false;
	// Escape returns focus to the button; that focus must not reopen the tip (one-shot).
	let skipFocus = false;
	let hoverTimer: ReturnType<typeof setTimeout> | undefined;

	const fine = () => matchMedia('(hover: hover) and (pointer: fine)').matches;

	function place() {
		if (!btn || !pop) return;
		const m = 8;
		const b = btn.getBoundingClientRect();
		const vw = document.documentElement.clientWidth;
		const vh = window.innerHeight;
		const w = pop.offsetWidth;
		const h = pop.offsetHeight;
		let left = Math.min(Math.max(m, b.left + b.width / 2 - w / 2), Math.max(m, vw - w - m));
		let top = b.bottom + 6;
		if (top + h > vh - m && b.top - 6 - h >= m) top = b.top - 6 - h;
		pop.style.left = `${left}px`;
		pop.style.top = `${Math.max(m, top)}px`;
	}
	function show() {
		clearTimeout(hoverTimer);
		if (!pop || open) return;
		pop.showPopover();
		open = true;
		place();
	}
	function hide() {
		clearTimeout(hoverTimer);
		pinned = false;
		if (!pop || !open) return;
		pop.hidePopover();
		open = false;
	}
	function onClick() {
		if (open && pinned) hide();
		else {
			show();
			pinned = true;
		}
	}
	function onEnter() {
		if (fine()) show();
	}
	function onLeave() {
		if (!pinned && fine()) hoverTimer = setTimeout(hide, 150);
	}
	function onFocus() {
		if (skipFocus) {
			skipFocus = false;
			return;
		}
		if (fine() && btn?.matches(':focus-visible')) show();
	}
	function onBlur() {
		if (!pinned) hide();
	}

	$effect(() => {
		if (!open) return;
		const away = (e: PointerEvent) => {
			const t = e.target as Node;
			if (!btn?.contains(t) && !pop?.contains(t)) hide();
		};
		const key = (e: KeyboardEvent) => {
			if (e.key === 'Escape') {
				// Inside a native <dialog>, Escape would also fire its cancel and close the sheet:
				// this press only closes the tip, the next one closes the sheet.
				if (btn?.closest('dialog')) {
					e.preventDefault();
					e.stopPropagation();
				}
				hide();
				skipFocus = document.activeElement !== btn;
				btn?.focus();
			}
		};
		const move = () => place();
		document.addEventListener('pointerdown', away, true);
		document.addEventListener('keydown', key, true);
		window.addEventListener('resize', move);
		window.addEventListener('scroll', move, true);
		return () => {
			document.removeEventListener('pointerdown', away, true);
			document.removeEventListener('keydown', key, true);
			window.removeEventListener('resize', move);
			window.removeEventListener('scroll', move, true);
		};
	});
</script>

<span class="info-tip">
	<button
		bind:this={btn}
		type="button"
		class="info-tip__btn"
		aria-label={label}
		aria-expanded={open}
		aria-controls="{uid}-tip"
		onclick={onClick}
		onmouseenter={onEnter}
		onmouseleave={onLeave}
		onfocus={onFocus}
		onblur={onBlur}
	>
		<span class="info-tip__dot" aria-hidden="true">i</span>
	</button>
	<div
		bind:this={pop}
		id="{uid}-tip"
		class="info-tip__pop"
		popover="manual"
		role="note"
		onmouseenter={() => clearTimeout(hoverTimer)}
		onmouseleave={onLeave}
	>
		{@render children()}
	</div>
</span>

<style>
	.info-tip {
		display: inline-flex;
		vertical-align: middle;
	}
	.info-tip__btn {
		position: relative;
		display: inline-grid;
		place-items: center;
		width: 20px;
		height: 20px;
		padding: 0;
		border: 1px solid var(--line);
		border-radius: 50%;
		background: var(--card);
		color: var(--muted);
		cursor: pointer;
	}
	.info-tip__dot {
		font: italic 600 var(--fs-xs) / 1 var(--f-body);
	}
	.info-tip__btn:hover,
	.info-tip__btn[aria-expanded='true'] {
		border-color: var(--accent);
		background: var(--accent-soft);
		color: var(--accent);
	}
	@media (pointer: coarse) {
		.info-tip__btn::after {
			content: '';
			position: absolute;
			inset: 50% auto auto 50%;
			width: 44px;
			height: 44px;
			transform: translate(-50%, -50%);
		}
	}
	.info-tip__pop {
		/* UA popover styles centre the box; the script sets left/top in the top layer. */
		position: fixed;
		inset: auto;
		margin: 0;
		box-sizing: border-box;
		width: max-content;
		max-width: min(280px, calc(100vw - 16px));
		padding: var(--sp-5) var(--sp-6);
		border: 1px solid var(--line);
		border-radius: var(--r-lg);
		background: var(--card);
		color: var(--ink);
		box-shadow: var(--shadow-2);
		font: 400 var(--fs-sm) / 1.45 var(--f-body);
		text-align: left;
		overflow-wrap: anywhere;
	}
	.info-tip__pop :global(ul) {
		margin: var(--sp-2) 0 0;
		padding-left: var(--sp-8);
	}
	.info-tip__pop :global(p) {
		margin: 0;
	}
	@media (forced-colors: active) {
		.info-tip__btn,
		.info-tip__pop {
			border-color: CanvasText;
		}
	}
</style>
