import {useEffect,useRef} from 'react';
import {X} from 'lucide-react';
import {t,useLanguage} from './i18n';
import {translateDatabaseMessage} from './i18n-database-errors';

export function Modal({
  title,
  onClose,
  wide = false,
  children,
  busy = false,
  error = "",
}: {
  title: string;
  onClose: () => void;
  wide?: boolean;
  children: React.ReactNode;
  busy?: boolean;
  error?: string;
}) {
  useLanguage();
  const modal = useRef<HTMLDivElement>(null);
  const latestClose = useRef(onClose); latestClose.current = onClose;
  const previous=useRef<HTMLElement|null>(document.activeElement as HTMLElement|null);
  useEffect(() => {
    const panel=modal.current;
    if(!panel?.contains(document.activeElement))previous.current=document.activeElement as HTMLElement|null;
    if(!panel?.contains(document.activeElement))panel?.focus();
    return () => previous.current?.focus();
  }, []);
  useEffect(()=>{if(error){const target=modal.current?.querySelector<HTMLElement>('[role="alert"]');target?.scrollIntoView?.({block:'nearest'});target?.focus();}},[error]);
  return (
    <div className="modal-backdrop">
      <div ref={modal} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className={`modal panel ${wide ? "wide" : ""}`} onKeyDown={e => {
        if(e.key === "Escape" && !busy) { e.stopPropagation(); latestClose.current(); }
        if(e.key === "Tab") {
          const focusable = [...(modal.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]') || [])];
          const first = focusable[0], last = focusable[focusable.length-1];
          if(e.shiftKey && (document.activeElement === first || document.activeElement === modal.current)) { e.preventDefault(); last?.focus(); }
          else if(!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
        }
      }}>
        <header>
          <h2>{title}</h2>
          <button disabled={busy} aria-label={t("关闭对话框", "Close dialog")} onClick={onClose}>
            <X />
          </button>
        </header>
        {error && <p className="inline-error" role="alert" tabIndex={-1}>{translateDatabaseMessage(error)}</p>}
        <fieldset className="modal-fields" disabled={busy}>{children}</fieldset>
        {busy && <p className="modal-copy" role="status">{t("正在处理，请稍候…", "Working, please wait…")}</p>}
      </div>
    </div>
  );
}
