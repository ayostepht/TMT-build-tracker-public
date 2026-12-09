<script lang="ts">
	import { followProp } from './follow-prop.svelte.ts';
	let {
		label,
		value,
		title = 'Grams your slicer shows for this plate',
		disabled = false,
		onsave
	}: {
		label: string;
		value: number | null | undefined;
		title?: string;
		disabled?: boolean;
		onsave: (v: number | null) => void;
	} = $props();

	// The box follows `value` except while the maker is typing in it (see `followProp`). It has no `value`
	// attribute on purpose: Svelte re-applies a templated `value` when another attribute changes in the same
	// refresh, which emptied a box being typed in.
	let el = $state<HTMLInputElement>();
	const follow = followProp(
		() => el,
		() => String(value ?? '')
	);

	function commit(e: Event & { currentTarget: HTMLInputElement }) {
		follow.committed();
		save(e.currentTarget);
	}

	function save(input: HTMLInputElement) {
		const raw = input.value;
		onsave(raw === '' ? null : Math.max(0, Number(raw)));
	}
</script>

<label class="slicer-in" {title}>
	{label}
	<input
		type="number"
		min="0"
		step="1"
		placeholder="g"
		bind:this={el}
		{disabled}
		oninput={follow.input}
		onblur={(e) => {
			// focus lost with typed text that no change event saved: save it rather than drop it
			if (follow.blur() && e.currentTarget.value !== String(value ?? '')) save(e.currentTarget);
		}}
		onchange={commit}
		onkeydown={(e) => {
			if (e.key === 'Enter') e.currentTarget.blur();
			else if (e.key === 'Escape') follow.abandon();
		}}
	/>
	g
</label>
