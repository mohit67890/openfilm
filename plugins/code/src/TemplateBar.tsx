import * as React from 'react';
import { Check, LayoutTemplate } from 'lucide-react';
import { presetsPack, project, revealInLibrary, templateOf, type GraphicTemplate } from 'openfilm/studio';
import { useT } from 'openfilm/studio/react';
import { Tooltip } from 'openfilm/studio/ui';
import type { CutClip, CutState, cut } from 'openfilm/workbench/cut';
import { pathOf } from './draft';
import styles from './CodeTab.module.css';

type Size = { w: number; h: number };
type FilmClip = NonNullable<CutState['film']>['tracks'][number]['clips'][number];

/**
 * The graphic kept to use again, among one's own templates: as a new one, or, when it was taken from one, that one made
 * again from it. Those already in a film have files of their own and stay as they are. `held`: its code waits to be saved.
 */
export function TemplateBar({ editor, now: { projectId, film }, clip, span, held }: { editor: typeof cut; now: CutState; clip: FilmClip; span: CutClip; held: boolean }) {
  const t = useT(), w = (key: string) => t(`plugin.code.${key}`);
  const id = clip.attrs?.['data-template'];
  const [template, setTemplate] = React.useState<GraphicTemplate | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [said, setSaid] = React.useState<{ text: string; path?: string } | null>(null);
  React.useEffect(() => {
    let gone = false;
    setTemplate(null);
    if (id) void templateOf({ id }).then((found) => { if (!gone) setTemplate(found); }, () => null);
    return () => { gone = true; };
  }, [id]);
  React.useEffect(() => setSaid(null), [span.id]);

  const keep = async (over: GraphicTemplate | null) => {
    setBusy(true);
    setSaid(null);
    try {
      const { box, size } = clip as { box?: Partial<Size>; size?: Size }, wide = box?.w ?? size?.w ?? film?.stage?.w, high = box?.h ?? size?.h ?? film?.stage?.h;
      const name = clip.attrs?.['data-name'] ?? template?.name ?? pathOf(span.src).split('/').at(-1)!.replace(/\.html?$/i, '');
      const one = { id: span.id, name, durationMs: span.endMs - span.startMs, ...(wide && high ? { w: wide, h: high } : {}) };
      const [path] = over ? await project(projectId).save({ clips: [{ ...one, template: over.id }] })
        : await project(projectId).save({ clips: [one], into: (await presetsPack('template', t('plugin.cut.saved.presetsTemplate'))).path });
      const kept = await templateOf({ path: path! });
      setTemplate(kept);
      setSaid({ text: w(over ? 'templateUpdated' : 'templateSaved').replace('{name}', kept?.name ?? name), path: path! });
      /* from now on it is of that template, which it can bring up to date (a locked track keeps it as it was) */
      if (kept && kept.id !== id) await editor.edit([{ clip: span.id, prop: 'template', value: kept.id }]);
    } catch (e) { setSaid({ text: e instanceof Error ? e.message : String(e) }); }
    setBusy(false);
  };
  const button = (label: string, over: GraphicTemplate | null, main: boolean) => {
    const made = <button type="button" className={styles.save} data-now={main ? '' : undefined} disabled={held || busy} onClick={() => void keep(over)}>{label}</button>;
    return held ? <Tooltip label={w('templateHeld')}><span>{made}</span></Tooltip> : made;
  };
  return (
    <div className={styles.template} data-code-template="">
      <p role="status">
        {said ? <>{said.path ? <Check size={14} aria-hidden /> : null}<span className={said.path ? undefined : styles.wrong}>{said.text}</span>
          {said.path ? <button type="button" onClick={() => revealInLibrary('template', undefined, `library:ownpack:${said.path!.split('/')[2]}`)}>{w('templateShow')}</button> : null}</>
          : <><LayoutTemplate size={14} aria-hidden /><span>{template ? w('templateOf').replace('{name}', template.name) : w('templateNone')}</span></>}
      </p>
      <div>
        {template ? button(w('templateUpdate'), template, false) : null}
        {button(w(template ? 'templateNew' : 'template'), null, false)}
      </div>
    </div>
  );
}
