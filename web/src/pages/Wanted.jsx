import React, { useContext, useEffect, useState } from 'react';
import { api, formatPrice, timeAgo } from '../api.js';
import { MetaCtx, UserCtx } from '../App.jsx';
import { Empty, Spinner, Modal, toast, nav , imgErr} from '../ui.jsx';
import { useLang, catName, govName } from '../i18n.jsx';

// اطلبها — reverse marketplace: buyers post what they're looking for, sellers offer their listings.
export default function Wanted() {
  const meta = useContext(MetaCtx);
  const { user } = useContext(UserCtx);
  const { lang, t } = useLang();
  const [posts, setPosts] = useState(null);
  const [postOpen, setPostOpen] = useState(false);
  const [offerFor, setOfferFor] = useState(null);
  const [myListings, setMyListings] = useState(null);
  const [form, setForm] = useState({ title: '', category_id: '', max_budget: '', governorate: '', description: '' });

  const load = () => api('/api/wanted').then(d => setPosts(d.posts)).catch(() => setPosts([]));
  useEffect(() => { load(); }, []);

  const needLogin = () => { toast(t('wn.toast.login'), true); nav('/login'); };

  const submit = async () => {
    try {
      await api('/api/wanted', { method: 'POST', body: { ...form, max_budget: Number(form.max_budget) || 0 } });
      toast(t('wn.toast.posted'));
      setPostOpen(false);
      setForm({ title: '', category_id: '', max_budget: '', governorate: '', description: '' });
      load();
    } catch { toast(t('wn.toast.check'), true); }
  };

  const openOffer = async (post) => {
    if (!user) return needLogin();
    if (user.id === post.user_id) return toast(t('wn.ownPost'), true);
    setOfferFor(post);
    setMyListings(null);
    const d = await api('/api/my/listings');
    setMyListings(d.listings.filter(l => l.status === 'active'));
  };

  const sendOffer = async (listingId) => {
    try {
      await api(`/api/wanted/${offerFor.id}/offer`, { method: 'POST', body: { listing_id: listingId } });
      toast(t('wn.toast.sent'));
      setOfferFor(null);
    } catch (e) { toast(e.data?.error || t('wn.toast.err'), true); }
  };

  return (
    <div className="container" style={{ maxWidth: 820 }}>
      <div className="section-title">
        <h2>{t('wn.title')}</h2>
        <button className="btn btn-primary" onClick={() => user ? setPostOpen(true) : needLogin()}>{t('wn.post')}</button>
      </div>
      <p style={{ color: 'var(--muted)', marginTop: -6 }}>
        {t('wn.intro1')}<b>{t('wn.introBuyer')}</b>{t('wn.intro2')} {t('wn.introEdge')}
      </p>

      {posts === null ? <Spinner /> : posts.length === 0 ? <Empty icon="🎯" text={t('wn.empty')} /> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {posts.map(p => (
            <div key={p.id} className="panel" style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '1.8rem' }}>{p.category_icon}</span>
              <div style={{ flex: 1, minWidth: 220 }}>
                <b style={{ fontSize: '1.05rem' }}>{p.title}</b>
                <div style={{ fontSize: '.85rem', color: 'var(--muted)', margin: '3px 0' }}>{p.description}</div>
                <div className="card-meta">
                  <span>🏷️ {p.category_name}</span>
                  {p.max_budget > 0 && <span>💰 {t('wn.budget', { p: formatPrice(p.max_budget) })}</span>}
                  <span>📍 {p.governorate}</span>
                  <span>👤 {p.user_name}</span>
                  <span>🕐 {timeAgo(p.created_at)}</span>
                </div>
              </div>
              {(!user || user.id !== p.user_id) && (
                <button className="btn btn-accent" onClick={() => openOffer(p)}>{t('wn.offerBtn')}</button>
              )}
            </div>
          ))}
        </div>
      )}

      {postOpen && meta && (
        <Modal title={t('wn.modal.title')} onClose={() => setPostOpen(false)}>
          <div className="field">
            <label>{t('wn.f.title')}</label>
            <input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder={t('wn.f.titlePh')} />
          </div>
          <div className="field">
            <label>{t('wn.f.cat')}</label>
            <select value={form.category_id} onChange={e => setForm({ ...form, category_id: e.target.value })}>
              <option value="">{t('wn.f.catPh')}</option>
              {meta.categories.map(c => <option key={c.id} value={c.id}>{c.icon} {catName(c, lang)}</option>)}
            </select>
          </div>
          <div className="field">
            <label>{t('wn.f.budget')}</label>
            <input type="number" min="0" value={form.max_budget} onChange={e => setForm({ ...form, max_budget: e.target.value })} placeholder={t('wn.f.budgetPh')} />
          </div>
          <div className="field">
            <label>{t('wn.f.gov')}</label>
            <select value={form.governorate} onChange={e => setForm({ ...form, governorate: e.target.value })}>
              <option value="">{t('wn.f.govAny')}</option>
              {meta.governorates.map(g => <option key={g} value={g}>{govName(g, lang)}</option>)}
            </select>
          </div>
          <div className="field">
            <label>{t('wn.f.desc')}</label>
            <textarea rows="3" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} placeholder={t('wn.f.descPh')} />
          </div>
          <button className="btn btn-primary btn-block" disabled={form.title.trim().length < 3 || !form.category_id} onClick={submit}>{t('wn.f.submit')}</button>
        </Modal>
      )}

      {offerFor && (
        <Modal title={t('wn.offer.title', { t: offerFor.title })} onClose={() => setOfferFor(null)}>
          {myListings === null ? <Spinner /> : myListings.length === 0 ? (
            <p>{t('wn.offer.none')} <a href="#/post">{t('wn.offer.postFirst')}</a>{t('wn.offer.then')}</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '50vh', overflowY: 'auto' }}>
              {offerFor.max_budget > 0 && <p style={{ fontSize: '.82rem', color: 'var(--muted)', margin: 0 }}>{t('wn.offer.budget', { p: formatPrice(offerFor.max_budget) })}</p>}
              {myListings.map(l => (
                <div key={l.id} style={{ display: 'flex', gap: 10, alignItems: 'center', background: 'var(--bg)', borderRadius: 10, padding: 8 }}>
                  {l.image && <img src={l.image} style={{ width: 52, height: 40, objectFit: 'cover', borderRadius: 8 }} alt="" onError={imgErr} />}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: '.88rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{l.title}</div>
                    <div style={{ fontSize: '.8rem', color: 'var(--primary)', fontWeight: 800 }}>{formatPrice(l.price)}</div>
                  </div>
                  <button className="btn btn-primary btn-sm" onClick={() => sendOffer(l.id)}>{t('wn.offer.send')}</button>
                </div>
              ))}
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
