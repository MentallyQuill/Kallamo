import { MessageMarkdown } from './MessageMarkdown';

export function GenerationBubble({ streaming }: { streaming: any }) {
  if (!streaming) return null;
  const step = streaming.progress?.step ? ` · step ${streaming.progress.step}` : '';
  return (
    <div className="flex flex-col gap-2 text-sm text-accent">
      <span aria-live="polite">{streaming.progress?.status || 'Writing reply'}{step}</span>
      {streaming.error && <p role="alert" className="rounded-control bg-status-danger/10 p-2 text-status-danger">{streaming.error.message || streaming.error.errorMessage || 'Generation needs attention.'}</p>}
      {streaming.reasoning && <div className="max-h-48 overflow-y-auto whitespace-pre-wrap border-b border-tint/10 pb-2 text-xs italic text-text-muted">{streaming.reasoning}</div>}
      {streaming.content && <MessageMarkdown content={streaming.content} />}
    </div>
  );
}
