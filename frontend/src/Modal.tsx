import { useEffect, useRef, type ReactNode } from 'react';
import { RecoveryNotice } from './RecoveryNotice';

export function Modal({ title, close, children, wide = false, compact = false, busy = false }: { title: string; close: () => void; children: ReactNode; wide?: boolean; compact?: boolean; busy?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className={wide ? 'wide-dialog' : compact ? 'compact-dialog' : undefined}
    onKeyDown={e => {
      // Repeated native dialog cancels can be non-cancelable. Handle Escape before the browser closes it.
      if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing) return;
      e.preventDefault();
      if (!busy && !e.repeat) close();
    }}
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}
    onClose={() => {
      // If a system back action forced a close but the draft guard kept us mounted, restore the dialog.
      const dialog = ref.current;
      if (dialog?.isConnected && !dialog.open) dialog.showModal();
    }}
    onInvalidCapture={e => {
    const details = (e.target as HTMLElement).closest('details');
    if (details) details.open = true;
  }} aria-label={title} aria-busy={busy}>
    <div className="dialog-heading"><h2>{title}</h2><button type="button" className="icon-button" disabled={busy} onClick={close} aria-label="关闭">×</button></div>
    <RecoveryNotice/>
    {children}
  </dialog>;
}
