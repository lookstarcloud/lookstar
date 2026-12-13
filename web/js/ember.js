// Hero: a molten copper arc with embers rising off it. Each online node is a brighter ember riding the arc;
// every report your own node sends throws a spark. Time-based (not frame-based), paused off-screen.
export function startEmber(canvas) {
  const ctx = canvas.getContext('2d', { alpha: false });
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let w = 0, h = 0, dpr = 1, cx = 0, cy = 0, R = 0, thick = 0;
  let nodes = 0;
  const sparks = [];
  const motes = [];
  const rnd = (a, b) => a + Math.random() * (b - a);

  function size() {
    const r = canvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    w = Math.max(1, r.width); h = Math.max(1, r.height);
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const narrow = w < 760;
    cx = narrow ? w * 0.55 : w * 0.66;
    cy = narrow ? h * 0.62 : h * 0.98;
    R = narrow ? w * 0.78 : Math.min(w * 0.46, h * 0.92);
    thick = Math.max(36, R * 0.2);
    const want = narrow ? 40 : 90;
    motes.length = 0;
    for (let i = 0; i < want; i++) motes.push(newMote(true));
  }
  // a point on the visible upper arc (angle from ~200° to ~340°)
  const onArc = (t, off = 0) => { const a = Math.PI * (1.08 + 0.84 * t); return [cx + Math.cos(a) * (R + off), cy + Math.sin(a) * (R + off), a]; };
  function newMote(anyY) {
    const [x, y] = onArc(Math.random(), rnd(-thick * 0.5, thick * 0.5));
    return { x, y: anyY ? y - rnd(0, h * 0.6) : y, vx: rnd(-8, 8), vy: rnd(-26, -10), life: rnd(0.4, 1), r: rnd(0.6, 1.8), seed: Math.random() * 10 };
  }

  function drawArc(t) {
    // body: several strokes from dark to light give the molten-metal volume
    const layers = [
      [thick * 1.25, 'rgba(60, 18, 4, 0.9)'],
      [thick, '#2a0f05'],
    ];
    ctx.lineCap = 'round';
    for (const [lw, c] of layers) { ctx.beginPath(); ctx.arc(cx, cy, R, Math.PI * 1.02, Math.PI * 1.98); ctx.lineWidth = lw; ctx.strokeStyle = c; ctx.stroke(); }
    // copper gradient that slowly slides along the arc
    const sweep = (t * 0.06) % 1;
    const gx = cx + Math.cos(Math.PI * (1.1 + sweep * 0.8)) * R;
    const g = ctx.createRadialGradient(gx, cy - R * 0.9, 0, gx, cy - R * 0.9, R * 1.3);
    g.addColorStop(0, '#ffd3a8'); g.addColorStop(0.18, '#ff8a3d'); g.addColorStop(0.45, '#c2410c'); g.addColorStop(0.8, '#3b1306'); g.addColorStop(1, '#1a0904');
    ctx.beginPath(); ctx.arc(cx, cy, R, Math.PI * 1.02, Math.PI * 1.98); ctx.lineWidth = thick * 0.86; ctx.strokeStyle = g; ctx.stroke();
    // inner and outer rims catch light
    ctx.globalCompositeOperation = 'lighter';
    for (const [off, a] of [[-thick * 0.36, 0.5], [thick * 0.34, 0.28]]) {
      const rg = ctx.createLinearGradient(cx - R, 0, cx + R, 0);
      const p = 0.5 + Math.sin(t * 0.35) * 0.3;
      rg.addColorStop(Math.max(0, p - 0.25), 'rgba(255,140,60,0)');
      rg.addColorStop(p, `rgba(255,214,170,${a})`);
      rg.addColorStop(Math.min(1, p + 0.25), 'rgba(255,140,60,0)');
      ctx.beginPath(); ctx.arc(cx, cy, R + off, Math.PI * 1.04, Math.PI * 1.96); ctx.lineWidth = Math.max(2, thick * 0.05); ctx.strokeStyle = rg; ctx.stroke();
    }
    // glow
    const glow = ctx.createRadialGradient(cx, cy - R, R * 0.2, cx, cy - R * 0.4, R * 1.4);
    glow.addColorStop(0, 'rgba(255,107,31,0.10)'); glow.addColorStop(1, 'rgba(255,107,31,0)');
    ctx.fillStyle = glow; ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
  }

  function drawNodes(t) {
    const n = Math.min(nodes, 60);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < n; i++) {
      const u = ((i / Math.max(1, n)) + t * 0.012 * (1 + (i % 3) * 0.3)) % 1;
      const [x, y] = onArc(u, Math.sin(t * 0.7 + i) * thick * 0.25);
      const r = 3 + Math.sin(t * 3 + i * 1.7) * 0.8;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r * 6);
      g.addColorStop(0, 'rgba(255,236,210,0.95)'); g.addColorStop(0.25, 'rgba(255,150,70,0.6)'); g.addColorStop(1, 'rgba(255,107,31,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r * 6, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  function step(dt, t) {
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < motes.length; i++) {
      const m = motes[i];
      m.x += (m.vx + Math.sin(t + m.seed) * 6) * dt; m.y += m.vy * dt; m.life -= dt * 0.12;
      if (m.life <= 0 || m.y < -10) { motes[i] = newMote(false); continue; }
      const a = Math.max(0, Math.min(1, m.life)) * (0.55 + 0.45 * Math.sin(t * 6 + m.seed * 3));
      ctx.fillStyle = `rgba(255,${150 + Math.round(70 * m.life)},90,${a})`;
      ctx.beginPath(); ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2); ctx.fill();
    }
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.vy += 40 * dt; s.x += s.vx * dt; s.y += s.vy * dt; s.life -= dt * 1.1;
      if (s.life <= 0) { sparks.splice(i, 1); continue; }
      ctx.strokeStyle = `rgba(255,${180 + Math.round(60 * s.life)},120,${s.life})`;
      ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(s.x - s.vx * 0.04, s.y - s.vy * 0.04); ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  function frame(t, dt) {
    ctx.fillStyle = '#0b0907'; ctx.fillRect(0, 0, w, h);
    drawArc(t);
    drawNodes(t);
    step(dt, t);
    // keep the copy readable: darken behind the text column
    const sc = w >= 760 ? ctx.createLinearGradient(0, 0, w * 0.62, 0) : ctx.createLinearGradient(0, h * 0.3, 0, h * 0.85);
    sc.addColorStop(0, w >= 760 ? 'rgba(11,9,7,0.55)' : 'rgba(11,9,7,0)');
    sc.addColorStop(w >= 760 ? 1 : 0.35, 'rgba(11,9,7,' + (w >= 760 ? '0' : '0.6') + ')');
    if (w < 760) sc.addColorStop(1, 'rgba(11,9,7,0.75)');
    ctx.fillStyle = sc; ctx.fillRect(0, 0, w, h);
    // fade the bottom into the page
    const fade = ctx.createLinearGradient(0, h * 0.55, 0, h);
    fade.addColorStop(0, 'rgba(11,9,7,0)'); fade.addColorStop(1, 'rgba(11,9,7,0.92)');
    ctx.fillStyle = fade; ctx.fillRect(0, h * 0.55, w, h * 0.45);
  }

  let last = performance.now(), raf = 0, visible = true;
  const loop = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    frame(now / 1000, dt);
    raf = visible && !document.hidden ? requestAnimationFrame(loop) : 0;
  };
  const resume = () => { if (!raf && visible && !document.hidden && !reduce) { last = performance.now(); raf = requestAnimationFrame(loop); } };
  const checkVis = () => { const r = canvas.getBoundingClientRect(); const v = r.bottom > 0 && r.top < innerHeight; if (v !== visible) { visible = v; resume(); } };

  size();
  addEventListener('resize', () => { size(); if (reduce || !raf) frame(performance.now() / 1000, 0); }, { passive: true });
  addEventListener('scroll', checkVis, { passive: true });
  document.addEventListener('visibilitychange', resume);
  if (reduce) frame(1, 0); else resume();

  return {
    setNodes(n) { nodes = Math.max(0, n | 0); if (reduce) frame(1, 0); },
    burst(n = 18) {
      if (reduce) return;
      const [x, y] = onArc(Math.random(), -thick * 0.4);
      for (let i = 0; i < n; i++) sparks.push({ x, y, vx: rnd(-120, 120), vy: rnd(-180, -40), life: rnd(0.6, 1) });
    },
  };
}
