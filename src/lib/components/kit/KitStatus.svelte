<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import InfoTip from '#lib/components/InfoTip.svelte';
	import KitCredit from '#lib/components/kit/KitCredit.svelte';
	import { getKitStatus } from '#lib/client/api.ts';
	import { kitChecklist, type ChecklistRow, type KitStatusDto } from '#lib/domain/kit-import.ts';

	/**
	 * What this install holds for the kit: 3D chair, print geometry and the optional guide, each
	 * with a warning and a hint when something is missing. Loads itself; call `refresh()` after an import.
	 */
	let {
		templateId,
		compact = false,
		onloaded,
		head
	}: {
		templateId: string;
		compact?: boolean;
		onloaded?: (info: { canImport: boolean }) => void;
		/** Extra content in the head row beside the title (full mode only): an info tip, an action. */
		head?: Snippet;
	} = $props();

	let status = $state<KitStatusDto | null>(null);
	let error = $state('');

	export async function refresh() {
		try {
			const r = await getKitStatus(templateId);
			status = r.status;
			error = '';
			onloaded?.({ canImport: r.canImport });
		} catch (e) {
			error = e instanceof Error ? e.message : 'Could not load the kit status';
		}
	}
	onMount(refresh);

	const rows = $derived<ChecklistRow[]>(status ? kitChecklist(status) : []);
	const tone = { ok: 'ok', partial: 'warn', missing: 'bad', info: 'todo' } as const;
	const mark = {
		ok: 'Ready',
		partial: 'Needs attention',
		missing: 'Missing',
		info: 'Optional'
	} as const;
</script>

<section
	class="ks"
	class:compact
	class:ds-rules={!compact}
	data-testid="kit-status"
	aria-label="MakeGood files status"
>
	{#if !compact}
		<div class="ds-rules__head ks-head">
			<h2>MakeGood files</h2>
			{@render head?.()}
		</div>
	{/if}
	{#if error}<p class="error ks-msg" role="alert">{error}</p>{/if}
	{#if !status && !error}<p class="muted ks-msg">Loading…</p>{/if}
	<ul>
		{#each rows as r (r.id)}
			{@const more = compact ? [] : r.lines.slice(1)}
			{@const loud = r.state === 'partial' || r.state === 'missing'}
			{@const tipNotes = compact || loud ? [] : r.notes}
			<li data-testid="kit-row-{r.id}" data-state={r.state}>
				<div class="ks-row">
					<strong class="ks-title">{r.title}</strong>
					<span class="ks-what">{r.lines[0] ?? ''}</span>
					<span class="ds-state ds-state--{tone[r.state]}">{mark[r.state]}</span>
					<span class="ks-act">
						{#if more.length || tipNotes.length}
							<InfoTip label="About the {r.title} files">
								{#each more as l (l)}<p>{l}</p>{/each}
								{#each tipNotes as n (n)}<p data-testid="kit-note">{n}</p>{/each}
							</InfoTip>
						{/if}
						{#if r.link}
							<!-- eslint-disable svelte/no-navigation-without-resolve -->
							<a class="btn ghost sm" href={r.link.href} target="_blank" rel="noopener noreferrer"
								>{r.link.text}</a
							>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						{/if}
					</span>
				</div>
				{#if (loud || compact) && r.notes.length}
					<div class="ks-extra">
						{#each r.notes as n (n)}<p data-testid="kit-note">{n}</p>{/each}
					</div>
				{/if}
				{#if r.hints.length}
					<div class="ks-extra ks-hints">
						{#each r.hints as h (h)}<p>{h}</p>{/each}
					</div>
				{/if}
			</li>
		{/each}
	</ul>
	{#if !compact}<div class="ks-foot"><KitCredit /></div>{/if}
</section>

<style>
	.ks {
		min-width: 0;
	}
	.ks-head h2 {
		margin: 0;
	}
	.ks-msg {
		margin: 0;
		padding: var(--sp-5) var(--sp-7);
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	li {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	li {
		border-top: 1px solid var(--line);
		padding: var(--sp-4) var(--sp-7);
	}
	.ks-row {
		display: grid;
		grid-template-columns: 150px minmax(0, 1fr) auto auto;
		align-items: center;
		gap: var(--sp-1) var(--sp-7);
		min-height: 28px;
	}
	.ks-title {
		font-weight: 600;
	}
	.ks-what {
		font-size: var(--fs-md);
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}
	.ks-act {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: var(--sp-4);
		min-width: 20px;
	}
	.ks-extra {
		margin-top: var(--sp-2);
		font-size: var(--fs-sm);
		display: grid;
		gap: var(--sp-1);
	}
	.ks-extra p {
		margin: 0;
		color: var(--muted);
	}
	.ks-hints p {
		color: var(--ink);
	}
	.ks-foot {
		padding: var(--sp-4) var(--sp-7);
		border-top: 1px solid var(--line);
	}
	@media (pointer: coarse) {
		.ks-row {
			min-height: 44px;
		}
	}
	@media (max-width: 760px) {
		.ks-row {
			grid-template-columns: minmax(0, 1fr) auto auto;
		}
		.ks-what {
			grid-column: 1 / -1;
			grid-row: 2;
			font-size: var(--fs-sm);
		}
	}
	/* compact: lives inside another card, so no surface of its own */
	.compact li {
		padding-inline: 0;
	}
	.compact li:first-child {
		border-top: 0;
		padding-top: 0;
	}
	.compact .ks-row {
		grid-template-columns: minmax(0, 1fr) auto auto;
	}
	.compact .ks-what {
		grid-column: 1 / -1;
		grid-row: 2;
		font-size: var(--fs-sm);
	}
</style>
