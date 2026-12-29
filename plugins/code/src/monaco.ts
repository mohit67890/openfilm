/**
 * Monaco, loaded the first time a graphic's code is shown: the editor with its own commands (find, folding, several
 * cursors…), and the colouring of a web page's three languages. Its language services (a megabyte each, a worker each)
 * are left out: the page itself says what is wrong, in the preview.
 */
import * as monaco from 'monaco-editor/editor/editor.api';
import 'monaco-editor/features/register.all';
import 'monaco-editor/languages/definitions/html/register';
import 'monaco-editor/languages/definitions/css/register';
import 'monaco-editor/languages/definitions/javascript/register';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

/* on the inspector's own ground, in either theme */
const clear = { 'editor.background': '#00000000', 'editorGutter.background': '#00000000', 'editor.lineHighlightBorder': '#00000000' };
monaco.editor.defineTheme('openfilm-light', { base: 'vs', inherit: true, rules: [], colors: { ...clear, 'editor.lineHighlightBackground': '#0000000a' } });
monaco.editor.defineTheme('openfilm-dark', { base: 'vs-dark', inherit: true, rules: [], colors: { ...clear, 'editor.lineHighlightBackground': '#ffffff0a' } });
const followTheme = () => monaco.editor.setTheme(document.documentElement.dataset.theme === 'dark' ? 'openfilm-dark' : 'openfilm-light');
followTheme();
new MutationObserver(followTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

export { monaco };
