import React, { useEffect, useState } from 'react';
import { api, timeAgo } from '../api.js';
import { Avatar, Stars, TrustBadge, VerifiedBadge, ListingCard, Spinner, Empty } from '../ui.jsx';
import { useLang } from '../i18n.jsx';

export default function SellerProfile({ id }) {
  const { t } = useLang();
  const [d, setD] = useState(null);
  const [listings, setListings] = useState(null);

  useEffect(() => {
    setD(null); setListings(null);
    api(`/api/users/${id}/ratings`).then(setD).catch(() => setD({ error: true }));
    api(`/api/listings?seller=${id}`).then(r => setListings(r.listings)).catch(() => setListings([]));
  }, [id]);

  if (d === null) return <Spinner />;
  if (d.error || !d.summary) return <div className="container"><Empty icon="😕" text={t('sp.notfound')} /></div>;
  const s = d.summary;

  return (
    <div className="container" style={{ maxWidth: 900 }}>
      <div className="panel" style={{ margin: '20px 0', display: 'flex', gap: 14, alignItems: 'center' }}>
        <Avatar name={s.name} />
        <div>
          <h2 style={{ margin: 0 }}>{s.name} <TrustBadge seller={s} /> <VerifiedBadge seller={s} /></h2>
          <Stars value={s.rating_avg} count={s.rating_count} />
          {s.response_bucket && <div style={{ fontSize: '.82rem', fontWeight: 700, color: s.response_bucket === 'fast' ? 'var(--primary)' : 'var(--muted)' }}>{t('ld.resp.' + s.response_bucket)}</div>}
          {s.activity && s.activity !== 'older' && (
            <div style={{ fontSize: '.82rem', fontWeight: 700, color: s.activity === 'online' ? '#16a34a' : 'var(--muted)' }}>
              {t('ld.act.' + s.activity)}
            </div>
          )}
          <div style={{ fontSize: '.82rem', color: 'var(--muted)' }}>
            📍 {s.governorate || '—'} · {s.deals_completed} {t('sp.deals')} · {s.active_listings} {t('sp.activeAds')} · {t('sp.memberSince', { t: timeAgo(s.member_since) })}
          </div>
        </div>
      </div>

      <div className="section-title"><h2>{t('sp.listings', { n: listings?.length ?? '...' })}</h2></div>
      {listings === null ? <Spinner /> : listings.length === 0 ? <Empty icon="🏷️" text={t('sp.noListings')} /> : (
        <div className="grid">{listings.map(l => <ListingCard key={l.id} l={l} />)}</div>
      )}

      <div className="section-title"><h2>{t('sp.ratings', { n: d.ratings.length })}</h2></div>
      {d.ratings.length === 0 ? <Empty icon="⭐" text={t('sp.noRatings')} /> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {d.ratings.map((r, i) => (
            <div key={i} className="panel">
              <span className="stars">{'★'.repeat(r.stars)}{'☆'.repeat(5 - r.stars)}</span>
              <b> {r.rater_name}</b>
              <span style={{ fontSize: '.78rem', color: 'var(--muted)' }}> · {timeAgo(r.created_at)}</span>
              {r.comment && <p style={{ margin: '6px 0 0' }}>{r.comment}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
