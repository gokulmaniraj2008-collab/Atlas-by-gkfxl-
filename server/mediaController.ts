import type { Page } from 'playwright-core';
import type { VideoPlaybackState } from '../shared/types.ts';

export const EMPTY_VIDEO_STATE: VideoPlaybackState = {
  hasVideo: false,
  count: 0,
  currentTime: 0,
  duration: 0,
  paused: true,
  ended: false,
  muted: false,
  volume: 1,
  playbackRate: 1,
  readyState: 0,
  videoWidth: 0,
  videoHeight: 0,
  isFullscreen: false,
  autoplayBlocked: false,
  autoplayMessage: null,
  bufferedEnd: 0,
  isYouTube: false,
  src: '',
  textTracks: [],
  qualityLabel: null,
};

export async function getPlaybackState(page: Page): Promise<VideoPlaybackState> {
  try {
    return await page.evaluate(() => {
      const videos = Array.from(document.querySelectorAll('video'));
      const isYouTube = /(^|\.)youtube\.com$|youtu\.be$/i.test(location.hostname);
      if (videos.length === 0) {
        return {
          hasVideo: false,
          count: 0,
          currentTime: 0,
          duration: 0,
          paused: true,
          ended: false,
          muted: false,
          volume: 1,
          playbackRate: 1,
          readyState: 0,
          videoWidth: 0,
          videoHeight: 0,
          isFullscreen: Boolean(document.fullscreenElement),
          autoplayBlocked: false,
          autoplayMessage: null,
          bufferedEnd: 0,
          isYouTube,
          src: '',
          textTracks: [],
          qualityLabel: null,
        };
      }

      // Pick the largest visible video or the first one
      const scored = videos.map((v) => {
        const rect = v.getBoundingClientRect();
        const area = Math.max(0, rect.width) * Math.max(0, rect.height);
        return { v, area: v.paused ? area : area + 1_000_000 };
      });
      scored.sort((a, b) => b.area - a.area);
      const video = scored[0].v;

      let bufferedEnd = 0;
      if (video.buffered && video.buffered.length > 0) {
        bufferedEnd = video.buffered.end(video.buffered.length - 1);
      }

      const textTracks = Array.from(video.textTracks || []).map((t) => ({
        label: t.label || t.language || 'Captions',
        language: t.language || '',
        kind: t.kind || 'subtitles',
        mode: t.mode || 'disabled',
      }));

      let qualityLabel: string | null = null;
      if (video.videoHeight > 0) {
        qualityLabel = `${video.videoHeight}p`;
      }

      const blockedFlag = (window as unknown as { __atlasAutoplayBlocked?: string }).__atlasAutoplayBlocked || null;

      return {
        hasVideo: true,
        count: videos.length,
        currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        paused: Boolean(video.paused),
        ended: Boolean(video.ended),
        muted: Boolean(video.muted),
        volume: Number.isFinite(video.volume) ? video.volume : 1,
        playbackRate: Number.isFinite(video.playbackRate) ? video.playbackRate : 1,
        readyState: video.readyState,
        videoWidth: video.videoWidth || 0,
        videoHeight: video.videoHeight || 0,
        isFullscreen: Boolean(document.fullscreenElement),
        autoplayBlocked: Boolean(blockedFlag),
        autoplayMessage: blockedFlag,
        bufferedEnd,
        isYouTube,
        src: (video.currentSrc || video.src || '').slice(0, 200),
        textTracks,
        qualityLabel,
      };
    });
  } catch {
    return { ...EMPTY_VIDEO_STATE };
  }
}

export type MediaCommand =
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'toggle' }
  | { type: 'seek'; time: number }
  | { type: 'volume'; volume: number }
  | { type: 'mute'; muted?: boolean }
  | { type: 'rate'; rate: number }
  | { type: 'fullscreen'; enter?: boolean }
  | { type: 'captions'; enabled?: boolean };

export async function controlPlayback(
  page: Page,
  command: MediaCommand,
): Promise<{ ok: boolean; message: string; state: VideoPlaybackState }> {
  const outcome = await page.evaluate(async (cmd) => {
    const videos = Array.from(document.querySelectorAll('video'));
    if (videos.length === 0) {
      return { ok: false, message: 'No video element found on the active page.' };
    }
    const video = videos.sort((a, b) => {
      const ar = a.getBoundingClientRect();
      const br = b.getBoundingClientRect();
      return br.width * br.height - ar.width * ar.height;
    })[0];

    const win = window as unknown as { __atlasAutoplayBlocked?: string | null };

    if (cmd.type === 'play' || (cmd.type === 'toggle' && video.paused)) {
      try {
        await video.play();
        win.__atlasAutoplayBlocked = null;
        return { ok: true, message: 'Playback started.' };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/notallowed|gesture|autoplay|interact/i.test(msg)) {
          win.__atlasAutoplayBlocked =
            'Autoplay was blocked by browser policy. Click Play inside the viewport (or unmute after interaction) to start playback.';
          return { ok: false, message: win.__atlasAutoplayBlocked };
        }
        return { ok: false, message: `Could not start playback: ${msg}` };
      }
    }

    if (cmd.type === 'pause' || (cmd.type === 'toggle' && !video.paused)) {
      video.pause();
      return { ok: true, message: 'Playback paused.' };
    }

    if (cmd.type === 'seek') {
      const target = Math.max(0, Number.isFinite(video.duration) && video.duration > 0 ? Math.min(cmd.time, video.duration) : cmd.time);
      video.currentTime = target;
      return { ok: true, message: `Seeked to ${target.toFixed(1)}s.` };
    }

    if (cmd.type === 'volume') {
      video.volume = Math.max(0, Math.min(1, cmd.volume));
      if (video.volume > 0 && video.muted) video.muted = false;
      return { ok: true, message: `Volume set to ${Math.round(video.volume * 100)}%.` };
    }

    if (cmd.type === 'mute') {
      video.muted = typeof cmd.muted === 'boolean' ? cmd.muted : !video.muted;
      return { ok: true, message: video.muted ? 'Audio muted.' : 'Audio unmuted.' };
    }

    if (cmd.type === 'rate') {
      const r = Math.max(0.25, Math.min(2, cmd.rate));
      video.playbackRate = r;
      return { ok: true, message: `Playback speed set to ${r}x.` };
    }

    if (cmd.type === 'captions') {
      const tracks = Array.from(video.textTracks || []);
      if (tracks.length === 0) {
        return { ok: false, message: 'No caption tracks exposed by this video.' };
      }
      const nextMode =
        typeof cmd.enabled === 'boolean'
          ? cmd.enabled
            ? 'showing'
            : 'hidden'
          : tracks[0].mode === 'showing'
            ? 'hidden'
            : 'showing';
      tracks[0].mode = nextMode;
      return { ok: true, message: nextMode === 'showing' ? 'Captions enabled.' : 'Captions hidden.' };
    }

    if (cmd.type === 'fullscreen') {
      try {
        const shouldEnter = typeof cmd.enter === 'boolean' ? cmd.enter : !document.fullscreenElement;
        if (shouldEnter) {
          await (video.requestFullscreen?.() ?? document.documentElement.requestFullscreen?.());
          return { ok: true, message: 'Entered fullscreen mode.' };
        } else if (document.fullscreenElement) {
          await document.exitFullscreen();
          return { ok: true, message: 'Exited fullscreen mode.' };
        }
        return { ok: true, message: 'Fullscreen state updated.' };
      } catch (err) {
        return {
          ok: false,
          message: `Fullscreen requires direct user gesture: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    return { ok: false, message: 'Unsupported media command.' };
  }, command);

  const state = await getPlaybackState(page);
  return { ...outcome, state };
}
