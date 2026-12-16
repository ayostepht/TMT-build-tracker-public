import { resolve } from '$app/paths';

/** One printer of the workspace: its own page (status, settings, jobs). */
export function printerHref(slug: string, id: string): string {
	return resolve('/(app)/teams/[slug]/printers/[id]', { slug, id });
}

/** Add-a-printer page of a workspace. */
export function addPrinterHref(slug: string): string {
	return resolve('/(app)/teams/[slug]/printers/new', { slug });
}

/** Add-a-printer page of the workspace (organization) that owns a build, from the layout's team list. */
export function addPrinterHrefFor(
	teams: { id: string; slug: string }[] | undefined,
	organizationId: string
): string | null {
	const t = teams?.find((x) => x.id === organizationId);
	return t ? addPrinterHref(t.slug) : null;
}

/** Printers page of the workspace (organization) that owns a build, from the layout's team list. */
export function printersHrefFor(
	teams: { id: string; slug: string }[] | undefined,
	organizationId: string
): string | null {
	const t = teams?.find((x) => x.id === organizationId);
	return t ? resolve('/(app)/teams/[slug]/printers', { slug: t.slug }) : null;
}
