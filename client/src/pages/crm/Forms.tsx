import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useLoad, Page, Modal, Toggle } from '../../ui';
import { api, fmtDate } from '../../api';
import { askConfirm } from '../../dialogs';
import { Field, FormModal, Start, copy, nameOf, run } from './common';

const TYPES: Record<string, string> = { text: 'Short answer', long: 'Long answer', email: 'Email', phone: 'Phone', choice: 'Pick one' };
const BLANK = { name: 'Get in touch', kind: 'form', intro: '', tag: 'website lead', ask_consent: true, thank_you: 'Thank you. We will be in touch soon.', fields: [{ key: 'first_name', label: 'First name', type: 'text', required: true }, { key: 'phone', label: 'Phone', type: 'phone', required: true }, { key: 'email', label: 'Email', type: 'email', required: false }, { key: 'message', label: 'How can we help?', type: 'long', required: false }] };
const keyFor = (label: string, taken: string[]) => { const b = (`q_${label.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`).replace(/_+$/, '').slice(0, 45); let k = b; for (let i = 2; taken.includes(k); i++) k = `${b}_${i}`; return k; };

function Editor({ form, onClose, onSaved }: { form?: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>(form || BLANK);
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  const q = (i: number, p: any) => set('fields', f.fields.map((x: any, j: number) => (i === j ? { ...x, ...p } : x)));
  return (
    <FormModal wide title={form ? 'Edit form' : 'New form'} onClose={onClose} onSave={async () => {
      const taken = f.fields.map((x: any) => x.key).filter(Boolean);
      const fields = f.fields.map((x: any) => { const key = x.key || keyFor(x.label, taken); taken.push(key); return { key, label: x.label, type: x.type, required: !!x.required, ...(x.type === 'choice' ? { options: (typeof x.options === 'string' ? x.options.split('\n') : x.options || []).map((o: string) => o.trim()).filter(Boolean) } : {}) }; });
      await api(`/crm/forms${form ? `/${form.id}` : ''}`, { method: form ? 'PUT' : 'POST', body: { name: f.name, kind: f.kind, intro: f.intro, tag: f.tag, ask_consent: f.ask_consent, thank_you: f.thank_you, fields } });
      onSaved();
    }}>
      <div className="grid gap-4 sm:grid-cols-2"><Field label="Title people see"><input className="input" value={f.name} onChange={(e) => set('name', e.target.value)} /></Field><Field label="Type"><select className="input" value={f.kind} onChange={(e) => set('kind', e.target.value)}><option value="form">Form</option><option value="survey">Survey</option></select></Field></div>
      <Field label="Short introduction (optional)"><input className="input" value={f.intro} onChange={(e) => set('intro', e.target.value)} /></Field>
      <div><span className="label">Questions</span><div className="space-y-2">{f.fields.map((x: any, i: number) => <div key={i} className="space-y-2 rounded-xl bg-paper p-3"><div className="flex flex-wrap items-center gap-2"><input className="input min-w-40 flex-1" aria-label="Question" value={x.label} onChange={(e) => q(i, { label: e.target.value })} /><select aria-label="Answer type" className="input w-auto" value={x.type} onChange={(e) => q(i, { type: e.target.value })}>{Object.entries(TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select><label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={!!x.required} onChange={(e) => q(i, { required: e.target.checked })} />Must answer</label><button type="button" aria-label="Remove question" className="p-2 text-ink-soft" onClick={() => set('fields', f.fields.filter((_: any, j: number) => j !== i))}>✕</button></div>
        {x.type === 'choice' && <textarea className="input" rows={3} aria-label="Answers to pick from" placeholder="One answer per line" value={Array.isArray(x.options) ? x.options.join('\n') : x.options || ''} onChange={(e) => q(i, { options: e.target.value })} />}</div>)}</div>
        <button type="button" className="btn-ghost mt-2" onClick={() => set('fields', [...f.fields, { label: '', type: 'text' }])}>Add a question</button></div>
      <Toggle checked={f.ask_consent} onChange={(v) => set('ask_consent', v)} label="Ask if you may text them" hint="Adds an optional checkbox with the wording US rules expect, and saves their answer as proof." />
      <div className="grid gap-4 sm:grid-cols-2"><Field label="Tag people who answer"><input className="input" value={f.tag} onChange={(e) => set('tag', e.target.value)} /></Field><Field label="Message after sending"><input className="input" value={f.thank_you} onChange={(e) => set('thank_you', e.target.value)} /></Field></div>
    </FormModal>
  );
}

function Answers({ form, onClose }: { form: any; onClose: () => void }) {
  const { data } = useLoad<any[]>(`/crm/forms/${form.id}/submissions`);
  return <Modal wide title={`Answers: ${form.name}`} onClose={onClose}><div className="space-y-3">{data?.map((s) => <div key={s.id} className="rounded-xl bg-paper p-4 text-[15px]"><div className="mb-1 flex justify-between">{s.contact_id ? <Link className="font-semibold text-brand-deep" to={`/contacts/${s.contact_id}`}>{nameOf(s)}</Link> : <span>Deleted contact</span>}<span className="text-sm text-ink-soft">{fmtDate(s.created_at)}</span></div>{Object.entries(s.answers).map(([k, v]) => <p key={k}><span className="text-ink-soft">{k}:</span> {String(v)}</p>)}</div>)}{data && !data.length && <p className="text-ink-soft">No answers yet.</p>}</div></Modal>;
}

export function Forms() {
  const { data, reload } = useLoad<any[]>('/crm/forms');
  const [edit, setEdit] = useState<any>(null);
  const [answers, setAnswers] = useState<any>(null);
  return (
    <Page title="Forms" intro="Put a form or survey on your website. Every answer becomes a contact." actions={!!data?.length && <button className="btn-primary" onClick={() => setEdit({})}>New form</button>}>
      {data && !data.length && <Start title="Make your first form" text="We start you off with name, phone, email and a message. Change anything you like."><button className="btn-primary" onClick={() => setEdit({})}>Make a form</button></Start>}
      <div className="space-y-3">{data?.map((f) => { const url = `${location.origin}/f/${f.slug}`; return <div key={f.id} className="card flex flex-wrap items-center gap-2 p-5"><div className="flex-1 basis-60"><h2 className="font-bold">{f.name}</h2><button className="text-[15px] font-semibold text-brand-deep" onClick={() => setAnswers(f)}>{f.submissions} answer{f.submissions === 1 ? '' : 's'}</button></div>
        <button className="btn-primary" onClick={() => copy(url)}>Copy link</button><button className="btn-ghost" onClick={() => copy(`<iframe src="${url}" title="${f.name.replace(/[<>"&]/g, '')}" style="width:100%;height:760px;border:0"></iframe>`)}>Copy website code</button><a className="btn-ghost" target="_blank" rel="noreferrer" href={`/f/${f.slug}`}>Open</a><button className="btn-ghost" onClick={() => setEdit(f)}>Edit</button><button className="btn-ghost" onClick={() => askConfirm({ title: `Delete "${f.name}"?`, message: `The link stops working and its ${f.submissions} answers are deleted. Contacts stay.`, confirmLabel: 'Delete', danger: true }).then((ok) => ok && run(async () => { await api(`/crm/forms/${f.id}`, { method: 'DELETE' }); reload(); }))}>Delete</button></div>; })}</div>
      {edit && <Editor form={edit.id ? edit : undefined} onClose={() => setEdit(null)} onSaved={reload} />}{answers && <Answers form={answers} onClose={() => setAnswers(null)} />}
    </Page>
  );
}
