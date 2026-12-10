import React, { useContext, useState } from 'react';
import { api, setToken } from '../api.js';
import { MetaCtx, UserCtx } from '../App.jsx';
import { toast, nav } from '../ui.jsx';
import { useLang, govName } from '../i18n.jsx';

const DEMO_ACCOUNTS = [
  { name: 'سارة محمود', phone: '01110000001', pin: '1234', role: 'lg.role.sara' },
  { name: 'أحمد حسن', phone: '01110000002', pin: '1234', role: 'lg.role.ahmed' },
  { name: 'محمد علي', phone: '01110000003', pin: '1234', role: 'lg.role.mohamed' },
  { name: 'منى إبراهيم', phone: '01110000004', pin: '1234', role: 'lg.role.mona' },
  { name: 'أدمن السوق', phone: '01000000000', pin: '0000', role: 'lg.role.admin' },
];

// P0-3: the same screen is reused as the gate on the publish form, so a visitor can fill all three
// steps before being asked to sign in. With no `onDone` it behaves exactly as it always has.
export default function Login({ onDone }) {
  const meta = useContext(MetaCtx);
  const { refreshUser } = useContext(UserCtx);
  const { lang, t } = useLang();
  const demoOn = meta?.demo !== false;
  const [mode0, setMode] = useState('demo'); // demo | login | register | forgot
  const [regStep, setRegStep] = useState(1);
  const [regCode, setRegCode] = useState('');
  const [regDemo, setRegDemo] = useState('');
  const mode = !demoOn && mode0 === 'demo' ? 'login' : mode0;
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [governorate, setGovernorate] = useState('');
  const [rc, setRc] = useState(null);          // recovery code shown once after sign-up
  const [pending, setPending] = useState(null);
  const [fgStep, setFgStep] = useState(1);
  const [fgCode, setFgCode] = useState('');
  const [fgDemo, setFgDemo] = useState('');
  const [fgRc, setFgRc] = useState('');
  const [fgMode, setFgMode] = useState('sms');   // sms | recovery
  const [fgPin, setFgPin] = useState('');

  const finish = (data) => {
    setToken(data.token);
    refreshUser();
    toast(t('lg.welcome', { name: data.user?.name || '' }));
    // inside the publish gate the caller continues the flow; from #/login the route moves as before
    if (onDone) { onDone(data); return; }
    nav('/');
  };

  // An admin with a second factor gets a challenge instead of a session: the PIN alone is not enough
  // for an account that can suspend people. The code step below finishes the sign-in.
  const [twoFactor, setTwoFactor] = useState(null); // {challenge}
  const [tfCode, setTfCode] = useState('');

  const doLogin = async (p, pn) => {
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: { phone: p, pin: pn } });
      if (data && data.two_factor_required) {
        setTwoFactor({ challenge: data.challenge });
        setTfCode('');
        return;
      }
      finish(data);
    } catch (e) { toast(e && e.status === 429 ? t('lg.locked') : t('lg.badCreds'), true); }
  };

  const doTwoFactor = async () => {
    try {
      finish(await api('/api/auth/2fa', { method: 'POST', body: { challenge: twoFactor.challenge, code: tfCode } }));
    } catch (e) {
      toast(e && e.status === 401 ? t('lg.badCode') : t('lg.badInput'), true);
    }
  };

  // Signing up with a number is a claim that the number is yours, so the server wants a code sent to
  // that phone before the account exists. Step 1 asks for the code, step 2 creates the account with it.
  const sendRegCode = async () => {
    try {
      const d = await api('/api/auth/otp/start', { method: 'POST', body: { phone } });
      setRegStep(2);
      setRegDemo(d.demo_code || '');
      toast(`${t('lg.codeSent')} ${phone}`);
    } catch (e) {
      toast(e.status === 429 ? t('lg.locked') : t('lg.badInput'), true);
    }
  };

  const doRegister = async () => {
    try {
      const d = await api('/api/auth/register', { method: 'POST', body: { name, phone, pin, governorate, code: regCode } });
      if (d.recovery_code) { setPending(d); setRc(d.recovery_code); } else finish(d);
    } catch (e) {
      toast(e.status === 409 ? t('lg.conflict') : t('lg.badInput'), true);
    }
  };

  const fgStart = async () => {
    try { const d = await api('/api/auth/recover/start', { method: 'POST', body: { phone } }); setFgDemo(d.demo_code || ''); setFgStep(2); }
    catch (e) { toast(e.status === 429 ? t('lg.locked') : t('lg.badInput'), true); }
  };
  const fgConfirm = async () => {
    try {
      const body = fgMode === 'sms' ? { phone, code: fgCode, new_pin: fgPin } : { phone, recovery_code: fgRc, new_pin: fgPin };
      const d = await api('/api/auth/recover/confirm', { method: 'POST', body });
      toast(t('fg.done'));
      if (d.new_recovery_code) { setRc(d.new_recovery_code); setPending(null); } else { setMode('login'); setPin(''); setFgStep(1); setFgPin(''); setFgCode(''); }
    } catch (e) { toast(e.status === 429 ? t('lg.locked') : t('fg.bad'), true); }
  };

  if (rc) {
    return (
      <div className="container"><div className="form-card" role="alertdialog" aria-labelledby="rcT">
        <h2 id="rcT" style={{ textAlign: 'center', marginTop: 0 }}>{t('fg.rcTitle')}</h2>
        <p className="hint">{t('fg.rcBody')}</p>
        <div className="recovery-code" dir="ltr">{rc}</div>
        <button className="btn btn-ghost btn-block" onClick={() => { navigator.clipboard?.writeText(rc); toast(t('fg.copied')); }}>{t('fg.copy')}</button>
        <button className="btn btn-primary btn-block" style={{ marginTop: 10 }} onClick={() => { const d = pending; setRc(null); setPending(null); d ? finish(d) : setMode('login'); }}>{t('fg.saved')}</button>
      </div></div>
    );
  }

  return (
    <div className="container">
      <div className="form-card">
        <h2 style={{ textAlign: 'center', marginTop: 0 }}>{t('lg.title')}</h2>
        <div className="tabs" style={{ justifyContent: 'center' }}>
          {demoOn && <button className={mode === 'demo' ? 'active' : ''} onClick={() => setMode('demo')}>{t('lg.tab.demo')}</button>}
          <button className={mode === 'login' ? 'active' : ''} onClick={() => setMode('login')}>{t('lg.tab.login')}</button>
          <button className={mode === 'register' ? 'active' : ''} onClick={() => setMode('register')}>{t('lg.tab.register')}</button>
        </div>

        {mode === 'demo' && (
          <>
            <p style={{ textAlign: 'center', color: 'var(--muted)', fontSize: '.88rem' }}>
              {t('lg.demoHint')} <span className="demo-tag">{t('lg.demoTag')}</span>
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {DEMO_ACCOUNTS.map(a => (
                <button key={a.phone} className="btn btn-ghost" style={{ justifyContent: 'flex-start', gap: 12, padding: '12px 14px' }}
                  onClick={() => doLogin(a.phone, a.pin)}>
                  <span className="avatar" style={{ width: 40, height: 40, fontSize: '1rem' }}>{a.name[0]}</span>
                  <span style={{ textAlign: 'start' }}>
                    <b>{a.name}</b>
                    <div style={{ fontSize: '.78rem', color: 'var(--muted)' }}>{t(a.role)}</div>
                  </span>
                </button>
              ))}
            </div>
          </>
        )}

        {mode === 'login' && (
          <>
            <div className="field">
              <label>{t('lg.phone')}</label>
              <input value={phone} onChange={e => setPhone(e.target.value)} placeholder="01xxxxxxxxx" maxLength={11} inputMode="numeric" />
            </div>
            <div className="field">
              <label>{t('lg.pin')}</label>
              <input value={pin} onChange={e => setPin(e.target.value)} maxLength={6} inputMode="numeric" type="password" />
              <div className="hint">{t('lg.pinHint')}</div>
            </div>
            {twoFactor ? (
              <div className="stack">
                <div className="hint">{t('lg.twoFactorNote')}</div>
                <input className="input" inputMode="numeric" maxLength={6} placeholder="000000" value={tfCode} onChange={(e) => setTfCode(e.target.value.replace(/\D/g, ''))} />
                <button className="btn btn-primary btn-block" disabled={tfCode.length !== 6} onClick={doTwoFactor}>{t('lg.twoFactorBtn')}</button>
              </div>
            ) : (
              <button className="btn btn-primary btn-block" disabled={phone.length !== 11 || (pin.length !== 4 && pin.length !== 6)} onClick={() => doLogin(phone, pin)}>{t('lg.loginBtn')}</button>
            )}
            <button className="btn btn-ghost btn-block" style={{ marginTop: 8 }} onClick={() => { setMode('forgot'); setFgStep(1); }}>{t('fg.forgot')}</button>
          </>
        )}

        {mode === 'register' && (
          <>
            <div className="field">
              <label>{t('lg.name')}</label>
              <input value={name} onChange={e => setName(e.target.value)} placeholder={t('lg.namePh')} />
            </div>
            <div className="field">
              <label>{t('lg.phone')}</label>
              <input value={phone} onChange={e => setPhone(e.target.value)} placeholder="01xxxxxxxxx" maxLength={11} inputMode="numeric" />
              <div className="hint">{t('lg.otpNote')} <span className="demo-tag">{t('lg.otpTag')}</span></div>
            </div>
            <div className="field">
              <label>{t('lg.pinNew')}</label>
              <input value={pin} onChange={e => setPin(e.target.value)} maxLength={6} inputMode="numeric" type="password" />
            </div>
            <div className="field">
              <label>{t('lg.gov')}</label>
              <select value={governorate} onChange={e => setGovernorate(e.target.value)}>
                <option value="">{t('lg.govPh')}</option>
                {(meta?.governorates || []).map(g => <option key={g} value={g}>{govName(g, lang)}</option>)}
              </select>
            </div>
            {regStep === 1 ? (
              <button className="btn btn-primary btn-block" disabled={!name.trim() || phone.length !== 11 || pin.length !== 6} onClick={sendRegCode}>{t('lg.sendCode')}</button>
            ) : (
              <>
                <div className="field">
                  <label>{t('lg.code')}</label>
                  <input value={regCode} onChange={e => setRegCode(e.target.value.replace(/[^0-9]/g, ''))} maxLength={4} inputMode="numeric" placeholder="0000" />
                  <div className="hint">{t('lg.codeNote')}{regDemo ? ` (${t('lg.otpTag')}: ${regDemo})` : ''}</div>
                </div>
                <button className="btn btn-primary btn-block" disabled={regCode.length !== 4} onClick={doRegister}>{t('lg.registerBtn')}</button>
                <button className="btn btn-ghost btn-block" onClick={() => { setRegStep(1); setRegCode(''); }}>{t('lg.changePhone')}</button>
              </>
            )}
          </>
        )}

        {mode === 'forgot' && (
          <>
            <h3 style={{ marginTop: 0 }}>{t('fg.title')}</h3>
            <div className="tabs" style={{ justifyContent: 'center' }}>
              <button className={fgMode === 'sms' ? 'active' : ''} onClick={() => { setFgMode('sms'); setFgStep(1); }}>{t('fg.viaPhone')}</button>
              <button className={fgMode === 'recovery' ? 'active' : ''} onClick={() => { setFgMode('recovery'); setFgStep(2); }}>{t('fg.viaCode')}</button>
            </div>
            <div className="field"><label>{t('lg.phone')}</label>
              <input value={phone} onChange={e => setPhone(e.target.value)} placeholder="01xxxxxxxxx" maxLength={11} inputMode="numeric" /></div>
            {fgMode === 'sms' && fgStep === 1 && <button className="btn btn-primary btn-block" disabled={phone.length !== 11} onClick={fgStart}>{t('fg.sendCode')}</button>}
            {fgStep === 2 && (
              <>
                {fgMode === 'sms' && <>
                  {fgDemo && <p className="hint">{t('fg.demoCode')} <b dir="ltr">{fgDemo}</b> <span className="demo-tag">{t('lg.otpTag')}</span></p>}
                  <div className="field"><label>{t('fg.code')}</label><input value={fgCode} onChange={e => setFgCode(e.target.value)} maxLength={6} inputMode="numeric" /></div></>}
                {fgMode === 'recovery' && <div className="field"><label>{t('fg.rcLabel')}</label><input dir="ltr" value={fgRc} onChange={e => setFgRc(e.target.value)} placeholder="XXXX-XXXX-XXXX" maxLength={14} /><div className="hint">{t('fg.rcHint')}</div></div>}
                <div className="field"><label>{t('lg.pinNew')}</label><input value={fgPin} onChange={e => setFgPin(e.target.value)} maxLength={6} inputMode="numeric" type="password" /></div>
                <button className="btn btn-primary btn-block" disabled={phone.length !== 11 || fgPin.length !== 6 || (fgMode === 'sms' ? fgCode.length !== 6 : fgRc.replace(/[^A-Za-z0-9]/g, '').length !== 12)} onClick={fgConfirm}>{t('fg.reset')}</button>
              </>
            )}
            <button className="btn btn-ghost btn-block" style={{ marginTop: 8 }} onClick={() => setMode('login')}>{t('fg.back')}</button>
          </>
        )}
      </div>
    </div>
  );
}
