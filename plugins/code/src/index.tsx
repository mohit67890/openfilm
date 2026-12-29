import { addPluginWords, lookup } from 'openfilm/studio';
import { filmSrcIsLibrary, isTextClip } from '@openfilm/film/page';
import type { CutClip, CutState, cut } from 'openfilm/workbench/cut';
import { CodeTab } from './CodeTab';
import { LaneHead, PartsLane, lane } from './PartsLane';
import { PartTimes } from './PartTimes';
import { pathOf } from './draft';

addPluginWords('code', import.meta.glob('../i18n/*.json', { eager: true, import: 'default' }));
const languages = ['en', 'zh-CN', 'ja', 'ko', 'es'] as const;
const words = (key: string) => Object.fromEntries(languages.map((language) => [language, lookup(`plugin.code.${key}`, language)]));

/** A graphic of the project's own: not a page of the library's (words, a filter, a sticker), another timeline, or a page on the web. */
const ownPage = ({ kind, src }: CutClip) => kind === 'page' && !filmSrcIsLibrary(src) && !isTextClip(src)
  && !/^([a-z][a-z0-9+.-]*:|\/)/i.test(src) && !/(^|\/)film\.html$/.test(pathOf(src));

/**
 * The graphic in hand in Cut: what is on it and when, a tab of the inspector (and of the clip's right-click menu) and
 * bars under it on the timeline; when one part of it comes and goes, over that part's look; and its code.
 */
export function register(plugin: string, editor: typeof cut) {
  editor.inspector.add({
    plugin, id: 'code', title: words('title'), menu: words('menu'),
    when: (clips) => clips.length === 1 && ownPage(clips[0]!),
    Section: ({ cut: now }: { cut: CutState }) => <CodeTab editor={editor} now={now} />,
  });
  editor.inspector.add({
    plugin, id: 'part', title: words('title'), within: 'part',
    when: (clips) => clips.length === 1 && ownPage(clips[0]!),
    Section: ({ cut: now }: { cut: CutState }) => (now.part ? <PartTimes editor={editor} now={now} /> : null),
  });
  const Body = (shown: { cut: CutState; clip: CutClip; pxPerMs: number }) => <PartsLane editor={editor} {...shown} />;
  lane.changed = () => { editor.lanes.add({ plugin, id: 'parts', height: lane.height, when: ownPage, Head: LaneHead, Body }); };
  lane.changed();
}
