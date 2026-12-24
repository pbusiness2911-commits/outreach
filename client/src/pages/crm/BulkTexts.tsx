import { useState } from 'react';
import { useLoad, Page, Badge, Alert } from '../../ui';
import { api, fmtDate } from '../../api';
import { askConfirm } from '../../dialogs';
import { Field, FormModal, MessageBox, Start, run } from './common';

function Form({ blast, tags, onClose, onSaved }: { blast?: any; tags: any[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({ name: blast?.name || '', body: blast?.body || '', audience_tag: blast?.audience_tag || '' });
  const { data: a } = useLoad<any>(`/crm/blasts/audience?tag=${encodeURIComponent(f.audience_tag)}`);
  return (
    <FormModal title={blast ? 'Edit bulk text' : 'New bulk text'} save="Save draft" onClose={onClose} disabled={!f.name.trim() || !f.body.trim()} onSave={async () => { await api(`/crm/blasts${blast ? `/${blast.id}` : ''}`, { method: blast ? 'PUT' : 'POST', body: { ...f, audience_tag: f.audience_tag || null } }); onSaved(); }}>
      <Field label="Name (only you see this)"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Who gets it?"><select className="input" value={f.audience_tag} onChange={(e) => setF({ ...f, audience_tag: e.target.value })}><option value="">Everyone who agreed to texts</option>{tags.map((t) => <option key={t.tag} value={t.tag}>Tag: {t.tag}</option>)}</select></Field>
      {a && <Alert tone={a.can_text ? 'ok' : 'warn'}><strong>{a.can_text} will get it.</strong> {a.total - a.can_text > 0 && `Left out: ${[a.no_permission && `${a.no_permission} without permission`, a.opted_out && `${a.opted_out} who said STOP`, a.no_phone && `${a.no_phone} without a phone`].filter(Boolean).join(', ')}.`}</Alert>}
      <div><span className="label">Message</span><MessageBox channel="text" value={f.body} onChange={(body) => setF({ ...f, body })} /></div>
      <p className="text-sm text-ink-soft">{f.body.length} characters. "Reply STOP to opt out" is added for you. Say who you are in the message.</p>
    </FormModal>
  );
}

export function BulkTexts() {
  const { data, reload } = useLoad<any[]>('/crm/blasts');
  const { data: c } = useLoad<any>('/crm/contacts');
  const [edit, setEdit] = useState<any>(null);
  const send = async (b: any) => {
    const a = await api(`/crm/blasts/audience?tag=${encodeURIComponent(b.audience_tag || '')}`);
    if (await askConfirm({ title: `Send to ${a.can_text} people?`, message: `"${b.body}" It goes out during daytime hours where each person lives. Texts already sent cannot be taken back.`, confirmLabel: `Send to ${a.can_text}` })) run(async () => { await api(`/crm/blasts/${b.id}/start`, { body: {} }); reload(); }, 'Sending started');
  };
  return (
    <Page title="Bulk texts" intro="One text to many people who agreed to hear from you." actions={!!data?.length && <button className="btn-primary" onClick={() => setEdit({})}>New bulk text</button>}>
      {data && !data.length && <Start title="Send your first bulk text" text="Pick a group, write one message, and check who gets it before anything is sent."><button className="btn-primary" onClick={() => setEdit({})}>New bulk text</button></Start>}
      <div className="space-y-3">{data?.map((b) => <div key={b.id} className="card flex flex-wrap items-center gap-4 p-5"><div className="min-w-0 flex-1 basis-64"><div className="flex items-center gap-2"><h2 className="font-bold">{b.name}</h2><Badge value={b.status} /></div><p className="line-clamp-2 text-[15px] text-ink-soft">{b.body}</p>
        <p className="mt-1 text-sm text-ink-soft">{b.status === 'draft' ? `For ${b.audience_tag ? `tag "${b.audience_tag}"` : 'everyone who agreed'}` : `${b.sent} sent, ${b.waiting} waiting, ${b.failed} failed, ${b.skipped} left out. Started ${fmtDate(b.started_at)}`}</p></div>
        {b.status === 'draft' && <div className="flex gap-2"><button className="btn-ghost" onClick={() => run(async () => { await api(`/crm/blasts/${b.id}`, { method: 'DELETE' }); reload(); })}>Delete</button><button className="btn-ghost" onClick={() => setEdit(b)}>Edit</button><button className="btn-primary" onClick={() => run(() => send(b))}>Send</button></div>}
        {['sending', 'scheduled'].includes(b.status) && <button className="btn-danger" onClick={() => run(async () => { await api(`/crm/blasts/${b.id}/stop`, { body: {} }); reload(); }, 'Stopped')}>Stop</button>}</div>)}</div>
      {edit && <Form blast={edit.id ? edit : undefined} tags={c?.tags || []} onClose={() => setEdit(null)} onSaved={reload} />}
    </Page>
  );
}
