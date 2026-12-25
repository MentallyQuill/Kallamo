import { useEffect, useRef, type ReactNode } from 'react';
import { useVisibleViewport } from '../lib/use-visible-viewport';

const FOCUSABLE = 'button:not([disabled]), summary, [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Dialog({ label, onClose, children, className = '', sidebar = false }: {
  label: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  sidebar?: boolean;
}) {
  const overlay = useVisibleViewport<HTMLDivElement>();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const panel = panelRef.current;
    const focusable = () => Array.from(panel?.querySelectorAll<HTMLElement>(FOCUSABLE) || [])
      .filter(element => element.offsetParent !== null || element === document.activeElement);
    const first = focusable()[0] || panel;
    first?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab' || !panel) return;
      const items = focusable();
      if (!panel.contains(document.activeElement)) {
        event.preventDefault();
        const target = event.shiftKey ? items[items.length - 1] || panel : items[0] || panel;
        target.focus();
        return;
      }
      if (!items.length) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const firstItem = items[0];
      const lastItem = items[items.length - 1];
      if (event.shiftKey && document.activeElement === firstItem) {
        event.preventDefault();
        lastItem.focus();
      } else if (!event.shiftKey && document.activeElement === lastItem) {
        event.preventDefault();
        firstItem.focus();
      }
    };
    document.addEventListener('keydown', keydown);
    return () => {
      document.removeEventListener('keydown', keydown);
      document.body.style.overflow = previousOverflow;
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  return <div ref={overlay} onClick={event => { if (event.target === event.currentTarget) onClose(); }}
    className={`fixed inset-x-0 top-0 z-50 flex h-dvh bg-surface-overlay/70 ${sidebar ? 'justify-end' : 'items-end justify-center sm:items-center sm:p-6'}`}>
    <div ref={panelRef} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}
      className={`min-w-0 outline-none ${sidebar
        ? 'surface-rail h-full w-full max-w-[26rem] overflow-hidden border-l border-border-subtle shadow-overlay'
        : 'max-h-full w-full max-w-2xl overflow-y-auto rounded-t-[1.125rem] bg-surface-panel pb-[max(1rem,env(safe-area-inset-bottom))] sm:rounded-[1.125rem]'} ${className}`}>
      {children}
    </div>
  </div>;
}
