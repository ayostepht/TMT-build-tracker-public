<script lang="ts">
	import { colorOrToken } from '#lib/printers/safe-color.ts';
	import type { SwapSuggestion } from '#lib/domain/plan-move.ts';
	import { durLabel, whenLabel } from './plan-view.ts';
	import { swapDiffLabel, swapDiffWords } from './plan-move-ui.ts';

	/**
	 * "Swap with…": plates that use the same main filament color and take about as long, closest first
	 * (`live.swapSuggestions`). Each takes the other's printer and place, so the loaded filament stays and the
	 * day's plan hardly changes. Test ids: `plan-swap-list`, `plan-swap-item` (`data-plate`, `data-build`),
	 * `plan-swap-empty`.
	 */
	let {
		suggestions,
		now,
		tz,
		onpick
	}: {
		suggestions: SwapSuggestion[];
		now: number;
		tz: string;
		onpick: (s: SwapSuggestion) => void;
	} = $props();
</script>

{#if suggestions.length}
	<ul class="psw" data-testid="plan-swap-list">
		{#each suggestions as s (`${s.buildId ?? 'own'}:${s.unitKey}`)}
			<li>
				<button
					type="button"
					class="psw-item"
					data-testid="plan-swap-item"
					data-plate={s.plate}
					data-build={s.buildId ?? ''}
					aria-label="Swap with plate {s.plate} {s.label}{s.buildName
						? ` of ${s.buildName}`
						: ''}, {s.color.name}, on {s.printerName}, {whenLabel(s.start, now, tz)}, {durLabel(
						s.durationSec * 1000
					)}, {swapDiffWords(s.diffSec)}{s.soft.length ? ', asks you to confirm' : ''}"
					onclick={() => onpick(s)}
				>
					<span
						class="psw-sw"
						style:background={colorOrToken(s.color.hex, 'var(--ptl-other)')}
						aria-hidden="true"
					></span>
					<span class="psw-main">
						<b class="psw-t">{s.label}{s.buildName ? ` · ${s.buildName}` : ''}</b>
						<span class="psw-m"
							>{s.color.name} · {s.printerName} · {whenLabel(s.start, now, tz)}</span
						>
						{#if s.soft.length}<span class="psw-soft">{s.soft[0].message}</span>{/if}
					</span>
					<span class="psw-d">
						<span>{durLabel(s.durationSec * 1000)}</span>
						<b class="psw-diff" class:psw-shorter={s.diffSec < 0} data-testid="plan-swap-diff"
							>{swapDiffLabel(s.diffSec)}</b
						>
					</span>
				</button>
			</li>
		{/each}
	</ul>
{:else}
	<p class="psw-empty" data-testid="plan-swap-empty">
		No plate to swap with: none uses the same main filament color and takes about as long. Use "Move
		to…" to put this plate somewhere else.
	</p>
{/if}

<style>
	.psw {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--sp-3);
	}
	.psw-item {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: center;
		gap: var(--sp-5);
		width: 100%;
		min-height: 48px;
		padding: var(--sp-4) var(--sp-5);
		border: 1px solid var(--line);
		border-radius: var(--r-md);
		background: var(--card);
		color: var(--ink);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.psw-item:hover {
		border-color: var(--accent);
	}
	.psw-item:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	.psw-sw {
		width: 22px;
		height: 22px;
		border-radius: 6px;
		box-shadow: inset 0 0 0 1px var(--ptl-edge);
	}
	.psw-main {
		display: grid;
		gap: var(--sp-1);
		min-width: 0;
	}
	.psw-t {
		overflow-wrap: anywhere;
	}
	.psw-m,
	.psw-soft {
		font-size: var(--fs-sm);
		color: var(--muted);
		overflow-wrap: anywhere;
	}
	.psw-soft {
		color: var(--warn);
	}
	.psw-d {
		display: grid;
		justify-items: end;
		font-size: var(--fs-sm);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.psw-diff {
		color: var(--ink);
	}
	.psw-shorter {
		color: var(--ok);
	}
	.psw-empty {
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--muted);
	}
</style>
