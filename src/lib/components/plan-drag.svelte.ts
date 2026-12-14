/**
 * Print planner, dragging a plate's block: the pointer mechanics shared by the Gantt and the day-by-day
 * layout. The layouts only say what is under the pointer (`resolve`); this decides when a drag starts, keeps
 * it alive and ends it.
 *
 * - The block is read from the element that was pressed (`pointerdown`) and kept as a snapshot (plate,
 *   build, printer). A re-plan that rebuilds the blocks mid-drag, or a neighbour passing under the pointer,
 *   never changes what is being moved.
 * - It starts after DRAG_PX of travel. Before that it is a click.
 * - The pointer is captured on the pressed element when the browser allows it, and window listeners follow
 *   it anyway, so leaving a narrow block (or the window) does not end the drag.
 * - Nothing is sent from here: `ondrop` runs once, on `pointerup`, and only for a target that is not the
 *   place the plate already holds. Escape, `pointercancel` and a release outside every lane drop nothing.
 * - The click that follows a drag is swallowed (`wasDrag`), so the popover does not open.
 */
import type { MoveCheck } from '#lib/domain/plan-move.ts';
import type { TlBlock } from './plan-timeline.ts';

export const DRAG_PX = 6;

export interface DropTarget {
	printerId: string;
	position: number;
	check: MoveCheck;
	noop: boolean;
	text: string;
}

/** What was pressed: copied at `pointerdown`, never looked up again by position. */
export interface Held {
	b: TlBlock;
	plate: number;
	buildId: string | null;
	printerId: string;
}

export interface DragState<O extends DropTarget> {
	held: Held;
	b: TlBlock;
	x: number;
	y: number;
	over: O | null;
}

export function createBlockDrag<O extends DropTarget>(opts: {
	canDrag: () => boolean;
	/** The drop target under the pointer, or null (outside every lane). */
	resolve: (held: Held, cx: number, cy: number) => O | null;
	/** Called once, on release, for a target that moves the plate. */
	ondrop: (held: Held, over: O) => void;
	/** Pointer position while dragging (auto scroll). */
	onmove?: (cx: number, cy: number) => void;
}) {
	let press: { held: Held; id: number; x: number; y: number; el: Element | null } | null = null;
	let drag = $state<DragState<O> | null>(null);
	let swallow = false;
	let prevSelect = '';

	function lock() {
		const root = document.documentElement;
		prevSelect = root.style.userSelect;
		root.style.userSelect = 'none';
		root.style.setProperty('-webkit-user-select', 'none');
		root.style.cursor = 'grabbing';
		window.getSelection()?.removeAllRanges();
	}
	function unlock() {
		const root = document.documentElement;
		root.style.userSelect = prevSelect;
		root.style.removeProperty('-webkit-user-select');
		root.style.cursor = '';
	}

	function down(e: PointerEvent, b: TlBlock) {
		if (!opts.canDrag() || b.kind !== 'plan' || b.plate == null) return;
		if (e.button !== 0 || !e.isPrimary) return;
		// A press that never ended (a lost pointerup) must not leave a second set of listeners behind.
		end();
		const el = e.currentTarget instanceof Element ? e.currentTarget : null;
		press = {
			held: { b, plate: b.plate, buildId: b.row?.buildId ?? null, printerId: b.printerId },
			id: e.pointerId,
			x: e.clientX,
			y: e.clientY,
			el
		};
		try {
			el?.setPointerCapture(e.pointerId);
		} catch {
			// Not every engine allows it; the window listeners below still follow the pointer.
		}
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
		window.addEventListener('pointercancel', cancel);
		window.addEventListener('keydown', key, true);
	}

	function move(e: PointerEvent) {
		if (!press || e.pointerId !== press.id) return;
		if (!drag && Math.hypot(e.clientX - press.x, e.clientY - press.y) < DRAG_PX) return;
		if (!drag) lock();
		opts.onmove?.(e.clientX, e.clientY);
		drag = {
			held: press.held,
			b: press.held.b,
			x: e.clientX,
			y: e.clientY,
			over: opts.resolve(press.held, e.clientX, e.clientY)
		};
	}

	function end() {
		if (!press && !drag) return;
		if (drag) unlock();
		if (press?.el) {
			try {
				press.el.releasePointerCapture(press.id);
			} catch {
				// already released
			}
		}
		window.removeEventListener('pointermove', move);
		window.removeEventListener('pointerup', up);
		window.removeEventListener('pointercancel', cancel);
		window.removeEventListener('keydown', key, true);
		press = null;
		drag = null;
	}

	function swallowNextClick() {
		swallow = true;
		setTimeout(() => (swallow = false), 0);
	}

	function up(e: PointerEvent) {
		if (!press || e.pointerId !== press.id) return;
		const held = press.held;
		const dragged = drag != null;
		const over = dragged ? opts.resolve(held, e.clientX, e.clientY) : null;
		if (dragged) swallowNextClick();
		end();
		if (dragged && over && !over.noop) opts.ondrop(held, over);
	}

	function cancel() {
		if (drag) swallowNextClick();
		end();
	}

	function key(e: KeyboardEvent) {
		if (e.key !== 'Escape' || !drag) return;
		e.preventDefault();
		e.stopPropagation();
		cancel();
	}

	return {
		get drag() {
			return drag;
		},
		down,
		/** True for the click that ends a drag (do not open the popover). */
		get wasDrag() {
			return swallow;
		},
		destroy: end
	};
}
