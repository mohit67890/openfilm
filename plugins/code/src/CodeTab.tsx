import * as React from 'react';
import { Maximize2, Minimize2, Pause, Play } from 'lucide-react';
import { formatTimecode } from '@openfilm/film/page';
import { useProject, useT } from 'openfilm/studio/react';
import { Tooltip } from 'openfilm/studio/ui';
import { Note, Segmented, fieldStyles, type CutState, type cut } from 'openfilm/workbench/cut';
import { GraphicControls } from './GraphicControls';
import { PartsList } from './PartsList';
import { controlsOf } from './controls';
import { DraftPreview } from './DraftPreview';
import { useGraphic } from './graphic';
import { pathOf, type Problem } from './draft';
import type { OpenFile } from './open-file';
import { TemplateBar } from './TemplateBar';
import styles from './CodeTab.module.css';

type Props = { editor: typeof cut; now: CutState };

/** How long after the last key the preview draws what was typed, ms. */
const TYPED_MS = 350;

/** Which of the two was last looked at, for the next graphic. */
let lastView: 'parts' | 'code' = 'parts';

/**
 * The graphic in hand: what is on it and when, each taken in hand on the film's own picture from here, with its colors
 * and numbers (kept as they are let go); or its code (kept with ⌘S), with a picture of its own of what is typed and not
 * in the film yet, in the inspector, or large over the editor with the two side by side.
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
  const [view, setView] = React.useState(lastView);
  const [lost, setLost] = React.useState(false);
  const graphic = useGraphic(now, now.clips[0]!, setLost);
  const host = React.useRef<HTMLDivElement>(null);
  const drawing = React.useRef(0);
  const draw = React.useRef((text: string) => { window.clearTimeout(drawing.current); drawing.current = window.setTimeout(() => setHtml(text), TYPED_MS); });
  const code = React.useRef<import('monaco-editor/editor/editor.api').editor.IStandaloneCodeEditor | null>(null);

  React.useEffect(() => {
    let gone = false;
    let close = () => {};
    let model = '';
    void Promise.all([import('./monaco'), import('./open-file').then((m) => m.openFile(projectId, path))]).then(([{ monaco }, opened]) => {
      if (gone) return;
      const stop = opened.follow(() => {
        changed();
        const text = opened.model.getValue();
        if (text !== model) draw.current(model = text);
      });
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
        stop();
        opened.view = made.saveViewState();
        code.current = null;
        made.dispose();
      };
    }, () => setUnread(true));
    return () => { gone = true; close(); };
  }, [projectId, path]);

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

  const save = () => file?.save(editor);
  const show = (next: typeof view) => { if (next === 'code') file?.typed(); lastView = next; setView(next); };
  /* words clicked on in the picture: their line (as the page says them, or as its script does) */
  const goToWord = (text: string, nth: number) => {
    if (!file) return;
    const html = file.model.getValue(), same = controlsOf(html).filter((c) => c.kind === 'words' && c.value.trim() === text), found = same[nth] ?? same[0];
    const from = found ? found.at[0]![0] : html.search(new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')));
    if (from >= 0) goTo(file.model.getPositionAt(from));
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
  const goTo = (place: { lineNumber: number; column: number }) => { code.current?.revealLineInCenter(place.lineNumber); code.current?.setPosition(place); code.current?.focus(); };
  const inCode = view === 'code' || large;

  return (
    <>
      <div className={styles.head}>
        {large ? null : <div className={styles.views}>
          <Segmented label={w('view')} value={view} onChange={(next: string) => show(next as typeof view)}
            options={[{ value: 'parts', label: w('parts') }, { value: 'code', label: w('code') }]} />
        </div>}
        <span className={styles.name} title={path}>{path.split('/').at(-1)}</span>
        {unsaved ? <Tooltip label={w('unsaved')}><span className={styles.dot} role="img" aria-label={w('unsaved')} data-code-unsaved="" /></Tooltip> : null}
        {inCode || unsaved ? <button type="button" className={styles.save} disabled={!unsaved || file?.saving || Boolean(file?.theirs)} data-now={unsaved ? '' : undefined} onClick={() => void save()}>
          {file?.saving ? w('saving') : unsaved || !file ? w('save') : w('saved')}
        </button> : null}
        {inCode ? <Tooltip label={w(large ? 'smaller' : 'larger')}>
          <button type="button" className={fieldStyles.act} aria-label={w(large ? 'smaller' : 'larger')} onClick={() => enlarge(!large)}>
            {large ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        </Tooltip> : null}
      </div>
      <div className={styles.side}>
        {inCode ? <>
          <div className={styles.stage} style={{ aspectRatio: `${stage.w} / ${stage.h}` }} role="img" aria-label={w('preview')}>
            {project && clip && html != null
              ? <DraftPreview address={new URL(path, new URL(project.film, window.location.href)).href} clip={clip} at={(atMs - startMs) / 1000}
                  stage={stage} html={html} silent={w('silent')} onProblem={setProblem} onWord={goToWord} /> : null}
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
        </> : null}
        {file?.theirs ? (
          <p className={styles.note} role="status" data-code-elsewhere="">
            {w('elsewhere')} <button type="button" onClick={() => file.settle('theirs')}>{w('theirs')}</button>{' · '}
            <button type="button" onClick={() => file.settle('mine')}>{w('mine')}</button>
          </p>
        ) : null}
        {unread || file?.failed ? <p className={`${styles.note} ${styles.wrong}`} role="status">{file?.failed ?? w('unread')}</p> : null}
      </div>
      <div className={styles.edit}>
        {!inCode && file ? (
          <div className={styles.controls} data-code-controls="">
            {graphic ? <PartsList {...{ editor, now, graphic }} clip={now.clips[0]!} /> : <Note>{w(now.playing ? 'partsPlaying' : lost ? 'partsLost' : 'partsComing')}</Note>}
            <GraphicControls {...{ editor, now, file, graphic }} clip={now.clips[0]!} />
          </div>
        ) : null}
        <div ref={host} className={styles.code} hidden={!inCode} data-studio-host-panel="" data-code-editor="" />
      </div>
      {large || !clip ? null : <TemplateBar {...{ editor, now, clip }} span={now.clips[0]!} held={!file || unsaved || Boolean(file.saving || file.theirs)} />}
    </>
  );
}
