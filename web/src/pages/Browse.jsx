import { Icon } from '../icons.jsx';
import React, { useContext, useEffect, useState } from 'react';
import { api } from '../api.js';
import { MetaCtx, UserCtx } from '../App.jsx';
import { ListingCard, Empty, SkeletonGrid, Spinner, toast, Modal } from '../ui.jsx';
import { useLang, catName, govName, condName } from '../i18n.jsx';

function readQuery() {
  const hash = window.location.hash;
  const i = hash.indexOf('?');
  const params = new URLSearchParams(i >= 0 ? hash.slice(i + 1) : '');
  return Object.fromEntries(params.entries());
}

export default function Browse() {
  const meta = useContext(MetaCtx);
  const { user } = useContext(UserCtx);
  const { lang, t } = useLang();
  const [f, setF] = useState(() => readQuery());
  useEffect(() => { const h = () => setF(readQuery()); window.addEventListener('hashchange', h); return () => window.removeEventListener('hashchange', h); }, []);
  const [data, setData] = useState(null);
  const [allListings, setAllListings] = useState([]);
  const [page, setPage] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const [err, setErr] = useState(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveLabel, setSaveLabel] = useState('');

  const withNear = (filters) => (filters.sort === 'near' && user?.governorate ? { ...filters, near: user.governorate } : filters);
  const load = (filters) => {
    const qs = new URLSearchParams(Object.entries(withNear(filters)).filter(([, v]) => v)).toString();
    setPage(1); setErr(null);
    api(`/api/listings?${qs}`)
      .then(d => { setData(d); setAllListings(d.listings); })
      // A failed request is not an empty result. Before this, a dropped connection printed
      // "no results for these filters" and sent the buyer off to widen a search that never ran.
      .catch((e) => setErr(e));
  };

  const loadMore = () => {
    const next = page + 1;
    const qs = new URLSearchParams(Object.entries(withNear({ ...f, page: next })).filter(([, v]) => v)).toString();
    setLoadingMore(true);
    api(`/api/listings?${qs}`).then(d => {
      setData(d); setPage(next);
      setAllListings(prev => [...prev, ...d.listings]);
    }).catch(() => {}).finally(() => setLoadingMore(false));
  };

  useEffect(() => {
    const on = () => { const q = readQuery(); setF(q); load(q); };
    on();
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  // M62: switching category clears spec filters (they belong to the old category's schema)
  const setCategory = (id) => {
    const base = Object.fromEntries(Object.entries({ ...f, category: id }).filter(([k]) => !k.startsWith('attr_')));
    const qs = new URLSearchParams(Object.entries(base).filter(([, v]) => v)).toString();
    window.location.hash = `#/browse${qs ? '?' + qs : ''}`;
  };

  const [recent, setRecent] = useState(() => { try { return JSON.parse(localStorage.getItem('souq_recent_q') || '[]').slice(0, 5); } catch { return []; } });
  const apply = (patch) => {
    const next = { ...f, ...patch };
    const q = (next.q || '').trim();
    if (q.length >= 2) {
      const r = [q, ...recent.filter(x => x !== q)].slice(0, 5);
      setRecent(r); try { localStorage.setItem('souq_recent_q', JSON.stringify(r)); } catch { /* private mode */ }
    }
    const qs = new URLSearchParams(Object.entries(next).filter(([, v]) => v)).toString();
    window.location.hash = `#/browse${qs ? '?' + qs : ''}`;
  };

  const saveSearch = async () => {
    if (!saveLabel.trim()) return;
    try {
      await api('/api/saved-searches', { method: 'POST', body: { label: saveLabel.trim(), query: f } });
      toast(t('br.toast.saved'));
      setSaveOpen(false); setSaveLabel('');
    } catch (e) {
      if (e.status === 401) { toast(t('br.toast.login'), true); window.location.hash = '#/login'; }
      else toast(t('br.toast.err'), true);
    }
  };

  return (
    <div className="container">
      <div className="cat-row" style={{ paddingTop: 14 }}>
        {[['', t('br.typeAll')], ['sale', t('br.typeSale')], ['rent', t('br.typeRent')], ['donate', t('br.typeDonate')]].map(([v, label]) => (
          <button key={v || 'all'} className={'cat-chip' + ((f.type || '') === v ? ' active' : '')} onClick={() => apply({ type: v })}>{label}</button>
        ))}
      </div>
      <div className="cat-row">
        <button className={'cat-chip' + (!f.category ? ' active' : '')} onClick={() => setCategory('')}>
          <span className="ic">✨</span>{t('home.all')}
        </button>
        {(meta?.categories || []).map(c => (
          <button key={c.id} className={'cat-chip' + (String(c.id) === String(f.category) ? ' active' : '')}
            onClick={() => setCategory(c.id)}>
            <span className="ic">{c.icon}</span>{catName(c, lang)}
          </button>
        ))}
      </div>

      <div className="filters">
        <div className="field">
          <label>{t('br.q')}</label>
          <input value={f.q || ''} onChange={e => setF({ ...f, q: e.target.value })}
            onKeyDown={e => e.key === 'Enter' && apply({})} placeholder={t('br.qPh')} />
          {recent.length > 0 && !f.q && (
            <div className="recent-row">
              <Icon n="clock" size="1em" />
              {recent.map(r => <button key={r} type="button" className="chip" onClick={() => apply({ q: r })}>{r}</button>)}
              <button type="button" className="chip chip-x" aria-label={t('br.clearRecent')} onClick={() => { setRecent([]); localStorage.removeItem('souq_recent_q'); }}><Icon n="x" size="1em" /></button>
            </div>
          )}
        </div>
        <div className="field">
          <label>{t('br.gov')}</label>
          <select value={f.governorate || ''} onChange={e => apply({ governorate: e.target.value })}>
            <option value="">{t('br.allGovs')}</option>
            {(meta?.governorates || []).map(g => <option key={g} value={g}>{govName(g, lang)}</option>)}
          </select>
        </div>
        <div className="field">
          <label>{t('br.city')}</label>
          <input value={f.city || ''} onChange={e => setF({ ...f, city: e.target.value })}
            onKeyDown={e => e.key === 'Enter' && apply({})} onBlur={() => (f.city || '') && apply({})} placeholder={t('br.cityPh')} />
        </div>
        <div className="field">
          <label>{t('br.cond')}</label>
          <select value={f.condition || ''} onChange={e => apply({ condition: e.target.value })}>
            <option value="">{t('br.anyCond')}</option>
            {(meta?.conditions || []).map(c => <option key={c} value={c}>{condName(c, lang)}</option>)}
          </select>
        </div>
        <div className="field">
          <label>{t('br.min')}</label>
          <input type="number" min="0" value={f.min || ''} onChange={e => apply({ min: e.target.value })} placeholder="0" />
        </div>
        <div className="field">
          <label>{t('br.max')}</label>
          <input type="number" min="0" value={f.max || ''} onChange={e => apply({ max: e.target.value })} placeholder={t('br.maxPh')} />
        </div>
        <div className="field">
          <label>{t('br.sort')}</label>
          <select value={f.sort || ''} onChange={e => apply({ sort: e.target.value })}>
            <option value="">{t('br.sort.best')}</option>
            <option value="newest">{t('br.sort.new')}</option>
            <option value="price_asc">{t('br.sort.asc')}</option>
            <option value="price_desc">{t('br.sort.desc')}</option>
            <option value="views">{t('br.sort.views')}</option>
            {user?.governorate && <option value="near">{t('br.sort.near')}</option>}
          </select>
        </div>
        {(() => {
          const cat = (meta?.categories || []).find(c => String(c.id) === String(f.category));
          const specFields = cat ? (meta?.category_attrs?.[cat.slug] || []) : [];
          return specFields.map(fl => fl.type === 'select' ? (
            <div className="field" key={fl.key}>
              <label>{lang === 'ar' ? fl.label : (fl.en || fl.label)}</label>
              <select value={f[`attr_${fl.key}`] || ''} onChange={e => apply({ [`attr_${fl.key}`]: e.target.value })}>
                <option value="">{t('br.anySpec')}</option>
                {fl.options.map(o => <option key={o} value={o}>{o}</option>)}
              </select>
            </div>
          ) : (
            <div className="field" key={fl.key}>
              <label>{lang === 'ar' ? fl.label : (fl.en || fl.label)}</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input type="number" inputMode="numeric" value={f[`attr_${fl.key}_min`] || ''} placeholder={t('br.specFrom')}
                  onChange={e => apply({ [`attr_${fl.key}_min`]: e.target.value })} />
                <input type="number" inputMode="numeric" value={f[`attr_${fl.key}_max`] || ''} placeholder={t('br.specTo')}
                  onChange={e => apply({ [`attr_${fl.key}_max`]: e.target.value })} />
              </div>
            </div>
          ));
        })()}
        <button className={'cat-chip' + (f.verified === '1' ? ' active' : '')} onClick={() => apply({ verified: f.verified === '1' ? '' : '1' })}>{t('br.verifiedOnly')}</button>
        <button className="btn btn-primary" onClick={() => apply({})}>{t('br.apply')}</button>
        {user && <button className="btn btn-ghost" onClick={() => setSaveOpen(true)}>{t('br.save')}</button>}
      </div>

      {err && (
        <div className="panel" role="alert" style={{ margin: '18px 0' }}>
          <b>{t('list.errTitle')}</b>
          <p style={{ margin: '6px 0 12px', color: 'var(--muted)' }}>{t('list.errHint')}</p>
          <button className="btn btn-outline" onClick={() => load(f)}>{t('net.retry')}</button>
        </div>
      )}
      {err && !data ? null : data === null ? <SkeletonGrid n={10} /> : data.listings.length === 0 ? (
        <>
          <Empty icon="🔍" text={t('br.empty')} />
          <div className="no-results-help">
            <button className="btn btn-ghost" onClick={() => { window.location.hash = '#/browse'; }}><Icon n="refresh" /> {t('br.clearAll')}</button>
            <a className="btn btn-primary" href="#/wanted"><Icon n="target" /> {t('br.postWanted')}</a>
            <ul><li>{t('br.tip1')}</li><li>{t('br.tip2')}</li></ul>
          </div>
        </>
      ) : (
        <>
          <p style={{ color: 'var(--muted)', fontSize: '.85rem' }}>{t('br.results', { n: data.count })}</p>
          {data.corrected_q && <p className="search-note" role="status">{t('br.corrected', { q: data.corrected_q })}</p>}
          {data.relaxed && <p className="search-note" role="status">{t('br.relaxed')}</p>}
          <div className="grid">{allListings.map(l => <ListingCard key={l.id} l={l} />)}</div>
          {page < (data.pages || 1) && (
            <div style={{ textAlign: 'center', margin: '18px 0' }}>
              <button className="btn btn-outline" onClick={loadMore} disabled={loadingMore}>
                {loadingMore ? t('common.loading') : t('br.more', { left: data.count - allListings.length })}
              </button>
            </div>
          )}
        </>
      )}

      {saveOpen && (
        <Modal title={t('br.saveTitle')} onClose={() => setSaveOpen(false)}>
          <p style={{ color: 'var(--muted)', fontSize: '.88rem' }}>{t('br.saveBody')}</p>
          <div className="field">
            <label>{t('br.saveLabel')}</label>
            <input value={saveLabel} onChange={e => setSaveLabel(e.target.value)} placeholder={t('br.savePh')} />
          </div>
          <button className="btn btn-primary btn-block" onClick={saveSearch}>{t('br.saveBtn')}</button>
        </Modal>
      )}
    </div>
  );
}
