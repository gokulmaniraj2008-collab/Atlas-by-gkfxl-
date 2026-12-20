import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Captions,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { TabInfo, VideoPlaybackState } from '../../shared/types.ts';

interface BrowserViewportProps {
  tab: TabInfo;
  latestFrame: { tabId: string; data: string; metadata?: { deviceWidth?: number; deviceHeight?: number } } | null;
  videoState: VideoPlaybackState | null;
  onPointer: (event: Record<string, unknown>) => void;
  onKey: (event: Record<string, unknown>) => void;
  onReload: () => void;
  onMediaCommand: (command: Record<string, unknown>) => void;
  connected: boolean;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const BrowserViewport: React.FC<BrowserViewportProps> = ({
  tab,
  latestFrame,
  videoState,
  onPointer,
  onKey,
  onReload,
  onMediaCommand,
  connected,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [hasFrame, setHasFrame] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const [localFullscreen, setLocalFullscreen] = useState(false);

  // Reset frame indicator when switching tabs
  useEffect(() => {
    setHasFrame(false);
  }, [tab.id]);

  // Draw incoming CDP screencast JPEG frames onto real interactive canvas
  useEffect(() => {
    if (!latestFrame || latestFrame.tabId !== tab.id || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = new Image();
    img.onload = () => {
      const targetW = tab.viewport.width;
      const targetH = tab.viewport.height;
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.drawImage(img, 0, 0, targetW, targetH);
      setHasFrame(true);
    };
    img.src = `data:image/jpeg;base64,${latestFrame.data}`;
  }, [latestFrame, tab.id, tab.viewport.width, tab.viewport.height]);

  useEffect(() => {
    const onFsChange = () => setLocalFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toViewportCoords = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = tab.viewport.width / Math.max(1, rect.width);
    const scaleY = tab.viewport.height / Math.max(1, rect.height);
    return {
      x: (clientX - rect.left) * scaleX,
      y: (clientY - rect.top) * scaleY,
    };
  };

  const buttonFromMouse = (b: number): 'left' | 'middle' | 'right' => {
    if (b === 1) return 'middle';
    if (b === 2) return 'right';
    return 'left';
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.currentTarget.focus();
    setIsFocused(true);
    const { x, y } = toViewportCoords(e.clientX, e.clientY);
    onPointer({
      type: 'mousePressed',
      x,
      y,
      button: buttonFromMouse(e.button),
      clickCount: e.detail || 1,
    });
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const { x, y } = toViewportCoords(e.clientX, e.clientY);
    onPointer({
      type: 'mouseReleased',
      x,
      y,
      button: buttonFromMouse(e.button),
      clickCount: e.detail || 1,
    });
  };

  const lastMoveRef = useRef(0);
  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const now = performance.now();
    if (now - lastMoveRef.current < 32) return;
    lastMoveRef.current = now;
    const { x, y } = toViewportCoords(e.clientX, e.clientY);
    onPointer({ type: 'mouseMoved', x, y, button: 'none' });
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const { x, y } = toViewportCoords(e.clientX, e.clientY);
    onPointer({
      type: 'mouseWheel',
      x,
      y,
      deltaX: e.deltaX,
      deltaY: e.deltaY,
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (!isFocused) return;
    // Allow browser-level refresh/address shortcuts to propagate
    if ((e.metaKey || e.ctrlKey) && (e.key.toLowerCase() === 'l' || e.key.toLowerCase() === 't')) {
      return;
    }
    e.preventDefault();
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      onKey({ type: 'insertText', text: e.key });
      return;
    }
    onKey({ type: 'keyDown', key: e.key });
  };

  const handleKeyUp = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (!isFocused) return;
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) return;
    onKey({ type: 'keyUp', key: e.key });
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLCanvasElement>) => {
    const text = e.clipboardData.getData('text');
    if (text) {
      e.preventDefault();
      onKey({ type: 'insertText', text });
    }
  };

  const toggleContainerFullscreen = async () => {
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
    } else {
      await containerRef.current?.requestFullscreen().catch(() => {});
      onMediaCommand({ type: 'fullscreen', enter: true });
    }
  };

  const isFramedMobile = tab.viewport.preset === 'mobile' || tab.viewport.preset === 'tablet';
  const showMediaBar = Boolean(videoState && videoState.hasVideo);

  return (
    <div
      ref={containerRef}
      className="relative flex h-full w-full flex-col bg-slate-200/70 dark:bg-[#080a0d]"
    >
      {/* Main live Chromium viewport area */}
      <div className={`relative flex flex-1 items-center justify-center overflow-hidden ${isFramedMobile ? 'p-3 sm:p-5' : ''}`}>
        <div
          className={`relative flex items-center justify-center overflow-hidden bg-white dark:bg-[#11141a] ${
            isFramedMobile
              ? 'h-full max-h-full rounded-2xl border border-slate-300 shadow-xl dark:border-slate-700'
              : 'h-full w-full'
          }`}
          style={
            isFramedMobile
              ? { aspectRatio: `${tab.viewport.width} / ${tab.viewport.height}` }
              : undefined
          }
        >
          <canvas
            ref={canvasRef}
            width={tab.viewport.width}
            height={tab.viewport.height}
            tabIndex={0}
            aria-label={`Live Chromium viewport for ${tab.title}`}
            onMouseDown={handleMouseDown}
            onMouseUp={handleMouseUp}
            onMouseMove={handleMouseMove}
            onWheel={handleWheel}
            onKeyDown={handleKeyDown}
            onKeyUp={handleKeyUp}
            onPaste={handlePaste}
            onFocus={() => setIsFocused(true)}
            onBlur={() => setIsFocused(false)}
            onContextMenu={(e) => e.preventDefault()}
            className="h-full w-full cursor-default object-contain outline-none"
          />

          {/* Waiting for initial screencast frame */}
          {!hasFrame && !tab.error && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-50/90 dark:bg-[#0c0e12]/90">
              <Loader2 className="h-6 w-6 animate-spin text-blue-600 dark:text-blue-400" />
              <div className="text-sm font-medium text-slate-700 dark:text-slate-200">
                {connected ? 'Rendering live Chromium viewport…' : 'Connecting to Chromium engine…'}
              </div>
              <div className="max-w-md truncate px-6 font-mono text-xs text-slate-400">
                {tab.url}
              </div>
            </div>
          )}

          {/* Error / crash recovery overlay */}
          {tab.error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-slate-50/95 p-6 text-center dark:bg-[#0c0e12]/95">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-rose-500/10 text-rose-600 dark:text-rose-400">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Page could not finish loading
                </h3>
                <p className="max-w-md text-xs text-slate-500 dark:text-slate-400">{tab.error}</p>
              </div>
              <button
                type="button"
                onClick={onReload}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-700"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Reload Page
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Real Video Playback Control Strip — shown only when active page has a <video> element */}
      {showMediaBar && videoState && (
        <div className="flex flex-col border-t border-slate-200 bg-white dark:border-slate-800 dark:bg-[#12151c]">
          {videoState.autoplayBlocked && videoState.autoplayMessage && (
            <div className="flex items-center gap-2 border-b border-amber-500/20 bg-amber-500/10 px-4 py-1.5 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{videoState.autoplayMessage}</span>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3 px-3 py-2 sm:px-4">
            <button
              type="button"
              onClick={() => onMediaCommand({ type: 'toggle' })}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white transition-colors hover:bg-blue-700"
              title={videoState.paused ? 'Play video' : 'Pause video'}
            >
              {videoState.paused ? <Play className="h-4 w-4 ml-0.5" /> : <Pause className="h-4 w-4" />}
            </button>

            <div className="flex min-w-[140px] flex-1 items-center gap-2">
              <span className="w-10 text-right font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                {formatTime(videoState.currentTime)}
              </span>
              <input
                type="range"
                min={0}
                max={Math.max(1, videoState.duration || 1)}
                step={0.5}
                value={Math.min(videoState.currentTime, videoState.duration || 1)}
                onChange={(e) => onMediaCommand({ type: 'seek', time: Number(e.target.value) })}
                aria-label="Seek video timeline"
                className="h-1.5 flex-1 cursor-pointer accent-blue-600"
              />
              <span className="w-10 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                {formatTime(videoState.duration)}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onMediaCommand({ type: 'mute' })}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                title={videoState.muted ? 'Unmute' : 'Mute'}
              >
                {videoState.muted || videoState.volume === 0 ? (
                  <VolumeX className="h-4 w-4" />
                ) : (
                  <Volume2 className="h-4 w-4" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={videoState.muted ? 0 : videoState.volume}
                onChange={(e) => onMediaCommand({ type: 'volume', volume: Number(e.target.value) })}
                aria-label="Video volume"
                className="hidden h-1.5 w-16 cursor-pointer accent-blue-600 sm:block"
              />

              <select
                value={videoState.playbackRate}
                onChange={(e) => onMediaCommand({ type: 'rate', rate: Number(e.target.value) })}
                aria-label="Playback speed"
                className="rounded-md border border-slate-200 bg-transparent px-1.5 py-1 font-mono text-[11px] text-slate-700 tabular-nums dark:border-slate-700 dark:text-slate-300"
              >
                {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
                  <option key={r} value={r} className="bg-white dark:bg-slate-900">
                    {r}x
                  </option>
                ))}
              </select>

              {videoState.textTracks.length > 0 && (
                <button
                  type="button"
                  onClick={() => onMediaCommand({ type: 'captions' })}
                  className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
                    videoState.textTracks.some((t) => t.mode === 'showing')
                      ? 'bg-blue-600/15 text-blue-600 dark:text-blue-400'
                      : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                  title="Toggle captions"
                >
                  <Captions className="h-4 w-4" />
                </button>
              )}

              {videoState.qualityLabel && (
                <span className="hidden font-mono text-[11px] text-slate-500 tabular-nums md:inline dark:text-slate-400">
                  {videoState.qualityLabel}
                </span>
              )}

              <button
                type="button"
                onClick={toggleContainerFullscreen}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                title={localFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              >
                {localFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
