<script lang="ts">
	import Dialog from './design/share/Dialog.svelte';

	/**
	 * "Where is it printing?": the small dialog behind choosing Printing when the workspace has
	 * enabled printers. A radio per printer (connected ones first, the first preselected; printers
	 * that are not connected get a muted "not connected") and "Not on a connected printer", which
	 * reads "Somewhere else" once a not-connected printer is listed.
	 * `parts` (more than one) adds a "Which part?" choice, for plates that print one part per run.
	 * Nothing is sent to the printer: the line below the list says so.
	 */
	let {
		printers,
		parts = [],
		note = '',
		preselect = null,
		onconfirm,
		onclose
	}: {
		printers: {
			id: string;
			name: string;
			connection?: 'link' | 'manual';
			status?: { state: string; fileName?: string } | null;
		}[];
		parts?: { slug: string; name: string }[];
		/** Which parts a partial start covers (shown under the title). */
		note?: string;
		/** Printer to preselect (the plate's planned printer) when it is listed. */
		preselect?: string | null;
		onconfirm: (printerId: string | null, slug: string | null) => void;
		onclose: () => void;
	} = $props();
	const uid = $props.id();
	// Connected first, not-connected (manual) after; stable within each group.
	const ordered = $derived([
		...printers.filter((p) => p.connection !== 'manual'),
		...printers.filter((p) => p.connection === 'manual')
	]);
	const hasManual = $derived(ordered.some((p) => p.connection === 'manual'));
	// svelte-ignore state_referenced_locally
	let where = $state<string>(ordered.find((p) => p.id === preselect)?.id ?? ordered[0]?.id ?? '');
	// svelte-ignore state_referenced_locally
	let part = $state<string>(parts[0]?.slug ?? '');
</script>

<Dialog title="Where is it printing?" {onclose} testid="where-printing">
	{#if note}<p class="wp-parts" data-testid="where-parts" title={note}>{note}</p>{/if}
	{#if parts.length > 1}
		<fieldset class="wp-set">
			<legend>Which part?</legend>
			{#each parts as p (p.slug)}
				<label class="wp-opt">
					<input
						type="radio"
						name="{uid}-part"
						value={p.slug}
						bind:group={part}
						data-testid="where-part-{p.slug}"
					/>
					<span>{p.name}</span>
				</label>
			{/each}
		</fieldset>
	{/if}
	<fieldset class="wp-set">
		<legend class="wp-sr">Printer</legend>
		{#each ordered as p (p.id)}
			<label class="wp-opt">
				<input
					type="radio"
					name="{uid}-where"
					value={p.id}
					bind:group={where}
					data-testid="where-printer-{p.id}"
				/>
				<span class="wp-text"
					>{p.name}{#if p.connection === 'manual'}
						<span class="muted wp-sfx" data-testid="where-manual-{p.id}">not connected</span
						>{/if}{#if p.connection !== 'manual' && p.status && (p.status.state === 'printing' || p.status.state === 'paused') && p.status.fileName}
						<small class="muted wp-job" data-testid="where-job-{p.id}"
							>{p.status.state === 'paused' ? 'Paused' : 'Printing'} now: {p.status.fileName}</small
						>{/if}</span
				>
			</label>
		{/each}
		<label class="wp-opt">
			<input type="radio" name="{uid}-where" value="" bind:group={where} data-testid="where-none" />
			<span>{hasManual ? 'Somewhere else' : 'Not on a connected printer'}</span>
		</label>
	</fieldset>
	<p class="muted wp-note">
		Start the print at the printer. The Build Tracker never sends a print to it.
	</p>
	<div class="wp-foot">
		<button class="btn" type="button" data-cancel onclick={onclose}>Cancel</button>
		<button
			class="btn primary"
			type="button"
			data-testid="where-confirm"
			onclick={() => onconfirm(where || null, parts.length > 1 ? part : null)}
			>Mark as printing</button
		>
	</div>
</Dialog>

<style>
	/* Long part lists stay to two lines (a phone sheet is narrow); the full text is the title. */
	.wp-parts {
		margin: 0 0 var(--sp-4);
		font-size: var(--fs-sm);
		color: var(--muted);
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		overflow-wrap: anywhere;
	}
	.wp-set {
		border: 0;
		margin: 0;
		padding: 0;
		display: grid;
		/* A fieldset is min-content wide by default; without this a long file name widens the sheet. */
		min-inline-size: 0;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--sp-2);
	}
	.wp-set legend {
		font-weight: 600;
		padding: 0 0 var(--sp-3);
	}
	.wp-sr {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
	}
	.wp-opt {
		display: flex;
		align-items: center;
		gap: var(--sp-5);
		min-height: 44px;
		padding: 0 var(--sp-4);
		border: 1px solid var(--line);
		border-radius: var(--r-md);
		cursor: pointer;
		overflow-wrap: anywhere;
	}
	.wp-opt:has(input:checked) {
		border-color: var(--accent);
		background: var(--accent-soft);
	}
	.wp-opt input {
		margin: 0;
		flex: none;
	}
	.wp-text {
		flex: 1 1 auto;
		min-width: 0;
		overflow: hidden;
	}
	.wp-job {
		display: block;
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.wp-sfx {
		margin-left: var(--sp-2);
		font-size: var(--fs-sm);
	}
	.wp-note {
		margin: 0;
		font-size: var(--fs-sm);
	}
	.wp-foot {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: var(--sp-4);
	}
</style>
