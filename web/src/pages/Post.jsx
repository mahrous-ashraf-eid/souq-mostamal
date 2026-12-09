import React, { useContext, useEffect, useRef, useState } from 'react';
import { api, processImage, formatPrice } from '../api.js';
import { MetaCtx, UserCtx } from '../App.jsx';
import { Spinner, toast, nav } from '../ui.jsx';
import { useLang, catName, govName, condName } from '../i18n.jsx';

// 3-step posting flow — the "simpler than OLX" priority: صوّر → سعّر → انشر
export default function Post({ id }) {
  const meta = useContext(MetaCtx);
  const { user } = useContext(UserCtx);
  const { t, lang } = useLang();
  const editing = !!id;
  const [step, setStep] = useState(1);
  const [busy, setBusy] = useState(false);
  const [priceHint, setPriceHint] = useState(null);
  const [smart, setSmart] = useState(null);
  const [dupes, setDupes] = useState([]);
  const [form, setForm] = useState({
    category_id: '', images: [], title: '', price: '', negotiable: true,
    condition: 'جيد', description: '', governorate: '', city: '',
    listing_type: 'sale', rent_period: 'day', rent_min: '', rent_max: '', rent_deposit: '', attrs: {},
  });

  useEffect(() => {
    if (user === undefined) return;
    if (!user) { toast(t('post.toast.login'), true); nav('/login'); return; }
  }, [user]);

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

  if (!meta || user === undefined) return <Spinner />;

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const addImages = async (files) => {
    const room = 8 - form.images.length;
    const picked = [...files].slice(0, room);
    for (const file of picked) {
      const dataUrl = await processImage(file);
      setForm(f => ({ ...f, images: [...f.images, dataUrl] }));
    }
    if (files.length > room) toast(t('post.toast.maximg'), true);
  };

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

  // A triple-tap on «انشر» used to create three identical listings: setBusy() is async, so every
  // click in the same tick passed the disabled check. The ref is checked synchronously instead.
  const publishing = useRef(false);
  const publish = async () => {
    if (publishing.current) return;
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
      toast(t('post.toast.err'), true);
    } finally { publishing.current = false; setBusy(false); }
  };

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

        {step === 1 && (
          <>
            <div className="field">
              <label>{t('post.category')}</label>
              <div className="cat-row" style={{ padding: 0, display: 'flex', flexWrap: 'wrap', overflow: 'visible' }}>
                {meta.categories.map(c => (
                  <button key={c.id} type="button"
                    className={'cat-chip' + (Number(form.category_id) === c.id ? ' active' : '')}
                    onClick={() => setForm(f2 => ({ ...f2, category_id: c.id, attrs: {} }))}>
                    <span className="ic">{c.icon}</span>{catName(c, lang)}
                  </button>
                ))}
              </div>
            </div>
            <div className="field">
              <label>{t('post.images')}</label>
              <div className="img-picker">
                {form.images.map((src, i) => (
                  <div className="img-thumb" key={i}>
                    <img src={src} alt="" />
                    <button type="button" onClick={() => set('images', form.images.filter((_, x) => x !== i))}>✕</button>
                  </div>
                ))}
                {form.images.length < 8 && (
                  <label className="img-add">
                    +
                    <input type="file" accept="image/*" multiple hidden
                      onChange={e => { addImages(e.target.files); e.target.value = ''; }} />
                  </label>
                )}
              </div>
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
              {[['sale', '🏷️ ' + t('rent.typeSale')], ['rent', '🔄 ' + t('rent.typeRent')], ['donate', t('don.type')]].map(([v, label]) => (
                <button type="button" key={v} className={'btn btn-sm ' + (form.listing_type === v ? 'btn-primary' : 'btn-ghost')}
                  onClick={() => { set('listing_type', v); if (v !== 'sale') set('negotiable', false); else set('negotiable', true); }}>{label}</button>
              ))}
            </div>
            {form.listing_type === 'rent' && <div className="hint">{t('rent.typeHint')}</div>}
            {form.listing_type === 'donate' && <div className="hint don-hint">{t('don.hint', { max: String(meta?.donate_max || 100) })}</div>}
          </div>
            <div className="field">
              <label>{t('post.adTitle')}</label>
              <input value={form.title} onChange={e => set('title', e.target.value)} maxLength={80}
                placeholder={cat ? `${t('post.titleExample')}${cat.icon} ...` : t('post.titlePh')} />
              <div className="hint">{form.title.length}/80</div>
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
              <input type="number" min={form.listing_type === 'donate' ? 1 : 0} max={form.listing_type === 'donate' ? (meta?.donate_max || 100) : undefined} value={form.price} onChange={e => set('price', e.target.value)} placeholder={form.listing_type === 'donate' ? '50' : '0'} />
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
              <select value={form.governorate} onChange={e => set('governorate', e.target.value)}>
                <option value="">{t('post.govPh')}</option>
                {meta.governorates.map(g => <option key={g} value={g}>{govName(g, lang)}</option>)}
              </select>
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
              <button className="btn btn-primary" style={{ flex: 1 }} disabled={!step3ok || busy} onClick={publish}>
                {busy ? t('post.publishing') : editing ? t('post.saveBtn') : t('post.publishBtn')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
