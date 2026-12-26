# Orchestrator handoff

_Updated 2026-12-14 (the "Next step" section; "State" is older). Rewrite in place; see "Handoff doc" in `CLAUDE.md`. Durable facts go to
`docs/dev/STATUS.md`._

## Rules in force right now

- This repository was split from the self-hosted project on 2026-11-19. `main` is the live
  branch: every green push publishes the image the site pulls, so merging is deploying.
- **The site is live (first deploy 2026-11-19, image `sha-8eb3f1e`).** The baseline migration
  `drizzle/0000_baseline.sql` is applied to the live database and frozen: schema changes add
  `0001_…` and later.
- **Real users since 2026-11-20.** The maintainer has shared the site with a few makers, so
  the live database holds data that must survive every update. Schema changes are additive
  and backward-compatible (add columns and tables, with defaults; backfill in the migration;
  drop or rename only in a later migration after the code stops using the old shape). No
  migration that deletes or rewrites user rows without the maintainer's yes. Every pull
  request that adds a migration says so in its description. **Merges do not wait for the
  maintainer (maintainer, 2026-12-06):** the live site only changes when the image is
  pulled, so a pull request this project opened merges once the routine was followed and
  `public-ci` is green, a migration included; the `pg_dump` and the rehearsal of the
  migration on a restored copy are steps of the deploy, done by the session that upgrades
  the live container (deploy routine in `docs/dev/dev-environments.md`, steps 2 and 3),
  before the image is pulled. Startup and seeding never overwrite
  user-owned rows. Stricter input checks never make existing stored values fail to load.
- **Who merges where** (maintainer, 2026-11-21): each developer merges only in their own
  repository and opens pull requests in the other. This session merges here; in the
  self-hosted sibling it opens pull requests and that project's developer merges them. Pull
  requests the sibling's developer opens here are finished and merged from here.
- Pull request and issue text: no internal process notes. Run `npx prettier --write` on edited
  docs before committing.

## State

- **Live since the seventeenth deploy (2026-12-07 21:45 UTC, image `sha-bdd09d9`, see
  `docs/dev/CHANGELOG.md`; no migration in either): #81 and #82**, ports from the sibling by
  two facilitator sessions (`main` a52426a plus docs). Rollback image `sha-1aff4b3` (same
  schema, nothing to restore). The maintainer confirmed all five signed-in checks the same day.
  - **#81** (3561b24; sibling #183): a live linked printer job always has a Now printing card;
    when its plate has no Printing part it is a job-only card (`NowCard.jobOnly`: progress,
    camera, "Not this plate"). `nowPrinting(view)` builds one card per plate with a Printing
    part plus one job-only card per plate in `view.liveJobPlates` that has none
    (`cardFor(view, plate, here, jobOnly)` in `domain/now.ts`). Help has sections for a part
    on several plates (four ways, #77's "Keep my plates" included), the tires question and a
    plate's number of prints. `e2e/now-job-split-plate.spec.ts` runs the sibling's three
    scenarios through a new seam: a "Not connected" printer made through the API plus one
    inserted `printer_jobs` row (the row needs an app-supplied id), linked and unlinked
    through the real job route; no test-only route. Security review: one low, display only
    and the same in the sibling (a job whose stored parts match none of its plate's current
    parts lists the plate's parts). Not covered: a job from a live printer, the live status
    facts and the camera tile; nothing ran against a real printer or link.
  - **#82** (a52426a; sibling #190 and #192): a build is finished when its phase is `done`
    and nothing is left to print (`isFinishedBuild` in `domain/finished.ts`,
    `BuildRow.finished`). Finished builds leave the Builds menu (`menuBuilds`, filtered
    before the limit of six; "No builds in progress" when all are finished), sit in a
    collapsed "Finished (n)" group on the team page and come after the active ones on "All
    builds". A `done` build that had nothing left to print and gets something to print
    returns to `printing` in the same mutation (`shouldReopen`, `reopenFinished` in
    `mutateBuild` and `mutateBuildSystem`; activity payload `reopened: true`); never moved
    to `done` automatically, no backfill; a demo user's sandbox build reopens like any
    other. Security review: nothing. Open: one unit test failed once in a cloud container
    with a foreign-key error on an activity insert (`activity_build_id_builds_id_fk`,
    23503); the file was not captured, and it did not recur in five more whole-suite runs,
    three on `main` without the branch, or in CI.
  - The branches `screenshots/now-job-only-card` and `screenshots/finished-builds` only hold
    the pull requests' images and can be deleted by the maintainer.
- **No coordinator is active (since 2026-12-07, evening).** The last one, the session titled
  "Repository handoff coordination", ran both repositories (rules in the sibling's
  `CLAUDE.md`, "Several sessions") and closed its work on the maintainer's word; both of
  its facilitator sessions are finished. The next coordinator is a new local session in T3
  Code that the maintainer names; it starts as `CLAUDE.md` "Several sessions and the Unraid
  session" says (rewritten for T3 Code on 2026-12-07: no HELLO block; the sibling's test copy
  is deployed through the deployer hooks, which do not cover this live site). Notes for it are in the sibling's handoff ("Notes for the next
  orchestrator"). **From now on sessions are local ones on the maintainer's MacBook, not
  cloud sessions** (maintainer, 2026-12-07): the Mac needs Node 22 first on PATH, Postgres 16
  with the role `tmt` and the databases `tmt_dev` and `tmt_test`, `flock` from Homebrew and
  this clone's own `CLAUDE.local.md` ("New machine" in `docs/dev/dev-environments.md`);
  briefs name the Mac and its e2e lock; the maintainer reviews user-visible changes in the
  local preview before the merge. This repository has the sibling's `.claude/settings.json`
  allow list since 2026-12-07, now the T3 Code thread and pull request tools instead of the
  cloud ones.
- **Port of the sibling's changes since its #151 (2026-12-06).** A project-manager session
  ran two sub-sessions and writes this file. Nothing goes to the sibling from this work.
  - **Merged: #59** (73dd6ac, no migration; sibling #115, #155, #160): one status badge on
    single-part plates and "Print some pieces…" in every part menu; "Keep my plates" gives
    each matching uploaded plate its own file time and grams; a part on several figure-less
    plates counts once; the Now printing card follows the plate its live job is linked to
    (`BuildView.liveJobPlates`). Specs that need a plate heading badge must use a plate with
    two or more parts. `public-ci` green on `main`, image published.
  - **Merged: #58** (807bc50, no migration; sibling #150, the Moonraker part of #139, #154):
    an existing printer can change its connection type from the Edit form (link to link
    carries only the saved link; to and from "Not connected"); Klipper through a link reads
    chamber temperature and the file's slicer time and layer total;
    `octoeverywhere-klipper` is verified on hardware. Verifier and security review ran
    twice (three lows, all fixed: `updatePrinter` runs under the team's printer lock with
    the row locked; the supervisor drops statuses and events of a replaced connection). Not
    run against a real printer or link. Open notes: `printer_jobs` has no "one active job
    per printer" guard (predates the port); replacing a link with one of the same type keeps
    the old status for one cycle.
  - **Merged: #60** (55a03f2; sibling #162; **migration `0004_plate_part_pieces`**): a part
    split over several plates is tracked plate by plate. The migration is one statement,
    `ALTER TABLE "build_plates" ADD COLUMN "part_pieces" jsonb DEFAULT '{}'::jsonb NOT NULL`
    (additive, no rewrite, no backfill; `{}` means the whole part on this plate, as before).
    Rehearsed locally from `0003` on rows with data: every existing value unchanged, second
    run a no-op. Fixed in it: a refused automatic printer link no longer writes a "started
    printing a file" activity row (`mutateBuildSystem` honours `Outcome.skip`). Demo users
    may set pieces on their sandbox build; `/privacy` unchanged. Still open, as in the
    sibling: a live linked job whose plate holds no Printing part has no card; no e2e for a
    job on the second plate; `stats.ts` and the "Not printing" undo toast use the first
    plate; multi-run and twin plates record no pieces; printer jobs on a split plate never
    ran against a real printer.
  - **Merged: #61** (d6bb70e, no migration; found by the port, live since 2026-11-20): two
    quick ticks on a multi-piece part could lose the first, because each tick sent the
    part's whole tick map from the last fetched view. The checkbox now sends one change
    (`comp: { index, on }`) that `updatePart` merges under the build lock
    (`mergePieceTick`); the whole-map `comps` body stays for old clients and can go after
    enough deploys. This was the "flaky" `print-some-pieces.spec.ts` test.
  - **Merged: #64** (fa6c6b8, 2026-12-07, no migration; sibling #167 and #172): the tires
    are 16 pieces whatever number a print holds; the count is asked from the Overview, the
    Print tab and when a printer job is linked or confirmed; a plate's number of prints can
    be changed (`PATCH /api/builds/[id]/plates/[number] {runs}`, activity `plate.runs`);
    one tires print at a time (409). The hand confirm and the automatic log of a printer
    job now each run in one transaction under the build lock with the job row locked. Demo
    users may set a count, pieces and a plate's number of prints on their sandbox build;
    printer job routes keep `requireNotDemo`. Verifier and two security reviews passed.
    Left out: six printer-job scenarios of the sibling's `tire-counts-printer.spec.ts`
    (e2e here cannot create a printer job; unit tests in
    `src/lib/server/printers/jobs.copies.test.ts` cover them); nothing ran against a real
    printer or link. Found, not fixed, in STATUS "Open items". A session coordinating both
    repositories ran this port and merged it.
  - **Sibling:** a session there ports the tick fix and the `Outcome.skip` hardening on its
    branch `fix/piece-tick-lost-update`; its pull request waits behind that repository's
    tire-count fix, and its own orchestrator decides the order.
  - **For the session that upgrades the live site.** The image from `main` 55a03f2 on holds
    migration `0004`. Before pulling: `pg_dump` and a tar of `/data`, restore the dump into
    a scratch Postgres, start the new image against the copy and check it migrates and
    answers `/api/health` (deploy routine steps 2 and 3 in
    `docs/dev/dev-environments.md`). Expect 5 rows in `drizzle.__drizzle_migrations` and
    existing builds opening with their plates unchanged. **Rollback image: `sha-807bc50`**
    (the commit before the migration; published). A rollback needs no database restore:
    the older code was run against a database already migrated to `0004` and started,
    inserted and updated plates normally; it ignores `part_pieces`, so plate-by-plate
    tracking is out of view until the new image is back. Not tested: a plate the old code
    deletes and re-inserts comes back with `{}`. After the pull, with the maintainer: on
    their real Centauri Carbon, chamber temperature, time left, layer total and one switch
    between link types; the second plate's printer on the Overview; re-upload the sliced
    file and check each harness plate has its own figures and "n of y pieces"; marking one
    plate Printed leaves the other unchanged.
  - Not ported, on purpose: Snapmaker U1, the COSMOS network option, `:PORT/path` camera
    addresses, Spoolman per printer (LAN or Spoolman only).
  - Cloud sessions: the pinned Playwright wants a newer Chromium than the container has;
    agents use an untracked config that only sets `executablePath`. CI is unaffected.
- **The maintainer's findings on the thirteenth deploy (2026-12-07), and what followed.**
  Confirmed: sign-in, existing builds unchanged, a split part listed under both plates,
  re-upload with "Keep my plates" (each plate's own time and grams), quick piece ticks, the
  tires count question, a plate's number of prints, a connection type switch, the second
  plate's printer on the Overview; the total print time question is closed (their file
  gives 403 h). Two things failed and are fixed; the fixes are live since the fourteenth deploy
  (2026-12-07 14:26 UTC, image `sha-b1456b1`, see `docs/dev/CHANGELOG.md`):
  - **#67** (29b972f, no migration): no chamber temperature on the Now printing card for
    Klipper through a link. The live panel (`PrinterLive.svelte`) never had a chamber line
    for any connection type; the Moonraker adapter also accepted only
    `temperature_sensor chamber` and now picks one chamber object from the object list
    (`pickChamberObject`: name first, then kind, then alphabetical). Two security reviews,
    three lows fixed. Not run against a real printer; no e2e or screenshot of the line (e2e
    cannot create a printer job here).
  - **#68** (b1456b1, no migration): marking one plate of a split part Printed marked both.
    Cause: the build predates `0004`, both plates held `part_pieces = {}` (the whole part),
    and "Keep my plates" never records pieces (only "Use these plates" does), so the Printed
    was a whole-part Printed. The way to record a split on such a build is "Pieces on this
    plate…" in the part's menu. #68 fixes what was wrong around it: a split part's row shows
    its plate's own grams (`partRowGrams` in `domain/accounting.ts`), and the Files tab
    heading adds a pieces count (`platePiecesLabel`, test id `plate-pieces`) on a tires-only
    plate and on a plate holding only a split part.
  - **#72** (d233726, 2026-12-07, no migration; live since the fifteenth deploy, 2026-12-07 15:23 UTC, confirmed by the maintainer signed in the same day): deleting a
    whole-plate Success log, changing it to Failed, or a hand To print after one no longer
    leaves the pieces that log ticked. A whole-plate log records the pieces it newly ticked
    as `log:<i>` keys inside `build_parts.comps` (`domain/log-ticks.ts`; the view exposes
    `PartState.logTicks`); rows stored before have no record and behave as before. The
    previous image ignores the keys, so a rollback needs nothing (shown by a unit test, the
    old image was not run). Applies to the sibling too; not ported yet.
  - **#77** (b941c02, 2026-12-07, no migration; image `sha-b941c02`, CI run 47861138913;
    live since the sixteenth deploy, 2026-12-07 16:59 UTC, as image `sha-1aff4b3`, confirmed by the maintainer signed in the same day; the maintainer saw the screenshots and said go):
    "Keep my plates" can record which pieces of a part sit on which plate. The review shows
    the pieces list for a multi-piece part on two or more of the build's own plates,
    prefilled from the file's object names or from the recorded split; nothing is recorded
    without the confirm tick, and an unconfirmed or incomplete list never blocks the upload.
    A part is offered only when every plate holding it is matched by the file
    (`matchesOwnPlate`), none prints more than once and every piece is on exactly one
    plate; a part that is Printing, Printed, has a live job, a tick or a print log is left
    alone with a pointer to "Pieces on this plate…". The server checks this under the build
    lock (`recordKeptPieces` in `applyUpload`; never together with `arrange`) and refuses
    the whole upload for a part it may not change. Security review: no findings. Open:
    nothing was tried with a real sliced file (the prefill depends on the file's object
    names); the Help page does not mention it; a part marked Printed by hand is not offered
    (a narrower rule was not built); the "file does not match plate N" sentence has unit
    tests only. Applies to the sibling, not ported. The branch
    `screenshots/keep-plates-pieces` only holds the pull request's images and can be
    deleted by the maintainer. That session's work (#68, #72, #77) is finished.
  - **#69** (6a1441e): `public-ci` runs e2e as four shards behind the `e2e` check and has a
    docs-only fast path for pull requests; see STATUS "CI".
  - **The maintainer confirmed the fourteenth deploy signed in (2026-12-07):** "Chamber NN°"
    on the Now printing card with a print running on the Centauri Carbon, the pieces count
    on the tires plate of the Files tab, and a split part's row showing its plate's grams.
- **Before that, from 2026-12-07 03:53 UTC: `main` fa6c6b8, image `sha-fa6c6b8`** (thirteenth
  deploy: #57 to #61 and #64; migration `0004` applied after a rehearsal on a restored copy;
  see `docs/dev/CHANGELOG.md`). Health, `/login`, `/demo` and the journal were checked;
  nothing signed in yet, and the maintainer's findings are not in. Rollback image
  `sha-807bc50`, no database restore needed. Entries below that say "not yet on the live
  site" or "not yet pulled" predate this deploy: all of it is live now.
- **Before that: the code of `main` through #55** (twelfth deploy, confirmed by the maintainer
  2026-12-01: "Works great on hosted"; see `docs/dev/CHANGELOG.md`). Before it: `main` a84c7bf (tenth deploy, confirmed
  2026-11-29: "deployed and looking great"). It holds everything through #46: the color
  picker fixes, the two filament brands and "Share a picture" (eighth deploy, 2026-11-23;
  swatch taps and Share a picture checked on an iPhone: all good), custom parts (#45,
  ninth deploy, migration `0003_custom_parts` applied on 2026-11-24) and custom parts
  round 2 (#46, no migration). Rollback image `sha-5f2d54c` (same schema). The Share a
  picture button stays visible in the demo (maintainer). Custom parts decisions taken while
  the maintainer was away, theirs to overrule: new Studio drafts start as the plain kit
  (automatic saved parts only for wizard builds); an unused filament leaves the grams but
  not the print time; a part with print logs can still be recolored; the confirm step shows
  only when the saved part replaces something in this build; the demo still takes no file.
  Open, small: `mutateBuild` checks `draftAllows` on the kind read before the lock. Not
  checked: the share sheet on Android; the retry after a failed draw has no e2e assertion.
  Not yet asked: what the maintainer saw of the plate and piece features.
- **Merged, not yet on the live site: #50 (7cf4c06, 2026-11-30), big sliced 3MF uploads.**
  A maker's sliced export (286 MB zipped, 23 plates of G-code) froze at 4% with no message:
  the file was over the 95 MB limit and the browser never showed the refusal. A file over
  the limit is now read in the browser (G-code measured on the device with the server's own
  code, only configs, thumbnails and the measurements uploaded), a file that cannot be read
  that way gets a sentence, and every raw upload ends with a message when it stalls. No
  migration. Checked with synthetic files in Chromium only. **After the next image pull,
  the maintainer tries the real 286 MB file** (expected: "Reading … on this device" for some
  tens of seconds, then the review with measured per-part figures) and confirms the worker
  starts under the live response headers; Safari and Firefox are unchecked. The maintainer
  said (2026-11-30) that this pull request could merge without a further check with them,
  because the live site only changes when they pull the image. Details in `docs/architecture.md`
  ("Files over the limit are slimmed in the browser") and STATUS "Limits".
- **Merged, not yet on the live site: #51 (2026-11-30), the upload review's default.** A
  sliced file used to preselect "Use as print template" on a build with a printer or
  arranged plates, so the upload brought in times and grams and left the plates alone.
  "Use these plates" is now always preselected (badge "Usual choice"), the other option
  reads "Keep my plates, only learn times and grams", and a started build shows a warning
  before its plates are replaced and renumbered. UI only, no migration. The same change
  with the same wording is on the sibling's branch `claude/festive-tesla-w697tp` (verified
  there, no pull request yet: open one into its `edge` when the maintainer says so).
- **Merged, not yet on the live site: #52 (2026-11-30), plate times after a print template.**
  The maintainer's build showed about 75 h instead of the 321.8 h of their sliced file:
  plates from an unsliced project took the learned grams but not the learned time when the
  sliced file was used as a print template (`learnedRows` in `builds/view.ts` left out every
  uploaded plate). An uploaded plate without slicer seconds now takes the learned time; the
  upload review also says how many hours skipped plates cost. No migration. Pinned by
  `builds/plate-times*.test.ts`, including the browser slim path. The reproduction gives 0 h,
  not 75 h, before the fix: after the pull, ask the maintainer whether their build's total is
  about 322 h. The sibling has the same fix (its #130, on `edge`) and the upload review
  default (its #129).
- **Merged, not yet on the live site: #48 (c566e29, 2026-11-30), Dependabot's npm group**
  (better-auth 1.7.27, adapter-node 6.0.5, kit 3.4.0, svelte 5.59.1, vitest 5.1.1;
  `prettier-plugin-svelte` held at 4.1.1 with a Dependabot ignore, because 4.2.0 reformats
  over a hundred `.svelte` files). Merged on the maintainer's word ("all PRs merged/closed on
  both repos") after CI passed on the branch updated with `main`. It changes the framework
  versions, so after the pull watch sign-in and the origin handling first. No pull requests
  are open here now.
- **Merged, not yet on the live site: #53 (2026-11-30), Dependabot's next npm group**, opened
  right after #48: patch updates (better-auth 1.7.28, kit 3.4.1, svelte 5.59.2, adapter-node
  6.0.6, ws 8.23.1, vitest 5.1.2 and lint tooling) and vite 8.4.0. Only `package.json` and
  the lockfile; CI was green on current `main`; merged on the same word from the maintainer.
  The sibling's test `printers.spec.ts:245` failed in its CI on the #48-level versions from a
  test race (blind clicks on the wizard's Next); this edition has no such loop.
- **Merged, not yet on the live site: #54 (7aeca9e, 2026-12-01), three small follow-ups.** The
  setup wizard's step changes are single-flight (`busy` in `setup/+page.svelte`: Continue,
  Back, Finish setup and the step buttons are disabled while one runs), so a double tap no
  longer repeats a step. `uploadPrintGeometry` waits `GEOMETRY_IMPORT_ANSWER_MS` (30 minutes)
  with its own timeout message through `sendRaw`'s `answerMessage`. `confirmOnPrinter` in
  `e2e/status-helpers.ts` waits for the expectation's response and the next printer-jobs
  fetch instead of `networkidle` (no spec calls it here yet; in the sibling it raced). Open:
  behind Cloudflare a request that sends nothing for long may be cut off well before 30
  minutes, so a long kit import on the live site can still fail in the browser while the
  server finishes; the real fix is to run the import as a job and poll it, like the STEP zip
  (not started, the maintainer has not asked for it). The sibling has the same changes (its
  #134 and #135).
- **Merged, not yet on the live site: #55 (6f87359, 2026-12-01), "Upload review: a plate of
  the file can go on a custom part; check names and numbers read from a 3MF"** (no
  migration). The maintainer asked for the mapping, chose the placement (the custom plate
  sits at its position in the file, not after the kit plates) and left the decisions to the
  session overnight. Decided, theirs to overrule: a plate carries one custom part and nothing
  else; a custom part has one plate (the first file plate keeps it); "Use these plates" with
  only custom parts mapped is refused while kit plates exist; skipped custom parts are not
  offered; a custom part is suggested only on an exact name match; the custom plate takes
  the file's plate name and its runs hint, capped at 20. Later layout changes and
  re-arranging still put custom plates after the kit plates. Security reviews found nothing
  blocking and asked for hardening, done in the same pull request: every text read from a
  3MF and the upload's file name are cleaned (`domain/file-text.ts`; a NUL or a lone
  surrogate used to fail the insert with a 500), seconds and grams are clamped, bad plate
  numbers are refused, `applyUpload` does its file work after the commit, apply and discard
  are conditional on `parsed`, and the apply route refuses demo users. Also in it:
  `design-started-shots.spec.ts` retries until the page is hydrated (it timed out twice in a
  local full run). The sibling has the same change (its #136). Follow-ups, none started: kit
  plate thumbnails are still written inside the transaction; nozzle and layer-height values
  from a file are unclamped; no sweeper for leftover `uploads/3mf/<id>` folders (a crash
  between commit and clean-up leaves one); the kit plates' runs hint is uncapped (99); a
  hydration marker plus an e2e helper and an `actionTimeout` would end the "click before
  hydration" test races; the demo guard on the apply route has no test.
- Sibling: the picker fix (its #98), the filament brands (#100) and Share a picture (#101,
  #102, #104) are merged there and released as its 0.9.4; custom parts are on its `edge`
  (#114, #117, #122, #124, #126).
- **Merged, not yet confirmed on the live site: #57 (016145c, 2026-12-06), "Print tab: list
  a part under every plate that holds it"**, a port of the sibling's #151. No migration; the
  maintainer asked for the merge after `public-ci` was green. `print-some-pieces.spec.ts:530`
  is flaky on `main` (the count reads 3/9 instead of 4/9 after two quick ticks), see STATUS
  "Open items"; it passed in the pull request's CI run.
- No pull requests open here, and none open in the sibling from this project (its #92,
  #94 and #96 are merged). Worktrees and screenshots are session-local.
- Sibling repository: the arranger is merged there (its #92 and #94) and it has the piece
  prints (#93); its resource-limit back-port branch `fix/resource-limits` is still open.
  Not yet offered there: the keep-alive default and e2e read retry (#32), the test temp
  cleanup (#35), and the review notes in this repository's #33.
- Google Safe Browsing review of the domain requested; don't share widely until it clears.

## Next step

**Live since the twenty-seventh deploy** (2026-12-26 04:21 UTC, image `sha-510fbbe`, `main`
510fbbe, digest `sha256:36a74a7b…13fb1f8b3`; no migration, journal 7; rollback `sha-af0f374`
without a restore; see `docs/dev/CHANGELOG.md`). The maintainer approved the update. `main`
holds nothing that is not live. In it:

- **#140** (510fbbe): the printer supervisor no longer queries the database for every
  status. Database work for a connected printer happens when its state or file changes,
  when a live job's progress crosses a whole percent, and once per 60 s (`WRITE_EVERY_MS`,
  was 10 s); an unchanged status costs no statement. The connection keeps the printer row,
  and the printer list (`listPublic`) lays the connection's newest status from memory
  (`bus.ts`) over the stored one. An orderly stop saves `lastSeenAt`.

Still to check on the live site, signed in: live status, temperatures and camera keep
updating on an open page without jumping back; stop and resume monitoring; a running print
shows progress and a print that starts or ends is picked up. A day after the deploy:
compare the database's statement statistics with the estimate (about 430,000 statements a
month for 10 idle connected printers, against about 26 million before).

Open from #140: deleting a team or an account does not tell the supervisor, so a deleted
printer's connection stays open for up to 60 s (was about 1 s; nobody receives its data);
a print over 10 % within its first 120 s can be taken for a restart (older than #140).

**In the twenty-sixth deploy** (image `sha-af0f374`, `main` af0f374; made between
2026-12-18 and 2026-12-26, its report did not reach the docs):

- **#137** (fa870fd; sibling #328): a print that ends while its printer was not seen for
  10 minutes or more (`UNSEEN_GAP_MS`: server down, printer off the network) is closed as
  `unseen` instead of `cancelled`; shorter gaps still read cancelled. The hint reads "The
  printer was not being watched when this print ended." Unit tests only.

**In the twenty-fifth deploy** (2026-12-17 17:09 UTC, image `sha-f207b02`, `main`
f207b02, digest `sha256:a3e441fb…6d65ef9`; no migration, journal 7; rollback `sha-73d7769`
without a restore; see `docs/dev/CHANGELOG.md`). The maintainer approved the update. In it:

- **#135** (611e537; sibling #325, #326): a print that ends while monitoring of its printer
  is stopped is closed as `unseen`, shown as "End not seen", never logged automatically,
  with the log prompt's hours left empty. A print linked to a plate on a stopped printer
  reads "Monitoring stopped at N%" in the Now printing card, without bar, readings or
  camera. Unit tests only: the sibling's two end-to-end tests are not ported, because the
  hosted specs have no seam for a live printer job.

Checked on the live site with the test account's linked printer (2026-12-17): a running
print linked to a plate reads "Monitoring stopped at N%" without a camera after a stop,
and resume brings the live values back. Still open: stop monitoring, let a print end,
resume: the print should read "End not seen" and the log prompt should have no hours
filled in (the one attempt resumed two minutes before the print ended, so the print
simply carried on).

**Before that, from the twenty-fourth deploy** (2026-12-17 03:49 UTC, image `sha-73d7769`, `main`
73d7769, digest `sha256:1b436215…8aef60`; no migration, journal 7; rollback `sha-c2538d7`
without a restore; see `docs/dev/CHANGELOG.md`). The maintainer approved the update; the
signed-in checks listed below the pull requests are open. In it:

- **#128** (46fba78; sibling #311): patch and minor dependency updates (`ws`, `postgres`
  4.3.0, better-auth 1.7.30, kit 3.5.3); production audit 0.
- **#129** (5744bd1; sibling #313, #315, #317): Members top space (`.mem-page`), plan
  weekdays and timeline axis in the device's locale (`weekdayShort`), the Custom parts card
  stays inside its edge on a phone, the build summary shows a notice instead of the Print
  button in an iOS Home Screen app (`client/print.ts`).
- **#130** (1faf2f9; sibling #312, #316): one Printers place. A list with "For all
  printers" (automatic logging only: hosted has no Spoolman), a page per printer, an Add
  page; `/integrations` answers a 308 to `/printers`; the team switcher and nav follow the
  team being viewed. The demo says up front that printers can't be added.
- **#131** (837f4b8): demo refresh. A new demo has two manual sample printers (never
  contacted; Printer 1 weekdays 07:00 to 22:00 UTC, Printer 2 always attended), a plan
  with a failed plate first as a reprint, filament on hand with one colour short, a saved
  custom part and a finished, handed-off build. Plate moves and pins are allowed under the
  demo write rate; printer, team, invitation and upload writes stay refused. The demo
  build cap is `DEMO_BUILDS + 1`. Spare markers carry `DEMO_SEED_VERSION` (3): bump it on
  every seed change; unclaimed spares of an older version are recycled at startup, claimed
  demos are left alone.
- **#132** (d93f0dd; sibling #320, #321): a printer with monitoring stopped serves no live
  status, is not under Now printing, and its page says "Monitoring is stopped…".

Signed-in checks, open: `/teams/<slug>/integrations` lands on
Printers; a real linked printer's card shows live status and its page the camera; the
connection sheet edits a link without showing the old one; "Log finished prints
automatically" saves; stop monitoring mid-print and the card, page and Now printing go
blank, resume brings them back; a fresh demo shows the Plan across two printers and one
colour short, and the finished sample chair's summary; on an iPhone Home Screen app the
summary shows the notice; one sign-in each with Google, GitHub and Discord (dependency
update).

**The twenty-third deploy** (2026-12-15 21:20 UTC, image `sha-c2538d7`, `main`
c2538d7, digest `sha256:81fb8fc9…6d664d24fb`; no migration, journal 7; rollback
`sha-a6612b0` without a restore; see `docs/dev/CHANGELOG.md`). The maintainer approved the
update and confirmed the signed-in checks listed below (2026-12-16: "Checks look good on
both hosted and self hosted"). Ports from the sibling in it:

- **#114** (aa6127d; sibling #285, #287, #288, #291, #292): filament refusal, phone touch
  targets, custom-part stand-ins, queue stop.
- **#115** (10067ee; sibling #294): an option part set to Not printing keeps the replaced
  shapes.
- **#116** (975fcbc; sibling #299): the client API is one module per area behind the
  `client/api.ts` barrel.
- **#117** (04e328b; sibling #304) and **#125** (72cbae1; planner half of sibling #309):
  new builds start with no filament on hand; reprints are planned first on each printer
  across all builds of a workspace (oldest failure, then build priority).
- **#118** (19ddca4; sibling #300) and **#119** (4df90e3; sibling #301): visible option
  notes, member roles, phase labels, busy buttons; printer wording, relative job times,
  locale clock times, viewer drafts.
- **#120** (3f7f10c; sibling #305): the 3D chair keeps the maker's camera after a change.
- **#121** (45e9998; sibling #303) and **#122** (da59a89; sibling #307): test tooling
  only. E2E pictures are written only with `SHOTS_DIR` set; the root `CHANGELOG.md`
  merges by union locally; two load-sensitive unit tests no longer depend on the wall
  clock.
- **#123** (a4a21cd; sibling #308): a failed save shows an error toast and then a banner;
  an offline strip, and the header never says "Live" while the stream is down. Hosted
  keeps one toast at a time, so a later toast can replace an error toast (the banner
  still carries the error).
- **#124** (4002348; sibling #302): invitations show a masked hint of the invited address
  on the invite and sign-in pages (`server/invite-email.ts`); the mask shows the first
  letter also for two- and three-character local parts.

To check on the live site, signed in: the chair view stays put after a colour or
option change and "Reset view" frames the chair; a status change with the phone offline
shows the toast, the strip and "Offline"; "Log result" sits above the camera on a phone; an
invite link opened signed out shows the hint, a wrong account sees only the masked address;
with two builds where the lower-priority one has a failed plate, that reprint is planned
first and "Next on …" and "Next up on …" agree.

Nothing of the sibling's `edge` (5f0ccac) is unported.

0. **The twenty-second deploy put `main` a6612b0 live** (2026-12-15 01:49 UTC, image
   `sha-a6612b0`, digest `sha256:136e34c2…ba7f38b4`; migration `0006_plan_manual_pins`,
   journal 6 → 7, rehearsed first on a restored copy; rollback `sha-c808d08`, which runs on
   the migrated database without a restore; see `docs/dev/CHANGELOG.md`). The maintainer
   gave the go-ahead (2026-12-14: "Ready for hosted to go live when the UI refresh is
   ready"; to the Unraid session: "You have my permission to go"). The twenty-third deploy (above) has
   since put `main` c2538d7 live; this item describes the twenty-second. **Checked by the maintainer signed in (2026-12-15: "All passed").** New since the twenty-first deploy (ports from the sibling):
   - **#106** (61cf5b9, port of the sibling's #248 to #251 and #253; no migration): Stats
     update at once after a new build, a rename, an account deletion, leaving or deleting a
     team (`noteWorkspaceChange`); the plan covers the rest of a plate when only some
     pieces are printing; live streams and camera watches are released exactly once; a
     per-workspace cap on the plan-units cache; Help sections "Plan your prints" and
     "Pieces per plate"; unit tests for `safeRedirect`.
   - **#107** (a26138b, port of the sibling's #274 and the stand-in part of its #278; no
     migration): in the 3D chair a replacing option part without a model is drawn as the
     parts it replaces, also when it is set to not printing; the kit admin placement editor
     has "Use the position of …". Custom parts are not covered (they are outside the option
     groups).
   - **#108** (c8d219b, port of the sibling's #256; **migration `0006_plan_manual_pins`**,
     two nullable columns `pin_pos` integer and `pin_after` text on `build_plate_plans`,
     journal 6 → 7, additive): move plates on the plan by hand, "Print this next", "Swap
     with…", "Unpin", printer preferences, three-state "Prints TPU", no "Accept plan" step
     (`plan/apply` is gone). Rows saved earlier by "Accept plan" are ignored and kept (a
     pin on such a plate turns its row into the pin). The live plan is computed on the pool
     for reads only (5 s cache per workspace, in-flight sharing); transactions load pinned
     views; lock order `build:<id>` (sorted) then `plan-pins:<org>`. The first build view
     after a change in a workspace is slower (locally about 62 ms and 173 statements against
     4 ms and 26; not measured against the live database): watch it after the update.
   - **#110** (9d121b6, port of the sibling's #283; no migration): the path to return to
     after sign-in is normalised before use; invite links encode the invitation id.
   - **#111** (d31879a, port of the sibling's #261 to #272 and the rest of its #278 and
     #280; no migration): the design refresh on this repository's own palette. Shared
     primitives in `app.css`, `Icon` and `InfoTip`, a one-line build header, a flat Now
     printing card, the Print tab with `PlateHead` and `PartDetailsSheet`, a ruled Plan list
     with a row menu on phones, a printer icon line, one filament row per colour, a flat kit
     placement editor. Printer-reported colours go through `printers/safe-color.ts`. The
     public home, demo, privacy and terms pages are unchanged; gallery, workspace shell and
     account only get line icons.
   - **Checked by the maintainer signed in (2026-12-15: "All passed"):** Stats right after creating a build and
     after a rename; a plate with some pieces printing shows the rest in the Plan; the two
     Help sections; a build with the foaming bucket seat shows the cushion shapes in its
     colour, also when set to not printing; on the Plan drag a block to another printer
     ("Moved by hand", "Unpin"), on a phone "Print this next", "Move to…", "Swap with…";
     a TPU plate moved to a printer set to No is refused with the reason; a printer
     preference shows its reason on a plate; no "Accept plan" button; pinned plates stay
     pinned; a viewer sees no move buttons; how long a build page takes right after a status
     change. For #110: an invite link opened signed out returns to the invitation after
     sign-in. For #111: Overview on a phone (one-line header, flat Now printing card,
     filament rows that open); the Print tab's Parts view, "Guide and files" sheet and
     Filter sheet; the Plan list's row menu on a phone; the Design tab's bar while
     scrolling and descriptions behind "i"; a connected printer card's icon status line
     (not checked locally: the sample printer is manual); dark mode swatches; that no
     needed helper text is hidden behind an "i"; public home, demo, gallery, privacy and
     terms look as before.
   - **Not ported yet**, newer than the sibling's 0.12.0: its #285, #287, #288, #291 (a
     custom part that replaces kit parts keeps their shapes in the 3D chair) and #292.
   - Open from the ports: a minimum interval between live-plan recomputations; a slimmer
     view loader for the plan; `designs/mutate.ts` and `templates/fork.ts` do not call
     `noteWorkspaceChange()`; database teardown in unit tests times out on the Mac when
     several worktrees run at once (CI is clean); this repository has no `DESIGN.md` of its
     own (write it from the hosted stylesheet now that #111 is in); the hosted-only screens
     (gallery, legal pages, account deletion, `site/**`, `demo/**`) still have captions over
     headings and text glyphs where the app now uses `Icon`; `PartDetailsSheet`'s select at
     desktop width and the swatch picker's detail line at 390 px were fixed here and are
     candidates to port back to the sibling.
1. Not confirmed by the maintainer from earlier deploys: that their build's total print
   time is about 322 h after #52, and sign-in after the framework updates.
2. The sibling has the keep-alive default, the e2e read retry and the test temp root since
   its #181; not ported here. (The one-live-job guard is done: #95.)
3. Small follow-ups in STATUS, each its own pull request: `printer-match.ts` uses the
   two-print grams for one rims print; a logged run's `partSlugs` are validated against the
   build, not the plate; a job's stored piece list is not trimmed by a hand tick; the H2D
   tires footprint in the kit data; `docs/architecture.md` sections for everything since
   #12 (only #81 and #82 have entries; none were written for: arranger, plan cache, piece prints, pool lifecycle, demo spares,
   team exit, keep-alive).
4. With the maintainer: does "same filament" for a join mean the same role or the same
   colour and material; `DATABASE_PREPARE=on` as a try-and-see and the Supabase pool size;
   Fly.io or not; reprint priority in "Next up"; the `member` unique index (a migration);
   off-site backups and a restore test; repository settings.

## Questions waiting for the maintainer

- See STATUS "Waiting on the maintainer".
