<script lang="ts">
	import type { DropTarget, DragState } from './plan-drag.svelte.ts';

	/**
	 * The label that follows the pointer while a plate's block is dragged (Gantt and day-by-day layouts):
	 * which plate, and where it would land or why it cannot. Test ids: `plan-tl-ghost`, `plan-tl-drop-label`.
	 */
	let { drag }: { drag: DragState<DropTarget> } = $props();
</script>

<div
	class="ptl-ghost"
	class:ptl-ghost-bad={drag.over && !drag.over.check.ok}
	style="left:{Math.min(
		drag.x + 14,
		(typeof window === 'undefined' ? 9999 : window.innerWidth) - 270
	)}px;top:{drag.y + 16}px"
	data-testid="plan-tl-ghost"
>
	<b
		>Plate {drag.b.plate}{drag.b.name && drag.b.name !== `Plate ${drag.b.plate}`
			? ` · ${drag.b.name}`
			: ''}</b
	>
	<span data-testid="plan-tl-drop-label"
		>{drag.over
			? drag.over.noop
				? 'Where it is now: no change'
				: drag.over.text
			: 'Drop on a printer to move it. Escape cancels.'}</span
	>
</div>
<p class="ptl-sr-only" role="status">{drag.over?.text ?? ''}</p>

<style>
	.ptl-ghost {
		position: fixed;
		z-index: 1000;
		display: grid;
		gap: 2px;
		max-width: 256px;
		padding: var(--sp-4) var(--sp-5);
		border: 1px solid var(--accent);
		border-radius: var(--r-md);
		background: var(--card);
		color: var(--ink);
		box-shadow: var(--shadow-3);
		font-size: var(--fs-sm);
		pointer-events: none;
	}
	.ptl-ghost-bad {
		border-color: var(--bad);
	}
	.ptl-ghost-bad span {
		color: var(--bad);
	}
	.ptl-sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		margin: -1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
</style>
