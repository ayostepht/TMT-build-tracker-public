<script lang="ts">
	import { resolve } from '$app/paths';
	import { clockTime } from '#lib/domain/format.ts';
	import {
		unloggedEndedJobs,
		unloggedNoticeAll,
		type PrinterJobView
	} from '#lib/printers/status.ts';

	/**
	 * "Plate 9 has an unlogged failed print from 12:22 AM. Log it first so its time and filament
	 * count." A finished print of the same plate/parts that nobody logged yet: said, never blocking.
	 * Derived from the printer store's jobs, so it goes away as soon as that print is logged or
	 * dismissed. Renders nothing otherwise. Used before linking (`ExpectedConfirm`) and after
	 * (`PrinterJobs`, the Printers page).
	 */
	let {
		jobs,
		buildId,
		plateNumber,
		partSlugs,
		exceptJobId,
		unlogged: given,
		testid,
		linked = false,
		line = false
	}: {
		jobs?: PrinterJobView[];
		buildId?: string;
		plateNumber?: number;
		partSlugs?: string[] | null;
		/** The job being linked or already linked: it is not its own earlier print. */
		exceptJobId?: string;
		/**
		 * The unlogged prints to name, already picked by the caller (`unloggedNoticeOwners`, so a
		 * plate with two linked jobs says it once). Without it they are found from the other props.
		 */
		unlogged?: PrinterJobView[];
		/** Test id of the notice; the pill-link gets `<testid>-open`. */
		testid: string;
		/** The job is already linked: the sentence says "Log it" instead of "Log it first". */
		linked?: boolean;
		/**
		 * A ruled line for a printer's card on the Printers page: a "Not logged" state word, the
		 * sentence and the pill on a tinted row, no box and no coloured edge. Place it as a direct
		 * child of the `.ds-rules` card.
		 */
		line?: boolean;
	} = $props();

	const all = $derived(
		given ?? unloggedEndedJobs(jobs ?? [], buildId ?? '', plateNumber ?? 0, partSlugs, exceptJobId)
	);
	const unlogged = $derived(all[0]);
	const note = $derived.by(() => {
		if (!unlogged) return '';
		return unloggedNoticeAll(all, (j) => {
			const at = j.finishedAt ?? j.startedAt;
			return at ? clockTime(new Date(at).getTime()) : '';
		});
	});
	/** Take the user to that job's "Confirm print log" when it is on this page, else to the build. */
	function showLog(e: MouseEvent) {
		const box = unlogged && document.getElementById(`confirm-log-${unlogged.id}`);
		if (!box) return;
		e.preventDefault();
		box.scrollIntoView({ block: 'center' });
		box.focus({ preventScroll: true });
	}
</script>

{#if unlogged && line}
	<div class="ds-rules__row ul-line" data-testid={testid}>
		<div class="ul-main">
			<span class="ds-state ds-state--warn">Not logged</span>
			<span>
				{note}
				{linked
					? 'Log it so its time and filament count.'
					: 'Log it first so its time and filament count.'}
			</span>
		</div>
		<a
			class="pill-link"
			href={resolve('/(app)/builds/[id]', { id: unlogged.buildId ?? buildId ?? '' })}
			data-testid="{testid}-open"
			onclick={showLog}>Open print log</a
		>
	</div>
{:else if unlogged}
	<p class="unlogged" data-testid={testid}>
		{note}
		{linked
			? 'Log it so its time and filament count.'
			: 'Log it first so its time and filament count.'}
		<a
			class="pill-link"
			href={resolve('/(app)/builds/[id]', { id: unlogged.buildId ?? buildId ?? '' })}
			data-testid="{testid}-open"
			onclick={showLog}>Open print log</a
		>
	</p>
{/if}

<style>
	.ul-line {
		justify-content: space-between;
		flex-wrap: wrap;
		padding-block: var(--sp-3);
		padding-right: var(--sp-4);
		background: color-mix(in srgb, var(--warn-soft) 55%, var(--card));
	}
	.ul-main {
		display: grid;
		gap: 2px;
		min-width: 0;
		flex: 1 1 9rem;
		font-size: var(--fs-sm);
		overflow-wrap: anywhere;
	}
	.unlogged {
		margin: 0;
		padding: var(--sp-4) var(--sp-5);
		border: 1px solid var(--line);
		border-left: 4px solid var(--warn);
		border-radius: var(--r-md);
		background: var(--card);
		font-size: var(--fs-sm);
		overflow-wrap: anywhere;
	}
</style>
