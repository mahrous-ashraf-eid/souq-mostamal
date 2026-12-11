import { Icon } from '../icons.jsx';
import { LineChart, FunnelChart, BarList, DonutChart, ColumnChart, StackedBars, Heatmap } from './Charts.jsx';
import React, { useContext, useEffect, useState } from 'react';
import { api, formatPrice, timeAgo } from '../api.js';
import { UserCtx } from '../App.jsx';
import { Empty, Spinner, StatusPill, Avatar, Stars, toast, nav } from '../ui.jsx';
import { useLang, catName } from '../i18n.jsx';

export default function Admin() {
  const { user } = useContext(UserCtx);
  const { t } = useLang();
  const [tab, setTab] = useState('stats');

  if (user === undefined) return <Spinner />;
  if (!user) { nav('/login'); return null; }
  if (!user.is_admin) return <div className="container"><Empty icon="🔒" text={t('ad.forbidden')} /></div>;

  return (
    <div className="container">
      <div className="section-title"><h2>{t('ad.title')}</h2><span className="demo-tag">{t('ad.demoTag')}</span></div>
      <div className="tabs tabs-grid">
        <button className={tab === 'stats' ? 'active' : ''} onClick={() => setTab('stats')}><Icon n="dashboard" /> {t('ad.tab.stats')}</button>
        <button className={tab === 'analytics' ? 'active' : ''} onClick={() => setTab('analytics')}><Icon n="chart" /> {t('ad.tab.analytics')}</button>
        <button className={tab === 'reports' ? 'active' : ''} onClick={() => setTab('reports')}><Icon n="flag" /> {t('ad.tab.reports')}</button>
        <button className={tab === 'moderation' ? 'active' : ''} onClick={() => setTab('moderation')}><Icon n="shield" /> {t('ad.tab.moderation')}</button>
        <button className={tab === 'listings' ? 'active' : ''} onClick={() => setTab('listings')}><Icon n="tag" /> {t('ad.tab.listings')}</button>
        <button className={tab === 'users' ? 'active' : ''} onClick={() => setTab('users')}><Icon n="users" /> {t('ad.tab.users')}</button>
        <button className={tab === 'types' ? 'active' : ''} onClick={() => setTab('types')}><Icon n="refresh" /> {t('ad.tab.types')}</button>
        <button className={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}><Icon n="settings" /> {t('ad.tab.settings')}</button>
      </div>
      {tab === 'stats' && <Stats go={setTab} />}
      {tab === 'analytics' && <Analytics />}
      {tab === 'reports' && <Reports />}
      {tab === 'moderation' && <Moderation />}
      {tab === 'listings' && <Listings />}
      {tab === 'users' && <Users />}
      {tab === 'types' && <TypeChanges />}
      {tab === 'settings' && <><ExportButtons /><Settings /></>}
    </div>
  );
}

function Stats({ go }) {
  const { lang, t } = useLang();
  const [d, setD] = useState(null);
  const [trend, setTrend] = useState([]);
  useEffect(() => { api('/api/admin/stats').then(setD).catch(() => setD({ error: true })); api('/api/search/trending').then(x => setTrend(x.trending || [])).catch(() => {}); }, []);
  if (!d) return <Spinner />;
  const max = Math.max(1, ...d.by_category.map(c => c.n));
  return (
    <>
      <div className="stats">
        <div className="stat"><div className="v">{d.users}</div><div className="k"><Icon n="users" size="1em" /> {t('ad.k.users')}</div></div>
        <div className="stat"><div className="v">{d.listings_active}</div><div className="k"><Icon n="tag" size="1em" /> {t('ad.k.active')}</div></div>
        <div className="stat"><div className="v">{d.listings_sold}</div><div className="k"><Icon n="handshake" size="1em" /> {t('ad.k.sold')}</div></div>
        <div className="stat"><div className="v">{d.reports_open}</div><div className="k"><Icon n="flag" size="1em" /> {t('ad.k.reports')}</div></div>
        <div className="stat"><div className="v">{d.flagged_open}</div><div className="k"><Icon n="warn" size="1em" /> {t('ad.k.flagged')}</div></div>
        <div className="stat"><div className="v">{d.offers_pending}</div><div className="k"><Icon n="money" size="1em" /> {t('ad.k.offers')}</div></div>
        <div className="stat"><div className="v">{d.messages}</div><div className="k"><Icon n="chat" size="1em" /> {t('ad.k.messages')}</div></div>
        <div className="stat"><div className="v">{d.users_7d ?? 0}</div><div className="k"><Icon n="plus" size="1em" /> {t('ad.k.users7')}</div></div>
        <div className="stat"><div className="v">{d.listings_7d ?? 0}</div><div className="k"><Icon n="sparkles" size="1em" /> {t('ad.k.listings7')}</div></div>
        <div className="stat"><div className="v">{d.listings_hidden ?? 0}</div><div className="k"><Icon n="ban" size="1em" /> {t('ad.k.hidden')}</div></div>
        {/* A deleted ad and a hidden one are different questions: hidden is waiting on a person,
            deleted is finished. They get their own card, and the sum lives on its own line so nobody
            has to add three numbers in their head to answer "how much is off the feed". */}
        <div className="stat"><div className="v">{d.listings_deleted ?? 0}</div><div className="k"><Icon n="trash" size="1em" /> {t('ad.k.deleted')}</div></div>
        <div className="stat"><div className="v">{d.verified_users ?? 0}</div><div className="k"><Icon n="check" size="1em" /> {t('ad.k.verified')}</div></div>
      </div>
      <p className="off-feed-total">{t('ad.offFeed', { n: d.listings_off_feed ?? 0 })}</p>
      {(d.reports_open > 0 || d.flagged_open > 0) && (
        <div className="panel attention" role="status">
          <b>{t('ad.attention')}</b>{' '}
          {d.reports_open > 0 && <button className="btn btn-ghost" onClick={() => go('reports')}>{t('ad.k.reports')}: {d.reports_open}</button>}{' '}
          {d.flagged_open > 0 && <button className="btn btn-ghost" onClick={() => go('moderation')}>{t('ad.k.flagged')}: {d.flagged_open}</button>}
        </div>
      )}
      <div className="panel">
        <h3 style={{ marginTop: 0 }}>{t('ad.byCat')}</h3>
        {d.by_category.map(c => (
          <div key={c.name_ar} style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '6px 0' }}>
            <span style={{ width: 160, fontSize: '.85rem' }}>{catName(c, lang)}</span>
            <div style={{ flex: 1, background: 'var(--bg)', borderRadius: 8, height: 18, overflow: 'hidden' }}>
              <div style={{ width: `${(c.n / max) * 100}%`, background: 'var(--primary)', height: '100%', minWidth: c.n ? 4 : 0 }} />
            </div>
            <b style={{ width: 30 }}>{c.n}</b>
          </div>
        ))}
      </div>
      {trend.length > 0 && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>🔥 {t('ad.trending')}</h3>
          {trend.map(x => {
            const tmax = Math.max(1, ...trend.map(y => y.count));
            return (
              <div key={x.q} style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '6px 0' }}>
                <span style={{ width: 160, fontSize: '.85rem' }}>{x.q}</span>
                <div style={{ flex: 1, background: 'var(--bg)', borderRadius: 8, height: 18, overflow: 'hidden' }}>
                  <div style={{ width: `${(x.count / tmax) * 100}%`, background: 'var(--accent)', height: '100%' }} />
                </div>
                <b style={{ width: 30 }}>{x.count}</b>
              </div>
            );
          })}
        </div>
      )}
      <div className="section-title"><h2>{t('ad.latest')}</h2></div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>{t('ad.th.listing')}</th><th>{t('ad.th.price')}</th><th>{t('ad.th.status')}</th><th>{t('ad.th.since')}</th></tr></thead>
          <tbody>
            {d.latest_listings.map(l => (
              <tr key={l.id}>
                <td><a href={`#/listing/${l.id}`}>{l.title}</a></td>
                <td>{formatPrice(l.price)}</td>
                <td><StatusPill s={l.status} /></td>
                <td>{timeAgo(l.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Analytics() {
  const { t } = useLang();
  const [days, setDays] = useState(30);
  const [d, setD] = useState(null);
  useEffect(() => { setD(null); api(`/api/admin/analytics?days=${days}`).then(setD).catch(() => setD({ error: true })); }, [days]);
  if (!d) return <Spinner />;
  if (d.error) return <Empty text={t('common.empty')} />;
  const f = d.funnel;
  return (
    <>
      <div className="tabs" style={{ marginBottom: 12 }}>
        {[7, 30, 90].map(n => <button key={n} className={days === n ? 'active' : ''} onClick={() => setDays(n)}>{t('ad.an.days', { n })}</button>)}
      </div>
      <div className="panel"><h3 style={{ marginTop: 0 }}>{t('ad.an.listings')}</h3><LineChart data={d.new_listings} label={t('ad.an.total')} /></div>
      <div className="panel"><h3 style={{ marginTop: 0 }}>{t('ad.an.users')}</h3><LineChart data={d.new_users} color="var(--accent)" label={t('ad.an.total')} /></div>
      <div className="panel"><h3 style={{ marginTop: 0 }}>{t('ad.an.messages')}</h3><LineChart data={d.new_messages} color="#6366f1" label={t('ad.an.total')} /></div>
      <div className="panel"><h3 style={{ marginTop: 0 }}>{t('ad.an.funnel')}</h3>
        <FunnelChart steps={[{ label: t('ad.an.f.listings'), n: f.listings }, { label: t('ad.an.f.chat'), n: f.with_chat }, { label: t('ad.an.f.offer'), n: f.with_offer }, { label: t('ad.an.f.sold'), n: f.sold }]} /></div>
      <div className="panel"><h3 style={{ marginTop: 0 }}>{t('ad.an.gov')}</h3><BarList rows={d.by_governorate.map(g => ({ label: g.g, n: g.n }))} /></div>
      <div className="panel"><h3 style={{ marginTop: 0 }}>{t('ad.an.mix')}</h3><StackedBars days={d.new_listings.map(x => x.d)} label={t('ad.an.mix')} series={[{ label: t('ad.an.users'), color: '#10b981', data: d.new_users }, { label: t('ad.an.listings'), color: '#2563eb', data: d.new_listings }, { label: t('ad.an.messages'), color: '#f59e0b', data: d.new_messages }]} /></div>
      <div className="panel"><h3 style={{ marginTop: 0 }}>{t('ad.an.status')}</h3><DonutChart label={t('ad.an.status')} slices={d.status_mix.map(x => ({ label: t('ad.an.st.' + x.s), n: x.n }))} /></div>
      <div className="panel"><h3 style={{ marginTop: 0 }}>{t('ad.an.cat')}</h3><ColumnChart label={t('ad.an.cat')} rows={d.by_category.map(x => ({ label: x.cat, n: x.n }))} /></div>
      <div className="panel"><h3 style={{ marginTop: 0 }}>{t('ad.an.price')}</h3><ColumnChart label={t('ad.an.price')} color="var(--accent)" rows={d.price_buckets} /></div>
      <div className="panel"><h3 style={{ marginTop: 0 }}>{t('ad.an.heat')}</h3><Heatmap label={t('ad.an.heat')} grid={d.heatmap} rowLabels={t('ad.an.wd').split('|')} colLabels={['0-4', '4-8', '8-12', '12-16', '16-20', '20-24']} /></div>
      <div className="panel"><h3 style={{ marginTop: 0 }}>{t('ad.an.top')}</h3><BarList rows={d.top_viewed.map(x => ({ label: x.title.length > 22 ? x.title.slice(0, 21) + '…' : x.title, n: x.n }))} color="var(--primary)" /></div>
      <div className="panel"><h3 style={{ marginTop: 0 }}>{t('ad.an.mod')}</h3>
        <p>{t('ad.an.openReports')}: <b>{d.moderation.open_reports}</b> · {t('ad.an.resolveH')}: <b>{d.moderation.avg_resolve_hours ?? '-'}</b> · {t('ad.an.suspended')}: <b>{d.moderation.suspended}</b></p>
        <p style={{ color: 'var(--muted)', fontSize: '.85rem' }}>{t('ad.an.forecast', { n: d.forecast.listings_next_7d })}</p></div>
    </>
  );
}

function Moderation() {
  const { t } = useLang();
  const [data, setData] = useState(null);
  const load = () => api('/api/admin/flagged-messages').then(d => setData(d.flagged)).catch(() => setData([]));
  useEffect(() => { load(); }, []);
  if (data === null) return <Spinner />;
  if (data.length === 0) return <Empty icon="✅" text={t('ad.mod.empty')} />;

  const act = async (id, del) => {
    try {
      if (del) await api(`/api/admin/messages/${id}`, { method: 'DELETE' });
      else await api(`/api/admin/messages/${id}/clear-flag`, { method: 'POST' });
      toast(del ? t('ad.mod.deleted') : t('ad.mod.cleared'));
      load();
    } catch { toast(t('ld.err'), true); }
  };

  return (
    <>
      <div className="panel" style={{ fontSize: '.84rem', color: 'var(--muted)', marginBottom: 12 }}>🛡️ {t('ad.mod.hint')}</div>
      {data.map(m => (
        <div key={m.id} className="panel" style={{ marginBottom: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Avatar name={m.sender_name} />
            <b>{m.sender_name}</b>
            <span style={{ fontSize: '.76rem', color: 'var(--muted)' }}>{timeAgo(m.created_at)}</span>
          </div>
          <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '.88rem', margin: '8px 0', background: 'var(--bg)', borderRadius: 8, padding: '8px 10px' }}>{m.excerpt}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {m.listing_id
              ? <a href={`#/listing/${m.listing_id}`} style={{ fontSize: '.82rem', flex: 1, minWidth: 120 }}>📦 {m.listing_title}</a>
              : <span style={{ flex: 1 }} />}
            <button className="btn btn-ghost btn-sm" onClick={() => act(m.id, false)}>{t('ad.mod.clear')}</button>
            <button className="btn btn-danger btn-sm" onClick={() => act(m.id, true)}>{t('ad.mod.del')}</button>
          </div>
        </div>
      ))}
    </>
  );
}

function Reports() {
  const { t } = useLang();
  const [data, setData] = useState(null);
  const load = () => api('/api/admin/reports').then(d => setData(d.reports)).catch(() => setData([]));
  useEffect(() => { load(); }, []);
  if (data === null) return <Spinner />;
  if (data.length === 0) return <Empty icon="✅" text={t('ad.reports.empty')} />;

  const resolve = async (id, status) => {
    await api(`/api/admin/reports/${id}/resolve`, { method: 'POST', body: { status } });
    toast(status === 'resolved' ? t('ad.toast.resolved') : t('ad.toast.dismissed')); load();
  };

  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>{t('ad.th.report')}</th><th>{t('ad.th.about')}</th><th>{t('ad.th.from')}</th><th>{t('ad.th.status')}</th><th>{t('ad.th.actions')}</th></tr></thead>
        <tbody>
          {data.map(r => (
            <tr key={r.id}>
              <td><b>{r.reason}</b>{r.status === 'open' && r.open_count > 1 && <span className="badge badge-danger" style={{ marginInlineStart: 6 }}>×{r.open_count}</span>}{r.details && <div style={{ fontSize: '.78rem', color: 'var(--muted)' }}>{r.details}</div>}
                <div style={{ fontSize: '.75rem', color: 'var(--muted)' }}>{timeAgo(r.created_at)}</div></td>
              <td>{r.listing_title ? <a href={`#/listing/${r.listing_id}`}>{r.listing_title}</a> : ''} {r.reported_user_name ? `(${r.reported_user_name})` : ''}</td>
              <td>{r.reporter_name}</td>
              <td><StatusPill s={r.status} /></td>
              <td>
                {r.status === 'open' && (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button className="btn btn-primary btn-sm" onClick={() => resolve(r.id, 'resolved')}>{t('ad.resolve')}</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => resolve(r.id, 'dismissed')}>{t('ad.dismiss')}</button>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Listings() {
  const { t } = useLang();
  const [data, setData] = useState(null);
  const [sel, setSel] = useState([]);
  const bulk = async status => {
    await api('/api/admin/listings/bulk-status', { method: 'POST', body: { ids: sel, status } });
    setSel([]); toast(t('ad.toast.status')); load();
  };
  const load = () => api('/api/admin/listings').then(d => setData(d.listings)).catch(() => setData([]));
  useEffect(() => { load(); }, []);
  if (data === null) return <Spinner />;

  const setStatus = async (id, status) => {
    await api(`/api/admin/listings/${id}/status`, { method: 'POST', body: { status } });
    toast(t('ad.toast.status')); load();
  };

  return (
    <div className="table-wrap">
      {sel.length > 0 && (
        <div className="bulk-bar">
          <b>{sel.length}</b>
          <button className="btn btn-primary btn-sm" onClick={() => bulk('active')}>{t('ad.activate')}</button>
          <button className="btn btn-ghost btn-sm" onClick={() => bulk('hidden')}>{t('ad.hide')}</button>
          <button className="btn btn-danger btn-sm" onClick={() => bulk('rejected')}>{t('ad.reject')}</button>
        </div>
      )}
      <table className="table">
        <thead><tr><th></th><th>{t('ad.th.listing')}</th><th>{t('ad.th.price')}</th><th>{t('ad.th.views')}</th><th>{t('ad.th.status')}</th><th>{t('ad.th.actions')}</th></tr></thead>
        <tbody>
          {data.map(l => (
            <tr key={l.id}>
              <td><input type="checkbox" aria-label="select" checked={sel.includes(l.id)} onChange={e => setSel(e.target.checked ? [...sel, l.id] : sel.filter(x => x !== l.id))} /></td>
              <td><a href={`#/listing/${l.id}`}><b>{l.title}</b></a> {l.risky ? <span title={t('ad.riskyTitle')}>⚠️</span> : null}
                <div style={{ fontSize: '.75rem', color: 'var(--muted)' }}>{l.governorate} · {timeAgo(l.created_at)} {l.featured ? '· ⭐' : ''}</div></td>
              <td>{formatPrice(l.price)}</td>
              <td>👁️ {l.views}</td>
              <td><StatusPill s={l.status} /></td>
              <td>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {l.status !== 'active' && <button className="btn btn-primary btn-sm" onClick={() => setStatus(l.id, 'active')}>{t('ad.activate')}</button>}
                  {l.status === 'active' && <button className="btn btn-ghost btn-sm" onClick={() => setStatus(l.id, 'hidden')}>{t('ad.hide')}</button>}
                  {l.status !== 'rejected' && <button className="btn btn-danger btn-sm" onClick={() => setStatus(l.id, 'rejected')}>{t('ad.reject')}</button>}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// Every listing that switched between a real price and a symbolic one waits here for a decision.
function TypeChanges() {
  const { t } = useLang();
  const [rows, setRows] = useState(null);
  const load = () => api('/api/admin/type-changes').then(d => setRows(d.changes)).catch(() => setRows([]));
  useEffect(() => { load(); }, []);
  if (rows === null) return <Spinner />;

  const decide = async (id, approve) => {
    try {
      await api(`/api/admin/listings/${id}/type-decision`, { method: 'POST', body: { approve } });
      toast(t(approve ? 'ad.types.approved' : 'ad.types.refused'));
    } catch (e) { toast(t('ad.types.failed')); }
    load();
  };

  if (!rows.length) return <Empty icon="✅" text={t('ad.types.empty')} />;
  return (
    <>
      <p className="muted" style={{ marginBottom: 10 }}>{t('ad.types.help')}</p>
      {rows.map(r => (
        <div key={r.change_id} className="card" style={{ padding: 12, marginBottom: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline' }}>
            <a href={`#/listing/${r.listing_id}`}><b>{r.title}</b></a>
            <span style={{ whiteSpace: 'nowrap' }}>{formatPrice(r.price)}</span>
          </div>
          <div style={{ fontSize: '.78rem', color: 'var(--muted)', margin: '4px 0 8px' }}>{r.seller?.name || '—'} · {timeAgo(r.created_at)}</div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 10 }}>
            <StatusPill s={r.from || 'sale'} /> <span aria-hidden="true">←</span> <StatusPill s={r.to || 'donate'} />
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => decide(r.listing_id, true)}>{t('ad.types.approve')}</button>
            <button className="btn btn-ghost btn-sm" style={{ flex: 1 }} onClick={() => decide(r.listing_id, false)}>{t('ad.types.refuse')}</button>
          </div>
        </div>
      ))}
    </>
  );
}

function Users() {
  const { t } = useLang();
  const [data, setData] = useState(null);
  const [log, setLog] = useState([]);
  const load = () => {
    api('/api/admin/users').then(d => setData(d.users)).catch(() => setData([]));
    api('/api/admin/audit').then(d => setLog(d.log)).catch(() => setLog([]));
  };
  useEffect(() => { load(); }, []);
  if (data === null) return <Spinner />;
  const suspend = async (u) => {
    const on = !u.suspended;
    const reason = on ? (window.prompt(t('ad.suspendReason')) || '') : '';
    if (on && !window.confirm(t('ad.suspendConfirm'))) return;
    await api(`/api/admin/users/${u.id}/suspend`, { method: 'POST', body: { suspended: on, reason } });
    toast(t('ad.toast.status')); load();
  };
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>{t('ad.th.user')}</th><th>{t('ad.th.phone')}</th><th>{t('ad.th.activeAds')}</th><th>{t('ad.th.deals')}</th><th>{t('ad.th.rating')}</th><th>{t('ad.th.actions')}</th></tr></thead>
        <tbody>
          {data.map(u => (
            <tr key={u.id}>
              <td><div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <b>{u.name}</b> {u.is_admin ? '🛠️' : ''}
                <div style={{ fontSize: '.75rem', color: 'var(--muted)' }}>{u.governorate}</div>
              </div></td>
              <td dir="ltr">{u.phone}</td>
              <td>{u.active_listings}</td>
              <td>{u.deals_completed}</td>
              <td><Stars value={u.rating_avg} count={u.rating_count} /></td>
              <td>{!u.is_admin && <button className={'btn btn-sm ' + (u.suspended ? 'btn-primary' : 'btn-danger')} onClick={() => suspend(u)}><Icon n={u.suspended ? 'check' : 'ban'} size="1em" /> {u.suspended ? t('ad.unsuspend') : t('ad.suspend')}</button>}
                {u.suspended ? <div style={{ fontSize: '.72rem', color: 'var(--muted)' }}>{u.suspend_reason}</div> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3 style={{ marginTop: 24 }}><Icon n="list" /> {t('ad.audit')}</h3>
      <table className="table">
        <tbody>
          {log.length === 0 && <tr><td>{t('common.empty')}</td></tr>}
          {log.map(a => (
            <tr key={a.id}><td>{timeAgo(a.created_at)}</td><td>{a.admin_name}</td><td dir="ltr">{a.action}</td><td>{a.target_type} #{a.target_id}</td><td>{a.detail}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ExportButtons() {
  const { t } = useLang();
  const dl = async (what) => {
    const res = await fetch(`/api/admin/export/${what}.csv`, { headers: { Authorization: `Bearer ${localStorage.getItem('souq_token')}` } });
    if (!res.ok) return toast(t('common.error') || 'error', true);
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a'); a.href = url; a.download = `souq-${what}.csv`; a.click(); URL.revokeObjectURL(url);
  };
  return (
    <div className="card" style={{ marginBottom: 16, padding: 16 }}>
      <h3>{t('ad.export')}</h3>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {['listings', 'users', 'reports'].map(w => <button key={w} className="btn btn-ghost btn-sm" onClick={() => dl(w)}>{t('ad.export.' + w)}</button>)}
      </div>
    </div>
  );
}

function Settings() {
  const { t } = useLang();
  const [storeName, setStoreName] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const [featuredPrice, setFeaturedPrice] = useState('');
  const [donateAge, setDonateAge] = useState('3');
  useEffect(() => {
    api('/api/meta').then(m => {
      setStoreName(m.store_name); setAnnouncement(m.announcement);
      setFeaturedPrice(m.featured_price); setDonateAge(String(m.donate_min_age_days ?? 3));
    });
  }, []);
  const save = async () => {
    await api('/api/admin/settings', { method: 'POST', body: { store_name: storeName, announcement, featured_price: featuredPrice, donate_min_age_days: donateAge } });
    toast(t('ad.toast.saved'));
  };
  const clearDemo = async () => {
    const typed = window.prompt(t('ad.demo.phrase'), '');
    if (typed === null) return;
    if (typed.trim() !== 'امسح البيانات التجريبية') { toast(t('ad.demo.cancel')); return; }
    try {
      const r = await api('/api/admin/demo/clear', { method: 'POST', body: { confirm: typed.trim() } });
      toast(t('ad.demo.done') + (r && r.backup ? ' · ' + r.backup : ''));
    } catch (e) { toast(e.message || 'error'); }
  };
  return (
    <div className="form-card" style={{ margin: 0, maxWidth: '100%' }}>
      <div className="field">
        <label>{t('ad.storeName')}</label>
        <input value={storeName} onChange={e => setStoreName(e.target.value)} />
      </div>
      <div className="field">
        <label>{t('ad.announcement')}</label>
        <input value={announcement} onChange={e => setAnnouncement(e.target.value)} />
      </div>
      <div className="field">
        <label>{t('ad.featPrice')}</label>
        <input type="number" min="0" value={featuredPrice} onChange={e => setFeaturedPrice(e.target.value)} />
      </div>
      <div className="field">
        <label>{t('ad.donateAge')}</label>
        <input type="number" min="0" max="365" value={donateAge} onChange={e => setDonateAge(e.target.value)} />
        <div className="hint">{t('ad.donateAgeHint')}</div>
      </div>
      <button className="btn btn-primary" onClick={save}>{t('ad.save')}</button>
      <hr style={{ margin: '22px 0', border: 0, borderTop: '1px solid var(--line, #e6e0d6)' }} />
      <h3 style={{ marginTop: 0 }}>🧹 {t('ad.demo.title')}</h3>
      <p style={{ fontSize: '.88rem', color: 'var(--muted)', marginTop: 0 }}>{t('ad.demo.desc')}</p>
      <button className="btn" style={{ background: 'var(--danger, #b3261e)', color: '#fff' }} onClick={clearDemo}>{t('ad.demo.btn')}</button>
    </div>
  );
}
