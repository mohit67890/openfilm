/**
 * A graphic's file open in the editor: its text as typed, what the file said when it was read, and what someone else
 * (the agent, another editor, the film's own undo) has made of it since. Kept while the app is open, so that a clip
 * picked again shows its code where it was left, with its undo; what is not saved is kept past that too, on this
 * computer, so that closing the app does not lose it.
 */
import { filmApi } from '@openfilm/film/page';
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
  /** Told when any of it changes. */
  changed: () => void = () => {};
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

  /** Written, as a step of the film's undo; refused when the file is not what was read here. Why it was not, or null. */
  async save(editor: typeof cut): Promise<string | null> {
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

  /** Changed from outside the editor (a control): one step of its undo. */
  put(text: string): void { this.model.pushStackElement(); this.#replace(text); this.model.pushStackElement(); }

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
