import * as React from 'react';
import { clipSpan, sourceAt, type FilmValue } from '@openfilm/film/page';
import { problemOf, withLines, type Problem } from './draft';

type Clip = FilmValue['tracks'][number]['clips'][number];

interface Shown {
  /** The page's own address, where its fonts and pictures are beside it. */
  address: string;
  clip: Clip;
  /** Where in the clip, s. */
  at: number;
  /** What a page that says no size of its own is laid out at. */
  stage: { w: number; h: number };
  onProblem: (problem: Problem | null) => void;
  /** Its words clicked on: what they say, and how many of the page's before them say the same. */
  onWord: (text: string, nth: number) => void;
  /** Where in its own time the page is, and how long it is, s. */
  onSecond: (second: number, duration: number) => void;
}

/** How long a page may take to set its window.film, ms. */
const START_MS = 6000;

/**
 * The graphic drawn from its text as typed, alone, where the clip is: nothing is saved. A new text comes up behind the
 * picture there is and takes its place once it is drawn, so the picture does not blink as one types, and stays while
 * what is typed does not run yet.
 */
export function DraftPreview({ html, silent, ...shown }: Shown & { html: string; silent: string }) {
  const [loads, setLoads] = React.useState<readonly { n: number; html: string; drawn: boolean }[]>([]);
  React.useEffect(() => {
    setLoads((now) => [...now.filter((l) => l.drawn).slice(-1), { n: (now.at(-1)?.n ?? 0) + 1, html, drawn: false }]);
  }, [html, shown.address]);
  const last = loads.at(-1);
  return loads.map((load) => (
    <Page key={load.n} {...shown} html={load.html} silent={silent} front={load.drawn} latest={load === last}
      onDrawn={() => setLoads((now) => (now.some((l) => l.n === load.n && !l.drawn) ? [{ ...load, drawn: true }, ...now.filter((l) => l.n > load.n)] : now))} />
  ));
}

function Page({ address, clip, at, stage, html, silent, front, latest, onDrawn, onProblem, onWord, onSecond }: Shown & {
  html: string; silent: string; front: boolean; latest: boolean; onDrawn: () => void;
}) {
  const frame = React.useRef<HTMLIFrameElement>(null);
  const [page, setPage] = React.useState<{ w: number; h: number; duration: number } | null>(null);
  const [scale, setScale] = React.useState(0);
  const { w, h } = page ?? stage;
  const src = React.useMemo(() => { const url = new URL(address); url.searchParams.set('film-draft', '1'); return url; }, [address]);
  const post = (message: object) => frame.current?.contentWindow?.postMessage({ source: 'openfilm-studio', ...message }, src.origin);
  const told = React.useRef({ onDrawn, onProblem, onWord, onSecond, latest });
  told.current = { onDrawn, onProblem, onWord, onSecond, latest };

  React.useEffect(() => {
    let timer = 0;
    /* an error of the page's scripts stays said; one of a frame, until a frame is drawn */
    let broken = false;
    const wrong = (problem: Problem) => { window.clearTimeout(timer); if (told.current.latest) told.current.onProblem(problem); };
    const onMessage = (event: MessageEvent) => {
      const said = event.data as Partial<Record<'source' | 'type' | 'width' | 'height' | 'duration' | 'drawn' | 'message' | 'line' | 'file' | 'stack' | 'text' | 'nth', unknown>> | null;
      if (event.source !== frame.current?.contentWindow || event.origin !== src.origin || said?.source !== 'openfilm-film') return;
      if (said.type === 'draft-ready') {
        post({ type: 'draft', html: withLines(html) });
        timer = window.setTimeout(() => wrong({ message: silent, line: null }), START_MS);
      } else if (said.type === 'draft-error') {
        broken = true;
        wrong(problemOf(said));
      } else if (said.type === 'draft-word') {
        if (typeof said.text === 'string') told.current.onWord(said.text, Number(said.nth) || 0);
      } else if (said.type === 'error') {
        if (!broken) wrong(problemOf(said));
      } else if (said.type === 'ready') {
        window.clearTimeout(timer);
        const size = (v: unknown, otherwise: number) => (typeof v === 'number' && v > 0 && Number.isFinite(v) ? v : otherwise);
        setPage({ w: size(said.width, stage.w), h: size(said.height, stage.h), duration: size(said.duration, Infinity) });
      } else if (said.type === 'seek-ready' || (said.type === 'seeked' && said.drawn)) {
        if (!broken && told.current.latest) told.current.onProblem(null);
        told.current.onDrawn();
      }
    };
    window.addEventListener('message', onMessage);
    return () => { window.removeEventListener('message', onMessage); window.clearTimeout(timer); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* the changes made on the picture, as the film draws them over the page */
  const overrides = JSON.stringify(clip.overrides ?? []);
  React.useEffect(() => { if (page) post({ type: 'overrides', list: JSON.parse(overrides) }); }, [page, overrides]); // eslint-disable-line react-hooks/exhaustive-deps
  const second = page ? secondOf(clip, at, page.duration) : null;
  const seq = React.useRef(0);
  React.useEffect(() => { if (second != null) post({ type: 'seek', t: second, seq: ++seq.current }); }, [second, overrides]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { if (second != null) told.current.onSecond(second, page!.duration); }, [second, page]);

  React.useEffect(() => {
    const box = frame.current!.parentElement!;
    const watch = new ResizeObserver(() => setScale(Math.min(box.clientWidth / w, box.clientHeight / h)));
    watch.observe(box);
    return () => watch.disconnect();
  }, [w, h]);

  /* `normal`: a frame of another colour scheme than its page's (Studio's dark one) is painted white under it */
  /* clicked over the page, not in it: the focus stays in Studio, and its keys with it */
  return <>
    <iframe ref={frame} src={src.href} title="graphic" tabIndex={-1} aria-hidden={!front} data-code-page={front ? 'shown' : 'coming'}
    style={{ position: 'absolute', left: '50%', top: '50%', width: w, height: h, border: 0, colorScheme: 'normal', pointerEvents: 'none', opacity: front ? 1 : 0, transform: `translate(-50%, -50%) scale(${scale})` }} />
    {front ? <div style={{ position: 'absolute', inset: 0, cursor: 'pointer' }} data-code-pick="" onClick={(e) => {
      const box = frame.current!.getBoundingClientRect();
      post({ type: 'draft-at', x: (e.clientX - box.left) / scale, y: (e.clientY - box.top) / scale });
    }} /> : null}
  </>;
}

/** The second of its page a clip shows `at` seconds in, as the film's timeline has it. */
function secondOf(clip: Clip, at: number, duration: number): number {
  try { return sourceAt(clipSpan(clip, duration), at, clip, duration); } catch { return at; }
}
