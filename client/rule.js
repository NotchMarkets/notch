// The split rule. A hundred cents of black steel, cut along its length, with light in the cut and a notch through both
// halves at every price it is given. The top scale reads one side of a market, the bottom scale reads the other, and at
// any notch the two add up to a dollar. Everything on screen is a function of the state passed to draw().
import { WebGLRenderer, WebGLRenderTarget, PMREMGenerator, Scene, PerspectiveCamera, OrthographicCamera, Group, Mesh, Points, Color, Vector2, Vector3, BufferGeometry, BufferAttribute, PlaneGeometry, ExtrudeGeometry, Shape, CanvasTexture, MeshBasicMaterial, MeshStandardMaterial, ShaderMaterial, CustomBlending, OneFactor, NoBlending, DoubleSide, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace, NoToneMapping } from './vendor/three.js';

export const X = 10; // the scale runs from -X (nothing) to X (one dollar)
export const at = (price) => (price - 0.5) * 2 * X;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const NOISE = `float h1(float n){return fract(sin(n)*43758.5453);} float n1(float x){float i=floor(x),f=fract(x);f=f*f*(3.-2.*f);return mix(h1(i),h1(i+1.),f);}`;
// how much light there is at a place along the cut, and how much more at the notch being read
const LIT = `uniform float uPow,uSweep,uRead,uHot,uTime; float on(float x){ return uPow*(1.-smoothstep(uSweep-1.2,uSweep+1.2,x)); } float spot(float x){ float d=(x-uRead)/.19; d*=d; return on(x)*uHot*exp(-d*d); } float lit(float x){ return on(x)*(.46+.3*n1(x*.55-uTime*.35)+.16*n1(x*2.3+uTime*.8)+.1*uHot*exp(-(x-uRead)*(x-uRead)*1.1)); }`;

export function createRule(canvas, o = {}) {
  const c = { length: 27, half: 1.62, depth: 2.1, width: 0.13, cut: 0.78, gap: 0.12, inset: 0.11, engrave: true, dust: 420, maxDpr: 1.5, samples: 4, preserve: false, fov: 34, ...o };
  const R = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: c.preserve }); R.toneMapping = NoToneMapping; R.autoClear = true; R.setClearColor(0, 0);
  const U = { uPow: { value: 1 }, uSweep: { value: 99 }, uRead: { value: 0 }, uHot: { value: 0 }, uTime: { value: 0 }, uGap: { value: c.gap }, uCut: { value: c.cut }, uDepth: { value: c.depth } };
  // one picture holds both: colour is the steel, alpha is how much light there is
  const scene = new Scene(), cam = new PerspectiveCamera(c.fov, 1, 0.5, 120);

  // ---- what the steel reflects: tall soft panels behind the camera, so the sheen slides along the rule as the view moves
  { const s = new Scene(); s.background = new Color(0x030204); const panel = (col, k, w, h, az, el, d = 9) => { const m = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ color: new Color(col).multiplyScalar(k), side: DoubleSide })); m.position.set(Math.sin(az) * Math.cos(el) * d, Math.sin(el) * d, Math.cos(az) * Math.cos(el) * d); m.lookAt(0, 0, 0); s.add(m); };
    panel(0xfaf8ff, 5.2, 1.3, 10, -0.5, 0.1); panel(0xf5f3ff, 2.2, 3.2, 10, 0.2, 0.2); panel(0xfaf8ff, 3.6, 0.6, 10, 0.78, 0); panel(0xf0edff, 1.6, 3, 10, -1.25, 0.1); panel(0xfcfbff, 7, 18, 3.4, 0, 1.15); panel(0x7132f5, 2.7, 18, 3, 0, -1.15); panel(0xfaf8ff, 2.4, 3, 9, 1.6, 0.2); panel(0x7132f5, 0.34, 16, 1.2, Math.PI, 0.1); panel(0xfaf8ff, 1.6, 3, 0.5, Math.PI - 0.5, 0.3);
    const pm = new PMREMGenerator(R); scene.environment = pm.fromScene(s, 0.03).texture; pm.dispose(); }

  // ---- engraving: cents along the outer edges, the two scales running in opposite directions
  const face = (low) => { const W = 4096, H = Math.round((W * c.half) / c.length) * 2, k = H / c.half, cv = document.createElement('canvas'), em = document.createElement('canvas'); cv.width = em.width = W; cv.height = em.height = H; const g = cv.getContext('2d'), e = em.getContext('2d'), px = W / c.length;
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); e.fillStyle = '#000'; e.fillRect(0, 0, W, H);
    let seed = low ? 7 : 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647; // brushed steel
    for (let i = 0; i < 2600; i++) { const a = rnd() * 0.1; g.fillStyle = rnd() > 0.45 ? `rgba(0,0,0,${a})` : `rgba(255,255,255,${a})`; g.fillRect(rnd() * W * 1.2 - W * 0.2, rnd() * H, (0.05 + rnd() * 0.5) * W, 0.7 + rnd() * 1.4); }
    if (c.engrave) { const ink = '#f6f4ff'; for (const q of [g, e]) { q.save(); if (low) { q.translate(0, H); q.scale(1, -1); } q.fillStyle = ink; q.textAlign = 'center'; q.textBaseline = 'alphabetic';
        const edge = (h) => (low ? H - h : 0); // the outer edge is up on one half and down on the other
        for (let i = 0; i <= 100; i++) { const x = W / 2 + at(i / 100) * px, major = i % 10 === 0, mid = i % 5 === 0, h = k * (major ? 0.3 : mid ? 0.2 : 0.12), w = major ? 0.034 * px : 0.02 * px; q.globalAlpha = major ? 1 : mid ? 0.8 : 0.5; q.fillRect(x - w / 2, edge(h), w, h);
          if (major) { const t = String(low ? 100 - i : i); q.globalAlpha = 1; q.font = `700 ${k * 0.29}px Shoulders, "Arial Narrow", sans-serif`; q.save(); q.translate(x, low ? H - k * 0.37 : k * 0.6); q.scale(px / (k / 1) , 1); q.fillText(t, 0, 0); q.restore(); } }
        q.restore(); } }
    const tex = (n) => { const t = new CanvasTexture(n); t.colorSpace = SRGBColorSpace; t.anisotropy = R.capabilities.getMaxAnisotropy(); t.minFilter = LinearMipmapLinearFilter; t.repeat.set(1 / c.length, 1 / c.half); t.offset.set(0.5, 0); return t; };
    return { map: tex(cv), emissiveMap: tex(em) }; };
  const steelMat = (extra) => { const m = new MeshStandardMaterial({ color: 0x403f46, metalness: 0.96, roughness: 0.32, envMapIntensity: 0.86, ...extra });
    m.onBeforeCompile = (s) => { Object.assign(s.uniforms, U);
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW; varying vec3 vM;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW=(modelMatrix*vec4(position,1.)).xyz; vM=normalize(mat3(modelMatrix)*normal);');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vW; varying vec3 vM; uniform float uDepth; ${NOISE} ${LIT}
        vec3 leak(vec3 p, vec3 n){ vec2 d=vec2(-p.y,.5*uDepth-.45-p.z); float r=length(d), f=max(dot(n.yz,d/max(r,1e-3)),0.), wall=abs(n.x)*exp(-abs(p.y)*1.3); float e=lit(p.x)*(f/(.12+r*r*1.6)+wall*1.5)+spot(p.x)*wall*2.2; return vec3(.113,.022,.625)*e*.55+vec3(.39,.32,1.)*max(e-2.2,0.)*.12; }`)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance*=.55+.45*clamp(uPow,0.,1.); totalEmissiveRadiance+=leak(vW,normalize(vM));').replace('#include <dithering_fragment>', 'gl_FragColor.a=0.;'); }; return m; };
  const paint = (i) => (c.colors ? { color: c.colors[i], metalness: 0.62 } : {}), sides = [0, 1].map((i) => steelMat({ roughness: 0.3, ...paint(i) })), caps = [face(false), face(true)].map((t, i) => steelMat({ map: t.map, emissiveMap: t.emissiveMap, emissive: new Color(0xe0d9fa), emissiveIntensity: c.engrave ? 0.5 : 0, ...paint(i) }));

  const rig = new Group(), halves = [0, 1].map((i) => { const m = new Mesh(new BufferGeometry(), [caps[i], sides[i]]); if (i) m.rotation.x = Math.PI; rig.add(m); return m; }); scene.add(rig);
  let prices = [];
  function setNotches(list) { // [{ price: 0..1, deep?: 0..1 }]
    prices = list.map((p) => (typeof p === 'number' ? { price: p } : p)).sort((a, b) => a.price - b.price);
    const L = c.length / 2, s = new Shape(); s.moveTo(-L, 0); let x0 = -L;
    for (const p of prices) { const x = at(p.price), w = (p.width || c.width) / 2, d = p.cut || c.cut * (0.72 + 0.28 * (p.deep ?? 1)); if (x - w < x0 + 0.05 || x + w > L - 0.05) continue; s.lineTo(x - w, 0); s.lineTo(x - w, d); s.lineTo(x + w, d); s.lineTo(x + w, 0); x0 = x + w; }
    s.lineTo(L, 0); s.lineTo(L, c.half); s.lineTo(-L, c.half); s.closePath();
    const b = c.bevel ?? 0.022, g = new ExtrudeGeometry(s, { depth: c.depth - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelOffset: -b, bevelSegments: 2, curveSegments: 1 }); g.translate(0, 0, -(c.depth - 2 * b) / 2);
    for (const h of halves) { h.geometry.dispose(); h.geometry = g; }
  }
  setNotches([]);

  // ---- the light itself, a sheet behind the cut
  const sheet = new Mesh(new PlaneGeometry(c.length - 0.1, 1), new ShaderMaterial({ uniforms: { ...U, uTall: { value: 2 } }, vertexShader: 'varying vec2 vP; uniform float uTall; void main(){ vP=vec2(position.x,position.y*uTall); gl_Position=projectionMatrix*modelViewMatrix*vec4(vP.x,vP.y,position.z,1.); }',
    fragmentShader: `varying vec2 vP; uniform float uGap,uCut,uTall; ${NOISE} ${LIT} void main(){ float y=abs(vP.y), open=max(uTall-2.6,0.), core=exp(-y/.035), body=mix(.62,.2,smoothstep(0.,uCut+uGap,y)); float e=lit(vP.x)*(core*1.7+body)+spot(vP.x)*(1.-.45*smoothstep(0.,uCut+uGap,y)); gl_FragColor=vec4(0.,0.,0.,mix(e,.8,clamp(open*.4,0.,1.))); }` }));
  sheet.position.z = c.depth / 2 - c.inset; sheet.material.blending = NoBlending; rig.add(sheet); // close behind the face, or the light could only be seen from straight ahead

  // ---- dust in the light
  const N = c.dust, pos = new Float32Array(N * 3), rnd = new Float32Array(N * 2); let sd = 11; const rr = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < N; i++) { pos[i * 3] = (rr() - 0.5) * 26; pos[i * 3 + 1] = (rr() - 0.5) * 11; pos[i * 3 + 2] = -3 + rr() * 9; rnd[i * 2] = rr(); rnd[i * 2 + 1] = rr(); }
  const dg = new BufferGeometry(); dg.setAttribute('position', new BufferAttribute(pos, 3)); dg.setAttribute('aR', new BufferAttribute(rnd, 2));
  const dm = new ShaderMaterial({ transparent: true, depthWrite: false, blending: CustomBlending, blendSrc: OneFactor, blendDst: OneFactor, uniforms: { ...U, uPx: { value: 1 } }, vertexShader: `attribute vec2 aR; uniform float uPx; varying float vA; ${NOISE} ${LIT} void main(){ vec3 p=position; p.x+=sin(uTime*.05*(.5+aR.x)+aR.y*6.28)*1.4; p.y=mod(p.y+5.5+uTime*(.05+.12*aR.x),11.)-5.5; p.z+=sin(uTime*.1+aR.x*20.)*.6; vA=lit(p.x)*(.05+.95*aR.y*aR.y)*exp(-abs(p.y)*.42)*.5; vec4 v=modelViewMatrix*vec4(p,1.); gl_Position=projectionMatrix*v; gl_PointSize=uPx*(1.+2.6*aR.x*aR.x)*16./-v.z; }`, fragmentShader: 'varying float vA; void main(){ float d=length(gl_PointCoord-.5); gl_FragColor=vec4(0.,0.,0.,vA*smoothstep(.5,.1,d)); }' });
  if (N) { const pts = new Points(dg, dm); pts.frustumCulled = false; scene.add(pts); }

  // ---- post: bloom, light standing up out of each notch, and the final grade
  const quadCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1), quad = new Mesh(new PlaneGeometry(2, 2)), qs = new Scene(); quad.frustumCulled = false; qs.add(quad);
  const pass = (frag, uniforms) => new ShaderMaterial({ depthTest: false, depthWrite: false, blending: NoBlending, uniforms, vertexShader: 'varying vec2 u; void main(){u=uv;gl_Position=vec4(position.xy,0.,1.);}', fragmentShader: 'varying vec2 u;' + frag });
  const V = () => new Vector2(), down = pass('uniform sampler2D t; uniform vec2 px; uniform float first; float g(vec2 o){ vec4 c=texture2D(t,u+px*o); return mix(c.r,c.a,first); } void main(){ gl_FragColor=vec4((g(vec2(0.))*4.+g(vec2(-1.,-1.))+g(vec2(1.,-1.))+g(vec2(-1.,1.))+g(vec2(1.,1.)))/8.,0.,0.,1.); }', { t: { value: null }, px: { value: V() }, first: { value: 0 } });
  const up = pass('uniform sampler2D t,b; uniform vec2 px; uniform float k; void main(){ float s=texture2D(t,u).r*4.; s+=(texture2D(t,u+px*vec2(-1.,0.)).r+texture2D(t,u+px*vec2(1.,0.)).r+texture2D(t,u+px*vec2(0.,-1.)).r+texture2D(t,u+px*vec2(0.,1.)).r)*2.; s+=texture2D(t,u+px*vec2(-1.,-1.)).r+texture2D(t,u+px*vec2(1.,-1.)).r+texture2D(t,u+px*vec2(-1.,1.)).r+texture2D(t,u+px*vec2(1.,1.)).r; gl_FragColor=vec4(texture2D(b,u).r+s/16.*k,0.,0.,1.); }', { t: { value: null }, b: { value: null }, px: { value: V() }, k: { value: 0.9 } });
  const beam = pass('uniform sampler2D t; uniform vec2 st; uniform float fall; void main(){ float s=texture2D(t,u).r,w=1.; for(int i=1;i<5;i++){ float f=pow(fall,float(i)); vec2 o=st*float(i); s+=(texture2D(t,u+o).r+texture2D(t,u-o).r)*f; w+=2.*f; } gl_FragColor=vec4(s/w,0.,0.,1.); }', { t: { value: null }, st: { value: V() }, fall: { value: 0.9 } });
  const grade = pass(`uniform sampler2D a,bl,be; uniform float uFlat,uT,kb,ks,vig;
    vec3 ramp(float x){ vec3 c=mix(vec3(0.),vec3(.0045,.0009,.0247),smoothstep(0.,.06,x)); c=mix(c,vec3(.031,.006,.173),smoothstep(.03,.22,x)); c=mix(c,vec3(.165,.032,.913),smoothstep(.16,.8,x)); c=mix(c,vec3(.337,.223,.991),smoothstep(.95,1.9,x)); return mix(c,vec3(.922,.905,1.),smoothstep(1.7,3.6,x)); }
    vec3 film(vec3 x){ return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.); } vec3 enc(vec3 c){ return mix(c*12.92,1.055*pow(max(c,1e-5),vec3(1./2.4))-.055,step(.0031308,c)); }
    float hash(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233))+uT)*43758.5453); }
    void main(){ vec2 q=u-.5; vec4 A=texture2D(a,u); float E=A.a+texture2D(bl,u).r*kb+texture2D(be,u).r*ks; vec3 c=film(A.rgb*(1.-vig*dot(q,q)*1.5))+ramp(E); c=enc(min(c,1.)); c+=(hash(gl_FragCoord.xy)-.5)*.018; gl_FragColor=vec4(mix(c,vec3(113.,50.,245.)/255.,uFlat),1.); }`,
  { a: { value: null }, bl: { value: null }, be: { value: null }, uFlat: { value: 0 }, uT: { value: 0 }, kb: { value: 0.55 }, ks: { value: 1.5 }, vig: { value: 0.55 } });

  let T = null, W = 0, H = 0, w = 0, h = 0, dpr = 1;
  const rt = (x, y, s = 0) => new WebGLRenderTarget(Math.max(2, Math.round(x)), Math.max(2, Math.round(y)), { type: HalfFloatType, samples: s, depthBuffer: s > 0, minFilter: LinearFilter, magFilter: LinearFilter });
  function resize(cw = canvas.clientWidth, ch = canvas.clientHeight, ratio = Math.min(c.maxDpr, globalThis.devicePixelRatio || 1)) {
    if (!cw || !ch || (cw === w && ch === h && ratio === dpr)) return; w = cw; h = ch; dpr = ratio; W = Math.round(w * dpr); H = Math.round(h * dpr); R.setPixelRatio(1); R.setSize(W, H, false); if (T) for (const x of [T.a, ...T.d, ...T.u, ...T.s]) x.dispose();
    const d = []; let x = W / 2, y = H / 2; for (let i = 0; i < 6 && Math.min(x, y) > 6; i++, x /= 2, y /= 2) d.push(rt(x, y)); T = { a: rt(W, H, c.samples), d, u: d.slice(0, -1).map((z) => rt(z.width, z.height)), s: [rt(W / 2, H / 3), rt(W / 2, H / 3)] }; dm.uniforms.uPx.value = H / 900; cam.aspect = w / h; cam.updateProjectionMatrix();
  }
  const run = (m, to) => { quad.material = m; R.setRenderTarget(to); R.render(qs, quadCam); };

  const S = { yaw: 0, pitch: 0, roll: 0, dist: 20, x: 0, y: 0, spread: 0, slide: 0, gap: c.gap, power: 1, sweep: 99, read: 0, hot: 0, time: 0, flat: 0, bloom: 0.5, beam: 1.6, turn: 0 };
  const v = new Vector3();
  /** Where a price sits on the canvas, in CSS pixels. `up` is how far above (or below) the cut, in rule units. */
  const point = (price, up = 0) => { v.set(at(price), up + Math.sign(up) * S.spread, c.depth / 2).project(cam); return [(v.x * 0.5 + 0.5) * w, (0.5 - v.y * 0.5) * h]; };
  /** Draw one frame. Missing values keep what they were. `spread` is how far each half has moved from the middle. */
  function draw(s = {}) {
    Object.assign(S, s); if (!T) resize(); if (!T) return;
    const g = S.gap / 2 + S.spread; halves.forEach((m, i) => m.position.set(i ? -S.slide : S.slide, i ? -g : g, 0)); rig.rotation.y = S.turn;
    sheet.material.uniforms.uTall.value = 2 * (c.cut + g) + 0.06; U.uGap.value = S.gap; U.uPow.value = S.power; U.uSweep.value = S.sweep; U.uRead.value = S.read; U.uHot.value = S.hot; U.uTime.value = S.time;
    cam.position.set(S.x + Math.sin(S.yaw) * Math.cos(S.pitch) * S.dist, S.y + Math.sin(S.pitch) * S.dist, Math.cos(S.yaw) * Math.cos(S.pitch) * S.dist); cam.up.set(Math.sin(S.roll), Math.cos(S.roll), 0); cam.lookAt(S.x, S.y, 0); cam.updateMatrixWorld();
    R.setRenderTarget(T.a); R.render(scene, cam);
    let src = T.a; for (const t of T.d) { down.uniforms.first.value = src === T.a ? 1 : 0; down.uniforms.t.value = src.texture; down.uniforms.px.value.set(0.5 / t.width, 0.5 / t.height); run(down, t); src = t; }
    for (let i = T.u.length - 1; i >= 0; i--) { up.uniforms.t.value = src.texture; up.uniforms.b.value = T.d[i].texture; up.uniforms.px.value.set(1 / src.width, 1 / src.height); run(up, T.u[i]); src = T.u[i]; }
    const bloom = src; src = T.d[0]; let a = 0; const p0 = point(S.read / (2 * X) + 0.5, -1), p1 = point(S.read / (2 * X) + 0.5, 1), sx = (p1[0] - p0[0]) / Math.max(1, p0[1] - p1[1]); // how far the notches lean on screen
    for (const [st, fall] of [[1, 0.92], [3, 0.88], [9, 0.82], [24, 0.7]]) { beam.uniforms.t.value = src.texture; beam.uniforms.st.value.set(((st / 380) * sx * h) / w, st / 380); beam.uniforms.fall.value = fall; run(beam, T.s[a]); src = T.s[a]; a = 1 - a; }
    const q = grade.uniforms; q.a.value = T.a.texture; q.bl.value = bloom.texture; q.be.value = src.texture; q.uFlat.value = S.flat; q.uT.value = S.time % 10; q.kb.value = S.bloom; q.ks.value = S.beam; run(grade, null);
  }
  /** The price under a point on the canvas, and how far from the cut it is. */
  const under = (px, py) => { v.set((px / w) * 2 - 1, 1 - (py / h) * 2, 0.5).unproject(cam).sub(cam.position).normalize(); const t = (c.depth / 2 - cam.position.z) / v.z; return { price: clamp((cam.position.x + v.x * t) / (2 * X) + 0.5, 0, 1), off: Math.abs(cam.position.y + v.y * t) }; };
  return { draw, resize, setNotches, point, under, get prices() { return prices; }, config: c, state: S, renderer: R, dispose() { R.dispose(); } };
}
