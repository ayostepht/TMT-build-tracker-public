import { call, tpl } from './core.ts';
import { uploadFile } from './upload.ts';

// ---- 3D model admin (site admin only) --------------------------------------------

export interface ModelJobInfo {
	id: string;
	status: 'queued' | 'running' | 'done' | 'failed';
	progress: number;
	message: string;
	report: {
		file: string;
		slug: string | null;
		slugs?: string[];
		status: 'ok' | 'missing' | 'failed' | 'skipped' | 'unknown';
		triangles?: number;
		ms?: number;
		error?: string;
		detail?: string;
	}[];
	createdAt: string;
	finishedAt: string | null;
}

export const uploadStepZip = (
	templateId: string,
	file: File,
	onProgress?: (fraction: number) => void
) =>
	uploadFile<{ jobId: string }>(
		`${tpl(templateId)}/model?name=${encodeURIComponent(file.name)}`,
		file,
		'application/zip',
		onProgress
	).then((r) => r.jobId);

export const getModelJob = (templateId: string, jobId: string) =>
	call<{ job: ModelJobInfo }>(
		'GET',
		`${tpl(templateId)}/model/jobs/${encodeURIComponent(jobId)}`
	).then((r) => r.job);

export const savePlacement = (
	templateId: string,
	slug: string,
	patch: { matrix?: number[]; instances?: number[][]; placed?: boolean }
) =>
	call<{ placement: import('#lib/domain/types.ts').PartPlacement }>(
		'PATCH',
		`${tpl(templateId)}/placements/${encodeURIComponent(slug)}`,
		patch
	).then((r) => r.placement);
