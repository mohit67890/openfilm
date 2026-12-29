import { ChevronLeft, Timer } from 'lucide-react';
import { formatTimecode } from '@openfilm/film/page';
import { useT } from 'openfilm/studio/react';
import { Tooltip } from 'openfilm/studio/ui';
import { FieldRow, Note, NumField, fieldStyles, type CutState, type cut } from 'openfilm/workbench/cut';
import { pathOf } from './draft';
import { shift, useGraphic, useHangs, waits } from './graphic';
import { partOf, runAt, type Side } from './parts';
import styles from './CodeTab.module.css';

/**
 * Over the look of a graphic's part in hand: the graphic it is of, and when it comes and goes, on the timeline's own
 * clock, whatever its script calls that; what else goes with it is said, before it is changed.
 */
export function PartTimes({ editor, now }: { editor: typeof cut; now: CutState }) {
  const t = useT(), w = (key: string) => t(`plugin.code.${key}`);
  const { clip, loc } = now.part!, graphic = useGraphic(now, clip);
  const part = graphic ? partOf(graphic.scan.parts, loc) : undefined, run = part ? runAt(part, graphic!.toSecond(now.timeMs)) : 0;
  const hangs = useHangs(graphic, part, run, now.playing), unsaved = graphic ? waits(graphic) : false, held = unsaved || graphic?.locked;
  const row = (side: Side) => {
    const label = w(side === 'from' ? 'appears' : 'leaves'), hang = held ? null : hangs[side], ms = graphic!.toMs(part!.runs[run]![side === 'from' ? 0 : 1]);
    const set = (to: number) => { void shift(editor, graphic!, hang!, graphic!.toSecond(to) - graphic!.toSecond(ms)); };
    const other = graphic!.toMs(part!.runs[run]![side === 'from' ? 1 : 0]), here = now.timeMs >= clip.startMs && now.timeMs < clip.endMs && (side === 'from' ? now.timeMs < other : now.timeMs > other);
    const said = formatTimecode(Math.min(clip.endMs, Math.max(clip.startMs, ms)), { fps: now.fps });
    /* there already as the clip begins, or still as it ends */
    const whole = side === 'from' ? ms <= clip.startMs + 1 : ms >= clip.endMs - 1000 / now.fps;
    const along = hang?.along.filter(Boolean) ?? [];
    const note = along.length ? w('along').replace('{names}', along.slice(0, 4).join(', ') + (along.length > 4 ? '…' : '')) : hang === null && !held ? w(whole ? 'whole' + (side === 'from' ? 'From' : 'To') : 'worked') : '';
    return <>
      <FieldRow label={label} data-part-time={side} data-looking={hang === undefined ? '' : undefined} aux={hang ? (
        <Tooltip label={w('playhead')}>
          <button type="button" className={fieldStyles.act} aria-label={`${label}: ${w('playhead')}`} disabled={!here} onClick={() => set(now.timeMs)}><Timer size={13} /></button>
        </Tooltip>
      ) : undefined}>
        {hang ? <NumField label={label} bare value={ms / 1000} step={1 / now.fps} ctx={{ time: true, fps: now.fps }} format={(s) => formatTimecode(s * 1000, { fps: now.fps })}
          min={(side === 'from' ? clip.startMs : other) / 1000} max={(side === 'from' ? other : clip.endMs) / 1000} onCommit={(s) => set(s * 1000)} />
          : <span className={styles.fixed} title={hang === undefined ? w('looking') : undefined}>{said}</span>}
      </FieldRow>
      {note ? <p className={styles.along} data-part-note={side}>{note}</p> : null}
    </>;
  };
  return (
    <div className={styles.times} data-part-times="">
      <button type="button" className={fieldStyles.link} onClick={() => editor.pick(clip.id)}><ChevronLeft size={13} aria-hidden />{w('whole').replace('{name}', pathOf(clip.src).split('/').at(-1)!.replace(/\.html?$/i, ''))}</button>
      {part ? <>{row('from')}{row('to')}</> : null}
      {held ? <Note>{unsaved ? w('saveFirst') : t('plugin.cut.inspector.trackLocked')}</Note> : null}
      {graphic?.file.failed ? <Note bad>{graphic.file.failed}</Note> : null}
    </div>
  );
}
