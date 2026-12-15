<script lang="ts">
	import Icon from '#lib/components/Icon.svelte';
	import { ASSEMBLY_NOTE_MAX } from '#lib/domain/limits.ts';
	import { resolve } from '$app/paths';
	import { setAssemblyItem, guidePageImageUrl } from '#lib/client/api.ts';
	import {
		assemblyProgress,
		checkItemKey,
		hwItemKey,
		readyToAssemble,
		stepProgress
	} from '#lib/domain/index.ts';
	import { untrack } from 'svelte';
	import type { AssemblyStep } from '#lib/domain/types.ts';
	import { ago, getBuildCtx } from '#lib/components/build-context.svelte.ts';
	import PhotoGallery from '#lib/components/PhotoGallery.svelte';
	import { MAKEGOOD_GUIDE_URL } from '#lib/makegood.ts';

	const ctx = getBuildCtx();
	const view = $derived(ctx.view);
	const prog = $derived(assemblyProgress(view));
	const ready = $derived(readyToAssemble(view));
	const partName = (slug: string) => view.parts.find((p) => p.slug === slug)?.name ?? slug;
	const statusOf = (slug: string) => view.state[slug]?.status ?? 'To print';
	const guideImage = (page: number | null) =>
		page !== null && view.guidePages.some((g) => g.page === page && g.hasImage)
			? guidePageImageUrl(view.build.templateId, page)
			: null;

	const sections = $derived.by(() => {
		const out: { name: string; steps: { step: AssemblyStep; n: number }[] }[] = [];
		view.assembly.steps.forEach((step, i) => {
			let s = out[out.length - 1];
			if (!s || s.name !== step.section) {
				s = { name: step.section, steps: [] };
				out.push(s);
			}
			s.steps.push({ step, n: i + 1 });
		});
		return out;
	});

	// Completed steps fold away (Finish is long); a toggle brings them back. Only steps that were
	// already done when this page opened fold: one ticked off during the visit (by you or by someone
	// else, live) stays open until the next visit, so the tap visibly worked.
	let showDone = $state(false);
	const foldedAtOpen = new Set(
		untrack(() =>
			view.assembly.steps.filter((st) => stepProgress(view, st).done).map((st) => st.key)
		)
	);
	const foldedCount = $derived(
		view.assembly.steps.filter((st) => foldedAtOpen.has(st.key) && stepProgress(view, st).done)
			.length
	);
	const isShown = (st: AssemblyStep) =>
		showDone || !foldedAtOpen.has(st.key) || !stepProgress(view, st).done;

	const set = (key: string, patch: { done?: boolean; note?: string }) =>
		ctx.act(() => setAssemblyItem(ctx.id, key, patch));
	const item = (key: string) => view.assembly.items[key];

	// "Mark step done" is never blocked: with parts of the step still unprinted it asks first, inline.
	let confirming = $state<string | null>(null);
	const unprintedOf = (step: AssemblyStep) =>
		step.parts.filter((slug) => statusOf(slug) !== 'Printed').length;
	const unprintedText = (n: number) =>
		`${n === 1 ? "1 part for this step isn't" : `${n} parts for this step aren't`} printed yet. Mark it done anyway?`;
	function markDone(step: AssemblyStep) {
		if (unprintedOf(step) > 0) confirming = step.key;
		else void set(step.key, { done: true });
	}
	function confirmDone(step: AssemblyStep) {
		confirming = null;
		void set(step.key, { done: true });
	}
</script>

<section class="stack asm">
	<div class="card sum" aria-labelledby="readyTitle">
		<div class="sum-top">
			<h2 id="readyTitle">{ready.ready ? 'Ready to assemble' : 'Parts for assembly'}</h2>
			<span class="ds-badge" class:ds-badge--ok={ready.ready} class:ds-badge--warn={!ready.ready}>
				{ready.ready ? 'All parts printed' : `${ready.printed} of ${ready.total} parts printed`}
			</span>
		</div>
		{#if !ready.ready}
			<p class="muted">You can start with the steps whose parts are done. Still to print:</p>
			<ul class="missing">
				{#each ready.missing.slice(0, 8) as p (p.slug)}
					<li>{p.name} isn't printed yet <span class="muted">({statusOf(p.slug)})</span></li>
				{/each}
				{#if ready.missing.length > 8}<li class="muted">
						and {ready.missing.length - 8} more
					</li>{/if}
			</ul>
			<div class="step-next">
				<a class="btn sm go" href={resolve('/(app)/builds/[id]/print', { id: ctx.id })}
					>Open the Print tab <span class="btn-arrow" aria-hidden="true">→</span></a
				>
			</div>
		{/if}
		{#if !view.guidePages.some((g) => g.hasImage)}
			<p class="muted" data-testid="guide-note">
				Guide pages below are MakeGood maker guide page numbers.
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
				<a href={MAKEGOOD_GUIDE_URL} target="_blank" rel="noopener noreferrer"
					>Open MakeGood's guide</a
				>
			</p>
		{/if}
		<div class="prog">
			<div
				class="bar"
				role="progressbar"
				aria-label="Assembly steps done"
				aria-valuemin="0"
				aria-valuemax="100"
				aria-valuenow={prog.percent}
			>
				<span style="width:{prog.percent}%;background:var(--ok)"></span>
			</div>
			<b class="num" data-testid="asm-progress">{prog.done} of {prog.total} steps done</b>
		</div>
	</div>

	{#if foldedCount > 0}
		<button
			type="button"
			class="btn sm done-toggle"
			aria-expanded={showDone}
			data-testid="toggle-done-steps"
			onclick={() => (showDone = !showDone)}
			>{showDone
				? 'Hide completed steps'
				: `Show ${foldedCount} completed ${foldedCount === 1 ? 'step' : 'steps'}`}</button
		>
	{/if}

	{#each sections as sec (sec.name)}
		{#if sec.steps.some((x) => isShown(x.step))}
			<div class="sec">
				<h2 class="sect-h">{sec.name}</h2>
				{#each sec.steps.filter((x) => isShown(x.step)) as { step, n } (step.key)}
					{@const sp = stepProgress(view, step)}
					{@const si = item(step.key)}
					{@const img = guideImage(step.guidePage)}
					<article class="astep" class:done={sp.done} data-step={step.key} data-done={sp.done}>
						<header>
							<span class="no" aria-hidden="true"
								>{#if sp.done}<Icon name="check" size={16} />{:else}{n}{/if}</span
							>
							<h3>{step.title}</h3>
							{#if step.guidePage !== null}
								<button
									type="button"
									class="pill-link guide"
									class:withimg={!!img}
									aria-label="Open guide page {step.guidePage}"
									onclick={() => ctx.openGuidePage(step.guidePage!)}
								>
									{#if img}<img src={img} alt="" loading="lazy" />{/if}
									<span>Guide p. {step.guidePage}</span>
								</button>
							{/if}
						</header>
						<p class="desc">{step.description}</p>

						{#if step.parts.length}
							<div class="blk">
								<div class="lab">Parts</div>
								<ul class="parts">
									{#each step.parts as slug (slug)}
										{@const st = statusOf(slug)}
										<li class:warn={st !== 'Printed'}>
											<span>{partName(slug)}</span>
											{#if st === 'Printed'}
												<span class="pst ok">Printed</span>
											{:else}
												<span class="pst warnchip">{st}</span>
											{/if}
										</li>
									{/each}
								</ul>
							</div>
						{/if}

						{#if step.hardware.length}
							<div class="blk">
								<div class="lab">Hardware</div>
								<ul class="ticks">
									{#each step.hardware as h (h.name)}
										<li>
											<label class="tick-row">
												<input
													type="checkbox"
													checked={item(hwItemKey(step.key, h.name))?.done ?? false}
													disabled={!ctx.canEdit}
													onchange={(e) =>
														set(hwItemKey(step.key, h.name), { done: e.currentTarget.checked })}
												/>
												<span>{h.name}{h.qty ? ` × ${h.qty}` : ''}</span>
											</label>
										</li>
									{/each}
								</ul>
							</div>
						{/if}

						{#if step.checks.length}
							<div class="blk">
								<div class="lab">Checks</div>
								<ul class="ticks">
									{#each step.checks as c (c.key)}
										{@const ci = item(checkItemKey(step.key, c.key))}
										<li>
											<label class="tick-row">
												<input
													type="checkbox"
													checked={ci?.done ?? false}
													disabled={!ctx.canEdit}
													onchange={(e) =>
														set(checkItemKey(step.key, c.key), { done: e.currentTarget.checked })}
												/>
												<span>{c.text}</span>
											</label>
											{#if ci?.done && ci.doneByName}
												<span class="who">{ci.doneByName}</span>
											{/if}
										</li>
									{/each}
								</ul>
							</div>
						{/if}

						<label class="note">
							<span class="lab">Notes</span>
							<textarea
								rows="2"
								maxlength={ASSEMBLY_NOTE_MAX}
								placeholder={ctx.canEdit ? 'Anything to remember about this step' : ''}
								value={si?.note ?? ''}
								readonly={!ctx.canEdit}
								onchange={(e) => set(step.key, { note: e.currentTarget.value })}></textarea>
						</label>

						<footer>
							{#if sp.done}
								<span class="doneby"
									>Done{si?.doneByName ? ` by ${si.doneByName}` : ''}{si?.doneAt
										? ` · ${ago(si.doneAt, ctx.now)}`
										: ''}</span
								>
							{/if}
							{#if ctx.canEdit && confirming === step.key && !sp.done}
								{@const n = unprintedOf(step)}
								<div class="confirm" role="group" aria-label="Mark step done anyway?">
									<p>{unprintedText(n)}</p>
									<div class="confirm-btns">
										<button type="button" class="btn" onclick={() => (confirming = null)}
											>Not yet</button
										>
										<button type="button" class="btn primary" onclick={() => confirmDone(step)}
											>Mark done anyway</button
										>
									</div>
								</div>
							{:else if ctx.canEdit}
								{#if sp.done}
									<button
										type="button"
										class="btn sm"
										onclick={() => set(step.key, { done: false })}>Reopen step</button
									>
								{:else}
									<button type="button" class="btn primary" onclick={() => markDone(step)}
										>Mark step done</button
									>
								{/if}
							{/if}
						</footer>
					</article>
				{/each}
			</div>
		{/if}
	{:else}
		<p class="muted">This kit has no assembly checklist yet.</p>
	{/each}

	<div class="card" id="photos">
		<h2>Progress photos</h2>
		<PhotoGallery
			kinds={['progress']}
			uploadKind="progress"
			label="progress photo"
			emptyText="No progress photos yet. Add some as the chair comes together."
		/>
	</div>
</section>

<style>
	.asm {
		display: grid;
		gap: 14px;
	}
	.sum-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
	}
	.missing {
		margin: 6px 0 10px;
		padding-left: 18px;
		color: var(--warn);
		font-size: var(--fs-md);
	}
	.prog {
		display: grid;
		gap: 6px;
		margin-top: 8px;
	}
	.done-toggle {
		justify-self: start;
	}
	.sec {
		display: grid;
		gap: 10px;
	}
	.astep {
		background: var(--card);
		border: 1px solid var(--line);
		border-radius: var(--r-lg);
		padding: 12px 14px;
		display: grid;
		gap: 10px;
	}
	.astep.done {
		border-color: var(--ok);
		background: color-mix(in srgb, var(--ok-soft) 45%, var(--card));
	}
	.astep header {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.astep h3 {
		flex: 1;
		min-width: 0;
		margin: 0;
	}
	.no {
		flex: none;
		width: 28px;
		height: 28px;
		border-radius: 50%;
		display: grid;
		place-items: center;
		background: var(--accent-soft);
		color: var(--accent);
		font: 600 var(--fs-md) var(--f-mono);
	}
	.done .no {
		background: var(--ok);
		color: var(--on-fill);
	}
	.desc {
		margin: 0;
		color: var(--ink);
	}
	.guide {
		flex: none;
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 36px;
	}
	@media (pointer: coarse), (max-width: 760px) {
		.guide {
			min-height: 44px;
		}
	}
	.guide.withimg img {
		width: 44px;
		height: 56px;
		object-fit: cover;
		object-position: top;
		border: 1px solid var(--line);
		border-radius: var(--r-sm);
		background: #fff;
	}
	.lab {
		font: 600 var(--fs-xs) var(--f-body);
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--muted);
		margin-bottom: 4px;
	}
	.parts,
	.ticks {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 6px;
	}
	.parts li {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.pst {
		font: 600 var(--fs-xs) var(--f-body);
		padding: 2px 8px;
		border-radius: var(--r-pill);
		line-height: 1.5;
	}
	.pst.ok {
		background: var(--ok-soft);
		color: var(--ok);
		border-color: transparent;
	}
	.pst.warnchip {
		background: var(--warn-soft);
		color: var(--warn);
		border-color: transparent;
	}
	/* The whole row is the tap target: full width, 44px tall, 24px box. */
	.tick-row {
		display: flex;
		align-items: center;
		gap: 12px;
		flex: 1;
		min-width: 0;
		min-height: 44px;
		box-sizing: border-box;
		padding-block: 4px;
		cursor: pointer;
	}
	.tick-row input {
		width: 24px;
		height: 24px;
		flex: none;
		margin: 0;
	}
	.ticks li {
		display: flex;
		gap: 8px;
		align-items: center;
		justify-content: space-between;
	}
	.who {
		font-size: var(--fs-xs);
		color: var(--muted);
		white-space: nowrap;
	}
	.note {
		display: grid;
		gap: 2px;
	}
	.note textarea {
		width: 100%;
		box-sizing: border-box;
		padding: 8px 10px;
		border: 1px solid var(--field-line);
		border-radius: var(--r-md);
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		resize: vertical;
	}
	footer {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 10px;
		flex-wrap: wrap;
	}
	.doneby {
		margin-right: auto;
		color: var(--ok);
		font-size: var(--fs-sm);
	}
	.confirm {
		flex: 1 1 100%;
		display: grid;
		gap: 8px;
		padding: 10px 12px;
		border: 1px solid var(--warn);
		border-radius: var(--r-md);
		background: var(--warn-soft);
	}
	.confirm p {
		margin: 0;
		color: var(--ink);
	}
	.confirm-btns {
		display: flex;
		gap: 10px;
		flex-wrap: wrap;
		justify-content: flex-end;
	}
	@media (pointer: coarse), (max-width: 760px) {
		.confirm-btns .btn {
			min-height: 44px;
			box-sizing: border-box;
		}
	}
	@media (max-width: 760px) {
		footer .btn.primary {
			flex: 1;
			padding: 12px 14px;
		}
	}
</style>
