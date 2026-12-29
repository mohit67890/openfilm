import { addPluginWords, lookup } from 'openfilm/studio';
import { filmSrcIsLibrary, isTextClip } from '@openfilm/film/page';
import type { CutClip, CutState, cut } from 'openfilm/workbench/cut';
import { CodeTab } from './CodeTab';
import { pathOf } from './draft';

addPluginWords('code', import.meta.glob('../i18n/*.json', { eager: true, import: 'default' }));
const languages = ['en', 'zh-CN', 'ja', 'ko', 'es'] as const;
const words = (key: string) => Object.fromEntries(languages.map((language) => [language, lookup(`plugin.code.${key}`, language)]));

/** A graphic of the project's own: not a page of the library's (words, a filter, a sticker), another timeline, or a page on the web. */
const ownPage = ({ kind, src }: CutClip) => kind === 'page' && !filmSrcIsLibrary(src) && !isTextClip(src)
  && !/^([a-z][a-z0-9+.-]*:|\/)/i.test(src) && !/(^|\/)film\.html$/.test(pathOf(src));

/** The code of the graphic in hand, a tab of Cut's inspector, and of the clip's right-click menu. */
export function register(plugin: string, editor: typeof cut) {
  editor.inspector.add({
    plugin, id: 'code', title: words('title'), menu: words('menu'),
    when: (clips) => clips.length === 1 && ownPage(clips[0]!),
    Section: ({ cut: now }: { cut: CutState }) => <CodeTab editor={editor} now={now} />,
  });
}
