// Hero: a glossy molten-copper ring rising in front of the wordmark. Drawn as many thin elliptical arcs across
// the tube's cross-section, each shaded by a fresnel rim + two specular bands, lit by a light that drifts in time.
// Each online node is a bright ember riding the ring; a report from your own node throws sparks.
// Time-based, capped DPR, paused off-screen and in hidden tabs, one still frame under reduced motion.

const STOPS = [
  [0.0, [16, 6, 3, 0.94]],
  [0.3, [92, 24, 6, 0.96]],
  [0.55, [214, 66, 12, 1]],
  [0.75, [255, 112, 38, 1]],
  [0.9, [255, 186, 130, 1]],
  [1.0, [255, 244, 234, 1]],
];
function shade(v) {
  v = Math.max(0, Math.min(1, v));
  for (let i = 1; i < STOPS.length; i++) {
    const [p1, c1] = STOPS[i];
    if (v <= p1) {
      const [p0, c0] = STOPS[i - 1];
      const f = (v - p0) / (p1 - p0);
      const c = c0.map((x, k) => x + (c1[k] - x) * f);
      return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${c[3].toFixed(3)})`;
    }
  }
  return 'rgb(255,244,234)';
}

export function startRing(canvas, { tube = true } = {}) {
  const api = { setNodes() {}, burst() {} };
  if (!canvas || !canvas.getContext) return api;
  const ctx = canvas.getContext('2d');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let w = 0, h = 0, dpr = 1, geo = null;
  let nodes = 0, sparks = [], visible = true, raf = 0, last = performance.now();
  const motes = Array.from({ length: 26 }, () => ({ a: Math.random(), s: Math.random(), v: 0.02 + Math.random() * 0.05, r: 0.6 + Math.random() * 1.4 }));

  function size() {
    const r = canvas.getBoundingClientRect();
    w = r.width; h = r.height;
    dpr = Math.min(devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const narrow = w < 760;
    geo = narrow
      ? { cx: w * 0.5, cy: h * 0.98, rx: w * 0.62, ry: h * 0.72, t: Math.max(46, w * 0.17) }
      : { cx: w * 0.5, cy: h * 1.1, rx: w * 0.355, ry: h * 0.7, t: Math.max(80, w * 0.125) };
  }

  // point on the ring's ridge at angle a (π..2π is the top half) and cross-section s (0 outer … 1 inner)
  const pt = (a, s, breathe) => {
    const o = (0.5 - s) * geo.t;
    return [geo.cx + (geo.rx + o) * Math.cos(a), geo.cy + (geo.ry * breathe + o * 0.92) * Math.sin(a)];
  };

  function frame(now) {
    const t = now / 1000;
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    ctx.clearRect(0, 0, w, h);
    const { cx, cy, rx, ry, t: T } = geo;
    const breathe = 1 + Math.sin(t * 0.5) * 0.012;

    if (tube) {
    // warm haze under the ring
    const hz = ctx.createRadialGradient(cx, cy - ry * 0.35, 0, cx, cy - ry * 0.35, rx * 1.2);
    hz.addColorStop(0, 'rgba(255,90,20,0.22)'); hz.addColorStop(0.5, 'rgba(140,36,6,0.10)'); hz.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = hz; ctx.fillRect(0, 0, w, h);

    // light drifts left↔right along the ring
    const lx = cx + rx * 0.55 * Math.sin(t * 0.23 + 0.6);
    const N = 46;
    const lw = (T / N) * 2.1;
    ctx.lineCap = 'butt';
    for (let k = 0; k < N; k++) {
      const s = k / (N - 1);
      const th = (s - 0.5) * Math.PI;
      const fres = Math.pow(Math.abs(Math.sin(th)), 3);
      const spec1 = Math.exp(-Math.pow((s - 0.24) / 0.05, 2));
      const spec2 = Math.exp(-Math.pow((s - 0.8) / 0.035, 2)) * 0.7;
      const base = 0.16 + 0.48 * fres;
      const o = (0.5 - s) * T;
      const ex = rx + o, ey = ry * breathe + o * 0.92;
      const g = ctx.createLinearGradient(cx - ex, 0, cx + ex, 0);
      for (let j = 0; j <= 8; j++) {
        const x = cx - ex + (2 * ex * j) / 8;
        const near = Math.exp(-Math.pow((x - lx) / (rx * 0.42), 2));
        const edge = Math.min(1, Math.abs(j - 4) / 4); // ends of the arc fall into shadow a bit
        const v = (base * (0.7 + 0.6 * near) + (spec1 + spec2) * (0.25 + 0.85 * near)) * (1 - edge * 0.25);
        g.addColorStop(j / 8, shade(v));
      }
      ctx.strokeStyle = g;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.ellipse(cx, cy, ex, ey, 0, Math.PI - 0.25, 2 * Math.PI + 0.25);
      ctx.stroke();
    }

    // thin inner glass edge
    ctx.strokeStyle = 'rgba(255,210,170,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.ellipse(cx, cy, rx - T * 0.5 - 6, ry * breathe - T * 0.46 - 6, 0, Math.PI - 0.2, 2 * Math.PI + 0.2); ctx.stroke();

    }

    // node embers ride the ridge
    const n = Math.min(nodes, 40);
    for (let i = 0; i < n; i++) {
      const a = Math.PI + ((i / Math.max(1, n) + t * 0.018) % 1) * Math.PI;
      const [x, y] = pt(a, 0.18, breathe);
      const pulse = 0.6 + 0.4 * Math.sin(t * 2.2 + i * 1.7);
      const gl = ctx.createRadialGradient(x, y, 0, x, y, 16);
      gl.addColorStop(0, `rgba(255,240,220,${0.95 * pulse})`); gl.addColorStop(0.3, `rgba(255,120,40,${0.5 * pulse})`); gl.addColorStop(1, 'rgba(255,90,20,0)');
      ctx.fillStyle = gl; ctx.beginPath(); ctx.arc(x, y, 16, 0, 7); ctx.fill();
    }

    // motes drifting up off the ring
    for (const m of motes) {
      if (!reduce) { m.s += m.v * dt; if (m.s > 1) { m.s = 0; m.a = Math.random(); } }
      const [x0, y0] = pt(Math.PI + m.a * Math.PI, 0, breathe);
      const y = y0 - m.s * h * 0.35, x = x0 + Math.sin(t + m.a * 9) * 8;
      ctx.fillStyle = `rgba(255,150,80,${(1 - m.s) * 0.7})`;
      ctx.beginPath(); ctx.arc(x, y, m.r, 0, 7); ctx.fill();
    }

    // sparks
    sparks = sparks.filter((p) => (p.life -= dt) > 0);
    for (const p of sparks) {
      p.vy += 160 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
      ctx.fillStyle = `rgba(255,${150 + ((p.life * 100) | 0)},90,${Math.min(1, p.life * 1.6)})`;
      ctx.beginPath(); ctx.arc(p.x, p.y, 1.6, 0, 7); ctx.fill();
    }

    if (!reduce && visible) raf = requestAnimationFrame(frame);
  }

  function start() { cancelAnimationFrame(raf); last = performance.now(); raf = requestAnimationFrame(frame); }
  size();
  addEventListener('resize', () => { size(); if (reduce) frame(performance.now()); }, { passive: true });
  const check = () => {
    const r = canvas.getBoundingClientRect();
    const v = !document.hidden && r.bottom > 0 && r.top < innerHeight;
    if (v && !visible) { visible = true; if (!reduce) start(); }
    visible = v;
  };
  addEventListener('scroll', check, { passive: true });
  document.addEventListener('visibilitychange', check);
  if (reduce) frame(performance.now()); else start();

  api.setNodes = (n) => { nodes = n | 0; if (reduce) frame(performance.now()); };
  api.burst = (count = 20) => {
    if (reduce || !geo) return;
    for (let i = 0; i < count; i++) {
      const [x, y] = pt(Math.PI + Math.random() * Math.PI, 0.1, 1);
      sparks.push({ x, y, vx: (Math.random() - 0.5) * 220, vy: -80 - Math.random() * 200, life: 0.6 + Math.random() * 0.8 });
    }
  };
  return api;
}
