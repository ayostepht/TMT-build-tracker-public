/**
 * Print planner (Phase 3a): what the planner can know about a printer from the catalog alone.
 * Browser-safe: no Node imports.
 */
import { catalogPrinter } from './catalog.ts';

/** Bed and slots a catalog model brings; null when the printer has no catalog entry. */
export interface PrinterPlannerDefaults {
	bed: { x: number; y: number } | null;
	/** Filament slots: the built-in system's, else 1 (an add-on such as an AMS is not assumed). */
	slots: number;
	/**
	 * Whether the model can print TPU (flexible filament): true for catalog models known to have a
	 * direct-drive extruder, null (unknown: the editor asks, the planner treats it as off) otherwise.
	 * THIS IS A GUESS from the model list below, not a catalog fact; the user can always change it.
	 */
	tpuDefault: boolean | null;
}

/** Brand + model prefixes with a direct-drive extruder (TPU-friendly). Bowden and unknown models stay out. */
const DIRECT_DRIVE: [brand: string, modelPrefix: string][] = [
	['Bambu Lab', ''],
	['Elegoo', 'Centauri'],
	['Prusa', 'MK4'],
	['Prusa', 'MK3'],
	['Prusa', 'XL'],
	['Creality', 'K1'],
	['Creality', 'K2'],
	['Creality', 'Hi'],
	['Creality', 'Ender-3 V3 KE'],
	['Creality', 'Ender-3 V3 SE'],
	['Snapmaker', 'U1'],
	['Anycubic', 'Kobra S1'],
	['Anycubic', 'Kobra 3'],
	['Qidi', ''],
	['Sovol', 'SV07'],
	['Sovol', 'SV08'],
	['Flashforge', 'AD5X'],
	['AnkerMake', 'M5']
];

export function plannerDefaults(catalogId: string | null | undefined): PrinterPlannerDefaults {
	const c = catalogPrinter(catalogId);
	if (!c) return { bed: null, slots: 1, tpuDefault: null };
	const slots = c.mmBuiltIn && c.mm[0] ? c.mm[0].slots : 1;
	const direct = DIRECT_DRIVE.some(([b, m]) => c.brand === b && c.model.startsWith(m));
	return { bed: { x: c.bedX, y: c.bedY }, slots, tpuDefault: direct ? true : null };
}
