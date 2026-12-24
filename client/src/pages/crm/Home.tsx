import { Link } from 'react-router-dom';
import { useLoad, Page, Stat, Alert } from '../../ui';
import { api } from '../../api';
import { day, money, nameOf, run, time } from './common';

const SETUP: [string, string, string][] = [
  ['business', 'Add your business name', '/settings'], ['contacts', 'Add your first contacts', '/contacts'], ['form', 'Make a form for your website', '/forms'],
  ['booking', 'Make a booking page', '/calendar'], ['texting', 'Connect your US number', '/settings/texts'], ['mailbox', 'Connect a working mailbox', '/mailboxes'],
];

export function Home() {
  const { data, error, reload } = useLoad<any>('/crm/home');
  const { data: n } = useLoad<any>('/crm/unread');
  const { data: e } = useLoad<any>('/inbox-unread');
  if (!data) return <Page title="Home">{error ? <Alert tone="error">{error}</Alert> : 'Loading…'}</Page>;
  const t = data.totals;
  const left = SETUP.filter(([k]) => !data.setup[k]);
  const max = Math.max(1, ...data.stages.map((s: any) => s.deals));
  const unread = (n?.texts || 0) + (n?.social || 0) + (e?.unread || 0);
  return (
    <Page title="Home" intro="What needs you today.">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Link to={n?.texts || !e?.unread ? '/messages' : '/inbox'}><Stat label="Unread messages" value={unread} /></Link>
        <Link to="/contacts"><Stat label="Contacts" value={t.contacts} hint={`${t.new_contacts} new in 30 days`} /></Link>
        <Link to="/deals"><Stat label="Open deals" value={money(t.open_value)} hint={`${t.open_deals} deal${t.open_deals === 1 ? '' : 's'}`} /></Link>
        <Link to="/deals"><Stat label="Won in 30 days" value={money(t.won_value)} tone="ok" /></Link>
      </div>
      <div className="mt-4 grid items-start gap-4 lg:grid-cols-2">
        <section className="card p-5">
          <div className="mb-3 flex justify-between"><h2 className="font-bold">Tasks to do</h2><Link className="text-sm font-semibold text-brand-deep" to="/tasks">All tasks</Link></div>
          {data.tasks.map((k: any) => (
            <label key={k.id} className="flex cursor-pointer items-start gap-3 py-2 text-[15px]">
              <input type="checkbox" className="mt-1 h-4 w-4 accent-brand-deep" onChange={() => run(async () => { await api(`/crm/tasks/${k.id}`, { method: 'PATCH', body: { done: true } }); reload(); }, 'Done')} />
              <span className="flex-1">{k.title}{k.contact_id && <span className="text-ink-soft"> for {nameOf(k)}</span>}</span>
              {k.due_at && <span className={`text-sm ${new Date(k.due_at) < new Date() ? 'font-semibold text-red-700' : 'text-ink-soft'}`}>{day(k.due_at)}</span>}
            </label>
          ))}
          {!data.tasks.length && <p className="text-[15px] text-ink-soft">Nothing to do right now.</p>}
        </section>
        <section className="card p-5">
          <div className="mb-3 flex justify-between"><h2 className="font-bold">Next appointments</h2><Link className="text-sm font-semibold text-brand-deep" to="/calendar">Calendar</Link></div>
          {data.appointments.map((a: any) => <Link key={a.id} to={`/contacts/${a.contact_id}`} className="flex justify-between gap-3 py-2 text-[15px] hover:text-brand-deep"><span>{nameOf(a)}<span className="text-ink-soft">, {a.title}</span></span><span className="shrink-0 text-sm text-ink-soft">{day(a.starts_at)}, {time(a.starts_at)}</span></Link>)}
          {!data.appointments.length && <p className="text-[15px] text-ink-soft">No appointments booked.</p>}
        </section>
        <section className="card p-5">
          <h2 className="mb-3 font-bold">Deals by stage</h2>
          {data.stages.map((s: any) => (
            <div key={s.id} className="grid grid-cols-[7.5rem_1fr_auto] items-center gap-3 py-1.5 text-[15px]">
              <span>{s.name}</span><span className="h-3 rounded-full bg-paper"><span className={`block h-3 rounded-full ${s.kind === 'won' ? 'bg-ok' : s.kind === 'lost' ? 'bg-slate-400' : 'bg-brand'}`} style={{ width: `${(s.deals / max) * 100}%` }} /></span>
              <span className="text-sm text-ink-soft tabular-nums">{s.deals}, {money(s.value)}</span>
            </div>
          ))}
        </section>
        {left.length > 0 && <section className="card p-5">
          <h2 className="mb-1 font-bold">Finish setting up</h2><p className="mb-3 text-[15px] text-ink-soft">{SETUP.length - left.length} of {SETUP.length} done.</p>
          {left.map(([k, label, to]) => <Link key={k} to={to} className="flex justify-between rounded-xl px-3 py-2.5 text-[15px] font-semibold text-brand-deep hover:bg-paper"><span>{label}</span><span aria-hidden>→</span></Link>)}
        </section>}
      </div>
    </Page>
  );
}
