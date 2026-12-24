import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useLoad, Page, Badge } from '../../ui';
import { api, fmtDate } from '../../api';
import { askConfirm } from '../../dialogs';
import { Field, MessageBox, Start, nameOf, run } from './common';

const TRIGGERS: Record<string, string> = { form_submitted: 'Someone fills in a form', appointment_booked: 'Someone books an appointment', missed_call: 'You miss a call', text_received: 'Someone texts you', tag_added: 'A tag is added', deal_stage: 'A deal moves to a stage', contact_created: 'A new contact is added' };
const STEPS: Record<string, [string, any]> = {
  text: ['Send a text', { body: '' }], email: ['Send an email', { subject: '', body: '' }], wait: ['Wait', { amount: 1, unit: 'days' }], wait_before: ['Wait until before the appointment', { hours: 24 }],
  stop_if_replied: ['Stop if they replied', {}], only_if_tag: ['Go on only if they have a tag', { tag: '' }], add_tag: ['Add a tag', { tag: '' }], remove_tag: ['Remove a tag', { tag: '' }],
  task: ['Give me a task', { title: '', due_days: 0 }], deal: ['Add a deal', { title: '', value: 0 }], review: ['Ask for a review', { channel: 'text' }], newsletter: ['Add to the newsletter', {}],
};
const READY = [
  { name: 'Answer new leads right away', text: 'Texts everyone who fills in a form, then follows up the next day if they stay quiet.', trigger: 'form_submitted', steps: [{ type: 'text', body: 'Hi {{firstName|there}}, this is {{businessName}}. Thanks for reaching out! When is a good time for a quick call?' }, { type: 'task', title: 'Call this new lead', due_days: 0 }, { type: 'wait', amount: 1, unit: 'days' }, { type: 'stop_if_replied' }, { type: 'text', body: 'Hi {{firstName|there}}, just checking in. Do you still want to talk?' }] },
  { name: 'Appointment reminders', text: 'Confirms the booking, then reminds them a day and an hour before.', trigger: 'appointment_booked', steps: [{ type: 'text', body: 'Hi {{firstName|there}}, you are booked with {{businessName}} for {{appointmentTime}}.' }, { type: 'wait_before', hours: 24 }, { type: 'text', body: 'Reminder: your call with {{businessName}} is on {{appointmentTime}}.' }, { type: 'wait_before', hours: 1 }, { type: 'text', body: 'See you soon! Your call with {{businessName}} starts in about an hour.' }] },
  { name: 'Ask for a review', text: 'Waits two days after you add the tag "happy client", then asks for a review.', trigger: 'tag_added', trigger_filter: 'happy client', steps: [{ type: 'wait', amount: 2, unit: 'days' }, { type: 'review', channel: 'text' }] },
];

function Filter({ trigger, value, onChange }: { trigger: string; value: string; onChange: (v: string) => void }) {
  const path = ({ form_submitted: '/crm/forms', appointment_booked: '/crm/booking-pages', deal_stage: '/crm/deals' } as Record<string, string>)[trigger] || null;
  const { data } = useLoad<any>(path);
  if (path) { const list = trigger === 'deal_stage' ? data?.stages : data; return <Field label="Which one?"><select className="input" value={value} onChange={(e) => onChange(e.target.value)}><option value="">Any</option>{Array.isArray(list) && list.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>; }
  if (trigger === 'tag_added' || trigger === 'text_received') return <Field label={trigger === 'tag_added' ? 'Which tag? Empty means any' : 'Only if the text contains this word. Empty means any'}><input className="input" value={value} onChange={(e) => onChange(e.target.value)} /></Field>;
  return null;
}

function Editor({ start, onClose }: { start: any; onClose: () => void }) {
  const [f, setF] = useState<any>({ name: '', trigger: 'form_submitted', trigger_filter: '', steps: [], ...start });
  const [busy, setBusy] = useState(false);
  const set = (i: number, p: any) => setF({ ...f, steps: f.steps.map((s: any, j: number) => (i === j ? { ...s, ...p } : s)) });
  const move = (i: number, d: number) => { const l = [...f.steps]; [l[i + d], l[i]] = [l[i], l[i + d]]; setF({ ...f, steps: l }); };
  const inp = (i: number, k: string, label: string) => <Field label={label}><input className="input" value={f.steps[i][k]} onChange={(e) => set(i, { [k]: e.target.value })} /></Field>;
  const num = (i: number, k: string, label: string) => <Field label={label}><input type="number" min={0} step="any" className="input" value={f.steps[i][k]} onChange={(e) => set(i, { [k]: Number(e.target.value) })} /></Field>;
  return (
    <Page title={f.id ? 'Edit automation' : 'New automation'} actions={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy || !f.name.trim()} onClick={async () => { setBusy(true); const ok = await run(() => api(`/crm/automations${f.id ? `/${f.id}` : ''}`, { method: f.id ? 'PUT' : 'POST', body: { name: f.name, trigger: f.trigger, trigger_filter: f.trigger_filter, steps: f.steps } }), f.id ? 'Saved. People already in it finish the old steps.' : 'Saved. Turn it on when you are ready.'); setBusy(false); if (ok) onClose(); }}>Save</button></>}>
      <div className="mx-auto max-w-2xl space-y-3">
        <div className="card p-5"><Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field></div>
        <div className="space-y-4 rounded-2xl bg-brand-wash p-5"><Field label="When this happens"><select className="input" value={f.trigger} onChange={(e) => setF({ ...f, trigger: e.target.value, trigger_filter: '' })}>{Object.entries(TRIGGERS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field><Filter trigger={f.trigger} value={f.trigger_filter} onChange={(v) => setF({ ...f, trigger_filter: v })} /></div>
        {f.steps.map((s: any, i: number) => (
          <div key={i} className="card space-y-3 p-5">
            <div className="flex items-center gap-1"><h2 className="flex-1 font-bold">{i ? 'Then: ' : 'First: '}{STEPS[s.type]?.[0]}</h2><button aria-label="Move up" className="p-2 text-ink-soft disabled:opacity-30" disabled={!i} onClick={() => move(i, -1)}>↑</button><button aria-label="Move down" className="p-2 text-ink-soft disabled:opacity-30" disabled={i === f.steps.length - 1} onClick={() => move(i, 1)}>↓</button><button aria-label="Remove step" className="p-2 text-ink-soft hover:text-red-700" onClick={() => setF({ ...f, steps: f.steps.filter((_: any, j: number) => j !== i) })}>✕</button></div>
            {s.type === 'text' && <MessageBox channel="text" value={s.body} onChange={(body) => set(i, { body })} />}
            {s.type === 'email' && <>{inp(i, 'subject', 'Subject')}<MessageBox channel="email" rows={7} value={s.body} onChange={(body) => set(i, { body })} onTemplate={(t) => set(i, { body: t.body, subject: t.subject })} /></>}
            {s.type === 'wait' && <div className="grid grid-cols-2 gap-3">{num(i, 'amount', 'How long?')}<Field label="Minutes, hours or days"><select className="input" value={s.unit} onChange={(e) => set(i, { unit: e.target.value })}><option value="minutes">Minutes</option><option value="hours">Hours</option><option value="days">Days</option></select></Field></div>}
            {s.type === 'wait_before' && <>{num(i, 'hours', 'Hours before the appointment')}<p className="text-sm text-ink-soft">If that time has already passed, the next step is skipped.</p></>}
            {['add_tag', 'remove_tag', 'only_if_tag'].includes(s.type) && inp(i, 'tag', 'Tag')}
            {s.type === 'task' && <>{inp(i, 'title', 'What should you do?')}{num(i, 'due_days', 'Due in how many days? 0 is today')}</>}
            {s.type === 'deal' && <>{inp(i, 'title', 'Deal name')}{num(i, 'value', 'Value in dollars')}</>}
            {s.type === 'review' && <Field label="Send it by"><select className="input" value={s.channel} onChange={(e) => set(i, { channel: e.target.value })}><option value="text">Text</option><option value="email">Email</option></select></Field>}
          </div>))}
        <select className="input font-semibold" aria-label="Add a step" value="" onChange={(e) => setF({ ...f, steps: [...f.steps, { type: e.target.value, ...STEPS[e.target.value][1] }] })}><option value="">+ Add a step</option>{Object.entries(STEPS).filter(([k]) => k !== 'wait_before' || f.trigger === 'appointment_booked').map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
        <p className="text-sm text-ink-soft">Texts only go to people who agreed, or who texted or called you in the last 7 days, and only in the daytime.</p>
      </div>
    </Page>
  );
}

function Runs({ id }: { id: number }) {
  const { data } = useLoad<any[]>(`/crm/automations/${id}/runs`);
  return <div className="mt-3 basis-full space-y-1 rounded-xl bg-paper p-3 text-sm">{data?.map((r) => <div key={r.id} className="flex flex-wrap items-center gap-2"><Link className="font-semibold text-brand-deep" to={`/contacts/${r.contact_id}`}>{nameOf(r)}</Link><Badge value={r.status === 'done' ? 'completed' : r.status} /><span className="text-ink-soft">{r.detail || (r.status === 'active' ? `next step ${fmtDate(r.next_at)}` : fmtDate(r.created_at))}</span></div>)}{data && !data.length && 'Nobody has gone through it yet.'}</div>;
}

export function Automations() {
  const { data, reload } = useLoad<any[]>('/crm/automations');
  const [edit, setEdit] = useState<any>(null);
  const [open, setOpen] = useState<number | null>(null);
  if (edit) return <Editor start={edit} onClose={() => { setEdit(null); reload(); }} />;
  const flip = async (a: any) => {
    if (!a.enabled && !(await askConfirm({ title: `Turn on "${a.name}"?`, message: 'It will send its messages by itself from now on, whenever its trigger happens.', confirmLabel: 'Turn on' }))) return;
    if (a.enabled && a.active && !(await askConfirm({ title: `Turn off "${a.name}"?`, message: `${a.active} people are in the middle of it. They will not get the remaining steps.`, confirmLabel: 'Turn off' }))) return;
    run(async () => { await api(`/crm/automations/${a.id}/enabled`, { body: { enabled: !a.enabled } }); reload(); });
  };
  return (
    <Page title="Automations" intro="Simple rules that do the follow-up for you: when this happens, do that." actions={<button className="btn-primary" onClick={() => setEdit({})}>New automation</button>}>
      <div className="space-y-3">{data?.map((a) => <div key={a.id} className="card flex flex-wrap items-center gap-3 p-5"><div className="min-w-0 flex-1 basis-60"><h2 className="font-bold">{a.name}</h2><p className="text-[15px] text-ink-soft">{TRIGGERS[a.trigger]}, then {a.steps.length} step{a.steps.length === 1 ? '' : 's'}</p><button className="text-sm font-semibold text-brand-deep" onClick={() => setOpen(open === a.id ? null : a.id)}>{a.active} in it now, {a.done} finished{a.errors ? `, ${a.errors} with a problem` : ''}</button></div>
        <button role="switch" aria-checked={a.enabled} aria-label={`${a.name} on or off`} onClick={() => flip(a)} className={`flex items-center gap-2 text-sm font-semibold ${a.enabled ? 'text-ok-deep' : 'text-ink-soft'}`}><span className={`flex h-6 w-11 items-center rounded-full p-0.5 ${a.enabled ? 'justify-end bg-ok-deep' : 'bg-slate-400'}`}><span className="h-5 w-5 rounded-full bg-white" /></span>{a.enabled ? 'On' : 'Off'}</button>
        <button className="btn-ghost" onClick={() => setEdit(a)}>Edit</button><button className="btn-ghost" onClick={() => askConfirm({ title: `Delete "${a.name}"?`, message: 'Anyone in the middle of it stops. This cannot be undone.', confirmLabel: 'Delete', danger: true }).then((ok) => ok && run(async () => { await api(`/crm/automations/${a.id}`, { method: 'DELETE' }); reload(); }))}>Delete</button>{open === a.id && <Runs id={a.id} />}</div>)}</div>
      {data && !data.length && <Start title="Start with a ready-made one" text="Pick one below, change the words, and turn it on when you are happy with it." />}
      <h2 className="mt-8 mb-3 text-lg font-bold">Ready-made</h2>
      <div className="card divide-y divide-line/70">{READY.map(({ text, ...r }) => <button key={r.name} className="flex w-full items-center gap-4 px-5 py-4 text-left hover:bg-paper" onClick={() => setEdit(structuredClone(r))}><span className="flex-1"><span className="block font-semibold">{r.name}</span><span className="text-[15px] text-ink-soft">{text}</span></span><span className="shrink-0 text-sm font-semibold text-brand-deep">Use this</span></button>)}</div>
    </Page>
  );
}
