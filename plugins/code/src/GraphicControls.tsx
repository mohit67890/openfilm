import * as React from 'react';
import { Timer } from 'lucide-react';
import { useT } from 'openfilm/studio/react';
import { Tooltip } from 'openfilm/studio/ui';
import { ColorField, FieldRow, Fold, Note, NumField, fieldStyles, type CutClip, type CutState, type cut } from 'openfilm/workbench/cut';
import { controlsOf, withValue, type Control } from './controls';
import type { Graphic } from './graphic';
import type { OpenFile } from './open-file';
import styles from './CodeTab.module.css';

const COLOR_WORDS: Record<string, string> = { white: '#ffffff', black: '#000000' };
/** How long a changed page takes to be on the picture at most, ms: a color shown there before it was kept is let go then. */
const DRAWN_MS = 2500;

/**
 * What the graphic's file says for all of it (controls.ts): its colors, seen on the film as they are picked, and, put
 * away, the numbers its script names. Each is kept as it is let go. (What is one part's, its words, its look, when it
 * comes, is with that part: PartTimes, and the inspector's own.)
 */
export function GraphicControls({ editor, now, clip, file, graphic }: { editor: typeof cut; now: CutState; clip: CutClip; file: OpenFile; graphic: Graphic | null }) {
  const t = useT(), w = (key: string) => t(`plugin.code.${key}`);
  const html = file.model.getValue();
  const all = React.useMemo(() => controlsOf(html), [html]);
  const letGo = React.useRef(0);
  React.useEffect(() => () => window.clearTimeout(letGo.current), []);
  const commit = (c: Control, value: string | number) => {
    const which = all.indexOf(c);
    void file.change(editor, (text) => {
      const by = controlsOf(text), same = by[which];
      return same && by.length === all.length && same.kind === c.kind ? withValue(text, same, String(value)) : null;
    });
  };
  const color = (c: Control) => ({
    ...(c.variable ? { onPreview: (value: string) => { window.clearTimeout(letGo.current); editor.tweak(clip.id, ':root', { [c.variable!]: value }); } } : {}),
    onCommit: (value: string) => {
      commit(c, value);
      window.clearTimeout(letGo.current);
      letGo.current = window.setTimeout(() => editor.tweak(clip.id, ':root', null), DRAWN_MS);
    },
  });
  const on = now.timeMs >= clip.startMs && now.timeMs < clip.endMs;
  const number = (c: Control, i: number) => {
    const value = Number(c.value);
    return (
      <FieldRow key={i} label={c.name} aux={!graphic || value < 0 || value > graphic.scan.duration ? undefined : (
        <Tooltip label={w('playhead')}>
          <button type="button" className={fieldStyles.act} aria-label={`${c.name}: ${w('playhead')}`} disabled={!on} onClick={() => commit(c, Math.round(graphic.toSecond(now.timeMs) * 100) / 100)}><Timer size={13} /></button>
        </Tooltip>
      )}>
        <NumField label={c.name} bare value={value} step={c.kind === 'time' || value % 1 !== 0 ? 0.05 : 1} onCommit={(next) => commit(c, next)} />
      </FieldRow>
    );
  };
  const colors = all.filter((c) => c.kind === 'color'), numbers = all.filter((c) => c.kind === 'time' || c.kind === 'number');
  return (
    <>
      {colors.length ? <Fold id="graphic-colors" label={w('colors')} start>
        {colors.map((c, i) => <FieldRow key={i} label={c.name || w('color')}><ColorField label={c.name || w('color')} value={COLOR_WORDS[c.value.toLowerCase()] ?? c.value} {...color(c)} /></FieldRow>)}
      </Fold> : null}
      {numbers.length ? <Fold id="graphic-numbers" label={w('numbers')}>
        {[...new Set(numbers.map((c) => c.group))].map((group) => (
          <div key={group} className={styles.group}>{group ? <Note>{group}</Note> : null}{numbers.filter((c) => c.group === group).map(number)}</div>
        ))}
      </Fold> : null}
    </>
  );
}
