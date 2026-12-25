import { useEffect, useState } from 'react';
import { Activity, ChevronDown, ChevronUp } from 'lucide-react';
import { parseDebugNotice } from './message-content';

function diagnosticSections(debug: any) {
  if (!debug) return [];
  return [
    ['Tokens', debug.usage || debug.tokens],
    ['Retrieval', debug.retrieval || debug.standardRagContextGathered],
    ['Agentic trace', debug.agentic || debug.agenticRagResponse || debug.agenticTrajectory],
    ['Request', debug.generation?.requests],
    ['Workflow', debug.legacyText || debug.workflowStatus],
    ['Scene plan', debug.generation?.scenePlan],
    ['Narrative state', debug.narrativeState],
    ['Model calls', debug.narrativeCalls],
  ].filter(([, value]) => value !== undefined && value !== null && value !== '');
}

export function MessageDiagnostics({ message, workspaceId, client }: { message: any; workspaceId: string; client: any }) {
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState<any>(null);
  const shown = parseDebugNotice(message.debugNotice);
  useEffect(() => {
    if (!open || !shown?.omitted || full || !client?.getMessageDiagnostics) return;
    let active = true;
    client.getMessageDiagnostics(workspaceId, message.id).then((result: any) => {
      if (active) setFull(parseDebugNotice(result?.debugNotice));
    }).catch(() => {});
    return () => { active = false; };
  }, [open, shown?.omitted, full, client, workspaceId, message.id]);
  const debug = full || shown;
  const sections = diagnosticSections(debug);
  if (!debug || (!sections.length && !debug.omitted)) return null;
  return <div className="relative text-left">
    <button type="button" aria-label="Diagnostics" aria-expanded={open} onClick={() => setOpen(value => !value)} className="chat-action">
      <Activity size={14} />Diagnostics{open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
    </button>
    {open && <div role="dialog" aria-label="Reply diagnostics" className="absolute left-0 z-30 mt-1 max-h-80 w-[min(36rem,90vw)] overflow-y-auto rounded-control border border-border-subtle bg-surface-panel p-3 shadow-overlay">
      {full === null && shown?.omitted && <p className="text-xs text-text-muted">Loading diagnostics…</p>}
      {sections.map(([label, value]) => <details key={String(label)} className="mb-2 rounded-control border border-border-subtle p-2">
        <summary className="cursor-pointer text-xs font-semibold">{String(label)}</summary>
        <pre className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap text-xs text-text-muted">{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>
      </details>)}
      {debug.omitted && <p className="text-xs text-text-muted">Some large diagnostics were omitted from the message page.</p>}
    </div>}
  </div>;
}
