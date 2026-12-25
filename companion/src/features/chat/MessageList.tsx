import { memo, useState } from 'react';
import { Check, Copy, Pencil, RotateCcw } from 'lucide-react';
import { MessageMarkdown } from './MessageMarkdown';
import { MessageMenu } from './MessageMenu';
import { AlternativeSwitcher } from './AlternativeSwitcher';
import { MediaImage } from '../../components/MediaImage';
import { MessageDiagnostics } from './MessageDiagnostics';
import { contextCutDetail, parseDebugNotice, parseMessageContent } from './message-content';

async function copyText(text: string) {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  if (typeof document === 'undefined') return;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  textarea.remove();
}

function responseContent(message: any) {
  return message.role === 'user' ? message.content || '' : parseMessageContent(message.content || '').response;
}

function Attachments({ files, client }: { files: any[]; client: any }) {
  if (!files?.length) return null;
  return <div className="mt-2 flex flex-wrap gap-2">{files.map((file, index) => {
    const name = file.name || 'attachment';
    return <div key={file.id || `${name}-${index}`} className="max-w-full text-xs text-text-muted">
      {file.mediaId && client ? <MediaImage mediaId={file.mediaId} client={client} alt={name} label={name} className="max-h-48 max-w-full" fallback={<span role="img" aria-label={name}>{name}</span>} /> : <span role="img" aria-label={name}>{name}</span>}
    </div>;
  })}</div>;
}

function MessagePresentation({ message, client, workspaceId, onArchive }: { message: any; client: any; workspaceId: string; onArchive?: (message: any) => void }) {
  const parsed = message.role === 'user' ? { thinking: '', response: message.content || '' } : parseMessageContent(message.content || '');
  const debug = parseDebugNotice(message.debugNotice);
  const cut = contextCutDetail(debug);
  return <>
    {parsed.thinking && <details className="mb-2 text-left"><summary className="cursor-pointer text-xs font-medium text-text-muted">Reasoning</summary><pre className="mt-2 whitespace-pre-wrap rounded-control bg-surface-input p-3 font-mono text-xs italic text-text-muted">{parsed.thinking}</pre></details>}
    <MessageMarkdown content={parsed.response} />
    <MessageDiagnostics message={message} workspaceId={workspaceId} client={client} />
    <Attachments files={message.attachments} client={client} />
    {cut && onArchive && <button type="button" onClick={() => onArchive(message)} className="mt-2 inline-flex items-center gap-1 rounded-control bg-status-warning/10 px-2 py-1 text-xs text-status-warning">Context trimmed{cut.messages ? ` · ${cut.messages} older message(s)` : ''}{cut.passages ? ` · ${cut.passages} passage(s)` : ''}</button>}
  </>;
}

export const MessageList = memo(function MessageList({ messages, onEdit, onRegenerate, onToggleExcluded, onMove, onRevert, onDelete, onSwitchAlternative, onSaveEdit, moveTo, client, workspaceId, onArchive }: {
  messages: any[];
  onEdit?: (message: any) => void;
  onRegenerate?: (message: any) => void;
  onToggleExcluded?: (message: any) => void;
  onMove?: (message: any, mode: 'after' | 'only' | 'choose') => void;
  onRevert?: (message: any) => void;
  onDelete?: (message: any) => void;
  onSwitchAlternative?: (message: any, index: number) => void;
  onSaveEdit?: (message: any, content: string) => void | Promise<void>;
  moveTo?: 'chat' | 'roleplay';
  client?: any;
  workspaceId?: string;
  onArchive?: (message: any) => void;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const [editingAiId, setEditingAiId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const latestMessage = messages?.at(-1);
  const latestAiId = latestMessage?.role !== 'user' ? latestMessage?.id : null;
  const startAiEdit = (message: any) => { setEditingAiId(message.id); setEditValue(message.content || ''); };
  const saveAiEdit = async (message: any) => {
    await onSaveEdit?.(message, editValue);
    setEditingAiId(null);
  };
  return <div className="message-list flex flex-col gap-5">
    {(messages || []).map(message => <article key={message.id} data-message-id={message.id} data-role={message.role} className={message.role === 'user' ? 'self-end text-right' : 'self-start'}>
      <div className="message-author mb-1.5 inline-flex max-w-full items-center gap-2 px-1 text-xs font-medium text-text-muted">
        {message.role !== 'user' && <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: message.aiColor || 'var(--app-accent)' }} />}
        <span className="truncate">{message.role === 'user' ? 'You' : message.aiName || 'Kallamo'}</span>
      </div>
      {message.role !== 'user' && editingAiId === message.id ? <div className="w-full">
        <textarea aria-label={`Edit AI message ${message.id}`} value={editValue} onChange={event => setEditValue(event.target.value)} className="min-h-32 w-full rounded-control border border-border-subtle bg-surface-input p-3 text-left text-sm" />
        <div className="mt-2 flex gap-2"><button type="button" onClick={() => saveAiEdit(message)} className="chat-action">Save edit</button><button type="button" onClick={() => setEditingAiId(null)} className="chat-action">Cancel</button></div>
      </div> : <MessagePresentation message={message} client={client} workspaceId={workspaceId || ''} onArchive={onArchive} />}
      {message.excluded && <p className="mt-1 text-xs text-text-muted">Hidden from the active context</p>}
      <div className="message-actions flex flex-wrap items-center gap-1 text-xs font-medium text-text-muted">
        <button type="button" aria-label={`Copy message ${message.id}`} onClick={() => copyText(responseContent(message)).then(() => setCopied(message.id)).catch(() => {})} className="chat-action">{copied === message.id ? <><Check size={14} />Copied</> : <><Copy size={14} />Copy</>}</button>
        {message.role === 'user' && onEdit && <button type="button" aria-label={`Edit message ${message.id}`} onClick={() => onEdit(message)} className="chat-action"><Pencil size={14} />Edit</button>}
        {message.role !== 'user' && onSaveEdit && <button type="button" aria-label={`Edit AI message ${message.id}`} onClick={() => startAiEdit(message)} className="chat-action"><Pencil size={14} />Edit</button>}
        {message.role !== 'user' && message.id === latestAiId && onRegenerate && <button type="button" aria-label={`Regenerate message ${message.id}`} onClick={() => onRegenerate(message)} className="chat-action"><RotateCcw size={14} />Regenerate</button>}
        {message.role !== 'user' && <AlternativeSwitcher alternatives={message.alternatives} onSwitch={index => onSwitchAlternative?.(message, index)} />}
        <MessageMenu message={message} moveTo={moveTo} onToggleExcluded={onToggleExcluded} onMove={onMove} onRevert={onRevert} onDelete={onDelete} />
      </div>
    </article>)}
  </div>;
});
