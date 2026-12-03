/* ══════════════════════════════════════════════════════════════════════
   VesselTrack — Repair photos (shared by index.html and vesselrepair.html)

   Works on Firebase's free Spark plan: photos are stored in the Realtime
   Database (Cloud Storage needs the paid Blaze plan). To stay well inside
   the free 1 GB / 10 GB-per-month limits:
     • every photo is shrunk in the browser before upload
         full  ≈ 1280px JPEG  (~150–250 KB)
         thumb ≈ 240px JPEG   (~10–20 KB)
     • photos live OUTSIDE the repair record, so the live repairs list
       never downloads them; they load only when someone opens a request
         fleet_repairs/{id}/photos/{pid}  small metadata (who/when/stage/size)
         repair_thumbs/{id}/{pid}         thumbnail data URL
         repair_photos/{id}/{pid}         full-size data URL
     • the office can remove full-size copies of old closed requests and
       keep the thumbnails (see "Photo storage" in Repair Requests).
   ══════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  const MAX_PER_ACTION = 3;     // photos per submit / completion / office upload
  const MAX_PER_REQUEST = 9;    // total photos kept on one request
  const FULL_PX = 1280, THUMB_PX = 240;
  const FULL_MAX_CHARS = 330000;   // ≈ 240 KB of JPEG once base64-encoded
  const STAGES = { before: 'Reported', after: 'After repair', office: 'Office' };

  const thumbCache = {};   // repairId → { pid: dataURL }
  const fullCache = {};    // repairId/pid → dataURL

  // ── Compression ─────────────────────────────────────────────────────
  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Not a readable image: ' + (file.name || ''))); };
      img.src = url;
    });
  }
  function draw(img, maxPx, quality) {
    const scale = Math.min(1, maxPx / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);   // PNGs with transparency → white
    ctx.drawImage(img, 0, 0, w, h);
    return { data: c.toDataURL('image/jpeg', quality), w, h };
  }
  // Browsers apply the phone's EXIF rotation when decoding, so photos come out upright.
  async function compress(file) {
    if (!file || !/^image\//.test(file.type || 'image/')) throw new Error('Only photos can be attached.');
    const img = await loadImage(file);
    let full = null;
    for (const [px, q] of [[FULL_PX, 0.72], [FULL_PX, 0.6], [1024, 0.6], [900, 0.5]]) {
      full = draw(img, px, q);
      if (full.data.length <= FULL_MAX_CHARS) break;
    }
    const thumb = draw(img, THUMB_PX, 0.62);
    return {
      full: full.data, thumb: thumb.data, w: full.w, h: full.h,
      kb: Math.round((full.data.length + thumb.data.length) * 0.75 / 1024),
      name: file.name || 'photo.jpg'
    };
  }

  // ── Firebase writes (multi-path, absolute paths) ────────────────────
  // opts: { from: 'vessel'|'office', by, uid?, stage }
  function buildUpdates(repairId, photos, opts, pushKey, serverTs) {
    const u = {};
    (photos || []).forEach(p => {
      const pid = pushKey();
      const meta = { ts: serverTs, from: opts.from, by: opts.by || '', stage: opts.stage || opts.from, w: p.w, h: p.h, kb: p.kb };
      if (opts.uid) meta.uid = opts.uid;
      u['fleet_repairs/' + repairId + '/photos/' + pid] = meta;
      u['repair_thumbs/' + repairId + '/' + pid] = p.thumb;
      u['repair_photos/' + repairId + '/' + pid] = p.full;
      thumbCache[repairId] = Object.assign(thumbCache[repairId] || {}, { [pid]: p.thumb });
      fullCache[repairId + '/' + pid] = p.full;
    });
    return u;
  }

  function listMeta(photos) {
    if (!photos) return [];
    return Object.keys(photos).filter(k => photos[k])
      .map(k => Object.assign({ pid: k }, photos[k]))
      .sort((a, b) => (a.ts || 0) - (b.ts || 0));
  }
  function count(photos) { return listMeta(photos).length; }

  // ── Loading (on demand, cached) ─────────────────────────────────────
  function loadThumbs(db, repairId) {
    if (thumbCache[repairId] && thumbCache[repairId].__loaded) return Promise.resolve(thumbCache[repairId]);
    if (!db) return Promise.resolve(thumbCache[repairId] || {});
    return db.ref('repair_thumbs/' + repairId).once('value').then(s => {
      thumbCache[repairId] = Object.assign({}, thumbCache[repairId] || {}, s.val() || {}, { __loaded: true });
      return thumbCache[repairId];
    }).catch(() => thumbCache[repairId] || {});
  }
  function loadFull(db, repairId, pid) {
    const k = repairId + '/' + pid;
    if (fullCache[k]) return Promise.resolve(fullCache[k]);
    if (!db) return Promise.resolve(null);
    return db.ref('repair_photos/' + repairId + '/' + pid).once('value')
      .then(s => (fullCache[k] = s.val() || null)).catch(() => null);
  }
  function forget(repairId, pid) { delete fullCache[repairId + '/' + pid]; }

  // ── Gallery markup ──────────────────────────────────────────────────
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function fmt(ts) { return ts ? new Date(ts).toLocaleString(undefined, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''; }

  // Returns HTML; call hydrate() afterwards to fill in the thumbnails.
  function galleryHtml(repairId, photos, opts) {
    opts = opts || {};
    const list = listMeta(photos);
    if (!list.length) return opts.emptyHtml || '';
    const groups = {};
    list.forEach(p => { (groups[p.stage] = groups[p.stage] || []).push(p); });
    return '<div class="rp-gallery" data-repair="' + esc(repairId) + '">' + Object.keys(STAGES).concat(Object.keys(groups))
      .filter((s, i, a) => groups[s] && a.indexOf(s) === i)
      .map(stage => '<div class="rp-group"><div class="rp-group-label">' + esc(STAGES[stage] || stage) + '</div><div class="rp-strip">'
        + groups[stage].map(p => '<button type="button" class="rp-thumb' + (p.removedAt ? ' rp-removed' : '') + '" data-pid="' + esc(p.pid) + '"'
          + ' title="' + esc((p.by || '') + ' · ' + fmt(p.ts) + (p.removedAt ? ' · full-size copy removed' : '')) + '"'
          + ' onclick="event.stopPropagation();RepairPhotos.openViewer(\'' + esc(repairId) + '\',\'' + esc(p.pid) + '\')">'
          + '<span class="rp-ph">📷</span></button>').join('')
        + '</div></div>').join('') + '</div>';
  }

  let _db = null, _metaLookup = null;
  // db: Firebase database; metaLookup(repairId) → photos meta object
  function init(db, metaLookup) { _db = db; _metaLookup = metaLookup; }
  function setDb(db) { _db = db; }

  function hydrate(container) {
    const els = (container || document).querySelectorAll('.rp-gallery');
    els.forEach(g => {
      const repairId = g.getAttribute('data-repair');
      loadThumbs(_db, repairId).then(thumbs => {
        g.querySelectorAll('.rp-thumb').forEach(b => {
          const t = thumbs[b.getAttribute('data-pid')];
          if (t && !b.querySelector('img')) b.innerHTML = '<img alt="Repair photo" src="' + t + '">';
        });
      });
    });
  }

  // ── Viewer (lightbox) ───────────────────────────────────────────────
  let viewer = null, vState = null;
  function ensureViewer() {
    if (viewer) return viewer;
    const st = document.createElement('style');
    st.textContent = `
      .rp-gallery{display:flex;flex-direction:column;gap:8px;}
      .rp-group-label{font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#6b7280;margin-bottom:4px;}
      .rp-strip{display:flex;flex-wrap:wrap;gap:6px;}
      .rp-thumb{width:84px;height:84px;padding:0;border:1px solid #d1d5db;border-radius:6px;background:#f3f4f6;cursor:pointer;overflow:hidden;display:flex;align-items:center;justify-content:center;}
      .rp-thumb img{width:100%;height:100%;object-fit:cover;display:block;}
      .rp-thumb:hover{border-color:#00a896;box-shadow:0 0 0 2px rgba(0,168,150,.25);}
      .rp-thumb.rp-removed{opacity:.7;}
      .rp-ph{font-size:22px;opacity:.4;}
      .rp-viewer{position:fixed;inset:0;z-index:100000;background:rgba(10,15,20,.92);display:none;align-items:center;justify-content:center;flex-direction:column;}
      .rp-viewer.open{display:flex;}
      .rp-viewer img{max-width:94vw;max-height:80vh;border-radius:4px;box-shadow:0 10px 40px rgba(0,0,0,.5);background:#fff;}
      .rp-cap{color:#e5e7eb;font:13px 'DM Sans',system-ui,sans-serif;margin-top:12px;text-align:center;max-width:90vw;}
      .rp-cap small{display:block;color:#9ca3af;margin-top:3px;}
      .rp-btn{position:absolute;background:rgba(255,255,255,.12);color:#fff;border:none;border-radius:50%;width:44px;height:44px;font-size:22px;cursor:pointer;}
      .rp-btn:hover{background:rgba(255,255,255,.25);}
      .rp-close{top:16px;right:16px;}
      .rp-prev{left:16px;top:50%;transform:translateY(-50%);}
      .rp-next{right:16px;top:50%;transform:translateY(-50%);}
      .rp-dl{position:absolute;top:16px;right:72px;background:rgba(255,255,255,.12);color:#fff;border-radius:22px;padding:0 14px;height:44px;line-height:44px;font:600 12px 'DM Sans',system-ui,sans-serif;text-decoration:none;}
      .rp-loading{color:#9ca3af;font:13px 'DM Sans',system-ui,sans-serif;}
      .rp-picker{display:flex;flex-direction:column;gap:6px;}
      .rp-picker-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center;}
      .rp-pick-btn{display:inline-flex;align-items:center;gap:6px;padding:7px 12px;border:1.5px dashed #9ca3af;border-radius:6px;background:#fff;color:#374151;font:600 12px 'DM Sans',system-ui,sans-serif;cursor:pointer;}
      .rp-pick-btn:hover{border-color:#00a896;color:#00756a;}
      .rp-preview{position:relative;width:64px;height:64px;border-radius:6px;overflow:hidden;border:1px solid #d1d5db;background:#f3f4f6;display:flex;align-items:center;justify-content:center;font-size:10px;color:#6b7280;}
      .rp-preview img{width:100%;height:100%;object-fit:cover;}
      .rp-preview button{position:absolute;top:2px;right:2px;width:18px;height:18px;border-radius:50%;border:none;background:rgba(0,0,0,.6);color:#fff;font-size:11px;line-height:18px;padding:0;cursor:pointer;}
      .rp-hint{font-size:11px;color:#6b7280;}
      .rp-err{font-size:11.5px;color:#b91c1c;}`;
    document.head.appendChild(st);
    viewer = document.createElement('div');
    viewer.className = 'rp-viewer';
    viewer.innerHTML = '<button class="rp-btn rp-close" aria-label="Close">✕</button><a class="rp-dl" download>⬇ Download</a>'
      + '<button class="rp-btn rp-prev" aria-label="Previous">‹</button><button class="rp-btn rp-next" aria-label="Next">›</button>'
      + '<div class="rp-body"></div><div class="rp-cap"></div>';
    document.body.appendChild(viewer);
    viewer.addEventListener('click', e => { if (e.target === viewer) closeViewer(); });
    viewer.querySelector('.rp-close').onclick = closeViewer;
    viewer.querySelector('.rp-prev').onclick = () => step(-1);
    viewer.querySelector('.rp-next').onclick = () => step(1);
    document.addEventListener('keydown', e => {
      if (!viewer.classList.contains('open')) return;
      if (e.key === 'Escape') closeViewer();
      if (e.key === 'ArrowLeft') step(-1);
      if (e.key === 'ArrowRight') step(1);
    });
    return viewer;
  }
  function closeViewer() { if (viewer) viewer.classList.remove('open'); vState = null; }
  function step(d) { if (!vState) return; vState.i = (vState.i + d + vState.list.length) % vState.list.length; show(); }
  function show() {
    const p = vState.list[vState.i];
    const body = viewer.querySelector('.rp-body');
    const cap = viewer.querySelector('.rp-cap');
    const dl = viewer.querySelector('.rp-dl');
    viewer.querySelector('.rp-prev').style.display = vState.list.length > 1 ? '' : 'none';
    viewer.querySelector('.rp-next').style.display = vState.list.length > 1 ? '' : 'none';
    body.innerHTML = '<div class="rp-loading">Loading photo…</div>';
    cap.innerHTML = esc(STAGES[p.stage] || p.stage) + ' — ' + esc(p.by || '') + '<small>' + esc(fmt(p.ts)) + ' · ' + (vState.i + 1) + ' of ' + vState.list.length + '</small>';
    const token = vState;
    const useThumb = () => loadThumbs(_db, vState.repairId).then(t => t[p.pid] || null);
    (p.removedAt ? useThumb() : loadFull(_db, vState.repairId, p.pid).then(f => f || useThumb())).then(src => {
      if (vState !== token || vState.list[vState.i] !== p) return;
      if (!src) { body.innerHTML = '<div class="rp-loading">Photo not available.</div>'; dl.style.display = 'none'; return; }
      body.innerHTML = '<img alt="Repair photo" src="' + src + '">';
      dl.style.display = ''; dl.href = src; dl.setAttribute('download', (vState.repairId + '-' + p.pid + '.jpg'));
      if (p.removedAt) cap.innerHTML += '<small>Full-size copy removed ' + esc(fmt(p.removedAt)) + ' — showing thumbnail</small>';
    });
  }
  function openViewer(repairId, pid) {
    ensureViewer();
    const list = listMeta(_metaLookup ? _metaLookup(repairId) : null);
    if (!list.length) return;
    vState = { repairId, list, i: Math.max(0, list.findIndex(p => p.pid === pid)) };
    viewer.classList.add('open');
    show();
  }

  // ── Picker (file input + previews) ──────────────────────────────────
  // mount: element to render into; opts: { max, label }
  function createPicker(mount, opts) {
    ensureViewer();
    opts = opts || {};
    const max = opts.max || MAX_PER_ACTION;
    const items = [];   // { file, photo?, error?, pending: Promise }
    const id = 'rp' + Math.random().toString(36).slice(2, 8);
    mount.innerHTML = '<div class="rp-picker"><div class="rp-picker-row" id="' + id + '-row">'
      + '<label class="rp-pick-btn" id="' + id + '-btn">📷 ' + esc(opts.label || 'Add photos') + '<input type="file" accept="image/*" multiple hidden id="' + id + '-in"></label>'
      + '</div><div class="rp-hint" id="' + id + '-hint">Up to ' + max + ' photos. They are resized automatically before upload.</div><div class="rp-err" id="' + id + '-err"></div></div>';
    const input = mount.querySelector('#' + id + '-in');
    const row = mount.querySelector('#' + id + '-row');
    const btn = mount.querySelector('#' + id + '-btn');
    const err = mount.querySelector('#' + id + '-err');
    function render() {
      row.querySelectorAll('.rp-preview').forEach(e => e.remove());
      items.forEach((it, i) => {
        const d = document.createElement('div');
        d.className = 'rp-preview';
        d.innerHTML = it.photo ? '<img alt="" src="' + it.photo.thumb + '">' : (it.error ? '⚠' : '…');
        const x = document.createElement('button'); x.type = 'button'; x.textContent = '✕'; x.title = 'Remove';
        x.onclick = () => { items.splice(i, 1); render(); };
        d.appendChild(x);
        row.insertBefore(d, btn);
      });
      btn.style.display = items.length >= max ? 'none' : '';
    }
    input.addEventListener('change', () => {
      err.textContent = '';
      const files = Array.from(input.files || []);
      input.value = '';
      const room = max - items.length;
      if (files.length > room) err.textContent = 'Only ' + max + ' photos can be added here — extra photos were skipped.';
      files.slice(0, Math.max(0, room)).forEach(f => {
        const it = { file: f };
        it.pending = compress(f).then(p => { it.photo = p; }).catch(e => { it.error = e.message; err.textContent = e.message; })
          .then(render);
        items.push(it);
      });
      render();
    });
    return {
      // Resolves to the compressed photos (skips any that failed).
      getPhotos() { return Promise.all(items.map(i => i.pending)).then(() => items.filter(i => i.photo).map(i => i.photo)); },
      count() { return items.length; },
      clear() { items.length = 0; err.textContent = ''; render(); }
    };
  }

  root.RepairPhotos = {
    MAX_PER_ACTION, MAX_PER_REQUEST, STAGES,
    compress, buildUpdates, listMeta, count, loadThumbs, loadFull, forget,
    galleryHtml, hydrate, init, setDb, openViewer, closeViewer, createPicker, ensureViewer
  };
})(window);
