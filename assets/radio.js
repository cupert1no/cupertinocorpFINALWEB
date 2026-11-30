/* Cupertino Corp — global radio engine.
   A single shared <audio> element + state, persisted to localStorage so playback
   resumes as the visitor moves between pages. Idempotent: safe to load on every page.

   The library is organised into RELEASES (the rolling radio + a set of EPs). Each
   release owns its own ordered list of tracks. The engine keeps a current release
   index + a current track index inside it; next/prev wrap inside the active release. */
(function () {
  if (window.__ccRadio) return;

  var A = 'assets/audio/';
  // Placeholder audio: the three real files are reused as stand-in sources so the
  // EP placeholders are genuinely playable while you preview how a release behaves.
  var S1 = A + 'purelink-first-iota.mp3';
  var S2 = A + '33-new-adhd.mp3';
  var S3 = A + 'boards-of-canada-age-of-capricorn.mp3';

  // Fallback catalog. The live catalog is loaded from content/audio.json (editable
  // with the CMS) and hot-swaps this list once fetched — see the fetch() at the end.
  var RELEASES = [
    {
      id: 'radio', type: 'RADIO', title: 'Cupertino Radio · Vol. 001', year: '2026',
      art: 'assets/img/device/dscf0594.jpg',
      tracks: [
        { title: 'First Iota',       artist: 'Purelink',         src: S1 },
        { title: 'New ADHD',         artist: '33',               src: S2 },
        { title: 'Age of Capricorn', artist: 'Boards of Canada', src: S3 },
      ]
    },
    {
      id: 'costa-sur', type: 'EP', title: 'Costa Sur', year: '2026',
      art: 'assets/img/device/dscf0920.jpg',
      tracks: [
        { title: 'Costa Sur',           artist: 'Cupertino Corp', src: S1 },
        { title: 'Neón en la Niebla',   artist: 'Cupertino Corp', src: S2 },
        { title: 'Hora Azul',           artist: 'Cupertino Corp', src: S3 },
        { title: 'Reflejo',             artist: 'Cupertino Corp', src: S1 },
        { title: 'Costa Sur (Reprise)', artist: 'Cupertino Corp', src: S2 },
      ]
    },
    {
      id: 'noche-interior', type: 'EP', title: 'Noche Interior', year: '2025',
      art: 'assets/img/device/dscf0533.jpg',
      tracks: [
        { title: 'Noche Interior', artist: 'Cupertino Corp', src: S3 },
        { title: 'Luz de Sodio',   artist: 'Cupertino Corp', src: S1 },
        { title: 'Periférico',     artist: 'Cupertino Corp', src: S2 },
        { title: 'Madrugada',      artist: 'Cupertino Corp', src: S3 },
      ]
    },
  ];

  var ACCENTS = { 'Silver': '#d0d0d2', 'Nothing red': '#ff3b30', 'None': 'rgba(255,255,255,0.88)' };
  var KEY = 'cc-radio-v2';

  function noop() {}

  var saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) {}

  var relIdx = Math.min(RELEASES.length - 1, Math.max(0, saved.relIdx | 0));
  var idx    = Math.min(RELEASES[relIdx].tracks.length - 1, Math.max(0, saved.idx | 0));
  var vol    = typeof saved.vol === 'number' ? saved.vol : 0.8;
  var accent = ACCENTS[saved.accent] ? saved.accent : 'Silver';
  var durs   = {};               // "relIdx:idx" -> duration seconds (filled as tracks load)
  var pendingSeek = saved.pos || 0;
  var openReq = 0;               // bumps whenever a release is picked (UI opens the sheet)
  // False until content/audio.json has resolved (either swapped in or fell back
  // for good on error). Pages use this to avoid painting the built-in placeholder
  // catalog — which briefly used dscf0594.jpg for every "RADIO" release — before
  // the real Sveltia data is in.
  var catalogReady = false;
  var wantResume = false;        // estaba sonando en la página anterior y el autoplay aún no ha podido

  function tracks() { return RELEASES[relIdx].tracks; }
  function cur() { return tracks()[idx]; }
  function durKey() { return relIdx + ':' + idx; }

  // OJO: no se asigna `src` ni se reproduce nada hasta tener el catálogo real
  // (content/audio.json). Antes se arrancaba con el catálogo de repuesto y los índices
  // guardados apuntaban a otra pista: sonaba una canción mientras la UI mostraba otra.
  var audio = new Audio();
  audio.preload = 'metadata';
  audio.volume = vol;

  var listeners = new Set();
  var msKey = '';
  function mediaSession() {
    if (!('mediaSession' in navigator)) return;
    var ms = navigator.mediaSession;
    try { ms.playbackState = audio.paused ? 'paused' : 'playing'; } catch (e) {}
    var r = RELEASES[relIdx], t = cur(), key = relIdx + ':' + idx + ':' + t.src;
    if (key === msKey || typeof MediaMetadata === 'undefined') return;
    msKey = key;
    try {
      ms.metadata = new MediaMetadata({
        title: t.title || '', artist: t.artist || r.artist || '', album: r.title || '',
        artwork: r.art ? [{ src: new URL(r.art, location.href).href, sizes: '1024x1024' }] : []
      });
    } catch (e) {}
  }
  function emit() { mediaSession(); listeners.forEach(function (fn) { try { fn(); } catch (e) {} }); }

  var lastSave = 0;
  function persist(force) {
    if (!catalogReady) return;     // no pisar lo guardado con el estado del catálogo de repuesto
    var now = Date.now();
    if (!force && now - lastSave < 1200) return;
    lastSave = now;
    try {
      localStorage.setItem(KEY, JSON.stringify({
        relIdx: relIdx, idx: idx, pos: audio.currentTime || pendingSeek || 0,
        relId: RELEASES[relIdx].id, src: cur().src,
        vol: vol, accent: accent, playing: !audio.paused || wantResume
      }));
    } catch (e) {}
  }

  audio.addEventListener('loadedmetadata', function () {
    durs[durKey()] = audio.duration || 0;
    var t = pendingSeek;
    if (t && t < (audio.duration || 0)) {
      // Al retomar en otra página: si el servidor no admite peticiones Range (el CDN
      // devuelve el mp3 entero con 200), asignar currentTime no salta y la pista
      // empezaría de 0:00. withSeek detecta ese caso y usa el blob, que sí admite saltos.
      withSeek(t, true);
    } else {
      pendingSeek = 0;
    }
    emit();
  });
  audio.addEventListener('timeupdate', function () { persist(false); emit(); });
  audio.addEventListener('play',  function () { persist(true); emit(); });
  audio.addEventListener('pause', function () { persist(true); emit(); });
  audio.addEventListener('ended', function () {
    var r = RELEASES[relIdx];
    if (idx + 1 < r.tracks.length || String(r.type).toUpperCase() === 'RADIO') loadIdx(idx + 1, true);
    else loadIdx(0, false);
  });
  // Guardamos al salir u ocultar la pestaña. (Sin `beforeunload`: ese evento impide que el
  // navegador guarde la página en la caché atrás/adelante y hace que «volver» recargue todo.)
  window.addEventListener('pagehide', function () { persist(true); });
  document.addEventListener('visibilitychange', function () { if (document.hidden) persist(true); });

  // Algunos servidores (p. ej. `python3 -m http.server`) no admiten peticiones Range,
  // y entonces el navegador no puede saltar dentro de la canción (vuelve al 0:00).
  // Lo detectamos una vez y, si hace falta, cargamos la pista como blob, que sí admite saltos.
  var rangeOk = null;
  var lastBlob = null;
  // Solo se olvida la intención de reanudar si play() funciona (si el autoplay está
  // bloqueado, la reanuda el primer clic/tecla; ver restore()).
  function resumePlay() { audio.play().then(function () { wantResume = false; }, noop); }
  // hold = true: mientras se descarga el blob, pausa para no oír el principio de la pista.
  function withSeek(tt, hold) {
    var src = audio.currentSrc || audio.src;
    var direct = function () { pendingSeek = 0; try { audio.currentTime = tt; } catch (e) {} };
    if (!src || src.indexOf('blob:') === 0 || rangeOk === true) { direct(); return; }
    var go = function () {
      if (rangeOk) { direct(); return; }
      var wasPlaying = !audio.paused || (hold && wantResume);
      if (hold && !audio.paused) { wantResume = true; audio.pause(); }
      fetch(src).then(function (r) { return r.blob(); }).then(function (b) {
        if ((audio.currentSrc || audio.src) !== src) return;   // la pista cambió mientras tanto
        pendingSeek = tt;
        if (lastBlob) URL.revokeObjectURL(lastBlob);
        lastBlob = URL.createObjectURL(b);
        audio.src = lastBlob;
        if (wasPlaying && (!hold || wantResume)) resumePlay();
      }).catch(function () { direct(); if (hold && wantResume) resumePlay(); });
    };
    if (rangeOk === false) { go(); return; }
    fetch(src, { headers: { Range: 'bytes=0-0' } })
      .then(function (r) { rangeOk = (r.status === 206); })
      .catch(function () { rangeOk = true; })
      .then(go);
  }

  function loadIdx(i, play) {
    var t = tracks();
    idx = (i % t.length + t.length) % t.length;
    pendingSeek = 0;
    wantResume = false;
    audio.src = t[idx].src;
    persist(true);
    if (play) audio.play().catch(noop);
    emit();
  }

  function selectRelease(ri, play) {
    ri = (ri % RELEASES.length + RELEASES.length) % RELEASES.length;
    openReq++;                       // signal the UI to surface the player
    wantResume = false;
    if (ri === relIdx) {
      if (play) audio.play().catch(noop);
      emit();
      return;
    }
    relIdx = ri;
    idx = 0;
    pendingSeek = 0;
    audio.src = cur().src;
    persist(true);
    if (play !== false) audio.play().catch(noop);
    emit();
  }

  // current-release durations keyed by local track index, for UI
  function localDurs() {
    var out = {};
    var t = tracks();
    for (var i = 0; i < t.length; i++) {
      var d = durs[relIdx + ':' + i];
      if (d) out[i] = d;
    }
    return out;
  }

  function relMeta(r) {
    return {
      id: r.id, type: r.type, title: r.title, year: r.year, art: r.art, count: r.tracks.length,
      artist: r.artist || '', description: r.description || '',
      tracks: r.tracks.map(function (t) { return { title: t.title, artist: t.artist, src: t.src }; })
    };
  }

  var api = {
    accents: Object.keys(ACCENTS),
    accentHexOf: function (name) { return ACCENTS[name] || ACCENTS.Silver; },
    accentHex: function () { return ACCENTS[accent] || ACCENTS.Silver; },
    get releases() { return RELEASES.map(relMeta); },
    get catalog() { return tracks(); },          // tracks of the active release
    get relIdx() { return relIdx; },
    getState: function () {
      var t = cur();
      return {
        relIdx: relIdx, release: relMeta(RELEASES[relIdx]),
        idx: idx, track: { title: t.title, artist: t.artist, art: t.art || RELEASES[relIdx].art },
        playing: !audio.paused,
        pos: audio.currentTime || 0, dur: audio.duration || durs[durKey()] || 0,
        vol: vol, accent: accent, durs: localDurs(), openReq: openReq,
        ready: catalogReady
      };
    },
    subscribe: function (fn) { listeners.add(fn); return function () { listeners.delete(fn); }; },
    getAudioEl: function () { return audio; },
    play:   function () { wantResume = false; audio.play().catch(noop); },
    pause:  function () { wantResume = false; audio.pause(); persist(true); },
    toggle: function () { wantResume = false; if (audio.paused) audio.play().catch(noop); else audio.pause(); persist(true); },
    select: function (i, play) { if (i === idx) { api.toggle(); } else { loadIdx(i, play !== false); } },
    selectRelease: selectRelease,
    next:   function (play) { loadIdx(idx + 1, play !== false); },
    prev:   function (play) { loadIdx(idx - 1, play !== false); },
    seekFraction: function (f) {
      var d = audio.duration || 0;
      if (!d) return;
      var tt = Math.max(0, Math.min(1, f)) * d;
      withSeek(tt);
      persist(true); emit();
    },
    setVol: function (v) { vol = Math.max(0, Math.min(1, v)); audio.volume = vol; persist(true); emit(); },
    setAccent: function (a) { if (ACCENTS[a]) { accent = a; persist(true); emit(); } }
  };

  // Recupera la pista guardada por id de lanzamiento + src (los índices cambian si se
  // edita el catálogo en el CMS) y, si estaba sonando en la página anterior, sigue.
  function restore() {
    var ri = -1, ti = -1;
    if (saved.relId) ri = RELEASES.findIndex(function (r) { return r.id === saved.relId; });
    if (ri < 0 && !saved.relId) ri = Math.min(RELEASES.length - 1, Math.max(0, saved.relIdx | 0));
    if (ri < 0) { ri = 0; ti = 0; saved.pos = 0; }
    var tl = RELEASES[ri].tracks;
    if (ti < 0 && saved.src) ti = tl.findIndex(function (t) { return t.src === saved.src; });
    if (ti < 0 && !saved.src) ti = Math.min(tl.length - 1, Math.max(0, saved.idx | 0));
    if (ti < 0) { ti = 0; saved.pos = 0; }
    relIdx = ri; idx = ti;
    pendingSeek = saved.pos || 0;
    audio.src = cur().src;
    if (saved.playing) {
      // Si el navegador bloquea el autoplay, se reanuda con el primer toque/tecla en la página.
      wantResume = true;
      audio.play().then(function () { wantResume = false; }, function () {
        // setTimeout: deja actuar antes al control pulsado (si fue «play/pausa», manda él).
        var go = function () {
          window.removeEventListener('click', go, true);
          window.removeEventListener('keydown', go, true);
          setTimeout(function () { if (wantResume) { wantResume = false; audio.play().catch(noop); } }, 0);
        };
        window.addEventListener('click', go, true);
        window.addEventListener('keydown', go, true);
      });
    }
  }

  window.__ccRadio = api;

  if ('mediaSession' in navigator) {
    var h = {
      play: function () { api.play(); }, pause: function () { api.pause(); },
      nexttrack: function () { api.next(true); }, previoustrack: function () { api.prev(true); },
      seekto: function (d) { var du = audio.duration || 0; if (du && d && typeof d.seekTime === 'number') api.seekFraction(d.seekTime / du); }
    };
    Object.keys(h).forEach(function (k) { try { navigator.mediaSession.setActionHandler(k, h[k]); } catch (e) {} });
  }

  // Load the editable catalog and hot-swap it in. Falls back silently to the
  // built-in RELEASES above if the file is missing or malformed.
  fetch('content/audio.json', { cache: 'no-cache' })
    .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function (d) {
      if (!d || !Array.isArray(d.releases) || !d.releases.length) return;
      var next = d.releases.map(function (r) {
        return {
          id: r.id, type: r.type, title: r.title, year: String(r.year || ''), art: r.art,
          artist: r.artist || '', description: r.description || '',
          tracks: (r.tracks || []).map(function (t) { return { title: t.title, artist: t.artist, src: t.src }; })
        };
      }).filter(function (r) { return r.tracks.length; });
      if (next.length) RELEASES = next;
    })
    .catch(function () {})
    .then(function () {
      // Runs after the try/catch above either way: the real catalog is in, or we're
      // sticking with the built-in fallback for good. Either way pages can now render.
      catalogReady = true;
      restore();
      emit();
    });
})();
