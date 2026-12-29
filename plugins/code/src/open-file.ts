/**
 * A graphic's file open in the editor: its text as typed, what the file said when it was read, and what someone else
 * (the agent, another editor, the film's own undo) has made of it since. Kept while the app is open, so that a clip
 * picked again shows its code where it was left, with its undo; what is not saved is kept past that too, on this
 * computer, so that closing the app does not lose it.
 */
import { filmApi } from '@openfilm/film/page';
import { projectEvents } from 'openfilm/studio';
import type { editor as Editor } from 'monaco-editor/editor/editor.api';
import type { cut } from 'openfilm/workbench/cut';
import { monaco } from './monaco';

type Disk = { text: string; rev: string };

export class OpenFile {
  readonly model: Editor.ITextModel;
  /** Where the editor was in it: its scroll, its cursor, what was folded. */
  view: Editor.ICodeEditorViewState | null = null;
  /** The file by someone else, while there is text here that is not saved: which one stays is asked. */
  theirs: Disk | null = null;
  /** A write on its way, and why the last one failed. */
  saving = false;
  failed: string | null = null;
  /** Whether all that is not saved was made by a control: that is saved by itself, code being typed never is. */
  #own = false;
  #heard = new Set<() => void>();
  /** The file as last read or written here, and that text as the model gives it (its line ends made one kind). */
  #base: Disk;
  #saved: string;
  #kept: number | undefined;

  constructor(readonly projectId: string, readonly path: string, disk: Disk) {
    this.model = monaco.editor.createModel(disk.text, 'html');
    this.#base = disk;
    this.#saved = this.model.getValue();
    const kept = this.#read();
    if (kept && kept.text !== this.#saved) {
      /* what was typed over another version of the file than this one: which stays is asked, as for a change made now */
      if (kept.over !== disk.text) this.theirs = disk;
      this.#replace(kept.text);
    }
    this.#keep();
    this.model.onDidChangeContent(() => { this.#keep(); this.changed(); });
  }

  /** Told when any of it changes; returns the way to stop. */
  follow(listener: () => void): () => void {
    if (!this.#heard.size) this.#watch();
    this.#heard.add(listener);
    return () => { this.#heard.delete(listener); if (!this.#heard.size) this.#unwatch(); };
  }
  /* changed by someone else: a file outside this timeline's folder is not told of here, and is read again on coming back */
  #unwatch: () => void = () => {};
  #watch(): void {
    const reread = () => { void this.reread().catch(() => null); };
    const stop = projectEvents(this.projectId, (event) => { if (event.type === 'files' && (!event.paths || event.paths.includes(this.path) || this.path.startsWith('../'))) reread(); });
    window.addEventListener('focus', reread);
    this.#unwatch = () => { stop(); window.removeEventListener('focus', reread); };
  }
  changed(): void { for (const listener of [...this.#heard]) listener(); }

  /** The file as it is in the film: without what is typed and not saved. */
  get saved(): string { return this.#saved; }
  get unsaved(): boolean { return this.model.getValue() !== this.#saved; }

  /** The file as it is now: taken up, unless there is text here it would write over. */
  seen(disk: Disk): void {
    if (disk.rev === (this.theirs ?? this.#base).rev) return;
    if (this.unsaved && disk.text !== this.model.getValue() && disk.text !== this.#base.text) this.theirs = disk;
    else { this.theirs = null; this.#take(disk, !this.unsaved); }
    this.changed();
  }

  async reread(): Promise<void> { this.seen(await filmApi.readPage(this.projectId, this.path)); }

  /** One of the two versions kept: theirs put here (undone as typing is), or this one, which Save then writes over theirs. */
  settle(which: 'theirs' | 'mine'): void {
    const theirs = this.theirs;
    if (!theirs) return;
    this.theirs = null;
    this.#take(theirs, which === 'theirs');
    this.#keep();
    this.changed();
  }

  /** Written, as a step of the film's undo; refused when the file is not what was read here (`failed` says why). */
  async save(editor: typeof cut): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    this.changed();
    do this.failed = await this.#write(editor).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
    while (!this.failed && this.#own && this.unsaved && !this.theirs);
    this.saving = false;
    this.changed();
  }

  /**
   * Changed by a control: `make` is given the file as it is by now (undone, or changed by the control before, a moment
   * ago) and says what it is to be, or null to leave it. Kept at once, unless there is code here not saved yet: then it
   * is one more change of that.
   */
  async change(editor: typeof cut, make: (html: string) => string | null): Promise<void> {
    if (!this.unsaved) { this.#own = true; await this.reread().catch(() => null); }
    const next = make(this.model.getValue());
    if (next === null) return;
    this.#put(next);
    if (this.#own) await this.save(editor);
  }

  /** Code is typed from here on: it waits for Save. */
  typed(): void { this.#own = false; }

  async #write(editor: typeof cut): Promise<string | null> {
    if (!this.unsaved || this.theirs) return null;
    const text = this.model.getValue();
    const wrong = await editor.edit([], [{ path: this.path, text, was: this.#base }]);
    const disk = await filmApi.readPage(this.projectId, this.path).catch(() => null);
    if (wrong) {
      if (disk) this.seen(disk);
      return this.theirs ? null : wrong;
    }
    this.#base = { text, rev: disk?.text === text ? disk.rev : '' };
    this.#saved = text;
    this.#keep();
    if (disk) this.seen(disk);
    this.changed();
    return null;
  }

  /** One step of the editor's undo. */
  #put(text: string): void { this.model.pushStackElement(); this.#replace(text); this.model.pushStackElement(); }

  #take(disk: Disk, show: boolean): void {
    this.#base = disk;
    this.#saved = disk.text.replace(/\r\n|\r|\n/g, this.model.getEOL()).replace(/^\uFEFF/, '');
    if (show) this.#replace(disk.text);
  }

  #replace(text: string): void {
    if (this.model.getValue() === text) return;
    this.model.pushEditOperations([], [{ range: this.model.getFullModelRange(), text }], () => null);
  }

  get #key(): string { return `openfilm.code:${this.projectId}:${this.path}`; }

  #read(): { text: string; over: string } | null {
    try { return JSON.parse(localStorage.getItem(this.#key) ?? 'null') as { text: string; over: string } | null; } catch { return null; }
  }

  #keep(): void {
    window.clearTimeout(this.#kept);
    this.#kept = window.setTimeout(() => {
      try {
        if (this.unsaved) localStorage.setItem(this.#key, JSON.stringify({ text: this.model.getValue(), over: this.#base.text }));
        else localStorage.removeItem(this.#key);
      } catch { /* no room to keep it in: it is kept while the app is open */ }
    }, 300);
  }
}

/* ponytail: every file opened stays open until the app closes (a few dozen KB each); let the oldest go if that grows */
const open = new Map<string, Promise<OpenFile>>();

export function openFile(projectId: string, path: string): Promise<OpenFile> {
  const key = `${projectId}\0${path}`;
  const known = open.get(key);
  if (known) return known.then(async (file) => { await file.reread().catch(() => null); return file; });
  const opening = filmApi.readPage(projectId, path).then((disk) => new OpenFile(projectId, path, disk));
  open.set(key, opening);
  opening.catch(() => open.delete(key));
  return opening;
}
