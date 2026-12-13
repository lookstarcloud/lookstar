// Sections after the hero: a slowly drifting topographic contour map (thin warm-grey lines on dark).
// One WebGL canvas (off-DOM) renders the viewport in page space; each visible section copies its slice
// into its own 2D canvas, so the map reads as one continuous terrain under the whole page.
// The cursor raises a hill: rings gather around it and glow ember. Time-based, paused off-screen,
// one still frame (redrawn on scroll) under reduced motion. Returns false without WebGL.

const VERT = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;
const FRAG = `
#extension GL_OES_standard_derivatives : enable
precision highp float;
uniform vec2 res; uniform float t; uniform float sy; uniform float sc;
uniform vec2 mp; uniform float ma;
vec2 hash(vec2 p){ p = vec2(dot(p, vec2(127.1,311.7)), dot(p, vec2(269.5,183.3))); return -1.0 + 2.0*fract(sin(p)*43758.5453); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(dot(hash(i), f), dot(hash(i+vec2(1,0)), f-vec2(1,0)), u.x),
             mix(dot(hash(i+vec2(0,1)), f-vec2(0,1)), dot(hash(i+vec2(1,1)), f-vec2(1,1)), u.x), u.y);
}
float fbm(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++){ s += a*noise(p); p = p*2.03 + 7.1; a *= 0.5; } return s; }
void main(){
  // page-space position in CSS px (y down)
  vec2 w = vec2(gl_FragCoord.x, sy*sc + res.y - gl_FragCoord.y) / sc;
  vec2 p = w / 520.0;
  vec2 q = vec2(fbm(p + vec2(0.0, t*0.018)), fbm(p + vec2(5.2, 1.3) - vec2(t*0.014, 0.0)));
  float h = fbm(p + 1.6*q);
  vec2 d = (w - mp) / 230.0;
  float hill = exp(-dot(d, d)) * ma;
  h += hill * 0.32;
  float v = h * 15.0;
  float fw = fwidth(v);
  float line = 1.0 - clamp(abs(fract(v - 0.5) - 0.5) / max(fw, 1e-4) - 0.35, 0.0, 1.0);
  float a = line * (0.20 + 0.42*hill);
  vec3 col = mix(vec3(0.80, 0.74, 0.70), vec3(1.0, 0.48, 0.16), clamp(hill*1.6, 0.0, 1.0));
  gl_FragColor = vec4(col*a, a);
}`;

const SEL = '.fluted, .steps-sec, .split-l, .sec, .foot';

export function startTopo() {
  const glc = document.createElement('canvas');
  const gl = glc.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false, preserveDrawingBuffer: true });
  if (!gl || !gl.getExtension('OES_standard_derivatives')) return false;
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null; };
  const vs = sh(gl.VERTEX_SHADER, VERT), fs = sh(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return false;
  const prog = gl.createProgram(); gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
  gl.useProgram(prog);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = (n) => gl.getUniformLocation(prog, n);
  const uRes = U('res'), uT = U('t'), uSy = U('sy'), uSc = U('sc'), uMp = U('mp'), uMa = U('ma');

  const hosts = [...document.querySelectorAll(SEL)].map((el) => {
    const c = document.createElement('canvas');
    c.className = 'topo'; c.setAttribute('aria-hidden', 'true');
    const flutes = el.querySelector(':scope > .flutes');
    if (flutes) flutes.after(c); else el.prepend(c);
    el.classList.add('topo-host');
    return { el, c, ctx: c.getContext('2d'), h: 0 };
  });

  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fine = matchMedia('(pointer: fine)').matches;
  let sc = 1, vw = 0, vh = 0, raf = 0, running = false;
  const m = { x: -9999, y: -9999, a: 0, ta: 0 };
  const t0 = performance.now() - 40000;

  function size() {
    sc = Math.min(devicePixelRatio || 1, 1.5);
    vw = innerWidth; vh = innerHeight;
    glc.width = Math.round(vw * sc); glc.height = Math.round(vh * sc);
    gl.viewport(0, 0, glc.width, glc.height);
    gl.uniform2f(uRes, glc.width, glc.height); gl.uniform1f(uSc, sc);
    for (const h of hosts) h.h = 0; // force re-fit
  }

  // each host canvas covers only the visible part of its section (at most one viewport tall)
  function paint(now) {
    const vis = [];
    for (const h of hosts) {
      const r = h.el.getBoundingClientRect();
      if (r.bottom <= 0 || r.top >= vh || r.width === 0) { if (h.c.width) { h.c.width = 0; h.c.height = 0; h.h = 0; } continue; }
      vis.push([h, r]);
    }
    if (!vis.length) return false;
    gl.uniform1f(uT, reduce ? 40 : (now - t0) / 1000);
    gl.uniform1f(uSy, scrollY);
    gl.uniform2f(uMp, m.x, m.y + scrollY);
    gl.uniform1f(uMa, m.a);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    for (const [h, r] of vis) {
      const ch = Math.min(r.height, vh);
      const W = Math.round(r.width * sc), H = Math.round(ch * sc);
      if (h.c.width !== W || h.h !== H) { h.c.width = W; h.c.height = H; h.h = H; h.c.style.height = ch + 'px'; }
      const top = Math.max(0, Math.min(-r.top, r.height - ch));
      h.c.style.transform = `translate3d(0,${top}px,0)`;
      h.ctx.clearRect(0, 0, W, H);
      h.ctx.drawImage(glc, r.left * sc, (r.top + top) * sc, W, H, 0, 0, W, H);
    }
    return true;
  }

  function frame(now) {
    m.a += (m.ta - m.a) * 0.06;
    const any = paint(now);
    running = any && !document.hidden;
    if (running) raf = requestAnimationFrame(frame);
  }
  function wake() {
    if (reduce) { m.a = 0; if (!raf) raf = requestAnimationFrame(() => { raf = 0; paint(performance.now()); }); return; } // one paint per frame at most
    if (!running && !document.hidden) { running = true; raf = requestAnimationFrame(frame); }
  }

  if (fine && !reduce) {
    addEventListener('pointermove', (e) => {
      m.x = e.clientX; m.y = e.clientY;
      m.ta = e.target.closest?.('.topo-host') ? 1 : 0;
    }, { passive: true });
    document.documentElement.addEventListener('pointerleave', () => { m.ta = 0; });
  }
  size();
  addEventListener('resize', () => { size(); wake(); }, { passive: true });
  addEventListener('scroll', wake, { passive: true });
  document.addEventListener('visibilitychange', wake);
  wake();
  return true;
}
