import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useLoad, Badge, Stat, Alert, Modal } from '../ui';
import { api, fmtDate, pct } from '../api';
import { askConfirm, askText, toast } from '../dialogs';

export function NewsletterIssue() {
  const { id } = useParams();
  const { data, reload, error } = useLoad<any>(`/newsletter/issues/${id}`);
  if (error) return <div className="p-8"><Alert tone="error">{error}</Alert></div>;
  if (!data) return <div className="p-8 text-sm text-slate-500">Loading…</div>;
  return data.issue.status === 'draft' || data.issue.status === 'scheduled' ? <Editor key={data.issue.status} data={data} reload={reload} /> : <Report data={data} reload={reload} />;
}

function Header({ issue, children }: { issue: any; children?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-center gap-3">
      <Link to="/newsletter" className="text-sm text-slate-500 hover:text-brand">← Newsletter</Link>
      <h1 className="min-w-0 flex-1 truncate text-xl font-semibold text-brand-dark">{issue.subject || 'Untitled issue'}</h1>
      <Badge value={issue.status} />
      {children}
    </div>
  );
}

function Preview({ html, className = '' }: { html: string; className?: string }) {
  const [mobile, setMobile] = useState(false);
  return (
    <div className={`card flex flex-col overflow-hidden ${className}`}>
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2">
        <span className="text-xs font-medium tracking-wide text-slate-500 uppercase">Preview</span>
        <div className="flex gap-1 text-xs">
          {[['Desktop', false], ['Phone', true]].map(([label, m]) => (
            <button key={String(label)} className={`rounded px-2 py-1 ${mobile === m ? 'bg-slate-200 font-medium' : 'text-slate-500 hover:bg-slate-100'}`} onClick={() => setMobile(m as boolean)}>{label}</button>
          ))}
        </div>
      </div>
      <div className="flex-1 bg-slate-100 p-3">
        {/* sandbox: the preview can never run scripts or navigate the app */}
        <iframe title="Email preview" sandbox="" srcDoc={html} className="mx-auto block h-full min-h-[560px] rounded-lg border border-slate-200 bg-white" style={{ width: mobile ? 390 : '100%' }} />
      </div>
    </div>
  );
}

const TOOLS: [string, string, (t: Tools) => void][] = [
  ['B', 'Bold', (t) => t.wrap('**', '**', 'bold text')],
  ['I', 'Italic', (t) => t.wrap('*', '*', 'italic text')],
  ['H', 'Heading', (t) => t.block('## ', 'Heading')],
  ['Link', 'Link', (t) => t.link()],
  ['List', 'Bullet list', (t) => t.block('- ', 'List item')],
  ['Quote', 'Quote', (t) => t.block('> ', 'Quote')],
  ['Button', 'Button', (t) => t.button()],
  ['Image', 'Image', (t) => t.image()],
  ['Line', 'Divider line', (t) => t.insert('\n\n---\n\n')],
  ['Name', "Subscriber's first name", (t) => t.insert('{{first_name|there}}')],
];
type Tools = { wrap: (a: string, b: string, ph: string) => void; block: (prefix: string, ph: string) => void; insert: (s: string) => void; link: () => void; button: () => void; image: () => void };

function Editor({ data, reload }: { data: any; reload: () => void }) {
  const issue = data.issue;
  const locked = issue.status === 'scheduled';
  const nav = useNavigate();
  const [subject, setSubject] = useState<string>(issue.subject);
  const [previewText, setPreviewText] = useState<string>(issue.preview_text);
  const [body, setBody] = useState<string>(issue.body);
  const [tag, setTag] = useState<string>(issue.audience_tag || '');
  const [html, setHtml] = useState('');
  const [state, setState] = useState<'saved' | 'saving' | 'unsaved'>('saved');
  const [sending, setSending] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const tags = useLoad<any[]>('/newsletter/tags');
  const audience = useLoad<{ count: number }>(`/newsletter/audience?tag=${encodeURIComponent(tag)}`);
  const latest = useRef({ subject, previewText, body, tag });
  latest.current = { subject, previewText, body, tag };
  const saved = useRef({ subject: issue.subject, previewText: issue.preview_text, body: issue.body, tag: issue.audience_tag || '' });

  const save = async () => {
    const v = latest.current;
    if (locked || JSON.stringify(v) === JSON.stringify(saved.current)) return;
    setState('saving');
    try {
      await api(`/newsletter/issues/${issue.id}`, { method: 'PUT', body: { subject: v.subject, preview_text: v.previewText, body: v.body, audience_tag: v.tag || null } });
      saved.current = v;
      setState(JSON.stringify(latest.current) === JSON.stringify(v) ? 'saved' : 'unsaved');
    } catch (e: any) {
      setState('unsaved');
      toast(e.message, 'error');
    }
  };
  // autosave shortly after typing stops
  useEffect(() => {
    if (locked || JSON.stringify(latest.current) === JSON.stringify(saved.current)) return;
    setState('unsaved');
    const t = setTimeout(save, 1200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subject, previewText, body, tag]);
  // live preview
  useEffect(() => {
    const t = setTimeout(() => api('/newsletter/preview', { body: { subject, preview_text: previewText, body } }).then((r) => setHtml(r.html)).catch(() => {}), 350);
    return () => clearTimeout(t);
  }, [subject, previewText, body]);

  const edit = (fn: (value: string, start: number, end: number) => { text: string; from: number; to: number }) => {
    const el = area.current;
    if (!el) return;
    const r = fn(el.value, el.selectionStart, el.selectionEnd);
    setBody(r.text);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(r.from, r.to);
    });
  };
  const tools: Tools = {
    wrap: (a, b, ph) => edit((v, s, e) => { const sel = v.slice(s, e) || ph; return { text: v.slice(0, s) + a + sel + b + v.slice(e), from: s + a.length, to: s + a.length + sel.length }; }),
    block: (prefix, ph) => edit((v, s, e) => {
      const sel = v.slice(s, e) || ph;
      const lines = sel.split('\n').map((l) => prefix + l).join('\n');
      const pre = s > 0 && v[s - 1] !== '\n' ? '\n\n' : '';
      return { text: v.slice(0, s) + pre + lines + v.slice(e), from: s + pre.length + prefix.length, to: s + pre.length + lines.length };
    }),
    insert: (text) => edit((v, s, e) => ({ text: v.slice(0, s) + text + v.slice(e), from: s + text.length, to: s + text.length })),
    link: async () => {
      const url = await askText({ title: 'Add a link', label: 'Web address', placeholder: 'https://…', confirmLabel: 'Add link' });
      if (url) tools.wrap('[', `](${url})`, 'link text');
    },
    button: async () => {
      const url = await askText({ title: 'Add a button', label: 'Where should the button go?', placeholder: 'https://…', confirmLabel: 'Next' });
      if (!url) return;
      const label = await askText({ title: 'Add a button', label: 'Button text', initial: 'Read more', confirmLabel: 'Add button' });
      if (label) tools.insert(`\n\n[[${label}|${url}]]\n\n`);
    },
    image: async () => {
      const url = await askText({ title: 'Add an image', label: 'Image address (must start with https://)', placeholder: 'https://…/picture.jpg', confirmLabel: 'Add image' });
      if (url) tools.insert(`\n\n![](${url})\n\n`);
    },
  };

  const sendTest = async () => {
    const to = await askText({ title: 'Send a test email', label: 'Send it to', initial: localStorage.getItem('nl-test-to') || '', placeholder: 'you@example.com', confirmLabel: 'Send test' });
    if (!to) return;
    await save();
    try {
      const r = await api(`/newsletter/issues/${issue.id}/test`, { body: { to } });
      localStorage.setItem('nl-test-to', to);
      toast(`Test sent to ${to} from ${r.from}`);
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };

  return (
    <div className="mx-auto max-w-[1500px] px-6 py-6">
      <Header issue={{ ...issue, subject }}>
        {!locked && <span className="text-xs text-slate-400">{state === 'saved' ? 'Saved' : state === 'saving' ? 'Saving…' : 'Unsaved changes'}</span>}
        <button className="btn-danger" onClick={async () => { if (!(await askConfirm({ title: 'Delete this issue?', message: 'The draft will be removed for good.', confirmLabel: 'Delete', danger: true }))) return; await api(`/newsletter/issues/${issue.id}`, { method: 'DELETE' }); nav('/newsletter'); }}>Delete</button>
        <button className="btn-ghost" onClick={sendTest}>Send test</button>
        {locked ? (
          <button className="btn-ghost" onClick={async () => { await api(`/newsletter/issues/${issue.id}/unschedule`, { body: {} }); reload(); }}>Cancel schedule</button>
        ) : (
          <button className="btn-primary" onClick={async () => { await save(); setSending(true); }}>Review and send</button>
        )}
      </Header>
      {locked && <div className="mb-4"><Alert tone="info">Scheduled to send <b>{fmtDate(issue.scheduled_at)}</b> to {data.audience.toLocaleString()} subscribers. Cancel the schedule to make changes.</Alert></div>}
      {data.problems.length > 0 && <div className="mb-4"><Alert tone="warn"><b>Before you can send:</b> {data.problems.join(' ')} <Link className="underline" to="/newsletter/settings">Open settings</Link></Alert></div>}

      <div className="grid gap-5 xl:grid-cols-2">
        <div className="card space-y-4 p-5">
          <div>
            <span className="label">Subject line</span>
            <input className="input text-base font-medium" value={subject} disabled={locked} onChange={(e) => setSubject(e.target.value)} placeholder="What is this issue about?" maxLength={200} />
            <p className={`mt-1 text-xs ${subject.length > 60 ? 'text-amber-700' : 'text-slate-400'}`}>{subject.length} characters{subject.length > 60 ? '. Phones cut subjects off at about 60.' : ''}</p>
          </div>
          <div>
            <span className="label">Preview text (the grey line next to the subject in the inbox)</span>
            <input className="input" value={previewText} disabled={locked} onChange={(e) => setPreviewText(e.target.value)} placeholder="One line that makes people want to open" maxLength={200} />
          </div>
          <div>
            <span className="label">Content</span>
            <div className="flex flex-wrap gap-1 rounded-t-lg border border-b-0 border-slate-300 bg-slate-50 px-2 py-1.5">
              {TOOLS.map(([label, title, run]) => (
                <button key={label} type="button" title={title} disabled={locked} className={`rounded px-2 py-1 text-xs text-slate-700 hover:bg-slate-200 disabled:opacity-40 ${label === 'B' ? 'font-bold' : label === 'I' ? 'italic' : ''}`} onClick={() => run(tools)}>{label}</button>
              ))}
            </div>
            <textarea ref={area} className="input min-h-[440px] rounded-t-none font-mono text-[13px] leading-relaxed" value={body} disabled={locked} onChange={(e) => setBody(e.target.value)} spellCheck />
            <p className="mt-1 text-xs text-slate-500">Leave an empty line between paragraphs. <code>## Heading</code>, <code>**bold**</code>, <code>- list</code>, <code>---</code> for a line. The buttons above write these for you.</p>
          </div>
          <div>
            <span className="label">Who gets it</span>
            <div className="flex items-center gap-3">
              <select className="input w-64" value={tag} disabled={locked} onChange={(e) => setTag(e.target.value)}>
                <option value="">All active subscribers</option>
                {tags.data?.map((t) => <option key={t.tag} value={t.tag}>Only tag: {t.tag}</option>)}
              </select>
              <span className="text-sm text-slate-600">{audience.data ? `${audience.data.count.toLocaleString()} ${audience.data.count === 1 ? 'person' : 'people'}` : ''}</span>
            </div>
          </div>
        </div>
        <Preview html={html} className="xl:sticky xl:top-4 xl:h-[calc(100vh-2rem)]" />
      </div>
      {sending && <SendModal data={data} subject={subject} audience={audience.data?.count ?? data.audience} onClose={() => setSending(false)} onDone={() => { setSending(false); reload(); }} />}
    </div>
  );
}

function SendModal({ data, subject, audience, onClose, onDone }: { data: any; subject: string; audience: number; onClose: () => void; onDone: () => void }) {
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const [at, setAt] = useState(() => {
    const d = new Date(Date.now() + 86400000);
    d.setHours(9, 0, 0, 0);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  const [busy, setBusy] = useState(false);
  const { pace } = data;
  const perDay = pace.mailboxes * pace.daily_per_mailbox;
  const days = perDay ? Math.ceil(audience / perDay) : 0;
  const minutes = pace.mailboxes ? Math.ceil(audience / (pace.mailboxes * pace.per_minute)) : 0;
  const duration = days > 1 ? `about ${days} days (${perDay.toLocaleString()} a day)` : minutes < 2 ? 'a minute or two' : minutes < 90 ? `about ${minutes} minutes` : `about ${Math.round(minutes / 60)} hours`;
  const go = async () => {
    setBusy(true);
    try {
      await api(`/newsletter/issues/${data.issue.id}/send`, { body: when === 'later' ? { scheduled_at: new Date(at).toISOString() } : {} });
      toast(when === 'later' ? 'Issue scheduled' : 'Sending started');
      onDone();
    } catch (e: any) {
      toast(e.message, 'error');
      setBusy(false);
    }
  };
  return (
    <Modal title="Send this issue" onClose={onClose}>
      <div className="space-y-4">
        <dl className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
          <div className="flex justify-between gap-4 px-3 py-2"><dt className="text-slate-500">Subject</dt><dd className="text-right font-medium">{subject || '(none)'}</dd></div>
          <div className="flex justify-between gap-4 px-3 py-2"><dt className="text-slate-500">Goes to</dt><dd className="font-medium">{audience.toLocaleString()} subscriber{audience === 1 ? '' : 's'}{data.issue.audience_tag ? ` tagged "${data.issue.audience_tag}"` : ''}</dd></div>
          <div className="flex justify-between gap-4 px-3 py-2"><dt className="text-slate-500">Takes</dt><dd className="font-medium">{duration}</dd></div>
        </dl>
        <div className="space-y-2 text-sm">
          <label className="flex items-center gap-2"><input type="radio" className="accent-brand" checked={when === 'now'} onChange={() => setWhen('now')} /> Send now</label>
          <label className="flex items-center gap-2"><input type="radio" className="accent-brand" checked={when === 'later'} onChange={() => setWhen('later')} /> Schedule for later</label>
          {when === 'later' && <input type="datetime-local" className="input w-64" value={at} onChange={(e) => setAt(e.target.value)} />}
        </div>
        <p className="text-xs text-slate-500">Once sending starts the content can't be changed. You can pause it at any point.</p>
        <div className="flex justify-end gap-2">
          <button className="btn-ghost" onClick={onClose}>Back to editing</button>
          <button className="btn-primary" disabled={busy || !audience} onClick={go}>{when === 'later' ? 'Schedule' : `Send to ${audience.toLocaleString()} subscriber${audience === 1 ? '' : 's'}`}</button>
        </div>
      </div>
    </Modal>
  );
}

const FILTERS = [['all', 'Everyone'], ['opened', 'Opened'], ['not_opened', "Didn't open"], ['clicked', 'Clicked'], ['problems', 'Not delivered']] as const;

function Report({ data, reload }: { data: any; reload: () => void }) {
  const { issue, stats, clicks } = data;
  const nav = useNavigate();
  const [filter, setFilter] = useState('all');
  const [html, setHtml] = useState<string | null>(null);
  const recipients = useLoad<any[]>(`/newsletter/issues/${issue.id}/recipients?filter=${filter}`);
  const active = issue.status === 'sending';
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => { reload(); recipients.reload(); }, 8000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  const target = stats.recipients - stats.skipped;
  const act = (path: string) => async () => { try { await api(`/newsletter/issues/${issue.id}/${path}`, { body: {} }); reload(); } catch (e: any) { toast(e.message, 'error'); } };
  return (
    <div className="mx-auto max-w-7xl px-6 py-6">
      <Header issue={issue}>
        <button className="btn-ghost" onClick={async () => setHtml((await api('/newsletter/preview', { body: { subject: issue.subject, preview_text: issue.preview_text, body: issue.body } })).html)}>View email</button>
        {data.webUrl && <a className="btn-ghost" href={data.webUrl} target="_blank" rel="noreferrer">Web version</a>}
        <button className="btn-ghost" onClick={async () => { const c = await api(`/newsletter/issues/${issue.id}/duplicate`, { body: {} }); nav(`/newsletter/issues/${c.id}`); }}>Duplicate</button>
        {active && <button className="btn-danger" onClick={act('pause')}>Pause sending</button>}
        {issue.status === 'paused' && <button className="btn-primary" onClick={act('resume')}>Resume sending</button>}
      </Header>

      {(active || issue.status === 'paused') && (
        <div className="card mb-5 p-4">
          <div className="mb-2 flex justify-between text-sm"><span className="font-medium">{active ? 'Sending…' : 'Paused'}</span><span className="text-slate-500">{stats.sent.toLocaleString()} of {target.toLocaleString()} sent</span></div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className={`h-full ${active ? 'bg-brand' : 'bg-amber-400'}`} style={{ width: `${target ? (stats.sent / target) * 100 : 0}%` }} /></div>
          {data.problems.length > 0 && <p className="mt-2 text-xs text-amber-700">{data.problems.join(' ')}</p>}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Stat label="Sent" value={stats.sent.toLocaleString()} hint={issue.started_at ? `Started ${fmtDate(issue.started_at)}` : undefined} />
        <Stat label="Opened" value={pct(stats.opened, stats.sent)} hint={`${stats.opened.toLocaleString()} people`} tone="ok" />
        <Stat label="Clicked" value={pct(stats.clicked, stats.sent)} hint={`${stats.clicked.toLocaleString()} people`} />
        <Stat label="Unsubscribed" value={stats.unsubscribed} hint={pct(stats.unsubscribed, stats.sent)} tone={stats.unsubscribed / Math.max(1, stats.sent) > 0.01 ? 'warn' : undefined} />
        <Stat label="Bounced" value={stats.bounced} hint={stats.failed ? `${stats.failed} failed to send` : pct(stats.bounced, stats.sent)} tone={stats.bounced / Math.max(1, stats.sent) > 0.03 ? 'bad' : undefined} />
      </div>
      <p className="mt-2 text-xs text-slate-500">Opens are approximate: Apple Mail opens every email automatically, and some inboxes block the counter.</p>

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_1.3fr]">
        <div className="card h-fit">
          <h2 className="border-b border-slate-200 px-5 py-3 text-sm font-semibold">Link clicks</h2>
          {clicks.length === 0 ? <div className="px-5 py-6 text-sm text-slate-500">No clicks yet.</div> : (
            <ul className="divide-y divide-slate-100">
              {clicks.map((c: any) => (
                <li key={c.url} className="flex items-center gap-3 px-5 py-2.5 text-sm">
                  <a href={c.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-brand hover:underline">{c.url.replace(/^https?:\/\//, '')}</a>
                  <span className="shrink-0 font-medium">{c.people}</span><span className="shrink-0 text-xs text-slate-500">{c.people === 1 ? 'person' : 'people'}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="card">
          <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 px-4 py-2">
            <h2 className="mr-2 text-sm font-semibold">Recipients</h2>
            {FILTERS.map(([v, label]) => <button key={v} className={`rounded px-2 py-1 text-xs ${filter === v ? 'bg-slate-200 font-medium' : 'text-slate-500 hover:bg-slate-100'}`} onClick={() => setFilter(v)}>{label}</button>)}
          </div>
          <div className="max-h-[480px] overflow-y-auto">
            <table className="w-full">
              <tbody className="divide-y divide-slate-100">
                {recipients.data?.map((r) => (
                  <tr key={r.id}>
                    <td className="td">{r.email}{r.first_name && <span className="ml-2 text-xs text-slate-500">{r.first_name}</span>}</td>
                    <td className="td"><Badge value={r.status} />{r.error && r.status !== 'sent' && <span className="ml-2 text-xs text-slate-500">{r.error}</span>}</td>
                    <td className="td text-right text-xs text-slate-500">{r.clicked_at ? `Clicked ${r.click_count}×` : r.opened_at ? `Opened ${fmtDate(r.opened_at)}` : r.sent_at ? `Sent ${fmtDate(r.sent_at)}` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {recipients.data?.length === 0 && <div className="px-5 py-6 text-sm text-slate-500">Nobody here.</div>}
            {recipients.data?.length === 500 && <div className="px-5 py-3 text-xs text-slate-500">Showing the first 500.</div>}
          </div>
        </div>
      </div>
      {html !== null && <Modal title={issue.subject} onClose={() => setHtml(null)} wide><Preview html={html} /></Modal>}
    </div>
  );
}
