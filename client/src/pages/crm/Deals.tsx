import { useState } from 'react';
import { useLoad, Page } from '../../ui';
import { api } from '../../api';
import { askConfirm } from '../../dialogs';
import { ContactPicker, Field, FormModal, money, nameOf, run } from './common';

export function DealForm({ deal, contact, stage, onClose, onSaved }: { deal?: any; contact?: any; stage?: number; onClose: () => void; onSaved: () => void }) {
  const { data } = useLoad<any>('/crm/deals');
  const [f, setF] = useState<any>({ title: deal?.title || '', value: deal ? String(deal.value) : '', stage_id: deal?.stage_id || stage || '', contact: contact || (deal?.contact_id ? { ...deal, id: deal.contact_id } : null) });
  return (
    <FormModal title={deal ? 'Edit deal' : 'Add a deal'} onClose={onClose} disabled={!f.title.trim()} onSave={async () => {
      await api(`/crm/deals${deal ? `/${deal.id}` : ''}`, { method: deal ? 'PATCH' : 'POST', body: { title: f.title, value: Number(f.value) || 0, contact_id: f.contact?.id ?? null, stage_id: Number(f.stage_id) || undefined } });
      onSaved();
    }}>
      <Field label="What is it for?"><input className="input" autoFocus value={f.title} placeholder="for example: New website" onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      <div><span className="label">Contact</span><ContactPicker value={f.contact} onChange={(c) => setF({ ...f, contact: c })} /></div>
      <div className="grid grid-cols-2 gap-4"><Field label="Value in dollars"><input className="input" type="number" min={0} step="any" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} /></Field>
        <Field label="Stage"><select className="input" value={f.stage_id} onChange={(e) => setF({ ...f, stage_id: e.target.value })}>{!f.stage_id && <option value="">First stage</option>}{data?.stages.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field></div>
      {deal && <button type="button" className="text-sm font-semibold text-red-700" onClick={() => askConfirm({ title: 'Delete this deal?', message: 'This cannot be undone.', confirmLabel: 'Delete', danger: true }).then(async (ok) => { if (ok && await run(() => api(`/crm/deals/${deal.id}`, { method: 'DELETE' }))) { onSaved(); onClose(); } })}>Delete deal</button>}
    </FormModal>
  );
}

function Stages({ stages, onClose, onSaved }: { stages: any[]; onClose: () => void; onSaved: () => void }) {
  const [list, setList] = useState<any[]>(stages.map(({ id, name, kind }) => ({ id, name, kind })));
  const set = (i: number, p: any) => setList(list.map((s, j) => (i === j ? { ...s, ...p } : s)));
  const move = (i: number) => { const l = [...list]; [l[i - 1], l[i]] = [l[i], l[i - 1]]; setList(l); };
  return (
    <FormModal title="Edit stages" onClose={onClose} onSave={async () => { await api('/crm/stages', { method: 'PUT', body: list }); onSaved(); }}>
      {list.map((s, i) => <div key={i} className="flex items-center gap-2"><button type="button" aria-label={`Move ${s.name} up`} className="btn-ghost px-3" disabled={!i} onClick={() => move(i)}>↑</button><input className="input" aria-label="Stage name" value={s.name} onChange={(e) => set(i, { name: e.target.value })} /><select className="input w-32" aria-label="Type" value={s.kind} onChange={(e) => set(i, { kind: e.target.value })}><option value="open">Open</option><option value="won">Won</option><option value="lost">Lost</option></select><button type="button" aria-label={`Remove ${s.name}`} className="p-2 text-ink-soft" onClick={() => setList(list.filter((_, j) => j !== i))}>✕</button></div>)}
      <button type="button" className="btn-ghost" onClick={() => setList([...list, { name: '', kind: 'open' }])}>Add a stage</button>
    </FormModal>
  );
}

export function Deals() {
  const { data, reload, setData } = useLoad<any>('/crm/deals');
  const [edit, setEdit] = useState<any>(null);
  const [over, setOver] = useState<number | null>(null);
  if (!data) return <Page title="Deals">Loading…</Page>;
  const move = async (id: number, stage_id: number) => {
    if (data.deals.find((d: any) => d.id === id)?.stage_id === stage_id) return;
    setData({ ...data, deals: data.deals.map((d: any) => (d.id === id ? { ...d, stage_id } : d)) });
    await run(() => api(`/crm/deals/${id}`, { method: 'PATCH', body: { stage_id } }));
    reload();
  };
  return (
    <Page title="Deals" intro="Drag a deal to the next stage as it moves forward." actions={<><button className="btn-ghost" onClick={() => setEdit('stages')}>Edit stages</button><button className="btn-primary" onClick={() => setEdit({})}>Add deal</button></>}>
      <div className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-4 md:mx-0 md:px-0">
        {data.stages.map((s: any) => {
          const deals = data.deals.filter((d: any) => d.stage_id === s.id);
          return (
            <section key={s.id} aria-label={s.name} onDragOver={(e) => { e.preventDefault(); setOver(s.id); }} onDragLeave={() => setOver(null)} onDrop={(e) => { e.preventDefault(); setOver(null); move(Number(e.dataTransfer.getData('text')), s.id); }}
              className={`min-h-72 min-w-52 flex-1 rounded-2xl p-3 ${over === s.id ? 'bg-brand-wash' : 'bg-[#e8eef5]'}`}>
              <div className="mb-3 flex items-baseline justify-between px-1"><h2 className="font-bold">{s.name}</h2><span className="text-sm text-ink-soft">{money(deals.reduce((n: number, d: any) => n + d.value, 0))}</span></div>
              <div className="space-y-2">{deals.map((d: any) => <button key={d.id} draggable onDragStart={(e) => e.dataTransfer.setData('text', String(d.id))} onClick={() => setEdit(d)} className="block w-full cursor-grab rounded-xl bg-white p-3.5 text-left hover:outline-2 hover:outline-brand"><span className="block font-semibold">{d.title}</span>{d.contact_id && <span className="block text-sm text-ink-soft">{nameOf(d)}</span>}<span className="mt-1 block text-[15px] font-bold text-brand-deep">{money(d.value)}</span></button>)}
                <button className="w-full rounded-xl py-2 text-sm font-semibold text-ink-soft hover:bg-white" onClick={() => setEdit({ newIn: s.id })}>Add deal</button></div>
            </section>);
        })}
      </div>
      {edit === 'stages' ? <Stages stages={data.stages} onClose={() => setEdit(null)} onSaved={reload} /> : edit && <DealForm deal={edit.id ? edit : undefined} stage={edit.newIn} onClose={() => setEdit(null)} onSaved={reload} />}
    </Page>
  );
}
