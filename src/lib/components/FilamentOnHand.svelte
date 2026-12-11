<script lang="ts">
	import { setFilamentOnHand } from '#lib/client/api.ts';
	import { dateIn } from '#lib/domain/schedule-windows.ts';
	import { getBuildCtx } from './build-context.svelte.ts';
	import { calendarDayLabel, localZone } from './plan-view.ts';

	/**
	 * "Not on hand" for one colour of this build: the print planner skips prints that need it until it is
	 * back. A switch plus an optional "back on" date (the maker's local day, read as local midnight). Used
	 * on the Overview's Filament card (one per colour) and inline in the Plan view's "Waiting for filament"
	 * list (`compact`: one line, the help sentence is said once above the list). Viewers see the state as text; a Studio draft has no stock and shows nothing.
	 * Test ids: `on-hand-toggle`, `on-hand-date`, `on-hand-state`.
	 */
	let { role, compact = false }: { role: string; compact?: boolean } = $props();
	const ctx = getBuildCtx();
	const f = $derived(ctx.filament(role));
	const off = $derived(!!f?.notOnHand);
	const today = dateIn(Date.now(), localZone());
	const uid = $props.id();
	let busy = $state(false);

	const dayLabel = calendarDayLabel;

	async function save(notOnHand: boolean, backOn: string | null) {
		if (busy) return;
		busy = true;
		await ctx.act(() => setFilamentOnHand(ctx.id, role, { notOnHand, backOn }));
		busy = false;
	}
</script>

{#if f && ctx.view.build.kind !== 'draft'}
	<div class="foh" class:compact data-testid="on-hand" data-role={role}>
		{#if ctx.canEdit}
			<div class="foh-row">
				<label class="foh-sw">
					<input
						type="checkbox"
						role="switch"
						data-testid="on-hand-toggle"
						checked={off}
						disabled={busy}
						onchange={(e) => save(e.currentTarget.checked, off ? f.backOn : null)}
					/>
					<span>Not on hand</span>
				</label>
				{#if off}
					<label class="foh-date" for="{uid}-back">
						<span>Back on (optional)</span>
						<input
							id="{uid}-back"
							type="date"
							min={today}
							value={f.backOn ?? ''}
							disabled={busy}
							data-testid="on-hand-date"
							onchange={(e) => save(true, e.currentTarget.value || null)}
						/>
					</label>
				{/if}
			</div>
			{#if !compact}
				<p class="foh-help">The plan skips prints that need it until it's back.</p>
			{/if}
		{:else if off}
			<p class="foh-help" data-testid="on-hand-state">
				Not on hand{f.backOn ? `, back ${dayLabel(f.backOn)}` : ''}. The plan skips prints that need
				it until it's back.
			</p>
		{/if}
	</div>
{/if}

<style>
	.foh {
		display: grid;
		gap: var(--sp-2);
		min-width: 0;
	}
	.foh-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--sp-3) var(--sp-8);
	}
	.foh-sw {
		display: inline-flex;
		align-items: center;
		gap: var(--sp-3);
		min-height: 44px;
		cursor: pointer;
		font-size: var(--fs-sm);
		font-weight: 600;
	}
	.foh-sw input {
		width: 20px;
		height: 20px;
		margin: 0;
		accent-color: var(--warn);
	}
	.foh-date {
		display: inline-flex;
		align-items: center;
		gap: var(--sp-3);
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.foh-date input {
		min-height: 36px;
	}
	.foh-help {
		margin: 0;
		font-size: var(--fs-xs);
		line-height: 1.35;
		color: var(--muted);
	}
	.compact .foh-sw {
		min-height: 36px;
	}
	@media (pointer: coarse) {
		.foh-date input {
			font-size: 16px;
		}
	}
</style>
