import React, { useEffect, useState } from 'react';
import { api, formatPrice } from '../api.js';
import { Spinner } from '../ui.jsx';
import { useLang } from '../i18n.jsx';

export default function Prices() {
  const { t } = useLang();
  const [guide, setGuide] = useState(null);
  useEffect(() => { api('/api/meta/price-guide').then(d => setGuide(d.guide)).catch(() => setGuide([])); }, []);
  if (guide === null) return <Spinner />;
  const withData = guide.filter(g => g.count > 0);
  const maxAvg = Math.max(1, ...withData.map(g => g.avg || 0));
  return (
    <div className="container" style={{ maxWidth: 760 }}>
      <div className="section-title"><h2>{t('pg.title')}</h2></div>
      <p style={{ color: 'var(--muted)', fontSize: '.88rem', marginTop: -8 }}>{t('pg.sub')}</p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {withData.map(g => (
          <a key={g.category_id} href={`#/browse?category=${g.category_id}`} className="panel" style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '14px 16px', textDecoration: 'none', color: 'inherit' }}>
            <span style={{ fontSize: '1.8rem' }}>{g.icon}</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                <b>{g.name_ar}</b>
                <b style={{ color: 'var(--primary)', whiteSpace: 'nowrap' }}>{formatPrice(g.avg)}</b>
              </div>
              <div style={{ height: 6, background: 'var(--primary-soft)', borderRadius: 999, marginTop: 6, overflow: 'hidden' }}>
                <div style={{ height: '100%', width: Math.max(4, Math.round((g.avg / maxAvg) * 100)) + '%', background: 'var(--primary)', borderRadius: 999 }} />
              </div>
              <div style={{ fontSize: '.75rem', color: 'var(--muted)', marginTop: 4 }}>
                {t('pg.range', { min: formatPrice(g.min), max: formatPrice(g.max), count: g.count })}
              </div>
            </div>
          </a>
        ))}
      </div>
      <div className="panel" style={{ marginTop: 16, padding: '12px 16px', fontSize: '.8rem', color: 'var(--muted)' }}>
        {t('pg.demo')}
      </div>
    </div>
  );
}
