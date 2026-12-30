// @ts-check
/**
 * What the film is posted with (`.openfilm/social.json`): up to three titles to choose from, and one description. The
 * project's, not a timeline's: asked of a timeline, a cover or a compound clip, it is the whole project's. The person
 * writes them in the project's details (the edit's DraftPanel) through the film library's routes (server.mjs:
 * `projects/<p>/social`), an agent with `openfilm film social` (plugin.json `actions`, actions.mjs). Each version in the
 * history keeps them with the film (history.mjs). Not among the manifest's `shares`: a film in the Community says nothing of them.
 */
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { HttpError, TOOL_DIR, readStore, writeAtomic } from 'openfilm/plugin-server';
import { compoundOuter } from './parts.mjs';

export const SOCIAL_FILE = `${TOOL_DIR}/social.json`;
/** How many titles, and the most characters of one and of the description (plugin.json says the same to agents). */
export const TITLES = 3;
const TITLE_MAX = 300, DESCRIPTION_MAX = 10_000;

/** @typedef {{ titles: string[], description: string }} Social */

/** @param {unknown} v */
const lineOf = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
/** @param {unknown} v */
const textOf = (v) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : '');

/** @param {any} raw @returns {Social} */
export const socialIn = (raw) => ({ titles: (Array.isArray(raw?.titles) ? raw.titles : []).map(lineOf).filter(Boolean).slice(0, TITLES), description: textOf(raw?.description) });

/** What the project's file says; nothing where it has none, or a damaged one; one that cannot be read now throws. @param {string} root @returns {Promise<Social>} */
export async function readSocial(root) {
  const text = await readStore(join(compoundOuter(root), SOCIAL_FILE));
  /** @type {any} */
  let raw = null;
  try { raw = JSON.parse(text ?? 'null'); } catch { /* damaged: nothing */ }
  return socialIn(raw);
}

/** Its titles (all of them, an empty one left out) or its description changed, what is not given kept. @param {string} root @param {Record<string, unknown>} patch @returns {Promise<Social>} */
export async function writeSocial(root, patch) {
  const next = await readSocial(root);
  if (patch.titles !== undefined) {
    if (!Array.isArray(patch.titles)) throw new HttpError(400, `titles: a list of up to ${TITLES}`);
    next.titles = patch.titles.map(lineOf).filter(Boolean);
    if (next.titles.length > TITLES) throw new HttpError(400, `titles: ${TITLES} at most`);
    if (next.titles.some((title) => title.length > TITLE_MAX)) throw new HttpError(400, `titles: ${TITLE_MAX} characters at most in each`);
  }
  if (patch.description !== undefined) {
    if (typeof patch.description !== 'string') throw new HttpError(400, 'description: a text');
    next.description = textOf(patch.description);
    if (next.description.length > DESCRIPTION_MAX) throw new HttpError(400, `description: ${DESCRIPTION_MAX} characters at most`);
  }
  const file = join(compoundOuter(root), SOCIAL_FILE);
  await mkdir(dirname(file), { recursive: true });
  /* what is empty is not written: joined with another person's, it is not over what they wrote (history.mjs joinState) */
  await writeAtomic(file, `${JSON.stringify({ ...(next.titles.length ? { titles: next.titles } : {}), ...(next.description ? { description: next.description } : {}) }, null, 2)}\n`);
  return next;
}

/** `openfilm film social`: said for an agent, once what it gives is written. @param {string} root @param {Record<string, unknown>} input */
export async function socialOf(root, input) {
  const social = input.titles === undefined && input.description === undefined ? await readSocial(root) : await writeSocial(root, input);
  return {
    ok: true, data: social,
    lines: [
      ...(social.titles.length ? social.titles.map((title, i) => `Title ${i + 1}: ${title}`) : ['No title yet.']),
      ...(social.description ? ['Description:', social.description] : ['No description yet.']),
    ],
  };
}
