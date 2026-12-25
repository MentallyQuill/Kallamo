import { useState } from 'react';
import { ChevronsDown, Eye, EyeOff, History, ListChecks, MessageSquare, MoreHorizontal, Trash2 } from 'lucide-react';

export function MessageMenu({ message, moveTo, onToggleExcluded, onMove, onRevert, onDelete, defaultOpen = false }: {
  message: any;
  moveTo?: 'chat' | 'roleplay';
  onToggleExcluded?: (message: any) => void;
  onMove?: (message: any, mode: 'after' | 'only' | 'choose') => void;
  onRevert?: (message: any) => void;
  onDelete?: (message: any) => void;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const excluded = Boolean(message.excluded);
  const choose = (action?: () => void) => () => { setOpen(false); action?.(); };
  return <div className="relative inline-flex">
    <button type="button" aria-label="More actions" aria-haspopup="menu" aria-expanded={open}
      onClick={() => setOpen(value => !value)} className="chat-action min-h-11 px-2">
      <MoreHorizontal size={16} aria-hidden="true" /><span className="sr-only">More actions</span>
    </button>
    {open && <div role="menu" aria-label="Message actions" className="absolute right-0 z-30 mt-1 w-72 rounded-control border border-border-subtle bg-surface-panel p-1 text-left shadow-overlay">
      <button type="button" role="menuitem" onClick={choose(() => onToggleExcluded?.(message))} className="flex w-full items-center gap-2 rounded-control px-3 py-2 text-sm hover:bg-surface-hover">
        {excluded ? <Eye size={15} /> : <EyeOff size={15} />}{excluded ? 'Restore to context' : 'Drop from context'}
      </button>
      {moveTo && <>
        <div className="px-3 pb-1 pt-2 text-xs font-semibold text-text-muted">Move to {moveTo === 'chat' ? 'Chat' : 'Roleplay'}</div>
        <button type="button" role="menuitem" onClick={choose(() => onMove?.(message, 'after'))} className="flex w-full items-center gap-2 rounded-control px-3 py-2 text-sm hover:bg-surface-hover"><ChevronsDown size={15} />This and everything after</button>
        <button type="button" role="menuitem" onClick={choose(() => onMove?.(message, 'only'))} className="flex w-full items-center gap-2 rounded-control px-3 py-2 text-sm hover:bg-surface-hover"><MessageSquare size={15} />Only this message</button>
        <button type="button" role="menuitem" onClick={choose(() => onMove?.(message, 'choose'))} className="flex w-full items-center gap-2 rounded-control px-3 py-2 text-sm hover:bg-surface-hover"><ListChecks size={15} />Choose messages…</button>
      </>}
      <div className="my-1 border-t border-border-subtle" />
      <button type="button" role="menuitem" onClick={choose(() => onRevert?.(message))} className="flex w-full items-center gap-2 rounded-control px-3 py-2 text-sm text-status-warning hover:bg-surface-hover"><History size={15} />{moveTo === 'chat' ? 'Revert roleplay here' : 'Revert chat here'}</button>
      <button type="button" role="menuitem" onClick={choose(() => onDelete?.(message))} className="flex w-full items-center gap-2 rounded-control px-3 py-2 text-sm text-status-danger hover:bg-surface-hover"><Trash2 size={15} />Delete message</button>
    </div>}
  </div>;
}
