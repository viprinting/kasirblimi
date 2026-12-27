// =========================================================================
// js/ai-assistant.js — Asisten Panduan Hybrid (FAQ Offline + AI Gemini)
// Panggil Edge Function `ai-help` hanya jika pertanyaan bebas / tidak cocok
// kuat dengan FAQ lokal, atau pengguna menekan "Tanya AI lebih lanjut".
// =========================================================================
(function () {
  if (window.__kasirAiAssistantLoaded) return;
  window.__kasirAiAssistantLoaded = true;

  const EDGE_FN_NAME = 'ai-help';
  const STORAGE_KEY = 'kasirblimi_ai_help_v1';
  const FAB_POS_KEY = 'kasirblimi_ai_fab_pos_v1';
  const FAB_DRAG_THRESHOLD = 6;
  const FAB_EDGE_MARGIN = 8;
  const VOICE_AUTO_KEY = 'kasirblimi_ai_voice_autospeak_v1';
  const VOICE_LANG = 'id-ID';
  const VOICE_MAX_CHUNK = 180;
  const MAX_HISTORY_SAVED = 20;
  const MAX_QUESTION_LEN = 500;
  let _fabSuppressClickUntil = 0;

  const _voiceState = {
    autoSpeak: _aiLoadAutoSpeak(),
    listening: false,
    recognition: null,
    baseInput: '',
    finalTranscript: '',
    lastError: '',
    speakingIdx: -1,
    speakToken: 0,
    cachedVoice: null
  };

  const _SVG_VOL_ON = '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';
  const _SVG_VOL_OFF = '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>';
  const _SVG_SPEAK_SM = '<svg class="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>';
  const _SVG_STOP_SM = '<svg class="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';

  function _aiLoadAutoSpeak() {
    try {
      return localStorage.getItem(VOICE_AUTO_KEY) === '1';
    } catch (_) {
      return false;
    }
  }

  function _aiSaveAutoSpeak(enabled) {
    try {
      localStorage.setItem(VOICE_AUTO_KEY, enabled ? '1' : '0');
    } catch (_) {}
  }

  function _aiCanSpeak() {
    return typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      typeof window.SpeechSynthesisUtterance === 'function';
  }

  function _aiGetSpeechRecognitionCtor() {
    if (typeof window === 'undefined') return null;
    return window.SpeechRecognition || window.webkitSpeechRecognition || null;
  }

  function _aiPickIndonesianVoice() {
    if (!_aiCanSpeak()) return null;
    let voices = [];
    try {
      voices = window.speechSynthesis.getVoices() || [];
    } catch (_) {
      voices = [];
    }
    if (!voices.length) return null;
    const isId = (v) => /^id([-_]|$)/i.test(String((v && v.lang) || ''));
    const idVoices = voices.filter(isId);
    const pool = idVoices.length ? idVoices : voices.filter((v) => /indonesia/i.test(String((v && v.name) || '')));
    if (!pool.length) return null;
    const preferred =
      pool.find((v) => /natural|neural|google|wavenet|online/i.test(String(v.name || ''))) ||
      pool.find((v) => /^id[-_]id$/i.test(String(v.lang || ''))) ||
      pool[0];
    _voiceState.cachedVoice = preferred || null;
    return _voiceState.cachedVoice;
  }

  function _aiInitVoices() {
    if (!_aiCanSpeak()) return;
    _aiPickIndonesianVoice();
    try {
      if (typeof window.speechSynthesis.addEventListener === 'function') {
        window.speechSynthesis.addEventListener('voiceschanged', _aiPickIndonesianVoice);
      } else if ('onvoiceschanged' in window.speechSynthesis) {
        window.speechSynthesis.onvoiceschanged = _aiPickIndonesianVoice;
      }
    } catch (_) {}
  }

  function _aiStripForSpeech(raw) {
    let s = String(raw || '');
    s = s.replace(/```[\s\S]*?```/g, ' ');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1');
    s = s.replace(/https?:\/\/\S+/g, ' ');
    s = s.replace(/`([^`]+)`/g, '$1');
    s = s.replace(/\*\*([^*]+)\*\*/g, '$1');
    s = s.replace(/__([^_]+)__/g, '$1');
    s = s.replace(/\*([^*\n]+)\*/g, '$1');
    s = s.replace(/^#{1,6}\s*/gm, '');
    s = s.replace(/^\s*[-*\u2022]\s+/gm, '');
    s = s.replace(/\bRp\.?\s*([0-9][0-9.,]*)/gi, '$1 rupiah');
    s = s.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ' ');
    s = s.replace(/[\u2600-\u27BF\uFE0F\u200D]/g, ' ');
    s = s.replace(/[\u2190-\u2193\u2022\u25AA\u25B8\u25BA\u2713\u2714\u2715\u2716]/g, ' ');
    s = s.replace(/\|/g, ', ');
    s = s.replace(/\n+/g, '. ');
    s = s.replace(/([:?!])\s*\./g, '$1');
    s = s.replace(/\s*\.\s*\./g, '.');
    s = s.replace(/\s{2,}/g, ' ').trim();
    return s;
  }

  function _aiSplitSpeechChunks(text) {
    const clean = _aiStripForSpeech(text);
    if (!clean) return [];
    const sentences = clean.replace(/([.!?])(?=\s|$)/g, '$1\n').split('\n').map((p) => p.trim()).filter(Boolean);
    const chunks = [];
    let current = '';

    const pushPiece = (piece) => {
      const words = piece.split(/\s+/).filter(Boolean);
      let part = '';
      for (let i = 0; i < words.length; i++) {
        const w = words[i];
        if (!part) {
          part = w;
        } else if ((part.length + 1 + w.length) <= VOICE_MAX_CHUNK) {
          part += ' ' + w;
        } else {
          chunks.push(part);
          part = w;
        }
      }
      if (part) chunks.push(part);
    };

    for (let i = 0; i < sentences.length; i++) {
      const sent = sentences[i];
      if (sent.length > VOICE_MAX_CHUNK) {
        if (current) {
          chunks.push(current);
          current = '';
        }
        pushPiece(sent);
      } else if (!current) {
        current = sent;
      } else if ((current.length + 1 + sent.length) <= VOICE_MAX_CHUNK) {
        current += ' ' + sent;
      } else {
        chunks.push(current);
        current = sent;
      }
    }
    if (current) chunks.push(current);
    return chunks;
  }

  function _aiUpdateVoiceToggleBtn() {
    const btn = document.getElementById('ai-help-voice-toggle');
    if (!btn) return;
    if (!_aiCanSpeak()) {
      btn.disabled = true;
      btn.classList.add('opacity-40', 'cursor-not-allowed');
      btn.title = 'Browser tidak mendukung suara jawaban';
      btn.setAttribute('aria-pressed', 'false');
      btn.innerHTML = _SVG_VOL_OFF;
      return;
    }
    const on = Boolean(_voiceState.autoSpeak);
    btn.disabled = false;
    btn.classList.toggle('bg-white/20', on);
    btn.classList.toggle('text-amber-200', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.title = on ? 'Suara jawaban otomatis: Aktif (klik untuk matikan)' : 'Suara jawaban otomatis: Mati (klik untuk aktifkan)';
    btn.setAttribute('aria-label', on ? 'Matikan suara jawaban otomatis' : 'Aktifkan suara jawaban otomatis');
    btn.innerHTML = on ? _SVG_VOL_ON : _SVG_VOL_OFF;
  }

  function _aiUpdateSpeakButtons() {
    const btns = document.querySelectorAll('#ai-help-messages [data-ai-speak]');
    for (let i = 0; i < btns.length; i++) {
      const btn = btns[i];
      const idx = Number(btn.getAttribute('data-ai-speak'));
      const active = _voiceState.speakingIdx === idx;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.title = active ? 'Hentikan suara' : 'Dengarkan jawaban';
      btn.className = active
        ? 'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-indigo-600 text-white border border-indigo-600 text-[10px] font-semibold transition shrink-0'
        : 'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-slate-100 hover:bg-indigo-50 text-slate-600 hover:text-indigo-700 border border-slate-200 text-[10px] font-semibold transition shrink-0';
      btn.innerHTML = active ? (_SVG_STOP_SM + '<span>Stop</span>') : (_SVG_SPEAK_SM + '<span>Dengar</span>');
    }
  }

  function _aiStopSpeech() {
    _voiceState.speakToken += 1;
    _voiceState.speakingIdx = -1;
    if (_aiCanSpeak()) {
      try {
        if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
          window.speechSynthesis.cancel();
        }
      } catch (_) {}
    }
    _aiUpdateSpeakButtons();
  }

  function _aiSpeakMessage(idx, fromAuto) {
    if (!_aiCanSpeak()) {
      if (!fromAuto) _aiSetStatus('Browser ini belum mendukung fitur suara (Speech Synthesis).');
      return;
    }
    const msg = _state.messages[idx];
    if (!msg || msg.role !== 'assistant') return;

    if (!fromAuto && _voiceState.speakingIdx === idx) {
      _aiStopSpeech();
      return;
    }

    _aiStopMic();
    _aiStopSpeech();

    const chunks = _aiSplitSpeechChunks(msg.text);
    if (!chunks.length) return;

    const token = _voiceState.speakToken;
    _voiceState.speakingIdx = idx;
    _aiUpdateSpeakButtons();

    const voice = _voiceState.cachedVoice || _aiPickIndonesianVoice();
    let chunkPos = 0;

    const playNext = () => {
      if (token !== _voiceState.speakToken) return;
      if (chunkPos >= chunks.length) {
        _voiceState.speakingIdx = -1;
        _aiUpdateSpeakButtons();
        return;
      }
      const utter = new window.SpeechSynthesisUtterance(chunks[chunkPos]);
      chunkPos += 1;
      utter.lang = (voice && voice.lang) ? voice.lang : VOICE_LANG;
      if (voice) utter.voice = voice;
      utter.rate = 1.02;
      utter.pitch = 1.0;

      utter.onend = () => {
        if (token !== _voiceState.speakToken) return;
        playNext();
      };
      utter.onerror = (ev) => {
        if (token !== _voiceState.speakToken) return;
        const code = String((ev && ev.error) || '').toLowerCase();
        if (code === 'canceled' || code === 'interrupted') return;
        _voiceState.speakingIdx = -1;
        _aiUpdateSpeakButtons();
        if (code === 'not-allowed') {
          _aiSetStatus('Browser membatasi putar suara otomatis. Tekan tombol Dengar pada pesan.');
        } else if (!fromAuto) {
          _aiSetStatus('Gagal memutar suara jawaban (' + (code || 'error') + ').');
        }
      };

      try {
        window.speechSynthesis.speak(utter);
      } catch (_) {
        _voiceState.speakingIdx = -1;
        _aiUpdateSpeakButtons();
      }
    };

    try {
      if (window.speechSynthesis.paused && typeof window.speechSynthesis.resume === 'function') {
        window.speechSynthesis.resume();
      }
    } catch (_) {}
    playNext();
  }

  function _aiResizeInput(inputEl) {
    if (!inputEl) return;
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight, 96) + 'px';
  }

  function _aiUpdateMicBtn() {
    const btn = document.getElementById('ai-help-mic');
    if (!btn) return;
    const supported = Boolean(_aiGetSpeechRecognitionCtor());
    btn.classList.toggle('ai-help-mic-listening', Boolean(_voiceState.listening));
    btn.classList.toggle('opacity-50', !supported && !_voiceState.listening);
    btn.setAttribute('aria-pressed', _voiceState.listening ? 'true' : 'false');
    if (_voiceState.listening) {
      btn.title = 'Sedang mendengarkan - klik untuk berhenti';
      btn.setAttribute('aria-label', 'Hentikan rekaman suara');
    } else if (!supported) {
      btn.title = 'Input suara tidak didukung browser ini';
      btn.setAttribute('aria-label', 'Input suara tidak didukung browser ini');
    } else {
      btn.title = 'Tanya lewat suara (Bahasa Indonesia)';
      btn.setAttribute('aria-label', 'Tanya lewat suara');
    }
  }

  function _aiStopMic() {
    const rec = _voiceState.recognition;
    _voiceState.recognition = null;
    _voiceState.listening = false;
    _aiUpdateMicBtn();
    if (rec) {
      try { rec.stop(); } catch (_) {
        try { rec.abort(); } catch (__) {}
      }
    }
  }

  function _aiToggleMic() {
    if (_voiceState.listening) {
      _aiStopMic();
      _aiSetStatus('Rekaman dihentikan.');
      return;
    }
    const Ctor = _aiGetSpeechRecognitionCtor();
    if (!Ctor) {
      _aiSetStatus('Input suara belum didukung di browser ini. Gunakan Chrome atau Edge terbaru.');
      return;
    }
    if (typeof window.isSecureContext === 'boolean' && !window.isSecureContext) {
      _aiSetStatus('Mikrofon membutuhkan koneksi HTTPS atau localhost.');
      return;
    }
    if (_state.isSending) return;

    _aiStopSpeech();

    const inputEl = document.getElementById('ai-help-input');
    _voiceState.baseInput = inputEl ? inputEl.value.trim() : '';
    _voiceState.finalTranscript = '';
    _voiceState.lastError = '';

    let rec = null;
    try {
      rec = new Ctor();
    } catch (_) {
      _aiSetStatus('Gagal mengaktifkan mikrofon pada browser ini.');
      return;
    }

    rec.lang = VOICE_LANG;
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    _voiceState.recognition = rec;

    rec.onstart = () => {
      if (_voiceState.recognition !== rec) return;
      _voiceState.listening = true;
      _aiUpdateMicBtn();
      _aiSetStatus('Mendengarkan... silakan bicara (Bahasa Indonesia). Ketuk mikrofon untuk berhenti.');
    };

    rec.onresult = (ev) => {
      if (_voiceState.recognition !== rec) return;
      let finalPart = '';
      let interimPart = '';
      for (let i = 0; i < ev.results.length; i++) {
        const res = ev.results[i];
        const txt = (res && res[0] && res[0].transcript) ? String(res[0].transcript) : '';
        if (res.isFinal) finalPart += txt;
        else interimPart += txt;
      }
      _voiceState.finalTranscript = finalPart.trim();
      const combined = [_voiceState.baseInput, _voiceState.finalTranscript, interimPart.trim()]
        .filter(Boolean)
        .join(' ')
        .slice(0, MAX_QUESTION_LEN);
      if (inputEl) {
        inputEl.value = combined;
        _aiResizeInput(inputEl);
      }
    };

    rec.onerror = (ev) => {
      if (_voiceState.recognition !== rec) return;
      const err = String((ev && ev.error) || '').toLowerCase();
      _voiceState.lastError = err;
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        _aiSetStatus('Izin mikrofon ditolak. Aktifkan izin mikrofon di pengaturan browser.');
      } else if (err === 'audio-capture') {
        _aiSetStatus('Mikrofon tidak ditemukan atau sedang dipakai aplikasi lain.');
      } else if (err === 'no-speech') {
        _aiSetStatus('Suara tidak terdeteksi. Coba bicara lebih dekat ke mikrofon.');
      } else if (err === 'network') {
        _aiSetStatus('Pengenalan suara membutuhkan koneksi internet.');
      } else if (err !== 'aborted') {
        _aiSetStatus('Input suara gagal (' + (err || 'error') + ').');
      }
    };

    rec.onend = () => {
      if (_voiceState.recognition !== rec) return;
      _voiceState.recognition = null;
      _voiceState.listening = false;
      _aiUpdateMicBtn();
      if (!_voiceState.lastError) {
        if (_voiceState.finalTranscript || (inputEl && inputEl.value.trim() && inputEl.value.trim() !== _voiceState.baseInput)) {
          _aiSetStatus('Teks suara siap - periksa lalu tekan Kirim.');
        } else {
          _aiSetStatus('');
        }
      }
      if (inputEl && window.innerWidth >= 1024 && _state.isOpen) {
        inputEl.focus();
      }
    };

    try {
      rec.start();
    } catch (_) {
      _voiceState.recognition = null;
      _voiceState.listening = false;
      _aiUpdateMicBtn();
      _aiSetStatus('Mikrofon gagal dijalankan. Tutup aplikasi perekam lain lalu coba lagi.');
    }
  }

  function _aiStopVoiceAll() {
    _aiStopMic();
    _aiStopSpeech();
  }

  function _aiGetViewportSize() {
    const w = Math.round(window.innerWidth || document.documentElement.clientWidth || 360);
    const h = Math.round(window.innerHeight || document.documentElement.clientHeight || 640);
    return { w, h };
  }

  function _aiLoadFabPos() {
    try {
      const raw = localStorage.getItem(FAB_POS_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (!obj || typeof obj !== 'object') return null;
      const xSide = obj.xSide === 'left' ? 'left' : 'right';
      const ySide = obj.ySide === 'top' ? 'top' : 'bottom';
      const x = Number(obj.x);
      const y = Number(obj.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      return { xSide, ySide, x, y };
    } catch (_) {
      return null;
    }
  }

  function _aiSaveFabPos(pos) {
    try {
      localStorage.setItem(FAB_POS_KEY, JSON.stringify(pos));
    } catch (_) {}
  }

  function _aiApplyFabPos(fab, pos) {
    if (!fab || !pos) return;
    const vp = _aiGetViewportSize();
    const rect = fab.getBoundingClientRect();
    const fw = rect.width > 0 ? rect.width : 44;
    const fh = rect.height > 0 ? rect.height : 44;
    const maxX = Math.max(FAB_EDGE_MARGIN, vp.w - fw - FAB_EDGE_MARGIN);
    const maxY = Math.max(FAB_EDGE_MARGIN, vp.h - fh - FAB_EDGE_MARGIN);
    const x = Math.round(Math.min(Math.max(FAB_EDGE_MARGIN, pos.x), maxX));
    const y = Math.round(Math.min(Math.max(FAB_EDGE_MARGIN, pos.y), maxY));
    if (pos.xSide === 'left') {
      fab.style.left = x + 'px';
      fab.style.right = 'auto';
    } else {
      fab.style.right = x + 'px';
      fab.style.left = 'auto';
    }
    if (pos.ySide === 'top') {
      fab.style.top = y + 'px';
      fab.style.bottom = 'auto';
    } else {
      fab.style.bottom = y + 'px';
      fab.style.top = 'auto';
    }
  }

  function _aiBindFabDrag(fab) {
    if (!fab || fab.dataset.dragBound === '1') return;
    fab.dataset.dragBound = '1';

    const initialPos = _aiLoadFabPos();
    if (initialPos) _aiApplyFabPos(fab, initialPos);

    let dragState = null;

    const onMove = (e) => {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      const dx = e.clientX - dragState.startX;
      const dy = e.clientY - dragState.startY;
      if (!dragState.moved) {
        if (Math.hypot(dx, dy) < FAB_DRAG_THRESHOLD) return;
        dragState.moved = true;
        fab.classList.add('ai-help-dragging');
        try { fab.setPointerCapture(e.pointerId); } catch (_) {}
      }
      e.preventDefault();
      const vp = _aiGetViewportSize();
      const maxLeft = Math.max(FAB_EDGE_MARGIN, vp.w - dragState.width - FAB_EDGE_MARGIN);
      const maxTop = Math.max(FAB_EDGE_MARGIN, vp.h - dragState.height - FAB_EDGE_MARGIN);
      dragState.curLeft = Math.min(Math.max(FAB_EDGE_MARGIN, dragState.originLeft + dx), maxLeft);
      dragState.curTop = Math.min(Math.max(FAB_EDGE_MARGIN, dragState.originTop + dy), maxTop);
      fab.style.left = Math.round(dragState.curLeft) + 'px';
      fab.style.top = Math.round(dragState.curTop) + 'px';
      fab.style.right = 'auto';
      fab.style.bottom = 'auto';
    };

    const finishDrag = (e, isCancel) => {
      if (!dragState) return;
      if (e && e.pointerId !== undefined && e.pointerId !== dragState.pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      const st = dragState;
      dragState = null;
      if (!st.moved) return;

      try {
        if (fab.hasPointerCapture && fab.hasPointerCapture(st.pointerId)) {
          fab.releasePointerCapture(st.pointerId);
        }
      } catch (_) {}
      fab.classList.remove('ai-help-dragging');
      _fabSuppressClickUntil = Date.now() + 350;
      fab.blur();

      if (!isCancel) {
        const vp = _aiGetViewportSize();
        const centerX = st.curLeft + st.width / 2;
        const centerY = st.curTop + st.height / 2;
        const xSide = centerX >= vp.w / 2 ? 'right' : 'left';
        const ySide = centerY >= vp.h / 2 ? 'bottom' : 'top';
        const pos = {
          xSide,
          x: Math.round(xSide === 'right' ? (vp.w - (st.curLeft + st.width)) : st.curLeft),
          ySide,
          y: Math.round(ySide === 'bottom' ? (vp.h - (st.curTop + st.height)) : st.curTop)
        };
        _aiSaveFabPos(pos);
        _aiApplyFabPos(fab, pos);
      } else {
        const saved = _aiLoadFabPos();
        if (saved) _aiApplyFabPos(fab, saved);
      }
    };

    const onUp = (e) => finishDrag(e, false);
    const onCancel = (e) => finishDrag(e, true);

    fab.addEventListener('dragstart', (e) => e.preventDefault());
    fab.addEventListener('pointerdown', (e) => {
      if (dragState) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const rect = fab.getBoundingClientRect();
      dragState = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        originLeft: rect.left,
        originTop: rect.top,
        width: rect.width > 0 ? rect.width : 44,
        height: rect.height > 0 ? rect.height : 44,
        curLeft: rect.left,
        curTop: rect.top,
        moved: false
      };
      window.addEventListener('pointermove', onMove, { passive: false });
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    });

    const clampOnResize = () => {
      const saved = _aiLoadFabPos();
      if (saved) _aiApplyFabPos(fab, saved);
    };
    window.addEventListener('resize', clampOnResize);
    window.addEventListener('orientationchange', () => setTimeout(clampOnResize, 120));

    window.resetAiHelpFabPosition = function () {
      try { localStorage.removeItem(FAB_POS_KEY); } catch (_) {}
      fab.style.left = '';
      fab.style.right = '';
      fab.style.top = '';
      fab.style.bottom = '';
    };
  }
  const REQUEST_TIMEOUT_MS = 20000;
  const SEND_COOLDOWN_MS = 1200;

  const LOCAL_FAQS = [
    {
      id: 'penjualan',
      chip: 'Input Penjualan',
      keywords: ['input penjualan', 'cara jual', 'transaksi baru', 'mode pintas', 'estimasi wa', 'simpan penjualan', 'jual', 'diskon', 'barang baru', 'tambah pelanggan', 'jenis orderan', 'keterangan', 'no pesanan', 'nomor pesanan'],
      phrases: ['input penjualan', 'cara jual', 'mode pintas', 'estimasi wa', 'harga khusus toko', 'harga toko aktif', 'tambah barang baru', 'gunakan barang baru', 'no pesanan'],
      answer:
        '**Cara Input Penjualan:**\n' +
        '1. Pastikan cabang aktif sudah sesuai, lalu buka menu **Penjualan**.\n' +
        '2. Pilih pelanggan lewat ketik inline atau tombol **Daftar** (bisa tambah pelanggan baru langsung). Jika berstatus TOKO, badge **Harga TOKO Aktif** muncul dan harga khusus toko otomatis diterapkan.\n' +
        '3. Klik **Tambah Item** atau **Tambah Baris Barang**, pilih dari master stok atau klik **Gunakan Barang Baru: "..."** untuk barang baru, lalu atur qty, harga, dan **Diskon (Rp)** bila perlu.\n' +
        '4. Pilih **Jenis Orderan** bila aktif di cabang tersebut. Kolom **Keterangan** bersifat otomatis/baca-saja dan nomor pesanan/resi tidak boleh diketik manual di kolom referensi metode non-pesanan.\n' +
        '5. Pilih metode pembayaran (isi kolom referensi bila diwajibkan), klik **Estimasi WA** bila perlu (disembunyikan saat **Mode Pintas** aktif), lalu simpan dan konfirmasi di modal konfirmasi.\n' +
        '6. Jika cabang mengaktifkan **Mode Pintas**, geser switch **Mode Pintas** untuk input cepat satu tangan di HP.'
    },
    {
      id: 'scan_resi',
      chip: 'Scan Resi',
      keywords: ['scan resi', 'barcode', 'qr', 'resi pending', 'non pending', 'alias produk', '1d', '2d', 'kamera', 'scanner', 'tunda resi', 'cancelled', 'resi batal', 'scan ulang'],
      phrases: ['scan resi', 'resi pending', 'non pending', 'alias produk', 'konfirmasi produk', 'lampirkan hasil scan', 'tunda ke besok', 'resi dibatalkan'],
      answer:
        '**Cara Scan Resi E-Commerce (Pending & Non-Pending):**\n' +
        '1. Buka form **Penjualan**, lalu tekan **Scan Resi (Kamera)** atau **2 Perangkat** pada bar **Scan QR / Barcode / Cek Pending E-Commerce** (input ketik manual sudah dinonaktifkan).\n' +
        '2. Di modal scanner, pilih mode **QR / Kode 2D** (`QR Code`, `Data Matrix`, `PDF417`, `Aztec`) atau **Barcode 1D** (`CODE_128`, `CODE_39`, `CODE_93`, `EAN_13`, `EAN_8`, `UPC_A`, `UPC_E`).\n' +
        '3. Jika resi ditemukan di pending, periksa item di modal **Konfirmasi Produk Resi Pending** (pilih pelanggan terlebih dahulu agar alias tersimpan khusus ke akun tersebut, bukan global; alias tersimpan otomatis saat klik **Muat ke Form Penjualan**). Khusus resi akun milik sendiri (`OWN`), tersedia tombol packing saja (**Tandai Packing Saja?** → **Ya, Tandai Packing**) untuk mengunci resi menjadi `SAVED` tanpa membuat transaksi/memotong stok.\n' +
        '4. Jika resi belum ada di daftar pending dan bukan duplikat, pilih **Platform** lalu tekan **Lampirkan Hasil Scan** (kode dikunci dari hasil scan tanpa input manual resi/no. pesanan).\n' +
        '5. Di daftar pending, resi bisa ditunda ke besok atau dibatalkan (`CANCELLED`). Jika resi `CANCELLED` di-scan ulang di perangkat kasir, sistem menawarkan hapus data lama lalu melampirkan hasil scan ke form (pada HP **2 Perangkat**, resi `CANCELLED` ditolak).'
    },
    {
      id: 'upload_batch',
      chip: 'Upload Batch',
      keywords: ['upload batch', 'pdf resi', 'foto resi', 'batch', 'gemini vision', 'ai vision', 'banyak resi', 'grid', 'hybrid', '429', 'sha256'],
      phrases: ['upload batch', 'pdf resi', 'foto resi', 'grid 2x2', 'teks pdf langsung'],
      answer:
        '**Cara Upload Batch Foto & PDF Resi:**\n' +
        '1. Buka modal **Upload Batch Foto & PDF Resi** dari bar scan di layar **Penjualan** (wajib **terhubung internet** untuk membaca PDF via PDF.js CDN dan memanggil AI Vision).\n' +
        '2. Pilih beberapa foto atau PDF resi sekaligus (hingga 300 halaman per PDF). Sistem memakai mode **Hybrid**: **teks PDF langsung (0 AI)** dengan cadangan ekstraksi teks AI bila perlu.\n' +
        '3. Untuk gambar/foto resi, opsi **Grid 2x2 (4x hemat)** aktif secara default untuk menggabungkan hingga 4 resi per panggilan AI Vision, dilengkapi cadangan multi-model dan retry otomatis saat terkena batas kuota (HTTP 429).\n' +
        '4. Panggilan AI Vision dijeda minimal **4,5 detik per panggilan** (bukan per item PDF teks) dan dicek duplikat `SHA-256` (mengecualikan status `CANCELLED`).\n' +
        '5. Layanan pengiriman (`Instant / Sameday`, `Standard (Reguler)`, `Hemat`, atau `Kargo`) terdeteksi otomatis. Setelah masuk daftar pending, review hasilnya seperti biasa.'
    },
    {
      id: 'remote_scanner',
      chip: '2 Perangkat',
      keywords: ['remote scanner', 'hp ke laptop', 'pairing', 'kode pairing', 'wake lock', 'dua perangkat', '2 perangkat', 'realtime'],
      phrases: ['remote scanner', 'hp ke laptop', 'kode pairing', '2 perangkat', 'dua perangkat'],
      answer:
        '**Cara Menghubungkan 2 Perangkat (HP → Laptop):**\n' +
        '1. Pada layar **Penjualan** di Laptop, klik tombol **2 Perangkat** pada bar scan resi untuk membuka kode pairing.\n' +
        '2. Pada HP, buka tombol **2 Perangkat**, pilih mode scanner, lalu masukkan kode pairing Laptop (terhubung realtime via **Supabase Realtime** Broadcast + Presence).\n' +
        '3. Saat resi di-scan, HP memvalidasi ke database sebelum mengirim ke antrean Laptop: menolak kode terlalu pendek, perangkat offline, resi duplikat (`DITOLAK: Sudah Pernah Diinput`), dan resi batal (`DITOLAK: RESI DIBATALKAN`).\n' +
        '4. Layar HP memakai fitur *Wake Lock* serta umpan balik suara dan getar selama sesi scan.'
    },
    {
      id: 'cicil_piutang',
      chip: 'Cicil Piutang',
      keywords: ['cicil', 'piutang', 'fifo', 'pelunasan', 'nota tertua', 'bayar piutang', 'multi nota', 'lunasi sekaligus'],
      phrases: ['cicil pelanggan', 'cicil piutang', 'bayar piutang', 'piutang fifo', 'lunasi sekaligus', 'cicil total piutang'],
      answer:
        '**Cara Melunasi & Cicil Total Piutang Pelanggan (FIFO):**\n' +
        '1. Buka **Menu Lainnya** → **Piutang** (**Daftar Piutang**). Tersedia filter status (`belum_lunas` / `lunas` / `semua`), pencarian, urutan (`terlama` / `terbaru` / `sisa_desc`), **filter rentang tanggal**, dan paginasi 30 nota/halaman.\n' +
        '2. Anda bisa melunasi **per nota**, **multi-nota** lewat tombol **Lunasi Sekaligus (N)**, atau tombol **Cicil Pelanggan** yang membuka modal **Cicil Total Piutang Pelanggan**.\n' +
        '3. Pada modal **Cicil Total Piutang Pelanggan**, pilih nama pelanggan dan masukkan nominal cicilan.\n' +
        '4. **Rencana Alokasi FIFO** otomatis membagi pembayaran dari nota tertua lebih dulu.\n' +
        '5. Pilih metode pembayaran (isi referensi bila perlu), lalu simpan.'
    },
    {
      id: 'riwayat_filter',
      chip: 'Filter & Rekapan',
      keywords: ['riwayat', 'filter pengiriman', 'rekapan', 'geser hari', 'barang terjual', 'ekspor', 'excel', 'nota jpg', 'whatsapp', 'instant', 'offline', 'kirim sheet', 'harga toko', 'revisi', 'terapkan'],
      phrases: ['filter pengiriman', 'rekapan penjualan', 'barang terjual', 'nota jpg', 'salin wa', 'rekapan wa', 'kirim sheet', 'kunci ke harga toko', 'update terpilih', 'aksi rekapan'],
      answer:
        '**Cara Pakai Riwayat, Filter Pengiriman & Rekapan Penjualan:**\n' +
        '1. Buka menu **Riwayat & Laporan**. Gunakan preset periode (`Hari Ini`, `Bulan Ini`, dll.) atau tombol **`-1 Hari` / `+1 Hari`** untuk geser tanggal cepat, serta tombol **Revisi** (dengan badge jumlah) di toolbar.\n' +
        '2. Pilih salah satu dari 6 tampilan: `Normal`, `Ringkasan`, `Omset`, `Rincian Lengkap`, `Rekapan Penjualan`, dan `Barang Terjual`.\n' +
        '3. Di **Rekapan Penjualan** (ringkasan `Nota / Pelanggan` atau `Total Baris Item`), tersedia panel **AKSI REKAPAN**: **Terapkan** (teks invoice), **Kirim Sheet** (ke Google Sheets / Apps Script, ada opsi kirim ulang mode `no-cors` bila browser membatasi balasan), dan **Salin** (pilihan **Tabel (Excel / Sheets)** TSV atau **Teks WhatsApp**), serta tombol **Excel** (XLSX) dan **Bagikan Nota JPG**.\n' +
        '4. Di bar filter rekapan tersedia pencarian lokal, filter khusus pelanggan toko, urutan (`Terbaru`, `Terlama`, `Pelanggan A-Z`, `Barang A-Z`, `Subtotal Terbesar`), checkbox **Kunci ke harga_toko**, dan tombol **Update Terpilih** untuk memperbarui harga massal.\n' +
        '5. Di filter lanjutan, tersedia centang **Hanya Revisi Aktif** dan **Ada Sisa / Piutang**, pilihan **Jenis Pengiriman / Transaksi** (`Semua Pengiriman & Transaksi`, `INSTANT / SAMEDAY`, `REGULER / HEMAT / KARGO`, `Transaksi Langsung / Offline`), serta **Urutkan** (`Terbaru ke Terlama`, `Terlama ke Terbaru`, `Nominal Terbesar`). Tekan tombol **X** pada kotak pencarian untuk kembali ke data periode aktif.'
    },
    {
      id: 'smart_search',
      chip: null,
      keywords: ['smart search', 'pencarian cerdas', 'typo', 'salah ketik', 'cari ai', 'smart search ai', 'auto fallback', 'tidak ketemu', 'tidak ditemukan'],
      phrases: ['smart search', 'pencarian cerdas', 'cari dengan ai', 'salah ketik', 'auto fallback', 'tidak ketemu di riwayat'],
      answer:
        '**Cara Kerja Smart Search (Pencarian Cerdas 3 Lapis) di Riwayat:**\n' +
        '1. **Lapis 1 (Auto-Fallback):** saat pencarian tidak ketemu, filter otomatis melebar ke semua kategori, metode bayar, cabang, dan pengiriman → rentang tanggal → termasuk data `DIHAPUS`.\n' +
        '2. **Lapis 2 (Prediksi Typo & Cek Resi Pending):** memberi saran kata mirip dan parsial resi. Bila resi belum ada di Riwayat tetapi masih ada di **Resi Pending**, banner langsung memberitahukannya.\n' +
        '3. **Lapis 3 (Pencarian AI):** memakai Edge Function `smart-search-ai` (wajib **terhubung internet**) untuk menerjemahkan pertanyaan bebas menjadi filter terstruktur.\n' +
        '4. Gunakan tombol aksi pada banner hasil (memindahkan filter ke Bulan Ini, melihat semua data, atau memilih saran kata) serta tombol pakai/salin ID transaksi. Tekan tombol **X** di kotak pencarian untuk kembali ke data periode aktif.'
    },
    {
      id: 'kpi_nol',
      chip: null,
      keywords: ['rp 0', 'nol', 'pemasukan nol', 'sisa', 'tidak masuk kas', 'kas 0', 'kpi'],
      phrases: ['rp 0', 'kas nol', 'pemasukan 0', 'kenapa 0', 'kok 0'],
      answer:
        '**Kenapa KPI Pemasukan atau Nominal Kas Bisa Tampil `+Rp 0`?**\n' +
        '1. Kartu KPI `PEMASUKAN` hanya menjumlahkan **arus kas masuk/keluar nyata** (mengecualikan baris `DIHAPUS` dan `TRANSFER`/`PINDAH`).\n' +
        '2. Pada transaksi penjualan yang belum dibayar / masih berstatus **Sisa ...**, uang masuknya masih `0`, sehingga wajar tercatat `+Rp 0`.\n' +
        '3. Begitu pelanggan membayar atau dicicil lewat menu **Piutang**, pemasukan kas akan tercatat pada tanggal pembayaran tersebut.'
    },
    {
      id: 'operasional_refund',
      chip: null,
      keywords: ['operasional', 'biaya', 'beban', 'refund', 'pengembalian dana', 'pembelian', 'stok masuk'],
      phrases: ['input pembelian', 'biaya operasional', 'cara refund'],
      answer:
        '**Cara Mencatat Pembelian, Biaya Operasional & Refund:**\n' +
        '1. **Pembelian**: buka menu **Pembelian** untuk mencatat stok/alat masuk dan kas keluar.\n' +
        '2. **Biaya Operasional**: buka menu **Biaya / Operasional** untuk pengeluaran rutin.\n' +
        '3. **Refund**: tetap di menu **Biaya / Operasional**, alihkan ke mode **Refund**, lalu isi `ID Transaksi Asal (Opsional)`, `Nama Pelanggan`, `Nominal Refund (Rp)` (wajib), dan `Alasan Refund` (wajib), serta metode pembayaran.\n' +
        '4. **Refund** hanya mencatat arus kas keluar dan **tidak** otomatis mengembalikan stok (dan **bukan** cara untuk memperbaiki salah input qty/harga \u2014 untuk salah input gunakan **Mode Edit**). Bila barang kembali layak jual, stok disesuaikan manual oleh Administrator di menu **Kelola Stok** (HP: **Stok**).'
    },
    {
      id: 'utang_transfer',
      chip: null,
      keywords: ['utang', 'hutang', 'transfer', 'pindah dompet', 'cancel', 'dihapus', 'hapus lunak', 'pending', 'pesanan pending', 'pembatalan'],
      phrases: ['transfer dompet', 'antar dompet', 'bayar utang', 'daftar cancel', 'riwayat pembatalan', 'pesanan pending', 'transfer saldo'],
      answer:
        '**Akses Utang, Transfer Antar Dompet, Cancel & Pesanan Pending:**\n' +
        '1. Buka **Menu Lainnya** (ikon menu di navigasi bawah/sidebar).\n' +
        '2. Pilih **Utang** (**Daftar Utang**) untuk mengelola tagihan pembelian (filter status `belum_lunas` / `lunas` / `semua`, pencarian, urutan, bayar satuan, atau lunasi sekaligus).\n' +
        '3. Pilih **Transfer** (**Transfer Antar Dompet**) \u2014 butuh minimal 2 metode aktif dan dompet sumber tidak boleh sama dengan tujuan. Cek **Total Keluar dari Sumber (+ Admin)** lalu klik **Proses Transfer Saldo** (tidak dihitung sebagai omset; riwayat tampil di **Transfer Terbaru**).\n' +
        '4. Pilih **Cancel** (**Riwayat Pembatalan**) **khusus** untuk melihat transaksi berstatus `DIHAPUS` (berbeda dari **Resi Pending** berstatus `CANCELLED`), atau **Pending** (**Pesanan Pending**) untuk memantau pesanan tertunda (tersedia tombol bayar piutang dan tandai selesai). Penghapusan dilakukan Administrator lewat tombol **Hapus** di **Riwayat & Laporan**.'
    },
    {
      id: 'stok_kembali',
      chip: 'Batal, Revisi & Stok',
      keywords: ['hapus transaksi', 'stok kembali', 'pengembalian stok', 'retur', 'retur resi', 'kembali stok', 'batalkan transaksi', 'batal jual', 'hapus nota', 'stok balik', 'refund stok', 'restock', 'transfer saldo hapus', 'salah input', 'revisi', 'catatan revisi', 'mode edit', 'edit transaksi', 'salah dp', 'cancel', 'cancelled', 'beda cancel', 'void'],
      phrases: ['stok kembali', 'stok balik', 'hapus transaksi', 'retur resi', 'apakah stok kembali', 'hapus dari riwayat', 'batal transaksi', 'salah input', 'beda catatan revisi', 'mode edit', 'salah input dp', 'beda menu cancel', 'resi cancelled'],
      answer:
        '**Panduan Salah Input, Batal, Hapus, Retur Resi & Refund:**\n' +
        '1. **Pilih jalur yang tepat:** salah input item/qty/harga/diskon \u2192 **Mode Edit** (tombol **Edit** di detail transaksi, khusus Administrator); batal total non-resi \u2192 **Hapus** (`DIHAPUS`, khusus Administrator); resi pending batal \u2192 status `CANCELLED` di **Resi Pending**; paket e-commerce retur \u2192 alur backend **Retur Resi**; uang kembali tanpa retur resi \u2192 **Refund** (`PENGEMBALIAN_DANA`).\n' +
        '2. **Catatan Revisi vs Mode Edit:** **Catatan Revisi** di **Riwayat & Laporan** hanya menyimpan penanda (`catatan_revisi` / badge **Revisi**) dan **belum** mengubah qty, nominal, atau stok. Perubahan data dilakukan lewat **Mode Edit** (tombol **Edit** di detail **Riwayat & Laporan**, khusus Administrator, untuk **Penjualan** & **Pembelian** non-resi yang belum dicicil `Penerimaan Piutang` / `Pembayaran Utang`; tersedia tombol **Batal Edit**). Saat disimpan, waktu asli transaksi dipertahankan, stok lama dibalik lalu stok baru diterapkan, dan `piutang`/`utang` disinkronkan ulang secara atomik.\n' +
        '3. **Hapus dari Riwayat & Laporan (khusus Administrator):** tombol **Hapus** memanggil `hapus_transaksi` (alasan opsional), mengubah kategori menjadi `DIHAPUS`, menolkan kas, dan menyesuaikan stok/piutang/utang (`Penjualan` mengembalikan stok & menghapus piutang \u2014 hapus cicilan dulu bila pernah dicicil; `Pembelian` membatalkan stok & menghapus utang; `Penerimaan Piutang`/`Pembayaran Utang` memulihkan sisa; `TRANSFER SALDO` menghapus pasangan `-OUT` & `-IN`). Transaksi ber-resi (`resi_import_log`/`resi_return_log`) diblokir dari hapus langsung.\n' +
        '4. **Beda 3 arti Cancel:** menu **Cancel** = transaksi `DIHAPUS`; **Resi Pending `CANCELLED`** = antrean resi dibatalkan (bisa hapus lama & scan ulang di perangkat kasir, ditolak di HP **2 Perangkat**); **Retur Resi `CANCELLED`** = retur dibatalkan sehingga stok retur otomatis dibalik.\n' +
        '5. **Retur Resi vs Refund:** **Retur Resi** (alur backend/database, belum ada menu UI khusus di web) otomatis menambah stok hanya saat status `CONFIRMED`, tujuan `WAREHOUSE`, `condition` bukan `LOST`, dan `restocked_qty > 0` (dibalik otomatis bila `CANCELLED`/dihapus/`PARTNER_ADDRESS`/`restocked_qty` dikurangi). **Refund** di **Biaya / Operasional** hanya mencatat kas `KELUAR` tanpa menambah stok otomatis \u2014 stok disesuaikan manual oleh Administrator di **Kelola Stok** (HP: **Stok**).'
    },
    {
      id: 'admin_menu',
      chip: null,
      adminOnly: true,
      keywords: ['stok', 'pelanggan', 'pengaturan', 'logo', 'metode pembayaran', 'cascade', 'cabang', 'password admin', 'keyword tersembunyi'],
      phrases: ['kelola stok', 'kelola pelanggan', 'kelola toko', 'ganti logo', 'ganti password', 'metode pembayaran'],
      answer:
        '**Menu Khusus Administrator:**\n' +
        '1. Masuk lewat layar pilih identitas cabang (shortcut `Ctrl+M` di desktop **opsional** dan hanya aktif bila diaktifkan di pengaturan; tombol shortcut dapat disesuaikan).\n' +
        '2. **Kelola Stok** (HP: **Stok**): **Tambah Barang Baru**, **Edit Barang & Harga** multi-toko, dan **Cascade Update Kategori**.\n' +
        '3. **Kelola Pelanggan** (HP: **Pelanggan**): kelola data pelanggan, status Toko (memiliki batas kuota toko aktif & kode toko otomatis), dan **Edit Pelanggan (Cascade)** (memperbarui nama di `piutang` & `transaksi`).\n' +
        '4. **Pengaturan Sistem** (HP: **Atur**) punya 3 sub-tab:\n' +
        '   • **Kelola Toko / Cabang** (status aktif, Mode Pintas, Jenis Orderan, dan **Logo Toko / Nota (Auto WebP)** — upload gambar PNG/JPG/WebP otomatis dikonversi ke WebP dengan fallback PNG, default maks 256 px, atau URL/path manual; logo kustom dipakai pada **Nota JPG** & kartu cabang, sedangkan layar awal & sidebar saat ini dipaksa memakai `icon-512x512.png`).\n' +
        '   • **Metode Pembayaran & Dompet** (aktif/nonaktif, wajib referensi, dompet saldo).\n' +
        '   • **Pengaturan Global** (keyword tersembunyi non-admin & ganti password admin SHA-256). Catatan: saat ini filter keyword di **Riwayat & Laporan** mengecualikan Administrator saja; opsi izin per cabang belum diterapkan di filter Riwayat.'
    },
    {
      id: 'refresh_update',
      chip: null,
      keywords: ['update', 'refresh', 'cache', 'tidak berubah', 'versi baru', 'lama', 'pwa', 'belum tampil'],
      phrases: ['hard refresh', 'tidak berubah', 'versi terbaru', 'belum muncul'],
      answer:
        '**Cara Memuat Versi Terbaru Aplikasi (Setelah Deploy):**\n' +
        '1. Di **Desktop/Laptop**: tekan **`Ctrl + Shift + R`** (*hard refresh*).\n' +
        '2. Di **HP (PWA)**: tutup aplikasi sepenuhnya dari daftar aplikasi aktif, lalu buka kembali.\n' +
        '3. Pastikan koneksi internet aktif saat membuka ulang agar browser menarik file terbaru melewati cache.'
    },
    {
      id: 'asisten_ai_nav',
      chip: null,
      keywords: ['bantuan ai', 'geser', 'drag', 'pindah tombol', 'mikrofon', 'mic', 'suara', 'voice', 'tts', 'dengar', 'auto baca', 'tombol kembali', 'back', 'realtime', 'bersihkan chat'],
      phrases: ['geser tombol ai', 'tanya lewat suara', 'suara jawaban otomatis', 'dengarkan jawaban', 'hentikan suara', 'tombol kembali hp', 'bersihkan chat'],
      answer:
        '**Fitur Asisten Bantuan Ai, Navigasi HP & Sinkronisasi Realtime:**\n' +
        '1. **Geser Tombol:** tombol melayang **Bantuan Ai** dapat digeser bebas ke posisi nyaman; posisinya tersimpan otomatis di browser.\n' +
        '2. **Input Suara (Mikrofon):** tekan ikon mikrofon (**Tanya lewat suara (Bahasa Indonesia)**) di samping kotak pertanyaan (memakai dukungan suara browser).\n' +
        '3. **Suara Jawaban:** aktifkan toggle **Suara jawaban otomatis** di header panel, atau tekan **Dengarkan jawaban** / **Hentikan suara** pada tiap balasan (memakai *Speech Synthesis* browser). Tombol **Bersihkan chat** menghapus riwayat percakapan di layar.\n' +
        '4. **Offline & Realtime:** FAQ cepat tetap aktif tanpa internet (**Panduan Offline + AI Gemini**). Tombol **Kembali** di HP menutup modal/overlay paling atas lebih dulu sebelum konfirmasi keluar, dan mutasi `transaksi` menyegarkan saldo/data otomatis via **Supabase Realtime**.'
    }
  ];

  const _state = {
    isOpen: false,
    isSending: false,
    lastSendAt: 0,
    messages: [],
    panelReady: false
  };

  function _aiEsc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function _aiFormatText(raw) {
    let html = _aiEsc(raw || '');
    html = html.replace(/`([^`\n]+)`/g, '<code class="px-1 py-0.5 rounded bg-slate-100 text-slate-800 text-[11px] font-mono">$1</code>');
    html = html.replace(/\*\*([^*\n]+)\*\*/g, '<strong class="font-semibold text-slate-900">$1</strong>');
    html = html.replace(/\n/g, '<br>');
    return html;
  }

  function _aiNormalize(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function _aiGetContext() {
    let shop = null;
    try {
      if (typeof window.currentShop !== 'undefined' && window.currentShop) {
        shop = window.currentShop;
      } else if (typeof currentShop !== 'undefined' && currentShop) {
        shop = currentShop;
      }
    } catch (_) {}

    let isAdmin = false;
    try {
      if (shop && (shop.is_admin === true || String(shop.kode || '').toLowerCase() === 'administrator')) {
        isAdmin = true;
      } else if (typeof window.isAdmin === 'function') {
        isAdmin = Boolean(window.isAdmin());
      } else if (typeof isAdminMode !== 'undefined') {
        isAdmin = Boolean(isAdminMode);
      }
    } catch (_) {}

    let activeTab = '';
    try {
      const candidates = [
        ['piutang', 'section-piutang'],
        ['utang', 'section-utang'],
        ['riwayat', 'section-riwayat'],
        ['penjualan', 'section-penjualan'],
        ['pembelian', 'section-pembelian'],
        ['operasional', 'section-operasional'],
        ['stok', 'section-stok'],
        ['pelanggan', 'section-pelanggan'],
        ['pengaturan', 'section-pengaturan']
      ];
      for (const [label, id] of candidates) {
        const el = document.getElementById(id);
        if (el && el.offsetParent !== null) {
          activeTab = label;
          break;
        }
      }
      if (!activeTab && window._activeTab) activeTab = String(window._activeTab);
    } catch (_) {}

    return {
      role: isAdmin ? 'admin' : 'kasir',
      shop_name: String(shop?.nama || shop?.name || shop?.kode || '').trim().slice(0, 60),
      mode_pintas: Boolean(shop?.pakai_mode_pintas),
      active_tab: activeTab.slice(0, 40)
    };
  }

  function _aiMatchLocalFaq(question) {
    const q = _aiNormalize(question);
    if (!q) return null;
    const words = q.split(' ').filter(Boolean);

    let best = null;
    let bestScore = 0;
    for (const faq of LOCAL_FAQS) {
      let score = 0;
      for (const phrase of (faq.phrases || [])) {
        if (q.includes(phrase)) score += 3;
      }
      for (const kw of (faq.keywords || [])) {
        if (kw.includes(' ')) {
          if (q.includes(kw)) score += 2;
        } else if (words.includes(kw)) {
          score += 1;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        best = faq;
      }
    }
    return best ? { faq: best, score: bestScore } : null;
  }

  function _aiLoadHistory() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
        .slice(-MAX_HISTORY_SAVED);
    } catch (_) {
      return [];
    }
  }

  function _aiSaveHistory() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(_state.messages.slice(-MAX_HISTORY_SAVED)));
    } catch (_) {}
  }

  function _aiBuildHistoryForApi() {
    return _state.messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-6)
      .map((m) => ({ role: m.role, text: String(m.text || '').slice(0, 600) }));
  }

  function _aiInjectStyles() {
    if (document.getElementById('ai-help-style')) return;
    const style = document.createElement('style');
    style.id = 'ai-help-style';
    style.textContent = `
      @keyframes aiHelpPop {
        from { opacity: 0; transform: translateY(12px) scale(0.97); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      .ai-help-anim { animation: aiHelpPop 0.18s ease-out; }
      #ai-help-messages::-webkit-scrollbar { width: 5px; }
      #ai-help-messages::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 999px; }
      .ai-help-dot { display: inline-block; width: 6px; height: 6px; border-radius: 999px; background: #6366f1; animation: aiHelpBounce 1.1s infinite ease-in-out both; }
      .ai-help-dot:nth-child(2) { animation-delay: 0.15s; }
      .ai-help-dot:nth-child(3) { animation-delay: 0.3s; }
      @keyframes aiHelpBounce { 0%, 80%, 100% { transform: scale(0.5); opacity: 0.4; } 40% { transform: scale(1); opacity: 1; } }
      #ai-help-fab {
        box-sizing: border-box;
        height: 44px;
        min-width: 44px;
        padding: 0 8.5px;
        gap: 0;
        background: rgba(79, 70, 229, 0.14);
        border: 1.5px solid rgba(67, 56, 202, 0.45);
        color: #4338ca;
        backdrop-filter: blur(6px);
        -webkit-backdrop-filter: blur(6px);
        box-shadow: 0 4px 14px rgba(67, 56, 202, 0.16);
        opacity: 0.78;
        transition: background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease, padding 0.2s ease, gap 0.2s ease, opacity 0.2s ease, box-shadow 0.2s ease, transform 0.12s ease;
      }
      #ai-help-fab .ai-help-fab-icon {
        width: 24px;
        height: 24px;
        flex-shrink: 0;
        filter: drop-shadow(0 1px 1px rgba(255, 255, 255, 0.65));
      }
      #ai-help-fab .ai-help-fab-label {
        display: inline-block;
        max-width: 0;
        opacity: 0;
        overflow: hidden;
        white-space: nowrap;
        font-size: 12px;
        font-weight: 700;
        line-height: 1;
        transform: translateX(4px);
        transition: max-width 0.22s ease, opacity 0.18s ease, transform 0.2s ease;
      }
      @media (hover: hover) {
        #ai-help-fab:hover {
          background: #4f46e5;
          border-color: #4338ca;
          color: #ffffff;
          opacity: 1;
          padding: 0 16px 0 11px;
          gap: 7px;
          box-shadow: 0 10px 24px rgba(67, 56, 202, 0.34);
        }
        #ai-help-fab:hover .ai-help-fab-icon {
          filter: drop-shadow(0 1px 2px rgba(15, 23, 42, 0.22));
        }
        #ai-help-fab:hover .ai-help-fab-label {
          max-width: 110px;
          opacity: 1;
          transform: translateX(0);
        }
      }
      #ai-help-fab:focus-visible {
        background: #4f46e5;
        border-color: #4338ca;
        color: #ffffff;
        opacity: 1;
        padding: 0 16px 0 11px;
        gap: 7px;
        box-shadow: 0 10px 24px rgba(67, 56, 202, 0.34);
        outline: none;
      }
      #ai-help-fab:focus-visible .ai-help-fab-icon {
        filter: drop-shadow(0 1px 2px rgba(15, 23, 42, 0.22));
      }
      #ai-help-fab:focus-visible .ai-help-fab-label {
        max-width: 110px;
        opacity: 1;
        transform: translateX(0);
      }
      #ai-help-fab:active {
        transform: scale(0.95);
      }
      #ai-help-fab.hidden {
        display: none !important;
      }
      #ai-help-fab {
        touch-action: none;
        -webkit-user-select: none;
        user-select: none;
        -webkit-touch-callout: none;
        cursor: grab;
      }
      #ai-help-fab .ai-help-fab-icon,
      #ai-help-fab .ai-help-fab-label {
        pointer-events: none;
      }
      #ai-help-fab.ai-help-dragging {
        transition: none !important;
        cursor: grabbing !important;
        opacity: 0.96 !important;
        box-shadow: 0 14px 28px rgba(15, 23, 42, 0.28) !important;
        transform: scale(1.04) !important;
      }
      #ai-help-fab.ai-help-dragging .ai-help-fab-label {
        max-width: 0 !important;
        opacity: 0 !important;
      }
      @keyframes aiHelpMicPulse {
        0%, 100% { box-shadow: 0 0 0 0 rgba(225, 29, 72, 0.45); }
        50% { box-shadow: 0 0 0 6px rgba(225, 29, 72, 0); }
      }
      #ai-help-mic.ai-help-mic-listening {
        background: #e11d48 !important;
        border-color: #be123c !important;
        color: #ffffff !important;
        animation: aiHelpMicPulse 1.2s infinite ease-in-out;
      }
    `;
    document.head.appendChild(style);
  }

  function _aiBuildDom() {
    if (_state.panelReady) return;
    _aiInjectStyles();

    const fab = document.createElement('button');
    fab.type = 'button';
    fab.id = 'ai-help-fab';
    fab.setAttribute('aria-label', 'Bantuan Ai');
    fab.title = 'Klik untuk buka • Geser untuk memindahkan';
    fab.className = 'fixed bottom-20 right-4 lg:bottom-5 lg:right-5 z-[990] inline-flex items-center justify-center rounded-full cursor-grab select-none';
    fab.innerHTML =
      '<svg class="ai-help-fab-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M11 3.5l2.1 5.9 5.9 2.1-5.9 2.1-2.1 5.9-2.1-5.9-5.9-2.1 5.9-2.1L11 3.5z" fill="currentColor" fill-opacity="0.28"/>' +
      '<path d="M19 3.5v3.6M17.2 5.3h3.6" stroke-width="2.1"/>' +
      '</svg>' +
      '<span class="ai-help-fab-label">Bantuan Ai</span>';
    fab.addEventListener('click', (e) => {
      if (Date.now() < _fabSuppressClickUntil) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      fab.blur();
      window.toggleAiHelp();
    });

    const backdrop = document.createElement('div');
    backdrop.id = 'ai-help-backdrop';
    backdrop.className = 'hidden fixed inset-0 bg-slate-900/40 backdrop-blur-[1px] z-[998] lg:hidden';
    backdrop.addEventListener('click', () => window.closeAiHelp());

    const panel = document.createElement('div');
    panel.id = 'ai-help-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Asisten Panduan ' + ((window.TENANT_CONFIG && window.TENANT_CONFIG.namaAplikasi) || 'Kasir & Arus Kas'));
    panel.className = 'hidden fixed inset-x-0 bottom-0 h-[82dvh] lg:inset-x-auto lg:right-6 lg:bottom-6 lg:w-[390px] lg:h-[580px] z-[999] bg-white lg:rounded-2xl rounded-t-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden ai-help-anim';

    const chipButtonsHtml = LOCAL_FAQS
      .filter((f) => f.chip)
      .map((f) => `<button type="button" data-ai-chip="${_aiEsc(f.id)}" class="shrink-0 px-2.5 py-1 rounded-full bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[11px] font-semibold transition whitespace-nowrap">${_aiEsc(f.chip)}</button>`)
      .join('');

    panel.innerHTML =
      '<div class="flex items-center justify-between px-4 py-3 bg-indigo-600 text-white shrink-0">' +
      '  <div class="min-w-0">' +
      '    <div class="flex items-center gap-2">' +
      '      <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.8L20 10.7l-6.1 1.9L12 18.4l-1.9-5.8L4 10.7l6.1-1.9L12 3z"/></svg>' +
      '      <h3 class="text-sm font-bold truncate">Asisten ' + ((window.TENANT_CONFIG && window.TENANT_CONFIG.namaAplikasi) || 'Kasir & Arus Kas') + '</h3>' +
      '    </div>' +
      '    <p id="ai-help-role-badge" class="text-[11px] text-indigo-100 truncate mt-0.5">Panduan Offline + AI Gemini</p>' +
      '  </div>' +
      '  <div class="flex items-center gap-1 shrink-0">' +
      '    <button type="button" id="ai-help-voice-toggle" title="Suara jawaban otomatis: Mati" class="p-1.5 rounded-lg hover:bg-white/15 transition" aria-label="Aktifkan suara jawaban otomatis" aria-pressed="false">' +
      _SVG_VOL_OFF +
      '    </button>' +
      '    <button type="button" id="ai-help-clear" title="Bersihkan chat" class="p-1.5 rounded-lg hover:bg-white/15 transition" aria-label="Bersihkan riwayat chat">' +
      '      <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>' +
      '    </button>' +
      '    <button type="button" id="ai-help-close" title="Tutup" class="p-1.5 rounded-lg hover:bg-white/15 transition" aria-label="Tutup bantuan">' +
      '      <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
      '    </button>' +
      '  </div>' +
      '</div>' +
      '<div id="ai-help-chips" class="flex items-center gap-1.5 px-3 py-2 bg-slate-50 border-b border-slate-200 overflow-x-auto shrink-0">' +
      chipButtonsHtml +
      '</div>' +
      '<div id="ai-help-messages" class="flex-1 overflow-y-auto px-3.5 py-3 space-y-2.5 bg-slate-50/40 text-xs leading-relaxed"></div>' +
      '<div id="ai-help-status" class="hidden px-3.5 py-1.5 text-[11px] bg-amber-50 text-amber-800 border-t border-amber-200 shrink-0"></div>' +
      '<div class="p-2.5 bg-white border-t border-slate-200 shrink-0">' +
      '  <div class="flex items-end gap-1.5">' +
      '    <textarea id="ai-help-input" rows="1" maxlength="' + MAX_QUESTION_LEN + '" placeholder="Tanya cara pakai aplikasi..." class="flex-1 min-w-0 resize-none max-h-24 px-3 py-2 rounded-xl border border-slate-300 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 outline-none text-xs text-slate-800 bg-slate-50"></textarea>' +
      '    <button type="button" id="ai-help-mic" title="Tanya lewat suara (Bahasa Indonesia)" aria-label="Tanya lewat suara" aria-pressed="false" class="w-9 h-9 inline-flex items-center justify-center rounded-xl border border-slate-300 bg-slate-50 hover:bg-indigo-50 text-slate-600 hover:text-indigo-700 transition shrink-0">' +
      '      <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>' +
      '    </button>' +
      '    <button type="button" id="ai-help-send" class="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold transition shrink-0">Kirim</button>' +
      '  </div>' +
      '  <p class="text-[10px] text-slate-400 mt-1 px-0.5">Chip dijawab instan offline • Pertanyaan bebas dijawab AI Gemini.</p>' +
      '</div>';

    document.body.appendChild(fab);
    document.body.appendChild(backdrop);
    document.body.appendChild(panel);
    _aiBindFabDrag(fab);

    document.getElementById('ai-help-close').addEventListener('click', () => window.closeAiHelp());
    document.getElementById('ai-help-voice-toggle').addEventListener('click', () => {
      if (!_aiCanSpeak()) {
        _aiSetStatus('Browser ini belum mendukung suara jawaban (Speech Synthesis).');
        return;
      }
      _voiceState.autoSpeak = !_voiceState.autoSpeak;
      _aiSaveAutoSpeak(_voiceState.autoSpeak);
      _aiUpdateVoiceToggleBtn();
      if (!_voiceState.autoSpeak) {
        _aiStopSpeech();
        _aiSetStatus('Suara jawaban otomatis dimatikan.');
      } else {
        _aiPickIndonesianVoice();
        _aiSetStatus('Suara jawaban otomatis aktif.');
      }
    });
    document.getElementById('ai-help-clear').addEventListener('click', () => {
      _aiStopVoiceAll();
      _state.messages = [];
      _aiSaveHistory();
      _aiRenderMessages();
      _aiSetStatus('');
    });

    const inputEl = document.getElementById('ai-help-input');
    const micBtn = document.getElementById('ai-help-mic');
    const sendBtn = document.getElementById('ai-help-send');
    _aiUpdateVoiceToggleBtn();
    _aiUpdateMicBtn();

    inputEl.addEventListener('input', () => _aiResizeInput(inputEl));
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        _aiHandleSend();
      }
    });
    if (micBtn) micBtn.addEventListener('click', () => _aiToggleMic());
    sendBtn.addEventListener('click', () => _aiHandleSend());

    panel.querySelector('#ai-help-chips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ai-chip]');
      if (!btn) return;
      const id = btn.getAttribute('data-ai-chip');
      const faq = LOCAL_FAQS.find((f) => f.id === id);
      if (faq) _aiAnswerFromFaq(faq.chip, faq, false);
    });

    panel.querySelector('#ai-help-messages').addEventListener('click', (e) => {
      const speakBtn = e.target.closest('[data-ai-speak]');
      if (speakBtn) {
        const idx = Number(speakBtn.getAttribute('data-ai-speak'));
        if (Number.isInteger(idx) && idx >= 0) _aiSpeakMessage(idx, false);
        return;
      }
      const btn = e.target.closest('[data-ai-force]');
      if (!btn || _state.isSending) return;
      const q = btn.getAttribute('data-ai-force') || '';
      if (q) _aiSendQuestion(q, { forceAi: true });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && _state.isOpen) window.closeAiHelp();
    });

    _state.panelReady = true;
  }

  function _aiUpdateRoleBadge() {
    const badge = document.getElementById('ai-help-role-badge');
    if (!badge) return;
    const ctx = _aiGetContext();
    const roleLabel = ctx.role === 'admin' ? 'Administrator' : 'Kasir Cabang';
    const onlineLabel = navigator.onLine ? 'Online' : 'Offline';
    const shopPart = ctx.shop_name ? ` • ${ctx.shop_name}` : '';
    badge.textContent = `${roleLabel}${shopPart} • ${onlineLabel}`;
  }

  function _aiSetStatus(text) {
    const el = document.getElementById('ai-help-status');
    if (!el) return;
    if (!text) {
      el.textContent = '';
      el.classList.add('hidden');
      return;
    }
    el.textContent = text;
    el.classList.remove('hidden');
  }

  function _aiRenderMessages(showTyping = false) {
    const box = document.getElementById('ai-help-messages');
    if (!box) return;

    const parts = [];
    if (_state.messages.length === 0) {
      const ctx = _aiGetContext();
      parts.push(
        '<div class="bg-white border border-slate-200 rounded-2xl rounded-tl-sm p-3 text-slate-700 shadow-sm">' +
        '  <p class="font-bold text-slate-900 mb-1">Halo! Ada yang bisa dibantu?</p>' +
        '  <p>Pilih tombol cepat di atas untuk panduan instan <strong>offline</strong>, atau ketik pertanyaan bebas seputar <strong>' + ((window.TENANT_CONFIG && window.TENANT_CONFIG.namaAplikasi) || 'Kasir & Arus Kas') + '</strong>' +
        (ctx.role === 'admin' ? ' (termasuk menu Administrator).' : '.') +
        '  </p>' +
        '</div>'
      );
    }

    for (let msgIdx = 0; msgIdx < _state.messages.length; msgIdx++) {
      const m = _state.messages[msgIdx];
      if (m.role === 'user') {
        parts.push(
          '<div class="flex justify-end">' +
          '  <div class="max-w-[85%] px-3 py-2 rounded-2xl rounded-tr-sm bg-indigo-600 text-white shadow-sm">' +
          _aiFormatText(m.text) +
          '  </div>' +
          '</div>'
        );
      } else {
        const srcBadge = m.source === 'ai'
          ? '<span class="inline-block px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">AI Gemini</span>'
          : (m.source === 'fallback'
            ? '<span class="inline-block px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 text-[10px] font-semibold">Fallback Offline</span>'
            : '<span class="inline-block px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-semibold">Panduan Offline</span>');

        const askAiBtn = (m.source !== 'ai' && m.questionRef)
          ? `<button type="button" data-ai-force="${_aiEsc(m.questionRef)}" class="mt-2 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 hover:bg-indigo-50 text-indigo-700 text-[10px] font-semibold transition">Tanya AI lebih lanjut →</button>`
          : '';

        const isSpeakingThis = _voiceState.speakingIdx === msgIdx;
        const speakBtnHtml = _aiCanSpeak()
          ? `<button type="button" data-ai-speak="${msgIdx}" aria-pressed="${isSpeakingThis ? 'true' : 'false'}" title="${isSpeakingThis ? 'Hentikan suara' : 'Dengarkan jawaban'}" class="${isSpeakingThis ? 'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-indigo-600 text-white border border-indigo-600 text-[10px] font-semibold transition shrink-0' : 'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-slate-100 hover:bg-indigo-50 text-slate-600 hover:text-indigo-700 border border-slate-200 text-[10px] font-semibold transition shrink-0'}">${isSpeakingThis ? (_SVG_STOP_SM + '<span>Stop</span>') : (_SVG_SPEAK_SM + '<span>Dengar</span>')}</button>`
          : '';

        parts.push(
          '<div class="flex justify-start">' +
          '  <div class="max-w-[90%] px-3 py-2.5 rounded-2xl rounded-tl-sm bg-white border border-slate-200 text-slate-700 shadow-sm">' +
          '    <div class="flex items-center justify-between gap-2 mb-1.5"><div>' + srcBadge + '</div>' + speakBtnHtml + '</div>' +
          '    <div>' + _aiFormatText(m.text) + '</div>' +
          askAiBtn +
          '  </div>' +
          '</div>'
        );
      }
    }

    if (showTyping) {
      parts.push(
        '<div class="flex justify-start">' +
        '  <div class="px-3.5 py-2.5 rounded-2xl rounded-tl-sm bg-white border border-slate-200 shadow-sm inline-flex items-center gap-1">' +
        '    <span class="ai-help-dot"></span><span class="ai-help-dot"></span><span class="ai-help-dot"></span>' +
        '    <span class="text-[11px] text-slate-500 ml-1.5">Menyusun panduan...</span>' +
        '  </div>' +
        '</div>'
      );
    }

    box.innerHTML = parts.join('');
    box.scrollTop = box.scrollHeight;
  }

  function _aiPushMessage(msg) {
    if (msg && msg.role === 'user') {
      _aiStopSpeech();
    }
    _state.messages.push(msg);
    if (_state.messages.length > MAX_HISTORY_SAVED) {
      _state.messages = _state.messages.slice(-MAX_HISTORY_SAVED);
    }
    _aiSaveHistory();
    _aiRenderMessages(false);
    if (msg && msg.role === 'assistant' && _voiceState.autoSpeak && _state.isOpen) {
      _aiSpeakMessage(_state.messages.length - 1, true);
    }
  }

  function _aiFormatFaqAnswerForRole(faq, ctx) {
    if (faq.adminOnly && ctx.role !== 'admin') {
      return 'Catatan akses: pengelolaan menu ini khusus **Administrator** (tidak tampil pada akun Kasir Cabang), namun berikut cara kerjanya:\n\n' + faq.answer;
    }
    return faq.answer;
  }

  function _aiAnswerFromFaq(label, faq, isFallback) {
    const ctx = _aiGetContext();
    _aiPushMessage({ role: 'user', text: label });
    _aiPushMessage({
      role: 'assistant',
      text: _aiFormatFaqAnswerForRole(faq, ctx),
      source: isFallback ? 'fallback' : 'faq',
      questionRef: label
    });
  }

  async function _aiInvokeEdge(question, ctx, history) {
    const sb = window.supabaseClient || (typeof supabaseClient !== 'undefined' ? supabaseClient : null);
    if (!sb || !sb.functions || typeof sb.functions.invoke !== 'function') {
      throw new Error('Klien Supabase belum siap.');
    }

    let timer = null;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Koneksi ke AI melebihi batas waktu.')), REQUEST_TIMEOUT_MS);
    });

    try {
      const result = await Promise.race([
        sb.functions.invoke(EDGE_FN_NAME, {
          body: { question, context: ctx, history }
        }),
        timeoutPromise
      ]);
      clearTimeout(timer);

      const { data, error } = result || {};
      if (error) {
        const msg = (data && data.error) ? String(data.error) : (error.message || 'Gagal memanggil Edge Function ai-help.');
        throw new Error(msg);
      }
      if (!data || !data.ok || !data.reply) {
        throw new Error((data && data.error) ? String(data.error) : 'Jawaban AI kosong.');
      }
      return String(data.reply);
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  }

  async function _aiSendQuestion(rawText, options = {}) {
    const question = String(rawText || '').trim().slice(0, MAX_QUESTION_LEN);
    if (question.length < 2) return;
    if (_state.isSending) return;

    const now = Date.now();
    if (now - _state.lastSendAt < SEND_COOLDOWN_MS) {
      _aiSetStatus('Tunggu sebentar sebelum mengirim pertanyaan berikutnya.');
      return;
    }
    _state.lastSendAt = now;
    _aiSetStatus('');
    _aiUpdateRoleBadge();

    const ctx = _aiGetContext();
    const forceAi = Boolean(options.forceAi);
    const wordCount = _aiNormalize(question).split(' ').filter(Boolean).length;
    const match = _aiMatchLocalFaq(question);

    // 1. Jika tidak dipaksa ke AI dan cocok kuat dengan FAQ lokal (atau sedang offline), jawab instan
    if (!forceAi && match) {
      const isStrong = match.score >= 4 || (wordCount <= 4 && match.score >= 3);
      if (isStrong || !navigator.onLine) {
        _aiAnswerFromFaq(question, match.faq, !navigator.onLine && !isStrong);
        if (!navigator.onLine) _aiSetStatus('Perangkat offline — menampilkan panduan FAQ lokal.');
        return;
      }
    }

    // 2. Perangkat offline tanpa kecocokan FAQ
    if (!navigator.onLine) {
      _aiPushMessage({ role: 'user', text: question });
      _aiPushMessage({
        role: 'assistant',
        text: 'Perangkat sedang **offline** sehingga AI Gemini tidak dapat dihubungi. Silakan pilih salah satu **chip panduan cepat** di atas.',
        source: 'fallback',
        questionRef: question
      });
      _aiSetStatus('Mode offline aktif.');
      return;
    }

    // 3. Kirim ke Supabase Edge Function `ai-help`
    const historyForApi = _aiBuildHistoryForApi();
    if (!forceAi) {
      _aiPushMessage({ role: 'user', text: question });
    } else {
      _aiPushMessage({ role: 'user', text: `Tanya AI lebih detail: ${question}` });
    }

    const sendBtn = document.getElementById('ai-help-send');
    _state.isSending = true;
    if (sendBtn) sendBtn.disabled = true;
    _aiRenderMessages(true);

    try {
      const reply = await _aiInvokeEdge(question, ctx, historyForApi);
      _aiPushMessage({ role: 'assistant', text: reply, source: 'ai' });
    } catch (err) {
      const errMsg = String(err?.message || 'Layanan AI belum tersedia.');
      _aiSetStatus(`AI tidak dapat diakses (${errMsg}). Menggunakan panduan offline bila ada.`);
      if (match && match.score >= 1) {
        _aiPushMessage({
          role: 'assistant',
          text:
            `Maaf, asisten AI belum merespons (${errMsg}). Berikut panduan offline paling relevan:\n\n` +
            _aiFormatFaqAnswerForRole(match.faq, ctx),
          source: 'fallback',
          questionRef: question
        });
      } else {
        _aiPushMessage({
          role: 'assistant',
          text:
            `Maaf, asisten AI belum merespons saat ini (${errMsg}).\n` +
            'Silakan pilih **chip panduan cepat** di bagian atas atau coba lagi sebentar lagi.',
          source: 'fallback',
          questionRef: question
        });
      }
    } finally {
      _state.isSending = false;
      if (sendBtn) sendBtn.disabled = false;
    }
  }

  function _aiHandleSend() {
    _aiStopMic();
    const inputEl = document.getElementById('ai-help-input');
    if (!inputEl) return;
    const text = inputEl.value.trim();
    if (!text) return;
    inputEl.value = '';
    _aiResizeInput(inputEl);
    _aiSendQuestion(text, { forceAi: false });
  }

  window.openAiHelp = function (initialQuestion) {
    _aiBuildDom();
    _state.isOpen = true;
    _aiUpdateRoleBadge();
    _aiRenderMessages(false);
    document.getElementById('ai-help-panel').classList.remove('hidden');
    document.getElementById('ai-help-backdrop').classList.remove('hidden');
    document.getElementById('ai-help-fab').classList.add('hidden');
    if (initialQuestion && String(initialQuestion).trim()) {
      _aiSendQuestion(String(initialQuestion).trim(), { forceAi: false });
    } else {
      const inp = document.getElementById('ai-help-input');
      if (inp && window.innerWidth >= 1024) setTimeout(() => inp.focus(), 80);
    }
  };

  window.closeAiHelp = function () {
    if (!_state.panelReady) return;
    _aiStopVoiceAll();
    _state.isOpen = false;
    document.getElementById('ai-help-panel').classList.add('hidden');
    document.getElementById('ai-help-backdrop').classList.add('hidden');
    document.getElementById('ai-help-fab').classList.remove('hidden');
  };

  window.toggleAiHelp = function () {
    if (_state.isOpen) window.closeAiHelp();
    else window.openAiHelp();
  };

  function _aiInit() {
    _state.messages = _aiLoadHistory();
    _aiBuildDom();
    _aiInitVoices();
    window.addEventListener('online', _aiUpdateRoleBadge);
    window.addEventListener('offline', _aiUpdateRoleBadge);
    window.addEventListener('appConfigUpdated', _aiUpdateRoleBadge);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _aiInit);
  } else {
    _aiInit();
  }
})();