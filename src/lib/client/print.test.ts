import { describe, expect, it } from 'vitest';
import { printUnavailable, type PrintEnv } from './print.ts';

const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
const base: PrintEnv = {
	userAgent: iphone,
	platform: 'iPhone',
	maxTouchPoints: 5,
	displayModeStandalone: false
};

describe('printUnavailable', () => {
	it('is true in an iPhone Home Screen app', () => {
		expect(printUnavailable({ ...base, standalone: true })).toBe(true);
		expect(printUnavailable({ ...base, displayModeStandalone: true })).toBe(true);
	});
	it('is false in Safari on iPhone', () => {
		expect(printUnavailable({ ...base, standalone: false })).toBe(false);
	});
	it('is true on an iPad that reports a Mac', () => {
		const ipad = {
			...base,
			userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
			platform: 'MacIntel',
			maxTouchPoints: 5,
			standalone: true
		};
		expect(printUnavailable(ipad)).toBe(true);
	});
	it('is false for an installed app on Android or desktop', () => {
		const android = {
			userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/120',
			platform: 'Linux armv8l',
			maxTouchPoints: 5,
			displayModeStandalone: true
		};
		expect(printUnavailable(android)).toBe(false);
		expect(
			printUnavailable({
				userAgent: 'Mozilla/5.0 (Macintosh)',
				platform: 'MacIntel',
				maxTouchPoints: 0,
				displayModeStandalone: true
			})
		).toBe(false);
	});
});
