import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route, NavLink, Navigate, useLocation } from 'react-router-dom';
import './index.css';
import logo from './assets/logo.png';
import { api } from './api';
import { DialogHost } from './dialogs';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { Campaigns } from './pages/Campaigns';
import { CampaignDetail } from './pages/CampaignDetail';
import { Inbox } from './pages/Inbox';
import { Leads } from './pages/Leads';
import { Mailboxes } from './pages/Mailboxes';
import { Suppressions } from './pages/Suppressions';
import { Home } from './pages/crm/Home';
import { Contacts } from './pages/crm/Contacts';
import { Contact } from './pages/crm/Contact';
import { Social, Texts } from './pages/crm/Messages';
import { Deals } from './pages/crm/Deals';
import { Tasks } from './pages/crm/Tasks';
import { Calendar } from './pages/crm/Calendar';
import { BulkTexts } from './pages/crm/BulkTexts';
import { Automations } from './pages/crm/Automations';
import { Forms } from './pages/crm/Forms';
import { CrmSettings } from './pages/crm/Settings';
import { Newsletter } from './pages/Newsletter';
import { NewsletterIssue } from './pages/NewsletterIssue';

export const APP_NAME = 'Conversion Hub';

const NAV: [string, [string, string, string][]][] = [
  ['', [
    ['/', 'Home', 'M3 12l9-8 9 8M5 10v10h5v-6h4v6h5V10'],
    ['/contacts', 'Contacts', 'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20a6.5 6.5 0 0113 0M16 4.3a3.5 3.5 0 010 6.4M18 14.5a6.5 6.5 0 013.5 5.5'],
    ['/messages', 'Messages', 'M4 5h16v11H9l-5 4z'],
    ['/deals', 'Deals', 'M4 5h4v14H4zM10 5h4v9h-4zM16 5h4v6h-4z'],
    ['/calendar', 'Calendar', 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4'],
    ['/tasks', 'Tasks', 'M4 12l5 5L20 6'],
  ]],
  ['Reach out', [
    ['/campaigns', 'Email campaigns', 'M4 6h16v12H4zM4 7l8 6 8-6'],
    ['/bulk-texts', 'Bulk texts', 'M4 11v2a1 1 0 001 1h2l5 4V6L7 10H5a1 1 0 00-1 1zM16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11'],
    ['/newsletter', 'Newsletter', 'M5 4h11l3 3v13H5zM8 9h8M8 13h8M8 17h5'],
    ['/automations', 'Automations', 'M13 3L5 14h6l-1 7 8-11h-6z'],
    ['/forms', 'Forms', 'M5 3h14v18H5zM9 8h6M9 12h6M9 16h3'],
  ]],
  ['Email setup', [
    ['/email-results', 'Email results', 'M4 20V10M10 20V4M16 20v-7M21 20H3'],
    ['/leads', 'Cold leads', 'M11 18a7 7 0 100-14 7 7 0 000 14zM16 16l5 5'],
    ['/mailboxes', 'Mailboxes', 'M3 13l3-8h12l3 8v6H3zM3 13h5l1 2h6l1-2h5'],
    ['/do-not-contact', 'Do not contact', 'M12 21a9 9 0 100-18 9 9 0 000 18zM5.6 5.6l12.8 12.8'],
  ]],
];
const SETTINGS_ICON = 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4';

function App() {
  const location = useLocation();
  const [me, setMe] = useState<null | false | { dryRun: boolean; verifier: boolean }>(null);
  const check = () => api('/me').then(setMe).catch(() => setMe(false));
  useEffect(() => {
    check();
    const off = () => setMe(false);
    window.addEventListener('logged-out', off);
    return () => window.removeEventListener('logged-out', off);
  }, []);
  const [unread, setUnread] = useState(0);
  const loggedIn = !!me;
  useEffect(() => {
    if (!loggedIn) return;
    const load = () => Promise.all([api('/inbox-unread'), api('/crm/unread')]).then(([a, b]) => setUnread((a.unread || 0) + b.texts + b.social)).catch(() => {});
    load();
    const timer = setInterval(load, 60000);
    window.addEventListener('inbox-changed', load);
    return () => { clearInterval(timer); window.removeEventListener('inbox-changed', load); };
  }, [loggedIn]);
  const [menu, setMenu] = useState(false);
  if (me === null) return null;
  if (me === false) return <Login onDone={check} />;
  const item = ([to, label, icon]: [string, string, string]) => (
    <NavLink key={to} to={to} end={to === '/'} onClick={() => setMenu(false)} className={({ isActive }) => `flex items-center gap-3 rounded-xl px-3 py-2 text-[15px] md:py-1.5 font-semibold ${isActive || (to === '/messages' && /^\/(inbox|social)/.test(location.pathname)) ? 'bg-white/12 text-white' : 'text-slate-300 hover:bg-white/6 hover:text-white'}`}>
      <svg aria-hidden viewBox="0 0 24 24" className="h-[18px] w-[18px] shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={icon} /></svg>
      {label}
      {to === '/messages' && unread > 0 && <span className="ml-auto min-w-5 rounded-full bg-brand-light px-1.5 text-center text-xs leading-5 font-bold text-navy">{unread > 99 ? '99+' : unread}</span>}
    </NavLink>
  );
  return (
    <div className="min-h-screen md:flex">
      <header className="sticky top-0 z-40 flex items-center justify-between bg-navy px-4 py-3 text-white md:hidden"><span className="font-bold">{APP_NAME}</span><button className="rounded-lg px-3 py-1.5 font-semibold hover:bg-white/10" aria-expanded={menu} onClick={() => setMenu(!menu)}>{menu ? 'Close' : 'Menu'}</button></header>
      <aside className={`${menu ? 'flex' : 'hidden'} fixed inset-x-0 top-[60px] bottom-0 z-30 w-full shrink-0 flex-col overflow-y-auto bg-navy md:overflow-hidden md:sticky md:top-0 md:flex md:h-screen md:w-60`}>
        <div className="hidden px-6 pt-5 pb-3 md:block"><img src={logo} alt="Conversion Labs" className="h-8 w-auto" /><div className="mt-2 text-sm font-semibold text-slate-300">{APP_NAME}</div></div>
        <nav aria-label="Main" className="flex shrink-0 flex-col px-3 py-1 md:min-h-0 md:flex-1 md:shrink md:overflow-y-auto">
          {NAV.map(([group, items]) => <div key={group} className="mb-2 flex shrink-0 flex-col">{group && <div className="px-3 pt-1 pb-1 text-[13px] text-slate-400">{group}</div>}{items.map(item)}</div>)}
        </nav>
        <div className="shrink-0 px-3 pt-2 pb-3">
          {me.dryRun && <div className="mb-1 rounded-xl bg-amber-500/15 px-3 py-1.5 text-[13px] text-amber-100">Test mode: nothing sent</div>}
          {item(['/settings', 'Settings', SETTINGS_ICON])}
          <button className="w-full rounded-xl px-3 py-2 text-left text-[15px] font-semibold text-slate-300 hover:bg-white/6 hover:text-white" onClick={() => api('/logout', { body: {} }).then(() => setMe(false))}>Log out</button>
        </div>
      </aside>
      <main className="min-w-0 flex-1">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/contacts" element={<Contacts />} />
          <Route path="/contacts/:id" element={<Contact />} />
          <Route path="/messages" element={<Texts />} />
          <Route path="/social" element={<Social />} />
          <Route path="/deals" element={<Deals />} />
          <Route path="/tasks" element={<Tasks />} />
          <Route path="/calendar" element={<Calendar />} />
          <Route path="/bulk-texts" element={<BulkTexts />} />
          <Route path="/automations" element={<Automations />} />
          <Route path="/forms" element={<Forms />} />
          <Route path="/email-results" element={<Dashboard />} />
          <Route path="/campaigns" element={<Campaigns />} />
          <Route path="/campaigns/:id" element={<CampaignDetail />} />
          <Route path="/inbox" element={<Inbox />} />
          <Route path="/leads" element={<Leads verifier={me.verifier} />} />
          <Route path="/mailboxes" element={<Mailboxes />} />
          <Route path="/do-not-contact" element={<Suppressions />} />
          <Route path="/settings/:tab?" element={<CrmSettings />} />
          <Route path="/newsletter/issues/:id" element={<NewsletterIssue />} />
          <Route path="/newsletter/*" element={<Newsletter />} />
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
      <DialogHost />
    </BrowserRouter>
  </StrictMode>,
);
