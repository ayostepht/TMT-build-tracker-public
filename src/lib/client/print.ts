/**
 * `window.print()` does nothing in an iPhone or iPad Home Screen web app (standalone mode), while
 * it works in Safari. Detect that case so the page can say what to do instead of a dead button.
 */
export interface PrintEnv {
	userAgent: string;
	platform: string;
	maxTouchPoints: number;
	/** `navigator.standalone`: true only in an iOS Home Screen app. */
	standalone?: boolean;
	/** `matchMedia('(display-mode: standalone)').matches` */
	displayModeStandalone: boolean;
}

export function isIos(env: Pick<PrintEnv, 'userAgent' | 'platform' | 'maxTouchPoints'>): boolean {
	if (/iPhone|iPad|iPod/.test(env.userAgent)) return true;
	// iPadOS reports a Mac.
	return env.platform === 'MacIntel' && env.maxTouchPoints > 1;
}

export function printUnavailable(env: PrintEnv): boolean {
	return isIos(env) && (env.standalone === true || env.displayModeStandalone);
}

export function readPrintEnv(): PrintEnv {
	const n = navigator as Navigator & { standalone?: boolean };
	return {
		userAgent: n.userAgent,
		platform: n.platform,
		maxTouchPoints: n.maxTouchPoints,
		standalone: n.standalone,
		displayModeStandalone: window.matchMedia?.('(display-mode: standalone)').matches ?? false
	};
}
