# Changelog

Internal deploy history of the live hosted site, append-only, newest first. Public release
notes live in the root `CHANGELOG.md`, not here. Nobody needs to read this to work; current
behaviour is in `docs/architecture.md`, current state in `docs/dev/STATUS.md`. Add one entry
per deploy (2-4 lines: date, image `sha-<short>` and commit, what changed, migration yes/no,
anything to watch). Never put private values here (the domain, server details, Supabase
project).

The deploy history of the self-hosted edition (test copy deploys r1 to r59, before this
repository was split off on 2026-11-19) is in the sibling repository,
[ayostepht/TMT-Build-Tracker](https://github.com/ayostepht/TMT-Build-Tracker)
(`docs/dev/CHANGELOG.md` on its `edge` branch).

## 2026-12

- **Twenty-seventh deploy, 2026-12-26 04:21 UTC.** Image `sha-510fbbe` (= `latest`, `main`
  510fbbe; digest `sha256:36a74a7b…13fb1f8b3`, CI run 51887872750): #140 (a connected
  printer no longer queries the database for every status; one write per printer a minute;
  the printer list shows the newest status from memory). No migration, journal 7 before and
  after. Health, the sign-in page and the demo answer; the 9 real workspaces are identical
  before and after; log clean; the newest last-seen time moves once a minute. Rollback
  `sha-af0f374` without a restore. Not checked yet signed in: live values and camera, stop
  and resume, a running print.
- **Twenty-sixth deploy, between 2026-12-18 and 2026-12-26** (its report did not reach
  these notes; the twenty-seventh deploy's report names it as the image that ran before).
  Image `sha-af0f374` (`main` af0f374; digest `sha256:f3525bb6…0423ee160`, CI run
  50146348946): #137 (a print that ends while its printer was unseen for 10 minutes or more
  reads "End not seen") and #138 (docs). No migration, journal 7.
- **Twenty-fifth deploy, 2026-12-17 17:09 UTC.** Image `sha-f207b02` (= `latest`, `main`
  f207b02; digest `sha256:a3e441fb…6d65ef9`, CI run 49990839796): #135 ("End not seen" for a
  print that ends while monitoring is stopped; "Monitoring stopped" on the build's card for
  a linked print), #134 and #136 (docs). No migration, journal 7 before and after. Health
  and sign-in page answer; the 8 real workspaces are identical before and after; log clean.
  Rollback `sha-73d7769` without a restore. A first attempt at 17:05 restarted the site on
  the old image because image pulls failed on the server (a stale registry login, fixed by
  the maintainer); the second attempt at 17:09 went through. Checked signed in with the
  test account's printer: the "Monitoring stopped" card and resume pass, and a print still
  running at resume carries on as before; "End not seen" is not seen live yet.
- **Twenty-fourth deploy, 2026-12-17 03:49 UTC.** Image `sha-73d7769` (= `latest`, `main`
  73d7769; digest `sha256:1b436215…8aef60`, CI run 49950158613): #128 (dependency updates),
  #129 (small fixes: Members top space, plan weekdays in the device's locale, the Custom
  parts card on a phone, the summary notice in an iOS Home Screen app), #130 (one Printers
  place), #131 (demo refresh), #132 (a printer with monitoring stopped shows nothing live)
  and docs #133. No migration (journal 7 before and after). A `pg_dump` and a tar of
  `/data` were taken just before; health, `/login` and `/demo` answer 200 inside the
  container and from outside; the log is clean. Row counts changed during the update, in
  demo workspaces only: two demo workspaces of that day were recycled and a fresh demo
  (two sample builds, two sample printers) was created, as #131's demo recycling does at
  startup. A scratch restore of the dump taken before the update shows all six real
  workspaces identical (builds, parts, plates, filaments, print runs, assembly, activity).
  Rollback: `sha-c2538d7`, no database restore needed. Signed-in checks by the maintainer
  are open.
- **Twenty-third deploy, 2026-12-15 21:20 UTC.** Image `sha-c2538d7` (= `latest`, `main`
  c2538d7; digest `sha256:81fb8fc9…6d664d24fb`, CI run 49645415403): ports #114 to #125 of
  the sibling's work after its 0.12.1 (filament refusal, phone touch targets and stand-ins;
  option parts set to Not printing; the client API split; builds start with no filament on
  hand and reprints are planned first across a workspace; the two wording and state
  batches; the chair keeps the maker's camera; failed saves and the offline strip; the
  masked invite hint; test tooling) and docs #126. No migration (journal 7 before and
  after). A `pg_dump` and a tar of `/data` were taken just before; health, `/login` and
  `/demo` answer 200 inside the container and from outside; 41 tables with identical row
  counts before and after; the log is clean. Rollback: `sha-a6612b0`, no database restore
  needed. Signed-in checks by the maintainer are open.
- **Twenty-second deploy, 2026-12-15 01:49 UTC.** Image `sha-a6612b0` (= `latest`, `main`
  a6612b0; digest `sha256:136e34c2…ba7f38b4`, CI run 49380712495): ports of the sibling's
  work up to its 0.12.0: #106 (server and planner follow-ups), #107 (stand-in shapes in the
  3D chair), #108 (move plates on the plan by hand, printer preferences, no "Accept plan"),
  #110 (redirect path normalised, invite links encode the id), #111 (the design refresh on
  this site's palette), and docs #109, #112. Migration `0006_plan_manual_pins` (journal
  6 → 7, two nullable columns), after a `pg_dump` and a tar of `/data` (01:05 UTC) and a
  rehearsal on a restored copy (healthy, 6 → 7, `build_plate_plans` 11 rows and 0 pinned
  unchanged with both pin columns NULL, all 41 tables with equal row counts). Live: 7
  migrations, the same counts except one new printer job from normal use, `/api/health`,
  `/login` and `/demo` 200 inside the container and through the tunnel, a clean log.
  Rollback: `sha-c808d08` (runs on the migrated database, no restore). The maintainer said
  go ("You have my permission to go") and checked it signed in the same day: "All passed".
- **Twenty-first deploy, 2026-12-11 17:13 UTC.** Image `sha-c808d08` (= `latest`, `main`
  c808d08; digest `sha256:4bc06949…c779a24c`, CI run 48826573858): #100 (tests), #101 (the
  print planner), #102 (dev dependencies), #103 (Stats cache, shutdown request drain, small UI
  fixes). Migration `0005_print_planner` (journal 5 → 6), after a `pg_dump` and a tar of
  `/data` (17:10 UTC) and a rehearsal on a restored copy (39 → 41 tables, existing row counts
  equal, health ok). Live: 6 migrations, 41 tables, existing row counts equal, `/api/health`,
  `/login` and `/demo` 200 inside the container and through the tunnel, a clean log. Rollback:
  `sha-12a5e00` (the migration is additive). The maintainer said go ("Go") and checked it signed in the
  same day: "Confirmed all hosted tests pass".
- **Twentieth deploy, 2026-12-09 04:54 UTC.** Image `sha-12a5e00` (= `latest`, `main`
  12a5e00; digest `sha256:21b911d7…61b2f5`, CI run 48132233231): #94 (coordinator hooks),
  #95 (one live job per printer), #96 (ports of the sibling's #223, #227, #229), #97 (graceful
  shutdown: `docker stop` 0.2 s, exit 0), #98 (Printed ticks every piece; port of the
  sibling's #234). No migration (journal stays at 5), after a `pg_dump` and a tar of `/data`
  (04:54 UTC). Live: health, `/login` and `/demo` 200 inside the container and through the
  tunnel, 39 tables with equal row counts before and after. Rollback: `sha-4da689c`, no
  database restore. The maintainer said go ("Go live") and checked it signed in the same day: "Confirming my
  checks passed".
- **Nineteenth deploy, 2026-12-08 04:35 UTC.** Image `sha-4da689c` (= `latest`, `main`
  4da689c: #91 at d1b8fee plus docs #92; digest `sha256:458ecf55…e3e1d448`, CI run
  47984250781): #91 (a Klipper camera served by camera-streamer as WebRTC, e.g. the paxx12
  firmware on the Snapmaker U1, is shown through its MJPEG stream; port of the sibling's
  #211). No migration (journal stays at 5), after a `pg_dump` and a tar of `/data` (04:35
  UTC). Live: health, `/login` and `/demo` 200 inside the container and through the tunnel,
  39 tables with equal row counts before and after, a clean log. Rollback: `sha-c0d273b`, no
  database restore. The maintainer said go ("Update") and checked it signed in the same day: "it all passes".
- **Eighteenth deploy, 2026-12-08 03:46 UTC.** Image `sha-c0d273b` (= `latest`, `main`
  c0d273b: #89 at a84310a plus docs #90; digest `sha256:bf52ff9c…bd227986`, CI run
  47976118093): #89 (planner version 4, a port of the sibling's #186: new plans put the 16
  tires on two plates of 8; stored arrangements are never flagged or rewritten). No
  migration (journal stays at 5), after a `pg_dump` and a tar of `/data` (03:45 UTC). Live:
  health, `/login` and `/demo` 200 inside the container and through the tunnel, 39 tables
  with equal row counts before and after, a clean log. Rollback: `sha-bdd09d9`, no database
  restore. The maintainer said go ("Yup"); checked signed in with the nineteenth deploy.
- **Seventeenth deploy, 2026-12-07 21:45 UTC.** Image `sha-bdd09d9` (= `latest`, `main`
  bdd09d9: #82 at a52426a plus docs only; digest `sha256:a2529153…988ac4e29`, CI run
  47913694948): #81 (a running, linked print always has a Now printing card; Help sections
  for split parts, tires and number of prints) and #82 (finished builds step back in the
  lists and return to printing when something is left to print). No migration (journal stays
  at 5), after a `pg_dump` and a tar of `/data` (21:44 UTC). Live: healthy at revision
  bdd09d9, health, `/login` and `/demo` 200, 39 tables with equal row counts before and
  after, a clean log. Rollback: `sha-1aff4b3`, no database restore. The maintainer said go
  and confirmed all five signed-in checks the same day (finished builds in "Finished (n)" and
  out of the Builds menu, a reprint bringing one back, the job-only Now printing card on a
  real linked print, the Help sections).
- **Sixteenth deploy, 2026-12-07 16:59 UTC.** Image `sha-1aff4b3` (= `latest`, `main`
  1aff4b3: #77 at b941c02 plus docs only; digest `sha256:ba9f8f40…eba21b831e`, CI run
  47864540256): "Keep my plates" can record which pieces of a part are on which plate. No
  migration (journal stays at 5), after a `pg_dump` and a tar of `/data` (16:43 UTC). Live:
  healthy at revision 1aff4b3, health, `/login` and `/demo` 200, 39 tables with equal row
  counts before and after, a clean log. Rollback: `sha-d233726`, no database restore. The maintainer said go and confirmed both signed-in checks the same day (the pieces list with "Keep my plates" on a part not started; the sentence on a started part).
- **Fifteenth deploy, 2026-12-07 15:23 UTC.** Image `sha-d233726` (`main` d233726, digest
  `sha256:2868a8cd…f12cca35739`, CI run 47846978921): #72 (deleting or failing a whole-plate
  print log, or a hand To print after one, clears the pieces that log ticked). No migration
  (journal stays at 5), after a `pg_dump` and a tar of `/data`. Live: healthy at revision
  d233726, health, `/login` and `/demo` 200, 39 tables with equal row counts before and
  after, a clean log. Rollback: `sha-b1456b1`, no database restore. The maintainer asked for
  it ("make 72 live"); they confirmed both signed-in checks the same day (a deleted whole-plate log unticks its pieces; a hand tick made before the log stays).
- **Fourteenth deploy, 2026-12-07 14:26 UTC.** Image `sha-b1456b1` (`main` b1456b1, digest
  `sha256:254832a0…b014d96625`): #67 (the Now printing card shows the chamber temperature;
  Klipper chamber sensors under other names are read), #68 (a split part's row shows its
  plate's own grams; the Files tab counts pieces) and #69 (CI only). No migration (journal
  stays at 5), after a `pg_dump` and a tar of `/data`. Live: health ok, `/login` and `/demo`
  200, row counts equal before and after, a clean log. Rollback: `sha-fa6c6b8`, no database
  restore. The maintainer confirmed all three signed-in checks the same day: the chamber temperature on the Now printing card with a print running, the pieces count on the tires plate of the Files tab, and a split part's row showing its plate's grams.
- **Thirteenth deploy, 2026-12-07 03:53 UTC.** Image `sha-fa6c6b8` (= `latest`, `main`
  fa6c6b8, digest `sha256:db5486bb…fa861245`): #57 to #61 and #64 (a part on several
  plates tracked plate by plate, the printer connection type change and Klipper readings,
  the lost piece tick, the tire counts and a plate's number of prints). **Migration
  `0004_plate_part_pieces`**, rehearsed first on a restored copy of the live database
  (journal 4 to 5, every table's row count equal, every plate got `part_pieces = {}`), after
  a `pg_dump` and a tar of `/data`. Live: health ok, `/login` and `/demo` 200, journal at 5,
  a clean log. Rollback: `sha-807bc50`, no database restore needed. Nothing checked signed
  in yet; the maintainer's findings are not in.
- **Twelfth deploy, confirmed 2026-12-01.** Image `latest` with the code of `main` through
  #55 (4fe5c97): plate times after a print template (#52), dependency updates (#48, #53),
  the setup wizard's single-flight step changes and the longer print-geometry answer time
  (#54), and mapping a plate of an uploaded file to a custom part, with the checks on names
  and numbers read from a 3MF (#55). No migration. Maintainer: "Works great on hosted". Not
  recorded: which image tag was pulled, and whether sign-in was checked after the framework
  updates.

## 2026-11

- **Eleventh deploy, confirmed 2026-11-30.** Image `latest` with at least #50 (big sliced 3MF
  files are read in the browser; uploads no longer stall silently) and #51 (the upload
  review preselects "Use these plates"). No migration. The maintainer uploaded their real
  286 MB sliced export: "Worked on hosted!". Their build then showed about 75 h instead of
  322 h, which became #52.
- **Tenth deploy, confirmed 2026-11-29.** Image `latest` with the code of `main` a84c7bf
  (#46: custom parts in the setup wizard and Studio drafts, "Not used in this build" for a
  file's filament, changing a custom part's color, a confirm step when adding a saved part,
  one Edit form per saved part, move and promote decide under the build lock). No migration.
  Maintainer: "deployed and looking great".
- **2026-11-24, ninth deploy.** Image `sha-5f2d54c` (`main` 5f2d54c: #45 custom parts: "Not
  printing", your own parts from a .3mf, saved parts). Migration: `0003_custom_parts`
  applied on start (additive), after the maintainer's backup. The maintainer used custom
  parts on the live site the same day; their feedback became #46.
- **Eighth deploy, confirmed 2026-11-23.** Image `latest` = `sha-26aba73` (`main` 26aba73:
  #38 and #39 color picker fixes, #40 Space Coast 3D and Dancyn 3D Prints in the filament
  catalog, #41 Share a picture). No migration. The maintainer checked on an iPhone: swatch
  taps recolor and save, and Share a picture looks right ("All looks good"). Rollback: the
  image of 28aa7aa. Not checked: the share sheet on Android.
- **Seventh deploy, confirmed 2026-11-22.** Image `latest` with the code of `main` 28aa7aa
  (#27 to #37: leave and delete teams, the kit layout first in the arranger, print some parts
  of a plate and some pieces of a part, keep-alive above the proxy's, logged pieces ticked and
  locked, converted plate logs keep their pieces). Migration: `0002_piece_prints` applied on
  start (additive). Found the same day on a phone: a tapped swatch in the color picker does
  not always recolor or save (fix in progress).
- **2026-11-20, sixth deploy.** Image `sha-828df84` (`main` 828df84: #12 to #26; strict
  Turnstile checks, way back to the home page, signed-out guards, hero wheel fix and link
  previews, first-time journey fixes, faster navigation and build loading, clean shutdown,
  tracking loop on a phone, touch targets, demo start from a ready-made spare). No migration.
  Maintainer: "so much faster now". Watch: demo start in the first minutes after a restart
  (slow path until a spare is ready); `DATABASE_PREPARE=on` not yet tried.
- **2026-11-20, fifth deploy.** Image `sha-2568f4e` (`main` 2568f4e: #4 dependency updates with
  the adapter-node `ORIGIN` fix, #7, #8, #9, #10, #11). No migration. Discord sign-in removed
  from the container env; Cloudflare Web Analytics and Turnstile keys added. First real
  Turnstile run: keys were swapped at first (the secret was served as the site key), secret
  rotated, then the check passed and a demo started. Found: client-side navigation to `/demo`
  kept the previous page's CSP, so the widget did not load (fixed in #13).
- **2026-11-19, fourth deploy.** Image from `main` f55391d (#6: the 3MF export follows the
  chosen MakeGood plate layout when its bed matches the printer; the fresh-arrangement note
  only when it can't). No migration. Maintainer checked an X1 / P1 / A1 export: looks right.
- **2026-11-19, third deploy.** Image from `main` 25a4000 (#5: color picker scrolls as one
  container; hover no longer shifts the swatch list). No migration. Maintainer confirmed the
  picker scrolls smoothly in a short window.
- **2026-11-19, second deploy.** Image from `main` aeab2bc (includes #1 docs, #2 repository
  links and working preview, #3 team slug retry). Migration: `0001_drop_duplicate_org_slug_index`
  applied on start; Supabase advisor confirms the duplicate index is gone. Nothing to watch.
- **2026-11-19, first deploy.** Image `sha-8eb3f1e` (`main` 8eb3f1e) on the maintainer's
  server behind a Cloudflare Tunnel, Supabase Postgres. Empty database: baseline migration,
  Supabase lockdown, seed and kit pack ran on first start; Google sign-in verified. Migration:
  baseline applied (frozen from now on). Watch: the first users' sign-ups and demo use.
