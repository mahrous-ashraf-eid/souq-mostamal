import React, { useContext, useEffect, useRef, useState } from 'react';
import { api, formatPrice, timeAgo, processImageBlob, uploadImage, getToken } from '../api.js';
import { UserCtx } from '../App.jsx';
import { Empty, Spinner, Avatar, Modal, offerStatusLabel, toast, nav } from '../ui.jsx';
import { useLang, REPORT_REASONS_AR, REPORT_REASONS_EN } from '../i18n.jsx';
import { translatePostError } from '../post-errors.js';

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

// A row is a counter when it was proposed as one. The status says so while the row is live
// (`counter_pending`); once the row is answered the status moves on, so the durable fact is the pair the
// counter branch always writes: this row's amount is another row's `counter_amount`. The note is not usable
// here - it is text the proposer types, and keying the card off it was the defect this replaced: a buyer
// typing the seller's wording got the seller's buttons removed and a button that returned 403.
const isCounterRow = (o, all) => o.status === 'counter_pending'
  || all.some(p => p.id !== o.id && p.counter_amount === o.amount);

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

  // Same guard as the publish button: tapping «ابعت» three times fast sent the message three times.
  // Kept above the early return: a hook below it made React throw #310 (rendered more hooks than
  // the previous render) and blank the whole page for every signed-in user.
  const sending = useRef(false);
  // P0-2 in chat: the photo uploads as bytes and the message carries the path. A failed photo never
  // blocks the text box — it sits in its own strip with its own retry, and the typed text stays put.
  const [imgUp, setImgUp] = useState(null);
  const lastImg = useRef(null);

  if (user === undefined || user === null) return <Spinner />;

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
    if (!file) return;
    lastImg.current = file;
    setImgUp({ progress: 0, status: 'uploading', error: null });
    try {
      const blob = await processImageBlob(file);
      const saved = await uploadImage(blob, { kind: 'chat', onProgress: (p) => setImgUp(u => (u && u.status === 'uploading' ? { ...u, progress: p } : u)) });
      // the path is the message: the server writes the media row with the message and conversation ids
      await api(`/api/conversations/${id}/messages`, { method: 'POST', body: { body: saved.url } });
      setImgUp(null);
      loadThread(id); loadConvs();
    } catch (e) {
      const tr = translatePostError(e.status, e.data, { offline: !!e.offline });
      const one = tr.items[0];
      setImgUp({ progress: 0, status: 'failed', error: one ? t(one.key, one.vars) : t(tr.banner.key, tr.banner.vars) });
    }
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
                  {/* Its own line, outside the single-line ellipsis above. Measured at 390: inside that line
                      the badge was clipped to nothing on a sold listing, which is the state where the buyer
                      most needs it. A warning that can be ellipsised away is not a warning. */}
                  {thread.listing?.risky ? <div style={{ color: 'var(--danger)', fontWeight: 700, fontSize: '.76rem' }}>{t('card.risky')}</div> : null}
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
                {thread.offers.slice().reverse().map(o => {
                  const isCounter = isCounterRow(o, thread.offers);
                  return (
                  <div key={`o${o.id}`} className="offer-card">
                    <div style={{ fontSize: '.8rem', fontWeight: 700 }}>🤝 {isCounter ? t('ch.counter') : t('ch.priceOffer')}</div>
                    <div className="amt">{formatPrice(o.amount)}</div>
                    <div className={`offer-status ${o.status}`}>{offerStatusLabel(o.status, lang)}</div>
                    {!o.respondable && (
                      <div style={{ fontSize: '.75rem', color: 'var(--muted)', marginTop: 6 }}>{t('my.readOnly')}</div>
                    )}
                    {o.respondable && (o.status === 'pending' || o.status === 'counter_pending') && (
                      <div style={{ display: 'flex', gap: 6, justifyContent: 'center', marginTop: 8, flexWrap: 'wrap' }}>
                        {/* Who decides comes from the status, not from who is looking at the screen. A
                            `pending` row is the buyer's proposal, so the seller gets all three moves on a
                            genuine buyer offer. A `counter_pending` row is the seller's proposal, so the
                            buyer gets the answer they never had. */}
                        {o.status === 'pending' && o.seller_id === user.id && (
                          <>
                            {o.actionable && <button className="btn btn-primary btn-sm" onClick={() => respondOffer(o.id, 'accept')}>{t('ch.accept')}</button>}
                            {o.actionable && <button className="btn btn-ghost btn-sm" onClick={() => counterOffer(o.id)}>{t('ch.counterBtn')}</button>}
                            <button className="btn btn-danger btn-sm" onClick={() => respondOffer(o.id, 'decline')}>{t('ch.decline')}</button>
                          </>
                        )}
                        {o.status === 'counter_pending' && o.buyer_id === user.id && (
                          <>
                            {o.actionable && <button className="btn btn-primary btn-sm" onClick={() => respondOffer(o.id, 'accept')}>{t('ch.agreeTo', { price: formatPrice(o.amount) })}</button>}
                            <button className="btn btn-danger btn-sm" onClick={() => respondOffer(o.id, 'decline')}>{t('ch.decline')}</button>
                          </>
                        )}
                        {o.status === 'pending' && o.buyer_id === user.id && (
                          <button className="btn btn-ghost btn-sm" onClick={() => respondOffer(o.id, 'withdraw')}>{t('ch.withdraw')}</button>
                        )}
                        {o.status === 'counter_pending' && o.seller_id === user.id && (
                          <span style={{ fontSize: '.78rem', color: 'var(--muted)' }}>{t('my.awaitingBuyer')}</span>
                        )}
                      </div>
                    )}
                    {o.status === 'accepted' && (
                      <div style={{ fontSize: '.78rem', marginTop: 6, background: '#dcfce7', borderRadius: 8, padding: 6 }}>
                        {t('ch.deal', { price: formatPrice(o.amount) })}
                        {o.buyer_confirmed_at ? <div style={{ marginTop: 4, fontWeight: 700 }}>{t('hand.done')}</div>
                          : (o.respondable && o.buyer_id === user.id) ? (
                            <div style={{ marginTop: 6 }}>
                              <div style={{ marginBottom: 4 }}>{t('hand.confirmHint')}</div>
                              <button className="btn btn-primary btn-sm" onClick={() => confirmReceipt(o.id)}>{t('hand.confirm')}</button>
                            </div>
                          ) : <div style={{ marginTop: 4 }}>{t('hand.await')}</div>}
                      </div>
                    )}
                  </div>
                  );
                })}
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
              {imgUp && (
                <div className={'chat-imgup' + (imgUp.status === 'failed' ? ' chat-imgup-failed' : '')}
                  role={imgUp.status === 'failed' ? 'alert' : 'status'}>
                  {imgUp.status === 'uploading' ? (
                    <>
                      <span className="chat-imgup-label">{t('ch.imgUploading')}</span>
                      <span className="chat-imgup-bar" role="progressbar" aria-valuenow={imgUp.progress} aria-valuemin={0} aria-valuemax={100}>
                        <i style={{ width: imgUp.progress + '%' }} />
                      </span>
                      <em>{imgUp.progress}%</em>
                    </>
                  ) : (
                    <>
                      <span className="img-err">{imgUp.error}</span>
                      <button type="button" className="btn btn-sm img-retry" onClick={() => sendImage(lastImg.current)}>{t('post.img.retry')}</button>
                    </>
                  )}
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
