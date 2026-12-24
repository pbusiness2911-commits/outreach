import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLoad, Page, Badge } from '../../ui';
import { api, fmtDate } from '../../api';
import { Avatar, ContactPicker, MessageTabs, Start, nameOf, run } from './common';

const CHANNEL: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', whatsapp: 'WhatsApp' };

/** Texts and social chats work the same way; only the address differs. */
function Chats({ social }: { social?: boolean }) {
  const base = social ? '/crm/social' : '/crm/texts';
  const [params, setParams] = useSearchParams();
  const open = Number(params.get('open')) || null;
  const { data: list, reload } = useLoad<any[]>(base);
  useEffect(() => { const t = setInterval(reload, 20000); return () => clearInterval(t); }, [reload]);
  const key = (x: any) => (social ? x.id : x.contact_id);
  const title = (x: any) => (social ? (x.contact_id ? nameOf(x) : x.name || `${CHANNEL[x.channel]} user`) : nameOf(x));
  return (
    <Page title="Messages">
      <MessageTabs />
      {list && !list.length && !open ? (social
        ? <Start title="No messages yet" text="Messages people send your Facebook page, Instagram or WhatsApp will show up here once Meta is connected."><Link className="btn-primary" to="/settings/social">See how to connect</Link></Start>
        : <Start title="No texts yet" text="When someone texts your US number, the conversation shows up here. To text someone first, open their contact."><Link className="btn-primary" to="/contacts">Open contacts</Link></Start>)
        : <div className="grid gap-4 lg:h-[calc(100vh-13rem)] lg:min-h-[480px] lg:grid-cols-[330px_1fr]">
          <div className={`card overflow-y-auto ${open ? 'hidden lg:block' : ''}`}>
            {list?.map((m) => <button key={key(m)} onClick={() => setParams({ open: String(key(m)) })} className={`flex w-full gap-3 px-4 py-3 text-left ${open === key(m) ? 'bg-brand-wash' : 'hover:bg-paper'}`}>
              <Avatar name={title(m)} />
              <span className="min-w-0 flex-1"><span className="flex justify-between gap-2"><span className={`truncate ${m.unread ? 'font-extrabold' : 'font-semibold'}`}>{title(m)}</span>{!!m.unread && <span className="rounded-full bg-brand-deep px-2 text-xs leading-5 font-bold text-white">{m.unread}</span>}</span>
                <span className="block truncate text-sm text-ink-soft">{social && `${CHANNEL[m.channel]}: `}{m.direction === 'out' && 'You: '}{m.body}</span></span>
            </button>)}
          </div>
          {open ? <Chat key={open} id={open} social={social} onChange={reload} onBack={() => setParams({})} /> : <div className="card hidden items-center justify-center p-10 text-[15px] text-ink-soft lg:flex">Pick a conversation to read and reply.</div>}
        </div>}
    </Page>
  );
}

function Chat({ id, social, onChange, onBack }: { id: number; social?: boolean; onChange: () => void; onBack: () => void }) {
  const { data, error, reload } = useLoad<any>(social ? `/crm/social/${id}` : `/crm/texts/${id}`);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const count = data?.messages.length;
  useEffect(() => { const t = setInterval(reload, 15000); return () => clearInterval(t); }, [reload]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); if (count !== undefined) { onChange(); window.dispatchEvent(new Event('inbox-changed')); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [count]);
  if (!data) return <div className="card p-6 text-ink-soft">{error || 'Loading…'}</div>;
  const who = social ? data.thread : data.contact;
  const cid = social ? who.contact_id : who.id;
  const name = social && !cid ? who.name || `${CHANNEL[who.channel]} user` : nameOf(who);
  const stopped = !social && who.sms_opt_out_at;
  return (
    <div className="card flex max-h-[80vh] min-h-0 flex-col lg:max-h-none">
      <div className="flex items-center gap-3 border-b border-line px-4 py-3"><button className="btn-ghost lg:hidden" onClick={onBack}>Back</button>
        <span className="min-w-0 flex-1"><span className="block truncate font-bold">{name}</span><span className="text-sm text-ink-soft">{social ? CHANNEL[who.channel] : who.phone}</span></span>
        {cid ? <Link className="btn-ghost" to={`/contacts/${cid}`}>Open contact</Link> : <button className="btn-ghost" onClick={() => setLink(!link)}>Link to a contact</button>}</div>
      {link && !cid && <div className="border-b border-line p-3"><ContactPicker value={null} onChange={(c) => c && run(async () => { await api(`/crm/social/${id}/link`, { body: { contact_id: c.id } }); setLink(false); reload(); onChange(); }, 'Linked')} /></div>}
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4">
        {data.messages.map((m: any) => <div key={m.id} className={`max-w-[85%] rounded-2xl px-4 py-2.5 ${m.direction === 'out' ? 'ml-auto bg-brand-deep text-white' : 'bg-paper'}`}>
          <div className="text-[15px] break-words whitespace-pre-line">{m.body}</div><div className={`mt-1 flex items-center gap-2 text-xs ${m.direction === 'out' ? 'text-white/80' : 'text-ink-soft'}`}>{fmtDate(m.created_at)}{m.direction === 'out' && ['failed', 'unknown', 'test'].includes(m.status) && <Badge value={m.status} />}</div>{m.error && <div className="text-sm">{m.error}</div>}
        </div>)}<div ref={end} />
      </div>
      <form className="flex gap-2 border-t border-line p-3" onSubmit={async (e) => { e.preventDefault(); setBusy(true); const ok = await run(() => api(social ? `/crm/social/${id}/reply` : `/crm/contacts/${id}/text`, { body: { body } })); setBusy(false); if (ok) setBody(''); reload(); }}>
        <textarea rows={2} className="input" aria-label="Your reply" disabled={!!stopped} placeholder={stopped ? 'They replied STOP, so you cannot text them' : `Reply to ${name}`} value={body} onChange={(e) => setBody(e.target.value)} /><button className="btn-primary" disabled={busy || !body.trim()}>Send</button>
      </form>
    </div>
  );
}
export const Texts = () => <Chats key="t" />;
export const Social = () => <Chats key="s" social />;
