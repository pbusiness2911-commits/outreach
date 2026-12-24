import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useLoad, Page } from '../../ui';
import { api } from '../../api';
import { day, nameOf, run } from './common';

export function Tasks() {
  const [done, setDone] = useState(false);
  const { data, reload } = useLoad<any[]>(`/crm/tasks${done ? '?done=1' : ''}`);
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const today = new Date(); today.setHours(23, 59, 59);
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const groups: [string, any[]][] = done ? [['Finished', data || []]] : [
    ['Late', (data || []).filter((t) => t.due_at && new Date(t.due_at) < start)], ['Today', (data || []).filter((t) => t.due_at && new Date(t.due_at) >= start && new Date(t.due_at) <= today)],
    ['Coming up', (data || []).filter((t) => t.due_at && new Date(t.due_at) > today)], ['Any time', (data || []).filter((t) => !t.due_at)]];
  return (
    <Page title="Tasks" actions={<button className="btn-ghost" onClick={() => setDone(!done)}>{done ? 'Show open tasks' : 'Show finished'}</button>}>
      <form className="card mb-6 flex flex-wrap gap-2 p-3" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api('/crm/tasks', { body: { title, due_at: due ? new Date(`${due}T17:00`).toISOString() : null } }))) { setTitle(''); setDue(''); reload(); } }}>
        <input className="input min-w-52 flex-1" aria-label="New task" placeholder="What do you need to do?" value={title} onChange={(e) => setTitle(e.target.value)} /><input type="date" aria-label="Due date" className="input w-auto" value={due} onChange={(e) => setDue(e.target.value)} /><button className="btn-primary" disabled={!title.trim()}>Add task</button>
      </form>
      {data && !data.length && <p className="text-[15px] text-ink-soft">{done ? 'Nothing finished yet.' : 'All clear. Nothing to do.'}</p>}
      {groups.filter(([, l]) => l.length).map(([g, l]) => <section key={g} className="mb-6"><h2 className={`mb-2 font-bold ${g === 'Late' ? 'text-red-700' : ''}`}>{g}</h2><div className="card divide-y divide-line/70">{l.map((t) => (
        <div key={t.id} className="flex items-center gap-3 px-4 py-3"><input type="checkbox" aria-label={`Done: ${t.title}`} className="h-5 w-5 accent-brand-deep" checked={!!t.done_at} onChange={() => run(async () => { await api(`/crm/tasks/${t.id}`, { method: 'PATCH', body: { done: !t.done_at } }); reload(); })} />
          <span className="flex-1 text-[15px]">{t.title} {t.contact_id && <Link className="font-semibold text-brand-deep" to={`/contacts/${t.contact_id}`}>{nameOf(t)}</Link>}</span>{t.due_at && <span className="text-sm text-ink-soft">{day(t.due_at)}</span>}
          <button aria-label={`Delete ${t.title}`} className="p-2 text-ink-soft hover:text-red-700" onClick={() => run(async () => { await api(`/crm/tasks/${t.id}`, { method: 'DELETE' }); reload(); })}>✕</button></div>))}</div></section>)}
    </Page>
  );
}
