import { Fragment, lazy, memo, Suspense, type ReactNode } from 'react';

const CodeBlock = lazy(() => import('./CodeBlock'));

// Mirror Kallamo's dialogue markers on each line. Leave spans in the tree so
// preference changes recolor existing and streaming messages without reparsing.
function inline(text: string, depth = 0): ReactNode {
  if (!text || depth >= 8) return text;
  const pattern = /`[^`\n]+`|\[[^\]\n]+\]\((?:https?:\/\/|mailto:)[^\s)]+\)|"[^"\n]+"|“[^“”\n]+”|«[^«»\n]+»|\*\*(?!\s).+?(?<!\s)\*\*|\*(?![\s*])[^*\n]+?(?<!\s)\*/g;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const token = match[0];
    const key = match.index;
    if (key > cursor) nodes.push(text.slice(cursor, key));
    if (token.startsWith('`')) {
      nodes.push(<code key={key} className="rounded border border-gray-700/60 bg-surface-hover px-1.5 py-0.5 font-mono text-xs text-accent">{token.slice(1, -1)}</code>);
    } else if (token.startsWith('[')) {
      const split = token.indexOf('](');
      nodes.push(<a key={key} href={token.slice(split + 2, -1)} target="_blank" rel="noopener noreferrer" className="text-accent underline">{token.slice(1, split)}</a>);
    } else if (token.startsWith('**')) {
      nodes.push(<strong key={key}>{inline(token.slice(2, -2), depth + 1)}</strong>);
    } else if (token.startsWith('*')) {
      nodes.push(<em key={key}>{inline(token.slice(1, -1), depth + 1)}</em>);
    } else {
      nodes.push(<span key={key} className="dialogue" data-mark={token[0] === '«' ? 'guillemets' : 'quotes'}>{token[0]}{inline(token.slice(1, -1), depth + 1)}{token.at(-1)}</span>);
    }
    cursor = key + token.length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

function dialogueLine(line: string) {
  // A leading dash opens speech. Spaced dashes alternate narration and dialogue.
  // Mid-line dashes require a closing partner. Code and link URLs stay literal.
  return line.split(/(`[^`]*`|\[[^\]]+\]\((?:https?:\/\/|mailto:)[^\s)]+\))/).map((part, index) => {
    if (index % 2) return <Fragment key={index}>{inline(part)}</Fragment>;
    const lead = index === 0 && /^(\s*[—–]\s*)(.*)$/.exec(part);
    if (lead) return <Fragment key={index}>{lead[1]}{lead[2].split(/(\s[—–](?=\s|$)\s*)/).map((piece, i) =>
      i % 4 === 0 && piece.trim() ? <span key={i} className="dialogue" data-mark="dash">{inline(piece)}</span>
        : <Fragment key={i}>{inline(piece)}</Fragment>)}</Fragment>;
    return <Fragment key={index}>{part.split(/((?<=^|\s)[—–][^—–]+[—–](?=\s|[.,;:!?…]|$))/).map((piece, i) =>
      i % 2 ? <Fragment key={i}>{piece[0]}<span className="dialogue" data-mark="dash">{inline(piece.slice(1, -1))}</span>{piece.at(-1)}</Fragment>
        : <Fragment key={i}>{inline(piece)}</Fragment>)}</Fragment>;
  });
}

const headingStyle = [
  '', 'text-lg font-bold text-text-primary border-b border-gray-800 pb-2 mt-6 mb-3',
  'text-base font-bold text-text-primary border-b border-gray-800 pb-1 mt-6 mb-2',
  'text-sm font-bold text-accent uppercase tracking-wider mt-5 mb-2',
  'text-sm font-bold text-accent mt-4 mb-2', 'text-sm font-semibold mt-4 mb-2',
  'text-xs font-semibold text-gray-300 uppercase tracking-wider mt-3 mb-1',
];

function renderBlock(block: string, key: number) {
  const fence = block.match(/^```([\w-]*)[ \t]*\n?([\s\S]*?)```$/);
  if (fence) return <Suspense key={key} fallback={<pre className="overflow-x-auto">{fence[2]}</pre>}>
    <CodeBlock language={fence[1]} code={fence[2].trim()} />
  </Suspense>;
  if (/^(?:---|===|\*\*\*|___)$/.test(block)) return <hr key={key} className="my-4 border-gray-800" />;
  const heading = /^(#{1,6})\s+(.+)$/.exec(block);
  if (heading) {
    const level = heading[1].length;
    const Tag = ('h' + level) as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
    return <Tag key={key} className={headingStyle[level]}>{inline(heading[2])}</Tag>;
  }
  const lines = block.split('\n');
  if (lines.length > 1 && lines[0].startsWith('|') && /^\|(?:\s*[:-]+\s*\|)+$/.test(lines[1])) {
    const cells = (row: string) => row.split('|').slice(1, -1).map(cell => cell.trim());
    return <div key={key} className="my-4 overflow-x-auto rounded-lg border border-gray-800">
      <table className="min-w-full divide-y divide-gray-800 text-left text-xs">
        <thead className="bg-surface-panel uppercase text-text-muted"><tr>{cells(lines[0]).map((cell, i) => <th key={i} className="px-4 py-2">{inline(cell)}</th>)}</tr></thead>
        <tbody>{lines.slice(2).map((row, i) => <tr key={i}>{cells(row).map((cell, j) => <td key={j} className="px-4 py-2">{inline(cell)}</td>)}</tr>)}</tbody>
      </table>
    </div>;
  }
  if (/^(?:[*-]|\d+\.)\s+/.test(block)) {
    const List = /^\d/.test(block) ? 'ol' : 'ul';
    return <List key={key} className={List === 'ol' ? 'my-2 ml-4 list-decimal space-y-1' : 'my-2 ml-4 list-disc space-y-1'}>
      {lines.map((line, i) => <li key={i} className="pl-1">{dialogueLine(line.replace(/^\s*(?:[*-]|\d+\.)\s+/, ''))}</li>)}
    </List>;
  }
  return <p key={key} className="mb-3 last:mb-0">{lines.map((line, i) => <Fragment key={i}>{i > 0 && <br />}{dialogueLine(line)}</Fragment>)}</p>;
}

export const MessageMarkdown = memo(function MessageMarkdown({ content }: { content: string }) {
  const blocks = String(content || '').replace(/\r\n?/g, '\n').split(/(```[\s\S]*?```)/)
    .flatMap((chunk, i) => i % 2 ? [chunk] : chunk.replace(/^(#{1,6} .+)$/gm, '\n\n$1\n\n').split(/\n\s*\n/))
    .map(block => block.trim()).filter(Boolean);
  return <div className="message-content rounded-surface border border-border-subtle p-4 text-left text-sm text-text-secondary">
    {blocks.map(renderBlock)}
  </div>;
});
