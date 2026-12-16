<script lang="ts">
	import { onMount } from 'svelte';
	import { getOrgSettings, saveOrgSettings, type OrgSettingsDto } from '#lib/client/api.ts';
	import type { PrinterStore } from '#lib/client/printer-store.svelte.ts';
	import { hasConnectedPrinter } from '#lib/printers/integrations-view.ts';

	/**
	 * "For all printers" at the bottom of the Printers page: automatic print logging (a checkbox
	 * line, or the hint while no printer is connected). Permissions are the server's; the controls
	 * only follow what it says.
	 */
	let { orgId, store, isEditor }: { orgId: string; store: PrinterStore; isEditor: boolean } =
		$props();

	let s = $state<OrgSettingsDto | null>(null);
	let canEdit = $state(false);
	let loadErr = $state('');
	let err = $state('');
	let busy = $state(false);

	onMount(() => {
		void getOrgSettings(orgId)
			.then((r) => {
				s = r.settings;
				canEdit = r.canEdit;
			})
			.catch((e) => (loadErr = e instanceof Error ? e.message : 'Could not load settings'));
	});

	async function setAutoLog(on: boolean) {
		busy = true;
		err = '';
		try {
			s = (await saveOrgSettings(orgId, { autoLogPrints: on })).settings;
		} catch (e) {
			err = e instanceof Error ? e.message : 'Could not save';
		} finally {
			busy = false;
		}
	}
</script>

<section class="fa" aria-labelledby="fa-h">
	<div class="fa-head">
		<h2 id="fa-h">For all printers</h2>
	</div>
	{#if loadErr}<div class="error" role="alert">{loadErr}</div>{/if}
	<div class="ds-rules" data-testid="autolog-section">
		{#if store.loaded && !hasConnectedPrinter(store.printers)}
			<div class="ds-rules__row fa-set">
				<span class="fa-k"
					><b>Log finished prints automatically</b><span data-testid="autolog-hint"
						>This appears once a printer is connected: a printer that is not connected cannot tell
						the app when a print finishes.</span
					></span
				>
			</div>
		{:else if s}
			{#if canEdit}
				<label class="ds-rules__row fa-set fa-check">
					<input
						type="checkbox"
						checked={s.autoLogPrints}
						disabled={busy}
						data-testid="autolog"
						onchange={(e) => setAutoLog(e.currentTarget.checked)}
					/>
					<span class="fa-k"
						><b>Log finished prints automatically</b><span
							>With the plate's slicer grams and the printer's print time. Off: you confirm each
							print log.</span
						></span
					>
				</label>
			{:else}
				<div class="ds-rules__row fa-set">
					<span class="fa-k"><b>Log finished prints automatically</b></span>
					<span class="fa-v" data-testid="autolog-value">{s.autoLogPrints ? 'On' : 'Off'}</span>
				</div>
			{/if}
		{/if}

		{#if store.loaded && !canEdit && s}
			<p class="fa-readonly">
				{isEditor
					? 'Only team owners can change these.'
					: 'Only team owners and editors can change these.'}
			</p>
		{/if}
	</div>
	{#if err}<div class="error" role="alert">{err}</div>{/if}
</section>

<style>
	.fa {
		display: grid;
		gap: var(--sp-5);
		align-content: start;
		min-width: 0;
	}
	.fa-head {
		display: flex;
		align-items: center;
		gap: var(--sp-3);
	}
	.fa h2 {
		margin: 0;
		font-size: var(--fs-xl);
	}
	.fa-set {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		column-gap: var(--sp-5);
		padding-block: var(--sp-3);
	}
	.fa-check {
		grid-template-columns: auto minmax(0, 1fr);
		cursor: pointer;
	}
	.fa-check input {
		width: 18px;
		height: 18px;
		accent-color: var(--accent);
	}
	.fa-k {
		display: grid;
		gap: 1px;
		min-width: 0;
	}
	.fa-k b {
		font-weight: 600;
		font-size: var(--fs-md);
	}
	.fa-k span {
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	.fa-v {
		display: inline-flex;
		align-items: center;
		gap: var(--sp-3);
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	.fa-readonly {
		margin: 0;
		padding: var(--sp-4) var(--sp-7) var(--sp-5);
		border-top: 1px solid var(--line);
		font-size: var(--fs-sm);
		color: var(--muted);
	}
	.error {
		white-space: normal;
	}
</style>
