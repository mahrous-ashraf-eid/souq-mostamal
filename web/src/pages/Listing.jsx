import React, { useContext, useEffect, useState } from 'react';
import { api, formatPrice, timeAgo } from '../api.js';
import { n as fmtNum } from '../format.js';
import { UserCtx, MetaCtx } from '../App.jsx';
import { ListingCard, Stars, TrustBadge, VerifiedBadge, Avatar, Spinner, Modal, toast, nav , imgErr} from '../ui.jsx';
import { useLang, catName, govName, condName, REPORT_REASONS_AR, REPORT_REASONS_EN } from '../i18n.jsx';

export default function Listing({ id }) {
  const { user } = useContext(UserCtx);
  const meta = useContext(MetaCtx);
  const { t, lang } = useLang();
  const REPORT_REASONS = lang === 'en' ? REPORT_REASONS_EN : REPORT_REASONS_AR;
  const [d, setD] = useState(null);
  const [rentN, setRentN] = useState('');
  const [rrRate, setRrRate] = useState('');
  const [rrNote, setRrNote] = useState('');
  const [rrDate, setRrDate] = useState('');
  const [rrN, setRrN] = useState('');
  const [rrBusy, setRrBusy] = useState(false);
  const [rrSent, setRrSent] = useState(false);
  const [img, setImg] = useState(0);
  const [zoom, setZoom] = useState(false);
  useEffect(() => { if (!zoom) return; const onKey = e => { if (e.key === 'Escape') setZoom(false); }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [zoom]);
  const [offerOpen, setOfferOpen] = useState(false);
  const [offerAmt, setOfferAmt] = useState('');
  const [offerNote, setOfferNote] = useState('');
  const [reportOpen, setReportOpen] = useState(false);
  const [reason, setReason] = useState(REPORT_REASONS[0]);
  const [details, setDetails] = useState('');
  const [rateOpen, setRateOpen] = useState(false);
  const [stars, setStars] = useState(5);
  const [rateComment, setRateComment] = useState('');

  // A failed request is not a missing listing: offline, or the server is down, and the page must say
  // so and offer a retry instead of telling the person their ad was deleted.
  const load = () => api(`/api/listings/${id}`).then(setD).catch((e) => setD({ error: true, offline: !e || e.offline || e.status >= 500 }));
  useEffect(() => { setD(null); setImg(0); load(); }, [id]);

  // recently viewed rail (local only, no account needed)
  useEffect(() => {
    if (!d || d.error) return;
    try {
      const key = 'souq_recent';
      const list = JSON.parse(localStorage.getItem(key) || '[]').filter(x => x.id !== d.id);
      list.unshift({ id: d.id, title: d.title, price: d.price, image: d.images?.[0] || null });
      localStorage.setItem(key, JSON.stringify(list.slice(0, 8)));
    } catch {}
  }, [d?.id]);

  if (d === null) return <Spinner />;
  if (d.error && d.offline) return (
    <div className="container"><div className="empty" role="alert">
      <div className="big">📶</div><p>{t('net.offlineRetry')}</p>
      <button className="btn btn-primary" onClick={() => { setD(null); load(); }}>{t('net.retry')}</button>
    </div></div>
  );
  if (d.error) return <div className="container"><div className="empty"><div className="big">😕</div><p>{t('ld.notfound')}</p></div></div>;

  const mine = user && user.id === d.seller?.id;

  const needLogin = () => { toast(t('ld.needLogin'), true); nav('/login'); };

  const startChat = async () => {
    if (!user) return needLogin();
    try {
      const r = await api(`/api/listings/${d.id}/chat`, { method: 'POST' });
      nav(`/chat/${r.conversation_id}`);
    } catch (e) {
      // the ad was deleted while this page was open: say it in Arabic and stop pretending
      if (e?.status === 404) { toast(t('ld.gone'), true); nav('/browse'); return; }
      toast(e.data?.error || t('ld.err'), true);
    }
  };

  const sendOffer = async () => {
    try {
      await api(`/api/listings/${d.id}/offers`, { method: 'POST', body: { amount: Number(offerAmt), note: offerNote } });
      toast(t('ld.offer.sent'));
      setOfferOpen(false); setOfferAmt(''); setOfferNote('');
    } catch (e) {
      if (e.data?.error === 'you already have a pending offer') return toast(t('ld.offer.dup'), true);
      if (e.data?.error === 'listing not active') return toast(t('ld.offer.gone'), true);
      toast(t('ld.err'), true);
    }
  };

  const sendReport = async () => {
    try {
      await api('/api/reports', { method: 'POST', body: { listing_id: d.id, reported_user_id: d.seller.id, reason, details } });
      toast(t('ld.report.sent'));
      setReportOpen(false);
    } catch (e) {
      if (e.status === 401) return needLogin();
      // Say which wall was hit. A generic «حصل خطأ» leaves the person pressing send again on a case
      // the team already has, or on an ad that no longer exists.
      if (e.status === 404) { toast(t('ld.report.gone'), true); setReportOpen(false); return; }
      if (e.status === 409) { toast(t('ld.report.dup'), true); setReportOpen(false); return; }
      if (e.status === 429) { toast(t('ld.report.many'), true); setReportOpen(false); return; }
      toast(t('ld.err'), true);
    }
  };

  const sendRating = async () => {
    try {
      await api('/api/ratings', { method: 'POST', body: { ratee_id: d.seller.id, listing_id: d.id, stars, comment: rateComment } });
      toast(t('ld.rate.thanks'));
      setRateOpen(false); load();
    } catch (e) {
      if (e.status === 409) return toast(t('ld.rate.dup'), true);
      if (e.status === 403) return toast(t('ld.rate.noDeal'), true);
      toast(t('ld.err'), true);
    }
  };

  const markSold = async () => {
    try {
      const r = await api(`/api/listings/${d.id}/sold`, { method: 'POST', body: { expected_cycle: d.sale_cycle ?? null } });
      if (r?.already) { toast(t('my.alreadySold'), true); load(); return; }
      toast(t('ld.sold.done')); load();
    }
    catch (e) {
      if (e.status === 409) { toast(t('my.stale'), true); load(); return; }
      toast(t('ld.err'), true);
    }
  };
  const feature = async () => {
    try { await api(`/api/listings/${d.id}/feature`, { method: 'POST' }); toast(t('ld.feature.done')); load(); }
    catch { toast(t('ld.err'), true); }
  };

  const pi = d.price_index;

  return (
    <div className="container">
      <div className="detail">
        <div>
          <div className="gallery">
            {d.images.length > 0 ? (
              <>
                <img className="main" src={d.images[img]} alt={d.title} style={{ cursor: 'zoom-in' }} onClick={() => setZoom(true)} onError={imgErr} />
                {d.images.length > 1 && (
                  <div className="thumbs">
                    {d.images.map((src, i) => (
                      <img key={i} src={src} className={i === img ? 'active' : ''} onClick={() => setImg(i)} alt="" onError={imgErr} />
                    ))}
                  </div>
                )}
              </>
            ) : <div className="main" style={{ display: 'grid', placeItems: 'center', color: 'var(--muted)' }}>بدون صور</div>}
          </div>
          <div className="panel" style={{ marginTop: 14 }}>
            <h3 style={{ marginTop: 0 }}>{t('ld.desc')}</h3>
            <p style={{ whiteSpace: 'pre-wrap' }}>{d.description || t('ld.noDesc')}</p>
          </div>
          {(() => {
            const specFields = meta?.category_attrs?.[d.category?.slug] || [];
            const rows = specFields.filter(fl => d.attrs && d.attrs[fl.key] !== undefined);
            if (!rows.length) return null;
            return (
              <div className="panel" style={{ marginTop: 14 }}>
                <h3 style={{ marginTop: 0 }}>{t('ld.specs')}</h3>
                <table className="spec-table"><tbody>
                  {rows.map(fl => (
                    <tr key={fl.key}>
                      <td>{lang === 'ar' ? fl.label : (fl.en || fl.label)}</td>
                      <td><b>{fl.type === 'number' ? fmtNum(d.attrs[fl.key], lang) : String(d.attrs[fl.key])}</b></td>
                    </tr>
                  ))}
                </tbody></table>
              </div>
            );
          })()}
        </div>

        <div>
          <div className="panel">
            <div className="card-meta" style={{ marginBottom: 6 }}>
              <span>{d.category?.icon} {d.category ? catName(d.category, lang) : ''}</span>
              <span>📍 {govName(d.governorate, lang)}{d.city ? ` — ${d.city}` : ''}</span>
              <span>🕐 {timeAgo(d.created_at)}</span>
              <span>👁️ {d.views} {t('ld.views')}</span>
            </div>
            <h2 style={{ margin: '4px 0 10px' }}>{d.title}</h2>
            <div className="price-row">
              <span className="price-big">{formatPrice(d.price)}{d.listing_type === 'rent' ? <small style={{ fontSize: '.9rem', color: 'var(--muted)' }}> /{t('rent.per.' + (d.rent_period || 'day'))}</small> : null}</span>
              {d.listing_type === 'rent' && <span className="badge" style={{ background: '#475569', color: '#fff' }}>{t('rent.badge')}</span>}
              {d.listing_type === 'donate' && <span className="badge badge-donate">{t('don.badge')}</span>}
              {d.negotiable === true || d.negotiable === 1 ? <span className="badge badge-muted">{t('ld.negotiable')}</span> : null}
              {d.status === 'sold' && <span className="status-pill status-sold">{t('ld.sold')}</span>}
              {d.status === 'rented' && <span className="status-pill status-sold">{t('rent.rented')}</span>}
            </div>
            {d.listing_type === 'donate' && (
              <div className="panel don-panel"><b>{t('don.explainTitle')}</b><div>{t('don.explain')}</div></div>
            )}
            {d.listing_type === 'rent' && (
              <div className="panel" style={{ marginTop: 10, padding: '12px 14px', borderColor: '#0e7490' }}>
                <b style={{ fontSize: '.92rem' }}>🔄 {t('rent.terms')}</b>
                <div style={{ fontSize: '.85rem', marginTop: 6, display: 'grid', gap: 4 }}>
                  <span>• {t('rent.rateLine', { rate: formatPrice(d.price), per: t('rent.per.' + (d.rent_period || 'day')) })}</span>
                  {(d.rent_min || d.rent_max) && <span>• {t('rent.durationLine', { min: d.rent_min || 1, max: d.rent_max || '∞', unit: t('rent.unit.' + (d.rent_period || 'day')) })}</span>}
                  {d.rent_deposit ? <span>• {t('rent.depositLine', { dep: formatPrice(d.rent_deposit) })}</span> : null}
                </div>
                <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <label style={{ fontSize: '.82rem', color: 'var(--muted)', margin: 0 }}>{t('rent.estimate')}</label>
                  <input type="number" min={d.rent_min || 1} max={d.rent_max || undefined} value={rentN} onChange={e => setRentN(e.target.value)} style={{ width: 80, padding: '6px 10px' }} />
                  <span style={{ fontSize: '.82rem' }}>{t('rent.unit.' + (d.rent_period || 'day'))}</span>
                  {Number(rentN) > 0 && <b style={{ color: 'var(--primary)' }}>≈ {formatPrice(Number(rentN) * d.price)}</b>}
                </div>
                <small style={{ color: 'var(--muted)', display: 'block', marginTop: 6 }}>{t('rent.honest')}</small>
              </div>
            )}
            {d.listing_type === 'rent' && d.status === 'active' && !mine && (
              <div className="panel" style={{ marginTop: 10, padding: '12px 14px' }}>
                <b style={{ fontSize: '.92rem' }}>📅 {t('rr.request')}</b>
                <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <input type="date" value={rrDate} onChange={e => setRrDate(e.target.value)} style={{ padding: '8px 10px' }} />
                  <input type="number" min={d.rent_min || 1} max={d.rent_max || undefined} value={rrN} onChange={e => setRrN(e.target.value)} placeholder={t('rent.unit.' + (d.rent_period || 'day'))} style={{ width: 90, padding: '8px 10px' }} />
                  <span style={{ fontSize: '.85rem' }}>{t('rent.unit.' + (d.rent_period || 'day'))}</span>
                  {Number(rrN) > 0 && <b style={{ color: 'var(--primary)' }}>≈ {formatPrice(Number(rrN) * (Number(rrRate) > 0 ? Number(rrRate) : d.price))}</b>}
                </div>
                <div style={{ marginTop: 8, display: 'grid', gap: 6 }}>
                  <label style={{ fontSize: '.82rem', color: 'var(--muted)', margin: 0 }}>{t('rr.proposed')}</label>
                  <input type="number" min="1" max={d.price} value={rrRate} onChange={e => setRrRate(e.target.value)} placeholder={String(d.price)} style={{ padding: '8px 10px', maxWidth: 180 }} />
                  <input value={rrNote} maxLength={300} onChange={e => setRrNote(e.target.value)} placeholder={t('rr.noteLbl')} style={{ padding: '8px 10px' }} />
                </div>
                <button className="btn btn-primary btn-sm" style={{ marginTop: 10 }} disabled={rrBusy || !rrDate || !(Number(rrN) > 0)}
                  onClick={async () => {
                    if (!user) return needLogin();
                    setRrBusy(true);
                    try {
                      await api(`/api/listings/${d.id}/rent-requests`, { method: 'POST', body: { start_date: rrDate, periods: Number(rrN), proposed_rate: rrRate === '' ? undefined : Number(rrRate), note: rrNote || undefined } });
                      setRrSent(true); toast(t('rr.sent'));
                    } catch (e) { toast(t('rr.err'), true); }
                    finally { setRrBusy(false); }
                  }}>{rrSent ? '✓ ' + t('rr.sentShort') : t('rr.send')}</button>
                <small style={{ color: 'var(--muted)', display: 'block', marginTop: 6 }}>{t('rr.note')}</small>
              </div>
            )}
            {pi && (
              <div style={{ marginTop: 8 }}>
                <span className={`badge badge-${pi.tone}`}>{t('ld.priceIndex')} {t(`ld.pi.${pi.tone}`)}</span>
                <small style={{ color: 'var(--muted)', display: 'block', marginTop: 4 }}>
                  {t('ld.piAvg', { cat: d.category ? catName(d.category, lang) : '', avg: formatPrice(pi.avg) })}
                </small>
              </div>
            )}
            {d.risky && (
              <div style={{ marginTop: 10, background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 10, padding: '8px 12px', fontSize: '.85rem' }}>
                ⚠️ <b>{lang === 'en' ? 'Careful:' : 'انتبه:'}</b> {t('ld.scam')}
              </div>
            )}
            <div className="card-meta" style={{ marginTop: 8 }}><span>🏷️ {t('post.condition')}: {condName(d.condition, lang)}</span></div>
            <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <a className="btn btn-ghost btn-sm" target="_blank" rel="noreferrer"
                href={`https://wa.me/?text=${encodeURIComponent(t('ld.shareText', { title: d.title, price: formatPrice(d.price) }) + ' ' + window.location.href)}`}>
                {t('ld.share')}
              </a>
              <a className="btn btn-ghost btn-sm" target="_blank" rel="noreferrer"
                href={`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(window.location.href)}`}>
                {t('ld.shareFb')}
              </a>
              <button className="btn btn-ghost btn-sm" onClick={async () => {
                const url = window.location.href;
                try { await navigator.clipboard.writeText(url); }
                catch {
                  const ta = document.createElement('textarea');
                  ta.value = url; document.body.appendChild(ta); ta.select();
                  document.execCommand('copy'); ta.remove();
                }
                toast(t('ld.copied'));
              }}>{t('ld.copyLink')}</button>
            </div>

            {d.status === 'active' && !mine && (
              <div className="action-row">
                <button className="btn btn-primary" onClick={startChat}>{t('ld.chat')}</button>
                {d.listing_type === 'sale' && <button className="btn btn-accent" onClick={() => user ? setOfferOpen(true) : needLogin()}>{t('ld.makeOffer')}</button>}
              </div>
            )}
            {mine && (
              <div className="action-row">
                {d.status === 'active' && <button className="btn btn-primary" onClick={markSold}>{t('ld.markSold')}</button>}
                <a className="btn btn-outline" href={`#/post/${d.id}`}>{t('ld.edit')}</a>
                {d.status === 'active' && !d.featured && d.listing_type !== 'donate' && <button className="btn btn-accent" onClick={feature}>{t('ld.feature')} <span className="demo-tag">{t('ld.demo')}</span></button>}
              </div>
            )}
            {!mine && user && d.can_rate && (
              <button className="btn btn-ghost btn-sm" style={{ marginTop: 8 }} onClick={() => setRateOpen(true)}>{t('ld.rate')}</button>
            )}
          </div>

          {d.seller && (
            <div className="panel" style={{ marginTop: 14 }}>
              <div className="seller-card">
                <Avatar name={d.seller.name} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 800 }}>
                    <a href={`#/seller/${d.seller.id}`}>{d.seller.name}</a> <TrustBadge seller={d.seller} /> <VerifiedBadge seller={d.seller} />
                  </div>
                  <Stars value={d.seller.rating_avg} count={d.seller.rating_count} />
                  {d.seller.response_bucket && (
                    <div style={{ fontSize: '.78rem', color: d.seller.response_bucket === 'fast' ? 'var(--primary)' : 'var(--muted)', fontWeight: 700, marginTop: 2 }}>
                      {t('ld.resp.' + d.seller.response_bucket)}
                    </div>
                  )}
                  <div style={{ fontSize: '.78rem', color: 'var(--muted)' }}>
                    {d.seller.deals_completed} {t('ld.deals')} · {t('ld.member')} {timeAgo(d.seller.member_since)} · {d.seller.active_listings} {t('ld.activeAds')}
                  </div>
                  {d.seller.activity && d.seller.activity !== 'older' && (
                    <div style={{ fontSize: '.78rem', fontWeight: 700, marginTop: 2, color: d.seller.activity === 'online' ? '#16a34a' : 'var(--muted)' }}>
                      {t('ld.act.' + d.seller.activity)}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          <div className="panel" style={{ marginTop: 14, fontSize: '.85rem' }}>
            <b>{t('ld.safety')}</b>{' '}
            <a href="#/safety">{t('ld.safetyLink')}</a>
            <div style={{ marginTop: 8 }}>
              <button className="btn btn-danger btn-sm" onClick={() => user ? setReportOpen(true) : needLogin()}>{t('ld.report')}</button>
            </div>
          </div>
        </div>
      </div>

      {d.similar?.length > 0 && (
        <>
          <div className="section-title"><h2>{t('ld.similar')}</h2></div>
          <div className="grid">{d.similar.map(l => <ListingCard key={l.id} l={l} />)}</div>
        </>
      )}

      {offerOpen && (
        <Modal title={t('ld.offer.title')} onClose={() => setOfferOpen(false)}>
          <p style={{ color: 'var(--muted)', fontSize: '.88rem' }}>{t('ld.offer.adPrice')} <b>{formatPrice(d.price)}</b></p>
          <div className="field">
            <label>{t('ld.offer.yours')}</label>
            <input type="number" min="1" value={offerAmt} onChange={e => setOfferAmt(e.target.value)} placeholder={t('ld.offer.ph')} />
          </div>
          <div className="field">
            <label>{t('ld.offer.note')}</label>
            <input value={offerNote} onChange={e => setOfferNote(e.target.value)} placeholder={t('ld.offer.notePh')} />
          </div>
          <button className="btn btn-primary btn-block" disabled={!offerAmt || Number(offerAmt) <= 0} onClick={sendOffer}>{t('ld.offer.send')}</button>
        </Modal>
      )}

      {reportOpen && (
        <Modal title={t('ld.report')} onClose={() => setReportOpen(false)}>
          <div className="field">
            <label>{t('ld.report.reason')}</label>
            <select value={reason} onChange={e => setReason(e.target.value)}>
              {REPORT_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
          <div className="field">
            <label>{t('ld.report.details')}</label>
            <textarea rows="3" value={details} onChange={e => setDetails(e.target.value)} />
          </div>
          <button className="btn btn-danger btn-block" onClick={sendReport}>{t('ld.report.send')}</button>
        </Modal>
      )}

      {rateOpen && (
        <Modal title={t('ld.rate.title')} onClose={() => setRateOpen(false)}>
          <div className="field">
            <label>{t('ld.rate.yours')}</label>
            <div style={{ fontSize: '1.8rem', cursor: 'pointer', direction: 'ltr', textAlign: 'center' }}>
              {[1, 2, 3, 4, 5].map(s => (
                <span key={s} onClick={() => setStars(s)} style={{ color: s <= stars ? 'var(--accent)' : '#d1d5db' }}>★</span>
              ))}
            </div>
          </div>
          <div className="field">
            <label>{t('ld.rate.comment')}</label>
            <textarea rows="2" value={rateComment} onChange={e => setRateComment(e.target.value)} />
          </div>
          <button className="btn btn-primary btn-block" onClick={sendRating}>{t('ld.rate.save')}</button>
        </Modal>
      )}
      {zoom && d.images.length > 0 && (
        <div className="lightbox" onClick={() => setZoom(false)}>
          <button className="lb-close" onClick={() => setZoom(false)} aria-label="إغلاق">✕</button>
          {d.images.length > 1 && (
            <button className="lb-nav lb-prev" onClick={(e) => { e.stopPropagation(); setImg((img - 1 + d.images.length) % d.images.length); }} aria-label="السابق">‹</button>
          )}
          <img src={d.images[img]} alt={d.title} onClick={(e) => e.stopPropagation()} onError={imgErr} />
          {d.images.length > 1 && (
            <button className="lb-nav lb-next" onClick={(e) => { e.stopPropagation(); setImg((img + 1) % d.images.length); }} aria-label="التالي">›</button>
          )}
          <div className="lb-count">{img + 1} / {d.images.length}</div>
        </div>
      )}
    </div>
  );
}
