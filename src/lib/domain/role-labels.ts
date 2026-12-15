/** Role ids stay lower-case in forms and the database; people read them capitalised. */
const ROLE_LABEL: Record<string, string> = { owner: 'Owner', editor: 'Editor', viewer: 'Viewer' };

export function roleLabel(r: string | null | undefined): string {
	return r ? (ROLE_LABEL[r] ?? r) : '';
}
