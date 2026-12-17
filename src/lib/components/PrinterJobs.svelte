<script lang="ts">
	import { printerStoreFor } from '#lib/client/printer-store.svelte.ts';
	import { fmtRemaining, unloggedNoticeOwners } from '#lib/printers/status.ts';
	import { getBuildCtx } from './build-context.svelte.ts';
	import ConfirmPrintLog from './ConfirmPrintLog.svelte';
	import JobLinkControl from './JobLinkControl.svelte';
	import UnloggedNotice from './UnloggedNotice.svelte';

	/**
	 * Above the Now printing cards: running jobs no one has linked to a plate yet ("Link to
	 * plate…") and finished jobs waiting for their print log ("Confirm print log").
	 */
	const ctx = getBuildCtx();
	const store = printerStoreFor(ctx, ctx.view.build.organizationId, ctx.view.build.id);
	$effect(() => store.acquire());

	const unlinked = $derived(
		store.jobs.filter(
			(j) =>
				!j.buildId &&
				(j.status === 'printing' || j.status === 'paused') &&
				store.printers.find((p) => p.id === j.printerId)?.enabled !== false
		)
	);
	/** Running jobs of this build: a link just made (or an earlier one) may share a plate with an unlogged print. */
	const linkedRunning = $derived(
		store.jobs.filter(
			(j) =>
				j.buildId === ctx.id &&
				j.plateNumber != null &&
				(j.status === 'printing' || j.status === 'paused')
		)
	);
	/** One notice per plate: the first linked job on it names the unlogged prints. */
	const unloggedOwners = $derived(unloggedNoticeOwners(linkedRunning, store.jobs));
	const pending = $derived(store.jobs.filter((j) => j.pendingConfirm && j.buildId === ctx.id));
</script>

{#each unlinked as j (j.id)}
	{@const live = store.status(j.printerId)}
	<section class="pj" data-testid="unlinked-job">
		<p class="pj-line">
			<b>{j.printerName}</b> is printing <span class="pj-file">{j.fileName}</span>
			{#if j.progress != null}<span class="ds-facts"
					>({Math.round(j.progress)}%{#if live?.remainingSec !== undefined}, {fmtRemaining(
							live.remainingSec
						)} left{/if})</span
				>{/if}
		</p>
		<p class="pj-line"><span class="ds-state ds-state--warn">Not linked to a plate yet.</span></p>
		{#if ctx.canEdit}
			<div class="pj-link">
				<JobLinkControl
					job={j}
					{ctx}
					exp={store.expected.find((e) => e.jobId === j.id && e.buildId === ctx.id)}
					jobs={store.jobs}
					onlinked={() => store.load()}
				/>
			</div>
		{/if}
	</section>
{/each}

{#each linkedRunning as j (j.id)}
	{@const owned = unloggedOwners.get(j.id)}
	{#if owned}
		<UnloggedNotice unlogged={owned} buildId={ctx.id} testid="linked-unlogged" linked />
	{/if}
{/each}

{#each pending as j (j.id)}
	<ConfirmPrintLog job={j} ondone={() => store.load()} />
{/each}

<style>
	/* A flat block under a hairline, like the print-log block it sits beside: no box, no coloured
	   edge; the state is said by a word. */
	.pj {
		display: grid;
		gap: var(--sp-4);
		border-top: 1px solid var(--line);
		padding: var(--sp-5) 0 var(--sp-2);
		margin-bottom: var(--sp-5);
		font-size: var(--fs-md);
		min-width: 0;
	}
	.pj-line {
		margin: 0;
	}
	.pj-file {
		font-family: var(--f-mono);
		font-size: var(--fs-xs);
		overflow-wrap: anywhere;
	}
	.pj-link {
		display: grid;
		gap: var(--sp-4);
		justify-items: start;
		min-width: 0;
	}
</style>
