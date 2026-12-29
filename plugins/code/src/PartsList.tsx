import * as React from 'react';
import { Image, PenLine, Type } from 'lucide-react';
import { formatTimecode } from '@openfilm/film/page';
import { useT } from 'openfilm/studio/react';
import { Note, type CutClip, type CutState, type cut } from 'openfilm/workbench/cut';
import { take, type Graphic } from './graphic';
import { runAt } from './parts';
import type { Part } from './scan';
import styles from './CodeTab.module.css';

const ICON = { text: Type, picture: Image, drawing: PenLine };

/** Everything on the graphic in the order it comes, what is on screen now lit. Clicked, the film goes to it and it is in hand on the picture. */
export function PartsList({ editor, now, clip, graphic }: { editor: typeof cut; now: CutState; clip: CutClip; graphic: Graphic }) {
  const t = useT();
  const inOrder = React.useMemo(() => [...graphic.scan.parts].sort((a, b) => a.runs[0]![0] - b.runs[0]![0]), [graphic.scan]);
  const shown = inOrder.filter((part) => part.runs.some(([from, to]) => graphic.toMs(to) > clip.startMs && graphic.toMs(from) < clip.endMs));
  const second = graphic.toSecond(now.timeMs), on = (part: Part) => part.runs.some(([from, to]) => now.timeMs >= graphic.toMs(from) && now.timeMs < graphic.toMs(to));
  const clock = (at: number) => formatTimecode(Math.min(clip.endMs, Math.max(clip.startMs, graphic.toMs(at))), { fps: now.fps }).replace(/^00:/, '');
  if (!shown.length) return <Note>{t('plugin.code.noParts')}</Note>;
  return (
    <ul className={styles.parts} aria-label={t('plugin.code.parts')}>
      {shown.map((part) => {
        const Icon = ICON[part.kind], run = runAt(part, second), [from, to] = part.runs[run]!;
        return (
          <li key={part.loc}>
            <button type="button" data-on={on(part) ? '' : undefined} onClick={() => take(editor, graphic, clip, part, run, now.timeMs)}>
              <Icon size={13} aria-hidden />
              <span>{part.label || part.loc}</span>
              <time>{clock(from)} – {clock(to)}</time>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
