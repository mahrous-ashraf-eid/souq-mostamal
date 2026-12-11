import React from 'react';
import { useLang } from '../i18n.jsx';

const TIPS = [
  ['📍', 'sf.t1t', 'sf.t1b'],
  ['🔍', 'sf.t2t', 'sf.t2b'],
  ['💵', 'sf.t3t', 'sf.t3b'],
  ['🚩', 'sf.t4t', 'sf.t4b'],
  ['🛡️', 'sf.t5t', 'sf.t5b'],
  ['📊', 'sf.t6t', 'sf.t6b'],
  ['🤝', 'sf.t7t', 'sf.t7b'],
];

export default function Safety() {
  const { t } = useLang();
  return (
    <div className="container" style={{ maxWidth: 720 }}>
      <div className="section-title"><h2>{t('sf.title')}</h2></div>
      <p style={{ color: 'var(--muted)' }}>{t('sf.intro')}</p>
      <ul className="safety-list">
        {TIPS.map(([ic, title, body]) => (
          <li key={title}>
            <span className="ic">{ic}</span>
            <div><b>{t(title)}</b><div style={{ fontSize: '.9rem', color: 'var(--muted)' }}>{t(body)}</div></div>
          </li>
        ))}
      </ul>
      <div className="panel" style={{ background: 'var(--primary-soft)', marginTop: 18 }}>{t('sf.report')}</div>
      <p style={{ marginTop: 14, fontSize: '.85rem' }}>
        <a href="/notices" target="_blank" rel="noreferrer" style={{ color: 'var(--muted)' }}>{t('sf.notices')}</a>
      </p>
    </div>
  );
}
