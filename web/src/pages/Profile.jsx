import React, { useContext, useRef, useState } from 'react';
import { api, getToken } from '../api.js';
import { MetaCtx, UserCtx } from '../App.jsx';
import { Avatar, toast } from '../ui.jsx';
import { useLang, govName } from '../i18n.jsx';

const MAX_AVATAR_BYTES = 10 * 1024 * 1024; // must match UPLOAD_MAX_BYTES in server/svg.js
// the sentence reads the limit out of that constant instead of restating it, so it cannot drift
const MAX_AVATAR_MB = Math.round(MAX_AVATAR_BYTES / (1024 * 1024));
const OK_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

// Profile: name, governorate and picture. The name and the governorate are what a buyer sees on
// every listing and in every chat, so both are edited here and saved with one explicit button.
export default function ProfilePanel() {
  const { user, refreshUser } = useContext(UserCtx);
  const meta = useContext(MetaCtx);
  const { t, lang } = useLang();
  const fileRef = useRef(null);
  const [name, setName] = useState(user?.name || '');
  const [gov, setGov] = useState(user?.governorate || '');
  const [avatar, setAvatar] = useState(user?.avatar || '');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(false);

  const govs = meta?.governorates || [];
  const dirty = name.trim() !== (user?.name || '') || gov !== (user?.governorate || '') || avatar !== (user?.avatar || '');
  const nameBad = name.trim().length < 2 || name.trim().length > 60;

  const pick = async (file) => {
    setErr(''); setSaved(false);
    if (!file) return;
    if (!OK_TYPES.includes(file.type)) { setErr(t('pf.badType')); return; }
    if (file.size > MAX_AVATAR_BYTES) { setErr(t('pf.badSize', { max: MAX_AVATAR_MB })); return; }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/uploads', { method: 'POST', headers: { Authorization: 'Bearer ' + getToken() }, body: fd });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.files?.[0]?.url) {
        // a HEIC photo gets the sentence that says what to change, not "the upload failed"
        setErr(data?.error === 'heic_not_supported' ? t('pf.heic') : t('pf.uploadErr'));
        return;
      }
      setAvatar(data.files[0].url);
    } catch { setErr(t('pf.uploadErr')); }
    finally { setUploading(false); if (fileRef.current) fileRef.current.value = ''; }
  };

  const save = async (extra) => {
    setErr(''); setSaved(false);
    if (nameBad) { setErr(t('pf.badName')); return; }
    setSaving(true);
    try {
      const body = { name: name.trim(), governorate: gov, avatar, ...(extra || {}) };
      await api('/api/me', { method: 'PUT', body });
      if (extra && extra.avatar !== undefined) setAvatar(extra.avatar);
      await refreshUser();
      setSaved(true);
      toast(t('pf.saved'));
    } catch (e) {
      const code = e?.data?.error;
      setErr(code === 'name must be 2-60 characters' ? t('pf.badName')
        : code === 'unknown governorate' ? t('pf.badGov')
        : t('pf.saveErr'));
    } finally { setSaving(false); }
  };

  const removeAvatar = async () => {
    setAvatar('');
    await save({ avatar: '' });
  };

  return (
    <div className="card" style={{ padding: 16, display: 'grid', gap: 18 }}>
      <div>
        <h3 style={{ marginTop: 0 }}>{t('pf.title')}</h3>
        <p style={{ color: 'var(--muted)', margin: 0 }}>{t('pf.hint')}</p>
      </div>

      <div className="field">
        <label>{t('pf.photo')}</label>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          <div style={{ width: 72, height: 72, borderRadius: '50%', overflow: 'hidden', background: 'var(--bg)', border: '1px solid var(--border)', display: 'grid', placeItems: 'center' }}>
            {avatar
              ? <img src={avatar} alt={t('pf.photo')} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              : <Avatar name={user?.name} />}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <label className="btn btn-ghost btn-sm" style={{ cursor: uploading ? 'wait' : 'pointer' }}>
              {uploading ? t('pf.uploading') : avatar ? t('pf.change') : t('pf.pick')}
              <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden
                disabled={uploading} onChange={e => pick(e.target.files?.[0])} />
            </label>
            {avatar && <button type="button" className="btn btn-ghost btn-sm" disabled={saving} onClick={removeAvatar}>{t('pf.remove')}</button>}
          </div>
        </div>
        <div className="hint">{t('pf.photoHint', { max: MAX_AVATAR_MB })}</div>
      </div>

      <div className="field">
        <label>{t('pf.name')} *</label>
        <input value={name} maxLength={60} onChange={e => { setName(e.target.value); setSaved(false); }}
          aria-invalid={nameBad ? 'true' : 'false'} />
        <div className="hint">{t('pf.nameHint')}</div>
      </div>

      <div className="field">
        <label>{t('pf.gov')}</label>
        <select value={gov} onChange={e => { setGov(e.target.value); setSaved(false); }}>
          <option value="">{t('pf.govPick')}</option>
          {govs.map(g => <option key={g} value={g}>{govName(g, lang)}</option>)}
        </select>
        <div className="hint">{t('pf.govHint')}</div>
      </div>

      {err && <div className="hint" role="alert" style={{ color: 'var(--danger, #b91c1c)' }}>{err}</div>}
      {saved && !dirty && <div className="hint" role="status">✓ {t('pf.saved')}</div>}
      {!dirty && !saved && <div className="hint" role="status">{t('pf.noChanges')}</div>}

      <button className="btn btn-primary" disabled={saving || uploading || !dirty || nameBad} onClick={() => save()}>
        {saving ? t('pf.saving') : t('pf.save')}
      </button>
    </div>
  );
}
