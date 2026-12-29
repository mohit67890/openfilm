import * as React from 'react';
import { Timer } from 'lucide-react';
import { Tooltip } from 'openfilm/studio/ui';
import { ColorField, FieldRow, Fold, Note, NumField, fieldStyles } from 'openfilm/workbench/cut';
import { controlsOf, withValue, type Control } from './controls';
import styles from './CodeTab.module.css';

const COLOR_WORDS: Record<string, string> = { white: '#ffffff', black: '#000000' };

/**
 * What the graphic's file says that can be changed without reading it (controls.ts), as the inspector's own fields:
 * a change shows in the preview as it is made, and is kept when let go.
 */
export function GraphicControls({ html, length, second, w, onPreview, onChange }: {
  html: string;
  /** How long the graphic is, s. */
  length: number;
  /** Where the playhead is in its own time, s (null: not on it). */
  second: React.RefObject<number> | null;
  w: (key: string) => string;
  /** The file as it would be: shown only (null: as it is). */
  onPreview: (html: string | null) => void;
  /** One of them, by its place in the list of `html`'s, set. */
  onChange: (html: string, which: number, value: string) => void;
}) {
  const all = React.useMemo(() => controlsOf(html), [html]);
  const set = (c: Control) => ({
    onPreview: (value: string | number) => onPreview(withValue(html, c, String(value))),
    onRevert: () => onPreview(null),
    onCommit: (value: string | number) => onChange(html, all.indexOf(c), String(value)),
  });
  const number = (c: Control, i: number) => {
    const value = Number(c.value), isTime = c.kind === 'time' || value % 1 !== 0;
    return (
      <FieldRow key={i} label={c.name} aux={value < 0 || value > length ? undefined : (
        <Tooltip label={w('playhead')}>
          <button type="button" className={fieldStyles.act} aria-label={`${c.name}: ${w('playhead')}`} disabled={!second} onClick={() => set(c).onCommit(Math.round(second!.current * 100) / 100)}><Timer size={13} /></button>
        </Tooltip>
      )}>
        <NumField label={c.name} bare value={value} step={isTime ? 0.05 : 1} {...(c.kind === 'time' ? { unit: 's' } : {})} {...set(c)} />
      </FieldRow>
    );
  };
  const of = (kind: Control['kind']) => all.filter((c) => c.kind === kind);
  const words = of('words'), colors = of('color'), times = of('time');
  const numbers = of('number'), groups = [...new Set(numbers.map((c) => c.group))].map((group) => [group, numbers.filter((c) => c.group === group)] as const);
  return (
    <div className={styles.controls} data-code-controls="">
      {all.length ? null : <Note>{w('nothing')}</Note>}
      {words.length ? <Fold id="graphic-words" label={w('words')} start>
        <div className={styles.words}>{words.map((c, i) => <Words key={i} label={`${w('words')} ${i + 1}`} value={c.value} {...set(c)} />)}</div>
      </Fold> : null}
      {colors.length ? <Fold id="graphic-colors" label={w('colors')} start>
        {colors.map((c, i) => <FieldRow key={i} label={c.name || w('color')}><ColorField label={c.name || w('color')} value={COLOR_WORDS[c.value.toLowerCase()] ?? c.value} {...set(c)} /></FieldRow>)}
      </Fold> : null}
      {times.length ? <Fold id="graphic-times" label={w('times')} start>{times.map(number)}</Fold> : null}
      {groups.map(([group, list]) => <Fold key={group} id={`graphic:${group}`} label={group || w('numbers')} start={list.some((c) => Number(c.value) % 1 !== 0)}>{list.map(number)}</Fold>)}
    </div>
  );
}

/** Words on the graphic: Enter or leaving them keeps them, Esc gives up. */
function Words({ label, value, onPreview, onRevert, onCommit }: { label: string; value: string; onPreview: (v: string) => void; onRevert: () => void; onCommit: (v: string) => void }) {
  const [raw, setRaw] = React.useState(value);
  React.useEffect(() => setRaw(value), [value]);
  return (
    <div className={fieldStyles.field}>
      <input type="text" aria-label={label} className={fieldStyles.input} style={{ paddingLeft: 8 }} value={raw} spellCheck={false} data-code-words=""
        onChange={(e) => { setRaw(e.target.value); onPreview(e.target.value); }}
        onBlur={() => { if (raw !== value) onCommit(raw); }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') e.currentTarget.blur();
          else if (e.key === 'Escape' && raw !== value) { setRaw(value); onRevert(); }
        }} />
    </div>
  );
}
