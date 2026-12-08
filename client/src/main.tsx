import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route, NavLink, Navigate } from 'react-router-dom';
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
import { Settings } from './pages/Settings';
import { Newsletter } from './pages/Newsletter';
import { NewsletterIssue } from './pages/NewsletterIssue';

const NAV = [
  ['/', 'Dashboard', 'M3 12l9-8 9 8M5 10v10h5v-6h4v6h5V10'],
  ['/campaigns', 'Campaigns', 'M4 11v2a1 1 0 001 1h2l5 4V6L7 10H5a1 1 0 00-1 1zM16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11'],
  ['/inbox', 'Unibox', 'M4 6h16v12H4zM4 7l8 6 8-6'],
  ['/newsletter', 'Newsletter', 'M5 4h11l3 3v13H5zM8 9h8M8 13h8M8 17h5'],
  ['/leads', 'Leads', 'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20a6.5 6.5 0 0113 0M16 4.3a3.5 3.5 0 010 6.4M18 14.5a6.5 6.5 0 013.5 5.5'],
  ['/mailboxes', 'Mailboxes', 'M3 13l3-8h12l3 8v6H3zM3 13h5l1 2h6l1-2h5'],
  ['/do-not-contact', 'Do not contact', 'M12 21a9 9 0 100-18 9 9 0 000 18zM5.6 5.6l12.8 12.8'],
  ['/settings', 'Settings', 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4'],
] as const;

function App() {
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
    const load = () => api('/inbox-unread').then((r) => setUnread(r.unread || 0)).catch(() => {});
    load();
    const timer = setInterval(load, 60000);
    window.addEventListener('inbox-changed', load);
    return () => { clearInterval(timer); window.removeEventListener('inbox-changed', load); };
  }, [loggedIn]);
  if (me === null) return null;
  if (me === false) return <Login onDone={check} />;
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 flex h-screen w-60 shrink-0 flex-col bg-navy text-slate-400">
        <div className="px-5 pt-6 pb-5">
          <img src={logo} alt="Conversion Labs" className="h-9 w-auto" />
          <div className="mt-2 pl-0.5 text-[10px] font-bold tracking-[0.22em] text-slate-500 uppercase">Outreach</div>
        </div>
        <div className="brand-line mx-5 h-px opacity-60" />
        <nav className="mt-4 flex flex-col gap-0.5 px-3">
          {NAV.map(([to, label, icon]) => (
            <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => `group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition ${isActive ? 'bg-navy-soft text-white' : 'hover:bg-white/5 hover:text-slate-100'}`}>
              {({ isActive }) => (
                <>
                  {isActive && <span className="absolute top-2 bottom-2 left-0 w-[3px] rounded-full bg-brand-light" />}
                  <svg viewBox="0 0 24 24" className={`h-[18px] w-[18px] shrink-0 ${isActive ? 'text-brand-light' : 'text-slate-500 group-hover:text-slate-300'}`} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={icon} /></svg>
                  {label}
                  {to === '/inbox' && unread > 0 && <span className="ml-auto min-w-5 rounded-full bg-brand-light px-1.5 py-0.5 text-center text-[11px] leading-none font-extrabold text-navy">{unread > 99 ? '99+' : unread}</span>}
                </>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto border-t border-navy-line px-5 py-4">
          {me.dryRun && <div className="mb-3 rounded-lg bg-amber-500/15 px-2.5 py-2 text-xs font-medium text-amber-200">Test mode: nothing is really sent</div>}
          <button className="flex items-center gap-2 text-xs font-semibold text-slate-500 hover:text-white" onClick={() => api('/logout', { body: {} }).then(() => setMe(false))}>
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M10 5H5v14h5M15 8l4 4-4 4M19 12H9" /></svg>
            Log out
          </button>
        </div>
      </aside>
      <main className="min-w-0 flex-1">
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/campaigns" element={<Campaigns />} />
          <Route path="/campaigns/:id" element={<CampaignDetail />} />
          <Route path="/inbox" element={<Inbox />} />
          <Route path="/leads" element={<Leads verifier={me.verifier} />} />
          <Route path="/mailboxes" element={<Mailboxes />} />
          <Route path="/do-not-contact" element={<Suppressions />} />
          <Route path="/settings" element={<Settings />} />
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
