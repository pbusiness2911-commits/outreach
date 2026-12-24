import { useEffect, useState, useCallback, type ReactNode } from 'react';
import { api } from './api';

export function useLoad<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    if (!path) return;
    setLoading(true);
    try {
      setData(await api<T>(path));
      setError(null);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ...deps]);
  useEffect(() => {
    reload();
  }, [reload]);
  return { data, error, loading, reload, setData };
}

const STATUS_STYLES: Record<string, string> = {
  running: 'bg-green-100 text-green-800', active: 'bg-green-100 text-green-800', valid: 'bg-green-100 text-green-800', replied: 'bg-blue-100 text-blue-800',
  interested: 'bg-blue-100 text-blue-800', meeting_booked: 'bg-indigo-100 text-indigo-800',
  paused: 'bg-amber-100 text-amber-800', queued: 'bg-slate-100 text-slate-700', draft: 'bg-slate-100 text-slate-700', unverified: 'bg-slate-100 text-slate-700',
  completed: 'bg-slate-200 text-slate-700', sending: 'bg-sky-100 text-sky-800', catch_all: 'bg-amber-100 text-amber-800', risky: 'bg-amber-100 text-amber-800',
  error: 'bg-red-100 text-red-800', bounced: 'bg-red-100 text-red-800', invalid: 'bg-red-100 text-red-800', unsubscribed: 'bg-red-50 text-red-700',
  scheduled: 'bg-sky-100 text-sky-800', sent: 'bg-green-100 text-green-800', pending: 'bg-amber-100 text-amber-800', failed: 'bg-red-100 text-red-800', unknown: 'bg-amber-100 text-amber-800',
  skipped: 'bg-slate-100 text-slate-500', stopped: 'bg-slate-100 text-slate-500', not_interested: 'bg-slate-100 text-slate-500',
};

export function Badge({ value }: { value?: string | null }) {
  if (!value) return null;
  return <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold capitalize ${STATUS_STYLES[value] || 'bg-slate-100 text-slate-700'}`}><span className="h-1.5 w-1.5 rounded-full bg-current opacity-60" />{value.replace(/_/g, ' ')}</span>;
}

export function Page({ title, intro, actions, children }: { title: string; intro?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-6xl px-4 py-6 md:px-8 md:py-9">
      <div className="mb-7 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[28px] leading-tight font-extrabold tracking-tight text-ink">{title}</h1>
          {intro && <p className="mt-1 max-w-2xl text-[15px] text-ink-soft">{intro}</p>}
        </div>
        <div className="flex flex-wrap gap-2">{actions}</div>
      </div>
      {children}
    </div>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: string; tone?: 'ok' | 'warn' | 'bad' }) {
  const color = tone === 'bad' ? 'text-red-600' : tone === 'warn' ? 'text-amber-600' : tone === 'ok' ? 'text-green-700' : 'text-brand-dark';
  return (
    <div className="card h-full p-5">
      <div className="text-sm font-semibold text-ink-soft">{label}</div>
      <div className={`mt-2 text-3xl font-extrabold tracking-tight tabular-nums ${color}`}>{value}</div>
      {hint && <div className="mt-1 text-xs text-ink-soft/80">{hint}</div>}
    </div>
  );
}

export function Alert({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'error' | 'ok'; children: ReactNode }) {
  const s = { info: 'border-sky-200 bg-sky-50 text-sky-900', warn: 'border-amber-200 bg-amber-50 text-amber-900', error: 'border-red-200 bg-red-50 text-red-900', ok: 'border-green-200 bg-green-50 text-green-900' }[tone];
  return <div className={`rounded-xl border px-4 py-3 text-sm ${s}`}>{children}</div>;
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-navy/50 p-4 pt-16" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className={`card w-full ${wide ? 'max-w-4xl' : 'max-w-lg'} p-6 shadow-xl`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold tracking-tight">{title}</h2>
          <button className="-m-2 p-2 text-ink-soft hover:text-ink" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 py-1.5">
      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="text-sm font-medium">{label}</span>
        {hint && <span className="block text-xs text-slate-500">{hint}</span>}
      </span>
    </label>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="card px-6 py-16 text-center text-sm text-ink-soft">{children}</div>;
}
