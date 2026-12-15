import { call } from './core.ts';

// ---- Shared design gallery

/** List a design you wrote in the shared gallery (every signed-in user can then see and use it). */
export const shareDesign = (id: string) =>
	call('POST', `/api/designs/${encodeURIComponent(id)}/share`);

/** Take a design out of the gallery (the author, or a site admin hiding it). Copies stay. */
export const unshareDesign = (id: string) =>
	call('DELETE', `/api/designs/${encodeURIComponent(id)}/share`);

/** Site admin: let the author share a design again after it was hidden from the gallery. */
export const allowGallerySharing = (id: string) =>
	call('DELETE', `/api/designs/${encodeURIComponent(id)}/gallery-hide`);

/** "Use this design": save a private copy of a gallery design as your own. */
export const copyGalleryDesign = (id: string) =>
	call<{ id: string; slug: string }>('POST', `/api/designs/${encodeURIComponent(id)}/copy`);
