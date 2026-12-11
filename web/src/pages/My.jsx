import React, { useContext, useEffect, useState } from 'react';
import { api, formatPrice, timeAgo, getToken, setToken } from '../api.js';
import { UserCtx } from '../App.jsx';
import { ListingCard, Empty, Spinner, StatusPill, offerStatusLabel, Avatar, Stars, toast, nav } from '../ui.jsx';
import { useLang, govName } from '../i18n.jsx';
import { LineChart } from './Charts.jsx';
import ProfilePanel from './Profile.jsx';

export default function My({ tab }) {
  const { user, refreshUser } = useContext(UserCtx);
  const { t: tr, lang } = useLang();
  const t = tab || 'listings';
  const [demoCode, setDemoCode] = useState(null);
  const [codeIn, setCodeIn] = useState('');
  const [verifying, setVerifying] = useState(false);
  const startVerify = async () => {
    try { const r = await api('/api/me/verify/start', { method: 'POST' }); setDemoCode(r.demo_code); setCodeIn(''); }
    catch { toast(tr('my.verify.bad'), true); }
  };
  const confirmVerify = async () => {
    setVerifying(true);
    try {
      await api('/api/me/verify/confirm', { method: 'POST', body: { code: codeIn.trim() } });
      setDemoCode(null); toast(tr('my.verify.ok')); refreshUser();
    } catch { toast(tr('my.verify.bad'), true); }
    finally { setVerifying(false); }
  };

  useEffect(() => {
    if (user === null) { toast(tr('ld.needLogin'), true); nav('/login'); }
  }, [user]);

  if (user === undefined || user === null) return <Spinner />;

  return (
    <div className="container">
      <div className="panel my-head">
        <div className="my-head-row">
          <a href="#/my/profile" className="my-head-avatar" aria-label={tr('my.tab.profile')} title={tr('my.tab.profile')} style={{ display: 'block' }}>
            {user.avatar ? <img src={user.avatar} alt="" style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover' }} /> : <Avatar name={user.name} />}
          </a>
          <div className="my-head-main">
            <h2>{user.name}</h2>
            <Stars value={user.rating_avg} count={user.rating_count} />
          </div>
          <a href="#/post" className="btn btn-primary my-head-cta">{tr('my.newAd')}</a>
        </div>
        <div className="my-head-meta">
          📍 {govName(user.governorate, lang) || '—'} · {user.deals_completed} {tr('ld.deals')} · {tr('ld.member')} {timeAgo(user.member_since)}
        </div>
      </div>

      {/* the profile form sits directly under the header: it is the screen, not a panel among panels */}
      {t === 'profile' && <div style={{ margin: '0 0 20px' }}><ProfilePanel /></div>}

      <div className="panel my-toggle">
        <label>
          <input type="checkbox" checked={!!user.hide_activity} onChange={async e => {
            await api('/api/me', { method: 'PUT', body: { hide_activity: e.target.checked } }).catch(() => {});
            refreshUser();
          }} />
          🔒 {tr('my.hideActivity')}
        </label>
        <span className="my-toggle-hint">{tr('my.hideActivityHint')}</span>
      </div>

      <SecurityPanel tr={tr} />

      <BlockedPanel tr={tr} />

      <div className="panel" style={{ margin: '0 0 20px', padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        {user.verified ? (
          <span className="badge badge-verified">{tr('verified.badge')}</span>
        ) : demoCode ? (
          <div style={{ width: '100%' }}>
            <div style={{ fontSize: '.8rem', color: 'var(--muted)', marginBottom: 6 }}>
              <span className="demo-tag">DEMO</span> {tr('my.verify.demo')}
            </div>
            <div className="verify-code">{demoCode}</div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input value={codeIn} onChange={e => setCodeIn(e.target.value.replace(/\D/g, '').slice(0, 4))}
                inputMode="numeric" placeholder={tr('my.verify.codeLabel')} style={{ flex: 1 }} />
              <button className="btn btn-primary" disabled={codeIn.length !== 4 || verifying} onClick={confirmVerify}>{tr('my.verify.confirm')}</button>
            </div>
          </div>
        ) : (
          <>
            <button className="btn btn-ghost btn-sm" onClick={startVerify}>✔️ {tr('my.verify.cta')}</button>
            <span style={{ fontSize: '.76rem', color: 'var(--muted)' }}>{tr('my.verify.hint')}</span>
          </>
        )}
      </div>

      <div className="tabs">
        <button className={t === 'listings' ? 'active' : ''} onClick={() => nav('/my/listings')}>{tr('my.tab.listings')}</button>
        <button className={t === 'offers' ? 'active' : ''} onClick={() => nav('/my/offers')}>{tr('my.tab.offers')}</button>
        <button className={t === 'favorites' ? 'active' : ''} onClick={() => nav('/my/favorites')}>{tr('my.tab.favorites')}</button>
        <button className={t === 'searches' ? 'active' : ''} onClick={() => nav('/my/searches')}>{tr('my.tab.searches')}</button>
        <button className={t === 'wanted' ? 'active' : ''} onClick={() => nav('/my/wanted')}>{tr('my.tab.wanted')}</button>
        <button className={t === 'rentals' ? 'active' : ''} onClick={() => nav('/my/rentals')}>{tr('my.tab.rentals')}</button>
        <button className={t === 'stats' ? 'active' : ''} onClick={() => nav('/my/stats')}>{tr('my.tab.stats')}</button>
        <button className={t === 'profile' ? 'active' : ''} onClick={() => nav('/my/profile')}>{tr('my.tab.profile')}</button>
        <button className={t === 'account' ? 'active' : ''} onClick={() => nav('/my/account')}>{tr('my.tab.account')}</button>
      </div>

      {t === 'listings' && <MyListings />}
      {t === 'offers' && <MyOffers me={user} />}
      {t === 'favorites' && <MyFavorites />}
      {t === 'searches' && <MySearches />}
      {t === 'wanted' && <MyWanted />}
      {t === 'rentals' && <MyRentals />}
      {t === 'stats' && <MyStats />}
      {t === 'account' && <MyAccount />}
    </div>
  );
}

function BlockedPanel({ tr }) {
  const [blocks, setBlocks] = useState(null);
  const load = () => api('/api/my/blocks').then(d => setBlocks(d.blocks || [])).catch(() => setBlocks([]));
  useEffect(() => { load(); }, []);
  if (!blocks || blocks.length === 0) return null;
  const unblock = async (id) => {
    await api(`/api/users/${id}/block`, { method: 'DELETE' }).catch(() => {});
    toast(tr('ch.unblockDone')); load();
  };
  return (
    <div className="panel" style={{ margin: '0 0 20px', padding: '10px 14px' }}>
      <div style={{ fontWeight: 700, marginBottom: 6 }}>{tr('my.blocks.title')}</div>
      <div style={{ fontSize: '.76rem', color: 'var(--muted)', marginBottom: 8 }}>{tr('my.blocks.hint')}</div>
      {blocks.map(b => (
        <div key={b.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0', borderTop: '1px solid var(--bg)' }}>
          <Avatar name={b.name} />
          <b style={{ flex: 1 }}>{b.name}</b>
          <button className="btn btn-ghost btn-sm" onClick={() => unblock(b.id)}>{tr('ch.unblock')}</button>
        </div>
      ))}
    </div>
  );
}

function MyListings() {
  const { t, lang } = useLang();
  const [data, setData] = useState(null);
  const load = () => api('/api/my/listings').then(d => setData(d.listings)).catch(() => setData([]));
  useEffect(() => { load(); }, []);
  if (data === null) return <Spinner />;
  if (data.length === 0) return <Empty icon="🏷️" text={t('my.emptyListings')} />;

  const act = async (l, action, msg) => {
    const id = l.id;
    // Send the cycle this page is looking at. Without it a page that sat open across a repost cannot be
    // told apart from a real action, and the server falls back to the status guards.
    const body = (action === 'sold' || action === 'repost') ? { expected_cycle: l.sale_cycle ?? null } : undefined;
    try {
      const r = await api(`/api/listings/${id}/${action}`, { method: 'POST', body });
      // a repeat of «اتباع» on an ad another tab already sold: the server answers with the sale it already
      // has, so say that instead of claiming a fresh sale
      if (action === 'sold' && r?.already) { toast(t('my.alreadySold'), true); load(); return; }
      toast(msg); load();
    }
    catch (e) {
      // the page can be older than the ad: say which wall was hit instead of a generic «حصل خطأ»
      if (e.status === 404) { toast(t('my.gone'), true); load(); return; }
      if (e.status === 400 && e.data?.error === 'already sold') { toast(t('my.alreadySold'), true); load(); return; }
      // the page is older than the ad it is acting on: say so and reload instead of a generic error
      if (e.status === 409) { toast(t('my.stale'), true); load(); return; }
      if (e.status === 403 && e.data?.error === 'under moderation') { toast(t('my.underModeration'), true); load(); return; }
      toast(t('ld.err'), true);
    }
  };
  const dup = async (id) => {
    try { const r = await api(`/api/listings/${id}/duplicate`, { method: 'POST' }); toast(t('my.dupDone')); nav(`/post/${r.id}`); }
    catch { toast(t('ld.err'), true); }
  };
  const del = async (id) => {
    if (!confirm(t('my.confirmDelete'))) return;
    try { await api(`/api/listings/${id}`, { method: 'DELETE' }); toast(t('my.deleted')); load(); }
    catch (e) { toast(e.status === 404 ? t('my.gone') : t('ld.err'), true); if (e.status === 404) load(); }
  };

  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>{t('my.th.listing')}</th><th>{t('my.th.price')}</th><th>{t('my.th.views')}</th><th>{t('my.th.status')}</th><th>{t('my.th.actions')}</th></tr></thead>
        <tbody>
          {data.map(l => (
            <tr key={l.id}>
              <td><a href={`#/listing/${l.id}`}><b>{l.title}</b></a><div style={{ fontSize: '.75rem', color: 'var(--muted)' }}>{govName(l.governorate, lang)} · {timeAgo(l.created_at)}</div></td>
              <td>{formatPrice(l.price)}</td>
              <td>👁️ {l.views}</td>
              <td><StatusPill s={l.status} /> {l.featured ? '⭐' : ''}</td>
              <td>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <a className="btn btn-ghost btn-sm" href={`#/post/${l.id}`}>✏️</a>
                  {l.status === 'active' && <button className="btn btn-ghost btn-sm" onClick={() => act(l, 'sold', t('my.toastSold'))}>{t('my.soldBtn')}</button>}
                  {l.status === 'sold' && <button className="btn btn-ghost btn-sm" onClick={() => act(l, 'repost', t('my.toastRepost'))}>{t('my.repost')}</button>}
                  {l.status === 'active' && !l.featured && <button className="btn btn-ghost btn-sm" onClick={() => act(l, 'feature', t('my.toastFeature'))}>{t('my.featureBtn')}</button>}
                  <button className="btn btn-ghost btn-sm" title={t('my.dupTitle')} onClick={() => dup(l.id)}>📄+</button>
                  <button className="btn btn-danger btn-sm" onClick={() => del(l.id)}>🗑️</button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MyOffers({ me }) {
  const { t, lang } = useLang();
  const [data, setData] = useState(null);
  const [roleF, setRoleF] = useState('all');
  const load = () => api('/api/my/offers').then(d => setData(d.offers)).catch(() => setData([]));
  useEffect(() => { load(); }, []);
  if (data === null) return <Spinner />;
  if (data.length === 0) return <Empty icon="🤝" text={t('my.emptyOffers')} />;
  const shown = roleF === 'all' ? data : data.filter(o => o.role === roleF);

  // the server answers with codes; a person needs the sentence, not the code
  const offerErr = (e) => ({
    'listing not active': t('my.offerGone'),
    'offer already answered': t('my.offerAnswered'),
    'offer is not an accepted deal': t('my.confirmNotDeal'),
    'already confirmed': t('my.confirmDone'),
    'only the buyer confirms receipt': t('my.confirmBuyerOnly'),
  }[e.data?.error] || t('ld.err'));
  const respond = async (id, action, extra = {}) => {
    try { await api(`/api/offers/${id}/respond`, { method: 'POST', body: { action, ...extra } }); toast(t('my.respondDone')); load(); }
    catch (e) { toast(offerErr(e), true); load(); }
  };
  const counter = (id) => {
    const v = prompt(t('ch.counterPrompt'));
    if (v && Number(v) > 0) respond(id, 'counter', { counter_amount: Number(v) });
  };
  const confirmReceipt = async (id) => {
    try { await api(`/api/offers/${id}/confirm`, { method: 'POST', body: {} }); toast(t('hand.confirmed')); load(); }
    catch (e) { toast(offerErr(e), true); load(); }
  };

  return (
    <div>
      <div style={{ marginBottom: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button className={'chip' + (roleF === 'all' ? ' active' : '')} onClick={() => setRoleF('all')}>{t('my.f.all')} ({data.length})</button>
        <button className={'chip' + (roleF === 'buyer' ? ' active' : '')} onClick={() => setRoleF('buyer')}>{t('my.f.buying')} ({data.filter(o => o.role === 'buyer').length})</button>
        <button className={'chip' + (roleF === 'seller' ? ' active' : '')} onClick={() => setRoleF('seller')}>{t('my.f.selling')} ({data.filter(o => o.role === 'seller').length})</button>
      </div>
      {shown.length === 0 ? <Empty icon="🤝" text={t('my.emptyOffers')} /> : (
    <div className="table-wrap">
      <table className="table offers-table">
        <thead><tr><th>{t('my.th.listing')}</th><th>{t('my.th.offer')}</th><th>{t('my.th.fromto')}</th><th>{t('my.th.status')}</th><th>{t('my.th.actions')}</th></tr></thead>
        <tbody>
          {shown.map(o => (
            <tr key={o.id}>
              <td data-label={t('my.th.listing')}><a href={`#/listing/${o.listing_id}`}><b>{o.listing_title}</b></a>
                <div style={{ fontSize: '.75rem', color: 'var(--muted)' }}>{t('ld.offer.adPrice')} {formatPrice(o.listing_price)}</div></td>
              <td data-label={t('my.th.offer')}><b>{formatPrice(o.amount)}</b>{o.counter_amount ? <div style={{ fontSize: '.78rem' }}>{t('my.counterPrice')} {formatPrice(o.counter_amount)}</div> : null}
                {o.note && <div style={{ fontSize: '.75rem', color: 'var(--muted)' }}>{o.note}</div>}</td>
              <td data-label={t('my.th.fromto')}>{o.role === 'seller' ? t('my.from', { name: o.other_party?.name }) : t('my.to', { name: o.other_party?.name })}</td>
              <td data-label={t('my.th.status')}><span className={`offer-status ${o.status}`}>{offerStatusLabel(o.status, lang)}</span></td>
              <td className="td-actions" data-label={t('my.th.actions')}>
                {!o.respondable && (
                  <span style={{ fontSize: '.78rem', color: 'var(--muted)' }}>{t('my.readOnly')}</span>
                )}
                {o.respondable && o.status === 'pending' && o.role === 'seller' && (
                  <div style={{ display: 'flex', gap: 6 }}>
                    {o.actionable && <button className="btn btn-primary btn-sm" onClick={() => respond(o.id, 'accept')}>{t('ch.accept')}</button>}
                    {o.actionable && <button className="btn btn-ghost btn-sm" onClick={() => counter(o.id)}>{t('ch.counterBtn')}</button>}
                    <button className="btn btn-danger btn-sm" onClick={() => respond(o.id, 'decline')}>{t('ch.decline')}</button>
                  </div>
                )}
                {o.respondable && o.status === 'pending' && o.role === 'buyer' && (
                  <button className="btn btn-ghost btn-sm" onClick={() => respond(o.id, 'withdraw')}>{t('ch.withdraw')}</button>
                )}
                {/* The seller's counter is a proposal waiting on the buyer. Before the status existed this
                    row was `pending` and the buyer saw a withdraw button - the one action that gives up their
                    own offer - on a price they had never agreed to. */}
                {o.respondable && o.status === 'counter_pending' && o.role === 'buyer' && (
                  <div style={{ display: 'flex', gap: 6 }}>
                    {o.actionable && <button className="btn btn-primary btn-sm" onClick={() => respond(o.id, 'accept')}>{t('ch.agreeTo', { price: formatPrice(o.amount) })}</button>}
                    <button className="btn btn-danger btn-sm" onClick={() => respond(o.id, 'decline')}>{t('ch.decline')}</button>
                  </div>
                )}
                {o.status === 'counter_pending' && o.role === 'seller' && (
                  <span style={{ fontSize: '.78rem', color: 'var(--muted)' }}>{t('my.awaitingBuyer')}</span>
                )}
                {/* Confirming receipt is not an accept or a counter: the ad is SOLD by definition at this point, so
                    it needs the current cycle, not a live ad. */}
                {o.respondable && o.status === 'accepted' && o.role === 'buyer' && !o.buyer_confirmed_at && (
                  <button className="btn btn-primary btn-sm" onClick={() => confirmReceipt(o.id)}>{t('hand.confirmShort')}</button>
                )}
                {o.status === 'accepted' && !o.buyer_confirmed_at && o.role === 'seller' && (
                  <span style={{ fontSize: '.78rem', color: 'var(--muted)' }}>{t('hand.awaitShort')}</span>
                )}
                {o.status === 'accepted' && o.buyer_confirmed_at && (
                  <span style={{ fontSize: '.78rem', color: 'var(--muted)' }}>{t('hand.doneShort')}</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
      )}
    </div>
  );
}

function MyFavorites() {
  const { t } = useLang();
  const [data, setData] = useState(null);
  useEffect(() => { api('/api/my/favorites').then(d => setData(d.listings)).catch(() => setData([])); }, []);
  if (data === null) return <Spinner />;
  if (data.length === 0) return <Empty icon="🤍" text={t('my.emptyFav')} />;
  return <div className="grid">{data.map(l => <ListingCard key={l.id} l={l} />)}</div>;
}

function MyStats() {
  const { t } = useLang();
  const [d, setD] = useState(null);
  useEffect(() => { api('/api/my/stats').then(setD).catch(() => setD({ totals: {}, listings: [] })); }, []);
  const [an, setAn] = useState(null);
  useEffect(() => { api('/api/my/analytics').then(setAn).catch(() => setAn(null)); }, []);
  if (d === null) return <Spinner />;
  const { totals, listings } = d;
  // A seller with nothing listed still has numbers worth reading: the sales that closed and the rent that
  // came in do not disappear when the ads do. This used to `return <Empty/>` on this line, which took the
  // whole revenue panel down with the listing list — so a new seller's stats tab showed "post an ad first"
  // and nothing else, while /api/my/analytics had already answered 200 with the full body. The message
  // stays; it no longer hides the money. Same gate, same loss, for a seller whose only ads were deleted.
  const nothingListed = listings.length === 0;
  const maxViews = Math.max(1, ...listings.map(l => l.views));
  return (
    <>
      {nothingListed && <Empty icon="📊" text={t('my.emptyStats')} />}
      {!nothingListed && (
      <>
      <div className="stats">
        <div className="stat"><div className="v">{totals.views}</div><div className="k">{t('my.stat.views')}</div></div>
        <div className="stat"><div className="v">{totals.favorites}</div><div className="k">{t('my.stat.favorites')}</div></div>
        <div className="stat"><div className="v">{totals.chats}</div><div className="k">{t('my.stat.chats')}</div></div>
        <div className="stat"><div className="v">{totals.offers}</div><div className="k">{t('my.stat.offers')}</div></div>
        <div className="stat"><div className="v">{totals.active}</div><div className="k">{t('my.stat.active')}</div></div>
        <div className="stat"><div className="v">{totals.sold}</div><div className="k">{t('my.stat.sold')}</div></div>
      </div>
      <div className="panel">
        <h3 style={{ marginTop: 0 }}>{t('my.perf')}</h3>
        {listings.map(l => (
          <div key={l.id} style={{ margin: '12px 0' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '.88rem', flexWrap: 'wrap', gap: 6 }}>
              <a href={`#/listing/${l.id}`}><b>{l.title}</b></a>
              <span style={{ color: 'var(--muted)' }}>👁️ {l.views} · ❤️ {l.favorites} · 💬 {l.chats} · 🤝 {l.offers}</span>
            </div>
            <div style={{ background: 'var(--bg)', borderRadius: 8, height: 14, overflow: 'hidden', marginTop: 4 }}>
              <div style={{ width: `${(l.views / maxViews) * 100}%`, background: l.status === 'sold' ? '#6366f1' : 'var(--primary)', height: '100%', minWidth: l.views ? 4 : 0 }} />
            </div>
          </div>
        ))}
        <p style={{ fontSize: '.78rem', color: 'var(--muted)' }}>{t('my.tip')}</p>
      </div>
      </>
      )}
      {an && <AnalyticsPanels an={an} t={t} />}
    </>
  );
}

// M54 تحليلاتي: funnel + accounts + market position + 14-day activity
function AnalyticsPanels({ an, t }) {
  const f = an.funnel;
  const steps = [
    ['views', '👁️', f.views], ['chats', '💬', f.chats], ['offers', '🤝', f.offers], ['sold', '✅', f.sold],
  ];
  const maxStep = Math.max(1, ...steps.map(s => s[2]));
  const r = an.revenue;
  const maxAct = Math.max(1, ...an.activity.map(d => d.messages + d.offers));
  return (
    <>
      {an.advice && an.advice.length > 0 && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>{t('an.advice')}</h3>
          {an.advice.map(a => (
            <div key={a.id + a.kind} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: '.84rem', margin: '8px 0' }}>
              <span>{a.kind === 'no_views' ? '👀' : a.kind === 'priced_high' ? '🏷️' : a.kind === 'slow' ? '⏳' : '❤️'}</span>
              <div style={{ flex: 1 }}>
                {a.kind === 'no_views' && t('ad.no_views', { t: a.title, d: String(a.days) })}
                {a.kind === 'priced_high' && t('ad.priced_high', { t: a.title, m: formatPrice(a.median) })}
                {a.kind === 'slow' && t('ad.slow', { t: a.title, d: String(a.days), md: String(a.market_days), m: formatPrice(a.median) })}
                {a.kind === 'interested' && t('ad.interested', { t: a.title, f: String(a.favs) })}
                {' '}<a href={`#/listing/${a.id}`}>{t('ad.open')}</a>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="panel">
        <h3 style={{ marginTop: 0 }}>{t('an.funnel')}</h3>
        {steps.map(([k, icon, v], i) => (
          <div key={k} style={{ margin: '8px 0' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '.85rem' }}>
              <span>{icon} {t('my.stat.' + k)}</span>
              <b>{v}{i > 0 && steps[i - 1][2] > 0 ? ` · ${Math.round((v / steps[i - 1][2]) * 100)}%` : ''}</b>
            </div>
            <div style={{ background: 'var(--bg)', borderRadius: 8, height: 12, overflow: 'hidden', marginTop: 3 }}>
              <div style={{ width: `${(v / maxStep) * 100}%`, background: 'var(--primary)', height: '100%', minWidth: v ? 4 : 0 }} />
            </div>
          </div>
        ))}
      </div>
      <div className="panel">
        <h3 style={{ marginTop: 0 }}>{t('an.revenue')}</h3>
        <div className="stats">
          <div className="stat"><div className="v">{r.sold_total ? formatPrice(r.sold_total) : '0'}</div><div className="k">{t('an.soldTotal')}</div></div>
          <div className="stat"><div className="v">{r.sold_count}</div><div className="k">{t('an.soldCount')}</div></div>
          {/* A sale whose price was never recorded is counted and reported, never valued at the asking
              price and never silently left out of the total: the seller sees the number and the reason
              next to it. Drawn only when there is one, so a clean dashboard stays clean. */}
          {/* The count of sales with no recorded price, and the reason it does not move the total, both
              as text on the card. It used to be a `title=` on a card drawn exactly like every other one:
              a phone has no hover, so the explanation could not be read at all, and the big 0 beside it
              read as "I sold nothing" rather than "I sold something and the price is missing". */}
          {Number(r.sold_unknown_price) > 0 && (
            <div className="stat stat-warn">
              <div className="v">{r.sold_unknown_price}</div>
              <div className="k">غير مسجّل</div>
              <div className="stat-note">مش داخل في الإجمالي</div>
            </div>
          )}
          <div className="stat"><div className="v">{r.sold_avg ? formatPrice(r.sold_avg) : '—'}</div><div className="k">{t('an.soldAvg')}</div></div>
          <div className="stat"><div className="v">{r.rental_total ? formatPrice(r.rental_total) : '0'}</div><div className="k">{t('an.rentalTotal')}</div></div>
        </div>
        <p style={{ fontSize: '.78rem', color: 'var(--muted)', marginBottom: 0 }}>{t('an.rentalFrom', { n: String(r.rental_count) })}</p>
      </div>
      {an.rentals && an.rentals.length > 0 && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>{t('an.yield')}</h3>
          {an.rental_portfolio && (
            <div className="stats">
              <div className="stat"><div className="v">{an.rental_portfolio.count}</div><div className="k">{t('an.rentCount')}</div></div>
              <div className="stat"><div className="v">{an.rental_portfolio.income ? formatPrice(an.rental_portfolio.income) : '0 ج.م'}</div><div className="k">{t('an.rentIncome')}</div></div>
              <div className="stat"><div className="v">{an.rental_portfolio.avg_occupancy}%</div><div className="k">{t('an.avgOcc')}</div></div>
            </div>
          )}
          {an.rentals.map(x => (
            <div key={x.id} style={{ margin: '12px 0' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '.85rem', flexWrap: 'wrap', gap: 4 }}>
                <a href={`#/listing/${x.id}`}><b>{x.title}</b></a>
                <span>{x.income ? formatPrice(x.income) : '0 ج.م'} · {t('an.perMonth', { m: x.monthly_yield ? formatPrice(x.monthly_yield) : '0 ج.م' })}</span>
              </div>
              <div style={{ background: 'var(--bg)', borderRadius: 8, height: 12, overflow: 'hidden', marginTop: 4 }}>
                <div style={{ width: `${x.occupancy}%`, background: x.occupancy >= 60 ? '#16a34a' : x.occupancy >= 30 ? '#f59e0b' : '#dc2626', height: '100%', minWidth: x.occupancy ? 4 : 0 }} />
              </div>
              <div style={{ fontSize: '.76rem', color: 'var(--muted)', marginTop: 3 }}>
                {t('an.occ', { p: String(x.occupancy), b: String(x.booked_days), l: String(x.listed_days) })}
                {' · '}{x.rented_now ? t('an.rentedNow', { d: x.booked_until }) : t('an.availableNow')}
              </div>
            </div>
          ))}
        </div>
      )}
      {an.price_position.length > 0 && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>{t('an.pricePos')}</h3>
          {an.price_position.map(p => {
            const range = Math.max(p.median * 2, p.price * 1.2);
            const pos = Math.min(100, (p.price / range) * 100);
            const medPos = Math.min(100, (p.median / range) * 100);
            return (
              <div key={p.id} style={{ margin: '12px 0' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '.85rem', flexWrap: 'wrap', gap: 4 }}>
                  <a href={`#/listing/${p.id}`}><b>{p.title}</b></a>
                  <span>{formatPrice(p.price)} · {t('an.median', { m: formatPrice(p.median) })}</span>
                </div>
                <div style={{ position: 'relative', background: 'var(--bg)', borderRadius: 8, height: 12, marginTop: 4 }}>
                  <div style={{ position: 'absolute', insetInlineStart: `${medPos}%`, top: -2, bottom: -2, width: 2, background: 'var(--muted)' }} />
                  <div style={{ position: 'absolute', insetInlineStart: `calc(${pos}% - 5px)`, top: 1, width: 10, height: 10, borderRadius: '50%', background: p.verdict === 'below' ? '#16a34a' : p.verdict === 'above' ? '#dc2626' : 'var(--primary)' }} />
                </div>
                <div style={{ fontSize: '.76rem', color: 'var(--muted)', marginTop: 3 }}>
                  {t('an.verdict.' + p.verdict)}{p.percentile !== null ? ' · ' + (p.percentile >= 50 ? t('an.pricierThan', { p: String(p.percentile) }) : t('an.cheaperThan', { p: String(100 - p.percentile) })) : ''}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {an.time_to_sell && (an.time_to_sell.mine || an.time_to_sell.market.length > 0) && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>{t('an.tts')}</h3>
          <div className="stats">
            {an.time_to_sell.mine && <div className="stat"><div className="v">{an.time_to_sell.mine.avg_days}</div><div className="k">{t('an.ttsYou', { n: String(an.time_to_sell.mine.count) })}</div></div>}
            {an.time_to_sell.global_avg_days != null && <div className="stat"><div className="v">{an.time_to_sell.global_avg_days}</div><div className="k">{t('an.ttsMarketG')}</div></div>}
          </div>
          {an.time_to_sell.market.map(m => (
            <div key={m.category_id} style={{ fontSize: '.82rem', margin: '6px 0', color: 'var(--muted)' }}>
              {t('an.ttsLine', { i: m.icon, n: m.name_ar, d: String(m.avg_days), c: String(m.n) })}
            </div>
          ))}
        </div>
      )}
      {an.new_listings && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>{t('an.newListings')}</h3>
          <LineChart data={an.new_listings} label={t('an.newListingsTotal')} />
        </div>
      )}
      <div className="panel">
        <h3 style={{ marginTop: 0 }}>{t('an.activity')}</h3>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 3, height: 70, direction: 'ltr' }}>
          {an.activity.map(d => (
            <div key={d.date} title={`${d.date}: 💬${d.messages} 🤝${d.offers}`}
              style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: 1 }}>
              <div style={{ height: `${(d.offers / maxAct) * 60}px`, background: '#f59e0b', borderRadius: 2, minHeight: d.offers ? 3 : 0 }} />
              <div style={{ height: `${(d.messages / maxAct) * 60}px`, background: 'var(--primary)', borderRadius: 2, minHeight: d.messages ? 3 : 0 }} />
            </div>
          ))}
        </div>
        <p style={{ fontSize: '.76rem', color: 'var(--muted)', marginBottom: 0 }}>{t('an.legend')}</p>
      </div>
    </>
  );
}

function MyWanted() {
  const { t, lang } = useLang();
  const [data, setData] = useState(null);
  const load = () => api('/api/my/wanted').then(d => setData(d.posts)).catch(() => setData([]));
  useEffect(() => { load(); }, []);
  if (data === null) return <Spinner />;
  if (data.length === 0) return <Empty icon="🎯" text={t('my.emptyWanted')} />;

  const toggle = async (id) => { await api(`/api/wanted/${id}/close`, { method: 'POST' }); load(); };
  const del = async (id) => { if (confirm(t('my.confirmDelWanted'))) { await api(`/api/wanted/${id}`, { method: 'DELETE' }); load(); } };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {data.map(p => (
        <div key={p.id} className="panel" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '1.5rem' }}>{p.category_icon}</span>
          <div style={{ flex: 1, minWidth: 200 }}>
            <b>{p.title}</b> <StatusPill s={p.status === 'open' ? 'active' : 'hidden'} />
            <div className="card-meta">
              {p.max_budget > 0 && <span>{t('my.budget', { p: formatPrice(p.max_budget) })}</span>}
              <span>📍 {govName(p.governorate, lang)}</span><span>🕐 {timeAgo(p.created_at)}</span>
            </div>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={() => toggle(p.id)}>{p.status === 'open' ? t('my.close') : t('my.reopen')}</button>
          <button className="btn btn-danger btn-sm" onClick={() => del(p.id)}>🗑️</button>
        </div>
      ))}
    </div>
  );
}

function MySearches() {
  const { t } = useLang();
  const [data, setData] = useState(null);
  const load = () => api('/api/my/saved-searches').then(d => setData(d.searches)).catch(() => setData([]));
  useEffect(() => { load(); }, []);
  if (data === null) return <Spinner />;
  if (data.length === 0) return <Empty icon="🔔" text={t('my.emptySearches')} />;

  const runSaved = (q) => {
    const qs = new URLSearchParams(Object.entries(JSON.parse(q)).filter(([, v]) => v)).toString();
    nav(`/browse${qs ? '?' + qs : ''}`);
  };
  const del = async (id) => { await api(`/api/saved-searches/${id}`, { method: 'DELETE' }); load(); };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <p style={{ color: 'var(--muted)', fontSize: '.85rem' }}>{t('my.savedNote')}</p>
      {data.map(s => (
        <div key={s.id} className="panel" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: '1.3rem' }}>🔔</span>
          <div style={{ flex: 1 }}>
            <b>{s.label}</b>
            <div style={{ fontSize: '.75rem', color: 'var(--muted)' }}>{t('my.savedAt', { t: timeAgo(s.created_at) })}</div>
          </div>
          <button className="btn btn-outline btn-sm" onClick={() => runSaved(s.query)}>{t('my.run')}</button>
          <button className="btn btn-danger btn-sm" onClick={() => del(s.id)}>🗑️</button>
        </div>
      ))}
    </div>
  );
}


function MyRentals() {
  const { t: tr, lang } = useLang();
  const [data, setData] = useState(null);
  const load = () => api('/api/rent-requests').then(setData).catch(() => setData({ incoming: [], outgoing: [] }));
  useEffect(() => { load(); }, []);
  if (!data) return <Spinner />;
  const pill = (s) => ({ pending: 'status-pill', accepted: 'status-pill status-active', declined: 'status-pill status-sold', cancelled: 'status-pill status-sold' }[s] || 'status-pill');
  const label = (s) => tr('rr.st.' + s);
  const respond = async (id, action) => {
    try { await api(`/api/rent-requests/${id}/respond`, { method: 'POST', body: { action } }); toast(tr('rr.done')); load(); }
    catch { toast(tr('ld.err'), true); }
  };
  const cancel = async (id) => {
    try { await api(`/api/rent-requests/${id}/cancel`, { method: 'POST' }); toast(tr('rr.done')); load(); }
    catch { toast(tr('ld.err'), true); }
  };
  const Row = ({ r, mine }) => (
    <div className="panel" style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <div style={{ flex: 1, minWidth: 200 }}>
        <a href={`#/listing/${r.listing_id}`}><b>{r.title}</b></a>
        <div style={{ fontSize: '.8rem', color: 'var(--muted)' }}>
          {mine ? tr('rr.to', { name: r.owner_name }) : tr('rr.from', { name: r.renter_name })} · 📅 {r.start_date} · {r.periods} {tr('rent.unit.' + (r.rent_period || 'day'))} · <b style={{ color: 'var(--primary)' }}>{formatPrice(r.total)}</b>
          {r.rate && r.rate < r.price ? <div>{tr('rr.proposedLine', { rate: formatPrice(r.rate), listed: formatPrice(r.price) })}</div> : null}
          {r.note ? <div>«{r.note}»</div> : null}
        </div>
      </div>
      <span className={pill(r.status)}>{label(r.status)}</span>
      {r.conversation_id && <a className="btn btn-ghost btn-sm" href={`#/chat/${r.conversation_id}`}>{tr('rr.chat')}</a>}
      {!mine && r.status === 'pending' && (
        <span style={{ display: 'flex', gap: 6 }}>
          <button className="btn btn-primary btn-sm" onClick={() => respond(r.id, 'accept')}>{tr('rr.accept')}</button>
          <button className="btn btn-danger btn-sm" onClick={() => respond(r.id, 'decline')}>{tr('rr.decline')}</button>
        </span>
      )}
      {mine && r.status === 'pending' && <button className="btn btn-ghost btn-sm" onClick={() => cancel(r.id)}>{tr('rr.cancel')}</button>}
    </div>
  );
  return (
    <div style={{ display: 'grid', gap: 18 }}>
      <div>
        <h3 style={{ margin: '6px 0' }}>{tr('rr.incoming')}</h3>
        {data.incoming.length === 0 ? <Empty icon="🔄" text={tr('rr.none')} /> : <div style={{ display: 'grid', gap: 8 }}>{data.incoming.map(r => <Row key={r.id} r={r} mine={false} />)}</div>}
      </div>
      <div>
        <h3 style={{ margin: '6px 0' }}>{tr('rr.outgoing')}</h3>
        {data.outgoing.length === 0 ? <Empty icon="📤" text={tr('rr.none')} /> : <div style={{ display: 'grid', gap: 8 }}>{data.outgoing.map(r => <Row key={r.id} r={r} mine={true} />)}</div>}
      </div>
    </div>
  );
}

function SecurityPanel({ tr }) {
  const [open, setOpen] = useState(false);
  const [oldPin, setOldPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [rc, setRc] = useState('');
  const changePin = async () => {
    try { await api('/api/me/pin', { method: 'POST', body: { old_pin: oldPin, new_pin: newPin } }); toast(tr('sec.pinDone')); setOldPin(''); setNewPin(''); }
    catch (e) { toast(e.status === 400 ? tr('sec.pinWeak') : tr('lg.badCreds'), true); }
  };
  const newCode = async () => {
    try { const d = await api('/api/me/recovery-code', { method: 'POST', body: { pin: oldPin } }); setRc(d.recovery_code); }
    catch { toast(tr('lg.badCreds'), true); }
  };
  return (
    <div className="panel" style={{ margin: '0 0 20px', padding: '10px 14px' }}>
      <button className="btn btn-ghost" aria-expanded={open} onClick={() => setOpen(!open)}>🔑 {tr('sec.title')}</button>
      {open && (
        <div style={{ marginTop: 10 }}>
          <div className="field"><label>{tr('sec.oldPin')}</label><input type="password" inputMode="numeric" maxLength={6} value={oldPin} onChange={e => setOldPin(e.target.value)} /></div>
          <div className="field"><label>{tr('lg.pinNew')}</label><input type="password" inputMode="numeric" maxLength={6} value={newPin} onChange={e => setNewPin(e.target.value)} /></div>
          <button className="btn btn-primary" disabled={oldPin.length < 4 || newPin.length !== 6} onClick={changePin}>{tr('sec.changePin')}</button>
          <hr style={{ margin: '14px 0', opacity: .2 }} />
          <p className="hint">{tr('sec.rcHint')}</p>
          <button className="btn btn-ghost" disabled={oldPin.length < 4} onClick={newCode}>{tr('sec.newCode')}</button>
          {rc && <div className="recovery-code" dir="ltr">{rc}</div>}
        </div>
      )}
    </div>
  );
}


function MyAccount() {
  const { t } = useLang();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const download = async () => {
    const res = await fetch('/api/me/export', { headers: { Authorization: `Bearer ${getToken()}` } });
    if (!res.ok) return toast(t('my.acc.err'), true);
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a'); a.href = url; a.download = 'souq-my-data.json'; a.click(); URL.revokeObjectURL(url);
  };
  const del = async () => {
    if (!window.confirm(t('my.acc.confirm'))) return;
    setBusy(true);
    try {
      await api('/api/me/delete', { method: 'POST', body: { pin } });
      setToken(null); window.location.hash = '#/'; window.location.reload();
    } catch (e) { toast(e.status === 403 ? t('my.acc.wrongPin') : t('my.acc.err'), true); setBusy(false); }
  };
  return (
    <div className="card" style={{ padding: 16, display: 'grid', gap: 16 }}>
      <div>
        <h3>{t('my.acc.exportTitle')}</h3>
        <p style={{ color: 'var(--muted)' }}>{t('my.acc.exportHint')}</p>
        <button className="btn btn-ghost" onClick={download}>{t('my.acc.exportBtn')}</button>
      </div>
      <div>
        <h3>{t('my.acc.delTitle')}</h3>
        <p style={{ color: 'var(--muted)' }}>{t('my.acc.delHint')}</p>
        <div className="field"><label>{t('my.acc.pin')}</label>
          <input type="password" inputMode="numeric" autoComplete="current-password" maxLength={6} value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} /></div>
        <button className="btn btn-danger" disabled={busy || pin.length < 4} onClick={del}>{t('my.acc.delBtn')}</button>
      </div>
    </div>
  );
}
