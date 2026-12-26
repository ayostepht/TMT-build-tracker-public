# Project status

_Last updated: 2026-12-07._

This file holds **current facts only** for the hosted edition: what works, what's open,
what's decided. Deploy history goes in `docs/dev/CHANGELOG.md`; how things work goes in
`docs/architecture.md`; how the hosted edition was built is in
`docs/dev/plans/public-site.md`. Rewrite entries in place; delete what is done. Keep it
short. History before the split (self-hosted 0.9.x, SQLite, the Unraid test copy) lives in
the sibling repository [ayostepht/TMT-Build-Tracker](https://github.com/ayostepht/TMT-Build-Tracker)
(`docs/dev/` on its `edge` branch).

## Where we are

- **Code:** the hosted edition is complete on `main` (8eb3f1e): Postgres, SSO-only sign-in
  (Google, GitHub, Discord), demo sandbox, shared design gallery, printers through
  OctoEverywhere links only, cookieless analytics, `TRUST_CLOUDFLARE` client address, quota
  defaults, account deletion, public home. Last gate on the combined tree before the split:
  check, lint, 1901 unit tests, build, production start from an empty database twice, full
  e2e green. Two security reviews (2026-11-19): nothing high open.
- **CI:** `.github/workflows/public-ci.yml` (test, e2e, image; `publish` on push to `main`
  pushes `ghcr.io/ayostepht/tmt-build-tracker-public:latest` and `sha-<short>`). First run on
  this repository green (2026-11-19, `8eb3f1e`), image published.
- **Live since 2026-11-19:** the maintainer's server runs `sha-8eb3f1e` (`:latest`) behind a
  Cloudflare Tunnel against Supabase. First start clean (migrations, lockdown, seed, kit
  pack); sign-in with Google verified; home page and demo checked. Supabase check after the
  first start: 37 app tables, RLS on everywhere with no policies (the intended lockdown);
  security advisor shows only that informational notice.
- **Real users since 2026-11-20:** the site was shared with a first few makers. Updates
  must keep their data: additive, backward-compatible migrations only, a backup and a
  rehearsal before any migration reaches `main` (rules in `docs/dev/HANDOFF.md`).
- **Live (seventeenth deploy, 2026-12-07 21:45 UTC):** `main` bdd09d9, image `sha-bdd09d9`,
  everything through #82, migrations through `0004_plate_part_pieces`. Everything through
  #82 was confirmed by the maintainer signed in (#81: a running, linked print always has a
  Now printing card, Help sections; #82: finished builds step back in the lists and reopen
  when something is left to print). Rollback image
  `sha-1aff4b3`.
- **Earlier (tenth deploy, confirmed 2026-11-29):** the code of `main` a84c7bf, everything
  through #46, with migrations `0002_piece_prints` and `0003_custom_parts` applied (both
  additive). Since the seventh deploy: #38 and #39 (color picker), #40 (two filament
  brands), #41 (Share a picture), #45 and #46 (custom parts: "Not printing", your own parts
  from a .3mf, saved parts, the wizard card, Studio drafts, unused filaments, colors). The
  maintainer confirmed swatch taps and Share a picture on an iPhone. Rollback: image
  `sha-5f2d54c` (same schema).
- **Speed (2026-11-20):** pages were slow because of sequential database round trips (the app
  and the database are a network hop apart). Measured through a latency proxy at 40 ms per
  round trip, before → after #18/#19: build page 2.3 s → 0.6 s, builds list 3.0 → 1.1 s, team
  page with 12 builds 17 → 2.9 s, create a build 7.5 → 1.2 s, mark a plate printed 3.3 → 2.5 s.
  Demo start: about 57 s → 0.8 s with a spare ready (#24).
  `DATABASE_PREPARE=on` (opt-in, untested against Supabase) removes a second round trip per
  parameterised query (about 2× on warm requests). Moving the container next to the database
  would cut the remaining wait by about 95%.
- **Migrations:** one baseline, `drizzle/0000_baseline.sql`, applied to the live database on
  2026-11-19. **Frozen from now on:** schema changes add new migrations; never edit or
  regenerate the baseline. `0001_drop_duplicate_org_slug_index` merged and applied 2026-11-19 (#3). Team creation now retries on a slug conflict.

## Waiting on the maintainer

- Backups: nightly User Script on the maintainer's server since 2026-11-20 (`pg_dump` 17 of
  the `public` and `drizzle` schemas plus a tarball of `/data`, 14 days kept, on an array
  share apart from appdata). Still to do: an off-site copy and a first restore test.
- Repository settings for the new repo: branch protection on `main` (required `public-ci`
  checks, no force push), private vulnerability reporting, the `ghcr.io` package visibility,
  Dependabot.
- Review the screenshots and the demo on the live site.
- Choice: whether the service worker drops cached kit models on sign-out (shared devices).
- After the next deploy (#12, #13): start a demo once (strict action and hostname checks run
  for the first time against the real widget) and leave a demo once.
- Sibling repository: the upload and export resource limits also apply to the self-hosted
  0.9.x line; back-port them there and cut a patch release (timing and tag are yours).

## Open items

- **Database traffic from printer statuses** (#140, 2026-12-26) [printers]: the supervisor no
  longer queries per status. An unchanged connected printer costs one write per 60 s; job
  passes run on a state or file change and on each whole percent of a live job; the printer
  list shows the newest status from memory (`bus.ts`, `listPublic`). Live since the
  twenty-seventh deploy. Open: compare the database's statement statistics with the
  estimate a day after the deploy; team or account deletion should call `remove` on the
  supervisor (a deleted printer's connection stays open for up to 60 s); a print over 10 %
  within its first 120 s can be taken for a restart (older bug). The sibling keeps its
  per-status queries: its database is a local file.
- **CI** (#69, 2026-12-07) [release-pwa]: `public-ci` runs e2e as four shards
  `e2e-shard (N/4)`, each with its own Postgres service, `tmt_e2e` database and server; the
  job `e2e` is the summary and keeps its name. A `changes` job marks a pull request docs-only
  when every file is under `docs/`, is Markdown directly in `.claude/agents/` or `.github/`,
  is root Markdown or is `LICENSE`; then only Prettier runs and the check names still end in
  success. Every push to `main` runs everything and publishes. Push to green is about 13 to
  15 minutes (33 to 40 before); 431 tests, as unsharded. Open: the docs-only path is unproven
  on GitHub until the first docs pull request; `e2e/shell.spec.ts:75` timed out once in shard
  4 and passed on retry [e2e-playwright]; shard 1 is about 5 minutes longer than the others.
- **Chamber temperature** (#67) [printers]: the Now printing live panel shows it
  (`data-testid="live-chamber"`) for every connection type; Klipper through a link picks one
  chamber thermometer from the object list (`pickChamberObject`) and subscribes to its
  temperature only; a refused subscribe means no chamber. Open: no e2e or screenshot harness
  for the live panel; confirm on the maintainer's printer after the pull.
- **A split part on a build from before `0004`** (#68) [build-state, plates-3mf]: it is
  tracked whole on every plate until "Pieces on this plate…" records the split; "Keep my plates" records pieces when the maker confirms the pieces list in the upload review (#77, b941c02, live since the sixteenth deploy; only for a part not started, with every holding plate matched by the file; the server checks it under the build lock). Open there: a hand-Printed part is not offered; the Help page does not mention it; not tried with a real sliced file. Part rows under a plate show that
  plate's own figure (`partRowGrams`; a shared plate shows the part's share, marked `~`; the
  piece-count share only without a figure). The Files tab heading adds a pieces count on a
  tires-only plate and on a plate holding only a split part. Fixed in #72 (d233726, live since the
  fifteenth deploy): a whole-plate Success log records the pieces it newly ticked (`log:<i>`
  keys in `build_parts.comps`, view `PartState.logTicks`); deleting or failing that log, or
  a hand To print, clears exactly those ticks. Hand ticks, piece-run ticks, other
  still-completing whole logs and rows stored before (no record) are untouched; any write
  of `comps` without `logTicks` ends the record; no backfill.
- **Tire counts and number of prints** (#64; sibling #167, #172) [build-state, printers]:
  the tires are generated pieces ("Copy n of 16") on any plate holding only them
  (`copyPieces` in `builds/view.ts`); the total comes from `copiesTotal`
  (`domain/copies-total.ts`: a seed row's `copies`; an imported row's `copies` times the
  footprint's `runs`, else times the largest `runs` of a template plate holding only that
  part). Old two-run tires plates are read as one run (`legacyRuns`), not rewritten.
  `setPlateRuns` changes a plate's number of prints (minimum: its logged whole-plate
  successes; blockers answer 409). `copiesOnlyPart` is the one test for "this plate is only
  copies"; `copiesBusy` allows one tires print at a time. Counted runs log their share of
  grams (`pieceRunGrams` in `domain/accounting.ts`). Open [printers]: `dismissJob` does not
  take the build lock; `confirmJobRuns` plans from the job row read before the lock (except
  the count path); after a hand confirm wins against the automatic log, the
  `printer.job.done` activity can still say "logged automatically" (wording). Open, other:
  the arranger and `pieceVolumes` read the raw copies (8 on kit-pack installs; the sibling
  is fixing its side); changing the number of prints drifts per-print figures by rounding;
  no e2e way to create a printer job.
- **A part on several plates** (#57, #59, #60; sibling #151, #155, #160, #162)
  [build-state, plates-3mf]: grouped by plate, a part is listed under every plate that
  holds it; each plate records which pieces of the part it carries
  (`build_plates.part_pieces`, migration `0004`; `{}` = the whole part) and is tracked on
  its own; "Keep my plates" gives a matching uploaded plate its own file time and grams; a
  part on several figure-less plates counts once; the Now printing card follows the plate
  its live job is linked to (`BuildView.liveJobPlates`). A solo plate (one part, one run)
  has no heading badge: specs that need one use a plate with two or more parts. A live linked job whose plate holds no Printing part has a
  job-only card (#81, `NowCard.jobOnly`; `e2e/now-job-split-plate.spec.ts` uses a "Not
  connected" printer plus an inserted `printer_jobs` row). Open: a job whose stored parts
  match none of its plate's current parts lists the plate's parts on the job-only card
  (low, same in the sibling); the "Not printing (N)" list names only the first plate of a
  split part; `stats.ts` and the "Not printing" undo toast use the first plate; a job on
  a plate with a split part plus other parts shows no piece list; multi-run and twin
  plates record no pieces (`twin-repair.ts` does not reset `part_pieces`); the arranger's
  name pairing ran against seed footprints only; never run against a real printer.
- **Finished builds** (#82; sibling #190, #192) [build-state, app-shell]: `isFinishedBuild`
  (phase `done`, nothing left to print) is the one definition; `BuildRow.finished`;
  `menuBuilds(db, orgIds)` returns `{ recent, hasBuilds }`, unfinished only, filtered before
  the limit of six; the team page keeps finished builds in a collapsed "Finished (n)" group
  and "All builds" lists them after the active ones. A `done` build with nothing left that
  gets something to print returns to `printing` in the same mutation (`shouldReopen`,
  `reopenFinished`, activity `reopened: true`); never moved to `done` automatically; no
  backfill. Open: `stats.ts` keeps its own finished flag (by hand-off date); `hasBuilds`
  follows `buildRows`' default kind; one unexplained unit-test failure seen once in a cloud
  container (`activity_build_id_builds_id_fk`, 23503, file not captured; if it recurs, run
  the suite into a file and search for 23503).
- **Cloud sessions** [e2e-playwright]: untracked screenshot helper files make `npm run lint`
  fail locally at prettier; run prettier and eslint on tracked files.
- **Piece ticks** (#61) [build-state]: the UI sends one change (`comp: { index, on }`),
  merged on the server by `mergePieceTick`; the whole-map `comps` body stays for old
  clients and can be dropped after enough deploys.
- **Printers** (#58; sibling #150, #139, #154) [printers]: an existing printer can change
  kind from its Edit form (link to link carries only the link); `updatePrinter` runs under
  `quota:printers:<org>` with the row locked; the supervisor drops statuses and events of
  replaced connections. Klipper through a link reads `temperature_sensor chamber` and
  `/server/files/metadata`; `octoeverywhere-klipper` is verified on hardware, OctoPrint is
  the only Experimental option. Open: `printer_jobs` has no "one active job per printer"
  guard (an advisory lock in `processStatus` or a partial unique index); replacing a link
  with one of the same type keeps the old status for one cycle; no e2e seam for live link
  printers; the Edit form's setup steps still end "then Add printer".
- Cloud sessions [e2e-playwright]: the pinned Playwright wants a newer Chromium than the
  container has; agents use an untracked config that only sets `executablePath`.
- **Share a picture** (#41, a999ad6; sibling #99) [design-studio-ui]: Design tab button,
  in-browser PNG/JPEG for the family or social media (square, portrait, tall; text sections
  on portrait and tall). Nothing is uploaded; it also shows in the demo (maintainer,
  2026-11-22: keep it). Open: the share sheet is unchecked on Android; no e2e assertion for
  the compose retry (`share-picture-retry`).
- Sibling repository (self-hosted): carry over by hand when convenient (not security fixes):
  the color picker scroll fix (#5) and compact desktop controls (#9) in `SwatchPicker.svelte`
  with `e2e/picker-scroll.spec.ts`; the export following the chosen layout (#6,
  `threemf-export/index.ts`, `builds/arrange-plan.ts`); the shared text limits (#8,
  `domain/limits.ts` and the `maxlength` attributes); and, when the sibling takes
  adapter-node 6.0.2, the `ORIGIN` handling in `scripts/proxy-origin.mjs` (#4).
- Color picker: the desktop brand-chip row scrolls sideways with no visual hint at its edge;
  a fade would help [design-studio-ui].
- Every link to `/demo` needs `data-sveltekit-reload` (the Turnstile CSP is sent only with the
  `/demo` document); `e2e/way-home.spec.ts` asserts it.
- Demo spares (#24): `DEMO_SPARES` ready-made demos are kept by a background pool
  (`server/demo/spares.ts`), marked by `spare-building-` / `spare-ready-` / `spare-expired-`
  `@demo.invalid` addresses on `isDemo` users (no schema change), claimed under the
  `demo-start` lock, recycled after 4 h. For a minute or two after a deploy the slower
  synchronous path still runs. The e2e server runs with one spare.
- Tests: pools in tests are 3 connections with a 2 s idle timeout and leaked pools are closed
  (#25); a full unit run peaks at about 25 connections (was 96 of CI's 100). CI Postgres
  allows 300. Several full suites at once on one machine still time out creating databases.
- Production connections: one pool, `DATABASE_POOL_MAX` default 10 (3 kept warm). Confirm the
  Supabase pooler's pool size in the dashboard; if it is under 10, set `DATABASE_POOL_MAX=6`.
  Document the guidance in `docs/guides/environment.md` and `hosting.md` [release-pwa].
- Arranger (#28, #30, #31, #34): the source layout (uploaded plates, else the kit layout for
  the bed) is kept; `domain/arrange-source.ts`. Standard palette on a 256 mm bed gives 24
  plates, equal to the kit. A plate with the kit's `perPartRuns` flag (the rims) is one plate
  laid out as one print, with per-print grams and time and a prints counter. A part whose
  filament no longer matches may join a multi-part plate of its role up to 60% utilisation
  (`JOIN_MAX_UTILISATION`), else it gets a new plate; a single-part plate never receives a
  part. Stored arrangements carry `v: 3`; `v: 2` and version-less ones are checked against
  the planner that wrote them and are never rewritten (tested end to end). An arranged build
  that has not started printing is still re-arranged by itself on a colour, variant or
  printer change, now to the kit's layout; typed time and grams follow a renumbered plate
  with the same parts, runs and kind (`manualTimes`, exact match wins). `planArrangement`
  caches plans in process (sha256 of all inputs, 50 entries): a repeat read is 16 to 33 ms,
  a first read 0.3 to 0.8 s. Open: `printer-match.ts` uses the two-print grams for one rims
  print [build-state]; the H2D tires footprint in the kit data (16 segments in one print,
  the data says 8); does "same filament" for a join mean the same role or the same colour
  and material (maintainer); store the author's positions in the kit pack; names of moved
  plates; a "reset to the kit layout" preview; the export takes 12 to 14 s to a drained file
  with the real kit, nearly all mesh and placement-guard work; a spatial prefilter before
  `polygonDistance` in `plate-optimize.ts` would speed up planning.
- Part-level printing: "Print some parts…" (#29) and "Print some pieces…" (#33), ports of
  the sibling's #90 and #93. Piece lists are 0-based indexes into `PartDef.components` in
  `build_parts.printing_comps`, `print_runs.comps`, `printer_jobs.comps` and the pending
  expectation; validated on the view under the build lock (`pieceList`, `assertPiecePlate`,
  `checkPieces`, `lockedComps`). Pieces a Success piece run covers are ticked and locked
  (port of the sibling's fix, 2026-11-21): `loadBuildView` overlays them at read time
  (`tickLoggedPieces`; `loggedPieces`, `pieceTickError`, `keepLoggedTicks` in
  `domain/actions.ts`), `updatePart` refuses an explicit untick with 400, and deleting or
  undoing the run frees them. The two "Print some…" actions are entries in the status menu
  (`StatusBadge` `extras`), not separate buttons; `PartPiecesAction` holds the sheets only.
  Here, unlike the sibling: a link whose chosen pieces no
  longer fit at the lock is refused with 409, and the expectation is cleared only after a
  successful link. Low follow-ups from the security review (shared with the sibling): a
  job's stored list is not trimmed by a hand tick during the print; if a plate becomes
  multi-run while a piece print is on a printer the automatic log falls back to a
  whole-part run; a logged run stores `partSlugs` validated against the build, not the
  plate [build-state]. `migrate.test.ts` simulates "baseline only" by dropping the 0002
  columns and later journal rows: a future migration needs the same treatment there.
- Plate conversion (#37): `convertPlateRuns` updates the original run row for the first
  target part (id, creation time, planned time and a piece run's `comps` survive) and
  inserts rows only for further parts of a multi-part log. Open, low: a log whose part is no
  longer on the plate is still deleted, and a printer job's `run_id` then dangles; the
  UPDATE is scoped by run id only (the runs come from the build's own view).
- Connections: the image sets `KEEP_ALIVE_TIMEOUT=120` and `HEADERS_TIMEOUT=125` so the
  origin outlasts cloudflared's 90 s idle timeout (#32). E2E: GET and HEAD API requests
  retry on ECONNRESET (`e2e/fixtures.ts`); never compare the key order of `state` from the
  build view (sort by slug); two suites from one worktree need different `--output`
  directories.
- Tests: a run works inside one temp root removed at the end (#35; `TMT_TEST_KEEP_TMP=1`
  keeps it). The real-kit tests still write about 450 MB per file while running.
- Teams follow-ups: Better Auth's `/organization/delete` is still enabled and takes no team
  lock (disable it and route deletion through `deleteTeam`); a team joined while the account
  is being deleted isn't locked.
- `member` has no unique index on (organization, user); Better Auth prevents duplicates in
  the app. An additive unique index would need a check for existing duplicates first and the
  maintainer's sign-off (schema).
- Mutations load the full build view inside their transaction, where queries can't overlap
  (about 35 sequential queries per status change). Options: named prepared statements, or a
  lighter view for mutations [build-state, kit-and-startup].
- "Next up" shows the lowest-numbered unprinted plate per build; a reprint plate with a
  higher number waits behind it. Whether reprints should jump ahead is the maintainer's call.
- The closed phone team switcher (a native select) still truncates long team names.

- Supabase performance advisor (informational, fine at launch scale): about 20 foreign keys to `user` without a covering index (add when user
  deletion or those joins get slow).
- README screenshots predate the new visual language, and the Integrations screenshot shows
  LAN options; the screenshot script was removed with the mock LAN printer [release-pwa].
- No e2e seam for link printers: the live-mock printer specs were removed; logic is covered
  by unit tests only [printers, e2e-playwright].
- `printers.host` only holds the placeholders `octoeverywhere` / `manual` now, and the
  `printers.kind` comment in `app.schema.ts` still lists `bambu-lan`; decide whether to drop or rename the column (a new migration now that the
  baseline is frozen) [kit-and-startup, printers].
- Team quotas (members, pending invites, teams per user) run inside Better Auth hooks outside
  our transactions: best-effort under concurrency. Acceptable for launch [app-shell].
- `pendingInvitationCount` loads every pending invitation per page (fine at launch scale).
- Audit unordered selects on composite-key tables for SQLite index-order assumptions.
- 390 px site header: "Try the demo" wraps to two lines [design-studio-ui].
- Privacy page: re-check the printer sentences (OctoEverywhere links only) and that Discord
  is named as a sign-in provider [app-shell].
- Agents in worktrees: a whole-folder `node_modules` symlink breaks `svelte-check`; use
  `npm ci` or per-package symlinks.

## Decisions (do not revisit without the maintainer)

- **Hosting:** one long-running Node container (not serverless: big uploads, SSE, a STEP
  worker), single instance. Live site: the maintainer's Unraid server pulling `:latest`,
  reached only through a Cloudflare Tunnel (`TRUST_CLOUDFLARE=1`). Fly.io and Railway are
  documented alternatives.
- **Database:** Postgres everywhere (Supabase in production, session pooler, `sslmode=require`;
  local Postgres 16 for dev and tests). Uploads on the `/data` volume; S3-style storage is
  not built.
- **Sign-in:** SSO only (Google, GitHub, Discord), verified-email linking only, no trusted
  providers, no passwords, no email sending. Invitations are copyable links.
- **Removed for good:** LAN printers, discovery, custom camera URLs, the SDCP camera-on
  command, Spoolman, the Unraid template, password reset, generic OIDC.
- **Printers:** OctoEverywhere shared links only (Elegoo, Klipper, OctoPrint), read-only,
  strict outbound guard; "not connected" printers for manual logging.
- **Limits:** 10 teams per user, 50 active builds per team, 95 MB per 3MF (a larger sliced
  3MF is slimmed in the browser first: G-code measured on the device, only configs,
  thumbnails and the measurements sent; projects over 4 GB, zip64, cannot be slimmed), 1 GB
  uploads per team; all env-configurable. The e2e server runs with `MAX_3MF_MB=4`. Kit admin and print-geometry import: site admins only.
- **Demo:** anonymous throwaway workspace, server-created `isDemo` user, 24 h, per-IP,
  global and live caps, no uploads, printers, teams, invitations, sharing or export.
- **Gallery:** sharing a design = listing it in the site-wide gallery (no per-design public
  flag); built-in kits only; copies keep provenance; public author name only, never email or
  team; site admins can hide.
- **Analytics and cookies:** cookieless provider by env var (Plausible, Umami, Cloudflare),
  off when unset; the only cookies are the session and the demo session, so a notice, not a
  consent banner.
- **Product:** name stays TMT Build Tracker; groups are "teams"; the tracker leads, the
  design studio and gallery are a bonus; warm workshop visual language, real chair imagery.
- **Self-service account deletion** with typed confirmation; it removes the personal
  workspace and teams the user solely owns.
- **Repository:** hosted edition in its own repository (split 2026-11-19), `main` deployed
  directly, topic branches and pull requests; shared fixes cherry-picked with the sibling.
- Never re-orient parts in 3D; printers are read-only; MakeGood files are CC0 and never in
  git (see `CLAUDE.md` Ground rules).
