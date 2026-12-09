import React, { useEffect, useRef, useState } from 'react';
import { api, formatPrice } from './api.js';

// Floating help assistant (back by user request): the launcher floats at the bottom corner, clear of the tabbar and the install bar. Read-only: answers how-to questions and finds listings. Lucide "sparkles" icon, inline.
export default function Assistant() {
  const [open, setOpen] = useState(false);
  // The launcher floats above whatever is docked at the bottom (mobile tabbar, install bar):
  // measure them and lift the launcher clear, so it never covers a button or the banner.
  const [lift, setLift] = useState(88);
  const [hidden, setHidden] = useState(false);
  // A floating launcher sits on top of whatever scrolls past it. It steps aside while the page is
  // scrolling down and on the chat thread (where the composer and camera button live).
  const [scrolledAway, setScrolledAway] = useState(false);
  useEffect(() => {
    let last = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      if (y > last + 6) setScrolledAway(true);
      else if (y < last - 6 || y < 40) setScrolledAway(false);
      last = y;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  useEffect(() => {
    const update = () => {
      let base = 20, hide = false;
      const tab = document.querySelector('.tabbar');
      if (tab && getComputedStyle(tab).display !== 'none') {
        const tr = tab.getBoundingClientRect();
        // On tablet widths the same tabbar is laid out along the TOP of the page. Lifting the
        // launcher above it then threw it up over the header; only a bottom-docked bar counts.
        if (tr.top > window.innerHeight / 2) base = Math.max(base, window.innerHeight - tr.top + 8);
      }
      // The install prompt is a row inside the page now, not a docked bar, so the launcher no
      // longer needs to move for it (it used to lift itself above it, and with the inline row that
      // threw it up over the header).
      // Never sit on a field or a button: if the launcher's own box intersects an input, a select,
      // a textarea or a button of the page, it steps aside until the page moves.
      const rtlNow = getComputedStyle(document.documentElement).direction === 'rtl';
      const size = 52, inset = 14;
      const fab = {
        top: window.innerHeight - base - size,
        bottom: window.innerHeight - base,
        left: rtlNow ? window.innerWidth - inset - size : inset,
        right: rtlNow ? window.innerWidth - inset : inset + size,
      };
      const hit = [...document.querySelectorAll('main input, main select, main textarea, main button, main a.btn')].some((e) => {
        const r = e.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return false;
        return !(r.bottom < fab.top || r.top > fab.bottom || r.right < fab.left || r.left > fab.right);
      });
      setLift(base);
      setHidden(hide || hit);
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
      <button className="assist-fab" style={{ bottom: `calc(${lift}px + env(safe-area-inset-bottom))`, display: (hidden || scrolledAway || location.hash.startsWith('#/chat/') || location.hash.startsWith('#/admin')) && !open ? 'none' : undefined }} aria-label="المساعد" title="المساعد" onClick={() => setOpen(o => !o)}>{Spark}</button>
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
