// Preload for tests: freezes the clock at FAKE_NOW (ISO). Usage: node -r ./tests/fake-clock.cjs server.js
const T0 = Date.parse(process.env.FAKE_NOW || ''); if (!Number.isNaN(T0)) {
  const Real = Date, off = T0 - Real.now();
  class D extends Real { constructor(...a) { if (a.length === 0) super(Real.now() + off); else super(...a); } static now() { return Real.now() + off; } }
  global.Date = D;
}
