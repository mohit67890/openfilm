import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alongWith, follows, later, likely, numbersOf, renamed, rowsOf, unitsOf } from './parts.ts';
import type { Part } from './scan.ts';

const PAGE = `<p id="a1" data-at="4.60" data-ink="7.5 1.2" data-name="Take 5">Since 2016</p>
<script type="module">
const FADE = [9.2, 9.65], ROW = [1, 2, 3], SPAN = [10, 40]; // 12 in all
const id = 'v0.5', w = x3 * .25;
</script>`;
const numbers = numbersOf(PAGE), units = unitsOf(PAGE, numbers);
const said = (some: number[][]) => some.map((unit) => unit.map((i) => numbers[i]!.text).join('–'));

test("the numbers a script reckons with, a fade's two ends as one, and not what only looks like one", () => {
  assert.deepEqual(said(units), ['4.60', '7.5', '1.2', '9.2–9.65', '1', '2', '3', '10', '40', '.25']);
  assert.deepEqual(said(likely(units, numbers, 9.3)), ['9.2–9.65', '10']);
  assert.deepEqual(said(likely(units, numbers, 2, 7.4)), ['9.2–9.65', '10'], 'on a clock 7.4 s late');
});

test('a number made later changes nothing else of the file, and a fade stays as long', () => {
  const fade = units[3]!, moved = later(PAGE, fade, .5);
  assert.equal(moved, PAGE.replace('[9.2, 9.65]', '[9.7, 10.15]'));
  assert.equal(later(moved, fade, -.5), PAGE);
  assert.equal(later(PAGE, units[0]!, -9), PAGE.replace('4.60', '0'), 'never before the start');
});

test('what a change took along is told from what stayed, and from the ends of the stretch looked at', () => {
  const part = (loc: string, ...runs: [number, number][]): Part => ({ loc, kind: 'text', label: loc, runs });
  const before = [part('#a', [2, 5]), part('#b', [2.2, 5]), part('#c', [1, 6]), part('#d', [2.1, 3])];
  const after = [part('#a', [2.5, 5]), part('#b', [2.7, 5]), part('#c', [1, 6]), part('#d', [2.1, 3])];
  assert.equal(follows(after, '#a', 'from', 2, .5), true);
  assert.equal(follows(after, '#a', 'to', 5, .5), false);
  assert.deepEqual(alongWith(before, after, '#a', .5, [.5, 4.5]), ['#b']);
});

test('bars that are on screen together are in rows of their own, the first free one taken again', () => {
  const part = (loc: string, ...runs: [number, number][]): Part => ({ loc, kind: 'text', label: loc, runs });
  assert.deepEqual(rowsOf([part('a', [0, 2], [4, 5]), part('b', [1, 3]), part('c', [2, 4])]).map((b) => [b.part.loc, b.run, b.row]), [['a', 0, 0], ['b', 0, 1], ['c', 0, 0], ['a', 1, 0]]);
});

test('words changed on the picture name their part, the one of several alike that was changed', () => {
  const part = (loc: string, kind: Part['kind'] = 'text'): Part => ({ loc, kind, label: 'was', runs: [[0, 1]] });
  const names = renamed([part('#a'), part('p'), part('p#2'), part('#pic', 'picture'), part('#moved')],
    [{ at: '#a', text: 'New\n words' }, { at: 'p', n: 2, text: 'Second' }, { at: '#pic', text: 'no' }, { at: '#moved' }]).map((one) => one.label);
  assert.deepEqual(names, ['New words', 'was', 'Second', 'was', 'was']);
});
