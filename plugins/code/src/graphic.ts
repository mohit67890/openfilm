/**
 * The graphic of a clip, as the timeline's rows, the inspector's list and a picked part's times share it: its file, what
 * is on it when (scan.ts), its seconds as the timeline's, and the number of its code a coming or going hangs on.
 */
import * as React from 'react';
import { clipSpan, filmSecondOf, sourceAt } from '@openfilm/film/page';
import { useProject } from 'openfilm/studio/react';
import type { CutClip, CutState, cut } from 'openfilm/workbench/cut';
import { pathOf } from './draft';
import type { OpenFile } from './open-file';
import { alongWith, follows, later, likely, numbersOf, renamed, unitsOf, type Side, type Written } from './parts';
import { scan, type Part, type Scan } from './scan';

export interface Graphic {
  file: OpenFile;
  /** The file as the film shows it. */
  html: string;
  /** What is on it when; the one before, while a change is looked through. */
  scan: Scan;
  fps: number;
  /** Its track is locked: seen, not changed. */
  locked: boolean;
  /** A second of the page on the timeline, ms, and back. */
  toMs: (second: number) => number;
  toSecond: (ms: number) => number;
  /** The page with other text looked at again, from a second to another. */
  look: (html: string, from: number, to: number, signal: AbortSignal) => Promise<Scan>;
}

/* the last few looked through: a change undone is known already */
const KEPT = 8;
const scans = new Map<string, Promise<Scan>>();
function keptScan(key: string, make: () => Promise<Scan>): Promise<Scan> {
  const known = scans.get(key) ?? make();
  scans.delete(key);
  scans.set(key, known);
  known.catch(() => { if (scans.get(key) === known) scans.delete(key); });
  if (scans.size > KEPT) scans.delete(scans.keys().next().value!);
  return known;
}

/** `onLost`: told whether its last look through failed. */
export function useGraphic(now: CutState, clip: CutClip, onLost?: (lost: boolean) => void): Graphic | null {
  const { projectId, fps, playing, film } = now, path = pathOf(clip.src), folder = useProject(projectId)?.film;
  const [file, setFile] = React.useState<OpenFile | null>(null);
  const [, changed] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    let gone = false, stop = () => {};
    setFile(null);
    void import('./open-file').then((m) => m.openFile(projectId, path)).then((opened) => {
      if (gone) return;
      stop = opened.follow(changed);
      setFile(opened);
    }, () => null);
    return () => { gone = true; stop(); };
  }, [projectId, path]);

  const address = folder ? new URL(path, new URL(folder, window.location.href)).href : null;
  const stage = film?.stage ?? { w: 1920, h: 1080 }, { w, h } = stage;
  const length = (clip.endMs - clip.startMs) / 1000, html = file?.saved ?? null;
  const [seen, setSeen] = React.useState<{ scan: Scan; of: string } | null>(null);
  React.useEffect(() => {
    /* (it would hold the picture back while the film plays) */
    if (html === null || !address || playing) return undefined;
    let gone = false;
    onLost?.(false);
    void keptScan([address, fps, w, h, html].join('\0'), () => scan(address, html, { w, h }, { fps, length })).then((found) => { if (!gone) setSeen({ scan: found, of: address }); }, () => { if (!gone) onLost?.(true); });
    return () => { gone = true; };
  }, [address, html, fps, w, h, playing]); // eslint-disable-line react-hooks/exhaustive-deps

  const track = film?.tracks.find((one) => one.clips.some((c) => c.id === clip.id)), own = track?.clips.find((c) => c.id === clip.id), locked = Boolean(track?.locked);
  /* the same one until what it says changes: an end dragged is held until it is another */
  const said = JSON.stringify(own?.overrides ?? []);
  const found = React.useMemo(() => (seen ? { ...seen.scan, parts: renamed(seen.scan.parts, JSON.parse(said)) } : null), [seen, said]);
  return React.useMemo(() => {
    if (!file || html === null || !address || !own || !found || seen?.of !== address) return null;
    const { duration } = found;
    let span: ReturnType<typeof clipSpan>;
    try { span = clipSpan(own, duration); } catch { return null; }
    return {
      file, html, fps, locked, scan: found,
      toMs: (second) => clip.startMs + filmSecondOf(span, second, Boolean(own.reverse)) * 1000,
      toSecond: (ms) => sourceAt(span, (ms - clip.startMs) / 1000, own, duration),
      look: (text, from, to, signal) => scan(address, text, { w, h }, { fps, from, to, length: duration }, signal),
    };
  }, [file, html, address, own, locked, seen, found, clip.startMs, fps, w, h]);
}

/** What a coming or going hangs on: numbers of the file (their places among them), and what else goes with it. */
export interface Hang { which: number[]; text: string; of: number; along: string[] }

/** How much later a number is said to be, to see what goes with it, s. */
const TRIED = .5;
/** How far a graphic's clock may run from its page's, s (a part of it moved along as a whole). */
const LATE = 12;
/* what was found, for a file as it was; and for a part of it as it is now: likely still so after a change */
const hangs = new Map<string, Hang | null>(), before = new Map<string, number[]>(), lates = new Map<string, number>();
const textOf = (numbers: readonly Written[], which: readonly number[]) => which.map((i) => numbers[i]?.text).join();

/** The number that `side` of a part's run hangs on, found by moving the likely ones; null: none alone (its script works it out). */
export async function hangOf(g: Graphic, part: Part, run: number, side: Side, signal: AbortSignal): Promise<Hang | null> {
  const at = part.runs[run]![side === 'from' ? 0 : 1], place = [g.file.path, part.loc, run, side].join('\0'), key = `${place}\0${g.html}`;
  const known = hangs.get(key);
  if (known !== undefined) return known;
  const numbers = numbersOf(g.html), units = unitsOf(g.html, numbers), late = lates.get(g.file.path), value = (unit: number[]) => Number(numbers[unit[0]!]!.text);
  /* later, or earlier where the graphic ends before that is seen */
  const by = at + 2 * TRIED > g.scan.duration ? -TRIED : TRIED;
  const stretch = [Math.max(0, at - 1.5), at + 2.5] as const, halfway = Math.round((at + by / 2) * g.fps) / g.fps;
  /* one frame, halfway through what it would be moved by, tells whether one of these moves it */
  const moves = async (some: readonly number[][]) => (await g.look(later(g.html, some.flat(), by), halfway, halfway, signal).then((s) => s.parts.some((p) => p.loc === part.loc), () => null)) === ((side === 'to') === by > 0);
  const hangOn = async (unit: number[]): Promise<Hang | null> => {
    const after = await g.look(later(g.html, unit, by), ...stretch, signal).catch(() => null);
    return after && follows(after.parts, part.loc, side, at, by)
      ? { which: unit, text: textOf(numbers, unit), of: numbers.length, along: [...new Set(alongWith(g.scan.parts, after.parts, part.loc, by, stretch))] } : null;
  };
  const among = async (all: readonly number[][]): Promise<Hang | null> => {
    for (const unit of all) {
      if (signal.aborted) return null;
      const found = await moves([unit]) ? await hangOn(unit) : null;
      if (found) return found;
    }
    return null;
  };
  const last = before.get(place), same = last && units.find((unit) => unit.join() === last.join());
  let found = same ? await hangOn(same) : null;
  found ??= await among(likely(units, numbers, at));
  if (!found && late !== undefined) found = await among(likely(units, numbers, at, late));
  if (!found && late === undefined) {
    /* none near: the numbers further on, the graphic's clock may run late from here */
    const on = units.filter((unit) => numbers[unit[0]!]!.text.includes('.') && value(unit) > at && value(unit) < at + LATE).sort((a, b) => value(a) - value(b));
    if (on.length && await moves(on)) found = await among(on);
    if (found && !signal.aborted) lates.set(g.file.path, value(found.which) - at);
  }
  if (signal.aborted) return null;
  if (hangs.size > 400) hangs.clear();
  hangs.set(key, found);
  if (found) before.set(place, found.which);
  return found;
}

/** What both ends of a part's run hang on; undefined while it is looked for (not while the film plays: it would hold the picture back). */
export function useHangs(g: Graphic | null, part: Part | undefined, run: number, playing: boolean): Partial<Record<Side, Hang | null>> {
  const [found, setFound] = React.useState<{ key: string; hangs: Partial<Record<Side, Hang | null>> }>({ key: '', hangs: {} });
  const key = g && part ? [g.html, part.loc, run].join('\0') : '';
  React.useEffect(() => {
    if (!g || !part || playing) return undefined;
    const stop = new AbortController();
    void (async () => {
      const hangs: Partial<Record<Side, Hang | null>> = {};
      for (const side of ['from', 'to'] as const) {
        const [from, to] = part.runs[run]!;
        /* there from its first frame, or to its last: nothing brings it, or takes it away */
        const hang = side === 'from' ? from <= 0 : to >= g.scan.duration - .05;
        hangs[side] = hang ? null : await hangOf(g, part, run, side, stop.signal);
        if (stop.signal.aborted) return;
        setFound({ key, hangs: { ...hangs } });
      }
    })();
    return () => stop.abort();
  }, [key, g?.scan, playing]); // eslint-disable-line react-hooks/exhaustive-deps
  return found.key === key ? found.hangs : {};
}

/** Whether code typed in the file waits to be saved: until then its numbers are not the ones on the film. */
export const waits = (g: Graphic): boolean => g.file.unsaved && !g.file.saving;

/** A coming or going made `by` seconds later: its number, in the file as it is by now. */
export const shift = (editor: typeof cut, g: Graphic, hang: Hang, by: number): Promise<void> => g.file.change(editor, (html) => {
  const numbers = numbersOf(html);
  return numbers.length === hang.of && textOf(numbers, hang.which) === hang.text ? later(html, hang.which, by) : null;
});

/** The playhead to where a part is, unless it is there. */
export function goTo(editor: typeof cut, g: Graphic, clip: CutClip, part: Part, run: number, timeMs: number): void {
  const [from, to] = part.runs[run]!.map(g.toMs) as [number, number];
  if (timeMs < from || timeMs >= to) {
    editor.pause();
    /* come in by then, not on its first frame */
    editor.seek(Math.max(clip.startMs, Math.min(from + 600, (from + to) / 2, clip.endMs - 1)));
  }
}

/** Takes a part in hand on the picture, the playhead there. */
export function take(editor: typeof cut, g: Graphic, clip: CutClip, part: Part, run: number, timeMs: number): void {
  goTo(editor, g, clip, part, run, timeMs);
  editor.pick(clip.id, part.loc);
}
