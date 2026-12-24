import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useLoad, Page, Toggle } from '../../ui';
import { api } from '../../api';
import { askText } from '../../dialogs';
import { Settings as EmailSettings } from '../Settings';
import { Field, FormModal, MessageBox, Tabs, ZoneSelect, copy, run } from './common';

const Ready = ({ ok, yes, no }: { ok: boolean; yes: string; no: string }) => <p className={`rounded-xl px-4 py-3 text-[15px] ${ok ? 'bg-ok-wash text-ok-deep' : 'bg-amber-50 text-amber-900'}`}>{ok ? yes : no}</p>;
const Address = ({ label, url }: { label: string; url: string }) => <div className="text-[15px]"><span className="label">{label}</span><div className="flex gap-2"><code className="input overflow-x-auto whitespace-nowrap">{url}</code><button type="button" className="btn-ghost" onClick={() => copy(url)}>Copy</button></div></div>;

function Template({ t, onClose, onSaved }: { t: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({ name: '', channel: 'text', subject: '', body: '', ...t });
  return <FormModal title={t.id ? 'Edit saved message' : 'New saved message'} onClose={onClose} disabled={!f.name.trim() || !f.body.trim()} onSave={async () => { await api(`/crm/templates${t.id ? `/${t.id}` : ''}`, { method: t.id ? 'PUT' : 'POST', body: { name: f.name, channel: f.channel, subject: f.subject, body: f.body } }); onSaved(); }}>
    <div className="grid grid-cols-2 gap-4"><Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><Field label="For"><select className="input" value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}><option value="text">Texts</option><option value="email">Emails</option></select></Field></div>
    {f.channel === 'email' && <Field label="Subject"><input className="input" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>}<MessageBox value={f.body} onChange={(body) => setF({ ...f, body })} rows={6} /></FormModal>;
}

export function CrmSettings() {
  const { tab = '' } = useParams();
  const { data } = useLoad<any>('/crm/settings');
  const { data: mbs } = useLoad<any[]>('/mailboxes');
  const { data: fields, reload: reloadFields } = useLoad<any[]>('/crm/fields');
  const { data: saved, reload: reloadSaved } = useLoad<any[]>('/crm/templates');
  const [f, setF] = useState<any>(null);
  const [tpl, setTpl] = useState<any>(null);
  useEffect(() => { if (data) setF(data); }, [data]);
  const tabs = <Tabs items={[['/settings', 'Business'], ['/settings/texts', 'Texts and calls'], ['/settings/calendar', 'Google Calendar'], ['/settings/social', 'Social messages'], ['/settings/messages', 'Saved messages'], ['/settings/email', 'Email safety']]} />;
  if (tab === 'email') return <EmailSettings tabs={tabs} />;
  if (!f) return <Page title="Settings">Loading…</Page>;
  const s = f.status;
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  const inp = (k: string, label: string, hint?: string, type = 'text') => <Field label={label} hint={hint}><input type={type} className="input" value={f[k]} onChange={(e) => set(k, e.target.value)} /></Field>;
  const save = <button className="btn-primary" onClick={() => run(async () => { const { status, ...body } = f; setF(await api('/crm/settings', { method: 'PUT', body })); }, 'Saved')}>Save</button>;
  return (
    <Page title="Settings">{tabs}<div className="max-w-2xl space-y-4">
      {tab === '' && <><section className="card space-y-4 p-5 md:p-6">{inp('business_name', 'Business name', 'Shown in texts, forms and emails')}{inp('business_address', 'Postal address', 'US law needs it at the bottom of automatic emails')}{inp('review_link', 'Review link', 'From your Google Business Profile: "Ask for reviews"')}<Field label="Review message"><textarea className="input" rows={3} value={f.review_message} onChange={(e) => set('review_message', e.target.value)} /></Field><Field label="Time zone"><ZoneSelect value={f.timezone} onChange={(v) => set('timezone', v)} /></Field>
        <Field label="Send contact emails from"><select className="input" value={f.mailbox_id || ''} onChange={(e) => set('mailbox_id', Number(e.target.value) || null)}><option value="">First working mailbox</option>{mbs?.map((m) => <option key={m.id} value={m.id}>{m.email}{m.status !== 'active' ? ' (not working)' : ''}</option>)}</select></Field>{save}</section>
        <section className="card p-5 md:p-6"><h2 className="font-bold">Your own contact fields</h2><p className="mb-3 text-[15px] text-ink-soft">Extra details you want to keep, like "Budget" or "Website".</p>{fields?.map((x) => <div key={x.id} className="flex justify-between py-1.5 text-[15px]"><span>{x.label}</span><button className="text-sm font-semibold text-red-700" onClick={() => run(async () => { await api(`/crm/fields/${x.id}`, { method: 'DELETE' }); reloadFields(); })}>Remove</button></div>)}<button className="btn-ghost mt-2" onClick={() => askText({ title: 'Add a field', label: 'Name of the field' }).then((label) => !!label && run(async () => { await api('/crm/fields', { body: { label } }); reloadFields(); }))}>Add a field</button></section></>}
      {tab === 'texts' && <section className="card space-y-4 p-5 md:p-6"><Ready ok={s.texting} yes={`Texts and calls are live from ${s.numbers.join(', ')}.`} no={s.twilio_ready ? 'Test mode: your number is connected, but nothing is really sent yet.' : 'Test mode: no US number is connected yet, so nothing is really sent. CRM-SETUP.md shows the steps.'} />
        <div className="grid grid-cols-2 gap-4">{inp('text_start', 'Automatic texts from', undefined, 'time')}{inp('text_end', 'Until', undefined, 'time')}</div><p className="text-sm text-ink-soft">In each person's own time zone. Never before 8 AM or after 9 PM, whatever you set.</p>
        <Field label="Text back when you miss a call" hint="Leave empty to send nothing"><textarea className="input" rows={2} value={f.missed_call_text} placeholder="Sorry I missed your call! How can I help?" onChange={(e) => set('missed_call_text', e.target.value)} /></Field>
        <Toggle checked={f.record_calls} onChange={(v) => set('record_calls', v)} label="Record calls" hint="Both sides hear that the call may be recorded. Several US states require that." />{save}
        <Address label="Twilio: when a message comes in" url={`${s.public_url}/tw/text`} /><Address label="Twilio: when a call comes in" url={`${s.public_url}/tw/voice`} /></section>}
      {tab === 'calendar' && <section className="card space-y-4 p-5 md:p-6"><Ready ok={s.google && !!data?.google_calendar} yes="Google Calendar is connected." no={s.google ? 'Not connected yet. Add your calendar address below.' : 'Not available in test mode. Bookings still work, using the calendar in this app.'} />{inp('google_calendar', 'Google Workspace calendar address', 'The email of the person whose calendar should be used. Busy times are blocked, and new bookings are added.', 'email')}{save}</section>}
      {tab === 'social' && <section className="card space-y-4 p-5 md:p-6"><Ready ok={s.social.facebook} yes="Facebook and Instagram are connected." no="Facebook and Instagram are not connected yet." /><Ready ok={s.social.whatsapp} yes="WhatsApp is connected." no="WhatsApp is not connected yet." /><p className="text-[15px] text-ink-soft">You need a Meta developer app and Meta's approval. CRM-SETUP.md shows the steps. Meta only lets you reply within 24 hours of someone's last message.</p><Address label="Meta: callback URL" url={`${s.public_url}/meta/webhook`} /></section>}
      {tab === 'messages' && <><div className="card divide-y divide-line/70">{saved?.map((t) => <div key={t.id} className="flex items-center gap-3 px-5 py-3"><button className="min-w-0 flex-1 text-left" onClick={() => setTpl(t)}><span className="block font-semibold">{t.name}</span><span className="block truncate text-sm text-ink-soft">{t.channel === 'text' ? 'Text' : 'Email'}: {t.body}</span></button><button className="text-sm font-semibold text-red-700" onClick={() => run(async () => { await api(`/crm/templates/${t.id}`, { method: 'DELETE' }); reloadSaved(); })}>Delete</button></div>)}{saved && !saved.length && <p className="p-5 text-[15px] text-ink-soft">Save messages you send often, and use them again in one click.</p>}</div><button className="btn-primary" onClick={() => setTpl({})}>New saved message</button></>}
    </div>{tpl && <Template t={tpl} onClose={() => setTpl(null)} onSaved={reloadSaved} />}</Page>
  );
}
