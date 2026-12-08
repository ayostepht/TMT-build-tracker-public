/**
 * Moonraker webcams served by camera-streamer (the paxx12 Snapmaker U1 firmware): the webcam
 * list names a WebRTC player page, which is not an image stream, so the sibling `stream.mjpg`
 * is offered instead. Through an OctoEverywhere link, with a stubbed fetch (no real printer).
 */
import { describe, expect, it } from 'vitest';
import { resolveCameraSource } from './camera-source';

const LINK = 'https://shared-testtoken12345678.octoeverywhere.com';

const cam = (over: Record<string, unknown> = {}) => ({
	name: 'case',
	enabled: true,
	service: 'webrtc-camerastreamer',
	stream_url: '/webcam/webrtc',
	snapshot_url: '/webcam/snapshot.jpg',
	target_fps: 15,
	...over
});

async function urlsFor(webcams: unknown[]) {
	const fetchFn = (async () =>
		new Response(JSON.stringify({ result: { webcams } }))) as unknown as typeof fetch;
	return resolveCameraSource(
		{ kind: 'moonraker', cameraEnabled: true, secrets: { shareLink: LINK } },
		{ fetchFn }
	);
}

describe('camera-streamer webcam', () => {
	it('offers the sibling stream.mjpg (bounded fps) before the snapshot, never the player', async () => {
		const src = await urlsFor([cam()]);
		expect(src?.origin).toBe('moonraker');
		expect(src?.shareLink).toBe(true);
		expect(src?.urls).toEqual([`${LINK}/webcam/stream.mjpg?fps=15`, `${LINK}/webcam/snapshot.jpg`]);
	});

	it('caps the fps hint, and omits it without a target_fps', async () => {
		expect((await urlsFor([cam({ target_fps: 60 })]))?.urls[0]).toContain('?fps=15');
		const src = await urlsFor([cam({ target_fps: undefined })]);
		expect(src?.urls[0]).toBe(`${LINK}/webcam/stream.mjpg`);
	});

	it('recognises a /webrtc path without a service, and drops the player query', async () => {
		const src = await urlsFor([cam({ service: undefined, stream_url: '/cam/webrtc?x=1' })]);
		expect(src?.urls[0]).toBe(`${LINK}/cam/stream.mjpg?fps=15`);
	});

	it('drops other non-MJPEG streams and keeps the snapshot', async () => {
		for (const stream_url of ['/webcam/stream.h264', '/hls/index.m3u8']) {
			const src = await urlsFor([cam({ service: 'hlsstream', stream_url })]);
			expect(src?.urls).toEqual([`${LINK}/webcam/snapshot.jpg`]);
		}
		const go = await urlsFor([cam({ service: 'webrtc-go2rtc', stream_url: '/go2rtc/webrtc' })]);
		expect(go?.urls).toEqual([`${LINK}/webcam/snapshot.jpg`]);
	});

	it('a foreign host in the player url yields no derived stream', async () => {
		const src = await urlsFor([cam({ stream_url: 'https://evil.test/webcam/webrtc' })]);
		expect(src?.urls).toEqual([`${LINK}/webcam/snapshot.jpg`]);
	});

	it('plain MJPEG streams are untouched', async () => {
		const src = await urlsFor([
			cam({ service: 'mjpegstreamer', stream_url: '/webcam/?action=stream' })
		]);
		expect(src?.urls).toEqual([`${LINK}/webcam/?action=stream`, `${LINK}/webcam/snapshot.jpg`]);
	});
});
