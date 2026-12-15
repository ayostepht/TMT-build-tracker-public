<script module lang="ts">
	// Settings gear path data, shared with the phone bottom bar (TabBar draws its own block svg).
	export const GEAR_OUTLINE =
		'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z';
	export const GEAR_HUB = 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z';
</script>

<script lang="ts">
	/**
	 * Shared line icons (stroke 1.8, round caps and joins, currentColor, 24 viewBox), the same style
	 * as the tab-bar icons. Decorative (aria-hidden) unless `label` is given, then it is an image.
	 * Close and remove buttons, disclosure chevrons and ticks use these too (no text glyphs as icons).
	 * Usage: <Icon name="nozzle" /> or <Icon name="camera" size={20} label="Camera" />.
	 * No icon library: add a path set here when a new glyph is needed.
	 */
	export type IconName =
		| 'layers'
		| 'clock'
		| 'nozzle'
		| 'bed'
		| 'chamber'
		| 'chevron'
		| 'chevron-left'
		| 'chevron-down'
		| 'chevron-up'
		| 'check'
		| 'more'
		| 'pin'
		| 'camera'
		| 'close'
		| 'reset'
		| 'edit'
		| 'trash'
		| 'settings';

	const PATHS: Record<IconName, string> = {
		layers: '<path d="M12 3 3 8l9 5 9-5-9-5z"/><path d="m3 13 9 5 9-5"/>',
		clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
		nozzle: '<path d="M7 3h10v6l-3 4h-4L7 9z"/><path d="M12 13v3"/><path d="M8 20h8"/>',
		bed: '<path d="M3 17h18"/><path d="M6 21h12"/><path d="M8 13c-1.5-2 1.5-3 0-5M12 13c-1.5-2 1.5-3 0-5M16 13c-1.5-2 1.5-3 0-5"/>',
		chamber:
			'<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 7v6"/><circle cx="12" cy="15.5" r="2"/>',
		chevron: '<path d="m9 6 6 6-6 6"/>',
		'chevron-left': '<path d="m15 6-6 6 6 6"/>',
		'chevron-down': '<path d="m6 9 6 6 6-6"/>',
		'chevron-up': '<path d="m6 15 6-6 6 6"/>',
		check: '<path d="m5 12.5 4.5 4.5L19 7"/>',
		more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
		pin: '<path d="M12 17v5"/><path d="M8 3h8l-1 6 3 4H6l3-4z"/>',
		camera: '<path d="M3 8h4l2-3h6l2 3h4v11H3z"/><circle cx="12" cy="13" r="3.5"/>',
		close: '<path d="M6 6l12 12M18 6 6 18"/>',
		reset: '<path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4v4.5h4.5"/>',
		edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/>',
		trash:
			'<path d="M4 7h16"/><path d="M10 7V4h4v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/>',
		settings: `<path d="${GEAR_OUTLINE}"/><path d="${GEAR_HUB}"/>`
	};

	let { name, size = 16, label }: { name: IconName; size?: number; label?: string } = $props();
</script>

<svg
	class="icon"
	width={size}
	height={size}
	viewBox="0 0 24 24"
	fill="none"
	stroke="currentColor"
	stroke-width="1.8"
	stroke-linecap="round"
	stroke-linejoin="round"
	role={label ? 'img' : undefined}
	aria-label={label}
	aria-hidden={label ? undefined : 'true'}
	focusable="false"
>
	<!-- eslint-disable-next-line svelte/no-at-html-tags -- authored constants above, never user input -->
	{@html PATHS[name]}
</svg>

<style>
	.icon {
		flex: none;
		vertical-align: -0.15em;
	}
</style>
