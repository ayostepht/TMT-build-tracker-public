import { call, tpl } from './core.ts';

// ---- guide import (site admin, kit page)

export interface GuideStatusDto {
	uploaded: number[];
	pages: { page: number; title: string; pdfPage: number | null }[];
}
export const getGuideStatus = (templateId: string) =>
	call<GuideStatusDto>('GET', `${tpl(templateId)}/guide`);
export const guidePageImageUrl = (templateId: string, page: number, version = '') =>
	`${tpl(templateId)}/guide/${page}.webp${version ? `?v=${encodeURIComponent(version)}` : ''}`;
export const uploadedGuidePageUrl = (templateId: string, pdfPage: number, version = '') =>
	`${tpl(templateId)}/guide/pages/${pdfPage}${version ? `?v=${encodeURIComponent(version)}` : ''}`;
export async function uploadGuidePage(templateId: string, pdfPage: number, image: Blob) {
	const res = await fetch(`${tpl(templateId)}/guide/pages/${pdfPage}`, {
		method: 'POST',
		headers: { 'content-type': image.type || 'application/octet-stream' },
		body: image
	});
	let data: { error?: string } = {};
	try {
		data = await res.json();
	} catch {
		/* non-JSON error body */
	}
	if (!res.ok) throw new Error(data.error ?? `Upload failed (${res.status})`);
}
export const saveGuideMapping = (templateId: string, map: Record<number, number | null>) =>
	call<{ changed: number }>('PUT', `${tpl(templateId)}/guide`, { map });
export const clearGuideImages = (templateId: string) => call('DELETE', `${tpl(templateId)}/guide`);
