import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useLoad, Page, Alert, Badge } from '../../ui';
import { api, fmtDate } from '../../api';
import { askConfirm, askText } from '../../dialogs';
import { ContactForm } from './Contacts';
import { AppointmentForm } from './Calendar';
import { DealForm } from './Deals';
import { MessageBox, Tag, money, nameOf, run } from './common';

export function Contact() {
  const { id } = useParams();
  const nav = useNavigate();
  const { data: c, error, reload } = useLoad<any>(`/crm/contacts/${id}`);
  const { data: fields } = useLoad<any[]>('/crm/fields');
  const [mode, setMode] = useState<'text' | 'email' | 'note'>('text');
  const [body, setBody] = useState('');
  const [subject, setSubject] = useState('');
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState<'edit' | 'book' | 'deal' | null>(null);
  const history = useMemo(() => !c ? [] : [
    ...c.activity.map((x: any) => ({ id: `a${x.id}`, at: x.created_at, title: { note: 'Note', consent: 'Text permission', form: 'Form', call: 'Call', deal: 'Deal', appointment: 'Appointment', review: 'Review', tag: 'Tag', automation: 'Automation' }[x.type as string] || 'Update', body: x.body })),
    ...c.texts.map((x: any) => ({ id: `t${x.id}`, at: x.created_at, title: x.direction === 'in' ? 'Text from them' : 'Text from you', body: x.body, status: x.direction === 'out' ? x.status : null, error: x.error, mine: x.direction === 'out', msg: true })),
    ...c.emails.map((x: any) => ({ id: `e${x.id}`, at: x.created_at, title: x.direction === 'in' ? 'Email from them' : 'Email from you', subject: x.subject, body: x.body, status: x.direction === 'out' ? x.status : null, error: x.error, mine: x.direction === 'out', msg: true })),
    ...c.calls.filter((x: any) => x.recording_sid).map((x: any) => ({ id: `c${x.id}`, at: x.created_at, title: 'Call recording', body: `${Math.round(x.duration / 60)} min`, rec: x.id })),
  ].sort((a, b) => +new Date(b.at) - +new Date(a.at)), [c]);
  if (!c) return <Page title="Contact">{error ? <Alert tone="error">{error}</Alert> : 'Loading…'}</Page>;
  const act = (fn: () => Promise<unknown>, done?: string) => run(async () => { await fn(); await reload(); }, done);
  const post = (path: string, b: any = {}) => api(`/crm/contacts/${c.id}/${path}`, { body: b });
  const blocked = mode === 'text' ? (!c.phone ? 'Add their phone number to text them.' : c.sms_opt_out_at ? 'They replied STOP, so you cannot text them.' : '') : mode === 'email' ? (!c.email ? 'Add their email address to email them.' : c.email_blocked ? 'They are on your do-not-contact list.' : '') : '';
  const custom = (fields || []).filter((f) => c.custom[f.key]);
  return (
    <Page title={nameOf(c)} intro={[c.first_name && c.company, c.phone, c.email].filter(Boolean).join(', ')} actions={<>
      {c.phone && <button className="btn-ghost" onClick={() => askConfirm({ title: `Call ${nameOf(c)}?`, message: 'Your own phone rings first. Pick up, and you are connected to them.', confirmLabel: 'Call' }).then((ok) => ok && act(() => post('call'), 'Calling'))}>Call</button>}
      <button className="btn-ghost" onClick={() => setShow('deal')}>Add deal</button>
      <button className="btn-ghost" onClick={() => setShow('edit')}>Edit</button>
      <button className="btn-primary" onClick={() => setShow('book')}>Book appointment</button></>}>
      <div className="grid items-start gap-5 lg:grid-cols-[1fr_300px]">
        <div className="min-w-0 space-y-5">
          <form className="card p-4 md:p-5" onSubmit={async (e) => {
            e.preventDefault(); setBusy(true);
            const ok = await act(() => post(mode, mode === 'email' ? { subject, body } : { body }), mode === 'note' ? 'Note saved' : 'Sent');
            setBusy(false); if (ok) { setBody(''); setSubject(''); }
          }}>
            <div className="mb-3 flex gap-1">{([['text', 'Text'], ['email', 'Email'], ['note', 'Note to self']] as const).map(([m, l]) => <button type="button" key={m} aria-pressed={mode === m} onClick={() => setMode(m)} className={`rounded-xl px-4 py-2 text-sm font-semibold ${mode === m ? 'bg-brand-wash text-brand-deep' : 'text-ink-soft hover:bg-paper'}`}>{l}</button>)}</div>
            {mode === 'email' && <input className="input mb-2" aria-label="Subject" placeholder="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} />}
            {mode === 'note' ? <textarea className="input" aria-label="Note" rows={3} placeholder="Only you see this" value={body} onChange={(e) => setBody(e.target.value)} /> : <MessageBox key={mode} channel={mode} value={body} onChange={setBody} rows={mode === 'email' ? 7 : 3} onTemplate={(t) => setSubject(t.subject)} />}
            <div className="mt-3 flex items-center justify-between gap-3"><span className="text-sm text-ink-soft">{blocked}</span><button className="btn-primary" disabled={busy || !!blocked || !body.trim() || (mode === 'email' && !subject.trim())}>{busy ? 'Please wait…' : mode === 'text' ? 'Send text' : mode === 'email' ? 'Send email' : 'Save note'}</button></div>
          </form>
          <section><h2 className="mb-3 font-bold">History</h2>
            <div className="space-y-2">{history.map((h: any) => (
              <article key={h.id} className={h.msg ? `rounded-2xl px-4 py-3 ${h.mine ? 'ml-6 bg-brand-wash md:ml-16' : 'mr-6 border border-line bg-white md:mr-16'}` : 'px-4 py-1.5'}>
                <div className="flex flex-wrap items-center gap-2 text-sm text-ink-soft"><span className="font-semibold text-ink">{h.title}</span>{h.status && h.status !== 'sent' && h.status !== 'delivered' && <Badge value={h.status} />}<span className="ml-auto">{fmtDate(h.at)}</span></div>
                {h.subject && <div className="mt-1 font-semibold">{h.subject}</div>}
                <div className="text-[15px] break-words whitespace-pre-line">{h.body}</div>
                {h.error && <div className="mt-1 text-sm text-red-700">{h.error}</div>}
                {h.rec && <audio controls preload="none" className="mt-2 w-full" src={`/api/crm/calls/${h.rec}/recording`} />}
              </article>))}</div>
          </section>
        </div>
        <aside className="space-y-4">
          <section className="card p-5"><h2 className="mb-2 font-bold">Can I text them?</h2>
            {!c.phone ? <p className="text-[15px] text-ink-soft">No phone number yet.</p> : c.sms_opt_out_at ? <p className="text-[15px] text-red-700">No. They replied STOP on {fmtDate(c.sms_opt_out_at)}.</p>
              : c.sms_consent_at ? <p className="text-[15px]"><span className="font-semibold text-ok-deep">Yes.</span> <span className="text-ink-soft">Permission: {c.sms_consent_source}, {fmtDate(c.sms_consent_at)}.</span></p>
              : <><p className="mb-3 text-[15px] text-ink-soft">Not yet. US rules need their permission first. You can always answer someone who texted or called you in the last 7 days.</p><button className="btn-ghost" onClick={() => askText({ title: 'Record their permission', label: 'How and when did they agree to get texts?', placeholder: 'for example: said yes on our call on May 4' }).then((how) => !!how && act(() => post('consent', { how }), 'Permission recorded'))}>They agreed</button></>}
          </section>
          <section className="card p-5"><h2 className="mb-2 font-bold">Tags</h2><div className="flex flex-wrap gap-1.5">{c.tags.map((t: string) => <Tag key={t} onRemove={() => act(() => api(`/crm/contacts/${c.id}`, { method: 'PATCH', body: { tags: c.tags.filter((x: string) => x !== t) } }))}>{t}</Tag>)}<button className="px-2 text-sm font-semibold text-brand-deep" onClick={() => askText({ title: 'Add a tag', label: 'Tag' }).then((t) => !!t && act(() => post('tags', { tags: [t] })))}>Add tag</button></div></section>
          {custom.length > 0 && <section className="card p-5"><h2 className="mb-2 font-bold">Details</h2>{custom.map((f) => <p key={f.id} className="py-1 text-[15px]"><span className="text-ink-soft">{f.label}:</span> {c.custom[f.key]}</p>)}</section>}
          {c.deals.length > 0 && <section className="card p-5"><h2 className="mb-2 font-bold">Deals</h2>{c.deals.map((d: any) => <Link key={d.id} to="/deals" className="block py-1 text-[15px] hover:text-brand-deep">{d.title}, {money(d.value)} <span className="text-ink-soft">{d.stage}</span></Link>)}</section>}
          <section className="card p-5"><h2 className="mb-2 font-bold">Tasks</h2>
            {c.tasks.map((t: any) => <label key={t.id} className="flex gap-2 py-1 text-[15px]"><input type="checkbox" className="mt-1 h-4 w-4" checked={!!t.done_at} onChange={() => act(() => api(`/crm/tasks/${t.id}`, { method: 'PATCH', body: { done: !t.done_at } }))} /><span className={t.done_at ? 'text-ink-soft line-through' : ''}>{t.title}</span></label>)}
            <button className="text-sm font-semibold text-brand-deep" onClick={() => askText({ title: 'Add a task', label: `What do you need to do for ${nameOf(c)}?` }).then((title) => !!title && act(() => api('/crm/tasks', { body: { title, contact_id: c.id } })))}>Add task</button>
          </section>
          <section className="card space-y-2 p-5"><h2 className="font-bold">More</h2>
            <button className="block text-[15px] font-semibold text-brand-deep" onClick={() => askConfirm({ title: 'Ask for a review?', message: `Sends your saved review message to ${nameOf(c)} by ${c.sms_consent_at && !c.sms_opt_out_at ? 'text' : 'email'}.`, confirmLabel: 'Send' }).then((ok) => ok && act(() => post('review', { channel: c.sms_consent_at && !c.sms_opt_out_at ? 'text' : 'email' }), 'Sent'))}>Ask for a review</button>
            {c.email && !c.email_blocked && <button className="block text-[15px] font-semibold text-brand-deep" onClick={() => askConfirm({ title: 'Stop all emails to them?', message: 'They go on your do-not-contact list, for campaigns too.', confirmLabel: 'Stop emails', danger: true }).then((ok) => ok && act(() => post('block-email'), 'Done'))}>Never email them</button>}
            <button className="block text-[15px] font-semibold text-red-700" onClick={() => askConfirm({ title: `Delete ${nameOf(c)}?`, message: 'Their texts, notes, tasks and appointments are deleted too. This cannot be undone.', confirmLabel: 'Delete', danger: true }).then(async (ok) => { if (ok && await run(() => api(`/crm/contacts/${c.id}`, { method: 'DELETE' }), 'Deleted')) nav('/contacts'); })}>Delete contact</button>
          </section>
        </aside>
      </div>
      {show === 'edit' && <ContactForm contact={c} fields={fields || []} onClose={() => setShow(null)} onSaved={reload} />}
      {show === 'book' && <AppointmentForm contact={c} onClose={() => setShow(null)} onSaved={reload} />}
      {show === 'deal' && <DealForm contact={c} onClose={() => setShow(null)} onSaved={reload} />}
    </Page>
  );
}
