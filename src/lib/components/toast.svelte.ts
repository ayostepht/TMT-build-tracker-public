/**
 * Tiny toast store. Lives outside any one page so a toast survives the card that caused it
 * disappearing. One toast at a time: a new one replaces the one on screen, so toasts never stack over
 * the controls (the replaced toast's Undo is gone with it, which is what a newer action implies).
 */
export interface ToastItem {
	id: number;
	text: string;
	/** 'error': a failure the maker must see (styled as bad, announced, stays long). */
	kind?: 'error';
	/**
	 * Optional action button (e.g. Undo). `run` may return `false` (or a failure sentence) when the
	 * action did not save: the toast then stays and says so instead of dismissing.
	 */
	action?: { label: string; run: () => Promise<boolean | string | void> | boolean | string | void };
}

/** How long a failure toast stays (ms) unless dismissed. */
export const ERROR_TOAST_MS = 30000;

class Toasts {
	items = $state<ToastItem[]>([]);
	#n = 0;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#timerId = 0;

	/** `ms` defaults to 8 s, or 12 s when the toast carries an action (Undo needs time to be found with a thumb). */
	push(
		text: string,
		action?: ToastItem['action'],
		ms = action ? 12000 : 8000,
		kind?: ToastItem['kind']
	): number {
		const id = ++this.#n;
		this.items = [{ id, text, action, kind }];
		this.#arm(id, ms);
		return id;
	}
	/** A failure toast that stays until dismissed (or 30 s). The same sentence is shown once. */
	error(text: string, ms = ERROR_TOAST_MS): number {
		const same = this.items.find((t) => t.kind === 'error' && t.text === text && !t.action);
		if (same) {
			this.#arm(same.id, ms);
			return same.id;
		}
		return this.push(text, undefined, ms, 'error');
	}
	/** Turn an existing toast into a failure message that stays (a failed Undo keeps its button). */
	fail(id: number, text: string, ms = ERROR_TOAST_MS) {
		if (!this.items.some((t) => t.id === id)) return;
		this.items = this.items.map((t) => (t.id === id ? { ...t, text, kind: 'error' } : t));
		this.#arm(id, ms);
	}
	dismiss(id: number) {
		if (this.#timerId === id) clearTimeout(this.#timer);
		this.items = this.items.filter((t) => t.id !== id);
	}
	/** One toast is on screen at a time, so one timer: arming replaces the previous one. */
	#arm(id: number, ms: number) {
		clearTimeout(this.#timer);
		this.#timerId = id;
		this.#timer = setTimeout(() => this.dismiss(id), ms);
	}
}

export const toasts = new Toasts();
