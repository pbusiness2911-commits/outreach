import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLoad, Page, Badge, Toggle } from '../../ui';
import { api } from '../../api';
import { askConfirm } from '../../dialogs';
import { ContactPicker, Field, FormModal, Start, ZoneSelect, copy, localInput, nameOf, run, time } from './common';

export function AppointmentForm({ contact, date, onClose, onSaved }: { contact?: any; date?: Date; onClose: () => void; onSaved: () => void }) {
  const first = date ? new Date(date) : new Date(Date.now() + 86400000);
  first.setHours(10, 0, 0, 0);
  const [f, setF] = useState<any>({ contact, title: 'Call', at: localInput(first), minutes: 30, notes: '' });
  return (
    <FormModal title="Book an appointment" save="Book" onClose={onClose} disabled={!f.contact || !f.title.trim() || !f.at} onSave={async () => { await api('/crm/appointments', { body: { contact_id: f.contact.id, title: f.title, starts_at: new Date(f.at).toISOString(), minutes: Number(f.minutes), notes: f.notes } }); onSaved(); }}>
      <div><span className="label">Who with?</span><ContactPicker value={f.contact} onChange={(c) => setF({ ...f, contact: c })} /></div>
      <Field label="What is it?"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-4"><Field label="When?" hint="In your own time zone"><input type="datetime-local" className="input" value={f.at} onChange={(e) => setF({ ...f, at: e.target.value })} /></Field><Field label="Minutes"><input type="number" min={5} max={480} className="input" value={f.minutes} onChange={(e) => setF({ ...f, minutes: e.target.value })} /></Field></div>
      <Field label="Notes (optional)"><textarea className="input" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
    </FormModal>
  );
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function PageForm({ page, onClose, onSaved }: { page?: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>(page || { name: 'Free intro call', intro: '', duration: 30, buffer: 0, notice_hours: 4, days_ahead: 21, timezone: 'America/New_York', days: [1, 2, 3, 4, 5], start_time: '09:00', end_time: '17:00', active: true });
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  const num = (k: string, label: string) => <Field label={label}><input type="number" min={0} className="input" value={f[k]} onChange={(e) => set(k, Number(e.target.value))} /></Field>;
  return (
    <FormModal title={page ? 'Edit booking page' : 'New booking page'} onClose={onClose} onSave={async () => { await api(`/crm/booking-pages${page ? `/${page.id}` : ''}`, { method: page ? 'PUT' : 'POST', body: f }); onSaved(); }}>
      <Field label="Name people see"><input className="input" value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
      <Field label="Short description (optional)"><input className="input" value={f.intro} onChange={(e) => set('intro', e.target.value)} /></Field>
      <div><span className="label">Which days?</span><div className="flex flex-wrap gap-1.5">{DAYS.map((d, i) => <button type="button" key={d} aria-pressed={f.days.includes(i)} onClick={() => set('days', f.days.includes(i) ? f.days.filter((x: number) => x !== i) : [...f.days, i].sort())} className={`rounded-xl px-3 py-2 text-sm font-semibold ${f.days.includes(i) ? 'bg-brand-deep text-white' : 'bg-paper text-ink-soft'}`}>{d}</button>)}</div></div>
      <div className="grid gap-4 sm:grid-cols-3"><Field label="From"><input type="time" className="input" value={f.start_time} onChange={(e) => set('start_time', e.target.value)} /></Field><Field label="Until"><input type="time" className="input" value={f.end_time} onChange={(e) => set('end_time', e.target.value)} /></Field><Field label="Time zone"><ZoneSelect value={f.timezone} onChange={(v) => set('timezone', v)} /></Field></div>
      <div className="grid grid-cols-2 gap-4">{num('duration', 'Minutes per call')}{num('buffer', 'Break after (minutes)')}{num('notice_hours', 'Notice needed (hours)')}{num('days_ahead', 'Days ahead people can book')}</div>
      <Toggle checked={f.active} onChange={(v) => set('active', v)} label="Open for bookings" />
    </FormModal>
  );
}

export function Calendar() {
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [picked, setPicked] = useState(new Date().toDateString());
  const [show, setShow] = useState<any>(null);
  const grid = useMemo(() => Array.from({ length: 42 }, (_, i) => new Date(month.getFullYear(), month.getMonth(), 1 - month.getDay() + i)), [month]);
  const { data, reload } = useLoad<any[]>(`/crm/appointments?from=${grid[0].toISOString()}&to=${new Date(+grid[41] + 86400000).toISOString()}`);
  const { data: pages, reload: reloadPages } = useLoad<any[]>('/crm/booking-pages');
  const on = (d: Date) => (data || []).filter((a) => a.status === 'booked' && new Date(a.starts_at).toDateString() === d.toDateString());
  const sel = (data || []).filter((a) => new Date(a.starts_at).toDateString() === picked);
  const go = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));
  return (
    <Page title="Calendar" actions={<button className="btn-primary" onClick={() => setShow('book')}>Book appointment</button>}>
      <div className="grid items-start gap-5 lg:grid-cols-[1fr_320px]">
        <section className="card p-3 md:p-5">
          <div className="mb-3 flex items-center gap-2"><h2 className="flex-1 text-lg font-bold">{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2><button className="btn-ghost" aria-label="Previous month" onClick={() => go(-1)}>←</button><button className="btn-ghost" aria-label="Next month" onClick={() => go(1)}>→</button></div>
          <div className="grid grid-cols-7 gap-1">{DAYS.map((d) => <div key={d} className="pb-1 text-center text-sm font-semibold text-ink-soft">{d}</div>)}
            {grid.map((d) => { const a = on(d); const isSel = d.toDateString() === picked; const today = d.toDateString() === new Date().toDateString(); return (
              <button key={+d} aria-label={`${d.toDateString()}, ${a.length} appointments`} aria-pressed={isSel} onClick={() => setPicked(d.toDateString())} className={`flex min-h-12 flex-col gap-1 rounded-xl p-1.5 text-left md:min-h-20 ${isSel ? 'bg-brand-wash' : 'hover:bg-paper'} ${d.getMonth() === month.getMonth() ? '' : 'opacity-60'}`}>
                <span className={`flex h-6 w-6 items-center justify-center rounded-full text-sm font-semibold ${today ? 'bg-brand-deep text-white' : ''}`}>{d.getDate()}</span>
                {a.length > 0 && <span className="mx-1 h-1.5 w-1.5 rounded-full bg-brand md:hidden" />}
                <span className="hidden w-full md:block">{a.slice(0, 2).map((x) => <span key={x.id} className="block truncate text-xs font-semibold text-brand-deep">{time(x.starts_at)} {nameOf(x)}</span>)}{a.length > 2 && <span className="text-xs text-ink-soft">{a.length - 2} more</span>}</span>
              </button>); })}</div>
        </section>
        <section className="card p-5"><h2 className="mb-3 font-bold">{new Date(picked).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
          {!sel.length && <p className="text-[15px] text-ink-soft">Nothing booked.</p>}
          {sel.map((a) => <div key={a.id} className="border-b border-line/70 py-3 last:border-0"><div className="font-semibold">{time(a.starts_at)} {a.title}</div><Link className="text-[15px] font-semibold text-brand-deep" to={`/contacts/${a.contact_id}`}>{nameOf(a)}</Link>{a.notes && <p className="text-sm text-ink-soft">{a.notes}</p>}
            {a.status === 'booked' ? <button className="block text-sm font-semibold text-red-700" onClick={() => askConfirm({ title: 'Cancel this appointment?', message: 'Reminders stop. The app does not tell them, so let them know yourself.', confirmLabel: 'Cancel appointment', danger: true }).then((ok) => ok && run(async () => { await api(`/crm/appointments/${a.id}/cancel`, { body: {} }); reload(); }, 'Cancelled'))}>Cancel it</button> : <Badge value={a.status} />}</div>)}
        </section>
      </div>
      <div className="mt-8 mb-3 flex items-center justify-between"><h2 className="text-lg font-bold">Booking pages</h2>{!!pages?.length && <button className="btn-ghost" onClick={() => setShow('page')}>New booking page</button>}</div>
      {pages && !pages.length && <Start title="Let people book themselves" text="Share one link. People pick a free time, and it lands in this calendar."><button className="btn-primary" onClick={() => setShow('page')}>Make a booking page</button></Start>}
      <div className="grid gap-3 md:grid-cols-2">{pages?.map((p) => <div key={p.id} className="card p-5"><div className="flex justify-between"><h3 className="font-bold">{p.name}</h3><span className={`text-sm font-semibold ${p.active ? 'text-ok-deep' : 'text-ink-soft'}`}>{p.active ? 'Open' : 'Closed'}</span></div><p className="mb-3 text-[15px] text-ink-soft">{p.duration} minutes, {p.days.map((d: number) => DAYS[d]).join(' ')}, {p.start_time} to {p.end_time}</p><div className="flex flex-wrap gap-2"><button className="btn-primary" onClick={() => copy(`${location.origin}/book/${p.slug}`)}>Copy link</button><a className="btn-ghost" target="_blank" rel="noreferrer" href={`/book/${p.slug}`}>Open</a><button className="btn-ghost" onClick={() => setShow(p)}>Edit</button></div></div>)}</div>
      {show === 'book' ? <AppointmentForm date={new Date(picked)} onClose={() => setShow(null)} onSaved={reload} /> : show && <PageForm page={show.id ? show : undefined} onClose={() => setShow(null)} onSaved={reloadPages} />}
    </Page>
  );
}
