/**
 * Synthetic G-code and zip helpers for tests (no slicer output, no personal data): a plate's G-code
 * with Klipper-style object markers that `GcodeObjectScanner` understands, and a zip rewriter that
 * adds entries with a chosen method. Depends on fflate only, so the e2e suite can import it too.
 */
import { unzipSync, zipSync, type Zippable } from 'fflate';

export interface SyntheticGcode {
	/** Object names as the slicer writes them (the `_id_N_copy_M` tail is added here). */
	objects: string[];
	layers?: number;
	/** Moves per object per layer. */
	moves?: number;
	/** Tool (0-based) per object; default 0. */
	tools?: number[];
}

export function syntheticGcode(o: SyntheticGcode): string {
	const layers = o.layers ?? 20;
	const moves = o.moves ?? 10;
	const out: string[] = ['; synthetic test G-code', 'M83', 'G1 X0 Y0 Z0.2 F6000'];
	const perLayerSeconds = o.objects.length * moves * 0.1;
	const totalMin = Math.ceil((layers * perLayerSeconds) / 60);
	for (let l = 0; l < layers; l++) {
		const left = Math.max(0, totalMin - Math.floor(((l + 1) * perLayerSeconds) / 60));
		out.push(`M73 P${Math.round((100 * (l + 1)) / layers)} R${left}`);
		o.objects.forEach((name, i) => {
			const tag = `${name}_id_${i}_copy_0`;
			out.push(`T${o.tools?.[i] ?? 0}`, `EXCLUDE_OBJECT_START NAME=${tag}`);
			for (let m = 0; m < moves; m++)
				out.push(
					`G1 X${(m * 10) % 200} Y${(l * 7 + i * 13) % 200} E${(0.5 + (m % 3) / 10).toFixed(2)} F6000`
				);
			out.push(`EXCLUDE_OBJECT_END NAME=${tag}`);
		});
	}
	out.push('; filament used [mm] = 1.00', '; filament used [g] = 0.01');
	return out.join('\n');
}

/** The same zip with more entries; `level: 0` stores them. */
export function withEntries(
	zip: Uint8Array,
	add: Record<string, { data: Uint8Array; level?: 0 | 1 | 6 }>
): Uint8Array {
	const files: Zippable = { ...unzipSync(zip) };
	for (const [name, { data, level }] of Object.entries(add))
		files[name] = [data, { level: level ?? 6 }];
	return zipSync(files);
}
