{
  const HP = window.HumanPainter;
  const $ = (id) => document.getElementById(id);
  const view = $('view');
  const vctx = view.getContext('2d');
  const BASE = { start: 0.6, wash: 1.4, sketch: 4, block: 6, build: 8, detail: 5.8, high: 1.6, hold: 3.4 };
  const fmt = (n) => Math.round(n).toLocaleString('en-US');

  // ---------- how it paints ----------
  const STEPS = [
    ['wash', 'Tone', 'A thin, streaky wash so nothing starts on white.'],
    ['sketch', 'Sketch', 'Loose charcoal lines map the big shapes. Some overshoot.'],
    ['block', 'Block in', 'Wide, messy strokes. Darks first, back to front.'],
    ['build', 'Build up', 'Medium strokes follow the form, area by area. Some go on wrong and get painted over.'],
    ['detail', 'Details', 'Small strokes only where the picture has edges. It slows down here.'],
    ['high', 'Highlights', 'A few thick, bright dabs to finish.'],
  ];
  {
    const total = STEPS.reduce((a, s) => a + BASE[s[0]], 0);
    let acc = 0;
    $('steps').innerHTML = STEPS.map(([k, name, text]) => {
      const left = (acc / total) * 100, width = (BASE[k] / total) * 100;
      acc += BASE[k];
      return `<div class="step"><h3>${name}</h3><p>${text}</p><div class="bar${k === 'detail' ? ' hot' : ''}" aria-hidden="true"><i style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%"></i></div></div>`;
    }).join('');
  }

  // ---------- sketchbook pages ----------
  const PAGES = [
    { stage: 'sketch', title: 'p.01 sketch' },
    { stage: 'block', title: 'p.02 block in' },
    { stage: 'build', title: 'p.03 build up' },
    { stage: 'high', title: 'p.04 finish' },
  ];
  function resetPages(ar) {
    const grid = $('pageGrid');
    grid.style.setProperty('--ar', String(ar));
    grid.innerHTML = PAGES.map((p, i) => `<figure><div class="shot" id="shot${i}"><i class="mono">waiting for this stage</i></div><figcaption class="mono"><b>${p.title}</b><br><span id="cap${i}">not painted yet</span></figcaption></figure>`).join('');
  }

  // ---------- saving ----------
  let downloads = null;
  if (window.claude && typeof window.claude.use === 'function') {
    window.claude.use('downloads').then((d) => { downloads = d; }).catch(() => {});
  }
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg; t.classList.add('on');
    clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 2600);
  }
  async function save(name, blob) {
    if (downloads) {
      try { await downloads.save({ filename: name, data: blob }); toast('Saved'); }
      catch (e) { if (!e || e.code !== 'declined') toast('Saving does not work in this view'); }
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  // ---------- the painter's hand ----------
  let hand = null, handA = 0;
  function drawHand(r, t, W) {
    const st = r.stageAt(t), tip = r.tip, k = W / 1080;
    const want = st && tip ? 1 : 0;
    handA += (want - handA) * 0.25;
    if (tip) {
      if (!hand) hand = { x: tip.x, y: tip.y };
      hand.x += (tip.x - hand.x) * 0.55; hand.y += (tip.y - hand.y) * 0.55;
    } else if (hand) { hand.x += 14 * k; hand.y += 18 * k; }
    if (!hand || handA < 0.02) return;
    const pencil = st && st.name === 'sketch';
    const dx = 0.62, dy = 0.78, x = hand.x, y = hand.y;
    const line = (a, b, w, c) => { vctx.strokeStyle = c; vctx.lineWidth = w * k; vctx.beginPath(); vctx.moveTo(x + dx * a * k, y + dy * a * k); vctx.lineTo(x + dx * b * k, y + dy * b * k); vctx.stroke(); };
    vctx.save();
    vctx.globalAlpha = handA; vctx.lineCap = 'round';
    vctx.strokeStyle = 'rgba(20,16,20,0.16)'; vctx.lineWidth = 15 * k;
    vctx.beginPath(); vctx.moveTo(x + (16 + dx * 30) * k, y + (22 + dy * 30) * k); vctx.lineTo(x + (16 + dx * 330) * k, y + (22 + dy * 330) * k); vctx.stroke();
    if (pencil) {
      vctx.fillStyle = '#d9c9b4';
      vctx.beginPath(); vctx.moveTo(x, y); vctx.lineTo(x + (dx * 34 - dy * 5) * k, y + (dy * 34 + dx * 5) * k); vctx.lineTo(x + (dx * 34 + dy * 5) * k, y + (dy * 34 - dx * 5) * k); vctx.closePath(); vctx.fill();
      vctx.fillStyle = '#2a2730';
      vctx.beginPath(); vctx.moveTo(x, y); vctx.lineTo(x + (dx * 10 - dy * 1.6) * k, y + (dy * 10 + dx * 1.6) * k); vctx.lineTo(x + (dx * 10 + dy * 1.6) * k, y + (dy * 10 - dx * 1.6) * k); vctx.closePath(); vctx.fill();
      line(36, 300, 10, '#2f4a6b');
    } else {
      const c = (tip && tip.color) || [90, 90, 90];
      line(38, 150, 12, '#26252c'); line(150, 240, 15, '#26252c'); line(240, 330, 10, '#26252c');
      line(14, 40, 10, '#a7abb4');
      vctx.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
      vctx.beginPath(); vctx.ellipse(x + dx * 7 * k, y + dy * 7 * k, 5.5 * k, 10 * k, Math.atan2(dy, dx) - Math.PI / 2, 0, Math.PI * 2); vctx.fill();
    }
    vctx.restore();
  }

  // ---------- one painting session ----------
  let job = 0, lastImg = null, seed = 7, rec = null, keyframes = [], session = null;
  const pick = (n) => document.querySelector(`input[name="${n}"]:checked`).value;
  const setLog = (html) => { $('log').innerHTML = html; };

  function blank(W, H, msg) {
    view.width = W; view.height = H;
    vctx.fillStyle = '#ece8df'; vctx.fillRect(0, 0, W, H);
    vctx.fillStyle = '#6b6672'; vctx.font = `${Math.round(W / 40)}px "IBM Plex Mono", monospace`;
    vctx.textAlign = 'center'; vctx.fillText(msg, W / 2, H / 2);
  }

  function planIn(rgba, W, H, timing) {
    return new Promise((resolve, reject) => {
      let w = null;
      try { w = new Worker('worker.js'); } catch (e) { w = null; }
      const local = () => setTimeout(() => {
        try { const an = HP.analyze(rgba, W, H, { seed }); resolve({ plan: HP.plan(an, { seed, timing }), texture: an.texture }); }
        catch (e) { reject(e); }
      }, 30);
      if (!w) return local();
      w.onmessage = (e) => { w.terminate(); e.data.ok ? resolve(e.data) : reject(new Error(e.data.error)); };
      w.onerror = (e) => { e.preventDefault(); w.terminate(); local(); };
      w.postMessage({ rgba, W, H, seed, timing });
    });
  }

  function makeRecorder() {
    if (!view.captureStream || !window.MediaRecorder) return null;
    const types = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
    const type = types.find((t) => { try { return MediaRecorder.isTypeSupported(t); } catch (e) { return false; } });
    if (!type) return null;
    try {
      const r = new MediaRecorder(view.captureStream(30), { mimeType: type, videoBitsPerSecond: 8e6 });
      r.chunks = []; r.ext = type.startsWith('video/mp4') ? 'mp4' : 'webm'; r.type = type.split(';')[0];
      r.ondataavailable = (e) => { if (e.data && e.data.size) r.chunks.push(e.data); };
      return r;
    } catch (e) { return null; }
  }

  async function start(img) {
    const my = ++job;
    lastImg = img;
    if (rec && rec.state === 'recording') rec.stop();
    rec = null; keyframes.forEach((k) => URL.revokeObjectURL(k.url)); keyframes = []; hand = null; handA = 0;
    ['saveVideo', 'savePic', 'again'].forEach((id) => { $(id).disabled = true; });
    $('scrub').disabled = true; $('status').textContent = '';

    const ar = Number(pick('shape')), pace = Number(pick('pace'));
    const small = matchMedia('(max-width: 700px)').matches || (navigator.hardwareConcurrency || 8) <= 4;
    const px = small ? 560000 : 1000000;
    const W = Math.round(Math.sqrt(px * ar) / 2) * 2, H = Math.round(W / ar / 2) * 2;
    resetPages(ar);
    blank(W, H, 'reading the photo…');
    setLog('Reading the photo and planning every stroke.');

    const ref = document.createElement('canvas'); ref.width = W; ref.height = H;
    const rctx = ref.getContext('2d', { willReadFrequently: true });
    const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    let sw = iw, sh = ih, sx = 0, sy = 0;
    if (iw / ih > ar) { sw = ih * ar; sx = (iw - sw) / 2; } else { sh = iw / ar; sy = (ih - sh) / 2; }
    rctx.drawImage(img, sx, sy, sw, sh, 0, 0, W, H);
    const rgba = rctx.getImageData(0, 0, W, H).data;
    const timing = {}; for (const k in BASE) timing[k] = BASE[k] * pace;

    let res;
    try { res = await planIn(rgba, W, H, timing); }
    catch (e) { if (my === job) setLog('This photo could not be read. Try another one.'); return; }
    if (my !== job) return;
    paint(res.plan, res.texture, W, H, ar, my);
  }

  function paint(plan, texture, W, H, ar, my) {
    const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
    const pC = mk(W, H), hC = mk(W, H);
    const pctx = pC.getContext('2d', { willReadFrequently: true }), hctx = hC.getContext('2d', { willReadFrequently: true });
    const r = new HP.Renderer(pctx, hctx, plan, mk);
    const out = vctx.createImageData(W, H);
    const S = plan.strokes, n = S.length;
    const cumWrong = new Int32Array(n + 1), cumReload = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) { cumWrong[i + 1] = cumWrong[i] + (S[i].wrong ? 1 : 0); cumReload[i + 1] = cumReload[i] + (S[i].reload ? 1 : 0); }
    const sketchLines = plan.stages.find((s) => s.name === 'sketch').strokes.length;
    const pinned = new Set();
    rec = makeRecorder();
    if (rec) rec.start(500);
    session = { W, H, plan, cumWrong, cumReload };

    const t0 = performance.now();
    let lastKey = -1, frame = 0;
    const tick = () => {
      if (my !== job) return;
      const t = (performance.now() - t0) / 1000;
      r.advanceTo(t);
      HP.composite(pctx.getImageData(0, 0, W, H).data, hctx.getImageData(0, 0, W, H).data, texture, out.data, W, H);
      vctx.putImageData(out, 0, 0);

      // pin finished stages and keep keyframes for the slider, before the hand is drawn
      for (const p of PAGES) {
        const st = plan.stages.find((s) => s.name === p.stage);
        if (!pinned.has(p.stage) && t >= st.t1) { pinned.add(p.stage); pin(PAGES.indexOf(p), r.i); }
      }
      if (t <= plan.paintEnd + 0.4 && Math.floor(t / 0.35) !== lastKey) {
        lastKey = Math.floor(t / 0.35);
        const at = t;
        view.toBlob((b) => { if (b && my === job) keyframes.push({ t: at, url: URL.createObjectURL(b) }); }, 'image/jpeg', 0.82);
      }
      drawHand(r, t, W);

      if (frame++ % 6 === 0) {
        const st = r.stageAt(t), i = r.i;
        const base = `${fmt(i)} strokes · brush reloaded ${fmt(cumReload[i])} times`;
        const lines = {
          wash: 'p.00 toning the canvas. a thin wash so nothing starts on white.',
          sketch: `p.01 sketching. ${fmt(Math.min(i - plan.stages[0].strokes.length, sketchLines))} charcoal lines so far.`,
          block: 'p.02 blocking in. big messy shapes, darks first.',
          build: `p.03 building up. <b>${fmt(cumWrong[i])} strokes went on wrong</b> and got painted over.`,
          detail: 'p.04 details. slowing down on the edges.',
          high: 'p.04 highlights. last touches.',
        };
        if (st) setLog(`${lines[st.name]}<br>${base}`);
      }

      if (t < plan.duration) { requestAnimationFrame(tick); return; }
      finish(my);
    };
    requestAnimationFrame(tick);

    function pin(idx, i) {
      view.toBlob((b) => {
        if (!b || my !== job) return;
        const shot = $('shot' + idx), img = new Image();
        img.alt = PAGES[idx].title; img.src = URL.createObjectURL(b);
        shot.replaceChildren(img);
        const caps = [
          `${fmt(sketchLines)} loose lines. some overshoot on purpose.`,
          `big messy masses. ${fmt(cumReload[i])} brush reloads so far.`,
          `${fmt(cumWrong[i])} strokes went on wrong here, then got painted over.`,
          `${fmt(i)} strokes in all. it slowed down on the edges.`,
        ];
        $('cap' + idx).textContent = caps[idx];
      }, 'image/jpeg', 0.85);
    }
  }

  function finish(my) {
    const { plan, cumWrong, cumReload } = session, n = plan.strokes.length;
    setLog(`done. ${fmt(n)} strokes, ${fmt(cumReload[n])} brush reloads, <b>${fmt(cumWrong[n])} painted over</b>, ${Math.round(plan.paintEnd)} seconds.`);
    $('savePic').disabled = false; $('again').disabled = false;
    $('scrub').disabled = keyframes.length < 2; $('scrub').value = 100;
    if (rec && rec.state === 'recording') {
      const r = rec;
      r.onstop = () => { if (my !== job) return; r.blob = new Blob(r.chunks, { type: r.type }); $('saveVideo').disabled = false; };
      r.stop();
    } else {
      $('saveVideo').hidden = true;
      $('status').textContent = 'This browser cannot record video. The painting can still be saved.';
    }
  }

  // ---------- controls ----------
  $('scrub').addEventListener('input', (e) => {
    if (!keyframes.length || !session) return;
    const k = keyframes[Math.round((e.target.value / 100) * (keyframes.length - 1))];
    const img = new Image();
    img.onload = () => vctx.drawImage(img, 0, 0, session.W, session.H);
    img.src = k.url;
  });
  $('savePic').addEventListener('click', () => {
    view.toBlob((b) => { if (b) save('breeze-and-easel.png', b); }, 'image/png');
  });
  $('saveVideo').addEventListener('click', () => {
    if (rec && rec.blob) save(`breeze-and-easel.${rec.ext}`, rec.blob);
  });
  $('again').addEventListener('click', () => { if (lastImg) { seed += 1; start(lastImg); } });

  function fromFile(file) {
    if (!file || !/^image\//.test(file.type)) { toast('That file is not a picture'); return; }
    const img = new Image();
    img.onload = () => { start(img); document.getElementById('studio').scrollIntoView({ behavior: 'smooth' }); };
    img.onerror = () => toast('That picture could not be opened');
    img.src = URL.createObjectURL(file);
  }
  $('file').addEventListener('change', (e) => fromFile(e.target.files[0]));
  const drop = $('drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
  drop.addEventListener('drop', (e) => { e.preventDefault(); fromFile(e.dataTransfer.files[0]); });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => { if (!drop.contains(e.target)) { e.preventDefault(); fromFile(e.dataTransfer.files[0]); } });

  function sample() {
    const img = new Image();
    img.onload = () => start(img);
    img.src = 'apples.jpg';
  }
  $('sample').addEventListener('click', sample);
  document.querySelectorAll('input[name="shape"], input[name="pace"]').forEach((el) => el.addEventListener('change', () => { if (lastImg) start(lastImg); }));

  // ---------- support card ----------
  const sup = $('support');
  const openSup = () => { if (sup.showModal) sup.showModal(); else sup.setAttribute('open', ''); };
  $('more').addEventListener('click', openSup);
  $('supportLink').addEventListener('click', openSup);
  $('closeSupport').addEventListener('click', () => { if (sup.close) sup.close(); else sup.removeAttribute('open'); });
  sup.addEventListener('click', (e) => { if (e.target === sup && sup.close) sup.close(); });
  sup.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => {
    const text = b.dataset.copy;
    const done = () => { b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1800); };
    const fallback = () => {
      const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', '');
      ta.style.position = 'fixed'; ta.style.opacity = '0'; sup.append(ta); ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { toast('Select the text to copy it'); }
      ta.remove();
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback);
    else fallback();
  }));

  resetPages(0.8);
  blank(900, 1125, 'an empty page');
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) sample();
  else setLog('An empty page. Drop a photo, or paint the apple stall.');
}
