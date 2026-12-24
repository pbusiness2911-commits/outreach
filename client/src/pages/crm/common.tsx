import { useEffect, useState, type ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { api } from '../../api';
import { Modal } from '../../ui';
import { toast } from '../../dialogs';

export const nameOf = (c: any) => [c?.first_name, c?.last_name].filter(Boolean).join(' ') || c?.company || c?.email || c?.phone || 'No name';
export const money = (n: number) => Number(n || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
export const day = (d: string) => new Date(d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
export const time = (d: string) => new Date(d).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
/** For <input type="datetime-local"> */
export const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

/** Runs a save or send: shows the error if it fails, the message if it works. */
export async function run(fn: () => Promise<unknown>, done?: string) {
  try {
    await fn();
    if (done) toast(done);
    return true;
  } catch (e: any) {
    toast(e.message, 'error');
    return false;
  }
}

export function Avatar({ name }: { name: string }) {
  const p = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-wash text-sm font-bold text-brand-deep">{((p[0]?.[0] || '?') + (p[1]?.[0] || '')).toUpperCase()}</span>;
}

export function Tag({ children, onRemove }: { children: string; onRemove?: () => void }) {
  return <span className="inline-flex items-center gap-1 rounded-full bg-brand-wash px-2.5 py-0.5 text-xs font-semibold text-brand-deep">{children}{onRemove && <button type="button" aria-label={`Remove tag ${children}`} className="-mr-1 px-1 hover:text-ink" onClick={onRemove}>✕</button>}</span>;
}

export function Tabs({ items }: { items: [string, string, number?][] }) {
  return (
    <div className="mb-5 flex gap-1 overflow-x-auto">
      {items.map(([to, label, n]) => (
        <NavLink key={to} to={to} end className={({ isActive }) => `rounded-xl px-4 py-2 text-sm font-semibold whitespace-nowrap ${isActive ? 'bg-brand-wash text-brand-deep' : 'text-ink-soft hover:bg-white'}`}>
          {label}{!!n && <span className="ml-2 rounded-full bg-brand-deep px-1.5 py-0.5 text-xs text-white">{n}</span>}
        </NavLink>
      ))}
    </div>
  );
}

export function MessageTabs() {
  const [n, setN] = useState<any>({});
  useEffect(() => {
    const load = () => Promise.all([api('/crm/unread'), api('/inbox-unread')]).then(([c, e]) => setN({ ...c, email: e.unread })).catch(() => {});
    load();
    window.addEventListener('inbox-changed', load);
    return () => window.removeEventListener('inbox-changed', load);
  }, []);
  return <Tabs items={[['/messages', 'Texts', n.texts], ['/inbox', 'Email replies', n.email], ['/social', 'Facebook, Instagram, WhatsApp', n.social]]} />;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="block"><span className="label">{label}</span>{children}{hint && <span className="mt-1 block text-[13px] text-ink-soft">{hint}</span>}</label>;
}

/** A friendly start for an empty screen: what it is for, and the one thing to do. */
export function Start({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return <div className="card px-6 py-14 text-center"><h2 className="text-lg font-bold">{title}</h2><p className="mx-auto mt-1 mb-5 max-w-md text-[15px] text-ink-soft">{text}</p>{children}</div>;
}

export function ContactPicker({ value, onChange }: { value: any; onChange: (c: any) => void }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<any[] | null>(null);
  useEffect(() => {
    if (!q.trim()) return setFound(null);
    let live = true;
    const t = setTimeout(() => api(`/crm/contacts?q=${encodeURIComponent(q)}`).then((r) => live && setFound(r.rows.slice(0, 6))).catch(() => {}), 200);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  if (value) return <div className="input flex items-center justify-between"><span>{nameOf(value)}</span><button type="button" className="font-semibold text-brand-deep" onClick={() => onChange(null)}>Change</button></div>;
  return (
    <div>
      <input className="input" aria-label="Find a contact" placeholder="Type a name, email or phone" value={q} onChange={(e) => setQ(e.target.value)} />
      {found && <div className="mt-1 overflow-hidden rounded-xl border border-line bg-white">
        {found.map((c) => <button type="button" key={c.id} className="block w-full px-3.5 py-2.5 text-left text-sm hover:bg-paper" onClick={() => { onChange(c); setQ(''); }}>{nameOf(c)} <span className="text-ink-soft">{c.phone || c.email}</span></button>)}
        {!found.length && <div className="px-3.5 py-2.5 text-sm text-ink-soft">Nobody found. Add them under Contacts first.</div>}
      </div>}
    </div>
  );
}

export function FormModal({ title, onClose, onSave, save = 'Save', wide, disabled, children }: { title: string; onClose: () => void; onSave: () => Promise<unknown>; save?: string; wide?: boolean; disabled?: boolean; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose} wide={wide}>
      <form className="space-y-4" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const ok = await run(onSave);
        setBusy(false);
        if (ok) onClose();
      }}>
        {children}
        <div className="flex justify-end gap-2 pt-2"><button type="button" className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy || disabled}>{busy ? 'Please wait…' : save}</button></div>
      </form>
    </Modal>
  );
}

export const VARS = [['{{firstName|there}}', 'First name'], ['{{company|your company}}', 'Company'], ['{{businessName}}', 'Your business'], ['{{reviewLink}}', 'Review link'], ['{{appointmentTime}}', 'Appointment time']];
/** A message box with buttons for the personal details, and saved messages when a channel is given. */
export function MessageBox({ value, onChange, rows = 4, channel, onTemplate, placeholder }: { value: string; onChange: (v: string) => void; rows?: number; channel?: 'text' | 'email'; onTemplate?: (t: any) => void; placeholder?: string }) {
  const [saved, setSaved] = useState<any[]>([]);
  useEffect(() => { if (channel) api('/crm/templates').then((r) => setSaved(r.filter((t: any) => t.channel === channel))).catch(() => {}); }, [channel]);
  return (
    <div>
      <textarea className="input text-[15px] leading-relaxed" aria-label="Message" rows={rows} value={value} placeholder={placeholder || 'Write your message'} onChange={(e) => onChange(e.target.value)} />
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[13px]">
        <span className="text-ink-soft">Add:</span>
        {VARS.map(([v, l]) => <button type="button" key={v} className="rounded-lg bg-paper px-2 py-1 font-semibold text-ink-soft hover:bg-brand-wash" onClick={() => onChange(`${value}${value && !/\s$/.test(value) ? ' ' : ''}${v}`)}>{l}</button>)}
        {saved.length > 0 && <select aria-label="Use a saved message" className="ml-auto rounded-lg border border-line bg-white px-2 py-1" value="" onChange={(e) => { const t = saved.find((x) => x.id === Number(e.target.value)); if (t) { onChange(t.body); onTemplate?.(t); } }}><option value="">Use a saved message</option>{saved.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}
      </div>
    </div>
  );
}

export async function copy(text: string) {
  await run(() => navigator.clipboard.writeText(text), 'Copied');
}
export const ZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu', 'Asia/Kolkata', 'Europe/London'];
const ZONE_NAMES: Record<string, string> = { 'America/New_York': 'US Eastern (New York)', 'America/Chicago': 'US Central (Chicago)', 'America/Denver': 'US Mountain (Denver)', 'America/Phoenix': 'Arizona (Phoenix)', 'America/Los_Angeles': 'US Pacific (Los Angeles)', 'America/Anchorage': 'Alaska', 'Pacific/Honolulu': 'Hawaii', 'Asia/Kolkata': 'India', 'Europe/London': 'United Kingdom' };
export function ZoneSelect({ value, onChange, empty }: { value: string | null; onChange: (v: string) => void; empty?: string }) {
  const list = value && !ZONES.includes(value) ? [value, ...ZONES] : ZONES;
  return <select className="input" value={value || ''} onChange={(e) => onChange(e.target.value)}>{empty && <option value="">{empty}</option>}{list.map((z) => <option key={z} value={z}>{ZONE_NAMES[z] || z}</option>)}</select>;
}
