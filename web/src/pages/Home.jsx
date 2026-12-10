import React, { useContext, useEffect, useState } from 'react';
import { api, formatPrice } from '../api.js';
import { MetaCtx } from '../App.jsx';
import { ListingCard, SkeletonGrid, Spinner , imgErr} from '../ui.jsx';
import { useLang, catName } from '../i18n.jsx';

// M65: dismissible 3-point quick guide for first-time / non-technical visitors
function GuideCard() {
  const { t } = useLang();
  const [hide, setHide] = useState(() => { try { return localStorage.getItem('souq_guide_hide') === '1'; } catch { return false; } });
  if (hide) return null;
  return (
    <div className="guide-card container">
      <button className="guide-x" onClick={() => { try { localStorage.setItem('souq_guide_hide', '1'); } catch {} setHide(true); }} aria-label="✕">✕</button>
      <b>{t('home.guide.title')}</b>
      <div className="guide-steps">
        <span>📸 {t('home.guide.s1')}</span>
        <span>🔍 {t('home.guide.s2')}</span>
        <span>🛡️ {t('home.guide.s3')}</span>
      </div>
    </div>
  );
}

function RecentRail() {
  const [items, setItems] = useState([]);
  const { t } = useLang();
  useEffect(() => {
    try { setItems(JSON.parse(localStorage.getItem('souq_recent') || '[]')); } catch {}
  }, []);
  if (items.length === 0) return null;
  return (
    <>
      <div className="section-title"><h2>{t('home.recent')}</h2></div>
      <div className="cat-row" style={{ paddingTop: 0 }}>
        {items.map(x => (
          <a key={x.id} href={`#/listing/${x.id}`} className="cat-chip" style={{ minWidth: 130, padding: 8 }}>
            {x.image ? <img src={x.image} style={{ width: '100%', height: 64, objectFit: 'cover', borderRadius: 8 }} alt="" onError={imgErr} /> : <span className="ic">🛍️</span>}
            <span style={{ fontSize: '.72rem', fontWeight: 700, textAlign: 'center' }}>{x.title.slice(0, 26)}{x.title.length > 26 ? '…' : ''}</span>
            <span style={{ color: 'var(--primary)', fontWeight: 800, fontSize: '.78rem' }}>{formatPrice(x.price)}</span>
          </a>
        ))}
      </div>
    </>
  );
}

export default function Home() {
  const meta = useContext(MetaCtx);
  const [q, setQ] = useState('');
  const [featured, setFeatured] = useState(null);
  const [latest, setLatest] = useState(null);
  const { t, lang } = useLang();

  const [listErr, setListErr] = useState(null);
  // Same rule as Browse: a request that fails leaves the shelf empty for a reason the visitor can
  // act on, instead of telling them the marketplace has nothing in it.
  const loadLists = () => {
    setListErr(null);
    api('/api/listings?featured=1').then(d => setFeatured(d.listings)).catch((e) => setListErr(e));
    api('/api/listings?sort=newest').then(d => setLatest(d.listings.slice(0, 12))).catch((e) => setListErr(e));
  };
  useEffect(loadLists, []);

  const [sug, setSug] = useState(null);
  const [trending, setTrending] = useState([]);
  useEffect(() => {
    api('/api/search/trending').then(d => setTrending(d.trending || [])).catch(() => {});
  }, []);
  const [drops, setDrops] = useState([]);
  useEffect(() => {
    api('/api/listings/price-drops').then(d => setDrops(d.listings || [])).catch(() => {});
  }, []);
  const [rentals, setRentals] = useState([]);
  const [donations, setDonations] = useState([]);
  useEffect(() => {
    api('/api/listings?type=rent').then(d => setRentals(d.listings || [])).catch(() => {});
    api('/api/listings?type=donate').then(d => setDonations(d.listings || [])).catch(() => {});
  }, []);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setSug(null); return; }
    const timer = setTimeout(() => {
      api(`/api/search/suggest?q=${encodeURIComponent(term)}`)
        .then(d => setSug(d.suggestions)).catch(() => setSug(null));
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);

  const search = (e) => {
    e.preventDefault();
    setSug(null);
    window.location.hash = q.trim() ? `#/browse?q=${encodeURIComponent(q.trim())}` : '#/browse';
  };

  return (
    <div>
      <section className="hero">
        <div className="container">
          <h1>{t('home.hero.h1')}</h1>
          <p>{t('home.hero.p')}</p>
          <div className="searchwrap">
            <form className="searchbar" onSubmit={search}>
              <input value={q} onChange={e => setQ(e.target.value)} onBlur={() => setTimeout(() => setSug(null), 150)}
                onFocus={() => q.trim().length >= 2 && setSug(sug)} placeholder={t('home.search.ph')} />
              <button type="submit">{t('home.search.btn')}</button>
            </form>
            {sug && sug.length > 0 && (
              <div className="suggest">
                {sug.map(x => (
                  <a key={x.id} href={`#/listing/${x.id}`} onClick={() => setSug(null)}>
                    <span>🔍 {x.title}</span><span className="p">{formatPrice(x.price)}</span>
                  </a>
                ))}
              </div>
            )}
          </div>
          {trending.length > 0 && (
            <div className="trend-row">
              <span className="trend-label">🔥 {t('home.trending')}</span>
              {trending.map(x => (
                <a key={x.q} className="trend-chip" href={`#/browse?q=${encodeURIComponent(x.q)}`}>{x.q}</a>
              ))}
            </div>
          )}
          <div className="hero-quick">
            {(meta?.categories || []).slice(0, 5).map(c => (
              <a key={c.id} href={`#/browse?category=${c.id}`}>{c.icon} {catName(c, lang)}</a>
            ))}
          </div>
        </div>
      </section>

      <GuideCard />

      <div className="container">
        {drops.length > 0 && (
          <>
            <div className="section-title"><h2>📉 {t('home.drops')}</h2><a href="#/browse?drops=1" style={{ fontSize: '.85rem', fontWeight: 700 }}>{t('home.dropsAll')}</a></div>
            <div className="grid" style={{ marginBottom: 10 }}>
              {drops.slice(0, 4).map(l => <ListingCard key={l.id} l={l} />)}
            </div>
          </>
        )}
        {donations.length > 0 && (
          <section>
            <div className="section-title"><h2>{t('don.explainTitle')}</h2><a href="#/browse?type=donate" style={{ fontSize: '.85rem', fontWeight: 700 }}>{t('home.all')} ←</a></div>
            <p className="don-lead">{t('don.explain')}</p>
            <div className="grid">{donations.slice(0, 4).map(l => <ListingCard key={l.id} l={l} />)}</div>
          </section>
        )}
        {rentals.length > 0 && (
          <>
            <div className="section-title"><h2>🔄 {t('home.rentals')}</h2><a href="#/browse?type=rent" style={{ fontSize: '.85rem', fontWeight: 700 }}>{t('home.dropsAll')}</a></div>
            <div className="grid" style={{ marginBottom: 10 }}>
              {rentals.slice(0, 4).map(l => <ListingCard key={l.id} l={l} />)}
            </div>
          </>
        )}
        <div className="cat-row">
          <a className="cat-chip" href="#/browse"><span className="ic">✨</span>{t('home.all')}</a>
          {(meta?.categories || []).map(c => (
            <a key={c.id} className="cat-chip" href={`#/browse?category=${c.id}`}>
              <span className="ic">{c.icon}</span>{catName(c, lang)}
            </a>
          ))}
        </div>

        {listErr && (
          <div className="panel" role="alert" style={{ margin: '18px 0' }}>
            <b>{t('list.errTitle')}</b>
            <p style={{ margin: '6px 0 12px', color: 'var(--muted)' }}>{t('list.errHint')}</p>
            <button className="btn btn-outline" onClick={loadLists}>{t('net.retry')}</button>
          </div>
        )}
        <div className="section-title">
          <h2>{t('home.featured')}</h2>
          <a href="#/browse">{t('home.seeAll')}</a>
        </div>
        {featured === null ? (listErr ? null : <SkeletonGrid n={4} />) : (
          <div className="grid">{featured.slice(0, 4).map(l => <ListingCard key={l.id} l={l} />)}</div>
        )}

        <div className="section-title">
          <h2>{t('home.latest')}</h2>
          <a href="#/browse">{t('home.seeAll')}</a>
        </div>
        {latest === null ? (listErr ? null : <SkeletonGrid n={8} />) : (
          <div className="grid">{latest.map(l => <ListingCard key={l.id} l={l} />)}</div>
        )}

        <RecentRail />

        <div className="panel" style={{ margin: '30px 0', textAlign: 'center', background: 'var(--primary-soft)' }}>
          <h2 style={{ marginTop: 0 }}>{t('home.cta.h')}</h2>
          <p>{t('home.cta.p')}</p>
          <a href="#/post" className="btn btn-primary" style={{ color: '#fff' }}>{t('home.cta.btn')}</a>
        </div>
      </div>
    </div>
  );
}
