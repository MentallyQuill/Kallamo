import { memo, useState } from 'react';
import { Check, Copy, Pencil, RotateCcw } from 'lucide-react';
import { MessageMarkdown } from './MessageMarkdown';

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

export const MessageList = memo(function MessageList({ messages, onEdit, onRegenerate }: {
  messages: any[];
  onEdit?: (message: any) => void;
  onRegenerate?: (message: any) => void;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const latestMessage = messages?.at(-1);
  const latestAiId = latestMessage?.role !== 'user' ? latestMessage?.id : null;
  return <div className="message-list flex flex-col gap-5">
    {(messages || []).map(message => <article key={message.id} data-role={message.role} className={message.role === 'user' ? 'self-end text-right' : 'self-start'}>
      <div className="message-author mb-1.5 inline-flex max-w-full items-center gap-2 px-1 text-xs font-medium text-text-muted">
        {message.role !== 'user' && <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: message.aiColor || 'var(--app-accent)' }} />}
        <span className="truncate">{message.role === 'user' ? 'You' : message.aiName || 'Kallamo'}</span>
      </div>
      <MessageMarkdown content={message.content || ''} />
      {message.excluded && <p className="mt-1 text-xs text-text-muted">Hidden from the active context</p>}
      {!!message.attachments?.length && <p className="mt-1 text-xs text-text-muted">Attachments: {message.attachments.map((file: any) => file.name || 'file').join(', ')} (available in desktop Kallamo)</p>}
      <div className="message-actions flex flex-wrap gap-1 text-xs font-medium text-text-muted">
        <button type="button" aria-label={`Copy message ${message.id}`} onClick={() => copyText(message.content || '').then(() => setCopied(message.id)).catch(() => {})} className="chat-action">{copied === message.id ? <><Check size={14} />Copied</> : <><Copy size={14} />Copy</>}</button>
        {message.role === 'user' && onEdit && <button type="button" aria-label={`Edit message ${message.id}`} onClick={() => onEdit(message)} className="chat-action"><Pencil size={14} />Edit</button>}
        {message.role !== 'user' && message.id === latestAiId && onRegenerate && <button type="button" aria-label={`Regenerate message ${message.id}`} onClick={() => onRegenerate(message)} className="chat-action"><RotateCcw size={14} />Regenerate</button>}
      </div>
    </article>)}
  </div>;
});
