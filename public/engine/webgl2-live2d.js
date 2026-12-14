/**
 * Zero-SDK WebGL2 Live2D Mesh + Stencil + Spring Physics Engine
 * Supports 20+ layered RGBA textures, per-layer subdivided deformable meshes,
 * WebGL2 Stencil Buffer eye masking, 2.5D mouse parallax, pendulum physics,
 * smooth blinking, breathing, lip-sync, wireframe debug, and overlay alignment mode.
 */

const VERT_SRC = `#version 300 es
precision highp float;
in vec2 a_pos;
in vec2 a_uv;
uniform vec2 u_canvasSize;
uniform vec2 u_viewportSize;
uniform vec2 u_pan;
uniform float u_zoom;
out vec2 v_uv;

void main() {
  // Fit character canvas cleanly into viewport while preserving aspect ratio
  float scaleX = u_viewportSize.x / u_canvasSize.x;
  float scaleY = u_viewportSize.y / u_canvasSize.y;
  float fit = min(scaleX, scaleY) * 0.94 * u_zoom;

  vec2 centered = (a_pos - u_canvasSize * 0.5) * fit + u_pan;
  vec2 ndc = vec2(
    centered.x / (u_viewportSize.x * 0.5),
    -centered.y / (u_viewportSize.y * 0.5)
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_uv = a_uv;
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_opacity;
uniform float u_alphaCut;
uniform vec3 u_tint;
out vec4 outColor;

void main() {
  vec4 c = texture(u_tex, v_uv);
  if (c.a <= u_alphaCut) discard;
  c.rgb *= u_tint;
  c.a *= u_opacity;
  // Premultiplied output for crisp transparent canvas & OBS blending
  outColor = vec4(c.rgb * c.a, c.a);
}
`;

const WIRE_FRAG_SRC = `#version 300 es
precision highp float;
uniform vec4 u_wireColor;
out vec4 outColor;
void main() {
  outColor = u_wireColor;
}
`;

function compileShader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(s));
  }
  return s;
}

function createProgram(gl, vsSrc, fsSrc) {
  const p = gl.createProgram();
  gl.attachShader(p, compileShader(gl, gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(p, compileShader(gl, gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(p));
  }
  return p;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(new Error(`Failed to load ${url}`));
    img.src = url;
  });
}

function createTexture(gl, source) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.generateMipmap(gl.TEXTURE_2D);
  return tex;
}

/**
 * Optional real-time chroma-key / white-bg preprocessing on offscreen canvas
 * so users can drop raw NB3 green-screen or white-background images directly.
 */
export function preprocessImageSource(img, chromaKey = "none") {
  if (!chromaKey || chromaKey === "none") return img;
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  if (chromaKey === "green") {
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      const a = d[i + 3];
      if (a === 0) continue;
      const maxRB = Math.max(r, b);
      const excess = g - maxRB;
      // Preserve dark teal/cyan fabrics where B is close to G
      const isTeal = b > 35 && g - b < 36 && g < 185;
      if (!isTeal && excess > 16) {
        const keep = 1 - Math.min(1, Math.max(0, (excess - 16) / 56));
        const newA = Math.round(a * (g > 145 && excess > 75 ? 0 : keep));
        d[i + 3] = newA < 10 ? 0 : newA;
        if (d[i + 3] > 0) {
          d[i + 1] = Math.min(g, maxRB + 2);
        }
      }
    }
  } else if (chromaKey === "white") {
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      const a = d[i + 3];
      if (a === 0) continue;
      const minC = Math.min(r, g, b);
      const sat = Math.max(r, g, b) - minC;
      if (minC > 224 && sat < 26) {
        const t = Math.min(1, Math.max(0, (minC - 224) / 26));
        const newA = Math.round(a * (1 - t));
        d[i + 3] = newA < 10 ? 0 : newA;
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return c;
}

function buildGridTopology(nx, ny) {
  const vertCount = (nx + 1) * (ny + 1);
  const uvs = new Float32Array(vertCount * 2);
  let vi = 0;
  for (let j = 0; j <= ny; j++) {
    const v = j / ny;
    for (let i = 0; i <= nx; i++) {
      const u = i / nx;
      uvs[vi++] = u;
      uvs[vi++] = v;
    }
  }
  const indices = [];
  const wireIndices = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i;
      const b = a + 1;
      const c = a + (nx + 1);
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
      wireIndices.push(a, b, b, d, d, c, c, a);
    }
  }
  return {
    nx,
    ny,
    vertCount,
    uvs,
    indices: new Uint16Array(indices),
    wireIndices: new Uint16Array(wireIndices),
  };
}

class Spring2D {
  constructor(stiffness = 70, damping = 6) {
    this.x = 0;
    this.y = 0;
    this.vx = 0;
    this.vy = 0;
    this.stiffness = stiffness;
    this.damping = damping;
  }
  step(targetX, targetY, dt, stiffnessScale = 1, dampingScale = 1) {
    const k = this.stiffness * stiffnessScale;
    const c = this.damping * dampingScale;
    const ax = (targetX - this.x) * k - this.vx * c;
    const ay = (targetY - this.y) * k - this.vy * c;
    this.vx += ax * dt;
    this.vy += ay * dt;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
  }
  impulse(ix, iy) {
    this.vx += ix;
    this.vy += iy;
  }
}

export class WebGL2Live2DEngine {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: true,
      stencil: true,
      premultipliedAlpha: true,
      powerPreference: "high-performance",
    });
    if (!gl) throw new Error("WebGL2 is not supported in this browser.");
    this.gl = gl;

    this.prog = createProgram(gl, VERT_SRC, FRAG_SRC);
    this.wireProg = createProgram(gl, VERT_SRC, WIRE_FRAG_SRC);

    this.loc = {
      a_pos: gl.getAttribLocation(this.prog, "a_pos"),
      a_uv: gl.getAttribLocation(this.prog, "a_uv"),
      u_canvasSize: gl.getUniformLocation(this.prog, "u_canvasSize"),
      u_viewportSize: gl.getUniformLocation(this.prog, "u_viewportSize"),
      u_pan: gl.getUniformLocation(this.prog, "u_pan"),
      u_zoom: gl.getUniformLocation(this.prog, "u_zoom"),
      u_tex: gl.getUniformLocation(this.prog, "u_tex"),
      u_opacity: gl.getUniformLocation(this.prog, "u_opacity"),
      u_alphaCut: gl.getUniformLocation(this.prog, "u_alphaCut"),
      u_tint: gl.getUniformLocation(this.prog, "u_tint"),
    };
    this.wireLoc = {
      a_pos: gl.getAttribLocation(this.wireProg, "a_pos"),
      u_canvasSize: gl.getUniformLocation(this.wireProg, "u_canvasSize"),
      u_viewportSize: gl.getUniformLocation(this.wireProg, "u_viewportSize"),
      u_pan: gl.getUniformLocation(this.wireProg, "u_pan"),
      u_zoom: gl.getUniformLocation(this.wireProg, "u_zoom"),
      u_wireColor: gl.getUniformLocation(this.wireProg, "u_wireColor"),
    };

    this.rig = null;
    this.layers = [];
    this.singleImageLayer = null;
    this.mode = "rig"; // "rig" (multi-layer 20 parts) | "single" (quick single-image 2.5D mode)
    this.masterLayer = null;
    this.bgLayer = null;
    this._origBgTex = null;
    this._isLoading = false;

    // Camera / viewport controls
    this.pan = { x: 0, y: 0 };
    this.zoom = 1.0;

    // Live parameters
    this.params = {
      mouseFollow: true,
      autoBlink: true,
      physicsEnabled: true,
      showWireframe: false,
      showBackground: false,
      masterOverlayOpacity: 0.0,
      selectedLayerId: null,
      headX: 0, // -1 .. 1
      headY: 0, // -1 .. 1
      headZ: 0, // -1 .. 1
      eyeX: 0,
      eyeY: 0,
      blink: 0, // 0 = open, 1 = closed
      mouthOpen: 0, // 0 .. 1
      browLift: 0, // -1 .. 1
      blushBoost: 0, // 0 .. 1
      breathSpeed: 1.0,
      physicsStrength: 1.0,
      physicsDamping: 1.0,
      windStrength: 0.35,
      parallaxStrength: 1.0,
      talkDemo: false,
      micLevel: 0,
    };

    // Smoothed targets
    this.targetMouse = { x: 0, y: 0 };
    this.smoothHead = { x: 0, y: 0, z: 0 };
    this.smoothEye = { x: 0, y: 0 };
    this.prevHead = { x: 0, y: 0, z: 0 };

    // Auto-blink state
    this.time = 0;
    this.nextBlinkAt = 2.4;
    this.blinkPhase = -1;
    this.autoBlinkVal = 0;

    // FPS tracking
    this.fps = 60;
    this._frameCount = 0;
    this._fpsTimer = 0;
    this._lastNow = performance.now();
    this._rafId = null;
    this.onStats = null;
  }

  _disposeLayerGpu(layer) {
    if (!layer) return;
    const gl = this.gl;
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (layer.tex) gl.deleteTexture(layer.tex);
    if (layer.origTex && layer.origTex !== layer.tex) gl.deleteTexture(layer.origTex);
    if (layer.posBuf) gl.deleteBuffer(layer.posBuf);
    if (layer.idxBuf) gl.deleteBuffer(layer.idxBuf);
    if (layer.wireIdxBuf) gl.deleteBuffer(layer.wireIdxBuf);
    if (layer.vao) gl.deleteVertexArray(layer.vao);
  }

  async loadRig(rigUrl = "rig.json") {
    this._isLoading = true;
    try {
      const res = await fetch(rigUrl);
      if (!res.ok) throw new Error(`Cannot load ${rigUrl}`);
      const rig = await res.json();

      const oldLayers = this.layers;
      const oldMaster = this.masterLayer;
      const oldBg = this.bgLayer;

    const loadLayerGpu = async (def) => {
      const img = await loadImage(def.file);
      const tex = createTexture(this.gl, img);
      const topo = buildGridTopology(def.meshX || 6, def.meshY || 6);
      const gl = this.gl;

      const posBuf = gl.createBuffer();
      const uvBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
      gl.bufferData(gl.ARRAY_BUFFER, topo.uvs, gl.STATIC_DRAW);

      const idxBuf = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, topo.indices, gl.STATIC_DRAW);

      const wireIdxBuf = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIdxBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, topo.wireIndices, gl.STATIC_DRAW);

      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.enableVertexAttribArray(this.loc.a_pos);
      gl.vertexAttribPointer(this.loc.a_pos, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
      gl.enableVertexAttribArray(this.loc.a_uv);
      gl.vertexAttribPointer(this.loc.a_uv, 2, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);

      const spring = def.physics
        ? new Spring2D(def.physics.stiffness, def.physics.damping)
        : new Spring2D(60, 7);

      return {
        def,
        tex,
        origTex: tex,
        origBox: { x: def.x, y: def.y, w: def.w, h: def.h },
        replaced: false,
        replacedName: "",
        topo,
        vao,
        posBuf,
        idxBuf,
        wireIdxBuf,
        positions: new Float32Array(topo.vertCount * 2),
        spring,
      };
    };

    this._createGpuLayerFromSource = (def, source) => {
      const tex = createTexture(this.gl, source);
      const topo = buildGridTopology(def.meshX || 12, def.meshY || 16);
      const gl = this.gl;

      const posBuf = gl.createBuffer();
      const uvBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
      gl.bufferData(gl.ARRAY_BUFFER, topo.uvs, gl.STATIC_DRAW);

      const idxBuf = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, topo.indices, gl.STATIC_DRAW);

      const wireIdxBuf = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIdxBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, topo.wireIndices, gl.STATIC_DRAW);

      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.enableVertexAttribArray(this.loc.a_pos);
      gl.vertexAttribPointer(this.loc.a_pos, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
      gl.enableVertexAttribArray(this.loc.a_uv);
      gl.vertexAttribPointer(this.loc.a_uv, 2, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);

      const spring = new Spring2D(def.physics?.stiffness || 62, def.physics?.damping || 6.0);
      return {
        def,
        tex,
        origTex: tex,
        origBox: { x: def.x, y: def.y, w: def.w, h: def.h },
        replaced: true,
        replacedName: def.name || "",
        topo,
        vao,
        posBuf,
        idxBuf,
        wireIdxBuf,
        positions: new Float32Array(topo.vertCount * 2),
        spring,
      };
    };

      const newLayers = await Promise.all(rig.layers.map(loadLayerGpu));

      // Load master overlay reference & optional original background
      const newMaster = await loadLayerGpu({
        id: "__master",
        file: rig.masterReference,
        x: 0,
        y: 0,
        w: rig.canvasWidth,
        h: rig.canvasHeight,
        pivotX: rig.canvasWidth / 2,
        pivotY: rig.canvasHeight / 2,
        meshX: 2,
        meshY: 2,
        zIndex: 999,
        visible: true,
        opacity: 1,
        offsetX: 0,
        offsetY: 0,
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
      });

      const newBg = await loadLayerGpu({
        id: "__bg",
        file: rig.originalBackground,
        x: 0,
        y: 0,
        w: rig.canvasWidth,
        h: rig.canvasHeight,
        pivotX: rig.canvasWidth / 2,
        pivotY: rig.canvasHeight / 2,
        meshX: 4,
        meshY: 4,
        zIndex: -10,
        visible: true,
        opacity: 1,
        offsetX: 0,
        offsetY: 0,
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
      });

      // Atomic swap to new GPU rig, then cleanly free old GPU objects
      this.rig = rig;
      this.layers = newLayers;
      this.masterLayer = newMaster;
      this.bgLayer = newBg;
      this._origBgTex = newBg.tex;
      this.mode = "rig";

      for (const old of oldLayers) this._disposeLayerGpu(old);
      if (oldMaster) this._disposeLayerGpu(oldMaster);
      if (oldBg) this._disposeLayerGpu(oldBg);

      return rig;
    } finally {
      this._isLoading = false;
    }
  }

  /**
   * Hot-swap texture for a specific Live2D layer at runtime without restarting WebGL2.
   */
  replaceLayerTexture(layerId, img, { fitMode = "stretch", chromaKey = "none", fileName = "" } = {}) {
    const layer = this.layers.find((l) => l.def.id === layerId);
    if (!layer) throw new Error(`Layer not found: ${layerId}`);
    const processed = preprocessImageSource(img, chromaKey);
    const newTex = createTexture(this.gl, processed);

    if (layer.tex && layer.tex !== layer.origTex) {
      this.gl.deleteTexture(layer.tex);
    }
    layer.tex = newTex;
    layer.replaced = true;
    layer.replacedName = fileName || "自定义贴图";

    if (fitMode === "aspect") {
      const iw = img.naturalWidth || img.width || layer.origBox.w;
      const ih = img.naturalHeight || img.height || layer.origBox.h;
      const box = layer.origBox;
      const cx = box.x + box.w * 0.5;
      const cy = box.y + box.h * 0.5;
      const scale = Math.min(box.w / iw, box.h / ih);
      const nw = Math.max(8, iw * scale);
      const nh = Math.max(8, ih * scale);
      layer.def.x = cx - nw * 0.5;
      layer.def.y = cy - nh * 0.5;
      layer.def.w = nw;
      layer.def.h = nh;
    } else {
      layer.def.x = layer.origBox.x;
      layer.def.y = layer.origBox.y;
      layer.def.w = layer.origBox.w;
      layer.def.h = layer.origBox.h;
    }
    layer.def.visible = true;
    this.mode = "rig";
    return layer;
  }

  restoreLayerTexture(layerId) {
    const layer = this.layers.find((l) => l.def.id === layerId);
    if (!layer) return;
    if (layer.tex && layer.tex !== layer.origTex) {
      this.gl.deleteTexture(layer.tex);
    }
    layer.tex = layer.origTex;
    layer.def.x = layer.origBox.x;
    layer.def.y = layer.origBox.y;
    layer.def.w = layer.origBox.w;
    layer.def.h = layer.origBox.h;
    layer.replaced = false;
    layer.replacedName = "";
  }

  restoreAllLayerTextures() {
    for (const layer of this.layers) {
      this.restoreLayerTexture(layer.def.id);
    }
    this.restoreMultiLayerRig();
  }

  replaceBackgroundTexture(img) {
    if (!this.bgLayer) return;
    const newTex = createTexture(this.gl, img);
    if (this.bgLayer.tex && this.bgLayer.tex !== this._origBgTex) {
      this.gl.deleteTexture(this.bgLayer.tex);
    }
    this.bgLayer.tex = newTex;
    // Cover canvas nicely while keeping aspect ratio
    const iw = img.naturalWidth || img.width || this.rig.canvasWidth;
    const ih = img.naturalHeight || img.height || this.rig.canvasHeight;
    const scale = Math.max(this.rig.canvasWidth / iw, this.rig.canvasHeight / ih);
    const nw = iw * scale;
    const nh = ih * scale;
    this.bgLayer.def.x = (this.rig.canvasWidth - nw) * 0.5;
    this.bgLayer.def.y = (this.rig.canvasHeight - nh) * 0.5;
    this.bgLayer.def.w = nw;
    this.bgLayer.def.h = nh;
    this.params.showBackground = true;
  }

  restoreBackgroundTexture() {
    if (!this.bgLayer || !this._origBgTex) return;
    if (this.bgLayer.tex && this.bgLayer.tex !== this._origBgTex) {
      this.gl.deleteTexture(this.bgLayer.tex);
    }
    this.bgLayer.tex = this._origBgTex;
    this.bgLayer.def.x = 0;
    this.bgLayer.def.y = 0;
    this.bgLayer.def.w = this.rig.canvasWidth;
    this.bgLayer.def.h = this.rig.canvasHeight;
  }

  /**
   * Quick-swap whole character with a single static image mapped onto a high-density 16x24
   * deformable WebGL2 2.5D mesh (upper head tilt + spring sway + breathing + wind flutter).
   */
  setSingleImageCharacter(img, { chromaKey = "none", name = "自定义整图立绘" } = {}) {
    const processed = preprocessImageSource(img, chromaKey);
    const iw = img.naturalWidth || img.width || this.rig.canvasWidth;
    const ih = img.naturalHeight || img.height || this.rig.canvasHeight;
    const fit = Math.min((this.rig.canvasWidth * 0.96) / iw, (this.rig.canvasHeight * 0.96) / ih);
    const nw = iw * fit;
    const nh = ih * fit;
    const x = (this.rig.canvasWidth - nw) * 0.5;
    const y = (this.rig.canvasHeight - nh) * 0.5;

    if (this.singleImageLayer) {
      const gl = this.gl;
      gl.deleteTexture(this.singleImageLayer.tex);
      gl.deleteBuffer(this.singleImageLayer.posBuf);
      gl.deleteBuffer(this.singleImageLayer.idxBuf);
      gl.deleteBuffer(this.singleImageLayer.wireIdxBuf);
      gl.deleteVertexArray(this.singleImageLayer.vao);
    }

    const def = {
      id: "__single_char",
      name,
      x,
      y,
      w: nw,
      h: nh,
      pivotX: x + nw * 0.5,
      pivotY: y + nh * 0.38,
      zIndex: 50,
      parent: "root",
      meshX: 16,
      meshY: 24,
      motionType: "single_character",
      physics: { stiffness: 64, damping: 5.8, amp: 1.25, bend: 16.0 },
      parallax: 0.45,
      visible: true,
      opacity: 1.0,
      offsetX: 0,
      offsetY: 0,
      scaleX: 1.0,
      scaleY: 1.0,
      rotation: 0.0,
    };

    this.singleImageLayer = this._createGpuLayerFromSource(def, processed);
    this.mode = "single";
    this.triggerShakeImpulse(0.9);
    return this.singleImageLayer;
  }

  restoreMultiLayerRig() {
    this.mode = "rig";
    this.triggerShakeImpulse(0.6);
  }

  setMouseNormalized(nx, ny) {
    this.targetMouse.x = Math.max(-1, Math.min(1, nx));
    this.targetMouse.y = Math.max(-1, Math.min(1, ny));
  }

  triggerBlink() {
    this.blinkPhase = 0;
  }

  triggerShakeImpulse(strength = 1.0) {
    const targets = this.mode === "single" && this.singleImageLayer ? [this.singleImageLayer] : this.layers;
    for (const layer of targets) {
      if (layer.def.physics) {
        const dir = Math.random() > 0.5 ? 1 : -1;
        layer.spring.impulse(dir * 18 * strength, (Math.random() - 0.5) * 10 * strength);
      }
    }
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  start() {
    this._lastNow = performance.now();
    const tick = (now) => {
      const rawDt = (now - this._lastNow) / 1000;
      this._lastNow = now;
      const dt = Math.min(Math.max(rawDt, 0.001), 0.04);

      this._frameCount++;
      this._fpsTimer += rawDt;
      if (this._fpsTimer >= 0.4) {
        this.fps = Math.round(this._frameCount / this._fpsTimer);
        this._frameCount = 0;
        this._fpsTimer = 0;
        if (this.onStats) this.onStats({ fps: this.fps });
      }

      this.update(dt);
      this.render();
      this._rafId = requestAnimationFrame(tick);
    };
    this._rafId = requestAnimationFrame(tick);
  }

  stop() {
    if (this._rafId) cancelAnimationFrame(this._rafId);
  }

  update(dt) {
    this.time += dt;
    const p = this.params;

    // 1. Head & eye smoothing
    const targetHX = p.mouseFollow ? this.targetMouse.x : p.headX;
    const targetHY = p.mouseFollow ? this.targetMouse.y : p.headY;
    const targetHZ = p.mouseFollow ? -this.targetMouse.x * 0.48 : p.headZ;

    const headLerp = 1 - Math.exp(-8.5 * dt);
    const eyeLerp = 1 - Math.exp(-16.0 * dt);

    this.prevHead.x = this.smoothHead.x;
    this.prevHead.y = this.smoothHead.y;
    this.prevHead.z = this.smoothHead.z;

    this.smoothHead.x += (targetHX - this.smoothHead.x) * headLerp;
    this.smoothHead.y += (targetHY - this.smoothHead.y) * headLerp;
    this.smoothHead.z += (targetHZ - this.smoothHead.z) * headLerp;

    const targetEX = p.mouseFollow ? this.targetMouse.x : p.eyeX;
    const targetEY = p.mouseFollow ? this.targetMouse.y : p.eyeY;
    this.smoothEye.x += (targetEX - this.smoothEye.x) * eyeLerp;
    this.smoothEye.y += (targetEY - this.smoothEye.y) * eyeLerp;

    // Head velocity for inertial spring excitation
    const velX = (this.smoothHead.x - this.prevHead.x) / dt;
    const velY = (this.smoothHead.y - this.prevHead.y) / dt;
    const velZ = (this.smoothHead.z - this.prevHead.z) / dt;

    // 2. Auto-blink cycle (natural 3-5s intervals, 190ms crisp blink)
    if (p.autoBlink && this.blinkPhase < 0 && this.time >= this.nextBlinkAt) {
      this.blinkPhase = 0;
      this.nextBlinkAt = this.time + 2.8 + Math.random() * 2.8;
    }
    if (this.blinkPhase >= 0) {
      this.blinkPhase += dt / 0.19;
      if (this.blinkPhase >= 1) {
        this.blinkPhase = -1;
        this.autoBlinkVal = 0;
      } else {
        // Fast close, smooth ease-out open
        const t = this.blinkPhase;
        this.autoBlinkVal = t < 0.42 ? Math.sin((t / 0.42) * Math.PI * 0.5) : Math.cos(((t - 0.42) / 0.58) * Math.PI * 0.5);
      }
    } else {
      this.autoBlinkVal = 0;
    }

    // 3. Step springs for each physics-enabled layer
    const wind = Math.sin(this.time * 1.45) * 0.65 + Math.sin(this.time * 3.1) * 0.35;
    const activeLayers =
      this.mode === "single" && this.singleImageLayer
        ? [this.singleImageLayer]
        : this.layers;
    for (const layer of activeLayers) {
      const phys = layer.def.physics;
      if (!phys) continue;
      if (!p.physicsEnabled) {
        layer.spring.x *= 0.85;
        layer.spring.y *= 0.85;
        layer.spring.vx = 0;
        layer.spring.vy = 0;
        continue;
      }
      const amp = (phys.amp || 1.0) * p.physicsStrength;
      // Gravity tilt + head acceleration inertia + soft breeze
      const driveX =
        (-this.smoothHead.z * 0.85 - velX * 0.22 - velZ * 0.25 + wind * p.windStrength * 0.42) * amp;
      const driveY =
        (this.smoothHead.y * 0.35 - velY * 0.16 + Math.cos(this.time * 1.9) * p.windStrength * 0.15) * amp;

      layer.spring.step(driveX, driveY, dt, 1.0, p.physicsDamping);
    }
  }

  _computeMouthOpen() {
    const p = this.params;
    let m = p.mouthOpen;
    if (p.talkDemo) {
      const wave =
        0.5 +
        0.32 * Math.sin(this.time * 9.5) +
        0.18 * Math.sin(this.time * 17.3) * Math.cos(this.time * 3.7);
      m = Math.max(m, Math.max(0, Math.min(1, wave * 0.95)));
    }
    if (p.micLevel > 0.02) {
      m = Math.max(m, Math.min(1, p.micLevel));
    }
    return m;
  }

  _deformLayerMesh(layer) {
    const d = layer.def;
    const { nx, ny } = layer.topo;
    const pos = layer.positions;
    const p = this.params;

    const breath = Math.sin(this.time * 2.1 * p.breathSpeed);
    const breathSlow = Math.sin(this.time * 1.05 * p.breathSpeed);
    const hx = this.smoothHead.x;
    const hy = this.smoothHead.y;
    const hz = this.smoothHead.z;
    const ex = this.smoothEye.x;
    const ey = this.smoothEye.y;
    const blink = Math.max(p.blink, this.autoBlinkVal);
    const mouthOpen = this._computeMouthOpen();
    const parScale = p.parallaxStrength;

    const headPivotX = this.rig.headPivot.x;
    const headPivotY = this.rig.headPivot.y;

    // Eye tilt unit vectors (eye axis tilted ~34 deg clockwise on screen)
    const eyeRad = (this.rig.eyeTiltDeg || 34) * (Math.PI / 180);
    const eyeCos = Math.cos(eyeRad);
    const eyeSin = Math.sin(eyeRad);
    // Normal pointing downward-left (closing direction of upper lid!)
    const lidDownX = -eyeSin;
    const lidDownY = eyeCos;

    // Head-space global transform
    const isHeadChild = d.parent === "head";
    const isTorsoChild = d.parent === "torso";

    const headAngle = (hz * 7.5 + breathSlow * 0.65) * (Math.PI / 180);
    const headDx = hx * 14 * parScale;
    const headDy = hy * 11 * parScale - breath * 4.5;

    const torsoAngle = (hx * 1.4 + breathSlow * 0.35) * (Math.PI / 180);
    const torsoDy = -breath * 4.2;
    const torsoDx = hx * 4.0 * parScale;

    const sx = layer.spring.x;
    const sy = layer.spring.y;
    const bendPx = (d.physics?.bend || 0) * p.physicsStrength;

    // User calibration overrides
    const userRot = (d.rotation || 0) * (Math.PI / 180);
    const userScX = d.scaleX ?? 1;
    const userScY = d.scaleY ?? 1;
    const userOffX = d.offsetX || 0;
    const userOffY = d.offsetY || 0;

    const lx0 = d.x;
    const ly0 = d.y;
    const lw = d.w;
    const lh = d.h;
    const pivX = d.pivotX;
    const pivY = d.pivotY;

    let idx = 0;
    for (let j = 0; j <= ny; j++) {
      const v = j / ny;
      for (let i = 0; i <= nx; i++) {
        const u = i / nx;

        // 1. Base canvas coordinate + user calibration around layer pivot
        let x = lx0 + u * lw;
        let y = ly0 + v * lh;

        if (userScX !== 1 || userScY !== 1 || userRot !== 0) {
          let rx = (x - pivX) * userScX;
          let ry = (y - pivY) * userScY;
          if (userRot !== 0) {
            const cr = Math.cos(userRot);
            const sr = Math.sin(userRot);
            const nxr = rx * cr - ry * sr;
            const nyr = rx * sr + ry * cr;
            rx = nxr;
            ry = nyr;
          }
          x = pivX + rx;
          y = pivY + ry;
        }
        x += userOffX;
        y += userOffY;

        // 2. Per-part organic mesh deformation (BEFORE parent hierarchy transform)
        const mt = d.motionType;
        if (mt === "hair_front") {
          // Crown pinned at top (v=0), hair tips swing & flutter quadratically
          const flex = Math.pow(v, 1.65);
          const wave = Math.sin(this.time * 2.8 + u * 4.2) * 2.4 * p.windStrength;
          x += (sx * bendPx + wave) * flex;
          y += (sy * bendPx * 0.45 + Math.abs(sx) * 2.0) * flex;
          // 2.5D head yaw wraps bangs slightly across face
          x += hx * (6.5 * parScale) * (0.4 + 0.6 * v);
        } else if (mt === "hair_back") {
          const flex = Math.pow(v, 1.5);
          const wave = Math.sin(this.time * 2.2 + u * 3.0 + 1.0) * 2.0 * p.windStrength;
          x += (sx * bendPx * 0.9 + wave) * flex;
          y += sy * bendPx * 0.4 * flex;
        } else if (mt === "pendulum") {
          // Real rigid+flexible pendulum swing around earlobe pivot!
          const angle = Math.max(-0.42, Math.min(0.42, sx * 0.19));
          const rx = x - pivX;
          const ry = y - pivY;
          const ca = Math.cos(angle);
          const sa = Math.sin(angle);
          x = pivX + rx * ca - ry * sa;
          y = pivY + rx * sa + ry * ca;
          // Extra silk tassel whip near bottom (v > 0.45)
          const tailFlex = Math.pow(Math.max(0, (v - 0.35) / 0.65), 1.7);
          x += sx * bendPx * 0.55 * tailFlex;
        } else if (mt === "ribbon") {
          const flex = Math.pow(v, 1.55);
          const flutter = Math.sin(this.time * 3.1 + u * 5.0) * 2.2 * p.windStrength;
          x += (sx * bendPx + flutter) * flex;
          y += sy * bendPx * 0.4 * flex;
        } else if (mt === "ornament") {
          // Gentle bounce & subtle rotational spring on the crimson peony
          const angle = sx * 0.055;
          const rx = x - pivX;
          const ry = y - pivY;
          const ca = Math.cos(angle);
          const sa = Math.sin(angle);
          x = pivX + rx * ca - ry * sa + sx * bendPx * 0.5;
          y = pivY + rx * sa + ry * ca + sy * bendPx * 0.5;
        } else if (mt === "eye_iris") {
          // Track cursor along tilted eye plane, clamped neatly inside sclera
          const moveAlong = ex * 8.5 + ey * 2.0;
          const movePerp = ey * 5.0 - ex * 1.2;
          x += eyeCos * moveAlong + lidDownX * movePerp;
          y += eyeSin * moveAlong + lidDownY * movePerp;
        } else if (mt === "eye_lid_cover") {
          // Starts slid upward above sclera; slides down smoothly into stencil mask when blink -> 1
          const slide = (1.0 - blink) * -28.0 + blink * 2.5;
          x += lidDownX * slide;
          y += lidDownY * slide;
        } else if (mt === "eye_lash") {
          // Upper eyelash curves downward along tilted eye normal when blinking!
          const archWeight = Math.sin(u * Math.PI); // center of lash drops most
          const drop = blink * (13.5 * (0.45 + 0.55 * archWeight));
          x += lidDownX * drop;
          y += lidDownY * drop;
          // Slight subtle eyebrow/eye widen on upward gaze
          const gazeLift = -ey * 1.4 * (1 - blink);
          x += lidDownX * gazeLift;
          y += lidDownY * gazeLift;
        } else if (mt === "eye_far") {
          // Far eye compresses vertically along tilted normal when blinking
          const drop = blink * 5.5 * (1 - v);
          x += lidDownX * drop;
          y += lidDownY * drop;
        } else if (mt === "eyebrow") {
          const lift = (-p.browLift * 5.5 - ey * 2.0 + blink * 1.8);
          x += lidDownX * lift;
          y += lidDownY * lift;
        } else if (mt === "mouth_closed") {
          // Smooth gentle stretch as mouth prepares to open (0..0.24)
          const prep = Math.min(1, mouthOpen / 0.24);
          const scaleY = 1.0 + prep * 0.22;
          const ry = (y - pivY) * scaleY;
          y = pivY + ry + prep * 1.5;
        } else if (mt === "mouth_open") {
          // Real vertical jaw opening deformation (0.24..1.0) with ZERO ghost cross-fade!
          const t = Math.max(0, Math.min(1, (mouthOpen - 0.22) / 0.78));
          const scaleY = 0.42 + t * 0.66;
          const scaleX = 0.88 + t * 0.14;
          const rx = (x - pivX) * scaleX;
          const ry = (y - pivY) * scaleY;
          x = pivX + rx;
          y = pivY + ry + (1 - t) * 2.5;
        } else if (mt === "fg_hand") {
          // Foreground raised hand & right peony sleeve: subtle breathing float + 2.5D pop!
          const wristFlex = (1 - u) * 3.8;
          y += -breath * 3.2 - wristFlex * breath * 0.35 + sy * bendPx * 0.4;
          x += sx * bendPx * 0.35;
        } else if (mt === "sleeve_left") {
          // Left sleeve rests on ground at v=1 (pinned), breathes gently at shoulder v=0
          const shoulderW = 1 - v;
          y += -breath * 4.0 * shoulderW;
          x += sx * bendPx * 0.3 * shoulderW * (1 - u * 0.5);
        } else if (mt === "skirt") {
          // Subtle breathing expansion at upper knee fold
          const topW = 1 - v;
          y += -breath * 2.5 * topW;
          x += sx * bendPx * 0.35 * v;
        } else if (mt === "torso") {
          // Chest breathes organically (upper chest lifts slightly more than hip)
          const chestW = Math.max(0, 1 - v * 1.15);
          y += -breath * 3.2 * chestW;
          x += (u - 0.5) * breath * 3.5 * chestW;
        } else if (mt === "head") {
          // Subtle 2.5D perspective squeeze when turning left/right
          const dxFromCenter = x - 560;
          x += hx * (-Math.abs(dxFromCenter) * 0.015) * parScale;
        } else if (mt === "single_character") {
          // Single uploaded character image on 16x24 deformable WebGL2 grid:
          // - Upper head/hair zone (v < 0.45): 2.5D head yaw/pitch + spring inertia sway
          // - Mid chest zone (0.3..0.7): organic breathing expansion & rise
          // - Side/lower edges: subtle wind cloth/hair flutter
          const headWeight = Math.pow(Math.max(0, 1 - v / 0.55), 1.45);
          const upperWeight = 1 - v;
          const chestBell = Math.exp(-Math.pow((v - 0.46) / 0.22, 2));
          const sideEdge = Math.pow(Math.abs(u - 0.5) * 2, 1.4);
          const flutter = Math.sin(this.time * 2.5 + v * 5.2 + u * 3.1) * 4.0 * p.windStrength * sideEdge * (0.3 + 0.7 * upperWeight);

          // 2.5D perspective tilt around upper-center pivot
          const angle = (hz * 5.2 + breathSlow * 0.55) * (Math.PI / 180) * upperWeight;
          const rx = x - pivX;
          const ry = y - (ly0 + lh * 0.85);
          const ca = Math.cos(angle);
          const sa = Math.sin(angle);
          x = pivX + rx * ca - ry * sa;
          y = ly0 + lh * 0.85 + rx * sa + ry * ca;

          // Pseudo-3D yaw parallax (center protrudes forward relative to edges)
          const centerProtrude = Math.cos((u - 0.5) * Math.PI);
          x += hx * (18 * parScale) * (0.25 + 0.75 * headWeight) * (0.55 + 0.45 * centerProtrude);
          y += hy * (13 * parScale) * (0.2 + 0.8 * headWeight);

          // Organic breathing & spring sway
          y += -breath * (5.5 * chestBell + 3.2 * headWeight);
          x += (u - 0.5) * breath * 6.5 * chestBell;
          x += sx * bendPx * (0.35 * upperWeight + 0.65 * sideEdge) + flutter;
          y += sy * bendPx * 0.35 * headWeight;
        }

        // 3. Parent hierarchy + Z-depth parallax
        const parallax = (d.parallax || 0) * parScale;

        if (isHeadChild) {
          const rx = x - headPivotX;
          const ry = y - headPivotY;
          const ca = Math.cos(headAngle);
          const sa = Math.sin(headAngle);
          x = headPivotX + rx * ca - ry * sa + headDx + hx * 13 * parallax;
          y = headPivotY + rx * sa + ry * ca + headDy + hy * 9 * parallax;
        } else if (isTorsoChild) {
          const tpx = 470;
          const tpy = 1120;
          const rx = x - tpx;
          const ry = y - tpy;
          const ca = Math.cos(torsoAngle);
          const sa = Math.sin(torsoAngle);
          x = tpx + rx * ca - ry * sa + torsoDx + hx * 16 * parallax;
          y = tpy + rx * sa + ry * ca + torsoDy + hy * 11 * parallax;
        } else {
          // Root-anchored layers (legs/heels/bg) still get tiny grounding parallax
          x += hx * 8 * parallax;
          y += hy * 5 * parallax;
        }

        pos[idx++] = x;
        pos[idx++] = y;
      }
    }

    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, layer.posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, pos, gl.DYNAMIC_DRAW);
  }

  _drawSimpleQuad(layer, opacity, parallaxFactor = 0) {
    const d = layer.def;
    const { nx, ny } = layer.topo;
    const pos = layer.positions;
    const hx = this.smoothHead.x * parallaxFactor;
    const hy = this.smoothHead.y * parallaxFactor;
    let idx = 0;
    for (let j = 0; j <= ny; j++) {
      const v = j / ny;
      for (let i = 0; i <= nx; i++) {
        const u = i / nx;
        pos[idx++] = d.x + u * d.w + hx;
        pos[idx++] = d.y + v * d.h + hy;
      }
    }
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, layer.posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, pos, gl.DYNAMIC_DRAW);
    this._drawMesh(layer, opacity, 0.002, [1, 1, 1]);
  }

  _drawMesh(layer, opacity, alphaCut = 0.002, tint = [1, 1, 1]) {
    const gl = this.gl;
    gl.useProgram(this.prog);
    gl.uniform2f(this.loc.u_canvasSize, this.rig.canvasWidth, this.rig.canvasHeight);
    gl.uniform2f(this.loc.u_viewportSize, this.canvas.width, this.canvas.height);
    gl.uniform2f(this.loc.u_pan, this.pan.x, this.pan.y);
    gl.uniform1f(this.loc.u_zoom, this.zoom);
    gl.uniform1f(this.loc.u_opacity, opacity);
    gl.uniform1f(this.loc.u_alphaCut, alphaCut);
    gl.uniform3f(this.loc.u_tint, tint[0], tint[1], tint[2]);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, layer.tex);
    gl.uniform1i(this.loc.u_tex, 0);

    gl.bindVertexArray(layer.vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, layer.idxBuf);
    gl.drawElements(gl.TRIANGLES, layer.topo.indices.length, gl.UNSIGNED_SHORT, 0);
    gl.bindVertexArray(null);
  }

  _drawWireframe(layer, isSelected) {
    const gl = this.gl;
    gl.useProgram(this.wireProg);
    gl.uniform2f(this.wireLoc.u_canvasSize, this.rig.canvasWidth, this.rig.canvasHeight);
    gl.uniform2f(this.wireLoc.u_viewportSize, this.canvas.width, this.canvas.height);
    gl.uniform2f(this.wireLoc.u_pan, this.pan.x, this.pan.y);
    gl.uniform1f(this.wireLoc.u_zoom, this.zoom);
    if (isSelected) {
      gl.uniform4f(this.wireLoc.u_wireColor, 0.98, 0.80, 0.08, 0.92);
    } else {
      gl.uniform4f(this.wireLoc.u_wireColor, 0.13, 0.88, 0.82, 0.34);
    }
    gl.bindVertexArray(layer.vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, layer.wireIdxBuf);
    gl.drawElements(gl.LINES, layer.topo.wireIndices.length, gl.UNSIGNED_SHORT, 0);
    gl.bindVertexArray(null);
  }

  render() {
    if (!this.rig || this._isLoading) return;
    this.resize();
    const gl = this.gl;
    const p = this.params;

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearStencil(0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    gl.enable(gl.BLEND);
    // Premultiplied alpha blending for crisp edges & clean OBS transparency
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);

    // Optional original white-peony background with subtle inverse parallax
    if (p.showBackground && this.bgLayer) {
      this._drawSimpleQuad(this.bgLayer, 1.0, -14 * p.parallaxStrength);
    }

    // Single-image quick-swap 2.5D mode
    if (this.mode === "single" && this.singleImageLayer) {
      this._deformLayerMesh(this.singleImageLayer);
      gl.disable(gl.STENCIL_TEST);
      this._drawMesh(this.singleImageLayer, 1.0, 0.003, [1, 1, 1]);
      if (p.showWireframe) {
        this._drawWireframe(this.singleImageLayer, true);
      }
      return;
    }

    // Sort active layers by zIndex
    const sorted = [...this.layers].sort((a, b) => a.def.zIndex - b.def.zIndex);
    const mouthOpen = this._computeMouthOpen();
    const blink = Math.max(p.blink, this.autoBlinkVal);

    // Compute deformed vertex positions for all visible layers
    for (const layer of sorted) {
      this._deformLayerMesh(layer);
    }

    // Render with WebGL2 Stencil Buffer eye masking
    for (const layer of sorted) {
      const d = layer.def;
      let opacity = d.opacity ?? 1.0;

      // Crisp non-ghosting mouth switch (0..0.24 = closed solid, >=0.24 = open solid with mesh jaw scale!)
      // Eliminates translucent double-mouth ghosting at intermediate mouthOpen values.
      if (d.motionType === "mouth_closed") {
        if (mouthOpen >= 0.24) continue;
      } else if (d.motionType === "mouth_open") {
        if (mouthOpen < 0.24) continue;
      } else if (d.motionType === "eye_lid_cover") {
        if (blink < 0.02) continue;
        opacity *= Math.min(1.0, blink * 1.45);
      } else if (!d.visible) {
        continue;
      }

      if (opacity <= 0.005) continue;

      const tint =
        d.id === "head_face" && p.blushBoost > 0
          ? [1.0, 1.0 - p.blushBoost * 0.07, 1.0 - p.blushBoost * 0.06]
          : [1, 1, 1];

      if (d.isStencilMask) {
        // Write sclera shape into WebGL2 Stencil buffer = 1
        gl.enable(gl.STENCIL_TEST);
        gl.stencilMask(0xff);
        gl.stencilFunc(gl.ALWAYS, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        this._drawMesh(layer, opacity, 0.2, tint);
        gl.stencilMask(0x00);
        gl.disable(gl.STENCIL_TEST);
      } else if (d.clipToStencil) {
        // Strictly clip iris & closing eyelid inside the sclera stencil mask!
        gl.enable(gl.STENCIL_TEST);
        gl.stencilMask(0x00);
        gl.stencilFunc(gl.EQUAL, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        this._drawMesh(layer, opacity, 0.01, tint);
        gl.disable(gl.STENCIL_TEST);
      } else {
        gl.disable(gl.STENCIL_TEST);
        this._drawMesh(layer, opacity, 0.003, tint);
      }
    }

    // Optional Mesh Wireframe overlay
    if (p.showWireframe) {
      gl.disable(gl.STENCIL_TEST);
      for (const layer of sorted) {
        if (!layer.def.visible && layer.def.id !== p.selectedLayerId) continue;
        this._drawWireframe(layer, layer.def.id === p.selectedLayerId);
      }
    }

    // Optional Master Reference Overlay for pixel-accurate alignment inspection!
    if (p.masterOverlayOpacity > 0.005 && this.masterLayer) {
      gl.disable(gl.STENCIL_TEST);
      this._drawSimpleQuad(this.masterLayer, p.masterOverlayOpacity, 0);
    }
  }
}
