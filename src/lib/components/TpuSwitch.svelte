<script lang="ts" module>
	/** The three states of "Prints TPU": not set (the planner places TPU plates with a caveat), yes, no. */
	export type TpuChoice = 'unset' | 'yes' | 'no';
	export const tpuChoiceOf = (v: boolean | null | undefined): TpuChoice =>
		v === true ? 'yes' : v === false ? 'no' : 'unset';
	/** The stored value for a choice: `undefined` (Not set) leaves the key out of the saved schedule. */
	export const tpuValueOf = (c: TpuChoice): boolean | undefined =>
		c === 'yes' ? true : c === 'no' ? false : undefined;
</script>

<script lang="ts">
	/**
	 * "Prints TPU" as Not set / Yes / No. Used in Plan settings → Printers and the printer schedule sheet.
	 * The container is `plan-tpu`; options carry `data-value` (`unset|yes|no`).
	 */
	let {
		value,
		modelDefaultYes = false,
		onchange
	}: {
		value: TpuChoice;
		/** The catalog says this model usually prints TPU (shown as a hint under Not set). */
		modelDefaultYes?: boolean;
		onchange: (v: TpuChoice) => void;
	} = $props();

	const uid = $props.id();
	const options: { v: TpuChoice; label: string }[] = [
		{ v: 'unset', label: 'Not set' },
		{ v: 'yes', label: 'Yes' },
		{ v: 'no', label: 'No' }
	];
</script>

<div class="tpu-sw">
	<span class="tpu-sw-label" id="{uid}-l">Prints TPU</span>
	<div
		class="ds-seg ds-seg--sm tpu-sw-seg"
		role="group"
		aria-labelledby="{uid}-l"
		data-testid="plan-tpu"
	>
		{#each options as o (o.v)}
			<button
				type="button"
				data-value={o.v}
				aria-pressed={value === o.v}
				onclick={() => onchange(o.v)}>{o.label}</button
			>
		{/each}
	</div>
	{#if modelDefaultYes && value === 'unset'}
		<span class="tpu-sw-hint">Model default: yes</span>
	{/if}
</div>

<style>
	.tpu-sw {
		display: grid;
		gap: var(--sp-2);
		font-size: var(--fs-sm);
		min-width: 0;
		justify-items: start;
	}
	.tpu-sw-label {
		font-weight: 600;
	}
	.tpu-sw-hint {
		color: var(--muted);
	}
</style>
