export function parseMessageContent(content: string) {
  if (!content) return { thinking: '', response: '' };
  const thinkingRegex = /<(think(?:ing)?|reasoning)>([\s\S]*?)<\/\1>/i;
  const match = thinkingRegex.exec(content);
  if (match) return { thinking: match[2].trim(), response: content.replace(thinkingRegex, '').trim() };
  const openedByTemplate = /^((?:(?!<(?:think(?:ing)?|reasoning)>)[\s\S])*?)<\/(?:think(?:ing)?|reasoning)>/i.exec(content);
  if (openedByTemplate) return { thinking: openedByTemplate[1].trim(), response: content.slice(openedByTemplate[0].length).trim() };
  const partialMatch = content.match(/<(?:think(?:ing)?|reasoning)>/i);
  if (partialMatch) {
    const [before = '', thinking = ''] = content.split(partialMatch[0]);
    return { thinking: thinking.trim(), response: before.trim() };
  }
  return { thinking: '', response: content };
}

export function parseDebugNotice(raw: any) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch { return { legacyText: String(raw) }; }
}

export function contextCutDetail(debug: any) {
  const context = debug?.context;
  const messages = Number(context?.historyDropped) || 0;
  const passages = Number(context?.retrievalOmitted) || 0;
  return messages || passages ? { messages, passages } : null;
}
