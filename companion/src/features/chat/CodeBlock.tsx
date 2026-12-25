import { useMemo } from 'react';
import hljs from 'highlight.js/lib/common';
import github from 'highlight.js/styles/github-dark.css?inline';
import atom from 'highlight.js/styles/atom-one-dark.css?inline';
import tokyo from 'highlight.js/styles/tokyo-night-dark.css?inline';

// Scope the same local stylesheets as desktop so a preference event switches
// every block at once. No theme URLs or markup come from the preference API.
const styles = document.createElement('style');
styles.textContent = [
  [github, 'github-dark'], [atom, 'atom-one-dark'], [tokyo, 'tokyo-night-dark'],
].map(([css, theme]) => ':root[data-code-theme="' + theme + '"] { ' + css + ' }').join('\n');
document.head.appendChild(styles);

export default function CodeBlock({ language, code }: { language: string; code: string }) {
  const html = useMemo(() => hljs.getLanguage(language)
    ? hljs.highlight(code, { language }).value
    : hljs.highlightAuto(code).value, [code, language]);
  return <div className="my-4 min-w-0 overflow-hidden rounded-lg border border-gray-800 font-mono">
    <div className="bg-surface-panel px-4 py-2 text-xs font-semibold tracking-wider text-text-muted uppercase">{language || 'Code'}</div>
    <div className="hljs flex min-w-0 text-sm leading-relaxed">
      <span aria-hidden="true" className="code-line-numbers shrink-0 border-r border-gray-800/40 p-3 text-right whitespace-pre opacity-50 select-none">{code.split('\n').map((_, i) => i + 1).join('\n')}</span>
      <pre className="min-w-0 flex-1 overflow-x-auto p-3"><code dangerouslySetInnerHTML={{ __html: html }} /></pre>
    </div>
  </div>;
}
