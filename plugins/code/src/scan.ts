/**
 * When each thing on a graphic is on screen: its frames are run through once, out of sight, and the page looked at after
 * each. However it was written (times on its elements, in its script, worked out), what it shows is known from that.
 */

/** A thing on a graphic a person would name: words, a picture, or a canvas its script draws on. */
export interface Part {
  /** Its selector in the page, as the picture's own (plugins/film/server/stage.js `locOf`): `cut.pick` takes it. */
  loc: string;
  kind: 'text' | 'picture' | 'drawing';
  /** What it says, or is (its `alt`, its file). */
  label: string;
  /** When it is on screen, in the page's own seconds. */
  runs: [from: number, to: number][];
}
export interface Scan { duration: number; parts: Part[] }

interface Ask {
  /** Frames a second: a run starts and ends on one. */
  fps: number;
  /** Only this stretch of it, s. */
  from?: number; to?: number;
  /** How long a page with no length of its own is, s. */
  length: number;
}

/** How long to look, ms: a page slow to draw is looked at in larger steps, its runs still found to the frame. */
const BUDGET_MS = 2500;
/** How long until it is given up, ms. */
const GIVE_UP_MS = 20_000;

/**
 * Runs in the page before its own scripts, as text. A page out of sight may never be drawn, and what waits for a drawing
 * (a picture's `decode`, an animation frame: often what its `ready` waits for) would then wait for ever.
 */
function undrawn() {
  window.requestAnimationFrame = (go) => window.setTimeout(() => go(performance.now()), 16);
  window.cancelAnimationFrame = (id) => window.clearTimeout(id);
  HTMLImageElement.prototype.decode = function decode() {
    return new Promise((done, fail) => {
      const end = () => (this.naturalWidth ? done() : fail(new DOMException('The picture cannot be read.', 'EncodingError')));
      if (this.complete) end(); else for (const how of ['load', 'error']) this.addEventListener(how, end, { once: true });
    });
  };
}

/** Runs in the page, as text: nothing of this module is there. */
async function look(id: string, origin: string, budget: number, { fps, from = 0, to = Infinity, length }: Ask) {
  const tell = (said: object) => parent.postMessage({ source: 'openfilm-parts', id, ...said }, origin);
  type Film = { frame: (t: number, how: object) => unknown; ready?: Promise<unknown>; duration?: number };
  /* only where things are is asked, not what a canvas is painted with, which is most of the work */
  for (const context of [window.WebGLRenderingContext, window.WebGL2RenderingContext, window.CanvasRenderingContext2D, window.OffscreenCanvasRenderingContext2D]) {
    for (const op of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawImage', 'fill', 'stroke', 'fillRect', 'strokeRect', 'fillText', 'strokeText', 'putImageData']) {
      if (context && op in context.prototype) (context.prototype as unknown as Record<string, unknown>)[op] = () => {};
    }
  }
  /* (not setTimeout: a page out of sight has its timers held back) */
  const pause = () => new Promise<void>((go) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); go(); }; c.port2.postMessage(0); });
  try {
    const said = () => (window as unknown as { film?: Film }).film;
    let broken = '';
    addEventListener('error', (e) => { broken ||= e.message || 'error'; });
    while (typeof said()?.frame !== 'function') { if (broken) throw new Error(broken); await new Promise((go) => setTimeout(go, 10)); }
    const film = said()!;
    await film.ready;
    /* a frame just made may have no size yet: everything would be off its picture, and the graphic have nothing on it */
    while (!innerWidth || !innerHeight) await new Promise((go) => setTimeout(go, 10));
    const duration = Number(film.duration) > 0 && Number.isFinite(film.duration) ? Number(film.duration) : length;
    const first = Math.max(0, Math.floor(from * fps)), last = Math.min(Math.ceil(to * fps), Math.ceil(duration * fps - 1e-6) - 1);
    let since = performance.now();
    const draw = async (f: number) => {
      if (performance.now() - since > 10) { await pause(); since = performance.now(); }
      await film.frame(Math.min(f / fps, duration - 1e-3), { sample: 0, samples: 1, preview: true });
    };

    const own = (el: Element) => [...el.childNodes].some((n) => n.nodeType === 3 && (n as Text).data.trim());
    const kinds: Record<string, Part['kind']> = { img: 'picture', image: 'picture', video: 'picture', canvas: 'drawing' };
    /** Cut away by its own clip-path: a reveal not begun, or over. */
    const cutAway = (el: Element) => {
      const path = getComputedStyle(el).clipPath, inset = /^inset\(([^)]*?)(?: round [^)]*)?\)$/.exec(path)?.[1];
      if (!inset) return /^circle\(0(?:px|%)?[ )]/.test(path);
      const [top, right = top, bottom = top, left = right] = inset.trim().split(/\s+/) as [string, string?, string?, string?];
      const box = el as HTMLElement, w = box.offsetWidth || el.getBoundingClientRect().width, h = box.offsetHeight || el.getBoundingClientRect().height;
      const px = (v: string, whole: number) => parseFloat(v) * (v.endsWith('%') ? whole / 100 : 1);
      return px(top, h) + px(bottom, h) >= h - 1 || px(left, w) + px(right, w) >= w - 1;
    };
    const visible = (el: Element) => {
      if (!el.isConnected || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) return false;
      let seen = 1;
      for (let e: Element | null = el; e; e = e.parentElement) {
        seen *= Number(getComputedStyle(e).opacity);
        if (seen < .05 || cutAway(e)) return false;
      }
      return true;
    };
    /** What a leaf is a part of to a person: the line a word of it is in, the word its letters make. */
    const small = (el: Element) => own(el) && el.textContent!.trim().length < 3;
    const wholes = new WeakMap<Element, Element>();
    const wholeOf = (leaf: Element) => {
      let whole = wholes.get(leaf);
      if (whole) return whole;
      whole = leaf;
      for (let e = leaf.parentElement; e && e !== document.body; e = e.parentElement) if (own(e)) whole = e;
      const around = whole.parentElement;
      if (around && around !== document.body && small(whole) && [...around.children].filter(small).length > 2) whole = around;
      wholes.set(leaf, whole);
      return whole;
    };
    const stepOf = (el: Element) => {
      const classes = [...el.classList].filter((c) => /^[A-Za-z_][\w-]*$/.test(c)).slice(0, 3), named = el.localName + classes.map((c) => `.${CSS.escape(c)}`).join('');
      const same = [...el.parentElement!.children].filter((c) => c.tagName === el.tagName);
      return same.filter((c) => classes.every((k) => c.classList.contains(k))).length === 1 ? named : `${named}:nth-of-type(${same.indexOf(el) + 1})`;
    };
    const selectorOf = (el: Element): string => {
      if (el.id && document.querySelectorAll(`#${CSS.escape(el.id)}`).length === 1) return `#${CSS.escape(el.id)}`;
      const up = el.parentElement;
      return !up || el === document.body ? el.localName : `${up === document.body ? 'body' : selectorOf(up)} > ${stepOf(el)}`;
    };
    const locs = new WeakMap<Element, string>();
    const locOf = (el: Element) => {
      let loc = locs.get(el);
      if (loc) return loc;
      loc = selectorOf(el);
      const all = [...document.querySelectorAll(loc)];
      if (all.length > 1) loc += `#${all.indexOf(el) + 1}`;
      locs.set(el, loc);
      return loc;
    };

    interface Thing { kind: Part['kind']; label: string; leaves: Set<Element>; runs: [number, number][] }
    const things = new Map<string, Thing>();
    const see = (f: number, step: number) => {
      for (const el of document.body.querySelectorAll('*')) {
        const kind = kinds[el.localName] ?? (own(el) ? 'text' : null);
        /* a canvas without a name (a shadow its script lays under a word) is nothing to a person */
        if (!kind || (kind === 'drawing' && !el.id && !el.hasAttribute('aria-label')) || el.closest('script, style, defs, noscript, template') || !visible(el)) continue;
        const whole = kind === 'text' ? wholeOf(el) : el, loc = locOf(whole);
        let thing = things.get(loc);
        if (!thing) things.set(loc, thing = { kind, label: '', leaves: new Set(), runs: [] });
        thing.leaves.add(el);
        thing.label = (kind === 'text' ? (whole as HTMLElement).innerText ?? whole.textContent ?? ''
          : kind === 'drawing' ? el.getAttribute('aria-label') || el.id.replace(/[-_]+|(?<=[a-z])(?=[A-Z])/g, ' ').replace(/^./, (c) => c.toUpperCase())
          : el.getAttribute('alt') || decodeURIComponent(((el as HTMLImageElement).currentSrc || el.getAttribute('href') || '').split(/[?#]/)[0]!.split('/').at(-1)!)).replace(/\s+/g, ' ').trim().slice(0, 80);
        const run = thing.runs.at(-1);
        if (run && f - run[1] <= step) run[1] = f; else thing.runs.push([f, f]);
      }
    };

    /* how long its frames take, asked of a few across it: the steps it is gone through in */
    const count = last - first + 1, began = performance.now();
    for (let i = 0; i < Math.min(6, count - 1); i++) await draw(first + Math.floor((i / 6) * count));
    const step = Math.min(Math.round(fps), Math.max(3, Math.ceil((count * (performance.now() - began)) / 6 / budget)));
    for (let f = first; f <= last; f += step) { await draw(f); see(f, step); }
    /* each start and end, to the frame */
    const on = (thing: Thing) => [...thing.leaves].some(visible);
    if (count > 1) for (const thing of things.values()) for (const run of thing.runs) {
      for (let lo = Math.max(first - 1, run[0] - step), hi = run[0]; ;) {
        if (hi - lo <= 1) { run[0] = hi; break; }
        const mid = (lo + hi) >> 1; await draw(mid);
        if (on(thing)) hi = mid; else lo = mid;
      }
      for (let lo = run[1], hi = Math.min(last + 1, run[1] + step); ;) {
        if (hi - lo <= 1) { run[1] = lo; break; }
        const mid = (lo + hi) >> 1; await draw(mid);
        if (on(thing)) lo = mid; else hi = mid;
      }
    }
    tell({ scan: { duration, parts: [...things].map(([loc, { kind, label, runs }]) => ({ loc, kind, label, runs: runs.map(([a, b]) => [a / fps, (b + 1) / fps]) })) } });
  } catch (e) { tell({ wrong: String((e as Error)?.message ?? e) }); }
}

/** One page at a time: a graphic heavy to draw is not run twice at once. */
let turn: Promise<unknown> = Promise.resolve();

/** `html` looked at as if it were the page at `address` (what it names beside it is found there), nothing saved. */
export function scan(address: string, html: string, stage: { w: number; h: number }, ask: Ask, signal?: AbortSignal): Promise<Scan> {
  const next = turn.then(() => run(address, html, stage, ask, signal));
  turn = next.catch(() => null);
  return next;
}

function run(address: string, html: string, stage: { w: number; h: number }, ask: Ask, signal?: AbortSignal): Promise<Scan> {
  return new Promise((done, fail) => {
    if (signal?.aborted) { fail(new Error('stopped')); return; }
    const src = new URL(address), id = Math.random().toString(36).slice(2), frame = document.createElement('iframe');
    src.searchParams.set('film-draft', '1');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.dataset.codeScan = '';
    frame.style.cssText = `position:fixed;left:0;top:0;width:${stage.w}px;height:${stage.h}px;border:0;visibility:hidden;pointer-events:none;z-index:-1`;
    const end = (then: () => void) => { window.clearTimeout(timer); window.removeEventListener('message', hear); signal?.removeEventListener('abort', stop); frame.remove(); then(); };
    const stop = () => end(() => fail(new Error('stopped')));
    const timer = window.setTimeout(() => end(() => fail(new Error('the graphic takes too long to look through'))), GIVE_UP_MS);
    const hear = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || event.origin !== src.origin) return;
      const said = event.data as { source?: string; type?: string; id?: string; scan?: Scan; wrong?: string } | null;
      if (said?.source === 'openfilm-film' && said.type === 'draft-ready') {
        const own = `<script>(${look.toString()})(${[id, window.location.origin, BUDGET_MS, ask].map((v) => JSON.stringify(v)).join(',')})</script>`;
        frame.contentWindow!.postMessage({ source: 'openfilm-studio', type: 'draft', html: html.replace(/^\s*(?:<!doctype[^>]*>)?/i, (start) => `${start}<script>(${undrawn.toString()})()</script>`) + own }, src.origin);
      } else if (said?.source === 'openfilm-parts' && said.id === id) {
        const { scan: found, wrong } = said;
        end(() => (found ? done(found) : fail(new Error(wrong))));
      }
    };
    window.addEventListener('message', hear);
    signal?.addEventListener('abort', stop);
    frame.src = src.href;
    document.body.append(frame);
  });
}
