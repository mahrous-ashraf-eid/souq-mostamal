import React, { useContext, useEffect, useState } from 'react';
import { api, timeAgo } from '../api.js';
import { UserCtx } from '../App.jsx';
import { Empty, Spinner, toast, nav } from '../ui.jsx';
import { useLang } from '../i18n.jsx';

const KIND_ICON = { message: '💬', offer: '🤝', deal: '🎉', report: '🚩', moderation: '🛡️', wanted: '🎯', saved_search: '🔎', price_drop: '📉', info: '🔔' };

export default function Notifications() {
  const { user } = useContext(UserCtx);
  const { t } = useLang();
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState('all');

  useEffect(() => { if (user === null) { toast(t('nt.login'), true); nav('/login'); } }, [user]);

  const load = () => api('/api/my/notifications').then(d => {
    setData(d);
    if (d.unread > 0) api('/api/my/notifications/read', { method: 'POST', body: {} }).catch(() => {});
  }).catch(() => setData({ notifications: [], unread: 0 }));

  useEffect(() => { if (user) load(); }, [user]);

  if (user === undefined || user === null || data === null) return <Spinner />;
  const { notifications } = data;
  const FILTERS = [
    ['all', t('nt.f.all')],
    ['messages', t('nt.f.messages'), k => k === 'message'],
    ['offers', t('nt.f.offers'), k => ['offer','deal','wanted'].includes(k)],
    ['alerts', t('nt.f.alerts'), k => ['saved_search','price_drop'].includes(k)],
  ];
  const active = FILTERS.find(f => f[0] === filter);
  const shown = active && active[2] ? notifications.filter(n => active[2](n.kind)) : notifications;

  return (
    <div className="container" style={{ maxWidth: 700 }}>
      <div className="section-title"><h2>{t('nt.title')}</h2></div>
      {notifications.length > 0 && (
        <div style={{ marginBottom: 10, display: "flex", gap: 8, flexWrap: "wrap" }}>
          {FILTERS.map(f => (
            <button key={f[0]} className={'chip' + (filter === f[0] ? ' active' : '')} onClick={() => setFilter(f[0])}>{f[1]}</button>
          ))}
        </div>
      )}
      {notifications.length === 0 ? <Empty icon="🔔" text={t('nt.empty')} /> : shown.length === 0 ? <Empty icon="🔔" text={t('nt.empty')} /> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {shown.map(n => (
            <div key={n.id} className="panel" style={{ padding: '12px 16px', display: 'flex', gap: 12, alignItems: 'flex-start', background: n.read_at ? 'var(--card)' : 'var(--primary-soft)' }}>
              <span style={{ fontSize: '1.4rem' }}>{KIND_ICON[n.kind] || '🔔'}</span>
              <div style={{ flex: 1 }}>
                <b>{n.title}</b>
                {n.body && <div style={{ fontSize: '.88rem', color: 'var(--muted)' }}>{n.body}</div>}
                <div style={{ fontSize: '.75rem', color: 'var(--muted)', marginTop: 3 }}>{timeAgo(n.created_at)}</div>
              </div>
              {n.link && <a className="btn btn-outline btn-sm" href={'#' + n.link}>{t('nt.open')}</a>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
