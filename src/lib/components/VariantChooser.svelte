<script lang="ts">
	import type { VariantGroup } from '#lib/domain/types.ts';
	import InfoTip from '#lib/components/InfoTip.svelte';

	/**
	 * One radio list per variant group. Presentational: the parent owns `choices`
	 * and reacts to `onselect` (build Settings calls the API; the New build form
	 * just stores it). With `fieldPrefix` the radios carry `name="<prefix><group>"`
	 * so a plain form post includes the choices.
	 */
	let {
		groups,
		choices,
		partNames = {},
		disabled = false,
		fieldPrefix = '',
		onselect
	}: {
		groups: VariantGroup[];
		choices: Record<string, string>;
		partNames?: Record<string, string>;
		disabled?: boolean;
		fieldPrefix?: string;
		onselect?: (group: string, option: string) => void;
	} = $props();

	const chosen = (g: VariantGroup) => choices[g.key] ?? g.defaultOption;
</script>

{#if groups.length}
	<div class="variants">
		{#each groups as g (g.key)}
			<fieldset class="vc-group" {disabled}>
				<legend>{g.name}</legend>
				{#each g.options as o (o.key)}
					<div class="opt" class:on={chosen(g) === o.key}>
						<label class="opt-pick">
							<input
								type="radio"
								name={`${fieldPrefix}${g.key}`}
								value={o.key}
								checked={chosen(g) === o.key}
								onchange={() => onselect?.(g.key, o.key)}
							/>
							<span class="text">
								<b>{o.name}</b>
								<!-- The sentence lives in the tip beside the card; this copy keeps the radio's name complete. -->
								{#if o.description}<span class="sr-only">{o.description}</span>{/if}
								<span class="parts muted">
									{#if o.parts.length}
										Prints: {o.parts.map((s) => partNames[s] ?? s).join(', ')}
									{:else}
										Prints nothing
									{/if}
								</span>
							</span>
						</label>
						{#if o.description}
							<!-- Beside the label, not inside it: a tap on the tip never selects the option. -->
							<span class="opt-tip"><InfoTip label="About {o.name}">{o.description}</InfoTip></span>
						{/if}
					</div>
				{/each}
			</fieldset>
		{/each}
	</div>
{/if}

<style>
	.variants {
		display: grid;
		gap: 0.75rem;
	}
	.vc-group {
		display: grid;
		gap: 0.4rem;
		margin: 0;
		padding: 0;
		border: 0;
		min-width: 0;
	}
	legend {
		padding: 0;
		margin-bottom: 0.25rem;
		font-weight: 600;
	}
	.opt {
		display: flex;
		gap: 0.4rem;
		align-items: flex-start;
		border: 1px solid var(--line);
		background: var(--card);
		border-radius: 8px;
	}
	.opt-pick {
		display: flex;
		flex: 1 1 auto;
		min-width: 0;
		gap: 0.6rem;
		align-items: flex-start;
		padding: 0.55rem 0.7rem;
		cursor: pointer;
	}
	.opt-tip {
		flex: none;
		padding: 0.55rem 0.7rem 0 0;
	}
	.opt.on {
		border-color: var(--accent);
		background: var(--accent-soft);
	}
	.opt input {
		margin-top: 0.25rem;
	}
	.text {
		display: grid;
		gap: 0.15rem;
		min-width: 0;
	}
	.parts {
		font-size: 0.85em;
	}
	/* phone: the whole option row is the tap target and the radio is easy to see */
	@media (pointer: coarse), (max-width: 760px) {
		.opt-pick {
			min-height: 44px;
			box-sizing: border-box;
			align-items: center;
		}
		.opt-pick input {
			flex: none;
			width: 22px;
			height: 22px;
			margin: 0;
			accent-color: var(--accent);
		}
	}
	fieldset:disabled .opt-pick {
		cursor: default;
	}
</style>
