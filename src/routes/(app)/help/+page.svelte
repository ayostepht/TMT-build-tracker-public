<script lang="ts">
	import { resolve } from '$app/paths';
	import { MAKEGOOD_GUIDE_URL, MAKEGOOD_MODEL_URL } from '#lib/makegood.ts';

	const SECTIONS = [
		{ id: 'getting-started', label: 'Getting started' },
		{ id: 'printing-day', label: 'Printing day' },
		{ id: 'plan-prints', label: 'Plan your prints' },
		{ id: 'pieces-per-plate', label: 'Pieces per plate' },
		{ id: 'connect-printer', label: 'Connect a printer' },
		{ id: 'glossary', label: 'Glossary' },
		{ id: 'faq', label: 'FAQ' }
	];
</script>

<svelte:head><title>Help · TMT Build Tracker</title></svelte:head>

<!-- eslint-disable svelte/no-navigation-without-resolve -->
<article class="help-page">
	<header class="help-intro">
		<div class="kicker">Help</div>
		<h1>How the Build Tracker works</h1>
		<p class="muted">
			Plan, print, assemble and hand off a MakeGood 3D TMT chair with your team. For the printing
			steps, the chair guide from MakeGood is still the reference.
		</p>
		<nav class="help-jump" aria-label="On this page" data-testid="help-nav">
			{#each SECTIONS as s (s.id)}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
				<a class="pill-link" href="#{s.id}">{s.label}</a>
			{/each}
		</nav>
	</header>

	<section class="ds-card help-section" id="getting-started" aria-labelledby="h-start">
		<h2 id="h-start">Getting started</h2>
		<ol class="help-steps">
			<li>
				<b>Pick where the build lives.</b> You always have <b>My builds</b>, a personal workspace
				for you alone. To build with others, press <b>Create a team</b> in the top bar or accept an invitation.
				A team shares its builds, members and printers.
			</li>
			<li>
				<b>Start a new build.</b> Choose <b>New build</b> in the Builds menu, give it a name
				(recipient and hospital are optional) and press <b>Create build</b>.
			</li>
			<li>
				<b>Walk through the setup wizard.</b> Five steps: <b>Template</b> (the kit files),
				<b>Options</b>, <b>Colors</b>, <b>Files</b> (choose your printer; the export needs its bed
				size and filament slots) and <b>Export</b>. You can come back later with
				<b>Open the setup steps</b>
				in the Settings tab.
			</li>
			<li>
				<b>Fine-tune the design.</b> The <b>Design</b> tab has four tabs: <b>Options</b>,
				<b>Colors</b>,
				<b>Palettes</b> and <b>Parts</b>, with a 3D view of the chair.
			</li>
			<li>
				<b>Prepare the files.</b> The <b>Files</b> tab has the printer and bed, the plates, your sliced
				file and the 3MF export.
			</li>
			<li>
				<b>Print and track.</b> The <b>Print</b> tab is where you start plates, log results and
				follow progress. See <a href="#printing-day">Printing day</a> below.
			</li>
			<li>
				<b>Assemble and hand off.</b> The <b>Finish</b> tab has the assembly checklist (with
				MakeGood's guide page numbers), progress photos and the handoff. <b>Mark as handed off</b>
				moves the build to Done, and the <b>Build summary</b> is a printable page.
			</li>
		</ol>
		<p class="muted">
			The tabs of a build are Overview · Design · Print · Files · Finish · Activity · Settings. The <b
				>Activity</b
			>
			tab lists recent changes to the build. Want to try colors first? <b>Studio</b> in the top bar makes
			drafts you can recolor and export without a build.
		</p>
	</section>

	<section class="ds-card help-section" id="printing-day" aria-labelledby="h-day">
		<h2 id="h-day">Printing day</h2>
		<ol class="help-steps">
			<li>
				<b>Pick the next plate.</b> Open the build's <b>Print</b> tab (or the team page, which shows
				<b>Now printing</b> and <b>Next up</b>). A plate is one print job on your bed.
			</li>
			<li>
				<b>Start.</b> Tap the plate's status badge (it says <b>To print</b> at first) and choose
				<b>Printing</b>. If a printer is connected, you are asked <b>Where is it printing?</b>: pick
				the printer and the app follows its job, or pick <b>Not on a connected printer</b> (see
				<a href="#connect-printer">Connect a printer</a>). This only marks the plate's parts
				<b>Printing</b> and starts the clock. Start the print at the printer itself: the Build Tracker
				never sends a print to it.
			</li>
			<li>
				<b>Log the result.</b> When the plate comes off, tap its badge and choose <b>Printed</b>.
				Pick
				<b>Success</b>, <b>Failed</b> or <b>Partial</b>, check the finish time, total print time and
				filament used (grams), add notes if you like, and save. The log feeds the history and your
				pace estimate.
			</li>
			<li>
				<b>Failed or partial prints.</b> A <b>Success</b> marks the plate's parts <b>Printed</b>
				(when a plate needs several runs, once all of them are in). A <b>Failed</b> print flags
				unprinted parts <b>Reprint</b>. A <b>Partial</b> print is saved in the history but does not
				mark anything printed or flag it for reprint. The parts keep the status they had (still
				<b>Printing</b> if they were on the printer), so set each part's status by hand. Failed prints
				can leave the grams empty (counted as 0 g).
			</li>
			<li>
				<b>Split a plate in your slicer?</b> Use <b>Print some parts…</b> on the plate: untick the
				parts that are not on this print, then choose <b>Mark N of M parts printing</b> or
				<b>Log N parts instead…</b>. With a connected printer you are asked
				<b>Where is it printing?</b> and the job follows those parts only. The rest of the plate
				stays
				<b>To print</b>, and you can do the same later for the remaining parts. It is not offered on
				plates that print one part per print or more than once.
			</li>
			<li>
				<b>A part made of several pieces</b> (Harness and Straps, for example) has
				<b>Print some pieces…</b> in the part's status menu on its row. Untick the pieces that are
				not on this print, then choose
				<b>Mark N of M pieces printing</b>
				or <b>Log N pieces instead…</b>. A successful print ticks exactly those pieces; the part
				becomes
				<b>Printed</b> when the last piece is ticked and goes back to <b>To print</b> until then. A
				failed print ticks nothing and flags the part for <b>Reprint</b>. Grams and time are the
				pieces' share by count, so treat them as approximate.
			</li>
			<li>
				<b>A part whose pieces are on more than one plate</b> is tracked plate by plate. See
				<a href="#split-parts">A part on several plates</a> below.
			</li>
			<li>
				<b>Undo.</b> Logging a print, starting a plate, taking a plate off the printer (choose
				<b>To print</b> on a printing plate; no log is made) and part status changes show a toast
				with <b>Undo</b>. A saved log can be edited or deleted later; part statuses are recomputed
				from the history, unless you tick
				<b>Keep part statuses as they are</b> when deleting.
			</li>
		</ol>
		<h3>Reading the Now printing card</h3>
		<ul class="help-list">
			<li>
				It shows the plate, the parts on it, their color roles, the expected grams and the time. A
				<b>Run 1 of 2</b> badge means the plate has to be printed more than once.
			</li>
			<li>
				The elapsed time counts from the <b>Started</b> time, which you can correct. The expected finish
				is the start time plus the plate's time (your own entry, your slicer's time or the kit's estimate).
				Once you have about 12 hours of successful, timed plate prints in the log, it is adjusted to your
				pace, except for the kit's own profile time. When a printer is following the job, the pace adjustment
				is skipped, and the printer's own time left is shown in its live panel under the card.
			</li>
			<li>
				On the team page, <b>Details</b> on a Now printing card opens that build's Print tab.
			</li>
			<li>
				A print that is still running on a linked printer always keeps its card. If its plate has no
				part marked <b>Printing</b> any more (you logged it while the printer was still going), the
				card shows only the printer's progress and camera, with <b>Not this plate</b> to unlink the job.
				It has no start or finish buttons.
			</li>
		</ul>
		<h3 id="split-parts">A part on several plates</h3>
		<p>
			A part with several pieces (Harness and Straps, for example) can be sliced onto more than one
			plate. Say which pieces are on which plate and each plate is tracked on its own. There are
			four ways to do it.
		</p>
		<ul class="help-list">
			<li>
				<b>Print tab:</b> open the status menu of the plate (or of the part) and choose
				<b>Pieces on this plate…</b>
				(or <b>Pieces per plate…</b> in the part's menu when it is not listed under a plate). In
				<b>Pieces of … per plate</b>, choose a plate for every piece and press <b>Save</b>.
				<b>Whole part on every plate</b> undoes it.
			</li>
			<li>
				<b>Upload review, new plates:</b> with <b>Use these plates</b>, each plate lists
				<b>Pieces of … on this plate</b>, filled in from the object names in your file. Tick each
				piece on exactly one plate. The upload cannot be applied until it adds up.
			</li>
			<li>
				<b>Upload review, your own plates:</b> with
				<b>Keep my plates, only learn times and grams</b>, the same list appears for a part that
				sits on two or more of your plates. It is filled in from the object names in your file, or
				from the split already recorded. Nothing is recorded until you tick
				<b>Record these pieces of … on …</b>. If the list is not complete, the upload still goes
				through without it. A part that is <b>Printing</b>, <b>Printed</b>, partly ticked off or in
				the print log is left alone, with a note that points to <b>Pieces on this plate…</b>.
			</li>
			<li>
				<b>Arranging plates:</b> the app fills it in for you only when it can pair every piece in the
				layout with the part's pieces by name. If it cannot, nothing is set and the part counts as a whole.
			</li>
		</ul>
		<p>
			Under each plate, the part's row then shows that plate's own status, <b>n of y pieces</b> (y
			is the pieces on that plate) and that plate's share of the grams. Starting or logging a plate
			counts only its pieces, and the part is <b>Printed</b> when every piece is ticked.
		</p>
		<ul class="help-list">
			<li>
				Every piece is on exactly one plate. Print logs you made before stay as they are: undo one
				and log it again if it should count for one plate only.
			</li>
			<li>
				It cannot be changed while the part is <b>Printing</b> (take it off the printer first), in a Studio
				draft, or when a plate holding the part prints more than once.
			</li>
			<li>
				Only one plate of such a part can be printing at a time, on any printer. Start the next one
				once the first is logged or taken off.
			</li>
		</ul>
		<h3>How many tires in this print?</h3>
		<p>
			A chair has 16 tires, and they need not print together. When a plate holds only the tires, the
			app asks <b>How many tires in this print?</b> before it links, starts or logs a print of it.
			The field starts at all that are left (<b>of N left</b>) and takes 1 up to that number.
		</p>
		<ul class="help-list">
			<li>
				You are asked when you pick the tires plate in <b>Link to plate…</b> for a printer's job (or
				press <b>Change number…</b> when confirming the app's guess), when you set the plate to
				<b>Printing</b>, and when you log it. This works from the team page as well as the Print
				tab.
				<b>Change…</b> on the Now printing card changes the number later.
			</li>
			<li>
				Only that many tires are marked printing or logged, with that share of the plate's grams
				(grams you type win). The Now printing card shows <b>n of 16 pieces</b>, and the rest stay
				<b>To print</b> for the next print. The tires are <b>Printed</b> when all 16 are logged.
			</li>
			<li>
				Only one tires print can be tracked at a time: log or dismiss the first before linking
				another. A print the app logs by itself takes all the tires that are left.
			</li>
		</ul>
		<h3>Number of prints for a plate</h3>
		<p>
			Some plates have to be printed more than once. A plate heading in the Print tab then says
			<b>Print 2 times · 1 of 2 done</b>, and the Files tab's plate card has a <b>Change</b> button.
			To set it, open the plate's status menu and choose <b>Number of prints…</b>, type a whole
			number from 1 to 20 and press <b>Save</b>. Editors can do this.
		</p>
		<ul class="help-list">
			<li>
				The plate's total time and filament stay the same and are shared out between the prints. The
				sheet shows what each print then takes (<b>Each of the 2 prints: about …</b>), and the Now
				printing card shows <b>Run 1 of 2</b>.
			</li>
			<li>
				Part statuses follow the logs. With more prints, a plate that was done goes back to
				<b>Printing</b> (between prints) until the extra ones are logged. With fewer, it is done as soon
				as the logged prints reach the number. It cannot go below the successful prints already logged.
			</li>
			<li>
				It is fixed for the tires (they count pieces instead), for plates whose parts print in runs
				of their own, for plates the app arranged for your printer (arrange them again), for a plate
				that holds only some pieces of a part, while part of the plate is printing, and when the
				plate has logs for only some of its parts or pieces.
			</li>
		</ul>
		<h3>Printer badges</h3>
		<p>On the Printers page and on the Now printing card:</p>
		<ul class="help-list">
			<li>
				<b>Idle</b>, <b>Printing</b>, <b>Paused</b> and <b>Finished</b> or <b>Failed</b>: what the
				printer reports.
			</li>
			<li>
				<b>Offline</b> or <b>Error</b>: the app cannot reach the printer or it reports a fault; the
				progress shown may be out of date.
			</li>
			<li>
				<b>Connecting…</b>: waiting for the first answer. <b>Monitoring stopped</b>: this printer is
				switched off in the app.
			</li>
		</ul>
		<p class="muted">Printers are watched, never controlled. See the FAQ.</p>
	</section>

	<section class="ds-card help-section" id="plan-prints" aria-labelledby="h-plan">
		<h2 id="h-plan">Plan your prints</h2>
		<p>
			With a few printers and people who are only there some of the time, the <b>Plan</b> view works out
			which printer each plate should go on, and when. It is a proposal for your team: nothing is ever
			sent to a printer, and you can still print any plate on any printer.
		</p>
		<h3>1. Say when someone can be at each printer</h3>
		<ul class="help-list">
			<li>
				On the <b>Printers</b> page, press <b>When can someone be here?</b> on the printer's card
				(editors and owners; everyone else sees the summary). Add a time window: tick the days, set
				<b>From</b> and <b>To</b> (a window that ends earlier than it starts runs into the next
				day), then <b>Save</b>. Add more windows for other days or hours. A printer with no windows
				counts as always attended.
			</li>
			<li>
				The same sheet has the printer's <b>Time zone</b>, <b>Filament slots</b>,
				<b>Changeover (minutes)</b> (the time needed between two prints) and <b>Prints TPU</b>,
				which has three choices: <b>Not set</b>, <b>Yes</b> and <b>No</b>. The plan uses them to
				decide which plates a printer can take.
			</li>
			<li>
				<b>Days out</b> (editors and owners): on the Print tab's Plan view, press
				<b>Plan settings</b>, open <b>Hours</b> and <b>This week</b>, tap the day and choose
				<b>I'm out this day</b>. That day has no hours on any printer. <b>Usual hours</b> in the
				same place sets the weekly hours for all printers at once, and
				<b>Reset to my usual hours</b> undoes a change to one day.
			</li>
		</ul>
		<h3>2. Look at the plan</h3>
		<ul class="help-list">
			<li>
				Open the build's <b>Print</b> tab and switch from <b>Parts</b> to <b>Plan</b>. The switch
				only shows when your workspace has at least one printer.
			</li>
			<li>
				The Plan shows a card for each printer with its next prints and a short reason for each (for
				example when you are back at the printer, or that one printer is faster for that plate). On
				a wide screen there are also lanes for the coming week, and the line at the top,
				<b>Projected</b>, says when all the plates would be done.
			</li>
			<li>
				<b>Plan settings</b> opens the plan's hours, printers, builds, filament and what could not
				be planned. The tab <b>How it works</b> explains the rules. The plan is a quick estimate: it does
				not know about failed prints or who is looking after which printer.
			</li>
		</ul>
		<h3>3. Move it, swap it, pin it</h3>
		<ul class="help-list">
			<li>
				The plan follows itself: each plate shows <b>→ printer name</b> next to its status, and the
				Print tab's <b>Printer</b> filter can show one printer's plates. When something changes, the plan
				updates; there is nothing to accept.
			</li>
			<li>
				To change it by hand, drag a block on the Plan's timeline (on a wide screen) to another
				printer or to another place in its queue. Or open a plate (tap it on a phone, or use its
				popover from the keyboard) and choose <b>Print this next</b>, <b>Move to…</b> (printer and
				place) or <b>Swap with…</b>. Swap suggests plates with the same main filament color and a
				similar print time, closest first, so you can print something else tonight without changing
				filament.
			</li>
			<li>
				A moved plate is marked <b>Moved by hand</b> and stays at that printer and place; everything
				else is planned around it. <b>Unpin</b> hands it back to the plan.
				<b>Pin to this printer</b> keeps a plate on a printer without fixing its place. Only plates pinned
				or moved by hand keep a saved printer.
			</li>
			<li>
				A move a printer cannot take (no TPU, too big) is refused with the reason. A softer problem
				(the filament is not on hand, the plate is outside the printer's preferences, the bed size
				is unknown) asks first.
			</li>
			<li>
				Printer preferences (in <b>Plan settings</b>, under <b>Printers</b>) let a printer prefer
				materials such as TPU, colors, color slots or parts. The plan favors that printer, but uses
				another one when that finishes much sooner, and the plate says why.
			</li>
			<li>
				Editors and owners can move plates. People who can only view see the plan without any
				buttons and cannot move plates.
			</li>
		</ul>
		<h3>Next up and Next on</h3>
		<p>
			On the Parts view, the <b>Next up</b> strip shows what the plan prints next on each printer,
			so you do not have to open the Plan. <b>Start…</b> appears on a printer that is free now. The
			plate the plan puts first on a printer also carries a <b>Next on</b> chip with that printer's
			name. Start… only marks the plate as printing, as on
			<a href="#printing-day">Printing day</a>.
		</p>
		<h3>When a color is not on hand</h3>
		<p>
			Mark a color <b>Not on hand</b> on the Overview's Filament card (<b>Not on hand…</b>), or in
			Plan settings under <b>Filament</b>, and the plan skips every plate that needs it. Fill in
			<b>Back on (optional)</b> to say when it returns; with no date it stays out until you switch
			it back. Plates held back this way, and plates that would use more than is left of a color,
			wait in <b>Waiting for filament</b> with how much is left.
		</p>
		<h3>What cannot be planned</h3>
		<p>
			Plates the plan leaves out are listed under <b>Plan settings</b> → <b>Not planned</b> (the Plan
			also shows "n can't be planned"), each with its reason:
		</p>
		<ul class="help-list">
			<li>
				<b>No time estimate for this plate yet:</b> the plate has no print time for that printer.
				Upload your sliced file on the Files tab, or type the time under <b>Per printer</b> on the
				plate's card there. For a file sliced for another printer, choose
				<b>Times for another printer</b> in the upload review.
			</li>
			<li>
				<b>No printer can print it:</b> the plate is bigger than the printer's bed, needs more filaments
				than its slots, or has TPU and the printer is set to not print it. The reason names each printer
				and what is wrong.
			</li>
			<li>
				<b>Pinned to a printer that cannot print it</b>, or that is no longer in the workspace. Move
				or unpin the plate.
			</li>
			<li>
				<b>Too far out:</b> it would start more than a year from now, usually because a printer has almost
				no hours set.
			</li>
		</ul>
		<p class="muted">
			The plan only covers plates that are still to print. A printer with no known bed size is
			allowed, with a note to check that the plate fits.
		</p>
	</section>

	<section class="ds-card help-section" id="pieces-per-plate" aria-labelledby="h-pieces">
		<h2 id="h-pieces">Pieces per plate</h2>
		<p>
			Some parts are made of several pieces (Harness and Straps, for example) and your slicer may
			put them on different plates. Tell the app which pieces are on which plate and each plate is
			tracked on its own.
		</p>
		<ul class="help-list">
			<li>
				<b>The picker:</b> in the plate's status menu (or the part's) on the Print tab, choose
				<b>Pieces on this plate…</b>. It opens <b>Pieces of … per plate</b> with a
				<b>Choose a plate</b> menu for every piece. <b>Save</b> applies it and
				<b>Whole part on every plate</b> takes it back.
			</li>
			<li>
				<b>Keep my plates:</b> when you upload your own sliced file on the Files tab, choose
				<b>Keep my plates, only learn times and grams</b>. Your plates stay as they are, and the
				review lists <b>Pieces of … on this plate</b>, filled in from the names in your file.
				Nothing is saved unless you tick <b>Record these pieces of …</b>; the upload works without
				it.
			</li>
			<li>
				With <b>Use these plates</b>, the same list is part of the review, and every piece must be
				on exactly one plate before the upload can be applied.
			</li>
		</ul>
		<p>
			When a part is on several plates, each plate's row shows its own status and
			<b>n of y pieces</b> with that plate's share of the grams. The part is <b>Printed</b> when
			every piece is done, only one plate of it can be printing at a time, and logs you made earlier
			stay as they are. It cannot be changed while the part is printing. More on
			<a href="#split-parts">A part on several plates</a> under Printing day.
		</p>
	</section>

	<section class="ds-card help-section" id="connect-printer" aria-labelledby="h-connect">
		<h2 id="h-connect">Connect a printer</h2>
		<p>
			Connecting a printer is optional. With one connected you see live progress next to the plate,
			the print that is running is linked to its plate for you, and, if you switch it on, finished
			prints are logged automatically. The app only reads from a printer: it never starts, stops,
			pauses, moves or switches anything on.
		</p>
		<p>
			Do it in your workspace under <b>Integrations</b> → <b>Add a printer</b>. The page lists the
			ways to connect and tells you the steps for each:
		</p>
		<ul class="help-list">
			<li>
				<b>OctoEverywhere link</b>: paste an OctoEverywhere shared link for an Elegoo, Klipper or
				OctoPrint printer, so the app can see it from anywhere, with status and camera. In regular
				use for Elegoo; Klipper and OctoPrint through a link are new, so tell us if something is
				off.
			</li>
			<li>
				<b>Not connected</b>: just a name for a printer the app cannot reach. Pick it when logging a
				print so the history says which printer was used, and log the result by hand.
			</li>
		</ul>
		<p class="muted">
			The app never connects to a printer's own address on your network: a printer is reached
			through an OctoEverywhere link, or it is not connected at all.
		</p>
	</section>

	<section class="ds-card help-section" id="glossary" aria-labelledby="h-gloss">
		<h2 id="h-gloss">Glossary</h2>
		<dl class="help-dl">
			<dt>Template</dt>
			<dd>A printable kit with generic filament roles. It holds no one's colors or progress.</dd>
			<dt>Color design</dt>
			<dd>A mapping of roles to filaments, and of parts to roles. Designs can be shared.</dd>
			<dt>Build</dt>
			<dd>
				One chair a team (or you) is making: it snapshots a design and holds all the progress.
			</dd>
			<dt>Team</dt>
			<dd>
				A team: members, builds and printers. Your own <b>My builds</b> workspace is a team of one.
			</dd>
			<dt>Plate</dt>
			<dd>The parts that print together in one job on your bed.</dd>
			<dt>Run</dt>
			<dd>
				One physical print of a plate, as logged in the history. Some plates need more than one run.
			</dd>
			<dt>Roles: primary, accent, soft, tire</dt>
			<dd>
				The color slots of the kit. A design says which filament fills each: <b>primary</b> and
				<b>accent</b> are the main colors, <b>soft</b> is for the soft parts, <b>tire</b> for the tires.
			</dd>
			<dt>Kit pack</dt>
			<dd>
				The model and print files of the kit, installed on first start. See the FAQ on where the
				files come from.
			</dd>
			<dt>Draft and Studio</dt>
			<dd>
				A draft is a scratch copy of the kit made in <b>Studio</b>: recolor, change options, lay out
				plates and export. Nothing is tracked. When you like it, make it a build.
			</dd>
			<dt>Viewer, editor, owner</dt>
			<dd>
				Roles in a team. A <b>viewer</b> can look. An <b>editor</b> can also create and update
				builds and log prints. An <b>owner</b> also manages members, invitations and the team.
			</dd>
		</dl>
	</section>

	<section class="ds-card help-section" id="faq" aria-labelledby="h-faq">
		<h2 id="h-faq">FAQ</h2>
		<div class="help-faq">
			<details>
				<summary>Does the app control my printer?</summary>
				<p>
					No. Printers are read-only. The app reads status and progress and sends no command at all:
					it never moves, heats, pauses, stops or starts anything, so you always start a print on
					the printer.
				</p>
			</details>
			<details>
				<summary>Where do the model files come from?</summary>
				<p>
					From MakeGood, who released the design under CC0. The converted model and print files come
					as a kit pack that is installed on the first start of the app. They are not in the source
					code. The optional one-piece push handle is by jeepxj (CC BY-NC). A site admin can import
					other kit files in the kit admin. See
					<a href={resolve('/(app)/about')}>About</a> for the credit.
				</p>
			</details>
			<details>
				<summary>Why are parts never rotated onto another face?</summary>
				<p>
					Every part keeps the face-down orientation from its source file. The plate layout may turn
					a part flat on the bed, but never changes which face is down and never stands a part on an
					edge or tilts it. A part that does not fit flat is reported as oversize, with advice.
				</p>
			</details>
			<details>
				<summary>Where do I manage custom parts?</summary>
				<p>
					Open <b>Custom parts</b> in the Settings menu at the top. Editors can add a part there,
					with or without a .3mf, and Edit it later: its name, each plate's name, print time, grams,
					number of prints and color, and which kit parts it replaces. The numbers you type are used
					for every build you add the part to afterwards. When you add a saved part to a build you
					confirm which kit parts it replaces. Turn on <b>Add to every new build automatically</b> to
					have it added to each new build without asking; off, it is still offered when you set up a build.
				</p>
			</details>
			<details>
				<summary>Can I use it without a team?</summary>
				<p>
					Yes. <b>My builds</b> is yours from the day you sign up. You can move a build into a team later.
					A personal workspace cannot take invitations: create a team to build with others.
				</p>
			</details>
			<details>
				<summary>How do invitations work without email?</summary>
				<p>
					The app does not send email. A team owner opens the team's <b>Members</b>, enters the
					person's email and a role (editor or viewer) and presses <b>Create invite link</b>. Copy
					the link with <b>Copy link</b> and send it yourself. The person opens it, signs in or
					creates an account and presses <b>Accept</b>.
				</p>
			</details>
			<details>
				<summary>How do I install it on a phone?</summary>
				<p>
					Open the app in your phone's browser, then use the browser's menu: <b
						>Add to Home Screen</b
					>
					(Safari on iPhone: the Share button) or <b>Install app</b> (Chrome on Android). It then opens
					full screen like an app. Your administrator's address needs to be https for some phones to offer
					this.
				</p>
			</details>
			<details>
				<summary>Where is the assembly guide?</summary>
				<p>
					The Finish tab's checklist names the pages of MakeGood's maker guide. The guide is not
					part of the app: open it from
					<a href={MAKEGOOD_GUIDE_URL} target="_blank" rel="noopener noreferrer"
						>MakeGood's build guide</a
					>
					(a PDF on Google Drive) or find the design on the
					<a href={MAKEGOOD_MODEL_URL} target="_blank" rel="noopener noreferrer"
						>MakeGood model page</a
					>.
				</p>
			</details>
		</div>
	</section>

	<p class="muted help-foot">
		Something missing? See <a href={resolve('/(app)/about')}>About</a> for the version and where to
		send feedback. How your data is handled and the rules of use:
		<a href={resolve('/(site)/privacy')} data-testid="privacy-link">Privacy</a> and
		<a href={resolve('/(site)/terms')} data-testid="terms-link">Terms</a>.
	</p>
</article>

<!-- eslint-enable svelte/no-navigation-without-resolve -->

<style>
	.help-page {
		display: grid;
		gap: var(--sp-9);
		max-width: 52rem;
		min-width: 0;
		margin-inline: auto;
		width: 100%;
	}
	.help-intro {
		display: grid;
		gap: var(--sp-4);
	}
	.help-jump {
		display: flex;
		flex-wrap: wrap;
		gap: var(--sp-3);
		margin-top: var(--sp-3);
	}
	.help-section {
		/* breathing room when an in-page link scrolls here (the top bar scrolls away) */
		scroll-margin-top: 16px;
		overflow-wrap: anywhere;
	}
	.help-section h2,
	.help-section h3 {
		margin: 0;
	}
	.help-steps,
	.help-list {
		margin: 0;
		padding-left: 1.4em;
		display: grid;
		gap: var(--sp-4);
	}
	.help-dl {
		margin: 0;
		display: grid;
		gap: var(--sp-3);
	}
	.help-dl dt {
		font-weight: 600;
		margin-top: var(--sp-3);
	}
	.help-dl dd {
		margin: 0;
	}
	.help-faq {
		display: grid;
		gap: var(--sp-3);
	}
	.help-faq details {
		border: 1px solid var(--line);
		border-radius: var(--r-md, 8px);
		padding: var(--sp-4) var(--sp-6);
	}
	.help-faq summary {
		cursor: pointer;
		font-weight: 600;
		min-height: 24px;
	}
	.help-faq p {
		margin: var(--sp-3) 0 0;
	}
	.help-foot {
		text-align: center;
	}
</style>
