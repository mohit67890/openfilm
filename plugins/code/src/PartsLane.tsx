import * as React from 'react';
import { formatTimecode } from '@openfilm/film/page';
import { useT } from 'openfilm/studio/react';
import type { CutClip, CutState, cut } from 'openfilm/workbench/cut';
import { shift, take, useGraphic, useHangs, waits } from './graphic';
import { partOf, rowsOf, runAt, type Side } from './parts';
import styles from './PartsLane.module.css';

const ROW_PX = 18, MOST_ROWS = 6;
/** How near the playhead a dragged end is taken by it, px. */
const SNAP_PX = 6;

/* Cut asks how tall the rows are before they are drawn: as many as the graphic was found to need, and when that is
   another number, asked again (index.tsx) */
const rowsNeeded = new Map<string, number>();
export const lane = { height: (clip: CutClip) => (rowsNeeded.get(clip.src) ?? 1) * ROW_PX + 6, changed: () => {} };

export function LaneHead() {
  const t = useT();
  return <div className={styles.head}>{t('plugin.code.lane')}</div>;
}

/**
 * Under the graphic on the timeline, a bar for each thing on it, along the time it is on screen: what is said and cut
 * there is above and below it. Clicked, it is in hand on the picture; the ends of the one in hand are dragged.
 */
export function PartsLane({ editor, cut: now, clip, pxPerMs }: { editor: typeof cut; cut: CutState; clip: CutClip; pxPerMs: number }) {
  const t = useT();
  const graphic = useGraphic(now, clip);
  const bars = React.useMemo(() => (graphic ? rowsOf(graphic.scan.parts) : []), [graphic?.scan]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = Math.min(MOST_ROWS, Math.max(1, ...bars.map((b) => b.row + 1)));
  React.useEffect(() => {
    if (!graphic || rowsNeeded.get(clip.src) === rows) return;
    rowsNeeded.set(clip.src, rows);
    lane.changed();
  }, [graphic, clip.src, rows]);
  const picked = graphic && now.part?.clip.id === clip.id ? partOf(graphic.scan.parts, now.part.loc) : undefined;
  const second = graphic?.toSecond(now.timeMs) ?? 0, run = picked ? runAt(picked, second) : 0;
  const hangs = useHangs(graphic, picked, run, now.playing);
  /* an end being dragged, and then where it was let go, until the graphic is looked through again */
  const [drag, setDrag] = React.useState<{ side: Side; ms: number; held: boolean } | null>(null);
  React.useEffect(() => setDrag(null), [graphic?.scan, picked?.loc, run]);
  if (!graphic) return null;

  const x = (ms: number) => (ms - clip.startMs) * pxPerMs;
  const pull = (side: Side, e: React.PointerEvent<HTMLElement>) => {
    const hang = hangs[side];
    if (!hang || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const handle = e.currentTarget, was = graphic.toMs(picked!.runs[run]![side === 'from' ? 0 : 1]), other = graphic.toMs(picked!.runs[run]![side === 'from' ? 1 : 0]);
    const from = e.clientX, frame = 1000 / now.fps;
    let ms = was;
    handle.setPointerCapture(e.pointerId);
    const move = (to: PointerEvent) => {
      ms = was + (to.clientX - from) / pxPerMs;
      if (Math.abs(ms - now.timeMs) * pxPerMs < SNAP_PX) ms = now.timeMs;
      ms = Math.round(ms / frame) * frame;
      ms = side === 'from' ? Math.max(clip.startMs, Math.min(ms, other - 2 * frame)) : Math.min(clip.endMs, Math.max(ms, other + 2 * frame));
      setDrag({ side, ms, held: true });
    };
    const done = (keep: boolean) => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      if (!keep || Math.abs(ms - was) < frame / 2) { setDrag(null); return; }
      setDrag({ side, ms, held: false });
      void shift(editor, graphic, hang, graphic.toSecond(ms) - graphic.toSecond(was)).then(() => { if (graphic.file.saved === graphic.html) setDrag(null); });
    };
    const up = () => done(true), cancel = () => done(false);
    const key = (k: KeyboardEvent) => { if (k.key === 'Escape') { k.stopPropagation(); done(false); } };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
  };

  return (
    <div className={styles.lane} data-parts-lane="">
      {bars.map(({ part, run: n, row }) => {
        const mine = part === picked && n === run;
        let [from, to] = part.runs[n]!.map(graphic.toMs) as [number, number];
        if (mine && drag) { if (drag.side === 'from') from = drag.ms; else to = drag.ms; }
        from = Math.max(from, clip.startMs);
        to = Math.min(to, clip.endMs);
        if (to <= from) return null;
        const label = part.label || part.loc, on = now.timeMs >= from && now.timeMs < to;
        return (
          <div key={`${part.loc}\0${n}`} className={styles.bar} data-kind={part.kind} data-on={on ? '' : undefined} data-picked={part === picked ? '' : undefined}
            style={{ left: x(from), width: Math.max(3, (to - from) * pxPerMs - 1), top: 3 + Math.min(row, MOST_ROWS - 1) * ROW_PX }}>
            {/* pressed here, it is no press on the timeline (which would move the playhead, or box clips) */}
            <button type="button" title={label} aria-pressed={part === picked} data-part={label} onPointerDown={(e) => e.stopPropagation()}
              onClick={() => take(editor, graphic, clip, part, n, now.timeMs)}>{label}</button>
            {mine ? (['from', 'to'] as const).map((side) => (hangs[side] && !graphic.locked && !waits(graphic) ? (
              <i key={side} className={styles.end} data-side={side} title={t(`plugin.code.${side === 'from' ? 'dragAppears' : 'dragLeaves'}`)} onPointerDown={(e) => pull(side, e)}>
                {drag?.side === side && drag.held ? <b>{formatTimecode(drag.ms, { fps: now.fps }).replace(/^00:/, '')}</b> : null}
              </i>
            ) : null)) : null}
          </div>
        );
      })}
    </div>
  );
}
