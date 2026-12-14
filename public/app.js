import { WebGL2Live2DEngine } from "./engine/webgl2-live2d.js";

const canvas = document.getElementById("live2d-canvas");
const stageWrap = document.getElementById("stage-wrap");
const loadingMask = document.getElementById("loading-mask");
const fpsVal = document.getElementById("fps-val");
const layerCountVal = document.getElementById("layer-count-val");

const engine = new WebGL2Live2DEngine(canvas);
const toastEl = document.getElementById("studio-toast");
const stageDropOverlay = document.getElementById("stage-drop-overlay");
const stageDropHint = document.getElementById("stage-drop-hint");
const modeBadgeEl = document.getElementById("mode-badge");
const selReplaceLayer = document.getElementById("sel-replace-layer");
const charTitleEl = document.getElementById("char-title");
const btnBgOriginal = document.getElementById("btn-bg-original");
let rigData = null;
let currentRigUrl = "rig_punk.json";
let micStream = null;
let micAnalyser = null;
let toastTimer = null;

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2600);
}

function readFileAsImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`无法解析图片文件：${file.name}`));
    };
    img.src = url;
  });
}

function loadUrlAsImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`无法加载图片：${url}`));
    img.src = url;
  });
}

function syncModeUI() {
  const isSingle = engine.mode === "single";
  modeBadgeEl.style.display = isSingle ? "inline-block" : "none";
  layerCountVal.textContent = isSingle ? "1 (单图2.5D)" : String(rigData ? rigData.layers.length : 20);
}

// OBS transparent query mode (?obs=1)
const urlParams = new URLSearchParams(window.location.search);
if (urlParams.get("obs") === "1") {
  document.body.classList.add("obs-clean", "obs-query", "bg-transparent");
  stageWrap.classList.add("bg-obs");
}

engine.onStats = ({ fps }) => {
  fpsVal.textContent = String(fps);
};

// Pointer tracking + drag pan + wheel zoom
let dragging = false;
let dragStart = { x: 0, y: 0 };
let panStart = { x: 0, y: 0 };

window.addEventListener("pointermove", (e) => {
  const rect = stageWrap.getBoundingClientRect();
  const nx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
  const ny = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1;
  engine.setMouseNormalized(nx, ny);

  if (dragging) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    engine.pan.x = panStart.x + (e.clientX - dragStart.x) * dpr;
    engine.pan.y = panStart.y + (e.clientY - dragStart.y) * dpr;
  }
});

canvas.addEventListener("pointerdown", (e) => {
  dragging = true;
  dragStart = { x: e.clientX, y: e.clientY };
  panStart = { x: engine.pan.x, y: engine.pan.y };
});

window.addEventListener("pointerup", () => {
  dragging = false;
});

canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const delta = e.deltaY > 0 ? 0.92 : 1.08;
  engine.zoom = Math.max(0.45, Math.min(2.8, engine.zoom * delta));
}, { passive: false });

canvas.addEventListener("dblclick", () => {
  engine.pan.x = 0;
  engine.pan.y = 0;
  engine.zoom = 1.0;
});

// Background switcher
document.querySelectorAll("[data-bg]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("[data-bg]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const mode = btn.dataset.bg;
    stageWrap.classList.remove("bg-checker", "bg-green", "bg-obs");
    document.body.classList.remove("bg-transparent");
    engine.params.showBackground = false;
    if (mode === "original") {
      engine.params.showBackground = true;
    } else if (mode === "checker") {
      stageWrap.classList.add("bg-checker");
    } else if (mode === "green") {
      stageWrap.classList.add("bg-green");
    }
  });
});

document.getElementById("btn-reset-view").addEventListener("click", () => {
  engine.pan.x = 0;
  engine.pan.y = 0;
  engine.zoom = 1.0;
});

function toggleObsClean() {
  document.body.classList.toggle("obs-clean");
}
document.getElementById("btn-obs-clean").addEventListener("click", toggleObsClean);
document.getElementById("obs-restore-btn").addEventListener("click", toggleObsClean);
window.addEventListener("keydown", (e) => {
  if (e.key.toLowerCase() === "h" && e.target.tagName !== "INPUT") {
    toggleObsClean();
  }
});

// Panel tabs
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-pane").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(`pane-${btn.dataset.tab}`).classList.add("active");
  });
});

// Expression presets
const PRESETS = {
  default: { blink: 0, mouthOpen: 0, browLift: 0, blushBoost: 0, talkDemo: false },
  smile: { blink: 0.14, mouthOpen: 0.35, browLift: 0.45, blushBoost: 0.35, talkDemo: false },
  wink: { blink: 0.58, mouthOpen: 0.12, browLift: 0.25, blushBoost: 0.2, talkDemo: false },
  speak: { blink: 0, mouthOpen: 0.2, browLift: 0.2, blushBoost: 0.15, talkDemo: true },
  shy: { blink: 0.22, mouthOpen: 0.08, browLift: -0.35, blushBoost: 1.0, talkDemo: false },
};

document.querySelectorAll("[data-preset]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("[data-preset]").forEach((b) => b.classList.remove("active-preset"));
    btn.classList.add("active-preset");
    const cfg = PRESETS[btn.dataset.preset];
    Object.assign(engine.params, cfg);
    document.getElementById("sl-blink").value = cfg.blink;
    document.getElementById("val-blink").textContent = cfg.blink.toFixed(2);
    document.getElementById("sl-mouth").value = cfg.mouthOpen;
    document.getElementById("val-mouth").textContent = cfg.mouthOpen.toFixed(2);
    document.getElementById("chk-talk").checked = cfg.talkDemo;
  });
});

document.getElementById("btn-blink-now").addEventListener("click", () => engine.triggerBlink());
document.getElementById("btn-shake").addEventListener("click", () => engine.triggerShakeImpulse(1.2));
document.getElementById("btn-shake-2").addEventListener("click", () => engine.triggerShakeImpulse(1.4));

// Checkboxes
document.getElementById("chk-mouse").addEventListener("change", (e) => {
  engine.params.mouseFollow = e.target.checked;
});
document.getElementById("chk-autoblink").addEventListener("change", (e) => {
  engine.params.autoBlink = e.target.checked;
});
document.getElementById("chk-physics").addEventListener("change", (e) => {
  engine.params.physicsEnabled = e.target.checked;
});
document.getElementById("chk-talk").addEventListener("change", (e) => {
  engine.params.talkDemo = e.target.checked;
});
document.getElementById("chk-wire").addEventListener("change", (e) => {
  engine.params.showWireframe = e.target.checked;
});

// Microphone real-time lip sync
document.getElementById("chk-mic").addEventListener("change", async (e) => {
  if (e.target.checked) {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(micStream);
      micAnalyser = ctx.createAnalyser();
      micAnalyser.fftSize = 256;
      src.connect(micAnalyser);
      const data = new Uint8Array(micAnalyser.frequencyBinCount);
      const pollMic = () => {
        if (!micAnalyser) return;
        micAnalyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / data.length);
        engine.params.micLevel = Math.min(1, Math.max(0, (rms - 0.015) * 8.5));
        requestAnimationFrame(pollMic);
      };
      pollMic();
    } catch (err) {
      e.target.checked = false;
      alert("无法获取麦克风权限：" + err.message);
    }
  } else {
    if (micStream) micStream.getTracks().forEach((t) => t.stop());
    micStream = null;
    micAnalyser = null;
    engine.params.micLevel = 0;
  }
});

// Manual sliders
function bindSlider(id, valId, prop, fmt = (v) => v.toFixed(2), onExtra = null) {
  const sl = document.getElementById(id);
  const vl = document.getElementById(valId);
  sl.addEventListener("input", () => {
    const v = parseFloat(sl.value);
    engine.params[prop] = v;
    vl.textContent = fmt(v);
    if (onExtra) onExtra(v);
  });
}

bindSlider("sl-hx", "val-hx", "headX", (v) => v.toFixed(2), () => {
  engine.params.mouseFollow = false;
  document.getElementById("chk-mouse").checked = false;
});
bindSlider("sl-hy", "val-hy", "headY", (v) => v.toFixed(2), () => {
  engine.params.mouseFollow = false;
  document.getElementById("chk-mouse").checked = false;
});
bindSlider("sl-hz", "val-hz", "headZ", (v) => v.toFixed(2), () => {
  engine.params.mouseFollow = false;
  document.getElementById("chk-mouse").checked = false;
});
bindSlider("sl-blink", "val-blink", "blink");
bindSlider("sl-mouth", "val-mouth", "mouthOpen");
bindSlider("sl-breath", "val-breath", "breathSpeed", (v) => `${v.toFixed(2)}x`);
const hudOverlayWarn = document.getElementById("hud-overlay-warn");
bindSlider("sl-overlay", "val-overlay", "masterOverlayOpacity", (v) => `${Math.round(v * 100)}%`, (v) => {
  if (v > 0.005) {
    hudOverlayWarn.style.display = "inline-flex";
    hudOverlayWarn.textContent = `原图叠加校准中 ${Math.round(v * 100)}% · 点击关闭消除叠影`;
  } else {
    hudOverlayWarn.style.display = "none";
  }
});
hudOverlayWarn.addEventListener("click", () => {
  engine.params.masterOverlayOpacity = 0;
  document.getElementById("sl-overlay").value = 0;
  document.getElementById("val-overlay").textContent = "0%";
  hudOverlayWarn.style.display = "none";
});
bindSlider("sl-pstr", "val-pstr", "physicsStrength", (v) => `${v.toFixed(2)}x`);
bindSlider("sl-pdamp", "val-pdamp", "physicsDamping", (v) => `${v.toFixed(2)}x`);
bindSlider("sl-wind", "val-wind", "windStrength");
bindSlider("sl-par", "val-par", "parallaxStrength", (v) => `${v.toFixed(2)}x`);

// Layer list & calibration inspector
const layerListEl = document.getElementById("layer-list");
const inspectorEl = document.getElementById("layer-inspector");
let activeLayerDef = null;

function renderLayerList() {
  layerListEl.innerHTML = "";
  const sorted = [...rigData.layers].sort((a, b) => b.zIndex - a.zIndex);
  for (const d of sorted) {
    const gpuLayer = engine.layers.find((l) => l.def.id === d.id);
    const row = document.createElement("div");
    row.className = "layer-item" + (activeLayerDef?.id === d.id ? " selected" : "");

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !!d.visible;
    cb.addEventListener("click", (e) => e.stopPropagation());
    cb.addEventListener("change", () => {
      d.visible = cb.checked;
    });

    const label = document.createElement("span");
    label.textContent = d.name;

    row.append(cb, label);
    if (gpuLayer?.replaced) {
      const tag = document.createElement("span");
      tag.className = "replaced-badge";
      tag.textContent = "已替换";
      row.appendChild(tag);
    }

    const zTag = document.createElement("span");
    zTag.className = "layer-z";
    zTag.textContent = `Z:${d.zIndex}`;

    row.appendChild(zTag);
    row.addEventListener("click", () => selectLayer(d));
    layerListEl.appendChild(row);
  }
}

function populateReplaceLayerSelect() {
  selReplaceLayer.innerHTML = "";
  const sorted = [...rigData.layers].sort((a, b) => b.zIndex - a.zIndex);
  for (const d of sorted) {
    const opt = document.createElement("option");
    opt.value = d.id;
    opt.textContent = `[Z:${d.zIndex}] ${d.name} (${d.id})`;
    selReplaceLayer.appendChild(opt);
  }
  if (activeLayerDef) {
    selReplaceLayer.value = activeLayerDef.id;
  } else {
    selReplaceLayer.value = "peony_flower";
  }
}

function selectLayer(def) {
  activeLayerDef = def;
  engine.params.selectedLayerId = def.id;
  if (selReplaceLayer) selReplaceLayer.value = def.id;
  inspectorEl.style.display = "flex";
  document.getElementById("insp-name").textContent = `微调：${def.name}`;
  document.getElementById("sl-lox").value = def.offsetX || 0;
  document.getElementById("val-lox").textContent = String(def.offsetX || 0);
  document.getElementById("sl-loy").value = def.offsetY || 0;
  document.getElementById("val-loy").textContent = String(def.offsetY || 0);
  document.getElementById("sl-lsc").value = def.scaleX || 1;
  document.getElementById("val-lsc").textContent = (def.scaleX || 1).toFixed(2);
  document.getElementById("sl-lrot").value = def.rotation || 0;
  document.getElementById("val-lrot").textContent = `${def.rotation || 0}°`;
  document.getElementById("sl-lz").value = def.zIndex;
  document.getElementById("val-lz").textContent = String(def.zIndex);
  renderLayerList();
}

document.getElementById("sl-lox").addEventListener("input", (e) => {
  if (!activeLayerDef) return;
  activeLayerDef.offsetX = parseFloat(e.target.value);
  document.getElementById("val-lox").textContent = String(activeLayerDef.offsetX);
});
document.getElementById("sl-loy").addEventListener("input", (e) => {
  if (!activeLayerDef) return;
  activeLayerDef.offsetY = parseFloat(e.target.value);
  document.getElementById("val-loy").textContent = String(activeLayerDef.offsetY);
});
document.getElementById("sl-lsc").addEventListener("input", (e) => {
  if (!activeLayerDef) return;
  const sc = parseFloat(e.target.value);
  activeLayerDef.scaleX = sc;
  activeLayerDef.scaleY = sc;
  document.getElementById("val-lsc").textContent = sc.toFixed(2);
});
document.getElementById("sl-lrot").addEventListener("input", (e) => {
  if (!activeLayerDef) return;
  activeLayerDef.rotation = parseFloat(e.target.value);
  document.getElementById("val-lrot").textContent = `${activeLayerDef.rotation}°`;
});
document.getElementById("sl-lz").addEventListener("input", (e) => {
  if (!activeLayerDef) return;
  activeLayerDef.zIndex = parseInt(e.target.value, 10);
  document.getElementById("val-lz").textContent = String(activeLayerDef.zIndex);
  renderLayerList();
});
document.getElementById("btn-reset-layer").addEventListener("click", () => {
  if (!activeLayerDef) return;
  activeLayerDef.offsetX = 0;
  activeLayerDef.offsetY = 0;
  activeLayerDef.scaleX = 1;
  activeLayerDef.scaleY = 1;
  activeLayerDef.rotation = 0;
  selectLayer(activeLayerDef);
});

document.getElementById("btn-export-rig").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(rigData, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "rig.json";
  a.click();
});

function renderAlignReport() {
  const tbody = document.querySelector("#align-table tbody");
  tbody.innerHTML = "";
  const rep = rigData.alignmentReport || {};
  for (const [key, info] of Object.entries(rep)) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${key}</td><td>${info.scale}x</td><td>${info.dx >= 0 ? "+" : ""}${info.dx}, ${info.dy >= 0 ? "+" : ""}${info.dy}</td><td>${info.score}</td>`;
    tbody.appendChild(tr);
  }
}

// ====== IMAGE REPLACEMENT HANDLERS ======

async function handleReplaceLayerFile(layerId, file) {
  try {
    const img = await readFileAsImage(file);
    const chromaKey = document.getElementById("sel-layer-chroma").value;
    const fitMode = document.getElementById("sel-layer-fit").value;
    const layer = engine.replaceLayerTexture(layerId, img, {
      chromaKey,
      fitMode,
      fileName: file.name,
    });
    syncModeUI();
    renderLayerList();
    showToast(`已替换图层「${layer.def.name}」← ${file.name}`);
  } catch (err) {
    showToast(err.message);
  }
}

async function handleBatchReplaceFiles(files) {
  const chromaKey = document.getElementById("sel-layer-chroma").value;
  const fitMode = document.getElementById("sel-layer-fit").value;
  let matched = 0;
  for (const file of Array.from(files)) {
    const stem = file.name.toLowerCase().replace(/\.[^.]+$/, "");
    const target = rigData.layers.find((d) => {
      const id = d.id.toLowerCase();
      const base = d.file.split("/").pop().toLowerCase().replace(/\.[^.]+$/, "");
      return stem === id || stem === base || stem.includes(id);
    });
    if (target) {
      const img = await readFileAsImage(file);
      engine.replaceLayerTexture(target.id, img, { chromaKey, fitMode, fileName: file.name });
      matched++;
    }
  }
  syncModeUI();
  renderLayerList();
  if (matched > 0) {
    showToast(`批量热替换完成：成功匹配 ${matched} / ${files.length} 个图层`);
  } else {
    showToast("未匹配到对应图层文件名（请包含如 hair_bangs / peony_flower / eye_iris 等 ID）");
  }
}

async function handleSingleCharFile(file) {
  try {
    const img = await readFileAsImage(file);
    const chromaKey = document.getElementById("sel-single-chroma").value;
    engine.setSingleImageCharacter(img, { chromaKey, name: file.name });
    syncModeUI();
    showToast(`已载入单图 2.5D 立绘：${file.name}`);
  } catch (err) {
    showToast(err.message);
  }
}

async function handleBgFile(file) {
  try {
    const img = await readFileAsImage(file);
    engine.replaceBackgroundTexture(img);
    document.querySelectorAll("[data-bg]").forEach((b) => b.classList.remove("active"));
    const origBtn = document.querySelector('[data-bg="original"]');
    if (origBtn) origBtn.classList.add("active");
    stageWrap.classList.remove("bg-checker", "bg-green", "bg-obs");
    showToast(`已替换舞台背景图：${file.name}`);
  } catch (err) {
    showToast(err.message);
  }
}

function wireDropzone(zoneId, inputId, onFiles) {
  const zone = document.getElementById(zoneId);
  const input = document.getElementById(inputId);
  zone.addEventListener("click", () => input.click());
  input.addEventListener("change", () => {
    if (input.files && input.files.length > 0) {
      onFiles(input.files);
      input.value = "";
    }
  });
  zone.addEventListener("dragover", (e) => {
    e.preventDefault();
    zone.classList.add("dragover");
  });
  zone.addEventListener("dragleave", () => zone.classList.remove("dragover"));
  zone.addEventListener("drop", (e) => {
    e.preventDefault();
    zone.classList.remove("dragover");
    if (e.dataTransfer?.files?.length) onFiles(e.dataTransfer.files);
  });
}

wireDropzone("drop-layer-img", "file-layer-img", (files) => {
  handleReplaceLayerFile(selReplaceLayer.value, files[0]);
});
wireDropzone("drop-single-char", "file-single-char", (files) => {
  handleSingleCharFile(files[0]);
});
wireDropzone("drop-bg-img", "file-bg-img", (files) => {
  handleBgFile(files[0]);
});

// Inspector quick replace / restore buttons
const fileInspReplace = document.getElementById("file-insp-replace");
document.getElementById("btn-insp-replace").addEventListener("click", () => {
  if (!activeLayerDef) return;
  fileInspReplace.click();
});
fileInspReplace.addEventListener("change", () => {
  if (activeLayerDef && fileInspReplace.files?.length) {
    handleReplaceLayerFile(activeLayerDef.id, fileInspReplace.files[0]);
    fileInspReplace.value = "";
  }
});
document.getElementById("btn-insp-restore-tex").addEventListener("click", () => {
  if (!activeLayerDef) return;
  engine.restoreLayerTexture(activeLayerDef.id);
  renderLayerList();
  showToast(`已恢复图层「${activeLayerDef.name}」默认贴图`);
});

// Batch replace & restore buttons
const fileBatchLayers = document.getElementById("file-batch-layers");
document.getElementById("btn-batch-layers").addEventListener("click", () => fileBatchLayers.click());
fileBatchLayers.addEventListener("change", () => {
  if (fileBatchLayers.files?.length) {
    handleBatchReplaceFiles(fileBatchLayers.files);
    fileBatchLayers.value = "";
  }
});

document.getElementById("btn-restore-selected-layer").addEventListener("click", () => {
  const lid = selReplaceLayer.value;
  engine.restoreLayerTexture(lid);
  renderLayerList();
  showToast(`已恢复图层 ${lid} 默认贴图`);
});

document.getElementById("btn-restore-all").addEventListener("click", () => {
  engine.restoreAllLayerTextures();
  syncModeUI();
  renderLayerList();
  showToast("已全部恢复 20 层默认贴图");
});

document.getElementById("btn-back-to-rig").addEventListener("click", () => {
  engine.restoreMultiLayerRig();
  syncModeUI();
  showToast(`已切回多层模式：${rigData.characterName}`);
});

document.getElementById("btn-restore-bg").addEventListener("click", () => {
  engine.restoreBackgroundTexture();
  showToast("已恢复角色原图背景");
});

// Multi-character rig switcher!
async function loadCharacterRig(rigUrl) {
  loadingMask.style.display = "flex";
  try {
    currentRigUrl = rigUrl;
    rigData = await engine.loadRig(rigUrl);
    activeLayerDef = null;
    inspectorEl.style.display = "none";

    // Update character title, layer count & default mouth/background state
    charTitleEl.textContent = rigData.characterName || "Live2.5D 角色";
    document.title = `零 SDK WebGL2 Live2.5D 工作台 — ${rigData.characterName}`;
    btnBgOriginal.textContent = rigData.backgroundLabel || "原图白牡丹";

    const defMouth = rigData.defaultMouthOpen ?? 0;
    engine.params.mouthOpen = defMouth;
    engine.params.blink = 0;
    engine.params.talkDemo = false;
    document.getElementById("sl-mouth").value = defMouth;
    document.getElementById("val-mouth").textContent = defMouth.toFixed(2);
    document.getElementById("sl-blink").value = 0;
    document.getElementById("val-blink").textContent = "0.00";
    document.getElementById("chk-talk").checked = false;

    // Default background mode (unless OBS transparent query mode is active)
    if (urlParams.get("obs") !== "1") {
      const wantOrig = rigData.defaultBackground === "original";
      engine.params.showBackground = wantOrig;
      stageWrap.classList.remove("bg-checker", "bg-green", "bg-obs");
      document.querySelectorAll("[data-bg]").forEach((b) => b.classList.remove("active"));
      const targetBgBtn = document.querySelector(`[data-bg="${wantOrig ? "original" : "dark"}"]`);
      if (targetBgBtn) targetBgBtn.classList.add("active");
    }

    // Highlight active character button
    document.querySelectorAll("[data-switch-rig]").forEach((b) => {
      b.classList.toggle("primary", b.dataset.switchRig === rigUrl);
    });

    renderLayerList();
    populateReplaceLayerSelect();
    renderAlignReport();
    syncModeUI();
    loadingMask.style.display = "none";
    setTimeout(() => engine.triggerShakeImpulse(0.9), 220);
    showToast(`已切换角色：${rigData.characterName}（${rigData.layers.length} 层）`);
  } catch (err) {
    loadingMask.innerHTML = `<div style="color:#f87171;">加载失败：${err.message}</div>`;
    console.error(err);
  }
}

document.querySelectorAll("[data-switch-rig]").forEach((btn) => {
  btn.addEventListener("click", () => loadCharacterRig(btn.dataset.switchRig));
});

// Built-in sample character quick-swap buttons (other 2 Flow characters!)
document.querySelectorAll("[data-sample-char]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    try {
      const url = btn.dataset.sampleChar;
      const name = btn.dataset.sampleName || url;
      const img = await loadUrlAsImage(url);
      const chromaKey = document.getElementById("sel-single-chroma").value;
      engine.setSingleImageCharacter(img, { chromaKey, name });
      syncModeUI();
      showToast(`已切换为单图 2.5D 立绘：${name}`);
    } catch (err) {
      showToast(err.message);
    }
  });
});

// Global drag-and-drop onto WebGL2 stage
let stageDragCounter = 0;
stageWrap.addEventListener("dragenter", (e) => {
  e.preventDefault();
  stageDragCounter++;
  stageDropHint.textContent =
    activeLayerDef && document.getElementById("pane-layers").classList.contains("active")
      ? `松手将替换当前选中图层：${activeLayerDef.name}`
      : "松手将载入整张立绘（单图 2.5D 网格）或批量替换匹配图层";
  stageDropOverlay.classList.add("visible");
});
stageWrap.addEventListener("dragover", (e) => e.preventDefault());
stageWrap.addEventListener("dragleave", () => {
  stageDragCounter = Math.max(0, stageDragCounter - 1);
  if (stageDragCounter === 0) stageDropOverlay.classList.remove("visible");
});
stageWrap.addEventListener("drop", (e) => {
  e.preventDefault();
  stageDragCounter = 0;
  stageDropOverlay.classList.remove("visible");
  const files = e.dataTransfer?.files;
  if (!files || !files.length) return;
  if (files.length > 1) {
    handleBatchReplaceFiles(files);
  } else if (activeLayerDef && document.getElementById("pane-layers").classList.contains("active")) {
    handleReplaceLayerFile(activeLayerDef.id, files[0]);
  } else {
    handleSingleCharFile(files[0]);
  }
});

// Boot engine (supports ?char=peony or ?char=punk; defaults to punk!)
(async () => {
  const initialRig = urlParams.get("char") === "peony" ? "rig.json" : "rig_punk.json";
  await loadCharacterRig(initialRig);
  engine.start();
})();
