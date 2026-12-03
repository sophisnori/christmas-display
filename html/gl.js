/* gl.js: WebGL renderer.
   Pass 1: sky + stars + aurora + far snow (fragment shader), low-res.
   Pass 2: put the 2D scenery canvas (or a background video) on top.
   Pass 3: bloom from the "emissive" canvas (lights only), blurred.
   Pass 4: final grade: bloom, cool shadows / warm highlights, vignette, grain.
   If anything fails, init() returns false and the page falls back to plain 2D. */

const GLBG = (() => {

  // ===== TWEAKABLE CONSTANTS =====
  const K = {
    bgScale: 0.5,      // sky/aurora resolution (it is soft anyway)
    bloom: 1.25,       // bloom strength
    bloomRadius: 1.6,  // bloom blur size
    vignette: 0.42,    // dark edges
    grain: 0.022,      // film grain
    coolShadows: 0.30, // blue tint in dark areas
    warmLights: 0.06   // warm tint in bright areas
  };

  let gl = null, buf = null;
  const prog = {}, T = {};            // programs and render targets
  let texScene, texEmis, texVid;

  // ---------- shaders ----------
  const VERT = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

  const HEAD = `
    #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`;

  const SKY = HEAD + `
    uniform vec2 uRes;
    uniform float uTime, uSnowT, uAurora, uSnowAmt;
    uniform vec3 uSky0, uSky1, uSky2;
    uniform vec3 uCam;                 // camera x (incl. recess pan), y, dolly
    uniform float uMeteorAge;          // debug: seconds since a forced shooting star (-1 = none)

    float noise(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
    }
    float fbm(vec2 p) {
      float v = 0.0, a = 0.5;
      for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + 1.7; a *= 0.5; }
      return v;
    }

    // one curtain: wavy bright lower edge, rays, fades upward green -> teal -> violet
    vec3 curtain(vec2 p, float y, float i, float k) {
      float x = p.x * (1.1 + 0.35 * i) - uCam.x * 0.45;
      float wave = fbm(vec2(x * 1.3, uTime * 0.045 + i * 7.0));
      float edge = 0.36 + 0.06 * i + (wave - 0.5) * 0.2;
      float up = edge - y;
      float body = exp(-pow(max(up, 0.0) * 5.0, 1.15)) * smoothstep(-0.03, 0.0, up);
      float rays = 0.25 + 0.75 * fbm(vec2(x * 24.0 + i * 3.0, uTime * 0.12 + up * 1.5));
      float pulse = pow(0.5 + 0.5 * sin(x * 2.6 + uTime * 0.28 * (i + 1.0) + i * 2.0), 1.4);
      vec3 col = mix(vec3(0.16, 0.92, 0.55), vec3(0.15, 0.78, 0.86), smoothstep(0.0, 0.08, up));
      col = mix(col, vec3(0.58, 0.28, 0.88), smoothstep(0.08, 0.32, up));
      float side = smoothstep(-0.2, 0.25, p.x / (uRes.x / uRes.y)) * smoothstep(1.2, 0.75, p.x / (uRes.x / uRes.y));
      return col * body * rays * (0.25 + 0.75 * pulse) * k * (0.4 + 0.6 * side);
    }

    // one shooting star: head moves along dir, tail fades behind it. k = 0..1 progress
    float meteor(vec2 p, vec2 start, vec2 dir, float k) {
      float len = 0.16;
      vec2 head = start + dir * k * 0.5;
      vec2 pa = p - (head - dir * len);
      float hh = clamp(dot(pa, dir) / len, 0.0, 1.0);
      float d = length(pa - dir * hh * len);
      return (smoothstep(0.005, 0.0, d) + 0.4 * smoothstep(0.02, 0.0, d)) * hh * hh * sin(k * 3.14159);
    }

    float snowLayer(vec2 p, float y, float scale, float fall, float dens, float seed, float px) {
      vec2 q = vec2(p.x - uCam.x * px, y - fall) * scale;
      q.x += sin(q.y * 0.6 + uTime * 0.5 + seed) * 0.35;
      vec2 cell = floor(q), f = fract(q);
      float r = hash(cell + seed);
      if (r > dens) return 0.0;
      vec2 c = vec2(0.5) + 0.3 * vec2(sin(r * 40.0), cos(r * 55.0));
      float rad = 0.06 + 0.07 * hash(cell + seed + 3.0);
      float tw = 0.7 + 0.3 * sin(uTime * 3.0 + r * 50.0);
      return smoothstep(rad, rad * 0.3, length(f - c)) * tw;
    }

    void main() {
      float y = 1.0 - vUv.y;
      float aspect = uRes.x / uRes.y;
      vec2 p = vec2(vUv.x * aspect, y);
      vec3 col = y < 0.5 ? mix(uSky0, uSky1, y * 2.0) : mix(uSky1, uSky2, (y - 0.5) * 2.0);

      // stars, only when the sky is dark
      float night = smoothstep(0.30, 0.08, dot(uSky0, vec3(0.3, 0.55, 0.15)));
      vec2 sg = vec2(p.x - uCam.x * 0.04 * aspect, p.y) * 80.0;
      float sr = hash(floor(sg));
      float star = step(0.978, sr) * smoothstep(0.25, 0.0, length(fract(sg) - 0.5));
      star *= 0.45 + 0.55 * sin(uTime * (0.8 + sr * 3.0) + sr * 60.0);
      col += vec3(0.9, 0.94, 1.0) * star * night * smoothstep(0.8, 0.2, y);

      // shooting stars: now and then a short streak with a fading tail (night only)
      for (int i = 0; i < 2; i++) {
        float fi = float(i), period = 9.0 + fi * 5.0, dur = 1.1;
        float tt = uTime + fi * 3.7;
        float cyc = floor(tt / period), ph = tt - cyc * period;
        if (ph < dur && hash(vec2(cyc, fi + 9.0)) > 0.35) {
          float r1 = hash(vec2(cyc, fi)), r2 = hash(vec2(fi, cyc + 3.0));
          vec2 dir = normalize(vec2(-0.85 - 0.3 * r2, 0.42));
          vec2 start = vec2((0.35 + 0.6 * r1) * aspect, 0.04 + 0.22 * r2);
          col += vec3(0.92, 0.96, 1.0) * meteor(p, start, dir, ph / dur) * night * 2.4;
        }
      }
      if (uMeteorAge >= 0.0 && uMeteorAge < 1.1)       // debug: one on demand
        col += vec3(0.92, 0.96, 1.0) * meteor(p, vec2(0.8 * aspect, 0.06), normalize(vec2(-1.0, 0.45)), uMeteorAge / 1.1) * 2.4;

      if (uAurora > 0.01) {
        vec3 a = curtain(p, y, 0.0, 1.0) + curtain(p, y, 1.0, 0.75) + curtain(p, y, 2.0, 0.5);
        col += a * uAurora;
        col += vec3(0.1, 0.5, 0.4) * uAurora * 0.08 * smoothstep(0.2, 0.75, y);   // glow toward the horizon
      }

      float dens = 0.08 + 0.3 * uSnowAmt;
      float s = snowLayer(p, y, 26.0, uSnowT * 0.3, dens * 0.8, 1.0, 0.15) * 0.38
              + snowLayer(p, y, 40.0, uSnowT * 0.2, dens, 7.0, 0.1) * 0.3;
      col = mix(col, vec3(0.96, 0.97, 1.0), clamp(s * uSnowAmt * 1.3, 0.0, 1.0));
      gl_FragColor = vec4(col, 1.0);
    }`;

  const COMP = HEAD + `
    uniform sampler2D uBg, uScene, uVid;
    uniform float uUseVid;
    uniform vec4 uVidUV;               // scale.xy, offset.zw (cover fit)
    void main() {
      vec3 bg = uUseVid > 0.5 ? texture2D(uVid, vUv * uVidUV.xy + uVidUV.zw).rgb : texture2D(uBg, vUv).rgb;
      vec4 s = texture2D(uScene, vUv);
      gl_FragColor = vec4(mix(bg, s.rgb, s.a), 1.0);
    }`;

  const COPY = HEAD + `
    uniform sampler2D uTex;
    void main() { gl_FragColor = texture2D(uTex, vUv); }`;

  const BLUR = HEAD + `
    uniform sampler2D uTex;
    uniform vec2 uDir;                 // texel step * direction
    void main() {
      vec4 c = texture2D(uTex, vUv) * 0.227;
      c += (texture2D(uTex, vUv + uDir * 1.385) + texture2D(uTex, vUv - uDir * 1.385)) * 0.316;
      c += (texture2D(uTex, vUv + uDir * 3.231) + texture2D(uTex, vUv - uDir * 3.231)) * 0.070;
      gl_FragColor = c;
    }`;

  const FINAL = HEAD + `
    uniform sampler2D uComp, uBloom;
    uniform vec2 uRes;
    uniform vec2 uBlur;                // motion blur: how far the camera moved during one "shutter" (uv)
    uniform float uTime, uBloomAmt, uVig, uGrain, uCool, uWarm;
    void main() {
      vec3 col;
      if (dot(uBlur, uBlur) > 1e-7) {   // camera moving: average samples along the motion
        col = vec3(0.0);
        for (int i = 0; i < 9; i++) col += texture2D(uComp, vUv + uBlur * (float(i) / 8.0 - 0.5)).rgb;
        col /= 9.0;
      } else {
        col = texture2D(uComp, vUv).rgb;
      }
      vec3 b = texture2D(uBloom, vUv).rgb;
      col += b * uBloomAmt;
      float l = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(col, col * vec3(0.86, 0.95, 1.14), uCool * (1.0 - smoothstep(0.08, 0.6, l)));   // cool shadows
      col += vec3(1.0, 0.55, 0.25) * uWarm * smoothstep(0.55, 1.1, l);
      col = (col - 0.5) * 1.05 + 0.5;                                // a touch of contrast
      col = col / (1.0 + max(col - 1.0, 0.0));                       // soft roll-off of over-bright bloom
      vec2 d = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
      col *= 1.0 - uVig * smoothstep(0.45, 1.05, length(d));
      col += (hash(vUv * uRes + fract(uTime) * 91.0) - 0.5) * uGrain;
      gl_FragColor = vec4(col, 1.0);
    }`;

  // ---------- setup helpers ----------
  function shader(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  function program(fragSrc, uniforms) {
    const p = gl.createProgram();
    gl.attachShader(p, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fragSrc));
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    for (const n of uniforms) u[n] = gl.getUniformLocation(p, n);
    return { p, u };
  }
  function texture() {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  /** Offscreen render target, resized when needed. */
  function target(name, w, h) {
    let r = T[name];
    if (!r) { r = T[name] = { tex: texture(), fb: gl.createFramebuffer(), w: 0, h: 0 }; }
    if (r.w !== w || r.h !== h) {
      gl.bindTexture(gl.TEXTURE_2D, r.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, r.fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, r.tex, 0);
      r.w = w; r.h = h;
    }
    return r;
  }
  function upload(tex, source) {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }
  /** Draw a full-screen pass into target r (null = screen). */
  function pass(pr, r, w, h, setup) {
    gl.useProgram(pr.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, r ? r.fb : null);
    gl.viewport(0, 0, r ? r.w : w, r ? r.h : h);
    setup(pr.u);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  function bind(unit, tex, loc) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(loc, unit);
  }

  /** Returns true if WebGL works. */
  function init(canvas) {
    try {
      gl = canvas.getContext('webgl', { antialias: false, alpha: false, preserveDrawingBuffer: false }) ||
           canvas.getContext('experimental-webgl');
      if (!gl) return false;
      for (const k in T) delete T[k];
      prog.sky = program(SKY, ['uRes', 'uTime', 'uSnowT', 'uAurora', 'uSnowAmt', 'uSky0', 'uSky1', 'uSky2', 'uCam', 'uMeteorAge']);
      prog.comp = program(COMP, ['uBg', 'uScene', 'uVid', 'uUseVid', 'uVidUV']);
      prog.copy = program(COPY, ['uTex']);
      prog.blur = program(BLUR, ['uTex', 'uDir']);
      prog.final = program(FINAL, ['uComp', 'uBloom', 'uRes', 'uBlur', 'uTime', 'uBloomAmt', 'uVig', 'uGrain', 'uCool', 'uWarm']);
      buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      texScene = texture(); texEmis = texture(); texVid = texture();
      return true;
    } catch (e) {
      console.warn('WebGL off, using 2D fallback:', e.message);
      gl = null;
      return false;
    }
  }

  /** Render one frame. o = { w, h, t, snowT, V, cam, scene, emissive, video } */
  function render(o) {
    if (!gl || gl.isContextLost()) return;
    const { w, h, V } = o;
    const bw = Math.max(2, Math.ceil(w * K.bgScale)), bh = Math.max(2, Math.ceil(h * K.bgScale));
    const qw = Math.max(2, Math.ceil(w / 4)), qh = Math.max(2, Math.ceil(h / 4));

    // 1. sky / aurora
    const bg = target('bg', bw, bh);
    pass(prog.sky, bg, 0, 0, u => {
      gl.uniform2f(u.uRes, bw, bh);
      gl.uniform1f(u.uTime, o.t);
      gl.uniform1f(u.uSnowT, o.snowT);
      gl.uniform1f(u.uAurora, V.aurora);
      gl.uniform1f(u.uSnowAmt, Math.min(1, V.snowCount / 160));
      const s = V.sky, n = s.length;
      gl.uniform3f(u.uSky0, s[0][0] / 255, s[0][1] / 255, s[0][2] / 255);
      gl.uniform3f(u.uSky1, s[n >> 1][0] / 255, s[n >> 1][1] / 255, s[n >> 1][2] / 255);
      gl.uniform3f(u.uSky2, s[n - 1][0] / 255, s[n - 1][1] / 255, s[n - 1][2] / 255);
      gl.uniform3f(u.uCam, o.cam.x, o.cam.y, o.cam.dolly);
      gl.uniform1f(u.uMeteorAge, o.meteorAge ?? -1);
    });

    // 2. composite scenery (and optional video) over the sky
    upload(texScene, o.scene);
    const vid = o.video && o.video.readyState >= 2 && o.video.videoWidth ? o.video : null;
    if (vid) upload(texVid, vid);
    const comp = target('comp', w, h);
    pass(prog.comp, comp, 0, 0, u => {
      bind(0, bg.tex, u.uBg); bind(1, texScene, u.uScene); bind(2, texVid, u.uVid);
      gl.uniform1f(u.uUseVid, vid ? 1 : 0);
      if (vid) {                                           // cover-fit the video
        const va = vid.videoWidth / vid.videoHeight, sa = w / h;
        let sx = 1, sy = 1;
        if (va > sa) sx = sa / va; else sy = va / sa;
        gl.uniform4f(u.uVidUV, sx, sy, (1 - sx) / 2, (1 - sy) / 2);
      } else gl.uniform4f(u.uVidUV, 1, 1, 0, 0);
    });

    // 3. bloom from the emissive canvas
    upload(texEmis, o.emissive);
    const qa = target('qa', qw, qh), qb = target('qb', qw, qh);
    pass(prog.copy, qa, 0, 0, u => bind(0, texEmis, u.uTex));
    for (const r of [1, 2.2]) {
      pass(prog.blur, qb, 0, 0, u => { bind(0, qa.tex, u.uTex); gl.uniform2f(u.uDir, K.bloomRadius * r / qw, 0); });
      pass(prog.blur, qa, 0, 0, u => { bind(0, qb.tex, u.uTex); gl.uniform2f(u.uDir, 0, K.bloomRadius * r / qh); });
    }

    // 4. final grade to the screen
    pass(prog.final, null, w, h, u => {
      bind(0, comp.tex, u.uComp); bind(1, qa.tex, u.uBloom);
      gl.uniform2f(u.uRes, w, h);
      gl.uniform2f(u.uBlur, o.blur ? o.blur[0] : 0, o.blur ? o.blur[1] : 0);
      gl.uniform1f(u.uTime, o.t);
      gl.uniform1f(u.uBloomAmt, K.bloom);
      gl.uniform1f(u.uVig, K.vignette);
      gl.uniform1f(u.uGrain, K.grain);
      gl.uniform1f(u.uCool, K.coolShadows);
      gl.uniform1f(u.uWarm, K.warmLights);
    });
  }

  return { init, render };
})();
