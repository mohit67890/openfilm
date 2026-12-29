import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlsOf, withValue } from './controls.ts';

const PAGE = `<!doctype html><title>Not on it</title>
<style>
  /* #111111 is not one */
  :root { --gold: #f6d49a; --edge: rgb(16 13 10 / 70%) }
  a:hover, #add { color: white; background: url(#fff) }
  .b { border: 1px solid #ABC; fill: #abc }
</style>
<!-- <p>nor this</p> -->
<div id="settle" data-at="4.60" style="color:#ABC">Settle &amp; go</div><div id="caSheet" data-in=".5"><img src="a.jpg"></div>
<p title="a > b">
  Two   lines
</p><p></p>
<script type="application/json">{"X": 1}</script>
<script type="module">
// When things happen, in seconds.
const OPEN = 7.5, LAST = [1, -2.5], f = (a) => a * 2, TWICE = OPEN * 2; // not the end
const $ = 'const FAKE = 1;', ink = '#0f0d0b', el = document.querySelector('#add');
const WIDE = 30;   // px
</script>`;

test('the words, colors, times and named numbers of a graphic, and nothing that only looks like one', () => {
  const said = controlsOf(PAGE).map((c) => [c.kind, c.name, c.value, c.at.length, c.group]);
  assert.deepEqual(said, [
    ['words', '', 'Settle & go', 1, ''], ['words', '', 'Two lines', 1, ''],
    ['color', 'Gold', '#f6d49a', 1, ''], ['color', 'Edge', 'rgb(16 13 10 / 70%)', 1, ''],
    ['color', 'Color', 'white', 1, ''], ['color', 'Border', '#ABC', 3, ''], ['color', '', '#0f0d0b', 1, ''],
    ['time', 'Settle & go', '4.60', 1, ''], ['time', 'Ca sheet · in', '.5', 1, ''],
    ['number', 'Open', '7.5', 1, 'not the end'], ['number', 'Last 1', '1', 1, 'not the end'], ['number', 'Last 2', '-2.5', 1, 'not the end'],
    ['number', 'Wide', '30', 1, 'px'],
  ]);
});

test('one changed is changed everywhere it is said, and the rest of the file is as it was', () => {
  const set = (name: string, value: string, html = PAGE) => withValue(html, controlsOf(html).find((c) => c.name === name || c.value === name)!, value);
  assert.equal(set('Border', '#123456'), PAGE.replaceAll(/#abc/gi, '#123456'));
  assert.equal(set('Last 2', '4'), PAGE.replace('-2.5', '4'));
  assert.equal(set('Settle & go', 'A < B & C'), PAGE.replace('Settle &amp; go', 'A &lt; B &amp; C'));
  /* emptied, it can be filled again */
  const empty = set('Settle & go', '');
  assert.equal(controlsOf(empty)[0]!.value, '');
  assert.equal(withValue(empty, controlsOf(empty)[0]!, 'Settle & go'), PAGE);
});
