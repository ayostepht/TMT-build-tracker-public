/**
 * Shared contract for a build as the UI and the domain logic see it.
 *
 * The server assembles a `BuildView` from the database (template + build rows);
 * pure functions in `src/lib/domain/` compute progress, filament and time from
 * it and decide how actions change part state; the UI renders it. Keep this
 * file free of DB, Svelte and Node imports. Dates are ISO strings so the view
 * serializes cleanly from server load functions.
 */

export const PART_STATUSES = ['To print', 'Printing', 'Printed', 'Reprint'] as const;
export type PartStatus = (typeof PART_STATUSES)[number];

export const RUN_RESULTS = ['Success', 'Failed', 'Partial'] as const;
export type RunResult = (typeof RUN_RESULTS)[number];

export const BUILD_PHASES = [
	'design',
	'plates',
	'printing',
	'assembly',
	'handoff',
	'done'
] as const;
export type BuildPhase = (typeof BUILD_PHASES)[number];

export type TeamRole = 'owner' | 'editor' | 'viewer';

/** One "added a spool" entry on a filament slot, as the view shows it. */
export interface SpoolAddView {
	id: string;
	kg: number;
	/** ms since the epoch */
	at: number;
	userId: string | null;
	userName: string | null;
	note?: string;
}

/** A filament slot in this build: a template role with the build's chosen filament. */
export interface FilamentRole {
	key: string; // template role key: primary | accent | soft | tire | …
	name: string; // e.g. "Overture Blue"
	material: string; // e.g. "PETG", "TPU 95A"
	hex: string;
	tpu: boolean;
	spools: number; // starting spools (kg, 1 kg each): the stock the maker entered; new builds start at 0
	/** Spools added after the start, oldest first; total stock = `spools` + their kg (`stockKg`). */
	spoolAdds?: SpoolAddView[];
	/** The kit's suggested spool count for this slot (a suggestion only; starting `spools` is 0). Design-only colors: 1. */
	recommendedSpools: number;
	/** "Not on hand": none of this filament available right now (planner skips prints that need it). */
	notOnHand: boolean;
	/** 'YYYY-MM-DD' (workspace local date) when it is back, or null. Planner reads it at local midnight. */
	backOn: string | null;
	/** True for the template's own slots (primary, accent, soft, tire, …): they can be recoloured but never removed. */
	kit: boolean;
}

export interface PartComponent {
	name: string;
	file?: string;
	settings: string;
}

/** Static definition of a part (from the template) with this build's color role applied. */
export interface PartDef {
	slug: string;
	name: string;
	section: string;
	role: string; // FilamentRole.key: design snapshot's partRoles[slug] ?? template defaultRole
	defaultRole: string; // FilamentRole.key the template gives this part (what a palette reset returns it to)
	locked: boolean; // "Lock part color": a palette apply leaves this part on its current filament (builds.design.lockedParts)
	bomGrams: number | null;
	qty: number | null;
	walls: number | null;
	infill: string;
	supports: string;
	brim: string | null;
	sourceFile: string;
	notes: string[];
	components: PartComponent[];
	/** Set when `components` are generated copies of one piece ("Copy 3 of 16", the tires): any number of them can be printed at once. */
	copies?: number;
	allowedMaterials: string[];
	symmetryGroup: string | null;
	variantGroup: string | null; // VariantGroup.key when this part belongs to a variant option
	variantOption: string | null; // VariantOption.key
	guideRefs: { page: number; text: string }[];
	sort: number;
	/** Set on a part of a custom piece (section 'Custom', bomGrams null, qty 1); absent on kit parts. */
	custom?: { pieceId: string };
}

/** Mutable per-build progress for one part. */
export interface PartState {
	slug: string;
	status: PartStatus;
	startedAt: string | null; // ISO; set while Printing once the start time is known
	printedOn: string | null; // YYYY-MM-DD
	runEstSeconds: number | null; // slicer time for the current run, while Printing
	comps: Record<string, boolean>; // component index → checked
	/**
	 * Pieces a whole-plate Success log newly ticked (they were not ticked before it); deleting that log
	 * or setting the part back to To print clears exactly these. Absent = no record (old rows, hand
	 * ticks): nothing is cleared. Stored inside `build_parts.comps`, see `log-ticks.ts`. A patch that
	 * sets `comps` without `logTicks` ends the record.
	 */
	logTicks?: number[];
	/**
	 * Piece indexes (into `PartDef.components`) that are on the printer right now ("Print some
	 * pieces…"); the part is Printing. Null/absent = not a piece-level print (a whole-part print, or
	 * nothing on the printer).
	 */
	printingComps?: number[] | null;
	assigneeUserId: string | null;
	/** Grams the maker typed for the whole part, all copies (the top of the part's grams order). Null/absent = none entered. */
	manualGrams?: number | null;
	updatedAt: string; // ISO
}

/** A plate in this build. `perPartRuns`: each part on the plate is its own unit printed `runs` times (e.g. two rim colors). */
export interface Plate {
	number: number;
	name: string;
	estSeconds: number | null; // per run
	runs: number;
	runNote: string | null;
	perPartRuns: boolean;
	parts: string[]; // part slugs
	slicerGrams: number | null; // per run, whole plate (when !perPartRuns)
	slicerByPart: Record<string, number>; // per run, per part (when perPartRuns)
	/**
	 * Where `slicerGrams` / `slicerByPart` came from: typed by hand ('user'), a sliced file ('file'), a
	 * printer job ('printer'). 'slice' (no slicer value): the plate's `filamentGrams` come from the
	 * build's own slice (print template), not a file of this plate. Null/absent = no value or unknown.
	 * Older rows without a stored source are inferred by `loadBuildView`.
	 */
	gramsSource?: 'user' | 'file' | 'printer' | 'slice' | null;
	thumbnailPath: string | null; // served via GET /api/builds/[id]/plates/[number]/thumbnail when set
	filamentGrams: Record<string, number>; // grams per run by filament role key, from a sliced 3MF; {} when unknown
	source: string; // 'template' | 'layout:<key>' | 'upload:<uploadId>' | 'arranged' | 'custom:<pieceId>'
	/** Where `estSeconds` comes from: the slicer (uploaded plates as-is), the build's print template ("from your slice", per-part data learned from a sliced file), MakeGood's profile, or our estimate from MakeGood's X/P/A times. Absent/null = unknown. */
	estSource?: 'manual' | 'slicer' | 'learned' | 'profile' | 'estimate' | null;
	/** Only when a manual time is set: the time and source it overrides (the file's or the estimate). */
	baseEstSeconds?: number | null;
	baseEstSource?: 'slicer' | 'learned' | 'profile' | 'estimate' | null;
	/** The estimate includes a gram-based guess for a part that is on no MakeGood plate. */
	estRough?: boolean;
	/** Part slug -> the piece indexes of that part printed on THIS plate (see domain/plate-pieces.ts). Absent slug = the whole part. */
	partPieces?: Record<string, number[]>;
	/** Only on a plate of copies of one part that is stored as several runs: that stored count. The view reads the plate as one run (`runs` 1) and old whole-plate logs as piece runs of copies / this many (`readLegacyRuns`). */
	legacyRuns?: number;
	/** The printer this plate is planned for (a label, not a command); null/absent = unplanned. A workspace printer id. */
	plannedPrinterId?: string | null;
	/** Where the live plan puts this plate in its printer's queue (0 = next); absent without a plan. What "Next up" reads. */
	plannedRank?: number | null;
	/** Phase 3: the planner may not move this assignment. */
	plannedPinned?: boolean;
	/** Manual move: order among the plates pinned by hand on `plannedPrinterId` (smaller prints first); absent on a plain pin. */
	plannedPinPos?: number | null;
	/** Manual move: the plan unit this plate prints after (`PlanUnit.key` of a unit of `buildId`); absent = next. */
	plannedPinAfter?: { buildId: string; unitKey: string } | null;
	/** Phase 2: this plate's time and grams as sliced for a given printer, by workspace printer id (own-workspace printers only). */
	printerFigures?: Record<string, PlatePrinterFigure>;
}

/** What one printer needs for one run of a plate (a slice for that printer, or typed). Null = unknown. */
export interface PlatePrinterFigure {
	estSeconds: number | null;
	grams: number | null;
	/** Grams per run by role key. */
	filamentGrams: Record<string, number>;
	/** 'file' = read from an upload for that printer, 'user' = typed. */
	source: 'file' | 'user';
	fileName: string | null;
}

/** Where a grams figure comes from. 'slice' = learned from the build's own slice (print template). */
export type GramsSource = 'user' | 'file' | 'slice' | 'bom' | 'none';

/** Result of `partGrams` / `plateGrams` (domain/accounting.ts). */
export interface GramsInfo {
	/** Grams for one print of the plate (or of the part's share of a plate run); 0 when unknown. */
	perRun: number;
	/** Grams for all runs / all copies; 0 when unknown. */
	total: number;
	source: GramsSource;
	/** An estimate rather than a typed or sliced number: BOM based, or a total that misses parts. */
	approx: boolean;
	/** Slugs of parts with no weight at all (the total leaves them out). */
	unknown: string[];
}

/**
 * One logged print. Attach to a plate (`plateNumber`), optionally narrowed to one
 * part (`partSlug`, used for perPartRuns plates) or a subset (`partSlugs`).
 * A run with only `partSlug` and no plate is a per-part log entry.
 */
export interface PrintRun {
	id: string;
	plateNumber: number | null;
	partSlug: string | null;
	partSlugs: string[] | null;
	/**
	 * Piece indexes (into the part's `components`) a piece-level run covered ("Print some pieces…").
	 * Only with `partSlug`; the run is a subset run (Success ticks exactly these pieces, Failed ticks
	 * none) and never counts as one of a plate's runs. Null/absent = a whole part or plate run.
	 */
	comps?: number[] | null;
	/** Set (never stored) on an old whole-plate log read as a piece run of one share of a copies plate that used to print this many times (`readLegacyRuns`). */
	legacyOf?: number;
	date: string; // YYYY-MM-DD
	result: RunResult;
	grams: number | null;
	hours: number | null;
	/** The run's own planned time (seconds) when it was logged (the parts' run time); pace compares against it before the plate's time. */
	estSeconds?: number | null;
	printer: string | null;
	userId: string | null;
	userName: string | null;
	note: string;
	/** When the run was logged (ms since the epoch), from `print_runs.created_at`; null/absent when unknown. */
	createdAt?: number | null;
}

/** Input for logging a run (what the UI sends; server adds id/user). */
export type PrintRunInput = Omit<PrintRun, 'id' | 'userId' | 'userName' | 'createdAt'>;

export interface ActivityItem {
	id: string;
	userId: string | null;
	userName: string | null;
	kind: string; // e.g. 'part.status', 'run.add', 'run.delete', 'plate.slicer', 'filament.spools', 'build.update', 'printing.start', 'printing.stop'
	payload: Record<string, unknown>;
	at: string; // ISO
}

export interface GuidePage {
	page: number;
	title: string;
	sort: number;
	hasImage: boolean; // true once a site admin imported the guide and mapped this page to an image
}

export interface HardwareItem {
	name: string;
	qty: number | null;
	note: string | null;
}

/** 'build' = a tracked build; 'draft' = a Studio sandbox (design, plates and export; no tracking). */
export type BuildKind = 'build' | 'draft';

export interface BuildSummary {
	kind: BuildKind;
	id: string;
	organizationId: string;
	name: string;
	recipient: string | null;
	hospital: string | null;
	phase: BuildPhase;
	deliveryDate: string | null;
	createdAt: string;
	templateId: string;
	templateName: string;
	templateVersion: string;
	globalSettings: string;
	sections: string[];
	/** Setup wizard step (1 to 5) the build is on; null = setup finished or never started. */
	setupStep: number | null;
	/** The build uses a workspace-owned copy of the kit ("Upload your own files"), not the built-in one. */
	templateOwned: boolean;
}

/**
 * Variants: a template may offer alternative parts for one function (e.g. seat:
 * cushions OR foaming bucket seat). Each build chooses one option per group.
 * Parts belonging to an option that is not chosen are excluded from
 * `BuildView.parts`, `state`, `plates[].parts` (plates left empty are dropped)
 * and all accounting. Parts with no variant group are always active.
 */
export interface VariantOption {
	key: string; // e.g. 'cushions', 'bucket-seat'
	name: string;
	description: string;
	parts: string[]; // part slugs used by this option
}

export interface VariantGroup {
	key: string; // e.g. 'seat', 'rear-caster', 'footrest', 'rim'
	name: string;
	defaultOption: string;
	options: VariantOption[];
}

/**
 * Where a part sits in the template's assembled 3D model. Placement data
 * (numbers only) may live in the seed; the model geometry never does: it is
 * built per install from uploaded STEP files and served from the /data volume.
 */
export interface PartPlacement {
	slug: string;
	/** Column-major 4x4 matrix (three.js `Matrix4.fromArray` order), mm, y up. Identity when the STEP is already in the assembly frame. */
	matrix: number[];
	/** Extra instances (e.g. the mirrored right-hand copy, 4 rim halves, 16 tire segments), each a column-major 4x4 matrix. */
	instances: number[][];
	/** False when the part has no usable placement yet; the Design tab lists it below the 3D view instead. */
	placed: boolean;
}

export interface TemplateModelInfo {
	/** URL of the GLB served by the app (e.g. `/api/templates/<id>/model.glb?v=<hash>`); one node per part named by slug, hardware nodes named `hw:<name>`. */
	url: string;
	/** Optional second GLB with neutral hardware (casters, bolts, bearings), nodes named `hw:<name>`, already in the assembly frame; uploaded by a site admin (built offline with scripts/step-to-glb.mjs). */
	hardwareUrl: string | null;
	version: string; // hash or timestamp, for cache busting
	placements: PartPlacement[];
	/** Slugs present as nodes in the GLB. */
	slugs: string[];
}

export interface StartedInfo {
	started: boolean;
	/** Logged print runs. */
	runs: number;
	/** Active parts with status Printed. */
	printed: number;
	/** Active parts that are not "To print" (Printing, Printed or Reprint). */
	notToPrint: number;
	/** Active parts with status Printing, plus parts on a live job. */
	printingParts: number;
	/** Plate numbers that are printing right now (a Printing part sits on it, or a live job names it), ascending. */
	printingPlates: number[];
	/** Live linked printer jobs. */
	liveJobs: number;
	/** Active parts in the build (for "22 of 64"). */
	totalParts: number;
}

export interface BuildView {
	build: BuildSummary;
	role: TeamRole;
	canEdit: boolean; // owner or editor
	filaments: FilamentRole[];
	parts: PartDef[]; // active parts only (variant choices applied), sorted by `sort`
	state: Record<string, PartState>; // by part slug; every active part has an entry
	variantGroups: VariantGroup[]; // all groups with all options, for the chooser
	variantChoices: Record<string, string>; // group key → chosen option key (every group present)
	allParts: PartDef[]; // every template part incl. inactive variant options (Design tab, 3D view)
	model: TemplateModelInfo | null; // null until a site admin imports the 3D model
	plates: Plate[]; // sorted by number
	runs: PrintRun[]; // oldest first
	guidePages: GuidePage[];
	hardware: HardwareItem[];
	activity: ActivityItem[]; // newest first, at most 50
	members: { userId: string; name: string; role: TeamRole }[];
	/** Printer chosen for plate planning; null until the user picks one. */
	printer: BuildPrinter | null;
	/**
	 * Bed preset of the build's built-in MakeGood layout (set only while `printer` is null and a
	 * tuned layout is chosen). Counts as the chosen bed for the wizard and the export; never
	 * used to arrange.
	 */
	layoutPrinter?: BuildPrinter | null;
	/** Assembly checklist: the steps that apply to this build's variant choices, plus its progress. */
	assembly: BuildAssembly;
	/** Photos of the build (progress, finished chair, handoff), oldest first. Files via `/api/builds/[id]/photos/[photoId]`. */
	photos: BuildPhoto[];
	/** Handoff record; null until someone saves the Handoff form. */
	handoff: HandoffRecord | null;
	/** What the build learned about each part from a sliced file (the "print template"), by slug, mapped to the parts' current roles. */
	partProfiles?: Record<string, PartProfileInfo>;
	/** Summary of the print template; null/absent when nothing was learned. */
	printTemplate?: PrintTemplateInfo | null;
	/** Whether the build has started printing (see `buildStarted`); `started.started` is false for drafts. */
	started: StartedInfo;
	/**
	 * Live (printing / paused) printer jobs linked to the build: the plate each names and its part slugs.
	 * Lets "Now printing" show a split part on the plate that is actually running. Absent in fixtures.
	 */
	liveJobPlates?: { plate: number | null; slugs: string[] }[];
	/** Parts the maker marked "Not printing" (restorable), kit parts first. Not in `parts`, `state` or any total. */
	skipped: SkippedPart[];
	/** Custom parts and plates uploaded to this build; their parts are in `parts` (section 'Custom'), never in `allParts`. */
	customPieces: CustomPiece[];
	/** The build workspace's printers (manual ones too), for the planned-printer chip, filter and sheet; absent in fixtures. */
	planPrinters?: PlanPrinter[];
}

/** A workspace printer as the plan sees it (no host, no secrets). */
export interface PlanPrinter {
	id: string;
	name: string;
	catalogId: string | null;
	manual: boolean;
}

/** A part marked "Not printing": kept out of progress, filament and time until it is brought back. */
export interface SkippedPart {
	slug: string;
	name: string;
	role: string;
	/** The status it comes back with (never recomputed from runs). */
	status: PartStatus;
	/** The plate it sits on (the stored plate row), null when on no plate. */
	plateNumber: number | null;
	plateName: string | null;
	/** Every plate the part sits on, ascending (a part split over plates is on several); [] when on none. */
	plates: { number: number; name: string | null }[];
	custom: boolean;
}

/** A non-standard accessory or beta replacement a maker uploaded as a 3MF. */
export interface CustomPiece {
	id: string;
	name: string;
	fileName: string | null;
	/** The file carried slicer data (time and grams). */
	sliced: boolean;
	/** Kit part slugs this piece replaces (the UI offers to bring back those still skipped). */
	replaces: string[];
	/** Slugs of its parts (`custom-<hex>`). */
	parts: string[];
	/** Numbers of its plates (`build_plates.source = 'custom:<id>'`). */
	plates: number[];
	libraryId: string | null;
	/**
	 * Each part's color(s) for a color select: the roles its plate's file weighs (with grams per print), or the
	 * part's own role (grams null) when the file has none. Role keys are the build's filaments.
	 */
	colors: { slug: string; name: string; roles: { role: string; grams: number | null }[] }[];
	/** No runs on its parts or plates and nothing Printing or live: it can be removed. */
	removable: boolean;
}

/** Per-part data learned from a sliced file, as it applies to the build's current colors. */
export interface PartProfileInfo {
	/** Seconds to print one copy of the part. */
	secondsPerCopy: number | null;
	/** Grams per copy by CURRENT role. */
	gramsByRole: Record<string, number>;
	method: 'exact' | 'volume-split';
	/** The part was recolored since learning: its grams moved to the new role, the time did not. */
	remapped: boolean;
	/** Role the part had when it was learned. */
	learnedRole: string | null;
	/** Copies of the part the file printed (its multiplier when the kit gives no quantity). */
	copies: number | null;
	/** 'upload:<id>' | 'printer' | 'manual' */
	source: string;
}

export interface PrintTemplateInfo {
	source: string;
	fileName: string | null;
	/** Sliced plates in the file. */
	plates: number | null;
	printer: string | null;
	learnedAt: string; // ISO
	/** 'mixed': some parts were measured per object, others shared by volume. */
	method: 'exact' | 'volume-split' | 'mixed';
	/** Parts with learned data. */
	parts: number;
	/** Parts whose grams moved to a new role since learning. */
	remapped: number;
}

/** One assembly step for a build (template step, filtered by variant choices; `parts` only lists active parts). */
export interface AssemblyStep {
	key: string; // '<section>.<name>'; never contains ':'
	section: string; // display name derived from the key prefix
	title: string;
	description: string;
	guidePage: number | null;
	parts: string[]; // active part slugs
	hardware: { name: string; qty?: number }[];
	checks: { key: string; text: string }[];
	safety: boolean; // the final safety-check step (its checks feed the handoff)
}

/** Progress on one item: a step (`<step>`), a check (`<step>:check:<key>`) or a hardware tick (`<step>:hw:<name>`). */
export interface AssemblyItem {
	done: boolean;
	note: string;
	doneBy: string | null; // user id
	doneByName: string | null;
	doneAt: string | null; // ISO
}

export interface BuildAssembly {
	steps: AssemblyStep[]; // in kit order
	items: Record<string, AssemblyItem>; // by item key; missing = untouched
}

export const PHOTO_KINDS = ['progress', 'finished', 'handoff'] as const;
export type PhotoKind = (typeof PHOTO_KINDS)[number];

export interface BuildPhoto {
	id: string;
	kind: PhotoKind;
	caption: string;
	width: number | null;
	height: number | null;
	createdBy: string | null;
	createdByName: string | null;
	createdAt: string; // ISO
}

/** The handoff form. `contact` is team-only: it never appears on the printable summary. */
export interface HandoffRecord {
	recipientName: string | null;
	organization: string | null;
	contact: string | null;
	handedOffOn: string | null; // YYYY-MM-DD
	location: string | null;
	notes: string;
	safetyChecked: boolean;
	updatedBy: string | null;
	updatedAt: string | null;
}

/** A change to one part's state produced by a domain action; the server persists it. */
export type PartPatch = { slug: string } & Partial<Omit<PartState, 'slug' | 'updatedAt'>> & {
		/** Not printing (`build_parts.skipped`). Only the skip action sets it; status and runs stay as they are. */
		skipped?: boolean;
	};

/**
 * The printer a build is planned for (set in New build, Settings or the Files tab).
 * `catalogId` points into `src/lib/printers/catalog.ts` (null = custom printer).
 * The plate arranger (`arrange.ts`) uses bed, margin, spacing and `mmSlots`.
 * All lengths in mm.
 */
/** A rectangle of the bed that parts must keep clear of (filament cutter, purge area). Bed mm, origin front-left, y toward the back. */
export interface KeepOut {
	x: number;
	y: number;
	w: number;
	d: number;
	label: string;
}

export interface BuildPrinter {
	catalogId: string | null;
	name: string;
	bedX: number;
	bedY: number;
	bedZ: number;
	/** Filaments one plate may use (1 = single filament, 4 = CANVAS / AMS, ...). */
	mmSlots: number;
	nozzle: number;
	/** Keep-out border around the bed edge. Default 5. */
	margin: number;
	/** Gap between parts on a plate. Default 8. */
	spacing: number;
	/** Areas of the bed parts must stay out of (from the catalog or added by hand). */
	keepOut?: KeepOut[];
}
