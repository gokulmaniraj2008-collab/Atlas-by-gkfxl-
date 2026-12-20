import React, { useEffect, useRef, useState } from 'react';
import { Play, X } from 'lucide-react';
import { youtubeVideoId } from '../lib/youtubeUrl.ts';

type Player = { playVideo(): void; destroy(): void };
type PlayerEvent = { target: Player; data?: number };
type YouTubeAPI = {
  Player: new (element: HTMLElement, options: {
    videoId: string;
    width: string;
    height: string;
    playerVars: Record<string, string | number>;
    events: { onReady: (event: PlayerEvent) => void; onError: (event: PlayerEvent) => void };
  }) => Player;
};
type YouTubeWindow = Window & {
  YT?: YouTubeAPI;
  onYouTubeIframeAPIReady?: () => void;
};

let apiPromise: Promise<YouTubeAPI> | null = null;
function loadYouTube(): Promise<YouTubeAPI> {
  const win = window as YouTubeWindow;
  if (win.YT?.Player) return Promise.resolve(win.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    const previous = win.onYouTubeIframeAPIReady;
    const script = document.createElement('script');
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      apiPromise = null;
      reject(new Error('The YouTube player could not load. Check your connection or content blockers.'));
    };
    const timer = window.setTimeout(fail, 15000);
    win.onYouTubeIframeAPIReady = () => {
      clearTimeout(timer);
      previous?.();
      if (win.YT?.Player) resolve(win.YT);
      else fail();
    };
    script.src = 'https://www.youtube.com/iframe_api';
    script.onerror = fail;
    document.head.appendChild(script);
  });
  return apiPromise;
}

const SONGS = ['5NV6Rdv1a3I', 'dQw4w9WgXcQ', 'JGwWNGJdvx8', 'kJQP7kiw5Fk'];

function EmbeddedPlayer({ id }: { id: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let disposed = false;
    let player: Player | undefined;
    const container = host.current;
    if (!container) return;
    const mount = document.createElement('div');
    container.replaceChildren(mount);
    loadYouTube().then((api) => {
      if (disposed) return;
      player = new api.Player(mount, {
        videoId: id,
        width: '100%',
        height: '100%',
        playerVars: { origin: window.location.origin, playsinline: 1, controls: 1 },
        events: {
          onReady: (event) => { if (!disposed) event.target.playVideo(); },
          onError: (event) => {
            if (!disposed) setError('YouTube could not play this video' + (event.data ? ' (error ' + event.data + ')' : '') + '. Try another video or open it on YouTube.');
          },
        },
      });
    }).catch((err: Error) => { if (!disposed) setError(err.message); });
    return () => {
      disposed = true;
      player?.destroy();
      container.replaceChildren();
    };
  }, [id]);
  return (
    <div>
      <div className="aspect-video w-full overflow-hidden rounded-xl bg-black">
        <div ref={host} className="h-full w-full" />
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-amber-500">{error}</p>}
      <a className="mt-2 inline-block text-xs text-blue-500 underline" href={'https://www.youtube.com/watch?v=' + id} target="_blank" rel="noreferrer">Open on YouTube</a>
    </div>
  );
}

export function YouTubePlayer({ initialUrl, onClose }: { initialUrl: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [input, setInput] = useState(initialUrl);
  const [id, setId] = useState<string | null>(() => youtubeVideoId(initialUrl));
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  function play(value: string) {
    const next = youtubeVideoId(value);
    if (!next) {
      setError('Enter a valid YouTube video link or 11-character video ID.');
      return;
    }
    setError('');
    setId(next);
    setRevision((n) => n + 1);
  }
  function randomSong() {
    const choices = SONGS.filter((song) => song !== id);
    const next = choices[Math.floor(Math.random() * choices.length)];
    setInput('https://www.youtube.com/watch?v=' + next);
    play(next);
  }
  return (
    <dialog ref={dialog} onCancel={(event) => { event.preventDefault(); onClose(); }}
      aria-labelledby="youtube-player-title"
      className="fixed inset-0 m-auto max-h-[90vh] w-[min(720px,94vw)] overflow-auto rounded-2xl border border-slate-700 bg-[#14171d] p-4 text-slate-100 shadow-2xl backdrop:bg-black/65 sm:p-5">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 id="youtube-player-title" className="text-lg font-semibold">YouTube player</h2>
        <button type="button" onClick={onClose} aria-label="Close YouTube player" className="rounded-lg p-2 hover:bg-slate-700"><X className="h-5 w-5" /></button>
      </div>
      <p className="mb-3 text-sm text-slate-400">Playback runs in your browser on this device.</p>
      <form className="mb-3 flex gap-2" onSubmit={(event) => { event.preventDefault(); play(input); }}>
        <input value={input} onChange={(event) => setInput(event.target.value)}
          aria-label="YouTube video URL or ID" placeholder="Paste a YouTube link"
          className="min-w-0 flex-1 rounded-lg border border-slate-600 bg-[#0c0e12] px-3 py-2 text-sm focus:outline-blue-500" />
        <button type="submit" className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold hover:bg-blue-700"><Play className="h-4 w-4" /> Play</button>
      </form>
      <button type="button" onClick={randomSong} className="mb-4 rounded-lg border border-slate-600 px-3 py-1.5 text-sm hover:bg-slate-700">Random song</button>
      {error && <p role="alert" className="mb-3 text-sm text-amber-400">{error}</p>}
      {id && <EmbeddedPlayer key={id + ':' + revision} id={id} />}
    </dialog>
  );
}
