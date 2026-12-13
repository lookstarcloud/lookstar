// Hero: a dark liquid-glass torus rising in front of the wordmark, raymarched in WebGL.
// Dark plum body, warm environment reflections, slow liquid wobble. Transparent where it misses,
// so the wordmark and warm background show through. Returns false when WebGL is unavailable.

const VERT = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;
const FRAG = `
precision highp float;
uniform vec2 res; uniform float t; uniform float narrow; uniform vec2 mo; uniform float mh;
mat3 rotX(float a){ float c=cos(a), s=sin(a); return mat3(1.,0.,0., 0.,c,-s, 0.,s,c); }
mat3 rotZ(float a){ float c=cos(a), s=sin(a); return mat3(c,-s,0., s,c,0., 0.,0.,1.); }
mat3 rotY(float a){ float c=cos(a), s=sin(a); return mat3(c,0.,s, 0.,1.,0., -s,0.,c); }
vec3 CEN; float TR; float Tr;
float map(vec3 p){
  p -= CEN;
  p = rotZ(-0.10 + 0.02*sin(t*0.21) + 0.10*mo.x) * rotX(1.28 + 0.03*sin(t*0.17) - 0.16*mo.y) * rotY(0.22*mo.x) * p;
  vec2 q = vec2(length(p.xz) - TR, p.y);
  float w = (0.022 + 0.014*mh)*sin(p.x*2.6 + t*(0.5 + 0.6*mh))*sin(p.z*2.2 - t*0.4) + 0.012*sin(atan(p.z,p.x)*3.0 + t*0.6);
  return length(q) - Tr + w;
}
vec3 nrm(vec3 p){ vec2 e = vec2(0.0015, 0.0); return normalize(vec3(map(p+e.xyy)-map(p-e.xyy), map(p+e.yxy)-map(p-e.yxy), map(p+e.yyx)-map(p-e.yyx))); }
vec3 env(vec3 d){
  vec3 c = mix(vec3(0.008,0.005,0.010), vec3(0.06,0.018,0.008), smoothstep(-0.2, 0.8, d.y));
  c += vec3(1.0,0.40,0.08) * pow(max(dot(d, normalize(vec3(0.75,0.42,0.5))), 0.0), 16.0) * 3.2;
  c += vec3(1.0,0.45,0.10) * pow(max(dot(d, normalize(vec3(-0.8,0.18,0.55))), 0.0), 20.0) * 2.6;
  c += vec3(1.0,0.88,0.72) * smoothstep(0.982, 0.998, dot(d, normalize(vec3(-0.38,0.82,0.45)))) * 4.0;
  c += vec3(1.0,0.82,0.64) * smoothstep(0.986, 0.998, dot(d, normalize(vec3(0.42,0.80,0.42)))) * 3.0;
  c += vec3(1.0,0.80,0.58) * smoothstep(0.975, 0.997, dot(d, normalize(vec3(mo.x*0.9, 0.55 - mo.y*0.6, 0.6)))) * 3.6 * (0.35 + 0.65*mh);
  c += vec3(0.95,0.32,0.05) * smoothstep(-0.1, -0.75, d.y) * 0.7;
  c += vec3(1.0,0.42,0.08) * pow(0.5 + 0.5*sin(d.x*3.2 + d.y*2.2 + t*0.3), 10.0) * 0.9;
  c += vec3(1.0,0.36,0.05) * pow(0.5 + 0.5*sin(d.y*4.0 - d.x*1.6 - t*0.22), 14.0) * 0.6;
  return c;
}
void main(){
  vec2 uv = (gl_FragCoord.xy - 0.5*res) / res.y;
  vec3 ro = vec3(0.0, 0.0, 4.2);
  vec3 rd = normalize(vec3(uv, -1.55));
  float aspect = res.x / res.y;
  if (narrow > 0.5) { CEN = vec3(0.0, -1.55, 0.0); TR = 1.05; Tr = 0.36; }
  else { CEN = vec3(0.06, -1.5, 0.0); TR = min(1.9, 0.56*aspect + 0.6); Tr = 0.46; }
  float d = 0.0, md = 1e9; bool hit = false; vec3 p;
  for (int i = 0; i < 96; i++) {
    p = ro + rd*d;
    float h = map(p);
    md = min(md, h);
    if (h < 0.0012) { hit = true; break; }
    d += h*0.9;
    if (d > 9.0) break;
  }
  if (!hit) {
    // soft warm halo hugging the glass, otherwise transparent
    float halo = exp(-md*9.0) * 0.22;
    gl_FragColor = vec4(vec3(1.0,0.38,0.08)*halo, halo);
    return;
  }
  vec3 n = nrm(p);
  vec3 v = -rd;
  float ndv = max(dot(n, v), 0.0);
  float fres = 0.05 + 0.95*pow(1.0 - ndv, 4.0);
  vec3 refl = env(reflect(rd, n));
  vec3 inside = env(refract(rd, n, 0.72)) * vec3(1.0, 0.36, 0.07) * 0.45;
  vec3 body = vec3(0.028, 0.018, 0.042);
  vec3 col = body + inside + refl*(0.10 + 0.90*fres);
  col += vec3(1.0,0.42,0.08) * pow(1.0 - ndv, 6.0) * 0.75;
  col = 1.0 - exp(-col*1.6);
  gl_FragColor = vec4(col, 1.0);
}`;

export function startGlass(canvas) {
  const gl = canvas?.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false });
  if (!gl) return false;
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null; };
  const vs = sh(gl.VERTEX_SHADER, VERT), fs = sh(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return false;
  const prog = gl.createProgram(); gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
  gl.useProgram(prog);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const uMo = gl.getUniformLocation(prog, 'mo'), uMh = gl.getUniformLocation(prog, 'mh');
  const uRes = gl.getUniformLocation(prog, 'res'), uT = gl.getUniformLocation(prog, 't'), uN = gl.getUniformLocation(prog, 'narrow');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let visible = true, raf = 0;
  const t0 = performance.now() - 20000;

  function size() {
    const r = canvas.getBoundingClientRect();
    // render below native resolution: the glass is soft, the GPU stays cool
    const scale = Math.min(devicePixelRatio || 1, 1.25);
    canvas.width = Math.max(2, Math.round(r.width * scale)); canvas.height = Math.max(2, Math.round(r.height * scale));
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(uRes, canvas.width, canvas.height);
    gl.uniform1f(uN, r.width < 760 ? 1 : 0);
  }
  // cursor: target in -1..1 over the hero, eased every frame; also mirrored to CSS vars for the parallax
  const hero = canvas.closest('.hero');
  const m = { x: 0, y: 0, tx: 0, ty: 0, h: 0, th: 0 };
  if (hero && !reduce && matchMedia('(pointer: fine)').matches) {
    hero.addEventListener('pointermove', (e) => {
      const r = hero.getBoundingClientRect();
      m.tx = ((e.clientX - r.left) / r.width) * 2 - 1; m.ty = ((e.clientY - r.top) / r.height) * 2 - 1; m.th = 1;
    }, { passive: true });
    hero.addEventListener('pointerleave', () => { m.tx = 0; m.ty = 0; m.th = 0; });
  }
  let last = 0;
  function draw(now) {
    const k = 1 - Math.exp(-(Math.min(now - (last || now), 50)) / 160); last = now;
    m.x += (m.tx - m.x) * k; m.y += (m.ty - m.y) * k; m.h += (m.th - m.h) * k * 0.6;
    gl.uniform2f(uMo, m.x, m.y); gl.uniform1f(uMh, m.h);
    if (hero) { hero.style.setProperty('--mx', m.x.toFixed(4)); hero.style.setProperty('--my', m.y.toFixed(4)); }
    gl.uniform1f(uT, (now - t0) / 1000);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!reduce && visible) raf = requestAnimationFrame(draw);
  }
  size();
  addEventListener('resize', () => { size(); if (reduce) draw(performance.now()); }, { passive: true });
  const check = () => {
    const r = canvas.getBoundingClientRect();
    const v = !document.hidden && r.bottom > 0 && r.top < innerHeight;
    if (v && !visible && !reduce) { visible = true; cancelAnimationFrame(raf); raf = requestAnimationFrame(draw); }
    visible = v;
  };
  addEventListener('scroll', check, { passive: true });
  document.addEventListener('visibilitychange', check);
  raf = requestAnimationFrame(draw);
  return true;
}
