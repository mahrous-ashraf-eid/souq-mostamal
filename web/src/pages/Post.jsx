import React, { useContext, useEffect, useRef, useState } from 'react';
import { api, processImageBlob, uploadImage, formatPrice } from '../api.js';
import { MetaCtx, UserCtx } from '../App.jsx';
import { Spinner, toast, nav } from '../ui.jsx';
import { useLang, catName, govName, condName } from '../i18n.jsx';
import { translatePostError } from '../post-errors.js';
import { typeOptions, fixListingType } from '../post-types.js';
import Login from './Login.jsx';

// 3-step posting flow — the "simpler than OLX" priority: صوّر → سعّر → انشر
export default function Post({ id }) {
  const meta = useContext(MetaCtx);
  const { user } = useContext(UserCtx);
  const { t, lang } = useLang();
  const editing = !!id;
  const [step, setStep] = useState(1);
  // P0-1: what the server refused, per field, instead of one toast that says nothing.
  const [errs, setErrs] = useState(null);
  const [banner, setBanner] = useState(null);
  const [busy, setBusy] = useState(false);
  const [priceHint, setPriceHint] = useState(null);
  const [smart, setSmart] = useState(null);
  const [dupes, setDupes] = useState([]);
  // P0-2: each picked photo uploads on its own. This holds its preview, its real progress and its
  // retry button, so one failed image never throws away the rest of the form.
  const [uploads, setUploads] = useState([]);
  const [gate, setGate] = useState(false);
  // the visitor already pressed «انشر»: once the session exists (and the waiting photos are up),
  // the publish they asked for finishes by itself instead of making them press it again
  const [resumePublish, setResumePublish] = useState(false);
  const publishRef = useRef(null);
  const filesRef = useRef(new Map());
  // upload queue: hooks live up here, above the loading return, or the hook order changes
  const queueRef = useRef([]);
  const activeRef = useRef(0);
  const mountedRef = useRef(true);
  // Leaving the form (cancel, navigate, sign-out) must not leave an upload running for a listing that
  // will never be published: the queue is dropped and the mounted flag stops a late response writing
  // into state that no longer exists.
  useEffect(() => () => { mountedRef.current = false; queueRef.current = []; }, []);
  const [form, setForm] = useState({
    category_id: '', images: [], title: '', price: '', negotiable: true,
    condition: 'جيد', description: '', governorate: '', city: '',
    listing_type: 'sale', rent_period: 'day', rent_min: '', rent_max: '', rent_deposit: '', attrs: {},
  });

  // P0-3: a visitor fills the whole form. Signing in is asked for at «انشر», not before the first
  // field — and the form is never unmounted, so nothing typed is lost. The server still refuses to
  // publish without a session; only the moment the screen asks has changed.

  // draft autosave (new posts only) — survives accidental close/refresh
  const DRAFT_KEY = 'souq_post_draft';
  useEffect(() => {
    if (editing) return;
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (raw) {
        const d = JSON.parse(raw);
        if (d && (d.title || d.category_id)) {
          setForm(f => ({ ...f, ...d }));
          setUploads(((d.images || []).filter(u => typeof u === 'string' && u.startsWith('/uploads/'))).map((u) => ({ id: u, preview: u, status: 'done', progress: 100, path: u })));
          toast(t('post.draft.restored'));
        }
      }
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (editing) return;
    const has = form.title || form.category_id || form.description;
    try {
      if (has) localStorage.setItem(DRAFT_KEY, JSON.stringify(form));
      else localStorage.removeItem(DRAFT_KEY);
    } catch {
      try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...form, images: [] })); } catch {}
    }
  }, [form, editing]);

  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!editing) return;
    api(`/api/listings/${id}`).then(d => {
      setForm({
        category_id: d.category_id, images: d.images, title: d.title, price: d.price,
        negotiable: !!d.negotiable, condition: d.condition, description: d.description,
        listing_type: d.listing_type || 'sale', rent_period: d.rent_period || 'day',
        rent_min: d.rent_min ?? '', rent_max: d.rent_max ?? '', rent_deposit: d.rent_deposit ?? '',
        governorate: d.governorate, city: d.city, attrs: d.attrs || {},
      });
      setUploads((d.images || []).map((u) => ({ id: u, preview: u, status: 'done', progress: 100, path: u })));
    }).catch((e) => {
      // 404 means the ad was deleted (by the owner on another device, or by moderation).
      // An empty form that looks editable is worse than saying so.
      if (e?.status === 404) { setGone(true); return; }
      toast(t('post.toast.loaderr'), true);
    });
  }, [id]);

  useEffect(() => {
    if (!form.category_id) { setPriceHint(null); return; }
    const cat = (meta?.categories || []).find(c => String(c.id) === String(form.category_id));
    api('/api/meta/price-hint?category_id=' + form.category_id + (form.governorate ? '&governorate=' + encodeURIComponent(form.governorate) : ''))
      .then(h => setPriceHint({ ...h, catName: cat ? catName(cat, lang) : '' }))
      .catch(() => setPriceHint(null));
  }, [form.category_id, form.governorate]);

  // M51 smart assistant: debounce title -> category guess + similar-listing price stats
  useEffect(() => {
    setSmart(null);
    setDupes([]);
    const q = form.title.trim();
    if (q.length < 4) return;
    const tm = setTimeout(() => {
      api('/api/meta/smart-suggest?title=' + encodeURIComponent(q)).then(setSmart).catch(() => {});
      api('/api/my/dupe-check?title=' + encodeURIComponent(q)).then(d => setDupes(d.dupes || [])).catch(() => {});
    }, 400);
    return () => clearTimeout(tm);
  }, [form.title]);

  // A triple-tap on «انشر» used to create three identical listings: setBusy() is async, so every
  // click in the same tick passed the disabled check. The ref is checked synchronously instead.
  // Kept above the early return: a hook below it made React throw #310 and blank the page.
  const publishing = useRef(false);

  useEffect(() => {
    if (!resumePublish || !user) return;
    if (uploads.some(u => u.status === 'waiting' || u.status === 'uploading')) return;
    setResumePublish(false);
    if (publishRef.current) publishRef.current();
  }, [resumePublish, user, uploads]);

  // the session arrived (the gate just signed them in): send the photos that were waiting for it
  const flushRef = useRef(false);
  useEffect(() => {
    if (!user || flushRef.current) return;
    flushRef.current = true;
    uploads.filter(u => u.status === 'waiting').forEach(u => {
      const f = filesRef.current.get(u.id);
      if (f) runUpload(u.id, f);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  if (!meta || user === undefined) return <Spinner />;

  const set = (k, v) => {
    setForm(f => ({ ...f, [k]: v }));
    // the message was about the old value: drop it as soon as the person changes that field
    setErrs(list => (list ? list.filter(x => x.field !== k && !(k === 'category_id' && x.field === 'category')) : list));
  };
  const focusField = (field) => {
    const el = document.querySelector(`[data-field="${field}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.focus({ preventScroll: true });
  };
  const FieldErr = ({ field }) => {
    const e = errs && errs.find(x => x.field === field);
    return e ? <div className="field-err" id={'err-' + field} role="alert">{t(e.key, e.vars)}</div> : null;
  };

  // one image at a time: compress -> upload -> keep the /uploads path in the form
  // One question decides whether an upload may still touch anything: is this photo still on the form?
  // filesRef is the register of picked photos - removeUpload deletes from it - so a deleted photo can
  // never come back through a queued upload, a response that arrives late, or a retry. Before this,
  // deleting a photo that was still queued uploaded it anyway and added its path to the listing: the
  // screen showed three photos and the ad published with four, silently.
  const stillWanted = (itemId) => mountedRef.current && filesRef.current.has(itemId);

  const runUpload = async (itemId, file) => {
    const upd = (patch) => {
      if (!stillWanted(itemId)) return;
      setUploads(list => list.map(u => (u.id === itemId ? { ...u, ...patch } : u)));
    };
    // a visitor has no session yet, so the bytes wait in the browser until there is one
    if (!user) { upd({ status: 'waiting', progress: 0, error: null }); return; }
    upd({ status: 'uploading', progress: 0, error: null });
    try {
      const blob = await processImageBlob(file);
      // deleted while the photo was being compressed: do not send the bytes at all
      if (!stillWanted(itemId)) return;
      const saved = await uploadImage(blob, { kind: 'listing', onProgress: (p) => upd({ progress: p }) });
      // deleted while the bytes were in flight: the upload happened, but the path is not the form's
      if (!stillWanted(itemId)) return;
      upd({ status: 'done', progress: 100, path: saved.url });
      setForm(f => (f.images.includes(saved.url) ? f : { ...f, images: [...f.images, saved.url] }));
    } catch (e) {
      if (!stillWanted(itemId)) return;
      // the server's own reason for this image, translated; the rest of the form is untouched
      const tr = translatePostError(e.status, e.data, { offline: !!e.offline });
      const one = tr.items[0];
      upd({ status: 'failed', error: one ? t(one.key, one.vars) : t(tr.banner.key, tr.banner.vars) });
    }
  };

  // At most two uploads in flight. Eight picked photos used to fire eight requests at once: past the
  // proxy's rate limit (half of them answered 429) and pointless on a phone, because the server converts
  // two images at a time anyway (SHARP_SLOTS in server/svg.js). The rest wait in this queue instead of
  // in the network, and the seller sees the same progress bars, just honest ones.
  const UPLOAD_IN_FLIGHT = 2;
  const pumpQueue = () => {
    while (activeRef.current < UPLOAD_IN_FLIGHT && queueRef.current.length) {
      const { id, file } = queueRef.current.shift();
      if (!stillWanted(id)) continue;               // deleted while it waited in the queue
      activeRef.current += 1;
      runUpload(id, file).finally(() => { activeRef.current -= 1; pumpQueue(); });
    }
  };
  const enqueueUpload = (id, file) => { queueRef.current.push({ id, file }); pumpQueue(); };

  const addImages = (files) => {
    const room = 8 - uploads.length;
    const picked = [...files].slice(0, Math.max(0, room));
    if (files.length > room) toast(t('post.toast.maximg'), true);
    picked.forEach((file, i) => {
      const id = 'u' + Date.now().toString(36) + '_' + i + '_' + Math.random().toString(36).slice(2, 7);
      filesRef.current.set(id, file);
      setUploads(list => [...list, { id, preview: URL.createObjectURL(file), status: 'uploading', progress: 0, path: null, error: null }]);
      enqueueUpload(id, file);
    });
  };

  const retryUpload = (itemId) => {
    const file = filesRef.current.get(itemId);
    if (file) enqueueUpload(itemId, file);
  };

  const removeUpload = (itemId) => {
    const item = uploads.find(u => u.id === itemId);
    setUploads(list => list.filter(u => u.id !== itemId));
    filesRef.current.delete(itemId);
    // and out of the queue, so a photo the seller deleted is never uploaded by a worker that had not
    // reached it yet
    queueRef.current = queueRef.current.filter(j => j.id !== itemId);
    if (item && item.path) setForm(f => ({ ...f, images: f.images.filter(x => x !== item.path) }));
  };

  const uploading = uploads.some(u => u.status === 'uploading');
  const waiting = uploads.some(u => u.status === 'waiting');

  const step1ok = !!form.category_id;
  const donMax = meta?.donate_max || 100;
  const donOk = form.listing_type !== 'donate' || (Number.isInteger(Number(form.price)) && Number(form.price) >= 1 && Number(form.price) <= donMax);
  const step2ok = form.title.trim().length >= 3 && form.price !== '' && Number(form.price) >= 0 && donOk;
  // A greyed "next" with no reason is a dead end: say what is still missing.
  const step1Missing = [!form.category_id ? t('post.shortCategory') : null].filter(Boolean);
  const step2Missing = [
    form.title.trim().length < 3 ? t('post.shortTitle') : null,
    form.price === '' || Number(form.price) < 0 ? t('post.shortPrice') : null,
    !donOk ? t('post.shortPrice') : null,
  ].filter(Boolean);
  const step3Missing = [!form.governorate ? t('lg.gov') : null].filter(Boolean);
  const step3ok = !!form.governorate;

  const publish = async () => {
    if (publishing.current) return;
    // no session yet: the gate opens over the form, and the form keeps every field it has
    if (!user) { setGate(true); return; }
    if (uploading) { toast(t('post.img.waiting'), true); return; }
    if (waiting) { toast(t('post.img.waiting'), true); return; }
    publishing.current = true;
    setBusy(true);
    try {
      const body = { ...form, price: Number(form.price),
        rent_min: form.rent_min === '' ? null : Number(form.rent_min),
        rent_max: form.rent_max === '' ? null : Number(form.rent_max),
        rent_deposit: form.rent_deposit === '' ? null : Number(form.rent_deposit) };
      if (editing) {
        await api(`/api/listings/${id}`, { method: 'PUT', body });
        toast(t('post.toast.saved'));
        nav(`/listing/${id}`);
      } else {
        const r = await api('/api/listings', { method: 'POST', body });
        try { localStorage.removeItem(DRAFT_KEY); } catch {}
        toast(t('post.toast.published'));
        nav(`/listing/${r.id}`);
      }
    } catch (e) {
      // The server said which field, how long to wait, or why the account is stopped. Say that.
      const tr = translatePostError(e.status, e.data, { offline: !!e.offline });
      setErrs(tr.items.length ? tr.items : null);
      // for field errors the summary below already says it; the banner is for the failures that have no field
      setBanner(tr.kind === 'fields' ? null : tr.banner);
      if (tr.items.length) {
        const first = tr.items[0];
        setStep(first.step);
        setTimeout(() => focusField(first.field), 80);
      }
    } finally { publishing.current = false; setBusy(false); }
  };

  publishRef.current = publish;

  // M51 ready-made description templates (per category, Egyptian)
  const DESC_TEMPLATES = {
    1: '📱 {title}\n• الحالة: \n• البطارية: \n• معاه: \n• سبب البيع: \n• الضمان: ',
    2: '💻 {title}\n• المواصفات: \n• الحالة: \n• الاستخدام: \n• معاه: \n• سبب البيع: ',
    3: '🧺 {title}\n• الموديل: \n• الحالة: \n• مدة الاستخدام: \n• سبب البيع: ',
    4: '🛋️ {title}\n• الخامة: \n• المقاسات: \n• الحالة: \n• سبب البيع: ',
    5: '🚗 {title}\n• الموديل: \n• الكيلومترات: \n• الفابريكا: \n• الرخصة سارية لحد: \n• سبب البيع: ',
    6: '🏠 {title}\n• المساحة: \n• الدور: \n• التشطيب: \n• عدد الغرف: ',
    7: '👕 {title}\n• المقاس: \n• الخامة: \n• اتلبس كام مرة: \n• سبب البيع: ',
    8: '🧸 {title}\n• السن المناسب: \n• الحالة: \n• سبب البيع: ',
    9: '⚽ {title}\n• الحالة: \n• الاستخدام: \n• سبب البيع: ',
    10: '🛠️ {title}\n• الخدمة المقدمة: \n• الخبرة: \n• مناطق العمل: \n• طريقة التواصل: ',
  };
  const insertTemplate = () => {
    if (form.description.trim()) { toast(t('post.smart.descNotEmpty'), true); return; }
    const tpl = DESC_TEMPLATES[Number(form.category_id)] || '• {title}\n• الحالة: \n• سبب البيع: \n• تفاصيل إضافية: ';
    set('description', tpl.replace('{title}', form.title.trim() || ''));
    toast(t('post.smart.descAdded'));
  };
  const suggestedCat = smart?.suggested_category_id
    ? meta.categories.find(c => c.id === smart.suggested_category_id) : null;

  const cat = meta.categories.find(c => c.id === Number(form.category_id));

  if (gone) return (
    <div className="container"><div className="empty" role="alert">
      <div className="big">🗑️</div>
      <p>{t('post.gone')}</p>
      <button className="btn btn-primary" onClick={() => nav('/my/listings')}>{t('post.goneBtn')}</button>
    </div></div>
  );

  return (
    <div className="container">
      <div className="form-card">
        <h2 style={{ textAlign: 'center', marginTop: 0 }}>{editing ? t('post.title.edit') : t('post.title.new')}</h2>
        <div className="steps">
          <div className={`step-dot ${step === 1 ? 'active' : step1ok ? 'done' : ''}`}><span className="n">1</span> {t('post.step1')}</div>
          <div className={`step-dot ${step === 2 ? 'active' : step2ok ? 'done' : ''}`}><span className="n">2</span> {t('post.step2')}</div>
          <div className={`step-dot ${step === 3 ? 'active' : ''}`}><span className="n">3</span> {t('post.step3')}</div>
        </div>

        {banner && <div className="err-banner" role="alert">{t(banner.key, banner.vars)}</div>}
        {errs && errs.length > 0 && (
          <div className="err-summary" role="alert">
            <b>{t(errs.length === 1 ? 'post.err.summary1' : 'post.err.summary', { n: errs.length })}</b>
            <ul>
              {errs.map((x, i) => (
                <li key={i}>
                  <button type="button" onClick={() => { setStep(x.step); setTimeout(() => focusField(x.field), 60); }}>{t(x.key, x.vars)}</button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {step === 1 && (
          <>
            <div className="field" data-field="category" tabIndex={-1} aria-invalid={!!(errs && errs.some(x => x.field === 'category'))}>
              <label>{t('post.category')}</label>
              <div className="cat-row" style={{ padding: 0, display: 'flex', flexWrap: 'wrap', overflow: 'visible' }}>
                {meta.categories.map(c => (
                  <button key={c.id} type="button"
                    className={'cat-chip' + (Number(form.category_id) === c.id ? ' active' : '')}
                    onClick={() => setForm(f2 => ({ ...f2, category_id: c.id, attrs: {}, listing_type: fixListingType(meta.categories, c.id, f2.listing_type) }))}>
                    <span className="ic">{c.icon}</span>{catName(c, lang)}
                  </button>
                ))}
              </div>
              <FieldErr field="category" />
            </div>
            <div className="field">
              <label>{t('post.images')}</label>
              <div className="img-picker">
                {uploads.map((u) => (
                  <div className={'img-thumb' + (u.status === 'failed' ? ' img-thumb-failed' : '')} key={u.id}>
                    <img src={u.preview} alt="" />
                    {u.status === 'uploading' && (
                      <div className="img-progress" role="progressbar" aria-label={t('post.img.uploading')}
                        aria-valuenow={u.progress} aria-valuemin={0} aria-valuemax={100}>
                        <span style={{ width: u.progress + '%' }} />
                        <em>{u.progress}%</em>
                      </div>
                    )}
                    {u.status === 'failed' && <div className="img-failed-badge" aria-hidden="true">!</div>}
                    {u.status === 'waiting' && <div className="img-waiting" role="status">{t('post.img.needLogin')}</div>}
                    <button type="button" onClick={() => removeUpload(u.id)}>✕</button>
                  </div>
                ))}
                {uploads.length < 8 && (
                  <label className="img-add">
                    +
                    <input type="file" accept="image/*" multiple hidden
                      onChange={e => { addImages(e.target.files); e.target.value = ''; }} />
                  </label>
                )}
              </div>
              {uploads.some(u => u.status === 'failed') && (
                <div className="img-errors" role="alert">
                  {uploads.filter(u => u.status === 'failed').map(u => (
                    <div className="img-error-row" key={u.id}>
                      <span className="img-err">{u.error}</span>
                      <button type="button" className="btn btn-sm img-retry" onClick={() => retryUpload(u.id)}>{t('post.img.retry')}</button>
                    </div>
                  ))}
                </div>
              )}
              <div className="hint">{t('post.images.hint')}</div>
            </div>
            <button className="btn btn-primary btn-block" disabled={!step1ok} onClick={() => setStep(2)}>{t('post.next')}</button>
            {!step1ok && <div className="hint" role="status">{t('post.missing').replace('%fields', step1Missing.join('، '))}</div>}
          </>
        )}

        {step === 2 && (
          <>
          <div className="field">
            <label>{t('rent.typeLabel')}</label>
            <div style={{ display: 'flex', gap: 8 }}>
              {typeOptions(meta.categories, form.category_id).map(v => [v, v === 'sale' ? '🏷️ ' + t('rent.typeSale') : v === 'rent' ? '🔄 ' + t('rent.typeRent') : t('don.type')]).map(([v, label]) => (
                <button type="button" key={v} className={'btn btn-sm ' + (form.listing_type === v ? 'btn-primary' : 'btn-ghost')}
                  onClick={() => { set('listing_type', v); if (v !== 'sale') set('negotiable', false); else set('negotiable', true); }}>{label}</button>
              ))}
            </div>
            {form.listing_type === 'rent' && <div className="hint">{t('rent.typeHint')}</div>}
            {form.listing_type === 'donate' && <div className="hint don-hint">{t('don.hint', { max: String(meta?.donate_max || 100) })}</div>}
          </div>
            <div className="field">
              <label>{t('post.adTitle')}</label>
              <input value={form.title} onChange={e => set('title', e.target.value)} maxLength={80} data-field="title" aria-invalid={!!(errs && errs.some(x => x.field === 'title'))}
                placeholder={cat ? `${t('post.titleExample')}${cat.icon} ...` : t('post.titlePh')} />
              <div className="hint">{form.title.length}/80</div>
              <FieldErr field="title" />
              {!editing && dupes.length > 0 && (
                <div style={{ marginTop: 6, padding: '8px 10px', border: '1.5px dashed #d97706', borderRadius: 10, fontSize: '.8rem', background: '#fffbeb' }}>
                  <b>{t('post.dupe.warn')}</b>
                  {dupes.map(d => (
                    <div key={d.id} style={{ marginTop: 4 }}>
                      <a href={`#/listing/${d.id}`}>«{d.title}»</a> · {t('post.dupe.sim', { p: String(d.similarity) })}
                    </div>
                  ))}
                </div>
              )}
              {suggestedCat && Number(form.category_id) !== suggestedCat.id && (
                <button type="button" className="btn btn-ghost btn-sm" style={{ marginTop: 6, borderStyle: 'dashed' }}
                  onClick={() => set('category_id', suggestedCat.id)}>
                  {t('post.smart.catSuggest', { cat: suggestedCat.icon + ' ' + catName(suggestedCat, lang) })}
                </button>
              )}
            </div>
            <div className="field">
              <label>{form.listing_type === 'rent' ? t('rent.rateLabel', { per: t('rent.per.' + form.rent_period) }) : form.listing_type === 'donate' ? t('don.priceLabel', { max: String(meta?.donate_max || 100) }) : t('post.price')}</label>
              <input type="number" min={form.listing_type === 'donate' ? 1 : 0} max={form.listing_type === 'donate' ? (meta?.donate_max || 100) : undefined} value={form.price} onChange={e => set('price', e.target.value)} placeholder={form.listing_type === 'donate' ? '50' : '0'} data-field="price" aria-invalid={!!(errs && errs.some(x => x.field === 'price' || x.field === 'donate_price'))} />
              <FieldErr field="price" />
              <FieldErr field="donate_price" />
              <FieldErr field="listing_type" />
              {priceHint && priceHint.avg ? (
                <div style={{ fontSize: '.78rem', color: 'var(--muted)', marginTop: 4 }}>{'💡 ' + String(t('post.priceHint', { cat: String(priceHint.catName || ''), avg: String(formatPrice(priceHint.avg)), count: String(priceHint.count) }))}</div>
              ) : null}
              {form.listing_type === 'sale' && smart?.similar && (
                <div style={{ fontSize: '.78rem', color: 'var(--muted)', marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                  <span>{t('post.smart.similar', { count: String(smart.similar.count), min: formatPrice(smart.similar.min), max: formatPrice(smart.similar.max), avg: formatPrice(smart.similar.avg) })}</span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => set('price', String(smart.similar.avg))}>{t('post.smart.useAvg')}</button>
                </div>
              )}
              <label style={{ marginTop: 8, fontWeight: 400, display: form.listing_type === 'donate' ? 'none' : 'flex', gap: 8, alignItems: 'center' }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={form.negotiable} onChange={e => set('negotiable', e.target.checked)} />
                {t('post.negotiable')}
              </label>
            </div>
              {form.listing_type === 'rent' && (
                <div style={{ marginTop: 10, display: 'grid', gap: 10 }}>
                  <div className="field">
                    <label>{t('rent.period')}</label>
                    <select value={form.rent_period} onChange={e => set('rent_period', e.target.value)}>
                      <option value="day">{t('rent.per.day')}</option>
                      <option value="week">{t('rent.per.week')}</option>
                      <option value="month">{t('rent.per.month')}</option>
                    </select>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <div className="field">
                      <label>{t('rent.minDur')}</label>
                      <input type="number" min="1" value={form.rent_min} onChange={e => set('rent_min', e.target.value)} placeholder="1" />
                    </div>
                    <div className="field">
                      <label>{t('rent.maxDur')}</label>
                      <input type="number" min="1" value={form.rent_max} onChange={e => set('rent_max', e.target.value)} placeholder="—" />
                    </div>
                  </div>
                  <div className="field">
                    <label>{t('rent.deposit')}</label>
                    <input type="number" min="0" value={form.rent_deposit} onChange={e => set('rent_deposit', e.target.value)} placeholder="0" />
                    <div className="hint">{t('rent.depositHint')}</div>
                  </div>
                </div>
              )}
            <div className="field">
              <label>{t('post.condition')}</label>
              <select value={form.condition} onChange={e => set('condition', e.target.value)}>
                {meta.conditions.map(c => <option key={c} value={c}>{condName(c, lang)}</option>)}
              </select>
            </div>
            {(() => {
              const cat = (meta?.categories || []).find(c => Number(c.id) === Number(form.category_id));
              const specFields = cat ? (meta?.category_attrs?.[cat.slug] || []) : [];
              if (!specFields.length) return null;
              const upd = (key, val) => setForm(f2 => {
                const a = { ...(f2.attrs || {}) };
                if (val === '') delete a[key]; else a[key] = val;
                return { ...f2, attrs: a };
              });
              return (
                <div className="field">
                  <label>{t('post.specs')}</label>
                  <div className="spec-grid">
                    {specFields.map(fl => fl.type === 'select' ? (
                      <div className="field" key={fl.key}>
                        <label>{lang === 'ar' ? fl.label : (fl.en || fl.label)}</label>
                        <select value={form.attrs?.[fl.key] ?? ''} onChange={e => upd(fl.key, e.target.value)}>
                          <option value="">—</option>
                          {fl.options.map(o => <option key={o} value={o}>{o}</option>)}
                        </select>
                      </div>
                    ) : (
                      <div className="field" key={fl.key}>
                        <label>{lang === 'ar' ? fl.label : (fl.en || fl.label)}</label>
                        <input type="number" inputMode="numeric" min={fl.min} max={fl.max}
                          value={form.attrs?.[fl.key] ?? ''} onChange={e => upd(fl.key, e.target.value === '' ? '' : Number(e.target.value))} />
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}
            <div className="field">
              <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                {t('post.desc')}
                <button type="button" className="btn btn-ghost btn-sm" onClick={insertTemplate}>{t('post.smart.descTemplate')}</button>
              </label>
              <textarea rows="5" value={form.description} onChange={e => set('description', e.target.value)}
                placeholder={t('post.descPh')} />
            </div>
            {!step2ok && <div className="hint" role="status">{t('post.missing').replace('%fields', step2Missing.join('، '))}</div>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-ghost" onClick={() => setStep(1)}>{t('post.prev')}</button>
              <button className="btn btn-primary" style={{ flex: 1 }} disabled={!step2ok} onClick={() => setStep(3)}>{t('post.next')}</button>
            </div>
          </>
        )}
        {step === 3 && (
          <>
            <div className="field">
              <label>{t('post.gov')}</label>
              <select value={form.governorate} onChange={e => set('governorate', e.target.value)} data-field="governorate" aria-invalid={!!(errs && errs.some(x => x.field === 'governorate'))}>
                <option value="">{t('post.govPh')}</option>
                {meta.governorates.map(g => <option key={g} value={g}>{govName(g, lang)}</option>)}
              </select>
              <FieldErr field="governorate" />
            </div>
            <div className="field">
              <label>{t('post.city')}</label>
              <input value={form.city} onChange={e => set('city', e.target.value)} placeholder={t('post.cityPh')} />
            </div>
            <div className="panel" style={{ background: 'var(--bg)', boxShadow: 'none' }}>
              <b>{t('post.review')}</b>
              <div style={{ fontSize: '.9rem', marginTop: 6 }}>
                {cat?.icon} {cat ? catName(cat, lang) : ''} · {form.title || '—'} · {formatPrice(Number(form.price) || 0)}
                {form.negotiable ? t('post.negotiable.short') : ''} · {condName(form.condition, lang)} · {govName(form.governorate, lang) || '—'} · {form.images.length} {t('post.photos')}
              </div>
            </div>
            <p style={{ fontSize: '.8rem', color: 'var(--muted)' }}>
              {t('post.agree')} <a href="#/safety">{t('nav.safety')}</a>.
            </p>
            {!step3ok && <div className="hint" role="status">{t('post.missing').replace('%fields', step3Missing.join('، '))}</div>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-ghost" onClick={() => setStep(2)}>{t('post.prev')}</button>
              <button className="btn btn-primary" style={{ flex: 1 }} disabled={!step3ok || busy || uploading} onClick={publish}>
                {busy ? t('post.publishing') : uploading ? t('post.img.uploading') : editing ? t('post.saveBtn') : t('post.publishBtn')}
              </button>
            </div>
          </>
        )}
      </div>
      {gate && (
        <div className="gate-back" role="dialog" aria-modal="true" aria-label={t('post.gate.title')}>
          <div className="gate-card">
            <div className="gate-head">
              <b>{t('post.gate.title')}</b>
              <button type="button" className="gate-x" aria-label={t('post.gate.close')} onClick={() => setGate(false)}>✕</button>
            </div>
            <p className="hint">{t('post.gate.hint')}</p>
            <Login onDone={() => { setGate(false); setResumePublish(true); }} />
          </div>
        </div>
      )}
    </div>
  );
}
