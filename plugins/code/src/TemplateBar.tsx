import * as React from 'react';
import { Check, LayoutTemplate } from 'lucide-react';
import { presetsPack, project, revealInLibrary, templateOf, type GraphicTemplate } from 'openfilm/studio';
import { useProject, useT } from 'openfilm/studio/react';
import { Tooltip } from 'openfilm/studio/ui';
import type { CutClip, CutState, cut } from 'openfilm/workbench/cut';
import { pathOf } from './draft';
import styles from './CodeTab.module.css';

type Size = { w: number; h: number };
type FilmClip = NonNullable<CutState['film']>['tracks'][number]['clips'][number];

/**
 * The graphic kept to use again, among one's own templates. In a film it is always kept as a new one: what is changed on
 * a timeline is that clip's, whichever template it came from. A template is changed where it is opened by itself (the
 * library's "Edit template"): only there is there a way to keep what was changed in it. `held`: its code waits to be saved.
 */
export function TemplateBar({ editor, now: { projectId, film }, clip, span, held }: { editor: typeof cut; now: CutState; clip: FilmClip; span: CutClip; held: boolean }) {
  const t = useT(), w = (key: string) => t(`plugin.code.${key}`);
  const editing = useProject(projectId)?.template ?? null, id = editing ?? clip.attrs?.['data-template'];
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

  const keep = async () => {
    const over = editing ? template : null;
    setBusy(true);
    setSaid(null);
    try {
      const { box, size } = clip as { box?: Partial<Size>; size?: Size }, wide = box?.w ?? size?.w ?? film?.stage?.w, high = box?.h ?? size?.h ?? film?.stage?.h;
      const name = clip.attrs?.['data-name'] ?? over?.name ?? pathOf(span.src).split('/').at(-1)!.replace(/\.html?$/i, '');
      const one = { id: span.id, name, durationMs: span.endMs - span.startMs, ...(wide && high ? { w: wide, h: high } : {}) };
      const [path] = over ? await project(projectId).save({ clips: [{ ...one, template: over.id }] })
        : await project(projectId).save({ clips: [one], into: (await presetsPack('template', t('plugin.cut.saved.presetsTemplate'))).path });
      const kept = await templateOf({ path: path! });
      setTemplate(kept);
      setSaid({ text: w(over ? 'templateKept' : 'templateSaved').replace('{name}', kept?.name ?? name), path: path! });
      /* from now on it says which template it is of (a locked track keeps it as it was) */
      if (kept && kept.id !== id) await editor.edit([{ clip: span.id, prop: 'template', value: kept.id }]);
    } catch (e) { setSaid({ text: e instanceof Error ? e.message : String(e) }); }
    setBusy(false);
  };
  const show = (path: string) => <button type="button" onClick={() => revealInLibrary('template', undefined, `library:ownpack:${path.split('/')[2]}`)}>{w('templateShow')}</button>;
  const save = <button type="button" className={styles.save} disabled={held || busy || Boolean(editing && !template)} onClick={() => void keep()}>{w(editing ? 'templateKeep' : template ? 'templateNew' : 'template')}</button>;
  const of = (key: string) => w(key).replace('{name}', template!.name);
  return (
    <div className={styles.template} data-code-template={editing ? 'editing' : ''}>
      <p role="status">
        {said ? <>{said.path ? <Check size={14} aria-hidden /> : null}<span className={said.path ? undefined : styles.wrong}>{said.text}</span>{said.path ? show(said.path) : null}</>
          : <><LayoutTemplate size={14} aria-hidden /><span>{template ? of(editing ? 'templateEditing' : 'templateOf') : w('templateNone')}</span>{template ? show(template.path) : null}</>}
      </p>
      <div>{held ? <Tooltip label={w('templateHeld')}><span>{save}</span></Tooltip> : save}</div>
    </div>
  );
}
