<script lang="ts">
	import InfoTip from '#lib/components/InfoTip.svelte';
	import { BUILD_HOSPITAL_MAX, BUILD_NAME_MAX, BUILD_RECIPIENT_MAX } from '#lib/domain/limits.ts';
	import { inlineConfirm } from '#lib/client/focus.ts';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { BUILD_PHASES, type BuildPhase, type FilamentRole } from '#lib/domain/types.ts';
	import { phaseLabel } from '#lib/domain/phase-labels.ts';
	import { filamentLabel } from '#lib/domain/labels.ts';
	import { updateBuild, updateFilament, deleteBuild } from '#lib/client/api.ts';
	import { getBuildCtx } from '#lib/components/build-context.svelte.ts';
	import Swatch from '#lib/components/Swatch.svelte';
	import MoveToChapter from '#lib/components/MoveToChapter.svelte';
	import SpoolSuggestion from '#lib/components/SpoolSuggestion.svelte';
	import DraftSettings from '#lib/components/build/DraftSettings.svelte';

	const ctx = getBuildCtx();
	const b = $derived(ctx.view.build);

	// Drafts start from the saved values; they only reset when the saved value changes.
	let name = $derived(b.name);
	let recipient = $derived(b.recipient ?? '');
	let hospital = $derived(b.hospital ?? '');
	let deliveryDate = $derived(b.deliveryDate ?? '');
	let phase = $derived<BuildPhase>(b.phase);
	let saved = $state('');
	let saving = $state(false);
	let deleting = $state(false);

	async function saveBuild(e: SubmitEvent) {
		e.preventDefault();
		if (saving) return;
		saving = true;
		const ok = await ctx.act(() =>
			updateBuild(ctx.id, {
				name: name.trim() || b.name,
				recipient: recipient.trim() || null,
				hospital: hospital.trim() || null,
				deliveryDate: deliveryDate || null,
				phase
			})
		);
		saving = false;
		saved = ok ? 'Saved' : '';
		setTimeout(() => (saved = ''), 2000);
	}

	function saveFil(
		f: FilamentRole,
		patch: Partial<Pick<FilamentRole, 'name' | 'hex' | 'material' | 'spools'>>
	) {
		ctx.act(() => updateFilament(ctx.id, f.key, patch));
	}

	let confirming = $state(false);
	let confirmText = $state('');
	let trigger = $state<HTMLButtonElement>();
	async function remove() {
		if (confirmText !== b.name || deleting) return;
		deleting = true;
		const ok = await ctx.act(() => deleteBuild(ctx.id));
		if (ok) await goto(resolve('/(app)/workspace'));
		else deleting = false;
	}
</script>

<svelte:head><title>Settings · {ctx.view.build.name} · TMT Build Tracker</title></svelte:head>

{#if b.kind === 'draft'}
	<DraftSettings />
{:else}
	<form class="card" onsubmit={saveBuild}>
		<h2>Build details</h2>
		<div class="form-grid">
			<label class="field"
				>Name <input
					bind:value={name}
					disabled={!ctx.canEdit}
					required
					maxlength={BUILD_NAME_MAX}
				/></label
			>
			<label class="field"
				>Phase
				<select bind:value={phase} disabled={!ctx.canEdit}>
					{#each BUILD_PHASES as p (p)}<option value={p}>{phaseLabel(p)}</option>{/each}
				</select>
			</label>
			<label class="field"
				>Recipient <input
					bind:value={recipient}
					disabled={!ctx.canEdit}
					maxlength={BUILD_RECIPIENT_MAX}
				/></label
			>
			<label class="field"
				>Hospital <input
					bind:value={hospital}
					disabled={!ctx.canEdit}
					maxlength={BUILD_HOSPITAL_MAX}
				/></label
			>
			<label class="field"
				>Delivery date <input
					type="date"
					bind:value={deliveryDate}
					disabled={!ctx.canEdit}
				/></label
			>
		</div>
		{#if ctx.canEdit}
			<div>
				<button class="btn primary" type="submit" disabled={saving} aria-busy={saving}
					>{saving ? 'Saving…' : 'Save details'}</button
				>
				<span class="muted" role="status">{saved}</span>
			</div>
		{/if}
	</form>

	<section class="card" data-testid="settings-filament">
		<div class="bs-title">
			<h2>Filament</h2>
			<InfoTip label="About filament"
				>The colors this build uses, and the spools you started with. Colors are chosen in the
				Design tab. Add more spools later from the Overview with the + button.</InfoTip
			>
		</div>
		{#each ctx.view.filaments as f (f.key)}
			<div class="fil-role" data-role={f.key}>
				<div class="fil-sum">
					<Swatch hex={f.hex} tpu={f.tpu} />
					<span class="fil-name">{filamentLabel(f, f.key)}</span>
				</div>
				<label class="field"
					>Starting spools (kg)
					<input
						type="number"
						min="0"
						step="0.25"
						inputmode="decimal"
						value={f.spools}
						disabled={!ctx.canEdit}
						onchange={(e) =>
							saveFil(f, {
								spools: Math.min(
									99,
									Math.max(0, Math.round((Number(e.currentTarget.value) || 0) * 100) / 100)
								)
							})}
					/></label
				>
				<SpoolSuggestion role={f.key} />
			</div>
		{/each}
		<div>
			<a
				class="btn go"
				href={resolve('/(app)/builds/[id]/design', { id: ctx.id })}
				data-testid="change-colors"
				>Change colors in Design <span class="btn-arrow" aria-hidden="true">→</span></a
			>
		</div>
	</section>

	<section class="card">
		<div class="bs-title">
			<h2>Setup</h2>
			<InfoTip label="About setup"
				>Choose the kit files, options, colors and printer again, step by step.</InfoTip
			>
		</div>
		{#if ctx.canEdit}
			<div>
				<a
					class="btn"
					href={resolve('/(app)/builds/[id]/setup', { id: ctx.id })}
					data-testid="rerun-setup">Open the setup steps</a
				>
			</div>
		{:else}
			<p class="muted" data-testid="setup-readonly-note">
				Only editors and owners can change the setup.
			</p>
		{/if}
	</section>

	<MoveToChapter />

	{#if ctx.view.role === 'owner'}
		<section class="card danger-zone">
			<h2>Delete build</h2>
			<p class="muted">
				Deletes this build with all its progress and print logs for everyone who can see it. This
				cannot be undone.
			</p>
			{#if !confirming}
				<div>
					<button
						class="btn danger"
						type="button"
						bind:this={trigger}
						onclick={() => (confirming = true)}>Delete this build…</button
					>
				</div>
			{:else}
				<div
					role="alertdialog"
					aria-labelledby="delTitle"
					tabindex="-1"
					use:inlineConfirm={{
						initial: 'input',
						oncancel: () => ((confirming = false), (confirmText = '')),
						returnTo: () => trigger
					}}
					class="stack"
					style="display:grid;gap:10px"
				>
					<strong id="delTitle">Type the build name to confirm: {b.name}</strong>
					<input
						aria-label="Build name"
						bind:value={confirmText}
						autocomplete="off"
						style="padding:9px 10px;border:1px solid var(--line);border-radius:var(--r-md);background:var(--paper)"
					/>
					<div>
						<button
							class="btn danger solid"
							type="button"
							disabled={confirmText !== b.name || deleting}
							aria-busy={deleting}
							onclick={remove}>{deleting ? 'Deleting…' : 'Delete forever'}</button
						>
						<button
							class="btn"
							type="button"
							onclick={() => ((confirming = false), (confirmText = ''))}>Cancel</button
						>
					</div>
				</div>
			{/if}
		</section>
	{:else}
		<p class="muted" data-testid="delete-owner-note">Only an owner can delete this build.</p>
	{/if}
{/if}

<style>
	.bs-title {
		display: flex;
		align-items: center;
		gap: var(--sp-2);
	}
	.bs-title h2 {
		margin: 0;
	}

	.fil-role {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(110px, 160px);
		gap: 10px;
		align-items: end;
		padding: 12px 0;
		border-top: 1px solid var(--line);
	}
	.fil-role .field,
	.fil-role .field input {
		min-width: 0;
		width: 100%;
		box-sizing: border-box;
	}
	.fil-sum {
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
	}
	.fil-name {
		min-width: 0;
		overflow-wrap: anywhere;
		font-weight: 600;
	}
	@media (max-width: 760px) {
		.fil-role {
			grid-template-columns: 1fr;
		}
	}
</style>
