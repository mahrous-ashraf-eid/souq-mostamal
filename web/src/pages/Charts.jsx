import React from 'react';

// Tiny local SVG charts (no library, no CDN). Colours come from CSS variables so dark mode works.
export function LineChart({ data, color = 'var(--primary)', height = 120, label }) {
  const w = 600, pad = 6, max = Math.max(1, ...data.map(x => x.n));
  const step = data.length > 1 ? (w - pad * 2) / (data.length - 1) : 0;
  const pts = data.map((x, i) => [pad + i * step, height - pad - (x.n / max) * (height - pad * 2)]);
  const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  const area = line + ` L ${pts[pts.length - 1][0].toFixed(1)} ${height - pad} L ${pad} ${height - pad} Z`;
  const total = data.reduce((a, x) => a + x.n, 0);
  return (
    <figure dir="ltr" style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${w} ${height}`} width="100%" role="img" aria-label={`${label}: ${total}`} preserveAspectRatio="none" style={{ display: 'block' }}>
        <path d={area} fill={color} opacity="0.12" />
        <path d={line} fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        {pts.map((p, i) => data[i].n > 0 && <circle key={i} cx={p[0]} cy={p[1]} r="3" fill={color}><title>{data[i].d}: {data[i].n}</title></circle>)}
      </svg>
      <figcaption style={{ display: 'flex', justifyContent: 'space-between', fontSize: '.75rem', color: 'var(--muted)' }}>
        <span>{data[0]?.d}</span><b style={{ color: 'var(--text, inherit)' }}>{label}: {total}</b><span>{data[data.length - 1]?.d}</span>
      </figcaption>
    </figure>
  );
}

export function FunnelChart({ steps }) {
  const max = Math.max(1, steps[0]?.n || 1);
  return (
    <div>
      {steps.map((s, i) => (
        <div key={s.label} style={{ margin: '8px 0' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '.85rem' }}>
            <span>{s.label}</span><b>{s.n}{i > 0 && steps[i - 1].n ? ` · ${Math.round((s.n / steps[i - 1].n) * 100)}%` : ''}</b>
          </div>
          <div style={{ background: 'var(--bg)', borderRadius: 8, height: 16, overflow: 'hidden' }}>
            <div style={{ width: `${(s.n / max) * 100}%`, background: 'var(--primary)', height: '100%', minWidth: s.n ? 4 : 0, opacity: 1 - i * 0.18 }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function BarList({ rows, color = 'var(--accent)' }) {
  const max = Math.max(1, ...rows.map(r => r.n));
  return rows.map(r => (
    <div key={r.label} style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '6px 0' }}>
      <span style={{ width: 120, fontSize: '.85rem' }}>{r.label}</span>
      <div style={{ flex: 1, background: 'var(--bg)', borderRadius: 8, height: 16, overflow: 'hidden' }}><div style={{ width: `${(r.n / max) * 100}%`, background: color, height: '100%', minWidth: r.n ? 4 : 0 }} /></div>
      <b style={{ width: 30 }}>{r.n}</b>
    </div>
  ));
}

const PALETTE = ['#2563eb', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#0ea5e9', '#ec4899', '#64748b'];

// Donut: share of each slice. Slices are SVG strokes on one circle (no library).
export function DonutChart({ slices, label }) {
  const total = slices.reduce((a, x) => a + x.n, 0);
  const r = 40, C = 2 * Math.PI * r; let off = 0;
  return (
    <figure style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap', justifyContent: 'center' }}>
      <svg viewBox="0 0 100 100" width="150" height="150" role="img" aria-label={`${label}: ${total}`}>
        <circle cx="50" cy="50" r={r} fill="none" stroke="var(--bg)" strokeWidth="16" />
        {total > 0 && slices.map((x, i) => { const len = (x.n / total) * C; const el = (
          <circle key={x.label} cx="50" cy="50" r={r} fill="none" stroke={PALETTE[i % PALETTE.length]} strokeWidth="16" strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-off} transform="rotate(-90 50 50)"><title>{x.label}: {x.n}</title></circle>); off += len; return el; })}
        <text x="50" y="55" textAnchor="middle" fontSize="16" fontWeight="800" fill="currentColor">{total}</text>
      </svg>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, fontSize: '.85rem', direction: 'inherit' }}>
        {slices.map((x, i) => <li key={x.label} style={{ margin: '3px 0' }}><span aria-hidden="true" style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: PALETTE[i % PALETTE.length], marginInlineEnd: 6 }} />{x.label} <bdi><b>{x.n}</b>{total ? ` · ${Math.round((x.n / total) * 100)}%` : ''}</bdi></li>)}
      </ul>
    </figure>
  );
}

// Vertical columns with a label under each one.
export function ColumnChart({ rows, color = 'var(--primary)', label }) {
  const w = 380, h = 140, pad = 10, max = Math.max(1, ...rows.map(r => r.n)), bw = (w - pad * 2) / Math.max(1, rows.length);
  return (
    <figure dir="ltr" style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${w} ${h + 22}`} width="100%" role="img" aria-label={label} style={{ display: 'block' }}>
        {rows.map((r, i) => { const bh = (r.n / max) * h; return (
          <g key={r.label}><rect x={pad + i * bw + bw * 0.15} y={h - bh} width={bw * 0.7} height={Math.max(r.n ? 2 : 0, bh)} rx="4" fill={color}><title>{r.label}: {r.n}</title></rect>
            <text x={pad + i * bw + bw / 2} y={h - bh - 4} textAnchor="middle" fontSize="11" fill="currentColor">{r.n || ''}</text>
            <text x={pad + i * bw + bw / 2} y={h + 14} textAnchor="middle" fontSize="11" fill="var(--muted)">{r.label.length > 7 ? r.label.slice(0, 6) + '…' : r.label}</text></g>); })}
      </svg>
    </figure>
  );
}

// Stacked columns: several series per bucket (e.g. users, listings, messages per day).
export function StackedBars({ days, series, label }) {
  const w = 600, h = 130, pad = 6, bw = (w - pad * 2) / Math.max(1, days.length);
  const totals = days.map((_, i) => series.reduce((a, s) => a + (s.data[i]?.n || 0), 0)); const max = Math.max(1, ...totals);
  return (
    <figure dir="ltr" style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${w} ${h}`} width="100%" role="img" aria-label={label} preserveAspectRatio="none" style={{ display: 'block' }}>
        {days.map((d, i) => { let y = h; return series.map((s, k) => { const n = s.data[i]?.n || 0; const bh = (n / max) * (h - 4); y -= bh; return n ? <rect key={d + k} x={pad + i * bw + bw * 0.12} y={y} width={bw * 0.76} height={bh} fill={s.color}><title>{d} · {s.label}: {n}</title></rect> : null; }); })}
      </svg>
      <figcaption style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: '.78rem', color: 'var(--muted)', justifyContent: 'center' }}>
        {series.map(s => <span key={s.label}><span aria-hidden="true" style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: s.color, marginInlineEnd: 5 }} />{s.label}</span>)}
      </figcaption>
    </figure>
  );
}

// Heatmap: rows = weekdays, columns = time blocks. Intensity is the share of the busiest cell.
export function Heatmap({ grid, rowLabels, colLabels, label }) {
  const max = Math.max(1, ...grid.flat());
  return (
    <div role="img" aria-label={label} dir="ltr" style={{ overflowX: 'auto' }}>
      <table style={{ borderCollapse: 'separate', borderSpacing: 3, width: '100%', fontSize: '.72rem', textAlign: 'center' }}>
        <thead><tr><th />{colLabels.map(c => <th key={c} style={{ fontWeight: 600, color: 'var(--muted)' }}>{c}</th>)}</tr></thead>
        <tbody>{grid.map((row, i) => (
          <tr key={i}><th style={{ fontWeight: 600, color: 'var(--muted)', textAlign: 'end', paddingInlineEnd: 6, whiteSpace: 'nowrap' }}>{rowLabels[i]}</th>
            {row.map((n, j) => <td key={j} title={`${rowLabels[i]} ${colLabels[j]}: ${n}`} style={{ height: 26, borderRadius: 6, background: n ? `color-mix(in srgb, var(--primary) ${Math.round(12 + (n / max) * 78)}%, transparent)` : 'var(--bg)', color: n / max > 0.55 ? '#fff' : 'var(--text, inherit)' }}>{n || ''}</td>)}</tr>))}</tbody>
      </table>
    </div>
  );
}
