<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { getPrinterOptions, removePrinter, updatePrinter } from '#lib/client/api.ts';
	import { createAsk } from '#lib/client/ask.svelte.ts';
	import type { PrinterStore } from '#lib/client/printer-store.svelte.ts';
	import { describePrefs } from '#lib/domain/printer-prefs.ts';
	import { summarizeSchedule } from '#lib/domain/schedule-summary.ts';
	import type { ConnectionOptionView } from '#lib/printers/connection-options.ts';
	import { connectionLabel, optionForPrinter } from '#lib/printers/integrations-view.ts';
	import type { PrinterPublic } from '#lib/printers/status.ts';
	import AskDialog from './AskDialog.svelte';
	import Icon from './Icon.svelte';
	import PrinterForm from './PrinterForm.svelte';
	import PrinterPrefsEditor from './PrinterPrefsEditor.svelte';
	import PrinterScheduleSheet, { kitPrefOptions } from './PrinterScheduleSheet.svelte';
	import PrinterSheet from './PrinterSheet.svelte';
	import { tpuChoiceOf } from './TpuSwitch.svelte';

	/**
	 * "Settings" of one printer, a ruled list: Hours (with Prints TPU, in its sheet), Prefers, Camera
	 * and Connection (the connection sheet holds the edit form; secrets stay write-only), Stop/Resume monitoring and Remove. Viewers see the values only.
	 * Permissions are the server's: every control here calls an endpoint that checks the role.
	 */
	let {
		orgId,
		slug,
		store,
		printer,
		canEdit
	}: {
		orgId: string;
		slug: string;
		store: PrinterStore;
		printer: PrinterPublic;
		canEdit: boolean;
	} = $props();

	const asking = createAsk();
	let hoursOpen = $state(false);
	let prefsOpen = $state(false);
	let connOpen = $state(false);
	let error = $state('');
	let busy = $state(false);

	let options = $state<ConnectionOptionView[]>([]);
	$effect(() => {
		if (!canEdit) return;
		void getPrinterOptions()
			.then((r) => (options = r.connectionOptions))
			.catch((e) => (error = e instanceof Error ? e.message : 'Could not load the options'));
	});
	const option = $derived(optionForPrinter(options, printer));

	const sched = $derived(printer.planner.schedule);
	const scheduleText = $derived(summarizeSchedule(sched) || 'No schedule set');
	const TPU_WORD = { unset: 'Not set', yes: 'Yes', no: 'No' } as const;
	const tpuText = $derived(TPU_WORD[tpuChoiceOf(sched?.tpu)]);
	const prefsText = $derived(describePrefs(sched?.prefer) || 'Nothing');
	const manual = $derived(printer.connection === 'manual');
	const monitoring = $derived(
		manual ? 'Logged by hand' : printer.enabled ? 'Monitoring' : 'Monitoring stopped'
	);
	const cameraText = $derived(printer.cameraEnabled ? 'Shown while printing' : 'Off');

	async function toggle() {
		busy = true;
		error = '';
		try {
			await updatePrinter(printer.id, { enabled: !printer.enabled });
			await store.load();
		} catch (e) {
			error = e instanceof Error ? e.message : 'Failed';
		} finally {
			busy = false;
		}
	}
	async function remove() {
		if (
			!(await asking.ask(
				`Remove ${printer.name}? Its saved connection details and print history on this page are deleted. A print that is running on it is not affected.`,
				{ title: 'Remove printer?', confirmLabel: 'Remove', danger: true }
			))
		)
			return;
		error = '';
		try {
			await removePrinter(printer.id);
			await goto(resolve('/(app)/teams/[slug]/printers', { slug }));
		} catch (e) {
			error = e instanceof Error ? e.message : 'Failed';
		}
	}
	async function connectionDone() {
		connOpen = false;
		await store.load();
	}
</script>

<section class="ps-sec" aria-labelledby="ps-h" data-testid="printer-settings">
	<h2 id="ps-h">{canEdit ? 'Settings' : 'Hours and settings'}</h2>
	{#if error}<div class="error" role="alert">{error}</div>{/if}

	{#if canEdit}
		<div class="ds-rules">
			<button
				class="ds-rules__row ps-set"
				type="button"
				data-testid="schedule-open"
				onclick={() => (hoursOpen = true)}
			>
				<span class="ps-k"><b>Hours</b><span>When someone can take a print off</span></span>
				<span class="ps-v"
					><span data-testid="schedule-summary">{scheduleText}</span><Icon
						name="chevron"
						size={14}
					/></span
				>
			</button>
			<button class="ds-rules__row ps-set" type="button" onclick={() => (hoursOpen = true)}>
				<span class="ps-k"><b>Prints TPU</b></span>
				<span class="ps-v" data-testid="printer-tpu"
					>{tpuText}<Icon name="chevron" size={14} /></span
				>
			</button>
			<button
				class="ds-rules__row ps-set"
				type="button"
				data-testid="prefs-open"
				onclick={() => (prefsOpen = true)}
			>
				<span class="ps-k"
					><b>Prefers</b><span>Plates the planner gives this printer first</span></span
				>
				<span class="ps-v">{prefsText}<Icon name="chevron" size={14} /></span>
			</button>
			{#if !manual}
				<button
					class="ds-rules__row ps-set"
					type="button"
					data-testid="camera-open"
					onclick={() => (connOpen = true)}
				>
					<span class="ps-k"><b>Camera</b></span>
					<span class="ps-v">{cameraText}<Icon name="chevron" size={14} /></span>
				</button>
			{/if}
			<button
				class="ds-rules__row ps-set"
				type="button"
				data-testid="edit-printer"
				onclick={() => (connOpen = true)}
			>
				<span class="ps-k"
					><b>Connection</b><span
						><span data-testid="row-connection">{connectionLabel(printer)}</span> ·
						<span data-testid="row-state">{monitoring}</span></span
					></span
				>
				<span class="ps-v">Edit<Icon name="chevron" size={14} /></span>
			</button>
			<div class="ds-rules__row ps-danger">
				{#if !manual}
					<button
						class="btn sm"
						type="button"
						disabled={busy}
						data-testid="toggle-printer"
						onclick={toggle}>{printer.enabled ? 'Stop monitoring' : 'Resume monitoring'}</button
					>
				{/if}
				<button class="btn sm danger" type="button" data-testid="remove-printer" onclick={remove}
					>Remove printer…</button
				>
			</div>
		</div>
	{:else}
		<div class="ds-rules">
			<div class="ds-rules__row ps-set">
				<span class="ps-k"><b>Hours</b></span>
				<span class="ps-v" data-testid="schedule-summary">{scheduleText}</span>
			</div>
			<div class="ds-rules__row ps-set">
				<span class="ps-k"><b>Prints TPU</b></span>
				<span class="ps-v" data-testid="printer-tpu">{tpuText}</span>
			</div>
			<div class="ds-rules__row ps-set">
				<span class="ps-k"><b>Prefers</b></span>
				<span class="ps-v">{prefsText}</span>
			</div>
			<div class="ds-rules__row ps-set">
				<span class="ps-k"><b>Connection</b></span>
				<span class="ps-v">{connectionLabel(printer)}</span>
			</div>
			<p class="ps-readonly">Only team owners and editors can change these.</p>
		</div>
	{/if}
</section>

{#if canEdit}
	<PrinterScheduleSheet
		bind:open={hoursOpen}
		printerId={printer.id}
		printerName={printer.name}
		schedule={sched}
		defaults={printer.planner.defaults}
		showPrefs={false}
		onsaved={() => store.load()}
	/>
	<PrinterSheet bind:open={prefsOpen} title="Prefers · {printer.name}" testid="prefs-sheet">
		<PrinterPrefsEditor
			printerId={printer.id}
			printerName={printer.name}
			prefer={sched?.prefer}
			options={kitPrefOptions}
			tpu={sched?.tpu ?? null}
			canEdit
			onsaved={() => store.load()}
		/>
	</PrinterSheet>
	<PrinterSheet bind:open={connOpen} title="Connection · {printer.name}" testid="connection-sheet">
		{#if option}
			<PrinterForm
				flat
				org={orgId}
				{printer}
				{option}
				switchChoices={options}
				ondone={connectionDone}
				oncancel={() => (connOpen = false)}
			/>
		{:else}
			<p class="muted">Loading…</p>
		{/if}
	</PrinterSheet>
{/if}
<AskDialog ask={asking} />

<style>
	.ps-sec {
		display: grid;
		gap: var(--sp-5);
		align-content: start;
		min-width: 0;
	}
	.ps-sec h2 {
		margin: 0;
		font-size: var(--fs-xl);
	}
	.ps-set {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		column-gap: var(--sp-5);
		padding-block: var(--sp-3);
	}
	button.ps-set {
		width: 100%;
	}
	.ps-k {
		display: grid;
		gap: 1px;
		min-width: 0;
	}
	.ps-k b {
		font-weight: 600;
		font-size: var(--fs-md);
	}
	.ps-k span {
		color: var(--muted);
		font-size: var(--fs-sm);
	}
	.ps-v {
		display: inline-flex;
		align-items: center;
		justify-content: flex-end;
		gap: var(--sp-3);
		color: var(--muted);
		font-size: var(--fs-sm);
		text-align: right;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	/* Same look as the app's form selects (label.field select in app.css). */
	.ps-danger {
		flex-wrap: wrap;
		gap: var(--sp-4);
		padding-block: var(--sp-5);
	}
	.ps-readonly {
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
