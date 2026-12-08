import React, { useEffect, useRef, useState } from 'react';
import { api, formatPrice } from './api.js';

// Floating help assistant (back by user request): the launcher floats at the bottom corner, clear of the tabbar and the install bar. Read-only: answers how-to questions and finds listings. Lucide "sparkles" icon, inline.
export default function Assistant() {
  const [open, setOpen] = useState(false);
  // The launcher floats above whatever is docked at the bottom (mobile tabbar, install bar):
  // measure them and lift the launcher clear, so it never covers a button or the banner.
  const [lift, setLift] = useState(88);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const update = () => {
      let base = 20, hide = false;
      const tab = document.querySelector('.tabbar');
      if (tab && getComputedStyle(tab).display !== 'none') base = Math.max(base, window.innerHeight - tab.getBoundingClientRect().top + 8);
      const bar = document.querySelector('.install-bar');
      if (bar) {
        const r = bar.getBoundingClientRect();
        const rtl = getComputedStyle(document.documentElement).direction === 'rtl';
        const fabL = rtl ? window.innerWidth - 14 - 52 : 14;
        if (r.height > 0 && r.right > fabL && r.left < fabL + 52) {
          // On phones the banner spans the whole width; lifting the launcher above it lands it
          // on top of page content (it covered a category chip on home). The banner is temporary,
          // so the launcher steps aside until it is dismissed, like the original app behaved.
          if (window.innerWidth <= 640) hide = true; else base = Math.max(base, window.innerHeight - r.top + 12);
        }
      }
      setLift(base);
      setHidden(hide);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(document.body);
    window.addEventListener('resize', update);
    const t = setInterval(update, 1000); // the install bar can appear after first paint
    return () => { ro.disconnect(); window.removeEventListener('resize', update); clearInterval(t); };
  }, []);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [msgs, setMsgs] = useState([{ from: 'bot', text: 'أهلاً! اسألني عن البيع والشراء والأمان، أو اكتب اسم حاجة وأدوّر لك عليها.', listings: [] }]);
  const [hints, setHints] = useState(['إزاي أبيع؟', 'إزاي أتجنب النصب؟', 'بكام آيفون 12؟']);
  const bodyRef = useRef(null);
  useEffect(() => { const e = bodyRef.current; if (e) e.scrollTop = e.scrollHeight; }, [msgs, open]);
  const ask = async (text) => {
    const t = String(text || q).trim(); if (!t || busy) return;
    setQ(''); setBusy(true); setMsgs(m => [...m, { from: 'me', text: t }]);
    try { const r = await api('/api/assistant', { method: 'POST', body: { q: t } }); setMsgs(m => [...m, { from: 'bot', text: r.answer, listings: r.listings || [] }]); if (r.hints) setHints(r.hints); }
    catch (e) { setMsgs(m => [...m, { from: 'bot', text: e.message || 'حصلت مشكلة، جرّب تاني', listings: [] }]); }
    finally { setBusy(false); }
  };
  const Spark = <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" /></svg>;
  return (
    <>
      <button className="assist-fab" style={{ bottom: `calc(${lift}px + env(safe-area-inset-bottom))`, display: hidden && !open ? 'none' : undefined }} aria-label="المساعد" title="المساعد" onClick={() => setOpen(o => !o)}>{Spark}</button>
      {open && (
        <div className="assist-panel" style={{ bottom: `calc(${lift + 62}px + env(safe-area-inset-bottom))` }} role="dialog" aria-label="المساعد">
          <div className="assist-head"><b>المساعد</b><button className="assist-x" onClick={() => setOpen(false)} aria-label="إغلاق">×</button></div>
          <div className="assist-body" ref={bodyRef}>
            {msgs.map((m, i) => (
              <div key={i} className={'assist-msg ' + m.from}>
                {m.text}
                {(m.listings || []).map(l => <a key={l.id} className="assist-link" href={'#/listing/' + l.id} onClick={() => setOpen(false)}>{l.title} {l.price ? '· ' + formatPrice(l.price) : ''}</a>)}
              </div>
            ))}
          </div>
          <div className="assist-hints">{hints.map(h => <button key={h} onClick={() => ask(h)}>{h}</button>)}</div>
          <form className="assist-form" onSubmit={e => { e.preventDefault(); ask(); }}>
            <input value={q} maxLength={120} onChange={e => setQ(e.target.value)} placeholder="اكتب سؤالك" />
            <button className="btn btn-cta btn-sm" disabled={busy}>إرسال</button>
          </form>
        </div>
      )}
    </>
  );
}
