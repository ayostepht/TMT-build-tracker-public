<script lang="ts">
	import { colorOrToken } from '#lib/printers/safe-color.ts';

	let {
		hex,
		tpu = false,
		size = 'sw'
	}: { hex: string; tpu?: boolean; size?: 'sw' | 'mini' } = $props();
</script>

<span class={size} class:tpu style="background-color:{colorOrToken(hex)}" aria-hidden="true"></span>
