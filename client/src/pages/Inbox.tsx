import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLoad, Page, Badge, Empty } from '../ui';
import { api } from '../api';
import { toast } from '../dialogs';
import icon from '../assets/icon.png';

const INTEREST = [
  ['interested', 'Interested'],
  ['meeting_booked', 'Meeting booked'],
  ['not_interested', 'Not interested'],
] as const;

const FILTERS = [
  ['all', 'All'],
  ['unread', 'Unread'],
  ['replies', 'Replies'],
  ['interested', 'Interested'],
] as const;

const TONES = ['bg-sky-100 text-sky-800', 'bg-emerald-100 text-emerald-800', 'bg-violet-100 text-violet-800', 'bg-amber-100 text-amber-800', 'bg-rose-100 text-rose-800', 'bg-teal-100 text-teal-800'];

const nameOf = (x: any) => [x.first_name, x.last_name].filter(Boolean).join(' ') || x.email || '';

function Avatar({ name, size = 'md' }: { name: string; size?: 'sm' | 'md' }) {
  const parts = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  const initials = ((parts[0]?.[0] || '?') + (parts[1]?.[0] || '')).toUpperCase();
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return <span className={`flex shrink-0 items-center justify-center rounded-full font-bold ${TONES[h % TONES.length]} ${size === 'sm' ? 'h-8 w-8 text-[11px]' : 'h-10 w-10 text-sm'}`}>{initials}</span>;
}

/** Short, human time: "2:14 PM" today, "Mon 2:14 PM" this week, "Dec 4" before that. */
function when(d?: string | null, full = false) {
  if (!d) return '';
  const t = new Date(d);
  const days = (Date.now() - t.getTime()) / 86400000;
  const time = t.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (full) return `${t.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`;
  if (t.toDateString() === new Date().toDateString()) return time;
  if (days < 6) return t.toLocaleDateString(undefined, { weekday: 'short' });
  return t.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const JUNK = /\[image:[^\]]*\]|<https?:\/\/[^>\s]+>|<\d{7,}>/g;

/**
 * Makes a plain-text email comfortable to read. Display only: the stored email is untouched.
 * - cuts the signature block (image and link lines) off the end
 * - rejoins lines that the sender's mail program wrapped mid-sentence
 */
function tidy(raw: string, unwrap: boolean) {
  const lines = (raw || '').replace(/\r\n?/g, '\n').split('\n');
  let cut = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (/^\[image:/i.test(l) || /^<https?:\/\/\S+>$/.test(l) || l === '--' || /^(sent from my |get outlook for )/i.test(l)) {
      cut = i;
      break;
    }
  }
  const out: string[] = [];
  for (const line of lines.slice(0, cut)) {
    const t = line.trimEnd();
    const prev = out[out.length - 1];
    if (unwrap && prev !== undefined && prev.trim() && t.trim() && prev.length >= 58 && !/^\s*([-*•>]|\d+[.)])\s/.test(t)) out[out.length - 1] = `${prev} ${t.trim()}`;
    else out.push(t);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function linkify(text: string): ReactNode[] {
  return text.split(/(https?:\/\/[^\s<>()]+[^\s<>().,!?])/g).map((part, i) =>
    /^https?:\/\//.test(part) ? <a key={i} href={part} target="_blank" rel="noreferrer noopener" className="font-medium break-all text-brand underline decoration-brand/30 underline-offset-2 hover:decoration-brand">{part}</a> : part,
  );
}

function Body({ text }: { text: string }) {
  return (
    <div className="space-y-3 text-[15px] leading-[1.7] text-ink">
      {text.split(/\n{2,}/).map((block, i) => {
        const rows = block.split('\n');
        if (rows.length > 1 && rows.every((r) => /^\s*[-*•]\s+/.test(r))) {
          return (
            <ul key={i} className="list-disc space-y-1 pl-5 marker:text-brand-light">
              {rows.map((r, j) => <li key={j}>{linkify(r.replace(/^\s*[-*•]\s+/, ''))}</li>)}
            </ul>
          );
        }
        return <p key={i} className="whitespace-pre-line">{linkify(block)}</p>;
      })}
    </div>
  );
}

export function Inbox() {
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  const { data: list, reload } = useLoad<any[]>(`/inbox?filter=${filter}`, []);
  const [open, setOpen] = useState<number | null>(null);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!list || !s) return list;
    return list.filter((m) => `${nameOf(m)} ${m.email} ${m.company} ${m.campaign}`.toLowerCase().includes(s));
  }, [list, q]);
  const unread = list?.reduce((n, m) => n + (m.unread || 0), 0) || 0;

  return (
    <Page title="Unibox" actions={unread > 0 ? <span className="rounded-full bg-brand-wash px-3 py-1 text-xs font-bold text-brand-deep">{unread} unread</span> : undefined}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-line bg-white p-1">
          {FILTERS.map(([f, label]) => (
            <button key={f} onClick={() => setFilter(f)} className={`rounded-lg px-3.5 py-1.5 text-sm font-semibold transition ${filter === f ? 'bg-navy text-white shadow-sm' : 'text-ink-soft hover:bg-paper'}`}>{label}</button>
          ))}
        </div>
        <input className="input max-w-xs" placeholder="Search name, company or campaign" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      {!list ? <div className="text-sm text-ink-soft">Loading…</div> : list.length === 0 ? <Empty>No replies yet. They'll show up here automatically.</Empty> : (
        <div className="grid gap-4 lg:h-[calc(100vh-13.5rem)] lg:min-h-[520px] lg:grid-cols-[360px_1fr]">
          <div className="card max-h-[70vh] overflow-y-auto lg:max-h-none">
            {shown!.length === 0 && <div className="p-8 text-center text-sm text-ink-soft">Nothing matches that search.</div>}
            {shown!.map((m) => {
              const active = open === m.cl_id;
              const fresh = m.unread > 0;
              return (
                <button key={m.cl_id} onClick={() => setOpen(m.cl_id)} className={`relative flex w-full gap-3 border-b border-line/70 px-4 py-3.5 text-left transition last:border-b-0 ${active ? 'bg-brand-wash' : fresh ? 'bg-brand-wash/50 hover:bg-brand-wash/70' : 'hover:bg-paper'}`}>
                  {active && <span className="absolute top-0 bottom-0 left-0 w-[3px] bg-brand" />}
                  <Avatar name={nameOf(m)} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className={`truncate text-sm ${fresh ? 'font-extrabold text-ink' : 'font-semibold text-ink-soft'}`}>{nameOf(m)}</span>
                      <span className={`shrink-0 text-[11px] ${fresh ? 'font-bold text-brand' : 'text-slate-400'}`}>{when(m.created_at)}</span>
                    </span>
                    <span className={`block truncate text-xs ${fresh ? 'font-semibold text-ink-soft' : 'text-slate-500'}`}>{m.company || m.email}</span>
                    <span className={`mt-1 line-clamp-2 block text-[13px] leading-snug ${fresh ? 'font-semibold text-ink' : 'text-slate-500'}`}>{(m.preview || '').replace(JUNK, ' ').replace(/\s+/g, ' ').trim() || 'No text'}</span>
                    {(m.kind === 'auto_reply' || m.interest) && (
                      <span className="mt-1.5 flex flex-wrap gap-1">{m.kind === 'auto_reply' && <Badge value="auto reply" />}{m.interest && <Badge value={m.interest} />}</span>
                    )}
                  </span>
                  {fresh && <span className="mt-6 flex h-5 min-w-5 shrink-0 items-center justify-center self-start rounded-full bg-brand px-1.5 text-[11px] font-extrabold text-white" aria-label={`${m.unread} unread`}>{m.unread > 99 ? '99+' : m.unread}</span>}
                </button>
              );
            })}
          </div>
          {open ? <Thread key={open} clId={open} onChange={reload} /> : (
            <div className="card flex flex-col items-center justify-center gap-3 p-12 text-center">
              <img src={icon} alt="" className="h-14 w-14 rounded-2xl" />
              <div className="text-sm font-semibold text-ink">Pick a conversation</div>
              <div className="max-w-xs text-sm text-ink-soft">Choose someone on the left to read the whole thread and reply.</div>
            </div>
          )}
        </div>
      )}
    </Page>
  );
}

function Message({ m, lead }: { m: any; lead: any }) {
  const out = m.direction === 'out';
  const [raw, setRaw] = useState(false);
  const original = (m.body || '').replace(/\r\n?/g, '\n').trim();
  const clean = tidy(out ? m.body : m.fresh, !out) || tidy(m.body, !out) || original;
  const hasMore = original.length > clean.length + 20;
  const tag = m.kind === 'bounce' ? 'Bounce' : m.kind === 'auto_reply' ? 'Auto-reply' : m.kind === 'sequence' ? 'Campaign email' : null;
  return (
    <article className={`rounded-2xl border px-5 py-4 ${out ? 'border-brand/15 bg-brand-wash/45' : 'border-line bg-white shadow-[0_6px_20px_-14px_rgba(10,31,51,0.25)]'}`}>
      <header className="mb-3 flex items-center gap-3">
        {out ? <img src={icon} alt="" className="h-8 w-8 shrink-0 rounded-full" /> : <Avatar name={nameOf(lead)} size="sm" />}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-sm font-bold text-ink">{out ? 'You' : nameOf(lead) || m.from_email}</span>
            {tag && <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold tracking-wide uppercase ${m.kind === 'bounce' ? 'bg-red-100 text-red-700' : 'bg-white/80 text-ink-soft ring-1 ring-line'}`}>{tag}</span>}
          </div>
          <div className="truncate text-xs text-slate-500">{m.from_email}</div>
        </div>
        <time className="shrink-0 text-xs text-slate-500">{when(m.created_at, true)}</time>
      </header>
      {raw ? <pre className="rounded-xl bg-paper p-3 font-sans text-[13px] leading-relaxed whitespace-pre-wrap text-ink-soft">{original}</pre> : <Body text={clean} />}
      {hasMore && (
        <button className="mt-3 rounded-full bg-paper px-2.5 py-1 text-[11px] font-bold text-ink-soft ring-1 ring-line hover:bg-white" onClick={() => setRaw(!raw)}>
          {raw ? 'Show clean version' : 'Show signature and quoted text'}
        </button>
      )}
    </article>
  );
}

function Thread({ clId, onChange }: { clId: number; onChange: () => void }) {
  const { data, reload } = useLoad<any>(`/inbox/${clId}`, [clId]);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const count = data?.messages.length || 0;
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
    if (count) {
      // Opening the thread marks it read on the server: clear the badges.
      onChange();
      window.dispatchEvent(new Event('inbox-changed'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count]);
  if (!data) return <div className="card p-6 text-sm text-ink-soft">Loading…</div>;
  const lead = data.lead;
  return (
    <div className="card flex max-h-[80vh] min-h-0 flex-col overflow-hidden lg:max-h-none">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-line px-6 py-4">
        <Avatar name={nameOf(lead)} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-base font-extrabold tracking-tight text-ink">{nameOf(lead)}</div>
          <div className="truncate text-xs text-slate-500">{[lead.email, lead.company, lead.campaign].filter(Boolean).join(' · ')}</div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {INTEREST.map(([v, label]) => (
            <button key={v} className={`rounded-full px-3 py-1.5 text-xs font-bold transition ${lead.interest === v ? 'bg-brand text-white shadow-sm shadow-brand/30' : 'bg-paper text-ink-soft ring-1 ring-line hover:bg-white'}`}
              onClick={async () => { await api(`/leads/${lead.lead_id}`, { method: 'PATCH', body: { interest: lead.interest === v ? null : v } }); reload(); onChange(); }}>{label}</button>
          ))}
        </div>
      </div>
      {lead.first_subject && <div className="border-b border-line bg-paper/60 px-6 py-2 text-xs text-ink-soft"><span className="font-bold tracking-wider uppercase">Subject</span> · {lead.first_subject}</div>}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-paper/40 px-6 py-5">
        {data.messages.map((m: any) => <Message key={m.id} m={m} lead={lead} />)}
        <div ref={end} />
      </div>
      <div className="border-t border-line bg-white p-4">
        <textarea className="input min-h-24 resize-y text-[15px] leading-relaxed" placeholder={`Reply to ${lead.first_name || 'them'}…`} value={reply} onChange={(e) => setReply(e.target.value)} />
        <div className="mt-2.5 flex items-center justify-between gap-3">
          <span className="text-xs text-slate-500">Goes out from the same mailbox, in the same thread.</span>
          <button className="btn-primary" disabled={!reply.trim() || busy} onClick={async () => {
            setBusy(true);
            try { await api(`/inbox/${clId}/reply`, { body: { body: reply } }); setReply(''); reload(); toast('Reply sent.'); } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
          }}>{busy ? 'Sending…' : 'Send reply'}</button>
        </div>
      </div>
    </div>
  );
}
