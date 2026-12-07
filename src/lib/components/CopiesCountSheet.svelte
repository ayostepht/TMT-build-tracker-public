<script lang="ts">
	import { copiesOnlyPart } from '#lib/domain/index.ts';
	import type { BuildView } from '#lib/domain/types.ts';
	import PartPickSheet, { type PickItem } from './PartPickSheet.svelte';

	/**
	 * "How many tires in this print?" for a plate that holds nothing but copies of one piece
	 * (`copiesOnlyPart`): the same count choice as the Print tab's (`PartPickSheet` in count mode), for
	 * every place that links, changes or logs a print of such a plate without marking pieces printing:
	 * linking a printer's job, confirming the printer's suggestion, "Change…" on the Now printing card and
	 * the log. `onpick` gets the number and the pieces it means (the first ones still to print); callers
	 * that talk to the server send the NUMBER, which the server resolves again.
	 */
	let {
		open = $bindable(false),
		view,
		plateNumber,
		initial = null,
		confirmText,
		testid = 'copies-pick',
		onpick
	}: {
		open?: boolean;
		view: BuildView;
		plateNumber: number;
		/** The number the field starts with; default all that are left. */
		initial?: number | null;
		/** Wording of the confirm button, e.g. "Link 2 of 16 tires" (`noun`: the part's name, lower case). */
		confirmText: (n: number, of: number, noun: string) => string;
		/** Test id prefix: every place that mounts one has its own (`copies-pick-link`, `-change`, `-log`, `-exp`). */
		testid?: string;
		onpick: (count: number, comps: number[], all: boolean) => void;
	} = $props();

	const c = $derived(copiesOnlyPart(view, plateNumber));
	const part = $derived(c ? view.parts.find((p) => p.slug === c.slug) : null);
	const items = $derived<PickItem[]>(
		(c?.left ?? []).map((i) => ({
			id: String(i),
			name: part?.components[i]?.name ?? `Piece ${i + 1}`
		}))
	);
</script>

{#if c && part}
	<PartPickSheet
		bind:open
		unit="piece"
		count
		noun={part.name.toLowerCase()}
		title="{part.name} in this print"
		{items}
		{initial}
		confirmText={(n, of) => confirmText(n, of, part.name.toLowerCase())}
		{testid}
		onprint={(picked) => onpick(picked.length, picked.map(Number), picked.length === c.left.length)}
	/>
{/if}
