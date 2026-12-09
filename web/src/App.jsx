import React, { useEffect, useState } from 'react';
import { api } from './api.js';
import { useHashRoute, useUser, nav, CompareTray } from './ui.jsx';
import { useLang, LangToggle } from './i18n.jsx';
import Assistant from './Assistant.jsx';
import Home from './pages/Home.jsx';
import Browse from './pages/Browse.jsx';
import Listing from './pages/Listing.jsx';
import Post from './pages/Post.jsx';
import Login from './pages/Login.jsx';
import My from './pages/My.jsx';
import Prices from './pages/Prices.jsx';
import Compare from './pages/Compare.jsx';
import Chat from './pages/Chat.jsx';
import Admin from './pages/Admin.jsx';
import Safety from './pages/Safety.jsx';
import SellerProfile from './pages/SellerProfile.jsx';
import Notifications from './pages/Notifications.jsx';
import Wanted from './pages/Wanted.jsx';


const ICONS = {
  home: 'M3 11.5 12 4l9 7.5M5 10v10h5v-6h4v6h5V10',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm5 12 5 5',
  plus: 'M12 5v14M5 12h14',
  chat: 'M4 5h16v11H9l-5 4z',
  user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21c0-4 4-6 8-6s8 2 8 6',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2',
};
function Ic({ n }) {
  return <svg className="ic-svg" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICONS[n]} /></svg>;
}

function NotFound() {
  const { t } = useLang();
  return (
    <div className="empty" role="alert">
      <div className="big">🧭</div>
      <h2>{t('nf.title')}</h2>
      <p>{t('nf.text')}</p>
      <a className="btn btn-primary" href="#/">{t('nf.home')}</a>{' '}
      <a className="btn btn-ghost" href="#/browse">{t('nf.browse')}</a>
    </div>
  );
}

function InstallBar({ page }) {
  const { t } = useLang();
  const [ev, setEv] = React.useState(null);
  React.useEffect(() => {
    if (sessionStorage.getItem('souq_pwa_later')) return undefined;
    const on = (e) => { e.preventDefault(); setEv(e); };
    window.addEventListener('beforeinstallprompt', on);
    const done = () => setEv(null);
    window.addEventListener('appinstalled', done);
    // A fixed banner always covers the bottom strip of the viewport, and on a tablet that strip holds
    // real content (the first row of cards). It goes away as soon as the person starts reading.
    const onScroll = () => {
      if (window.scrollY > 80) { sessionStorage.setItem('souq_pwa_scrolled', '1'); setEv(null); }
    };
    if (sessionStorage.getItem('souq_pwa_scrolled')) setEv(null);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { window.removeEventListener('beforeinstallprompt', on); window.removeEventListener('appinstalled', done); window.removeEventListener('scroll', onScroll); };
  }, []);
  // the admin console is a work surface: an "install our app" prompt on top of a moderation queue
  // is noise for the one person using it, and it covers the buttons
  // An inline row can never cover a field or a button; a fixed one always covers whatever is
  // scrolling under it (it sat on the governorate field and the save button on the profile screen).
  // The chat thread keeps its full height, so it gets no row.
  if (!ev || page === 'admin' || location.hash.startsWith('#/chat/')) return null;
  const later = () => { sessionStorage.setItem('souq_pwa_later', '1'); setEv(null); };
  const go = async () => { try { ev.prompt(); await ev.userChoice; } catch { /* ignore */ } setEv(null); };
  return (
    <div className="install-bar" role="region" aria-label={t('pwa.install')}>
      <span>{t('pwa.text')}</span>
      <button className="btn btn-primary" onClick={go}>{t('pwa.install')}</button>
      <button className="btn btn-ghost" onClick={later}>{t('pwa.later')}</button>
    </div>
  );
}

function OfflineBar() {
  const { t } = useLang();
  const [off, setOff] = React.useState(typeof navigator !== 'undefined' && navigator.onLine === false);
  React.useEffect(() => {
    const on = () => setOff(false), of = () => setOff(true);
    window.addEventListener('online', on); window.addEventListener('offline', of);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', of); };
  }, []);
  return off ? <div className="offline-bar" role="alert">{t('net.offline')}</div> : null;
}

export const MetaCtx = React.createContext(null);
export const UserCtx = React.createContext(null);

function SettingsMenu({ onLogout }) {
  // One settings popover (text size + appearance) instead of two look-alike icon toggles.
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState(() => localStorage.getItem('souq_theme') || 'light');
  const [big, setBig] = useState(() => localStorage.getItem('souq_bigtext') === '1');
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem('souq_theme', theme); }, [theme]);
  useEffect(() => { document.documentElement.classList.toggle('big-text', big); localStorage.setItem('souq_bigtext', big ? '1' : '0'); }, [big]);
  useEffect(() => {
    if (!open) return undefined;
    const close = e => { if (!e.target.closest('.settings')) setOpen(false); };
    const esc = e => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('click', close); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('click', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className="settings">
      <button className="link settings-btn" title={t('set.title')} aria-label={t('set.title')} aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <Ic n="gear" /><span className="settings-label">{t('set.title')}</span>
      </button>
      {open && (
        <div className="settings-pop" role="dialog" aria-label={t('set.title')}>
          <div className="settings-row"><b>{t('set.text')}</b>
            <div className="seg">
              <button className={!big ? 'on' : ''} aria-pressed={!big} onClick={() => setBig(false)}>{t('set.normal')}</button>
              <button className={big ? 'on' : ''} aria-pressed={big} onClick={() => setBig(true)}>{t('set.big')}</button>
            </div></div>
          <div className="settings-row"><b>{t('set.theme')}</b>
            <div className="seg">
              <button className={theme === 'light' ? 'on' : ''} aria-pressed={theme === 'light'} onClick={() => setTheme('light')}>☀️ {t('set.light')}</button>
              <button className={theme === 'dark' ? 'on' : ''} aria-pressed={theme === 'dark'} onClick={() => setTheme('dark')}>🌙 {t('set.dark')}</button>
            </div></div>
          {onLogout && <button className="btn btn-ghost pop-logout" onClick={onLogout}>{t('nav.logout')}</button>}
        </div>
      )}
    </div>
  );
}

function Shell() {
  const [meta, setMeta] = useState(null);
  const [user, refreshUser] = useUser();
  const [unread, setUnread] = useState(0);
  const [notifUnread, setNotifUnread] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const route = useHashRoute();
  useEffect(() => { setMenuOpen(false); }, [route.join('/')]);
  const { t } = useLang();

  useEffect(() => { api('/api/meta').then(setMeta).catch(() => setMeta(null)); }, []);

  useEffect(() => {
    if (!user) { setUnread(0); setNotifUnread(0); return; }
    let alive = true;
    const load = () => {
      api('/api/conversations').then(d => {
        if (alive) setUnread(d.conversations.reduce((s, c) => s + (c.unread || 0), 0));
      }).catch(() => {});
      api('/api/my/notifications').then(d => { if (alive) setNotifUnread(d.unread); }).catch(() => {});
    };
    load();
    const t2 = setInterval(load, 20000);
    return () => { alive = false; clearInterval(t2); };
  }, [user, route.join('/')]);

  // M45: scroll memory — restore position on back/forward, top on new page
  useEffect(() => {
    const key = window.location.hash || '#/';
    const saved = window.__souqScroll?.get(key);
    requestAnimationFrame(() => {
      if (saved != null) window.scrollTo(0, saved);
      else window.scrollTo(0, 0);
    });
  }, [route.join('/')]);
  useEffect(() => {
    window.__souqScroll = window.__souqScroll || new Map();
    let raf;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => window.__souqScroll.set(window.location.hash || '#/', window.scrollY));
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const page = route[0] || '';
  let content;
  if (page === '') content = <Home />;
  else if (page === 'browse') content = <Browse />;
  else if (page === 'listing') content = <Listing id={route[1]} />;
  else if (page === 'post') content = <Post id={route[1]} />;
  else if (page === 'login') content = <Login />;
  else if (page === 'my') content = <My tab={route[1]} />;
  else if (page === 'chat') content = <Chat id={route[1]} />;
  else if (page === 'admin') content = <Admin />;
  else if (page === 'safety') content = <Safety />;
  else if (page === 'seller') content = <SellerProfile id={route[1]} />;
  else if (page === 'prices') content = <Prices />;
  else if (page === 'compare') content = <Compare />;
  else if (page === 'notifications') content = <Notifications />;
  else if (page === 'wanted') content = <Wanted />;
  else content = <NotFound />;

  const logout = async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
    localStorage.removeItem('souq_token');
    refreshUser();
    nav('/');
  };

  return (
    <MetaCtx.Provider value={meta}>
      <UserCtx.Provider value={{ user, refreshUser }}>
        <nav className="topnav">
          <div className="container topnav-inner">
            <a className="brand" href="#/"><img className="brand-logo" src="/brand/logo.png" alt={meta?.store_name || t('nav.brand')} />{meta?.store_name || t('nav.brand')}</a>
            <button className="menu-btn" aria-label={t('nav.menu')} aria-expanded={menuOpen} onClick={() => setMenuOpen(o => !o)}>{menuOpen ? '✕' : '☰'}</button>
            <div className={'nav-links' + (menuOpen ? ' open' : '')}>
              <a href="#/browse" className={page === 'browse' ? 'active' : ''}>{t('nav.browse')}</a>
              <a href="#/browse?type=rent" className={page === 'browse' && window.location.hash.includes('type=rent') ? 'active' : ''}>{t('rent.typeRent')}</a>
              <a href="#/wanted" className={"nav-sec2" + (page === 'wanted' ? ' active' : '')}>{t('nav.wanted')}</a>
              <a href="#/prices" className={"nav-sec" + (page === 'prices' ? ' active' : '')}>{t('nav.prices')}</a>
              <a href="#/safety" className={"nav-sec" + (page === 'safety' ? ' active' : '')}>{t('nav.safety')}</a>
              <LangToggle />
              <SettingsMenu onLogout={user ? logout : null} />
              {user ? (
                <>
                  <a href="#/notifications" className={'nav-badge' + (page === 'notifications' ? ' active' : '')} aria-label={t('nav.notifications') + (notifUnread > 0 ? ` (${notifUnread})` : '')}>
                    <span aria-hidden="true">🔔</span> {notifUnread > 0 && <span className="dot">{notifUnread}</span>}
                  </a>
                  <a href="#/chat" className={'nav-badge' + (page === 'chat' ? ' active' : '')}>
                    {t('nav.messages')} {unread > 0 && <span className="dot">{unread}</span>}
                  </a>
                  <a href="#/my" className={page === 'my' ? 'active' : ''}>{t('nav.my')}</a>
                  {user.is_admin && <a href="#/admin" className={page === 'admin' ? 'active' : ''}>{t('nav.admin')}</a>}
                  <a href="#/post" className="btn btn-cta btn-sm">{t('nav.post')}</a>
                  <button className="link nav-logout" onClick={logout}>{t('nav.logout')}</button>
                </>
              ) : (
                <>
                  <a href="#/login" className={page === 'login' ? 'active' : ''}>{t('nav.login')}</a>
                  <a href="#/post" className="btn btn-cta btn-sm">{t('nav.post')}</a>
                </>
              )}
            </div>
          </div>
        </nav>
        <Assistant />
        <OfflineBar />
        <a href="#main" className="skip-link" onClick={e => { e.preventDefault(); document.getElementById('main')?.focus(); }}>{t('a11y.skip')}</a>
        {meta?.announcement && (
          <div className="announcement-bar" role="status">{meta.announcement}</div>
        )}
        <main className="page" id="main" tabIndex="-1">
          <InstallBar page={page} />
          {content}
        </main>
        <nav className="tabbar" aria-label={t('nav.menu')}>
          <a href="#/" className={page === '' ? 'active' : ''}><Ic n="home" />{t('tab.home')}</a>
          <a href="#/browse" className={page === 'browse' ? 'active' : ''}><Ic n="search" />{t('tab.browse')}</a>
          <a href="#/post" className="tab-post"><Ic n="plus" />{t('tab.post')}</a>
          <a href="#/chat" className={'nav-badge' + (page === 'chat' ? ' active' : '')}><Ic n="chat" />{t('tab.chat')}{unread > 0 && <span className="dot">{unread}</span>}</a>
          <a href="#/my" className={page === 'my' ? 'active' : ''}><Ic n="user" />{t('tab.me')}</a>
        </nav>
        <CompareTray />
        <footer className="footer">
          <div className="container">
            <div className="footer-links"><a href="#/prices">{t('nav.prices')}</a><a href="#/safety">{t('nav.safety')}</a><a href="#/wanted">{t('nav.wanted')}</a></div>
            {meta?.store_name || t('nav.brand')}{(!meta || meta.demo_data?.present) ? ' — ' + t('footer.line') : ''}

          </div>
        </footer>
      </UserCtx.Provider>
    </MetaCtx.Provider>
  );
}

export default function App() {
  return <Shell />;
}
