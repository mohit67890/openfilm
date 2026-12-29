/**
 * What a graphic's parts (scan.ts) are to its file: the numbers of it that a part's coming and going may hang on, and
 * what a change of one did.
 *
 * Pure: no DOM, so `node --test` runs it.
 */
import type { Part } from './scan';

/** A part's coming (`from`) or going (`to`), in one of its runs. */
export type Side = 'from' | 'to';

/** A number written in the file: where, and as it is written. */
export interface Written { at: number; text: string }

const NUMBER = /(?<![\w.#$])-?(?:\d+\.?\d*|\.\d+)(?![\w.%])/g;

/** The numbers of a page's own scripts (not in their words or comments) and of its elements' `data-…`. */
export function numbersOf(html: string): Written[] {
  const found: Written[] = [];
  const take = (text: string, start: number) => { for (const n of text.matchAll(NUMBER)) found.push({ at: start + n.index, text: n[0] }); };
  for (const script of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (/\ssrc\s*=|\stype\s*=\s*["']?(?!module|text\/javascript)[\w/]/i.test(script[1]!)) continue;
    take(script[2]!.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, (quiet) => quiet.replace(/[^\n]/g, ' ')), script.index + script[0].indexOf('>') + 1);
  }
  for (const attr of html.matchAll(/\sdata-[\w-]+\s*=\s*(?:"([-\d.\s]+)"|'([-\d.\s]+)')/g)) take(attr[1] ?? attr[2]!, attr.index + attr[0].length - 1 - (attr[1] ?? attr[2]!).length);
  return found.sort((a, b) => a.at - b.at);
}

/** The numbers moved as one, by their places: each alone, but a fade's `[from, to]` together (one end moved past the other would turn it round). */
export function unitsOf(html: string, numbers: readonly Written[]): number[][] {
  const units: number[][] = [];
  for (let i = 0; i < numbers.length; i++) {
    const a = numbers[i]!, b = numbers[i + 1], long = b ? Number(b.text) - Number(a.text) : 0;
    const pair = b && long > 0 && long <= 2 && /\[\s*$/.test(html.slice(0, a.at).slice(-9)) && /^\s*,\s*$/.test(html.slice(a.at + a.text.length, b.at)) && /^\s*\]/.test(html.slice(b.at + b.text.length).slice(0, 9));
    units.push(pair ? [i, ++i] : [i]);
  }
  return units;
}

/** How far a part's coming may be from the number it hangs on, s: it begins a little before its word, or fades after. */
const REACH = 1.3;

/** Of `units`, those that second `at` may hang on, the likeliest first; `late`: how far the graphic's own clock runs from its page's. */
export function likely(units: readonly number[][], numbers: readonly Written[], at: number, late = 0): number[][] {
  return units.map((unit) => ({ unit, off: Math.min(...unit.map((i) => Math.abs(Number(numbers[i]!.text) - late - at))), first: Number(numbers[unit[0]!]!.text) }))
    .filter((u) => u.first > 0 && u.off <= REACH).sort((a, b) => a.off - b.off).slice(0, 16).map((u) => u.unit);
}

/** The file with those of its numbers `by` more (to a hundredth). */
export function later(html: string, which: readonly number[], by: number): string {
  const numbers = numbersOf(html);
  let text = html;
  for (const i of [...which].sort((a, b) => b - a)) {
    const n = numbers[i]!;
    text = text.slice(0, n.at) + String(Math.max(0, Math.round((Number(n.text) + by) * 100) / 100)) + text.slice(n.at + n.text.length);
  }
  return text;
}

/** Whether `side` of the run that had it at `at` is `by` later among `runs`. */
const wentBy = (runs: Part['runs'], side: Side, at: number, by: number) => {
  const ends = runs.map((run) => run[side === 'from' ? 0 : 1]);
  return !ends.some((end) => Math.abs(end - at) < .02) && ends.some((end) => Math.abs(end - at - by) < .11);
};

/** Whether a change of `by` seconds took that coming or going along with it. */
export const follows = (after: readonly Part[], loc: string, side: Side, at: number, by: number): boolean => {
  const part = after.find((p) => p.loc === loc);
  return Boolean(part && wentBy(part.runs, side, at, by));
};

/** What else came or went with it, in the stretch looked at again (its two ends are no one's coming or going). */
export function alongWith(before: readonly Part[], after: readonly Part[], but: string, by: number, [from, to]: readonly [number, number]): string[] {
  const inside = (second: number) => Math.min(second, second + by) > from + .1 && Math.max(second, second + by) < to - .1;
  return before.filter((part) => part.loc !== but && part.runs.some((run) => (['from', 'to'] as const).some((side) => {
    const at = run[side === 'from' ? 0 : 1];
    return inside(at) && follows(after, part.loc, side, at, by);
  }))).map((part) => part.label);
}

/** The row each run is drawn in, by part and run: the first that is free by then, so that few are needed. */
export function rowsOf(parts: readonly Part[]): { part: Part; run: number; row: number }[] {
  const free: number[] = [];
  return parts.flatMap((part) => part.runs.map((_, run) => ({ part, run }))).sort((a, b) => a.part.runs[a.run]![0] - b.part.runs[b.run]![0]).map(({ part, run }) => {
    const [from, to] = part.runs[run]!;
    let row = free.findIndex((until) => until <= from + 1e-6);
    if (row < 0) row = free.length;
    free[row] = to;
    return { part, run, row };
  });
}

/** The run of a part that is on at `second`, else the nearest to it. */
export function runAt(part: Part, second: number): number {
  const away = part.runs.map(([from, to]) => Math.max(from - second, second - to, 0));
  return away.indexOf(Math.min(...away));
}

/** The part picked on the picture: itself, the first in it, or the one it is in. */
export function partOf(parts: readonly Part[], loc: string): Part | undefined {
  return parts.find((p) => p.loc === loc) ?? parts.find((p) => p.loc.startsWith(`${loc} > `)) ?? parts.find((p) => loc.startsWith(`${p.loc} > `));
}

/** The parts as the film says them: words changed on the picture are kept with the clip, not in the graphic's file. */
export function renamed(parts: readonly Part[], overrides: readonly { at: string; n?: number; text?: string }[]): Part[] {
  return parts.map((part) => {
    const text = part.kind === 'text' ? overrides.findLast((o) => o.text && part.loc === (o.n ? `${o.at}#${o.n}` : o.at))?.text : undefined;
    return text ? { ...part, label: text.replace(/\s+/g, ' ').trim().slice(0, 80) } : part;
  });
}
