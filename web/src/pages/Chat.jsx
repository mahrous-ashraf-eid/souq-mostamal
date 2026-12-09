import React, { useContext, useEffect, useRef, useState } from 'react';
import { api, formatPrice, timeAgo, processImage, getToken } from '../api.js';
import { UserCtx } from '../App.jsx';
import { Empty, Spinner, Avatar, Modal, offerStatusLabel, toast, nav } from '../ui.jsx';
import { useLang, REPORT_REASONS_AR, REPORT_REASONS_EN } from '../i18n.jsx';

function ChatImage({ src }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    let alive = true;
    let obj = null;
    (async () => {
      try {
        const res = await fetch(src, { headers: { Authorization: 'Bearer ' + getToken() } });
        if (!res.ok) return;
        obj = URL.createObjectURL(await res.blob());
        if (alive) setUrl(obj);
      } catch { /* ignore */ }
    })();
    return () => { alive = false; if (obj) URL.revokeObjectURL(obj); };
  }, [src]);
  if (!url) return <span style={{ fontSize: '.8rem', color: 'var(--muted)' }}>📷 …</span>;
  return <img src={url} alt="" style={{ maxWidth: 220, maxHeight: 280, borderRadius: 10, display: 'block', cursor: 'zoom-in' }} onClick={() => window.open(url, '_blank')} />;
}

export default function Chat({ id }) {
  const { user } = useContext(UserCtx);
  const { t, lang } = useLang();
  const [convs, setConvs] = useState(null);
  const [thread, setThread] = useState(null);
  const [body, setBody] = useState('');
  const [offerOpen, setOfferOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState(null);
  const [reportDetails, setReportDetails] = useState('');
  const [meetup, setMeetup] = useState(null);
  const [offerAmt, setOfferAmt] = useState('');
  const msgsRef = useRef(null);

  useEffect(() => {
    if (user === null) { toast(t('ld.needLogin'), true); nav('/login'); }
  }, [user]);

  const loadConvs = () => api('/api/conversations').then(d => setConvs(d.conversations)).catch(() => setConvs([]));
  const loadThread = (cid) => api(`/api/conversations/${cid}/messages`).then(setThread).catch(() => setThread(null));

  useEffect(() => { if (user) loadConvs(); }, [user]);
  useEffect(() => {
    if (!id || !user) { setThread(null); return; }
    loadThread(id);
    const t = setInterval(() => loadThread(id), 5000);
    return () => clearInterval(t);
  }, [id, user]);

  // scroll the message list itself, never the page (scrollIntoView used to drag the whole document)
  useEffect(() => { const el = msgsRef.current; if (el) el.scrollTop = el.scrollHeight; }, [thread?.messages?.length, thread?.offers?.length]);

  if (user === undefined || user === null) return <Spinner />;

  // Same guard as the publish button: tapping «ابعت» three times fast sent the message three times.
  const sending = useRef(false);
  const send = async () => {
    if (!body.trim() || sending.current) return;
    sending.current = true;
    try {
      await api(`/api/conversations/${id}/messages`, { method: 'POST', body: { body: body.trim() } });
      setBody('');
      loadThread(id); loadConvs();
    } catch { toast(t('ld.err'), true); }
    finally { sending.current = false; }
  };

  const sendImage = async (file) => {
    if (!file || sending.current) return;
    sending.current = true;
    try {
      const dataUrl = await processImage(file);
      await api(`/api/conversations/${id}/messages`, { method: 'POST', body: { image: dataUrl } });
      loadThread(id); loadConvs();
    } catch { toast(t('ld.err'), true); }
    finally { sending.current = false; }
  };

  const sendOffer = async () => {
    try {
      await api(`/api/listings/${thread.listing.id}/offers`, { method: 'POST', body: { amount: Number(offerAmt) } });
      toast(t('ch.offerSent'));
      setOfferOpen(false); setOfferAmt('');
      loadThread(id); loadConvs();
    } catch (e) { toast(e.data?.error === 'you already have a pending offer' ? t('ch.offerDup') : t('ld.err'), true); }
  };

  const respondOffer = async (oid, action, extra = {}) => {
    try { await api(`/api/offers/${oid}/respond`, { method: 'POST', body: { action, ...extra } }); loadThread(id); }
    catch (e) { toast(e.data?.error || t('ld.err'), true); }
  };
  const counterOffer = (oid) => {
    const v = prompt(t('ch.counterPrompt'));
    if (v && Number(v) > 0) respondOffer(oid, 'counter', { counter_amount: Number(v) });
  };

  const answerSymbolic = async (answer) => {
    try { await api(`/api/conversations/${id}/symbolic`, { method: 'POST', body: { answer } }); toast(t('sym.sent')); loadThread(id); }
    catch (e) { toast(e.data?.error || t('ld.err'), true); }
  };
  const confirmReceipt = async (oid) => {
    try { await api(`/api/offers/${oid}/confirm`, { method: 'POST', body: {} }); toast(t('hand.confirmed')); loadThread(id); loadConvs(); }
    catch (e) { toast(e.data?.error || t('ld.err'), true); }
  };
  const soldToBuyer = async () => {
    try { await api(`/api/listings/${thread.listing.id}/sold`, { method: 'POST', body: { buyer_id: thread.other_party.id } }); toast(t('hand.soldDone')); loadThread(id); }
    catch (e) { toast(e.data?.error || t('ld.err'), true); }
  };
  const acceptedFromOther = !!(thread && thread.offers?.some(o => o.status === 'accepted' && o.buyer_id === thread.other_party?.id));

  return (
    <div className="container">
      <div className="chat-layout">
        <div className={'conv-list' + (id ? ' hidden-mobile' : '')}>
          {convs === null ? <Spinner /> : convs.length === 0 ? (
            <Empty icon="💬" text={t('ch.emptyList')} />
          ) : convs.map(c => (
            <div key={c.id} className={'conv-item' + (String(c.id) === String(id) ? ' active' : '')} onClick={() => nav(`/chat/${c.id}`)}>
              {c.image ? <img src={c.image} alt="" /> : <Avatar name={c.other_party?.name} />}
              <div style={{ minWidth: 0 }}>
                <div className="t">{c.other_party?.name}</div>
                <div className="p">{c.listing_title}</div>
                <div className="p">{c.last_message}</div>
              </div>
              {c.unread > 0 && <span className="unread-pill">{c.unread}</span>}
            </div>
          ))}
        </div>

        <div className={'chat-window' + (!id || !thread ? ' chat-idle' : '')}>
          {!id || !thread ? (
            <Empty icon="💬" text={t('ch.pick')} />
          ) : (
            <>
              <div className="chat-head">
                <button type="button" className="btn btn-ghost btn-sm chat-back" aria-label={t('ch.back')} title={t('ch.back')}
                  onClick={() => nav('/chat')}>→</button>
                <Avatar name={thread.other_party?.name} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <b>{thread.other_party?.name}</b>
                  <div style={{ fontSize: '.78rem', color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {t('ch.about')} <a href={`#/listing/${thread.listing?.id}`}>{thread.listing?.title}</a> — {formatPrice(thread.listing?.price)}
                    {thread.listing?.status === 'sold' && t('ch.soldParens')}
                  </div>
                </div>
                <div className="chat-actions">
                {thread.role === 'buyer' && thread.listing?.status === 'active' && !thread.symbolic && (
                  <button className="btn btn-accent btn-sm" onClick={() => setOfferOpen(o => !o)}>{t('ld.makeOffer')}</button>
                )}
                {thread.role === 'seller' && thread.listing?.status === 'active' && (acceptedFromOther || thread.symbolic?.answer === 'yes') && (
                  <button className="btn btn-primary btn-sm" onClick={() => { if (window.confirm(t('hand.soldConfirm', { name: thread.other_party?.name }))) soldToBuyer(); }}>{t('hand.soldBtn')}</button>
                )}
                <button className="btn btn-ghost btn-sm" title={t('ch.report')} aria-label={t('ch.report')}
                  onClick={() => {
                    if (!thread.other_party?.id) return;
                    setReportReason(null); setReportDetails(''); setReportOpen(true);
                  }}>{t('ch.report')}</button>
                <button className="btn btn-ghost btn-sm" title={thread.i_blocked ? t('ch.unblock') : t('ch.block')} aria-label={thread.i_blocked ? t('ch.unblock') : t('ch.block')}
                  onClick={async () => {
                    const oid = thread.other_party?.id;
                    if (!oid) return;
                    if (thread.i_blocked) {
                      await api(`/api/users/${oid}/block`, { method: 'DELETE' }).catch(() => {});
                      toast(t('ch.unblockDone'));
                    } else {
                      if (!window.confirm(t('ch.blockConfirm', { name: thread.other_party?.name }))) return;
                      await api(`/api/users/${oid}/block`, { method: 'POST' }).catch(() => {});
                      toast(t('ch.blockDone'));
                    }
                    loadThread(id);
                  }}>{thread.i_blocked ? t('ch.unblock') : t('ch.block')}</button>
                </div>
              </div>
              {thread.blocked && (
                <div className="panel" style={{ background: 'var(--bg)', color: 'var(--muted)', fontSize: '.85rem', margin: '0 0 8px' }}>
                  🚫 {thread.i_blocked ? t('ch.blockedThem') : t('ch.blockedYou')}
                </div>
              )}
              {reportOpen && (() => {
                const REASONS = lang === 'en' ? REPORT_REASONS_EN : REPORT_REASONS_AR;
                const send = async () => {
                  if (!reportReason) return;
                  try {
                    await api('/api/reports', { method: 'POST', body: { reported_user_id: thread.other_party.id, listing_id: thread.listing?.id, reason: reportReason, details: reportDetails } });
                    toast(t('ch.reportDone')); setReportOpen(false);
                  } catch { toast(t('ld.err'), true); }
                };
                return (
                  <Modal title={`${t('ch.report')} · ${thread.other_party?.name || ''}`} onClose={() => setReportOpen(false)}>
                    <div className="field">
                      <label>{t('ld.report.reason')}</label>
                      <select value={reportReason || ''} onChange={e => setReportReason(e.target.value || null)}>
                        <option value="" disabled>{t('ch.reportPick')}</option>
                        {REASONS.map(r => <option key={r} value={r}>{r}</option>)}
                      </select>
                    </div>
                    <div className="field">
                      <label>{t('ld.report.details')}</label>
                      <textarea rows="3" value={reportDetails} onChange={e => setReportDetails(e.target.value)} />
                    </div>
                    <button className="btn btn-danger btn-block" disabled={!reportReason} onClick={send}>{t('ld.report.send')}</button>
                  </Modal>
                );
              })()}

              {thread.symbolic?.asked_at && (
                <div className="panel" style={{ background: 'var(--accent-soft)', border: '1px solid var(--accent)', margin: '8px 10px 0', flexShrink: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: '.9rem', marginBottom: 4 }}>🤝 {t('sym.title')}</div>
                  <div style={{ fontSize: '.85rem', color: 'var(--muted)', marginBottom: 8 }}>{t('sym.q', { price: formatPrice(thread.listing?.price) })}</div>
                  {thread.symbolic.answer === 'yes' ? <div style={{ fontSize: '.85rem' }}>{t('sym.answeredYes')}</div>
                    : thread.symbolic.answer === 'no' ? <div style={{ fontSize: '.85rem' }}>{t('sym.answeredNo')}</div>
                    : thread.role === 'buyer' ? (
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button className="btn btn-primary btn-sm" onClick={() => answerSymbolic('yes')}>{t('sym.yes')}</button>
                        <button className="btn btn-ghost btn-sm" onClick={() => answerSymbolic('no')}>{t('sym.no')}</button>
                      </div>
                    ) : <div style={{ fontSize: '.85rem', color: 'var(--muted)' }}>{t('sym.awaitBuyer')}</div>}
                </div>
              )}
              <div className="chat-msgs" ref={msgsRef}>
                {thread.messages.map(m => (
                  <div key={m.id} className={'msg ' + (m.sender_id === user.id ? 'mine' : 'theirs')}>
                    {/^\/chat-media\/img-[a-z0-9-]+\.(png|jpe?g|webp|gif)$/.test(m.body)
                      ? <ChatImage src={m.body} />
                      : m.body}
                    {m.flagged ? <div className="chat-warn">{t('chat.warn')}</div> : null}
                    <span className="time">{timeAgo(m.created_at)}{m.sender_id === user.id && m.read_at ? ' · ✓✓' : ''}</span>
                  </div>
                ))}
                {thread.offers.slice().reverse().map(o => (
                  <div key={`o${o.id}`} className="offer-card">
                    <div style={{ fontSize: '.8rem', fontWeight: 700 }}>🤝 {o.note === 'عرض مضاد من البائع' ? t('ch.counter') : t('ch.priceOffer')}</div>
                    <div className="amt">{formatPrice(o.amount)}</div>
                    <div className={`offer-status ${o.status}`}>{offerStatusLabel(o.status, lang)}</div>
                    {o.status === 'pending' && (
                      <div style={{ display: 'flex', gap: 6, justifyContent: 'center', marginTop: 8, flexWrap: 'wrap' }}>
                        {o.seller_id === user.id && o.note !== 'عرض مضاد من البائع' ? (
                          <>
                            <button className="btn btn-primary btn-sm" onClick={() => respondOffer(o.id, 'accept')}>{t('ch.accept')}</button>
                            <button className="btn btn-ghost btn-sm" onClick={() => counterOffer(o.id)}>{t('ch.counterBtn')}</button>
                            <button className="btn btn-danger btn-sm" onClick={() => respondOffer(o.id, 'decline')}>{t('ch.decline')}</button>
                          </>
                        ) : null}
                        {o.buyer_id === user.id && o.note === 'عرض مضاد من البائع' ? (
                          <>
                            <button className="btn btn-primary btn-sm" onClick={() => respondOffer(o.id, 'accept')}>{t('ch.agreeTo', { price: formatPrice(o.amount) })}</button>
                            <button className="btn btn-danger btn-sm" onClick={() => respondOffer(o.id, 'decline')}>{t('ch.decline')}</button>
                          </>
                        ) : null}
                        {o.buyer_id === user.id && o.note !== 'عرض مضاد من البائع' ? (
                          <button className="btn btn-ghost btn-sm" onClick={() => respondOffer(o.id, 'withdraw')}>{t('ch.withdraw')}</button>
                        ) : null}
                      </div>
                    )}
                    {o.status === 'accepted' && (
                      <div style={{ fontSize: '.78rem', marginTop: 6, background: '#dcfce7', borderRadius: 8, padding: 6 }}>
                        {t('ch.deal', { price: formatPrice(o.amount) })}
                        {o.buyer_confirmed_at ? <div style={{ marginTop: 4, fontWeight: 700 }}>{t('hand.done')}</div>
                          : o.buyer_id === user.id ? (
                            <div style={{ marginTop: 6 }}>
                              <div style={{ marginBottom: 4 }}>{t('hand.confirmHint')}</div>
                              <button className="btn btn-primary btn-sm" onClick={() => confirmReceipt(o.id)}>{t('hand.confirm')}</button>
                            </div>
                          ) : <div style={{ marginTop: 4 }}>{t('hand.await')}</div>}
                      </div>
                    )}
                  </div>
                ))}
                <div />
              </div>

              {offerOpen && (
                <div style={{ padding: '10px 12px', borderTop: '1px dashed var(--accent)', background: 'var(--accent-soft)', display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span>🤝</span>
                  <input type="number" min="1" value={offerAmt} onChange={e => setOfferAmt(e.target.value)} placeholder={t('ch.offerPh')} style={{ flex: 1, border: '1.5px solid var(--border)', borderRadius: 10, padding: '8px 12px' }} />
                  <button className="btn btn-primary btn-sm" disabled={!offerAmt || Number(offerAmt) <= 0} onClick={sendOffer}>{t('ch.send')}</button>
                </div>
              )}

              {!thread.blocked && (
              <>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', padding: '6px 4px 0' }} aria-label={t('ch.quick')}>
                {[1, 2, 3, 4].map(n => (
                  <button key={n} type="button" className="chip" style={{ fontSize: '.78rem', padding: '4px 12px' }}
                    onClick={() => setBody(t('ch.q' + n))}>{t('ch.q' + n)}</button>
                ))}
                <button type="button" className="chip" style={{ fontSize: '.78rem', padding: '4px 12px' }}
                  onClick={() => {
                    if (meetup) { setMeetup(null); return; }
                    const gov = thread?.listing?.governorate || user.governorate;
                    api('/api/meta/meetup-spots?governorate=' + encodeURIComponent(gov)).then(setMeetup).catch(() => setMeetup(null));
                  }}>{t('ch.meetup')}</button>
              </div>
              {meetup && (
                <div style={{ padding: '8px 4px 2px', display: 'grid', gap: 6 }}>
                  <div style={{ fontSize: '.78rem', color: 'var(--muted)' }}>{t('ch.meetupHint', { gov: meetup.governorate })}</div>
                  {meetup.spots.map(s => (
                    <button key={s} type="button" className="btn btn-ghost btn-sm" style={{ textAlign: 'start' }}
                      onClick={() => { setBody(t('ch.meetupMsg', { spot: s })); setMeetup(null); }}>
                      📍 {s}
                    </button>
                  ))}
                </div>
              )}
              <div className="chat-input">
                <label className="btn btn-ghost" style={{ padding: '8px 10px', cursor: 'pointer' }} title={t('ch.photo')} aria-label={t('ch.photo')}>
                  📷
                  <input type="file" accept="image/*" hidden onChange={e => { sendImage(e.target.files[0]); e.target.value = ''; }} />
                </label>
                <input value={body} onChange={e => setBody(e.target.value)} onKeyDown={e => e.key === 'Enter' && send()}
                  placeholder={t('ch.msgPh')} />
                <button className="btn btn-primary" onClick={send}>{t('ch.send')}</button>
              </div>
              </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
