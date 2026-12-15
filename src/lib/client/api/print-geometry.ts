import { tpl } from './core.ts';
import { GEOMETRY_IMPORT_ANSWER_MS, uploadFile } from './upload.ts';

// ---- print geometry (site admin, kit page)

export interface PrintGeometryImportResult {
	imported: number;
	report: { file: string; matched: number; unmatched: string[]; warnings: string[]; ms: number }[];
}
export const uploadPrintGeometry = (
	templateId: string,
	file: File,
	onProgress?: (fraction: number) => void
) =>
	uploadFile<PrintGeometryImportResult>(
		`${tpl(templateId)}/print-geometry?name=${encodeURIComponent(file.name)}`,
		file,
		'application/octet-stream',
		onProgress,
		{
			answerMs: GEOMETRY_IMPORT_ANSWER_MS,
			answerMessage:
				'The server has not answered yet. The import may still be finishing on the server: reload the kit page to check before trying again.'
		}
	);
