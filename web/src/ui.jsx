import { Icon } from './icons.jsx';
import React, { useEffect, useState, useCallback } from 'react';
import { api, formatPrice, timeAgo } from './api.js';
import { useLang, govName, condName, STATUS_AR, STATUS_EN, OFFER_AR, OFFER_EN } from './i18n.jsx';

export function useHashRoute() {
  const [hash, setHash] = useState(window.location.hash || '#/');
  useEffect(() => {
    const on = () => setHash(window.location.hash || '#/');
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const parts = hash.replace(/^#\/?/, '').split('?')[0].split('/').filter(Boolean);
  return parts;
}

export function nav(to) { window.location.hash = to; }

export function useUser() {
  const [user, setUser] = useState(undefined); // undefined = loading
  const refresh = useCallback(async () => {
    if (!localStorage.getItem('souq_token')) { setUser(null); return; }
    try { setUser(await api('/api/me')); }
    catch { setUser(null); }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  return [user, refresh, setUser];
}

let toastTimer;
export const IMG_PH = '/img-missing.svg';
// لو صورة إعلان مش موجودة على السيرفر (اتمسحت أو رفع ناقص)، المستخدم يشوف بطاقة مصممة بدل أيقونة صورة مكسورة.
export function imgErr(e) {
  const t = e && e.currentTarget; if (!t || t.dataset.fbk) return;
  t.dataset.fbk = '1'; t.src = IMG_PH; t.style.objectFit = 'cover';
}

// Whatever is docked at the bottom of the screen (tab bar, install bar, compare tray) sets how high
// the toast has to sit. Measured at show time because the install bar appears after first paint.
function dockedBottom() {
  let h = 16;
  for (const sel of ['.tabbar', '.install-bar', '.compare-tray']) {
    const el = document.querySelector(sel);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    // anything occupying the bottom half of the screen is in the way; the tab bar's post button
    // is drawn 20px above the bar itself, so the bar needs that much extra clearance
    const extra = sel === '.tabbar' ? 22 : 0;
    if (r.height > 0 && r.top > window.innerHeight / 2) h = Math.max(h, window.innerHeight - r.top + 12 + extra);
  }
  return Math.round(h);
}

export function toast(msg, isErr = false) {
  let el = document.getElementById('souq-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'souq-toast';
    document.body.appendChild(el);
  }
  el.className = 'toast' + (isErr ? ' err' : '');
  el.textContent = msg;
  // A visible ✕ that clears the toast on the first tap. It used to sit over whatever card was at the bottom
  // of the page and could not be dismissed at all, so a phone user read the page through it for 3.2s. The
  // pill stays pointer-events:none (see .toast) so only this button takes a tap, never the card underneath.
  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'toast-x';
  x.textContent = '✕';
  x.setAttribute('aria-label', 'اقفل التنبيه');
  x.addEventListener('click', () => { clearTimeout(toastTimer); el.className = ''; el.textContent = ''; });
  el.appendChild(x);
  el.style.bottom = dockedBottom() + 'px';
  // the compare tray and the install bar can appear right after a tap that also shows a toast,
  // so the height is measured again once the layout has settled
  clearTimeout(el._reflow);
  el._reflow = setTimeout(() => { el.style.bottom = dockedBottom() + 'px'; }, 250);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; el.textContent = ''; }, 3200);
}

export function Stars({ value, count }) {
  const { t } = useLang();
  if (value === null || value === undefined) return <span className="badge badge-muted">{t('stars.none')}</span>;
  const full = Math.round(value);
  return (
    <span title={`${value} ${t('stars.of')}`}>
      <span className="stars">{'★'.repeat(full)}{'☆'.repeat(5 - full)}</span>
      <small style={{ color: 'var(--muted)' }}> {value} ({count})</small>
    </span>
  );
}

export function TrustBadge({ seller }) {
  const { t } = useLang();
  if (!seller?.trusted) return null;
  return <span className="badge badge-trust">{t('trust')}</span>;
}

export function VerifiedBadge({ seller }) {
  const { t } = useLang();
  if (!seller?.verified) return null;
  return <span className="badge badge-verified">{t('verified.badge')}</span>;
}

export function Avatar({ name }) {
  return <div className="avatar">{(name || '؟').trim()[0]}</div>;
}

export function ListingCard({ l, onFav }) {
  const [fav, setFav] = useState(!!l.is_favorite);
  const [cmpTick, setCmpTick] = useState(0);
  const { t, lang } = useLang();
  const toggleFav = async (e) => {
    e.preventDefault(); e.stopPropagation();
    try {
      const r = await api(`/api/listings/${l.id}/favorite`, { method: 'POST' });
      setFav(r.favorite);
      onFav && onFav(l.id, r.favorite);
    } catch (err) {
      if (err.status === 401) { toast(t('card.favLogin'), true); nav('/login'); }
      else toast(t('card.err'), true);
    }
  };
  return (
    <a className="card" href={`#/listing/${l.id}`}>
      <button className={'fav-btn' + (fav ? ' on' : '')} onClick={toggleFav} title={t('card.fav')} aria-label={t('card.fav')} aria-pressed={fav}><span aria-hidden="true">{fav ? '❤️' : '🤍'}</span></button>
      <button className={'cmp-btn' + (getCompare().includes(l.id) ? ' on' : '')} onClick={(e) => {
        e.preventDefault(); e.stopPropagation();
        const r = toggleCompare(l.id);
        setCmpTick(cmpTick + 1);
        if (r.full) toast(t('cmp.full'), true);
        else toast(r.added ? t('cmp.added') : t('cmp.removed'));
      }} title={t('cmp.add')} aria-label={t('cmp.add')}><span aria-hidden="true">⚖️</span></button>
      {l.status === 'sold' ? <span className="flag sold">{t('card.sold')}</span> : l.listing_type === 'rent' ? <span className="flag rent">{t('rent.badge')}</span> : l.listing_type === 'donate' ? <span className="flag donate">{t('don.badge')}</span> : l.featured ? <span className="flag">{t('card.featured')}</span> : null}
      {/* The scam flag, drawn outside that chain on purpose: it has to appear on every card whatever else the
          card is, and a chain drops it the moment the listing is also sold, rented or promoted - which is
          exactly when a stranger is most likely to be looking. Visible text, not a `title=`: no hover on a
          phone, and the flag is a warning, not a detail. */}
      {l.risky ? <span className="flag risky">{t('card.risky')}</span> : null}
      {l.image ? <img className="card-img" src={l.image} alt={l.title} loading="lazy" onError={imgErr} />
        : <div className="card-img" style={{ display: 'grid', placeItems: 'center', color: 'var(--muted)' }}>{t('card.noimg')}</div>}
      <div className="card-body">
        <h3 className="card-title">{l.title}</h3>
        <div className="card-price">{formatPrice(l.price)}{l.listing_type === 'rent' ? <small style={{ fontSize: '.68rem', color: 'var(--muted)' }}> /{t('rent.per.' + (l.rent_period || 'day'))}</small> : null}</div>
        <div className="card-meta">
          <span>📍 {govName(l.governorate, lang)}</span>
          {l.condition && <span>🏷️ {condName(l.condition, lang)}</span>}
          <span>🕐 {timeAgo(l.created_at)}</span>
        </div>
      </div>
    </a>
  );
}

export function Empty({ icon = '🛍️', text }) {
  const { t } = useLang();
  return <div className="empty"><div className="big">{icon}</div><p>{text || t('common.empty')}</p></div>;
}

export function Modal({ title, onClose, children }) {
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <h3>{title}</h3>
        {children}
      </div>
    </div>
  );
}

export function StatusPill({ s }) {
  const { lang } = useLang();
  const map = lang === 'en' ? STATUS_EN : STATUS_AR;
  const ic = { active: 'check', sold: 'handshake', hidden: 'ban', rejected: 'cross', pending: 'clock', draft: 'edit' }[s];
  return <span className={`status-pill status-${s}`}>{ic && <Icon n={ic} size="1em" />} {map[s] || s}</span>;
}

export function offerStatusLabel(s, lang) {
  return (lang === 'en' ? OFFER_EN : OFFER_AR)[s] || s;
}

export const OFFER_STATUS = OFFER_AR;

export function SkeletonGrid({ n = 8 }) {
  return (
    <div className="grid" aria-hidden="true">
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="skel-card">
          <div className="skel sk-img" />
          <div className="skel sk-line" />
          <div className="skel sk-line short" />
        </div>
      ))}
    </div>
  );
}

export function Spinner() {
  const { t } = useLang();
  return <div className="empty"><div className="big">⏳</div><p>{t('common.loading')}</p></div>;
}

// M47: compare tray — pick up to 3 listings, compare side by side
const CMP_KEY = 'souq_compare';
export function getCompare() {
  try { const v = JSON.parse(localStorage.getItem(CMP_KEY) || '[]'); return Array.isArray(v) ? v.filter(n => Number.isInteger(n)).slice(0, 3) : []; } catch { return []; }
}
export function toggleCompare(id) {
  let list = getCompare();
  let added = true;
  if (list.includes(id)) { list = list.filter(x => x !== id); added = false; }
  else { if (list.length >= 3) return { list, added: false, full: true }; list = [...list, id]; }
  try { localStorage.setItem(CMP_KEY, JSON.stringify(list)); } catch {}
  window.dispatchEvent(new Event('souq-compare-changed'));
  return { list, added, full: false };
}
export function clearCompare() {
  try { localStorage.removeItem(CMP_KEY); } catch {}
  window.dispatchEvent(new Event('souq-compare-changed'));
}

export function CompareTray() {
  const { t } = useLang();
  const [ids, setIds] = useState(getCompare());
  useEffect(() => {
    const on = () => setIds(getCompare());
    window.addEventListener('souq-compare-changed', on);
    return () => window.removeEventListener('souq-compare-changed', on);
  }, []);
  if (!ids.length || window.location.hash.startsWith('#/compare')) return null;
  return (
    <div className="compare-tray">
      <span>{t('cmp.tray', { n: ids.length })}</span>
      <button className="btn btn-ghost btn-sm" onClick={clearCompare}>{t('cmp.clear')}</button>
      <a className={'btn btn-primary btn-sm' + (ids.length < 2 ? ' disabled' : '')} href={ids.length < 2 ? undefined : `#/compare?ids=${ids.join(',')}`}
        onClick={e => { if (ids.length < 2) { e.preventDefault(); toast(t('cmp.need2'), true); } }}>{t('cmp.go')}</a>
    </div>
  );
}
