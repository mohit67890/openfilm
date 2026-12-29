import * as React from 'react';
import { Maximize2, Minimize2, Pause, Play } from 'lucide-react';
import { formatTimecode } from '@openfilm/film/page';
import { projectEvents } from 'openfilm/studio';
import { useProject, useT } from 'openfilm/studio/react';
import { Tooltip } from 'openfilm/studio/ui';
import { Segmented, fieldStyles, type CutState, type cut } from 'openfilm/workbench/cut';
import { GraphicControls } from './GraphicControls';
import { controlsOf, withValue } from './controls';
import { DraftPreview } from './DraftPreview';
import { pathOf, type Problem } from './draft';
import type { OpenFile } from './open-file';
import styles from './CodeTab.module.css';

type Props = { editor: typeof cut; now: CutState };

/** How long after the last key the preview draws what was typed, ms. */
const TYPED_MS = 350;

/** Which of the two was last looked at, for the next graphic. */
let lastView: 'controls' | 'code' = 'controls';

/**
 * The graphic in hand: its picture, and under it what can be changed in it, as controls (kept as they are let go) or as
 * its code (kept with ⌘S). In the inspector, or large over the editor with the two side by side.
 */
export function CodeTab({ editor, now }: Props) {
  const root = React.useRef<HTMLDialogElement>(null);
  const [large, setLarge] = React.useState(false);
  /* drawn only while its tab is the one shown: the inspector keeps the others' content too */
  const [shown, setShown] = React.useState(false);
  React.useEffect(() => {
    const watch = new IntersectionObserver((seen) => setShown(seen.at(-1)!.isIntersecting));
    watch.observe(root.current!.parentElement!);
    return () => watch.disconnect();
  }, []);
  const enlarge = (to: boolean) => {
    const dialog = root.current!;
    dialog.close();
    if (to) dialog.showModal(); else dialog.setAttribute('open', '');
    setLarge(to);
  };
  const path = pathOf(now.clips[0]!.src);
  return (
    <div className="h-full" style={{ minHeight: 340 }}>
      {/* large, what is pressed in it is its own: Escape would take the clip out of hand too (Studio's shortcuts leave a
          panel marked so alone) */}
      <dialog ref={root} open tabIndex={-1} className={styles.tab} aria-label={path} data-code-tab="" data-studio-host-panel={large ? '' : undefined}
        /* left by Enter or Esc, a field leaves the focus nowhere: large, it stays here, and the keys with it */
        onBlur={(e) => { if (large && !e.relatedTarget) window.requestAnimationFrame(() => { if (document.activeElement === document.body) root.current?.focus(); }); }}
        onCancel={(e) => { e.preventDefault(); enlarge(false); }}
        onClose={() => { if (!root.current!.open) enlarge(false); }}>
        {shown ? <Code key={`${now.projectId}\0${path}`} {...{ editor, now, path, large, enlarge }} /> : null}
      </dialog>
    </div>
  );
}

function Code({ editor, now, path, large, enlarge }: Props & { path: string; large: boolean; enlarge: (to: boolean) => void }) {
  const t = useT(), w = (key: string) => t(`plugin.code.${key}`);
  const { projectId } = now;
  const project = useProject(projectId);
  const [file, setFile] = React.useState<OpenFile | null>(null);
  const [unread, setUnread] = React.useState(false);
  const [, changed] = React.useReducer((n: number) => n + 1, 0);
  const [html, setHtml] = React.useState<string | null>(null);
  const [problem, setProblem] = React.useState<Problem | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [view, setView] = React.useState(lastView);
  /* where in its own time the graphic is, and how long it is, s */
  const second = React.useRef(0);
  const [length, setLength] = React.useState(0);
  const [failed, setFailed] = React.useState<string | null>(null);
  const root = React.useRef<HTMLDivElement>(null), host = React.useRef<HTMLDivElement>(null);
  const drawing = React.useRef(0);
  const draw = React.useRef((text: string) => { window.clearTimeout(drawing.current); drawing.current = window.setTimeout(() => setHtml(text), TYPED_MS); });
  const code = React.useRef<import('monaco-editor/editor/editor.api').editor.IStandaloneCodeEditor | null>(null);

  React.useEffect(() => {
    let gone = false;
    let close = () => {};
    void Promise.all([import('./monaco'), import('./open-file').then((m) => m.openFile(projectId, path))]).then(([{ monaco }, opened]) => {
      if (gone) return;
      opened.changed = () => { changed(); draw.current(opened.model.getValue()); };
      const made = monaco.editor.create(host.current!, {
        model: opened.model, automaticLayout: true, minimap: { enabled: false }, wordWrap: 'on', fontSize: 12, lineHeight: 18,
        lineNumbersMinChars: 3, folding: true, scrollBeyondLastLine: false, stickyScroll: { enabled: false }, overviewRulerLanes: 0,
        fixedOverflowWidgets: true, padding: { top: 8, bottom: 8 },
        /* typed into a text field, as Studio's shortcuts know typing from pressing (openfilm/studio/ui isTextField) */
        editContext: false,
      });
      if (opened.view) made.restoreViewState(opened.view);
      code.current = made;
      setFile(opened);
      setHtml(opened.model.getValue());
      close = () => {
        window.clearTimeout(drawing.current);
        opened.changed = () => {};
        opened.view = made.saveViewState();
        code.current = null;
        made.dispose();
      };
    }, () => setUnread(true));
    return () => { gone = true; close(); };
  }, [projectId, path]);

  /* changed by someone else: a file outside this timeline's folder is not told of here, and is read again on coming back */
  React.useEffect(() => {
    if (!file) return;
    const reread = () => { void file.reread().catch(() => null); };
    const stop = projectEvents(projectId, (event) => { if (event.type === 'files' && (!event.paths || event.paths.includes(path) || path.startsWith('../'))) reread(); });
    window.addEventListener('focus', reread);
    return () => { stop(); window.removeEventListener('focus', reread); };
  }, [file, projectId, path]);

  /* what is wrong, under its line */
  React.useEffect(() => {
    if (!file) return;
    void import('./monaco').then(({ monaco }) => {
      const line = problem?.line && Math.min(problem.line, file.model.getLineCount());
      monaco.editor.setModelMarkers(file.model, 'graphic', line ? [{
        severity: monaco.MarkerSeverity.Error, message: problem!.message, startLineNumber: line, endLineNumber: line,
        startColumn: file.model.getLineFirstNonWhitespaceColumn(line) || 1, endColumn: file.model.getLineMaxColumn(line),
      }] : []);
    });
  }, [file, problem]);

  /* whether all that is not saved was made with the controls: that is saved by itself, code being typed never is */
  const ofControls = React.useRef(false), busy = React.useRef(false);
  const save = async () => {
    if (!file || busy.current) return;
    busy.current = true;
    setSaving(true);
    let wrong: string | null;
    do wrong = await file.save(editor).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
    while (!wrong && ofControls.current && file.unsaved && !file.theirs);
    busy.current = false;
    setFailed(wrong);
    setSaving(false);
  };
  /* made in the file as it is by now (undone, or changed by the control before, a moment ago), not as the control read it */
  const change = async (html: string, which: number, value: string) => {
    if (!file) return;
    if (!file.unsaved) { ofControls.current = true; await file.reread().catch(() => null); }
    const before = controlsOf(html), now = controlsOf(file.model.getValue());
    if (now.length !== before.length || now[which]!.kind !== before[which]!.kind) return;
    file.put(withValue(file.model.getValue(), now[which]!, value));
    if (ofControls.current) void save();
  };
  const show = (next: typeof view) => { ofControls.current = false; lastView = next; setView(next); };
  /* words clicked on in the picture: their field, or their line (words its script puts there have no field) */
  const goToWord = (text: string, nth: number) => {
    if (!file) return;
    const html = file.model.getValue(), words = controlsOf(html).filter((c) => c.kind === 'words'), same = words.filter((c) => c.value.trim() === text);
    const found = same[nth] ?? same[0], from = found ? found.at[0]![0] : html.search(new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')));
    if (from < 0) return;
    if (view === 'code' || !found) { goTo(file.model.getPositionAt(from)); return; }
    const field = root.current?.closest('dialog')?.querySelectorAll<HTMLInputElement>('[data-code-words]')[words.indexOf(found)];
    field?.focus();
    field?.select();
  };

  const clip = now.film?.tracks.flatMap((track) => track.clips).find((c) => c.id === now.clips[0]!.id);
  const { startMs, endMs } = now.clips[0]!;
  const lastMs = Math.max(startMs, endMs - 1000 / now.fps);
  /* where the playhead is in it; elsewhere, its middle: a graphic's first and last frames are often empty */
  const on = now.timeMs >= startMs && now.timeMs < endMs;
  const atMs = on ? Math.min(now.timeMs, lastMs) : (startMs + lastMs) / 2;
  /* played from here, it stops where the graphic does */
  const playingHere = React.useRef(false);
  React.useEffect(() => {
    if (!now.playing) playingHere.current = false;
    else if (playingHere.current && now.timeMs >= lastMs) { editor.pause(); editor.seek(lastMs); }
  }, [editor, now.playing, now.timeMs, lastMs]);
  const toggle = () => {
    if (now.playing) { editor.pause(); return; }
    playingHere.current = true;
    editor.play(on && now.timeMs < lastMs ? undefined : startMs);
  };
  /* ⌘S wherever the focus is in the tab; large, Space plays as it does on the timeline */
  const press = React.useRef((_: KeyboardEvent) => {});
  press.current = (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); void save(); }
    else if (large && e.key === ' ' && !(e.target as Element).closest('button, input:not([type=range]), [data-code-editor]')) { e.preventDefault(); toggle(); }
  };
  React.useEffect(() => {
    const tab = host.current!.closest('dialog')!, on = (e: KeyboardEvent) => press.current(e);
    tab.addEventListener('keydown', on);
    return () => tab.removeEventListener('keydown', on);
  }, []);
  const stage = now.film?.stage ?? { w: 1920, h: 1080 };
  const unsaved = Boolean(file?.unsaved);
  const goTo = (place: { lineNumber: number; column: number }) => {
    show('code');
    /* (hidden until now, it has no size to scroll in yet) */
    window.requestAnimationFrame(() => { code.current?.layout(); code.current?.revealLineInCenter(place.lineNumber); code.current?.setPosition(place); code.current?.focus(); });
  };

  return (
    <>
      <div className={styles.head} ref={root}>
        <div className={styles.views} title={path}>
          <Segmented label={w('view')} value={view} onChange={(next: string) => show(next as typeof view)}
            options={[{ value: 'controls', label: w('controls') }, { value: 'code', label: w('code') }]} />
        </div>
        <span className={styles.name} title={path}>{path.split('/').at(-1)}</span>
        {unsaved ? <Tooltip label={w('unsaved')}><span className={styles.dot} role="img" aria-label={w('unsaved')} data-code-unsaved="" /></Tooltip> : null}
        <button type="button" className={styles.save} disabled={!unsaved || saving || Boolean(file?.theirs)} data-now={unsaved ? '' : undefined} onClick={() => void save()}>
          {saving ? w('saving') : unsaved || !file ? w('save') : w('saved')}
        </button>
        <Tooltip label={w(large ? 'smaller' : 'larger')}>
          <button type="button" className={fieldStyles.act} aria-label={w(large ? 'smaller' : 'larger')} onClick={() => enlarge(!large)}>
            {large ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        </Tooltip>
      </div>
      <div className={styles.side}>
        <div className={styles.stage} style={{ aspectRatio: `${stage.w} / ${stage.h}` }} role="img" aria-label={w('preview')}>
          {project && clip && html != null
            ? <DraftPreview address={new URL(path, new URL(project.film, window.location.href)).href} clip={clip} at={(atMs - startMs) / 1000}
                stage={stage} html={html} silent={w('silent')} onProblem={setProblem} onWord={goToWord}
                onSecond={(at, duration) => { second.current = at; setLength(duration); }} /> : null}
        </div>
        <div className={styles.bar}>
          <button type="button" className={fieldStyles.act} aria-label={w(now.playing ? 'pause' : 'play')} onClick={toggle}>
            {now.playing ? <Pause size={14} /> : <Play size={14} />}
          </button>
          <input type="range" aria-label={w('position')} min={startMs} max={lastMs} step={1000 / now.fps} value={atMs}
            onChange={(e) => { if (now.playing) editor.pause(); editor.seek(Number(e.currentTarget.value)); }} />
          <span className={styles.time}>{formatTimecode(atMs - startMs, { fps: now.fps })}</span>
        </div>
        {Array.isArray(clip?.overrides) && clip.overrides.length ? <p className={styles.note}>{w('onPicture')}</p> : null}
        {problem ? (
          <p className={`${styles.note} ${styles.wrong}`} role="status" data-code-problem="">
            {problem.line ? <><button type="button" onClick={() => goTo({ lineNumber: problem.line!, column: 1 })}>{w('line').replace('{line}', String(problem.line))}</button>{': '}</> : null}{problem.message}
          </p>
        ) : null}
        {file?.theirs ? (
          <p className={styles.note} role="status" data-code-elsewhere="">
            {w('elsewhere')} <button type="button" onClick={() => file.settle('theirs')}>{w('theirs')}</button>{' · '}
            <button type="button" onClick={() => file.settle('mine')}>{w('mine')}</button>
          </p>
        ) : null}
        {unread || failed ? <p className={`${styles.note} ${styles.wrong}`} role="status">{failed ?? w('unread')}</p> : null}
      </div>
      <div className={styles.edit}>
        {view === 'controls' && file ? (
          <GraphicControls html={file.model.getValue()} length={length} second={on ? second : null} w={w} onChange={(...made) => void change(...made)} onPreview={(next) => draw.current(next ?? file.model.getValue())} />
        ) : null}
        <div ref={host} className={styles.code} hidden={view !== 'code'} data-studio-host-panel="" data-code-editor="" />
      </div>
    </>
  );
}
