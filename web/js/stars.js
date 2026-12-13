// Hero starfield in the logo's own shape: the uneven 8-point star from mark.svg, in ember, plus small
// twinkling dust. Layers sit at different depths and drift against the cursor. Time based, pauses when
// the hero is off screen or the tab is hidden, and draws one still frame for reduced motion.

// mark.svg star polygon, centred and scaled to -1..1
const SHAPE = [27.69, 1.30, 35.66, 17.87, 46.74, 12.43, 44.58, 24.59, 63.19, 27.62, 46.13, 35.66, 50.77, 46.14, 39.41, 44.58,
  36.24, 62.20, 28.34, 46.13, 16.95, 51.97, 19.42, 39.41, 0.81, 36.38, 17.87, 28.34, 12.83, 17.56, 24.59, 19.42]
  .map((v) => (v - 32) / 31);

// seeded random, so the sky is the same on every visit
function rng(seed) { return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646; }

export function startStars(canvas) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const hero = canvas.closest('.hero');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const r = rng(4663);

  // logo stars: in the band above the wordmark and down both sides of the ring, never behind letters or the card
  const SPOTS = [
    [0.05, 0.62, 20], [0.95, 0.58, 24], [0.89, 0.86, 14], [0.11, 0.88, 13], [0.37, 0.105, 11],
    [0.63, 0.095, 13], [0.19, 0.115, 8], [0.81, 0.11, 9], [0.025, 0.79, 9], [0.975, 0.73, 10],
  ];
  // phones: the open band between the wordmark and the card
  const SPOTS_M = [[0.12, 0.30, 13], [0.86, 0.35, 15], [0.52, 0.26, 9], [0.27, 0.46, 8], [0.74, 0.47, 10], [0.94, 0.25, 7]];
  const make = (list) => list.map(([x, y, s], i) => ({
    x, y, s, depth: 0.35 + r() * 0.65, rot: r() * Math.PI, spin: (r() - 0.5) * 0.12,
    phase: r() * Math.PI * 2, speed: 0.35 + r() * 0.5, hot: i % 3 === 0,
  }));
  const bigDesk = make(SPOTS), bigPhone = make(SPOTS_M);
  const dust = Array.from({ length: 90 }, () => ({
    x: r(), y: r(), s: 0.5 + r() * 1.3, depth: 0.1 + r() * 0.5,
    phase: r() * Math.PI * 2, speed: 0.6 + r() * 1.6, ember: r() < 0.28,
  }));

  let w = 0, h = 0, dpr = 1;
  function size() {
    dpr = Math.min(2, devicePixelRatio || 1);
    w = canvas.clientWidth; h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }

  const m = { x: 0, y: 0, tx: 0, ty: 0 };
  if (hero && !reduce && matchMedia('(pointer: fine)').matches) {
    hero.addEventListener('pointermove', (e) => {
      const b = hero.getBoundingClientRect();
      m.tx = ((e.clientX - b.left) / b.width) * 2 - 1; m.ty = ((e.clientY - b.top) / b.height) * 2 - 1;
    }, { passive: true });
    hero.addEventListener('pointerleave', () => { m.tx = 0; m.ty = 0; });
  }

  function star(x, y, size, rot, alpha, hot) {
    ctx.save();
    ctx.translate(x, y); ctx.rotate(rot); ctx.scale(size, size);
    ctx.beginPath();
    for (let i = 0; i < SHAPE.length; i += 2) ctx[i ? 'lineTo' : 'moveTo'](SHAPE[i], SHAPE[i + 1]);
    ctx.closePath();
    const g = ctx.createLinearGradient(-0.6, -1, 0.6, 1);
    g.addColorStop(0, hot ? '#ffb27a' : '#ff9a52'); g.addColorStop(0.45, '#ff5a14'); g.addColorStop(1, '#b8300a');
    ctx.globalAlpha = alpha;
    ctx.shadowColor = 'rgba(255, 90, 20, 0.75)'; ctx.shadowBlur = 18 / size * (hot ? 1.4 : 1) * dpr;
    ctx.fillStyle = g; ctx.fill();
    ctx.restore();
  }

  const mobile = () => w < 700;
  let raf = 0, last = 0, visible = true;
  const t0 = performance.now();
  function draw(now) {
    const t = reduce ? 0 : (now - t0) / 1000;
    const k = 1 - Math.exp(-Math.min(now - (last || now), 50) / 220); last = now;
    m.x += (m.tx - m.x) * k; m.y += (m.ty - m.y) * k;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const sc = mobile() ? 0.75 : Math.min(1.25, w / 1440);
    const n = mobile() ? 45 : dust.length;
    for (let i = 0; i < n; i++) {
      const d = dust[i];
      const tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * d.speed + d.phase)) ** 2;
      const x = d.x * w - m.x * 26 * d.depth, y = d.y * h - m.y * 16 * d.depth;
      ctx.globalAlpha = tw * 0.85;
      ctx.fillStyle = d.ember ? '#ff8a40' : '#f4e6da';
      ctx.beginPath(); ctx.arc(x, y, d.s, 0, Math.PI * 2); ctx.fill();
    }
    for (const b of mobile() ? bigPhone : bigDesk) {
      const pulse = 0.5 + 0.5 * Math.sin(t * b.speed + b.phase);
      const x = b.x * w - m.x * 46 * b.depth, y = b.y * h - m.y * 28 * b.depth;
      star(x, y, b.s * sc * (0.86 + 0.14 * pulse), b.rot + t * b.spin, 0.55 + 0.45 * pulse, b.hot);
    }
    ctx.globalAlpha = 1;
    if (!reduce && visible) raf = requestAnimationFrame(draw);
  }

  size();
  addEventListener('resize', () => { size(); draw(performance.now()); }, { passive: true });
  const check = () => {
    const b = canvas.getBoundingClientRect();
    const v = !document.hidden && b.bottom > 0 && b.top < innerHeight;
    if (v && !visible && !reduce) { visible = true; cancelAnimationFrame(raf); raf = requestAnimationFrame(draw); }
    visible = v;
  };
  addEventListener('scroll', check, { passive: true });
  document.addEventListener('visibilitychange', check);
  raf = requestAnimationFrame(draw);
}
