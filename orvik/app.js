/**
 * ORVIK — 4K Multi-Plane 2.5D Scroll Storytelling Engine
 * Pure reversible function of scroll progress p in [0, 1], with deterministic QA hooks:
 * ?p=<0..1>, ?screenshot=1, ?reducedMotion=1
 */
(() => {
  'use strict';

  const params = new URLSearchParams(window.location.search);
  const IS_SCREENSHOT = params.get('screenshot') === '1';
  const PARAM_P = params.has('p') ? clamp01(parseFloat(params.get('p'))) : null;
  const MEDIA_REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)');
  const IS_COARSE = window.matchMedia('(pointer: coarse)').matches;
  let reducedMotion = params.get('reducedMotion') === '1' || MEDIA_REDUCED.matches;
  MEDIA_REDUCED.addEventListener('change', (e) => {
    reducedMotion = params.get('reducedMotion') === '1' || e.matches;
    renderAt(currentP, true);
  });

  // Strict chapter & transition windows (aligned with qa_capture.mjs --transitions)
  const T1 = { start: 0.15, end: 0.21 }; // Lateral R->L concrete pier (S1 -> S2)
  const T2 = { start: 0.36, end: 0.42 }; // Vertical B->T concrete lintel (S2 -> S3)
  const T3 = { start: 0.57, end: 0.63 }; // Symmetrical parting steel shutters (S3 -> S4)
  const T4 = { start: 0.78, end: 0.84 }; // Lateral L->R dusk structural column (S4 -> S5)

  // DOM references
  const loader = document.getElementById('stage-loader');
  const header = document.getElementById('site-header');
  const btnHome = document.getElementById('btn-home');
  const coverTitle = document.getElementById('cover-title');

  const scenes = [
    document.getElementById('scene-1'),
    document.getElementById('scene-2'),
    document.getElementById('scene-3'),
    document.getElementById('scene-4'),
    document.getElementById('scene-5'),
  ];

  const layers = {
    s1Scene: document.getElementById('s1-scene'),
    s1Mid: document.getElementById('s1-mid'),
    s1Near: document.getElementById('s1-near'),
    s2Scene: document.getElementById('s2-scene'),
    s2Mid: document.getElementById('s2-mid'),
    s2Near: document.getElementById('s2-near'),
    s3Scene: document.getElementById('s3-scene'),
    s3Mid: document.getElementById('s3-mid'),
    s3Near: document.getElementById('s3-near'),
    s4Scene: document.getElementById('s4-scene'),
    s4Mid: document.getElementById('s4-mid'),
    s4Near: document.getElementById('s4-near'),
    s5Scene: document.getElementById('s5-scene'),
    s5Mid: document.getElementById('s5-mid'),
    s5Near: document.getElementById('s5-near'),
    w1Pier: document.getElementById('w1-pier'),
    w2Lintel: document.getElementById('w2-lintel'),
    w3Left: document.getElementById('w3-left'),
    w3Right: document.getElementById('w3-right'),
    w4Column: document.getElementById('w4-column'),
  };

  const beats = [
    document.getElementById('copy-1'),
    document.getElementById('copy-2'),
    document.getElementById('copy-3'),
    document.getElementById('copy-4'),
    document.getElementById('copy-5'),
  ];

  // Utility math
  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }
  function clamp01(v) {
    return Number.isFinite(v) ? clamp(v, 0, 1) : 0;
  }
  function invLerp(a, b, v) {
    return clamp01((v - a) / (b - a));
  }
  function smoothstep(t) {
    const x = clamp01(t);
    return x * x * (3 - 2 * x);
  }
  function beatAlpha(p, inA, inB, outA, outB) {
    if (p <= inA || p >= outB) return 0;
    if (p < inB) return smoothstep(invLerp(inA, inB, p));
    if (p > outA) return 1 - smoothstep(invLerp(outA, outB, p));
    return 1;
  }
  function setTransform(el, txPct, tyPct, scale = 1) {
    el.style.transform = `translate3d(${txPct.toFixed(3)}%, ${tyPct.toFixed(3)}%, 0) scale(${scale.toFixed(4)})`;
  }
  function setBlur(el, px) {
    if (px <= 0.15 || reducedMotion) {
      if (el.style.filter !== 'none') el.style.filter = 'none';
    } else {
      el.style.filter = `blur(${px.toFixed(2)}px)`;
    }
  }
  function setSceneActive(sceneEl, active, clipPath = 'none') {
    sceneEl.classList.toggle('is-active', active);
    sceneEl.style.clipPath = active ? clipPath : 'none';
    if (!active) {
      for (const img of sceneEl.querySelectorAll('img')) {
        img.style.willChange = 'auto';
        if (img.style.filter && img.style.filter !== 'none') img.style.filter = 'none';
      }
    }
  }

  // Pointer parallax (fine pointer only, disabled on coarse / reducedMotion / screenshot)
  let ptrTargetX = 0;
  let ptrTargetY = 0;
  let ptrX = 0;
  let ptrY = 0;

  if (!IS_COARSE && !IS_SCREENSHOT) {
    window.addEventListener(
      'pointermove',
      (e) => {
        ptrTargetX = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
        ptrTargetY = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
      },
      { passive: true }
    );
    window.addEventListener(
      'pointerleave',
      () => {
        ptrTargetX = 0;
        ptrTargetY = 0;
      },
      { passive: true }
    );
  }

  // Scroll state
  let targetP = PARAM_P !== null ? PARAM_P : 0;
  let currentP = targetP;
  let rafId = 0;

  function readScrollP() {
    if (PARAM_P !== null && IS_SCREENSHOT) return PARAM_P;
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    return clamp01(window.scrollY / maxScroll);
  }

  function applyBeat(el, alpha, isCentered = false, interactive = false) {
    const visible = alpha > 0.01;
    el.classList.toggle('is-shown', visible);
    el.classList.toggle('is-interactive', interactive && alpha > 0.65);
    el.setAttribute('aria-hidden', visible ? 'false' : 'true');
    el.style.opacity = visible ? alpha.toFixed(4) : '0';
    const lift = reducedMotion ? 0 : (1 - alpha) * 14;
    if (isCentered && window.innerWidth > 780) {
      el.style.transform = `translate3d(-50%, ${lift.toFixed(2)}px, 0)`;
    } else {
      el.style.transform = `translate3d(0, ${lift.toFixed(2)}px, 0)`;
    }
  }

  /**
   * Core pure reversible render function at progress p in [0, 1]
   */
  function renderAt(p) {
    const motion = reducedMotion ? 0 : 1;
    const px = motion ? ptrX : 0;
    const py = motion ? ptrY : 0;

    // 1. Header visibility & contrast ink theme (strictly hidden & inert at p = 0)
    const showHeader = p >= 0.032;
    header.classList.toggle('is-visible', showHeader);
    if (showHeader) {
      header.removeAttribute('inert');
    } else {
      header.setAttribute('inert', '');
    }

    // Header ink switches strictly behind opaque transition midpoints:
    // Scene 1 (pale sky) = dark ink; Scene 2 (dark concrete lintel) = light ink;
    // Scene 3 (dark concrete well) = light ink; Scene 4 (pale limestone) = dark ink;
    // Scene 5 (deep twilight zenith) = light ink.
    const useLightHeader =
      (p >= (T1.start + T1.end) * 0.5 && p < (T3.start + T3.end) * 0.5) ||
      p >= (T4.start + T4.end) * 0.5;
    header.classList.toggle('header-light-ink', useLightHeader);
    header.classList.toggle('header-dark-ink', !useLightHeader);

    // 2. Active scene windows (strictly ZERO pre-activation before wipe start!)
    const s1Active = p < T1.end;
    const s2Active = p >= T1.start && p < T2.end;
    const s3Active = p >= T2.start && p < (T3.start + T3.end) * 0.5;
    const s4Active = p >= (T3.start + T3.end) * 0.5 && p < T4.end;
    const s5Active = p >= T4.start;

    // --- TRANSITION 1 (0.15..0.21): Lateral R->L Concrete Pier (solid spine 30%..70%) ---
    let s2Clip = 'none';
    if (p >= T1.start && p < T1.end) {
      const t = smoothstep(invLerp(T1.start, T1.end, p));
      // Pier sweeps smoothly from +82% (fully off right) to -82% (fully off left)
      const pierTx = 82 - 164 * t;
      layers.w1Pier.style.visibility = 'visible';
      setTransform(layers.w1Pier, pierTx, 0, 1.02);
      // Center of pier spine sits at 50 + pierTx (% of stage width)
      // Incoming Scene 2 reveals from right behind the solid pier spine!
      const revealLeftPct = clamp(50 + pierTx, 0, 100);
      s2Clip = `inset(0 0 0 ${revealLeftPct.toFixed(3)}%)`;
    } else {
      layers.w1Pier.style.visibility = 'hidden';
    }

    // --- TRANSITION 2 (0.36..0.42): Vertical B->T Concrete Lintel (solid band 29%..71%) ---
    let s3Clip = 'none';
    if (p >= T2.start && p < T2.end) {
      const t = smoothstep(invLerp(T2.start, T2.end, p));
      // Lintel sweeps smoothly from +82% (fully below) to -82% (fully above)
      const lintelTy = 82 - 164 * t;
      layers.w2Lintel.style.visibility = 'visible';
      setTransform(layers.w2Lintel, 0, lintelTy, 1.02);
      // Incoming Scene 3 reveals from bottom behind the solid horizontal slab!
      const revealTopPct = clamp(50 + lintelTy, 0, 100);
      s3Clip = `inset(${revealTopPct.toFixed(3)}% 0 0 0)`;
    } else {
      layers.w2Lintel.style.visibility = 'hidden';
    }

    // --- TRANSITION 3 (0.57..0.63): Symmetrical Parting Storm Shutters ---
    if (p >= T3.start && p < T3.end) {
      const mid = (T3.start + T3.end) * 0.5;
      let openFrac;
      if (p < mid) {
        // Close from 100% open to 0% sealed across center
        openFrac = 1 - smoothstep(invLerp(T3.start, mid - 0.004, p));
      } else {
        // Part cleanly off left & right edges
        openFrac = smoothstep(invLerp(mid + 0.004, T3.end, p));
      }
      layers.w3Left.style.visibility = 'visible';
      layers.w3Right.style.visibility = 'visible';
      setTransform(layers.w3Left, -56 * openFrac, 0, 1.01);
      setTransform(layers.w3Right, 56 * openFrac, 0, 1.01);
    } else {
      layers.w3Left.style.visibility = 'hidden';
      layers.w3Right.style.visibility = 'hidden';
    }

    // --- TRANSITION 4 (0.78..0.84): Lateral L->R Dusk Column (solid spine 30%..70%) ---
    let s5Clip = 'none';
    if (p >= T4.start && p < T4.end) {
      const t = smoothstep(invLerp(T4.start, T4.end, p));
      // Column sweeps cleanly from -82% (fully off left) to +82% (fully off right)
      const colTx = -82 + 164 * t;
      layers.w4Column.style.visibility = 'visible';
      setTransform(layers.w4Column, colTx, 0, 1.02);
      // Incoming Scene 5 reveals from left behind the solid column spine!
      const revealRightPct = clamp(50 - colTx, 0, 100);
      s5Clip = `inset(0 ${revealRightPct.toFixed(3)}% 0 0)`;
    } else {
      layers.w4Column.style.visibility = 'hidden';
    }

    // Apply scene visibility & strict clip paths
    setSceneActive(scenes[0], s1Active, 'none');
    setSceneActive(scenes[1], s2Active, s2Clip);
    setSceneActive(scenes[2], s3Active, s3Clip);
    setSceneActive(scenes[3], s4Active, 'none');
    setSceneActive(scenes[4], s5Active, s5Clip);

    // 3. Within-scene 3-plane depth parallax (distinct speeds + opposing pointer parallax)

    // --- SCENE 1: Cover + Opening Beat ---
    if (s1Active) {
      const u = invLerp(0, T1.end, p);
      // Base scene & locked observatory headland move gently forward & pan slightly right
      const baseTx = motion * (-1.2 + u * 2.2) + px * 0.55;
      const baseTy = motion * (0.4 - u * 1.4) + py * 0.35;
      const baseScale = 1.02 + motion * u * 0.045;
      setTransform(layers.s1Scene, baseTx, baseTy, baseScale);
      // s1-mid locks pixel-perfectly to the real pavilion silhouette on s1-scene
      setTransform(layers.s1Mid, baseTx, baseTy, baseScale);

      // Monumental Z-sandwiched cover title moves independently behind the roofline!
      const titleFade = 1 - smoothstep(invLerp(0.008, 0.048, p));
      coverTitle.style.opacity = titleFade.toFixed(4);
      coverTitle.style.visibility = titleFade > 0.01 ? 'visible' : 'hidden';
      const titleY = motion * (u * 52) + py * 6;
      const titleX = px * -9;
      coverTitle.style.transform = `translate3d(calc(-50% + ${titleX.toFixed(2)}px), ${titleY.toFixed(2)}px, 0)`;

      // s1-near (bottom-left wet basalt & coastal sea grass): 2.6x faster, tucked outward on left/bottom
      const n1Tx = clamp(-1.5 - motion * u * 11.5 - px * 1.6, -24, 0.2);
      const n1Ty = clamp(1.2 + motion * u * 6.5 - py * 1.1, 0.0, 22);
      setTransform(layers.s1Near, n1Tx, n1Ty, 1.05 + motion * u * 0.09);
      setBlur(layers.s1Near, 0.8 + motion * u * 2.2);
    }

    // --- SCENE 2: Glass Horizon Gallery (Window Aperture Split) ---
    if (s2Active) {
      const u = invLerp(T1.start, T2.end, p);
      // Distant Atlantic sea & arch drifts slowly behind the window opening
      setTransform(
        layers.s2Scene,
        motion * (1.8 - u * 3.4) + px * 0.65,
        motion * (0.8 - u * 1.6) + py * 0.4,
        1.05 + motion * u * 0.05
      );
      // Panoramic board-formed concrete window wall (middle-near aperture)
      const windowScale = 1.01 + motion * (u * 0.11);
      setTransform(layers.s2Near, -px * 1.15, -py * 0.75, windowScale);
      const windowBlur = smoothstep(invLerp(0.32, 0.37, p)) * 2.8;
      setBlur(layers.s2Near, windowBlur);
      // Interior basalt gallery bench & brushed-bronze hydrophone console (closest, bottom-left anchored)
      const m2Tx = clamp(-1.2 - motion * u * 10.5 - px * 1.75, -24, 0.2);
      const m2Ty = clamp(1.0 + motion * u * 5.2 - py * 0.9, 0.0, 20);
      setTransform(layers.s2Mid, m2Tx, m2Ty, 1.04 + motion * u * 0.08);
    }

    // --- SCENE 3: Subterranean Tidal Acoustic Well ---
    if (s3Active) {
      const u = invLerp(T2.start, (T3.start + T3.end) * 0.5, p);
      setTransform(
        layers.s3Scene,
        motion * (-1.4 + u * 2.6) + px * 0.55,
        motion * (1.2 - u * 2.2) + py * 0.35,
        1.03 + motion * u * 0.045
      );
      // Bronze hydrophone resonator stanchion (bottom-left anchored)
      const m3Tx = clamp(-1.2 - motion * u * 6.8 - px * 0.95, -20, 0.2);
      const m3Ty = clamp(1.5 + motion * u * 3.5 - py * 0.6, 0.2, 16);
      setTransform(layers.s3Mid, m3Tx, m3Ty, 1.03 + motion * u * 0.06);
      // Dark ribbed concrete acoustic fin (far-left anchored, tucked outward so brass strip stays left of ORVIK wordmark)
      const n3Tx = clamp(-10.5 - motion * u * 11.5 - px * 1.8, -28, -9.5);
      const n3Ty = clamp(-0.8 - motion * u * 4.5 - py * 1.1, -18, 0.2);
      setTransform(layers.s3Near, n3Tx, n3Ty, 1.04 + motion * u * 0.09);
      setBlur(layers.s3Near, 0.9 + motion * u * 1.8);
    }

    // --- SCENE 4: Marine Herbarium & Specimen Archive ---
    if (s4Active) {
      const u = invLerp((T3.start + T3.end) * 0.5, T4.end, p);
      setTransform(
        layers.s4Scene,
        motion * (1.2 - u * 2.8) + px * 0.55,
        motion * (-0.5 + u * 1.4) + py * 0.35,
        1.03 + motion * u * 0.045
      );
      // Pale oak curation table & glass jars (bottom-right anchored)
      const m4Tx = clamp(1.4 + motion * u * 7.2 - px * 0.95, -0.2, 22);
      const m4Ty = clamp(2.0 + motion * u * 4.0 - py * 0.65, 0.2, 18);
      setTransform(layers.s4Mid, m4Tx, m4Ty, 1.03 + motion * u * 0.06);
      // Matte-black pendant lamp & vitrine mullion (top-right & right anchored)
      const n4Tx = clamp(1.2 + motion * u * 11.5 - px * 1.75, -0.2, 24);
      const n4Ty = clamp(-1.2 - motion * u * 5.2 - py * 1.1, -18, 0.2);
      setTransform(layers.s4Near, n4Tx, n4Ty, 1.04 + motion * u * 0.08);
      setBlur(layers.s4Near, 0.6 + motion * u * 1.5);
    }

    // --- SCENE 5: Lantern Dusk Finale ---
    if (s5Active) {
      const u = invLerp(T4.start, 1.0, p);
      setTransform(
        layers.s5Scene,
        motion * (-1.6 + u * 2.2) + px * 0.5,
        motion * (1.0 - u * 1.6) + py * 0.3,
        1.03 + motion * u * 0.045
      );
      // Wet basalt headland & warm brass pathway bollard (bottom-left anchored, keeping warm bollard visibly glowing)
      const m5Tx = clamp(0.0 - motion * u * 3.8 - px * 0.8, -14, 0.2);
      const m5Ty = clamp(0.6 + motion * u * 2.8 - py * 0.5, 0.0, 14);
      setTransform(layers.s5Mid, m5Tx, m5Ty, 1.02 + motion * u * 0.045);
      // Coastal heather & basalt parapet corner (tucked outward bottom-right so observatory windows stay 100% unobstructed)
      const n5Tx = clamp(15.5 + motion * u * 10.5 - px * 1.65, 13.0, 30);
      const n5Ty = clamp(12.5 + motion * u * 6.0 - py * 1.0, 10.0, 26);
      setTransform(layers.s5Near, n5Tx, n5Ty, 1.03 + motion * u * 0.07);
      setBlur(layers.s5Near, 0.8 + motion * u * 1.6);
    }

    // 4. Story copy beats (strictly tucked inside each scene's rest window, cleared cleanly before transitions)
    applyBeat(beats[0], beatAlpha(p, 0.042, 0.062, 0.132, 0.148));
    applyBeat(beats[1], beatAlpha(p, 0.212, 0.232, 0.340, 0.358));
    applyBeat(beats[2], beatAlpha(p, 0.422, 0.442, 0.550, 0.568));
    applyBeat(beats[3], beatAlpha(p, 0.632, 0.652, 0.760, 0.778));
    applyBeat(beats[4], beatAlpha(p, 0.845, 0.870, 1.01, 1.02), true, true);
  }

  // Smooth RAF loop for live browsing (disabled in ?screenshot=1 for instant deterministic frames)
  function tick() {
    targetP = readScrollP();
    const lerpSpeed = reducedMotion ? 1 : 0.14;
    currentP += (targetP - currentP) * lerpSpeed;
    if (Math.abs(targetP - currentP) < 0.00008) currentP = targetP;

    const ptrLerp = reducedMotion ? 1 : 0.08;
    ptrX += (ptrTargetX - ptrX) * ptrLerp;
    ptrY += (ptrTargetY - ptrY) * ptrLerp;

    renderAt(currentP);
    rafId = requestAnimationFrame(tick);
  }

  // Navigation & Dialog interactions
  btnHome.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' });
  });

  document.querySelectorAll('[data-open-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dlg = document.getElementById(btn.getAttribute('data-open-modal'));
      if (dlg && typeof dlg.showModal === 'function') {
        dlg.showModal();
      }
    });
  });

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dlg = btn.closest('dialog');
      if (dlg) dlg.close();
    });
  });

  document.querySelectorAll('dialog.orvik-dialog').forEach((dlg) => {
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });
  });

  // Visit inquiry form handler
  const visitForm = document.getElementById('visit-form');
  const visitStatus = document.getElementById('visit-status');
  if (visitForm) {
    visitForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!visitForm.checkValidity()) {
        visitStatus.textContent = 'Please complete your name, email address, and preferred date.';
        visitForm.reportValidity();
        return;
      }
      const fd = new FormData(visitForm);
      const guestName = String(fd.get('name') || '').trim();
      const dateStr = String(fd.get('date') || '').trim();
      const guests = String(fd.get('guests') || '2');
      visitStatus.textContent = `Request logged for ${guestName} (${guests} guest${guests === '1' ? '' : 's'} on ${dateStr}). Confirmation notes are sent within 24 hours.`;
      visitForm.reset();
    });
  }

  // Live Web Audio API North Atlantic Hydrophone Synthesizer inside Sound Archive modal
  const soundDialog = document.getElementById('modal-sound');
  const btnAudioToggle = document.getElementById('btn-audio-toggle');
  const volInput = document.getElementById('audio-volume');
  const waveCanvas = document.getElementById('audio-wave');
  const stationDesc = document.getElementById('station-desc');

  const STATIONS = {
    well: {
      desc: 'Low-frequency hydrostatic swell resonance captured at 40 meters beneath the cliff apron.',
      filterFreq: 195,
      filterQ: 2.2,
      droneFreq: 54,
      lfoRate: 0.14,
      lfoDepth: 85,
    },
    arch: {
      desc: 'Rhythmic Atlantic wave surge echoing across the volcanic basalt sea arch.',
      filterFreq: 340,
      filterQ: 1.4,
      droneFreq: 72,
      lfoRate: 0.22,
      lfoDepth: 160,
    },
    ridge: {
      desc: 'High-headland coastal wind passing over the weathered basalt mast array.',
      filterFreq: 680,
      filterQ: 3.1,
      droneFreq: 110,
      lfoRate: 0.31,
      lfoDepth: 290,
    },
  };

  let audioCtx = null;
  let audioRunning = false;
  let masterGain = null;
  let filterNode = null;
  let droneOsc = null;
  let lfoOsc = null;
  let lfoGain = null;
  let analyser = null;
  let waveRaf = 0;
  let activeStation = 'well';

  function drawIdleWave() {
    if (!waveCanvas) return;
    const ctx = waveCanvas.getContext('2d');
    const { width, height } = waveCanvas;
    ctx.clearRect(0, 0, width, height);
    ctx.strokeStyle = 'rgba(200, 214, 224, 0.28)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, height / 2);
    ctx.lineTo(width, height / 2);
    ctx.stroke();
  }

  function drawLiveWave() {
    if (!audioRunning || !analyser || !waveCanvas) return;
    const ctx = waveCanvas.getContext('2d');
    const { width, height } = waveCanvas;
    const buf = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteTimeDomainData(buf);

    ctx.clearRect(0, 0, width, height);
    ctx.strokeStyle = '#e29546';
    ctx.lineWidth = 2;
    ctx.beginPath();
    const slice = width / buf.length;
    for (let i = 0; i < buf.length; i++) {
      const y = (buf[i] / 128.0) * (height / 2);
      if (i === 0) ctx.moveTo(0, y);
      else ctx.lineTo(i * slice, y);
    }
    ctx.stroke();
    waveRaf = requestAnimationFrame(drawLiveWave);
  }

  function applyStationParams(key) {
    activeStation = key;
    const cfg = STATIONS[key] || STATIONS.well;
    if (stationDesc) stationDesc.textContent = cfg.desc;
    if (!audioCtx || !audioRunning) return;
    const now = audioCtx.currentTime;
    filterNode.frequency.setTargetAtTime(cfg.filterFreq, now, 0.35);
    filterNode.Q.setTargetAtTime(cfg.filterQ, now, 0.35);
    droneOsc.frequency.setTargetAtTime(cfg.droneFreq, now, 0.35);
    lfoOsc.frequency.setTargetAtTime(cfg.lfoRate, now, 0.35);
    lfoGain.gain.setTargetAtTime(cfg.lfoDepth, now, 0.35);
  }

  function startAudio() {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return;
    audioCtx = new AudioCtor();

    // Pink-ish noise buffer (4 seconds looping)
    const bufferSize = audioCtx.sampleRate * 4;
    const noiseBuf = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
    const out = noiseBuf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.04;
      b6 = white * 0.115926;
    }

    const noiseSrc = audioCtx.createBufferSource();
    noiseSrc.buffer = noiseBuf;
    noiseSrc.loop = true;

    const cfg = STATIONS[activeStation];
    filterNode = audioCtx.createBiquadFilter();
    filterNode.type = 'bandpass';
    filterNode.frequency.value = cfg.filterFreq;
    filterNode.Q.value = cfg.filterQ;

    lfoOsc = audioCtx.createOscillator();
    lfoOsc.type = 'sine';
    lfoOsc.frequency.value = cfg.lfoRate;
    lfoGain = audioCtx.createGain();
    lfoGain.gain.value = cfg.lfoDepth;
    lfoOsc.connect(lfoGain);
    lfoGain.connect(filterNode.frequency);

    droneOsc = audioCtx.createOscillator();
    droneOsc.type = 'sine';
    droneOsc.frequency.value = cfg.droneFreq;
    const droneGain = audioCtx.createGain();
    droneGain.gain.value = 0.14;

    masterGain = audioCtx.createGain();
    masterGain.gain.value = parseFloat(volInput?.value || '0.65') * 0.65;

    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;

    noiseSrc.connect(filterNode);
    filterNode.connect(masterGain);
    droneOsc.connect(droneGain);
    droneGain.connect(masterGain);
    masterGain.connect(analyser);
    analyser.connect(audioCtx.destination);

    noiseSrc.start();
    droneOsc.start();
    lfoOsc.start();

    audioRunning = true;
    btnAudioToggle.textContent = 'Stop listening';
    drawLiveWave();
  }

  function stopAudio() {
    cancelAnimationFrame(waveRaf);
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    audioRunning = false;
    if (btnAudioToggle) btnAudioToggle.textContent = 'Start listening';
    drawIdleWave();
  }

  if (btnAudioToggle) {
    btnAudioToggle.addEventListener('click', () => {
      if (audioRunning) stopAudio();
      else startAudio();
    });
  }
  if (volInput) {
    volInput.addEventListener('input', () => {
      if (masterGain && audioCtx) {
        masterGain.gain.setTargetAtTime(parseFloat(volInput.value) * 0.65, audioCtx.currentTime, 0.08);
      }
    });
  }
  document.querySelectorAll('input[name="station"]').forEach((radio) => {
    radio.addEventListener('change', (e) => applyStationParams(e.target.value));
  });
  if (soundDialog) {
    soundDialog.addEventListener('close', stopAudio);
  }
  drawIdleWave();

  // Boot readiness: gate strictly on Beat-0 imgs (complete && naturalWidth > 0) + timeout fallback
  function waitImgReady(img, timeoutMs = 4500) {
    if (!img || (img.complete && img.naturalWidth > 0)) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        img.removeEventListener('load', finish);
        img.removeEventListener('error', finish);
        resolve();
      };
      img.addEventListener('load', finish, { once: true });
      img.addEventListener('error', finish, { once: true });
      setTimeout(finish, timeoutMs);
    });
  }

  function warmDecodeOffscreen() {
    const offscreen = Array.from(document.querySelectorAll('#stage-frame img')).slice(3);
    let idx = 0;
    const next = () => {
      if (idx >= offscreen.length) return;
      const img = offscreen[idx++];
      if (img.decode) {
        img.decode().catch(() => {}).finally(() => setTimeout(next, 30));
      } else {
        setTimeout(next, 30);
      }
    };
    setTimeout(next, 120);
  }

  async function boot() {
    const initialP = PARAM_P !== null ? PARAM_P : readScrollP();
    currentP = initialP;
    targetP = initialP;

    if (IS_SCREENSHOT) {
      // Hide loader immediately so fade frames never ghost into QA captures
      loader.style.display = 'none';
      renderAt(initialP);

      // Wait for all currently visible <img> elements + web fonts
      const visibleImgs = Array.from(document.querySelectorAll('#stage-frame img')).filter((img) => {
        const sc = img.closest('.scene');
        if (sc) return sc.classList.contains('is-active');
        return img.style.visibility === 'visible';
      });
      await Promise.all([
        ...visibleImgs.map((img) => waitImgReady(img, 8000)),
        document.fonts ? document.fonts.ready : Promise.resolve(),
      ]);
      renderAt(initialP);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      document.body.id = 'screenshot-ready';
      return;
    }

    // Live interactive mode
    if (PARAM_P !== null) {
      const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, Math.round(PARAM_P * maxScroll));
    }

    renderAt(initialP);
    const beat0Imgs = [layers.s1Scene, layers.s1Mid, layers.s1Near];
    await Promise.all(beat0Imgs.map((img) => waitImgReady(img, 3500)));
    loader.classList.add('is-ready');
    warmDecodeOffscreen();
    rafId = requestAnimationFrame(tick);
  }

  window.addEventListener('resize', () => renderAt(currentP), { passive: true });
  boot();
})();
