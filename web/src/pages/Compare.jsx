import React, { useEffect, useState } from 'react';
import { api, formatPrice } from '../api.js';
import { Spinner, Empty, clearCompare, toggleCompare , imgErr} from '../ui.jsx';
import { useLang, govName, condName } from '../i18n.jsx';

export default function Compare() {
  const { t, lang } = useLang();
  const [rows, setRows] = useState(null);
  const ids = (window.location.hash.split('ids=')[1] || '').split('&')[0];
  useEffect(() => {
    if (!ids) { setRows([]); return; }
    api('/api/compare?ids=' + ids).then(d => setRows(d.listings)).catch(() => setRows([]));
  }, [ids]);
  if (rows === null) return <Spinner />;
  if (rows.length < 2) return <Empty icon="⚖️" text={t('cmp.empty')} />;
  const minPrice = Math.min(...rows.map(r => r.price));
  const line = (label, fn) => (
    <tr><th>{label}</th>{rows.map(r => <td key={r.id}>{fn(r)}</td>)}</tr>
  );
  return (
    <div className="container" style={{ maxWidth: 900 }}>
      <div className="section-title"><h2>⚖️ {t('cmp.title')}</h2>
        <button className="btn btn-ghost btn-sm" onClick={() => { clearCompare(); window.location.hash = '#/browse'; }}>{t('cmp.clear')}</button>
      </div>
      <div className="table-wrap">
        <table className="table cmp-table">
          <tbody>
            <tr><th></th>{rows.map(r => (
              <td key={r.id}>
                {r.image && <img src={r.image} alt={r.title} onError={imgErr} style={{ width: '100%', maxWidth: 160, aspectRatio: '4/3', objectFit: 'cover', borderRadius: 10 }} />}
                <div><a href={`#/listing/${r.id}`}><b>{r.title}</b></a></div>
                {/* The flag rides with the title, above the price row: a comparison is where someone decides,
                    and the notice only exists on the detail page you have not opened yet. */}
                {r.risky ? <div style={{ color: 'var(--danger)', fontWeight: 700, fontSize: '.78rem', marginTop: 2 }}>{t('card.risky')}</div> : null}
              </td>))}</tr>
            {line(t('cmp.price'), r => <b style={{ color: r.price === minPrice ? 'var(--primary)' : 'inherit' }}>{formatPrice(r.price)}{r.price === minPrice ? ' ✓' : ''}</b>)}
            {line(t('cmp.cond'), r => condName(r.condition, lang) || '—')}
            {line(t('cmp.loc'), r => govName(r.governorate, lang) + (r.city ? ' · ' + r.city : ''))}
            {line(t('cmp.neg'), r => r.negotiable ? t('cmp.yes') : t('cmp.no'))}
            {line(t('cmp.desc'), r => <small>{r.description}</small>)}
          </tbody>
        </table>
      </div>
    </div>
  );
}
