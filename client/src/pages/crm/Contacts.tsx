import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import Papa from 'papaparse';
import { useLoad, Page, Alert, Modal } from '../../ui';
import { api } from '../../api';
import { toast } from '../../dialogs';
import { Avatar, Field, FormModal, Start, Tag, ZoneSelect, nameOf, run } from './common';

export function ContactForm({ contact, fields, onClose, onSaved }: { contact?: any; fields: any[]; onClose: () => void; onSaved: (c: any) => void }) {
  const [f, setF] = useState<any>({ first_name: '', last_name: '', company: '', email: '', phone: '', timezone: '', ...contact, custom: { ...contact?.custom } });
  const inp = (k: string, label: string, type = 'text') => <Field label={label}><input type={type} className="input" value={f[k] || ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>;
  return (
    <FormModal title={contact ? 'Edit contact' : 'Add a contact'} onClose={onClose} disabled={!f.email && !f.phone} onSave={async () => {
      const { first_name, last_name, company, email, phone, timezone, custom } = f;
      const c = await api(`/crm/contacts${contact ? `/${contact.id}` : ''}`, { method: contact ? 'PATCH' : 'POST', body: { first_name, last_name, company, email, phone, timezone, custom } });
      if (c.existed) toast('You already have this person. Here they are.', 'info');
      onSaved(c);
    }}>
      <div className="grid gap-4 sm:grid-cols-2">{inp('first_name', 'First name')}{inp('last_name', 'Last name')}{inp('phone', 'Phone', 'tel')}{inp('email', 'Email', 'email')}{inp('company', 'Company')}
        <Field label="Time zone"><ZoneSelect value={f.timezone} empty="Not sure" onChange={(v) => setF({ ...f, timezone: v })} /></Field>
        {fields.map((x) => <Field key={x.id} label={x.label}><input className="input" value={f.custom[x.key] || ''} onChange={(e) => setF({ ...f, custom: { ...f.custom, [x.key]: e.target.value } })} /></Field>)}
      </div>
      <p className="text-sm text-ink-soft">Add a phone number or an email, at least one.</p>
    </FormModal>
  );
}

const GUESS: [string, RegExp][] = [['first_name', /^(first.?name|first|name|full.?name)$/i], ['last_name', /^(last.?name|last|surname)$/i], ['company', /^(company|business|organi[sz]ation|company.?name)$/i], ['email', /e-?mail/i], ['phone', /phone|mobile|cell/i]];
function Import({ onClose, onDone, fields }: { onClose: () => void; onDone: () => void; fields: any[] }) {
  const [rows, setRows] = useState<any[]>([]);
  const [map, setMap] = useState<Record<string, string>>({});
  const [tag, setTag] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const pick = (file?: File) => file && Papa.parse<any>(file, { header: true, skipEmptyLines: true, complete: (r) => {
    const heads = (r.meta.fields || []).filter(Boolean);
    const used = new Set<string>();
    setMap(Object.fromEntries(heads.map((h) => { const g = GUESS.find(([k, re]) => re.test(h.trim()) && !used.has(k))?.[0] || ''; if (g) used.add(g); return [h, g]; })));
    setRows(r.data);
  } });
  const usable = Object.values(map).some((v) => v === 'email' || v === 'phone');
  const go = async () => {
    setBusy(true);
    const total = { added: 0, updated: 0, skipped: 0, problems: [] as string[] };
    const mapped = rows.map((r) => Object.fromEntries(Object.entries(map).filter(([, k]) => k).map(([h, k]) => [k, String(r[h] ?? '').trim()])));
    await run(async () => {
      for (let i = 0; i < mapped.length; i += 500) {
        const r = await api('/crm/contacts/import', { body: { rows: mapped.slice(i, i + 500), tag, consent_note: agreed ? note : undefined } });
        total.added += r.added; total.updated += r.updated; total.skipped += r.skipped; total.problems.push(...r.problems);
      }
    });
    setResult(total); setBusy(false); onDone();
  };
  return (
    <Modal title="Import contacts" onClose={onClose} wide>
      {result ? <div className="space-y-4"><Alert tone="ok">{result.added} added, {result.updated} already there, {result.skipped} skipped.</Alert>{result.problems.slice(0, 5).map((p: string, i: number) => <p key={i} className="text-sm text-ink-soft">{p}</p>)}<button className="btn-primary" onClick={onClose}>Close</button></div>
        : !rows.length ? <Field label="Choose a CSV file" hint="In Google Sheets or Excel, save your list as CSV first."><input type="file" accept=".csv,text/csv" className="input" onChange={(e) => pick(e.target.files?.[0])} /></Field>
        : <div className="space-y-4">
          <p className="text-[15px]">{rows.length} rows found. Check that each column goes to the right place.</p>
          <div className="grid max-h-64 gap-2 overflow-y-auto">{Object.keys(map).map((h) => <label key={h} className="grid grid-cols-2 items-center gap-3 text-sm"><span className="truncate">{h} <span className="text-ink-soft">{String(rows[0][h] ?? '').slice(0, 30)}</span></span><select className="input" value={map[h]} onChange={(e) => setMap({ ...map, [h]: e.target.value })}><option value="">Leave out</option><option value="first_name">First name</option><option value="last_name">Last name</option><option value="company">Company</option><option value="email">Email</option><option value="phone">Phone</option>{fields.map((f) => <option key={f.id} value={f.key}>{f.label}</option>)}</select></label>)}</div>
          <Field label="Tag everyone in this list (optional)"><input className="input" value={tag} onChange={(e) => setTag(e.target.value)} placeholder="for example: summer list" /></Field>
          <label className="flex gap-3 text-[15px]"><input type="checkbox" className="mt-1 h-4 w-4" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /><span>Everyone in this list agreed to get texts from me</span></label>
          {agreed && <Field label="How and when did they agree?" hint="Kept as your proof. A bought or scraped list does not count."><input className="input" value={note} onChange={(e) => setNote(e.target.value)} /></Field>}
          <button className="btn-primary" disabled={busy || !usable || (agreed && note.trim().length < 5)} onClick={go}>{busy ? 'Importing…' : `Import ${rows.length} contacts`}</button>
          {!usable && <p className="text-sm text-red-700">Choose which column is the email or phone.</p>}
        </div>}
    </Modal>
  );
}

export function Contacts() {
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [tag, setTag] = useState('');
  const [page, setPage] = useState(0);
  const [show, setShow] = useState<'add' | 'import' | null>(null);
  const { data, error, reload } = useLoad<any>(`/crm/contacts?page=${page}&q=${encodeURIComponent(q)}&tag=${encodeURIComponent(tag)}`);
  const { data: fields } = useLoad<any[]>('/crm/fields');
  return (
    <Page title="Contacts" intro="Everyone you talk to, in one place." actions={<><button className="btn-ghost" onClick={() => setShow('import')}>Import a list</button><button className="btn-primary" onClick={() => setShow('add')}>Add contact</button></>}>
      <div className="mb-4 flex flex-wrap gap-3">
        <input className="input max-w-sm" aria-label="Search contacts" placeholder="Search name, company, phone or email" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} />
        {data?.tags.length > 0 && <select aria-label="Filter by tag" className="input w-auto" value={tag} onChange={(e) => { setTag(e.target.value); setPage(0); }}><option value="">All tags</option>{data.tags.map((t: any) => <option key={t.tag} value={t.tag}>{t.tag} ({t.n})</option>)}</select>}
      </div>
      {error && <Alert tone="error">{error}</Alert>}
      {data && !data.rows.length && (q || tag ? <Start title="Nobody matches" text="Try a shorter search, or another tag." /> : <Start title="Add your first contact" text="Type one in, or import a list. People who fill in your forms or book a call are added by themselves."><button className="btn-primary" onClick={() => setShow('add')}>Add contact</button></Start>)}
      {data?.rows.length > 0 && <div className="card divide-y divide-line/70">
        {data.rows.map((c: any) => (
          <Link key={c.id} to={`/contacts/${c.id}`} className="flex items-center gap-4 px-4 py-3 hover:bg-paper md:px-5">
            <Avatar name={nameOf(c)} />
            <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{nameOf(c)}</span><span className="block truncate text-sm text-ink-soft">{[c.first_name && c.company, c.phone, c.email].filter(Boolean).join(', ')}</span></span>
            <span className="hidden flex-wrap justify-end gap-1 md:flex">{c.tags.slice(0, 4).map((t: string) => <Tag key={t}>{t}</Tag>)}</span>
            {c.phone && <span className={`hidden w-28 text-right text-sm sm:block ${c.sms_opt_out_at ? 'text-red-700' : c.sms_consent_at ? 'text-ok-deep' : 'text-ink-soft'}`}>{c.sms_opt_out_at ? 'Said STOP' : c.sms_consent_at ? 'Can text' : 'No permission'}</span>}
          </Link>
        ))}
      </div>}
      {data?.total > 50 && <div className="mt-4 flex items-center gap-3"><button className="btn-ghost" disabled={!page} onClick={() => setPage(page - 1)}>Previous</button><button className="btn-ghost" disabled={(page + 1) * 50 >= data.total} onClick={() => setPage(page + 1)}>Next</button><span className="text-sm text-ink-soft">{data.total} contacts</span></div>}
      {show === 'add' && <ContactForm fields={fields || []} onClose={() => setShow(null)} onSaved={(c) => nav(`/contacts/${c.id}`)} />}
      {show === 'import' && <Import fields={fields || []} onClose={() => setShow(null)} onDone={reload} />}
    </Page>
  );
}
