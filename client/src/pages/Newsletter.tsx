import { useEffect, useState } from 'react';
import { Link, NavLink, Route, Routes, useNavigate } from 'react-router-dom';
import Papa from 'papaparse';
import { useLoad, Page, Badge, Empty, Stat, Alert, Modal, Toggle } from '../ui';
import { api, fmtDate, pct } from '../api';
import { askConfirm, toast } from '../dialogs';

const TABS = [
  ['', 'Issues'],
  ['subscribers', 'Subscribers'],
  ['form', 'Sign-up form'],
  ['settings', 'Settings'],
] as const;

export function Newsletter() {
  const overview = useLoad<any>('/newsletter/overview');
  const nav = useNavigate();
  const create = async () => {
    const issue = await api('/newsletter/issues', { body: {} });
    nav(`/newsletter/issues/${issue.id}`);
  };
  return (
    <Page title="Newsletter" actions={<button className="btn-primary" onClick={create}>+ New issue</button>}>
      <div className="mb-6 flex gap-1 border-b border-slate-200">
        {TABS.map(([to, label]) => (
          <NavLink
            key={to}
            to={`/newsletter/${to}`.replace(/\/$/, '')}
            end
            className={({ isActive }) => `-mb-px border-b-2 px-4 py-2.5 text-sm font-medium ${isActive ? 'border-brand text-brand' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
          >
            {label}
          </NavLink>
        ))}
      </div>
      <Routes>
        <Route index element={<Issues overview={overview.data} onCreate={create} />} />
        <Route path="subscribers" element={<Subscribers onChange={overview.reload} />} />
        <Route path="form" element={<SignupForm overview={overview.data} onSaved={overview.reload} />} />
        <Route path="settings" element={<SettingsTab onSaved={overview.reload} />} />
      </Routes>
    </Page>
  );
}

// ---------- Issues ----------

function Issues({ overview, onCreate }: { overview: any; onCreate: () => void }) {
  const { data, reload } = useLoad<any[]>('/newsletter/issues');
  const nav = useNavigate();
  // keep progress fresh while something is going out
  useEffect(() => {
    if (!data?.some((i) => i.status === 'sending')) return;
    const t = setInterval(reload, 10000);
    return () => clearInterval(t);
  }, [data, reload]);
  if (!overview || !data) return <>Loading…</>;
  const { counts, rates, growth, problems } = overview;
  const max = Math.max(1, ...growth.map((g: any) => g.n));
  const days = Array.from({ length: 30 }, (_, i) => new Date(Date.now() - (29 - i) * 86400000).toISOString().slice(0, 10));
  const byDay = new Map<string, number>(growth.map((g: any) => [g.day, g.n]));
  return (
    <div className="space-y-6">
      {problems.length > 0 && (
        <Alert tone="warn">
          <b>Before you can send:</b> {problems.join(' ')} <Link className="underline" to="/newsletter/settings">Open settings</Link>
        </Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Active subscribers" value={counts.active.toLocaleString()} hint={counts.pending ? `${counts.pending} waiting to confirm` : undefined} />
        <Stat label="New in 30 days" value={`+${counts.new_30d}`} hint={`${counts.unsubscribed_30d} unsubscribed`} tone={counts.new_30d > counts.unsubscribed_30d ? 'ok' : undefined} />
        <Stat label="Open rate" value={pct(rates.opened, rates.sent)} hint="Last 90 days" />
        <Stat label="Click rate" value={pct(rates.clicked, rates.sent)} hint="Last 90 days" />
      </div>

      <div className="card p-5">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-sm font-semibold">New subscribers, last 30 days</h2>
          <span className="text-xs text-slate-500">{growth.reduce((a: number, g: any) => a + g.n, 0)} total</span>
        </div>
        <div className="flex h-24 items-end gap-1">
          {days.map((d) => {
            const n = byDay.get(d) || 0;
            return <div key={d} title={`${d}: ${n}`} className={`flex-1 rounded-t ${n ? 'bg-brand' : 'bg-slate-100'}`} style={{ height: n ? `${Math.max(8, (n / max) * 100)}%` : '4px' }} />;
          })}
        </div>
      </div>

      {data.length === 0 ? (
        <Empty>
          No issues yet. <button className="text-brand underline" onClick={onCreate}>Write your first issue</button>
        </Empty>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-slate-200 bg-slate-50">
              <tr><th className="th">Issue</th><th className="th">Status</th><th className="th">Recipients</th><th className="th">Opened</th><th className="th">Clicked</th><th className="th">Unsubscribed</th><th className="th">Date</th><th className="th"></th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.map((i) => (
                <tr key={i.id} className="hover:bg-slate-50">
                  <td className="td font-medium">
                    <Link to={`/newsletter/issues/${i.id}`} className="hover:text-brand">{i.subject || <span className="text-slate-400">Untitled issue</span>}</Link>
                    {i.audience_tag && <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs font-normal text-slate-600">tag: {i.audience_tag}</span>}
                  </td>
                  <td className="td"><Badge value={i.status} />{i.status === 'sending' && <span className="ml-2 text-xs text-slate-500">{i.stats.sent}/{i.stats.recipients - i.stats.skipped}</span>}</td>
                  <td className="td">{i.stats.sent || '—'}</td>
                  <td className="td">{i.stats.sent ? <>{i.stats.opened} <span className="text-xs text-slate-500">({pct(i.stats.opened, i.stats.sent)})</span></> : '—'}</td>
                  <td className="td">{i.stats.sent ? <>{i.stats.clicked} <span className="text-xs text-slate-500">({pct(i.stats.clicked, i.stats.sent)})</span></> : '—'}</td>
                  <td className="td">{i.stats.sent ? i.stats.unsubscribed : '—'}</td>
                  <td className="td text-xs text-slate-500">{i.status === 'scheduled' ? `Sends ${fmtDate(i.scheduled_at)}` : fmtDate(i.started_at || i.updated_at)}</td>
                  <td className="td text-right">
                    <button className="text-xs text-slate-500 hover:text-brand" onClick={async () => { const c = await api(`/newsletter/issues/${i.id}/duplicate`, { body: {} }); nav(`/newsletter/issues/${c.id}`); }}>Duplicate</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------- Subscribers ----------

type Parsed = { email: string; first_name?: string; last_name?: string };

/** Reads a CSV or a pasted list. Finds the email column by header name, or by where the @ signs are. */
function parseSubscribers(text: string): Parsed[] {
  const rows = (Papa.parse<string[]>(text.trim(), { skipEmptyLines: true }).data || []).map((r) => r.map((c) => String(c ?? '').trim()));
  if (!rows.length) return [];
  const hasHeader = !rows[0].some((c) => c.includes('@'));
  const header = hasHeader ? rows[0].map((h) => h.toLowerCase()) : [];
  const body = hasHeader ? rows.slice(1) : rows;
  const find = (re: RegExp) => header.findIndex((h) => re.test(h));
  let emailCol = find(/e-?mail/);
  if (emailCol < 0) emailCol = (body[0] || []).findIndex((c) => c.includes('@'));
  if (emailCol < 0) return [];
  let firstCol = find(/^first|first.?name|^name$|^full.?name$/);
  const lastCol = find(/^last|last.?name|surname/);
  if (!hasHeader && firstCol < 0 && (body[0]?.length || 0) > 1) firstCol = emailCol === 0 ? 1 : 0;
  const seen = new Set<string>();
  const out: Parsed[] = [];
  for (const r of body) {
    const email = (r[emailCol] || '').toLowerCase();
    if (!email.includes('@') || seen.has(email)) continue;
    seen.add(email);
    let first = firstCol >= 0 ? r[firstCol] || '' : '';
    let last = lastCol >= 0 ? r[lastCol] || '' : '';
    if (first.includes(' ') && !last) [first, last] = [first.split(' ')[0], first.split(' ').slice(1).join(' ')];
    out.push({ email, first_name: first, last_name: last });
  }
  return out;
}

function ImportModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState('');
  const [tags, setTags] = useState('');
  const [welcome, setWelcome] = useState(false);
  const [optIn, setOptIn] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<any>(null);
  const parsed = parseSubscribers(text);
  const run = async () => {
    const total = { added: 0, exists: 0, invalid: 0, blocked: 0 };
    try {
      for (let i = 0; i < parsed.length; i += 500) {
        setBusy(`Importing ${Math.min(i + 500, parsed.length)} of ${parsed.length}…`);
        const r = await api('/newsletter/subscribers', { body: { subscribers: parsed.slice(i, i + 500), tags: tags.split(',').map((t) => t.trim()).filter(Boolean), welcome, confirmed_opt_in: true } });
        for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += r[k] || 0;
      }
      setResult(total);
      onDone();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal title="Add subscribers" onClose={onClose} wide>
      {result ? (
        <div className="space-y-4">
          <Alert tone="ok"><b>{result.added}</b> added. {result.exists} were already subscribed, {result.blocked} skipped (unsubscribed, bounced or on the do-not-contact list), {result.invalid} not valid email addresses.</Alert>
          <div className="flex justify-end"><button className="btn-primary" onClick={onClose}>Done</button></div>
        </div>
      ) : (
        <div className="space-y-4">
          <div>
            <span className="label">Upload a CSV file</span>
            <input type="file" accept=".csv,.txt" className="text-sm" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setText(await f.text()); }} />
          </div>
          <div>
            <span className="label">Or paste emails (one per line, or "email, first name")</span>
            <textarea className="input min-h-36 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} placeholder={'jane@example.com, Jane\nsam@example.com, Sam'} />
            <p className="mt-1 text-xs text-slate-500">{parsed.length ? <>Found <b>{parsed.length}</b> email addresses{parsed[0].first_name ? <>, e.g. {parsed[0].first_name} &lt;{parsed[0].email}&gt;</> : null}.</> : 'Columns named email, first name and last name are picked up automatically.'}</p>
          </div>
          <div>
            <span className="label">Tags (optional, comma separated)</span>
            <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="e.g. remodelers, webinar-oct" />
          </div>
          <Toggle checked={welcome} onChange={setWelcome} label="Send them the welcome email" hint="Leave off when moving an existing list over from another tool." />
          <Toggle checked={optIn} onChange={setOptIn} label="These people asked to receive my emails" hint="A newsletter list is for people who signed up. Cold leads belong in a campaign, not here." />
          <div className="flex items-center justify-end gap-3">
            {busy && <span className="text-xs text-slate-500">{busy}</span>}
            <button className="btn-ghost" onClick={onClose}>Cancel</button>
            <button className="btn-primary" disabled={!parsed.length || !optIn || !!busy} onClick={run}>Add {parsed.length || ''} subscriber{parsed.length === 1 ? '' : 's'}</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function Subscribers({ onChange }: { onChange: () => void }) {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [tag, setTag] = useState('');
  const [page, setPage] = useState(0);
  const [importing, setImporting] = useState(false);
  const query = `?q=${encodeURIComponent(q)}&status=${status}&tag=${encodeURIComponent(tag)}`;
  const { data, reload } = useLoad<any>(`/newsletter/subscribers${query}&page=${page}`);
  const tags = useLoad<any[]>('/newsletter/tags');
  useEffect(() => setPage(0), [q, status, tag]);
  const refresh = () => { reload(); tags.reload(); onChange(); };
  const exportCsv = async () => {
    const r = await api(`/newsletter/subscribers${query}&format=csv`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([r.csv], { type: 'text/csv' }));
    a.download = `newsletter-subscribers-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast(`Exported ${r.count} subscribers`);
  };
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input className="input w-64" placeholder="Search email or name…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input w-40" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="">All statuses</option><option value="active">Active</option><option value="pending">Waiting to confirm</option><option value="unsubscribed">Unsubscribed</option><option value="bounced">Bounced</option>
        </select>
        <select className="input w-44" value={tag} onChange={(e) => setTag(e.target.value)} aria-label="Tag">
          <option value="">All tags</option>
          {tags.data?.map((t) => <option key={t.tag} value={t.tag}>{t.tag} ({t.n})</option>)}
        </select>
        <span className="text-sm text-slate-500">{data ? `${data.total.toLocaleString()} ${data.total === 1 ? 'person' : 'people'}` : ''}</span>
        <div className="ml-auto flex gap-2">
          <button className="btn-ghost" onClick={exportCsv} disabled={!data?.total}>Export CSV</button>
          <button className="btn-primary" onClick={() => setImporting(true)}>+ Add subscribers</button>
        </div>
      </div>
      {!data ? 'Loading…' : data.total === 0 && !q && !status && !tag ? (
        <Empty>No subscribers yet. Add your list, or share the sign-up form so people can join.</Empty>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-slate-200 bg-slate-50">
              <tr><th className="th">Email</th><th className="th">Name</th><th className="th">Status</th><th className="th">Tags</th><th className="th">Opened</th><th className="th">Joined</th><th className="th"></th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.rows.map((s: any) => (
                <tr key={s.id}>
                  <td className="td font-medium">{s.email}</td>
                  <td className="td">{[s.first_name, s.last_name].filter(Boolean).join(' ') || <span className="text-slate-400">—</span>}</td>
                  <td className="td"><Badge value={s.status} /></td>
                  <td className="td">{s.tags.map((t: string) => <span key={t} className="mr-1 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">{t}</span>)}</td>
                  <td className="td text-xs text-slate-500">{s.received ? `${s.opened} of ${s.received}` : '—'}</td>
                  <td className="td text-xs text-slate-500">{fmtDate(s.created_at)} · {s.source}</td>
                  <td className="td space-x-3 text-right whitespace-nowrap">
                    {s.status === 'active' && <button className="text-xs text-slate-500 hover:text-amber-700" onClick={async () => { if (!(await askConfirm({ title: 'Unsubscribe this person?', message: `${s.email} will stop receiving the newsletter. Only they can sign up again.`, confirmLabel: 'Unsubscribe' }))) return; await api(`/newsletter/subscribers/${s.id}`, { method: 'PUT', body: { status: 'unsubscribed' } }); refresh(); }}>Unsubscribe</button>}
                    <button className="text-xs text-slate-500 hover:text-red-600" onClick={async () => { if (!(await askConfirm({ title: 'Delete this subscriber?', message: `${s.email} and their open and click history will be removed for good.`, confirmLabel: 'Delete', danger: true }))) return; await api(`/newsletter/subscribers/${s.id}`, { method: 'DELETE' }); refresh(); }}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {data.rows.length === 0 && <div className="px-6 py-8 text-center text-sm text-slate-500">Nobody matches these filters.</div>}
          {data.total > 100 && (
            <div className="flex items-center justify-between border-t border-slate-200 px-4 py-2.5 text-sm">
              <span className="text-slate-500">Showing {page * 100 + 1}–{Math.min((page + 1) * 100, data.total)}</span>
              <span className="space-x-2">
                <button className="btn-ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
                <button className="btn-ghost" disabled={(page + 1) * 100 >= data.total} onClick={() => setPage(page + 1)}>Next</button>
              </span>
            </div>
          )}
        </div>
      )}
      {importing && <ImportModal onClose={() => setImporting(false)} onDone={refresh} />}
    </div>
  );
}

// ---------- Sign-up form ----------

function CopyBox({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <span className="label mb-0">{label}</span>
        <button className="text-xs text-brand hover:underline" onClick={() => navigator.clipboard.writeText(value).then(() => toast('Copied'))}>Copy</button>
      </div>
      {mono ? <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">{value}</pre> : <input className="input" readOnly value={value} onFocus={(e) => e.target.select()} />}
    </div>
  );
}

function useSettings(onSaved: () => void) {
  const { data, reload } = useLoad<any>('/newsletter/settings');
  const [form, setForm] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (data) setForm(data.settings); }, [data]);
  const set = (patch: any) => setForm((f: any) => ({ ...f, ...patch }));
  const dirty = !!data && !!form && JSON.stringify(form) !== JSON.stringify(data.settings);
  const save = async () => {
    setSaving(true);
    try {
      await api('/newsletter/settings', { method: 'PUT', body: form });
      await reload();
      onSaved();
      toast('Saved');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };
  return { data, form, set, dirty, save, saving };
}

function SaveBar({ dirty, saving, save }: { dirty: boolean; saving: boolean; save: () => void }) {
  return (
    <div className="flex items-center gap-3">
      <button className="btn-primary" disabled={!dirty || saving} onClick={save}>{saving ? 'Saving…' : 'Save changes'}</button>
      {dirty && <span className="text-xs text-amber-700">You have unsaved changes</span>}
    </div>
  );
}

function SignupForm({ overview, onSaved }: { overview: any; onSaved: () => void }) {
  const { data, form, set, dirty, save, saving } = useSettings(onSaved);
  if (!data || !form) return <>Loading…</>;
  const base = data.publicUrl;
  const embed = `<form action="${base}/n/subscribe" method="post" target="_blank">
  <input type="text" name="first_name" placeholder="First name">
  <input type="email" name="email" placeholder="Email address" required>
  <input type="text" name="website" style="display:none" tabindex="-1" autocomplete="off">
  <button type="submit">Subscribe</button>
</form>`;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="card space-y-4 p-5">
        <h2 className="font-semibold">Share your sign-up page</h2>
        <p className="text-sm text-slate-500">Anyone who fills in this page joins your subscriber list{overview?.counts ? ` (${overview.counts.active.toLocaleString()} so far)` : ''}. Put the link in your LinkedIn profile, email signature and website.</p>
        <CopyBox label="Sign-up page" value={`${base}/n/subscribe`} />
        <a className="btn-ghost" href={`${base}/n/subscribe`} target="_blank" rel="noreferrer">Open the page</a>
        {form.archive_enabled && <CopyBox label="Past issues (public archive)" value={`${base}/n/archive`} />}
        <CopyBox label="Form for your own website (paste into the page's HTML)" value={embed} mono />
        <p className="text-xs text-slate-500">Add <code>&lt;input type="hidden" name="tag" value="website"&gt;</code> inside the form to tag everyone who signs up through it.</p>
      </div>
      <div className="card space-y-4 p-5">
        <h2 className="font-semibold">What happens when someone signs up</h2>
        <Toggle checked={form.double_opt_in} onChange={(v) => set({ double_opt_in: v })} label="Ask new subscribers to confirm by email" hint="They get an email with a confirm button first. Keeps fake and mistyped addresses off your list." />
        <Toggle checked={form.welcome_enabled} onChange={(v) => set({ welcome_enabled: v })} label="Send a welcome email" hint="Goes out within a minute of signing up (or confirming)." />
        {form.welcome_enabled && (
          <>
            <div><span className="label">Welcome subject</span><input className="input" value={form.welcome_subject} onChange={(e) => set({ welcome_subject: e.target.value })} /></div>
            <div>
              <span className="label">Welcome message</span>
              <textarea className="input min-h-40" value={form.welcome_body} onChange={(e) => set({ welcome_body: e.target.value })} />
              <p className="mt-1 text-xs text-slate-500">Use <code>{'{{first_name|there}}'}</code> for their name and <code>{'{{newsletter}}'}</code> for the newsletter's name.</p>
            </div>
          </>
        )}
        <SaveBar dirty={dirty} saving={saving} save={save} />
      </div>
    </div>
  );
}

// ---------- Settings ----------

function SettingsTab({ onSaved }: { onSaved: () => void }) {
  const { data, form, set, dirty, save, saving } = useSettings(onSaved);
  if (!data || !form) return <>Loading…</>;
  const chosen: number[] = form.mailbox_ids;
  const perDay = chosen.length * form.daily_per_mailbox;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="card space-y-4 p-5">
        <h2 className="font-semibold">About the newsletter</h2>
        <div><span className="label">Name</span><input className="input" value={form.name} onChange={(e) => set({ name: e.target.value })} /></div>
        <div><span className="label">One-line description (shown on the sign-up page)</span><input className="input" value={form.description} onChange={(e) => set({ description: e.target.value })} /></div>
        <div className="grid grid-cols-[1fr_140px] gap-3">
          <div><span className="label">Logo address (optional, https)</span><input className="input" value={form.logo_url} onChange={(e) => set({ logo_url: e.target.value })} placeholder="https://…/logo.png" /></div>
          <div><span className="label">Brand colour</span><div className="flex gap-2"><input type="color" className="h-9 w-11 rounded border border-slate-300" value={form.accent} onChange={(e) => set({ accent: e.target.value })} /><input className="input" value={form.accent} onChange={(e) => set({ accent: e.target.value })} /></div></div>
        </div>
        <div>
          <span className="label">Business postal address (shown in every email's footer)</span>
          <input className="input" value={form.address} onChange={(e) => set({ address: e.target.value })} placeholder="Company name, street, city, country" />
          <p className="mt-1 text-xs text-slate-500">Email law in the US and most other countries requires a postal address in marketing emails.</p>
        </div>
        <Toggle checked={form.archive_enabled} onChange={(v) => set({ archive_enabled: v })} label="Public archive of past issues" hint={'Adds a "View in browser" link to each email and a page listing sent issues.'} />
        <Toggle checked={form.track_opens} onChange={(v) => set({ track_opens: v })} label="Count opens" />
        <Toggle checked={form.track_clicks} onChange={(v) => set({ track_clicks: v })} label="Count link clicks" />
      </div>

      <div className="card space-y-4 p-5">
        <h2 className="font-semibold">Sending</h2>
        <div><span className="label">Sender name subscribers see</span><input className="input" value={form.from_name} onChange={(e) => set({ from_name: e.target.value })} /></div>
        <div>
          <span className="label">Send from</span>
          <div className="max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
            {data.mailboxes.map((m: any) => (
              <label key={m.id} className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-slate-50">
                <input type="checkbox" className="h-4 w-4 accent-brand" checked={chosen.includes(m.id)} onChange={(e) => set({ mailbox_ids: e.target.checked ? [...chosen, m.id] : chosen.filter((x) => x !== m.id) })} />
                <span className="flex-1">{m.email}</span>
                {m.status !== 'active' && <Badge value={m.status} />}
                {m.running_campaigns > 0 && <span className="text-xs text-amber-700">also sends cold campaigns</span>}
              </label>
            ))}
            {data.mailboxes.length === 0 && <div className="px-3 py-4 text-sm text-slate-500">No mailboxes yet. <Link className="underline" to="/mailboxes">Add one</Link></div>}
          </div>
          <p className="mt-1 text-xs text-slate-500">Best: one mailbox used only for the newsletter, so subscribers always see the same sender and cold outreach is not affected.</p>
        </div>
        <div><span className="label">Replies go to (optional)</span><input className="input" value={form.reply_to} onChange={(e) => set({ reply_to: e.target.value })} placeholder="Leave empty to use the sending mailbox" /></div>
        <div className="grid grid-cols-2 gap-3">
          <div><span className="label">Emails per minute, per mailbox</span><input type="number" min={1} max={60} className="input" value={form.per_minute} onChange={(e) => set({ per_minute: Number(e.target.value) || 1 })} /></div>
          <div><span className="label">Emails per day, per mailbox</span><input type="number" min={1} max={1900} className="input" value={form.daily_per_mailbox} onChange={(e) => set({ daily_per_mailbox: Number(e.target.value) || 1 })} /></div>
        </div>
        <Alert tone="info">
          {chosen.length ? <>With these settings the newsletter can reach up to <b>{perDay.toLocaleString()}</b> subscribers a day. A bigger list is spread over several days automatically.</> : 'Choose at least one mailbox to send from.'} Google allows about 2,000 emails a day per Workspace mailbox; raise the daily number gradually on a mailbox that has only sent small volumes.
        </Alert>
        <SaveBar dirty={dirty} saving={saving} save={save} />
      </div>
    </div>
  );
}
