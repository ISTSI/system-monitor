import { useI18n } from '../i18n';
import { useEffect, useId, useRef, type ReactNode } from 'react';

export function Icon({ kind = 'system', className = '' }: { kind?: 'system' | 'server' | 'process' | 'arrow' | 'eye' | 'eye-off' | 'expand' | 'collapse'; className?: string }) {
  return <svg aria-hidden="true" className={`icon ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    {kind === 'system' && <><path d="m12 2 9 5v10l-9 5-9-5V7Z" /><path d="m12 7 5 3v5l-5 3-5-3v-5Z" /><path d="m3 7 9 5 9-5M12 12v10" /></>}
    {kind === 'server' && <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M4 9h16M4 15h16M8 6h.01M8 12h.01M8 18h.01M12 6h5M12 12h5M12 18h5" /></>}
    {kind === 'process' && <><rect x="6" y="6" width="12" height="12" rx="3" /><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" /><circle cx="12" cy="12" r="2" /></>}
    {kind === 'arrow' && <path d="M4 12h16m-6-6 6 6-6 6" />}
    {kind === 'eye' && <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>}
    {kind === 'eye-off' && <><path d="M3 3l18 18M10.6 5.1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3 3.8M6.4 6.4C3.5 8.5 2 12 2 12s3.5 7 10 7c1.7 0 3.1-.5 4.3-1.2M9.9 9.9a3 3 0 0 0 4.2 4.2" /></>}
    {kind === 'expand' && <path d="M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6" />}
    {kind === 'collapse' && <path d="M3 9h6V3m6 0v6h6M9 21v-6H3m18 0h-6v6" />}
  </svg>;
}

// Display identifiers only in compact form; the complete identity remains a
// tooltip and is never changed in API routes, selections or exports.
export function SystemId({ id, className }: { id: string; className?: string }) {
  return <code className={className} title={id}>{id.length > 12 ? `${id.slice(0, 8)}…` : id}</code>;
}

export function ErrorNotice({ children, retry }: { children: ReactNode; retry?: () => void }) {
  const { t } = useI18n();
  return <div className="notice error" role="alert"><span>{typeof children === 'string' ? t(children) : children}</span>{retry && <button type="button" title={t("Try the failed operation again.")} onClick={retry}>{t("Retry")}</button>}</div>;
}

export function Modal({ title, onClose, children, className }: { title: string; onClose: () => void; children: ReactNode; className?: string }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const element = ref.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element?.showModal();
    return () => { element?.close(); previous?.focus(); };
  }, []);
  return <dialog ref={ref} className={className} onCancel={event => { event.preventDefault(); onClose(); }} aria-labelledby={titleId}><div className="dialog-head"><h2 id={titleId}>{title}</h2><button type="button" aria-label={t("Close dialog")} title={t("Close this dialog.")} onClick={onClose}>×</button></div>{children}</dialog>;
}

export function EmptyState({ title, children }: { title: string; children: ReactNode }) {
  return <div className="empty-state"><Icon /><h3>{title}</h3><p>{children}</p></div>;
}
