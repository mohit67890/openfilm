import * as React from 'react';
import { Image, PenLine, Type } from 'lucide-react';
import { formatTimecode } from '@openfilm/film/page';
import { useT } from 'openfilm/studio/react';
import { Note, type CutClip, type CutState, type CutText, type cut } from 'openfilm/workbench/cut';
import { goTo, take, useHangs, waits, type Graphic } from './graphic';
import { TimeField } from './PartTimes';
import { runAt } from './parts';
import type { Part } from './scan';
import styles from './CodeTab.module.css';

const ICON = { text: Type, picture: Image, drawing: PenLine };
/** How long after a click a second one makes it a double click, ms: only then is the part taken in hand, and the list left. */
const SECOND_CLICK_MS = 300;

/** What of a part is being changed in the list: its words, or (null) when it comes and goes. */
interface Editing { loc: string; run: number; text: CutText | null }

/**
 * Everything on the graphic in the order it comes, what is on screen now lit. Clicked, the film goes to it and it is in
 * hand on the picture; double-clicked, its words or its times are changed where they are.
 */
export function PartsList({ editor, now, clip, graphic }: { editor: typeof cut; now: CutState; clip: CutClip; graphic: Graphic }) {
  const t = useT();
  const inOrder = React.useMemo(() => [...graphic.scan.parts].sort((a, b) => a.runs[0]![0] - b.runs[0]![0]), [graphic.scan]);
  const shown = inOrder.filter((part) => part.runs.some(([from, to]) => graphic.toMs(to) > clip.startMs && graphic.toMs(from) < clip.endMs));
  const second = graphic.toSecond(now.timeMs), on = (part: Part) => part.runs.some(([from, to]) => now.timeMs >= graphic.toMs(from) && now.timeMs < graphic.toMs(to));
  const clock = (ms: number) => formatTimecode(Math.min(clip.endMs, Math.max(clip.startMs, ms)), { fps: now.fps }).replace(/^00:/, '');
  const [editing, setEditing] = React.useState<Editing | null>(null);
  const [failed, setFailed] = React.useState<string | null>(null);
  const first = React.useRef(0), asked = React.useRef(0);
  React.useEffect(() => () => { window.clearTimeout(first.current); asked.current += 1; }, []);

  const press = (e: React.MouseEvent, part: Part, run: number) => {
    const inHand = () => take(editor, graphic, clip, part, run, now.timeMs);
    window.clearTimeout(first.current);
    const turn = ++asked.current;
    setFailed(null);
    /* (0: by the keyboard) */
    if (e.detail === 0) { inHand(); return; }
    if (e.detail === 1) {
      goTo(editor, graphic, clip, part, run, now.timeMs);
      first.current = window.setTimeout(() => editor.pick(clip.id, part.loc), SECOND_CLICK_MS);
      return;
    }
    editor.pause();
    if ((e.target as Element).closest('time')) { setEditing({ loc: part.loc, run, text: null }); return; }
    if (part.kind !== 'text' || graphic.locked) { inHand(); return; }
    /* words its script draws or a part locked: in hand, as by one click */
    void editor.text(clip.id, part.loc).then((text) => { if (turn !== asked.current) return; if (text) setEditing({ loc: part.loc, run, text }); else inHand(); });
  };

  if (!shown.length) return <Note>{t('plugin.code.noParts')}</Note>;
  return (
    <ul className={styles.parts} aria-label={t('plugin.code.parts')}>
      {shown.map((part) => {
        const Icon = ICON[part.kind], mine = editing?.loc === part.loc ? editing : null, run = mine && part.runs[mine.run] ? mine.run : runAt(part, second), [from, to] = part.runs[run]!;
        const name = <span>{part.label || part.loc}</span>, times = <time>{clock(graphic.toMs(from))} – {clock(graphic.toMs(to))}</time>;
        return (
          <li key={part.loc}>
            {!mine ? (
              <button type="button" data-on={on(part) ? '' : undefined} title={t('plugin.code.changeHere')} onClick={(e) => press(e, part, run)}><Icon size={13} aria-hidden />{name}{times}</button>
            ) : mine.text ? (
              <div className={styles.row}><Icon size={13} aria-hidden /><Words text={mine.text} label={part.label} done={(wrong) => { setEditing((is) => (is === mine ? null : is)); setFailed(wrong); }} />{times}</div>
            ) : (
              <Times {...{ editor, now, clip, graphic, part, run, clock }} done={() => setEditing((is) => (is === mine ? null : is))}><Icon size={13} aria-hidden />{name}</Times>
            )}
          </li>
        );
      })}
      {failed ? <li><Note bad>{failed}</Note></li> : null}
    </ul>
  );
}

/** A part's words typed in its row, on the picture as they are typed: Enter or a press elsewhere keeps them, Esc gives them up, as on the picture. */
function Words({ text, label, done }: { text: CutText; label: string; done: (wrong: string | null) => void }) {
  const [value, setValue] = React.useState(text.value);
  const typed = React.useRef(text.value), over = React.useRef(false);
  const end = (keep: boolean) => {
    if (over.current) return;
    over.current = true;
    const words = typed.current.trim();
    if (keep && words && words !== text.value) { void text.keep(words).then(done); return; }
    if (typed.current !== text.value) text.show(null);
    done(null);
  };
  const last = React.useRef(end);
  last.current = end;
  /* the list left with words being typed (another clip picked before the field was left): kept too */
  React.useEffect(() => () => last.current(true), []);
  return <textarea aria-label={label} rows={1} value={value} autoFocus onFocus={(e) => e.target.select()} onBlur={() => end(true)}
    onChange={(e) => { typed.current = e.target.value; setValue(e.target.value); text.show(e.target.value); }}
    onKeyDown={(e) => {
      if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape') || (e.key === 'Enter' && e.shiftKey)) return;
      e.preventDefault();
      e.stopPropagation();
      end(e.key === 'Enter');
    }} />;
}

/** When a part comes and goes, changed in its row; an end its script works out stays as it is, and is said to be so. */
function Times({ done, children, ...of }: {
  editor: typeof cut; now: CutState; clip: CutClip; graphic: Graphic; part: Part; run: number; clock: (ms: number) => string; done: () => void; children: React.ReactNode;
}) {
  const t = useT(), w = (key: string) => t(`plugin.code.${key}`), { now, graphic, part, run, clock } = of;
  const hangs = useHangs(graphic, part, run, now.playing), unsaved = waits(graphic), held = unsaved || graphic.locked;
  const row = React.useRef<HTMLDivElement>(null), ready = !held && Boolean(hangs.from || hangs.to);
  React.useEffect(() => { row.current!.focus(); }, []);
  React.useEffect(() => { if (ready && document.activeElement === row.current) row.current!.querySelector('input')?.select(); }, [ready]);
  return <>
    <div ref={row} tabIndex={-1} className={styles.row} data-row-times="" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) done(); }}
      onKeyDown={(e) => { if (e.key === 'Escape' && e.target === row.current) { e.stopPropagation(); done(); } }}>
      {children}
      <div className={styles.clocks}>
        {(['from', 'to'] as const).map((side) => {
          const hang = held ? null : hangs[side], label = w(side === 'from' ? 'appears' : 'leaves');
          return hang ? <TimeField key={side} {...of} side={side} hang={hang} label={label} />
            : <span key={side} className={styles.fixed} title={hang === undefined ? w('looking') : undefined}>{clock(graphic.toMs(part.runs[run]![side === 'from' ? 0 : 1]))}</span>;
        })}
      </div>
    </div>
    {held ? <Note>{unsaved ? w('saveFirst') : t('plugin.cut.inspector.trackLocked')}</Note>
      : hangs.from === null && hangs.to === null ? <Note>{w('worked')}</Note> : null}
  </>;
}
