// ============================================================================
// REMOTE SCANNER 2 PERANGKAT (HP = Scanner -> Laptop = Kasir Otomatis)
// Menggunakan Supabase Realtime Broadcast + Presence (tanpa tabel SQL baru)
// ============================================================================
(function () {
  const LS_CODE = 'kasir_rs_pair_code';
  const LS_ROLE = 'kasir_rs_role';
  const LS_DEV  = 'kasir_rs_device_id';
  const SAME_CODE_COOLDOWN_MS = 3000;
  const SENT_RESEND_COOLDOWN_MS = 8000;
  const ACK_TIMEOUT_MS = 5000;

  const _rs = {
    code: '',
    role: '', // '' | 'receiver' | 'scanner'
    deviceId: '',
    channel: null,
    connected: false,
    presenceSynced: false,
    receiverCount: 0,
    scannerCount: 0,
    scanBusy: false,
    lastScanned: { code: '', at: 0 },
    sentMap: new Map(),
    pendingAcks: new Map(),
    queue: [],
    hpLogs: [],
    hpMode: '2d',
    hpScanner: null,
    hpStarting: false,
    hpPaused: false,
    wakeLock: null,
    audioCtx: null,
    modalsMounted: false,
    receiverBusyWatcher: null
  };

  function _rsClient() {
    return window.supabaseClient || (typeof supabaseClient !== 'undefined' ? supabaseClient : null);
  }

  function _rsEsc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function _rsNormCode(raw) {
    return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  function _rsNormPair(raw) {
    return String(raw || '').trim().replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
  }

  function _rsGenPairCode() {
    return String(Math.floor(100000 + Math.random() * 900000));
  }

  function _rsGetOrInitDeviceId() {
    let id = '';
    try { id = localStorage.getItem(LS_DEV) || ''; } catch (_) {}
    if (!id) {
      id = 'dev-' + Math.random().toString(36).slice(2, 10);
      try { localStorage.setItem(LS_DEV, id); } catch (_) {}
    }
    return id;
  }

  function _rsToast(type, msg, dur = 3000) {
    if (typeof window.toast === 'function') window.toast(type, msg, dur);
  }

  function _rsIcons(root) {
    if (typeof window.refreshIcons === 'function') {
      try { window.refreshIcons(root); } catch (_) {}
    } else if (window.lucide && typeof window.lucide.createIcons === 'function') {
      try { window.lucide.createIcons(); } catch (_) {}
    }
  }

  function _rsTimeStr(iso) {
    const d = iso ? new Date(iso) : new Date();
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  // --------------------------------------------------------------------------
  // Audio & Vibrate Feedback (khusus HP scanner)
  // --------------------------------------------------------------------------
  function _rsUnlockAudio() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!_rs.audioCtx) _rs.audioCtx = new AC();
      if (_rs.audioCtx.state === 'suspended') _rs.audioCtx.resume().catch(() => {});
    } catch (_) {}
  }

  function _rsTone(freq, startOffset, duration, type = 'sine', gainVal = 0.14) {
    try {
      if (!_rs.audioCtx) return;
      const now = _rs.audioCtx.currentTime + startOffset;
      const osc = _rs.audioCtx.createOscillator();
      const g = _rs.audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(gainVal, now + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(g);
      g.connect(_rs.audioCtx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    } catch (_) {}
  }

  function _rsFeedback(kind) {
    _rsUnlockAudio();
    if (kind === 'sent') {
      _rsTone(880, 0, 0.08, 'sine', 0.14);
      _rsTone(1320, 0.09, 0.11, 'sine', 0.16);
      try { navigator.vibrate && navigator.vibrate([50, 35, 60]); } catch (_) {}
    } else if (kind === 'rejected') {
      _rsTone(260, 0, 0.16, 'sawtooth', 0.12);
      _rsTone(185, 0.18, 0.22, 'sawtooth', 0.12);
      try { navigator.vibrate && navigator.vibrate([170, 60, 170]); } catch (_) {}
    } else {
      _rsTone(440, 0, 0.12, 'triangle', 0.13);
      try { navigator.vibrate && navigator.vibrate([100]); } catch (_) {}
    }
  }

  // --------------------------------------------------------------------------
  // Screen Wake Lock (agar layar HP tetap menyala saat scan)
  // --------------------------------------------------------------------------
  async function _rsAcquireWakeLock() {
    try {
      if ('wakeLock' in navigator && typeof navigator.wakeLock.request === 'function') {
        if (_rs.wakeLock) return;
        _rs.wakeLock = await navigator.wakeLock.request('screen');
        _rs.wakeLock.addEventListener('release', () => { _rs.wakeLock = null; });
      }
    } catch (_) {}
  }

  async function _rsReleaseWakeLock() {
    try {
      if (_rs.wakeLock) {
        await _rs.wakeLock.release();
        _rs.wakeLock = null;
      }
    } catch (_) {}
  }

  // --------------------------------------------------------------------------
  // Fallback Cek Duplikat di public.transaksi (sama persis dengan resi-pending)
  // --------------------------------------------------------------------------
  async function _rsCheckDupInTransaksi(resiCode, orderCode) {
    if (typeof _checkResiAlreadyInTransaksi === 'function') {
      return await _checkResiAlreadyInTransaksi(resiCode, orderCode || '');
    }
    const sb = _rsClient();
    if (!sb) return null;
    const keys = [_rsNormCode(resiCode), _rsNormCode(orderCode)].filter((k) => k && k.length >= 6);
    if (!keys.length) return null;
    for (const key of keys) {
      const { data, error } = await sb
        .from('transaksi')
        .select('id, kategori, keterangan, waktu')
        .ilike('keterangan', '%' + key + '%')
        .neq('kategori', 'DIHAPUS')
        .order('waktu', { ascending: false })
        .limit(5);
      if (!error && Array.isArray(data)) {
        const hit = data.find((r) => !/\[DIHAPUS/i.test(String(r.keterangan || '')));
        if (hit) return hit;
      }
    }
    return null;
  }

  // --------------------------------------------------------------------------
  // Validasi Resi Lengkap di HP (sebelum kirim ke laptop)
  // --------------------------------------------------------------------------
  async function _rsValidateResiOnPhone(rawCode) {
    const cleanCode = _rsNormCode(rawCode);
    if (!cleanCode || cleanCode.length < 5) {
      return { ok: false, kind: 'warning', reason: 'INVALID_CODE', title: 'Kode terlalu pendek', detail: String(rawCode || '-') };
    }
    const sb = _rsClient();
    if (!sb) {
      return { ok: false, kind: 'warning', reason: 'OFFLINE', title: 'Perangkat offline', detail: 'Koneksi Supabase tidak tersedia.' };
    }

    const [rpcRes, directDup] = await Promise.all([
      sb.rpc('lookup_pending_resi', { p_code: cleanCode }),
      _rsCheckDupInTransaksi(cleanCode, '')
    ]);

    if (directDup) {
      return {
        ok: false,
        kind: 'rejected',
        reason: 'ALREADY_IN_TRX',
        title: 'DITOLAK: Sudah Pernah Diinput',
        detail: cleanCode + ' • ' + directDup.id,
        trxId: directDup.id
      };
    }

    if (rpcRes.error) {
      return {
        ok: false,
        kind: 'warning',
        reason: 'RPC_ERROR',
        title: 'Gagal cek database',
        detail: rpcRes.error.message || 'Coba ulangi scan.'
      };
    }

    const data = rpcRes.data;
    if (!data || !data.found) {
      return {
        ok: true,
        is_manual: true,
        code: cleanCode,
        resi: {
          no_pesanan: '',
          no_resi: cleanCode,
          platform: 'MANUAL',
          shop_label: 'Manual (Belum di Pending)'
        }
      };
    }

    const resi = data.resi || {};
    if (resi.status === 'CANCELLED') {
      return {
        ok: false,
        kind: 'rejected',
        reason: 'CANCELLED',
        title: 'DITOLAK: RESI DIBATALKAN',
        detail: (resi.no_pesanan || cleanCode) + ' (CANCELLED)'
      };
    }

    if (!data.is_pending || ['SAVED', 'PARTIAL_RETURN', 'RETURNED'].includes(String(resi.status || '').toUpperCase()) || resi.transaksi_id) {
      return {
        ok: false,
        kind: 'rejected',
        reason: 'ALREADY_CONFIRMED',
        title: 'DITOLAK: Sudah Pernah Diinput',
        detail: (resi.no_resi || resi.no_pesanan || cleanCode) + ' • ' + (resi.transaksi_id || resi.status || 'SAVED'),
        trxId: resi.transaksi_id || ''
      };
    }

    const altResi = _rsNormCode(resi.no_resi || '');
    const altOrder = _rsNormCode(resi.no_pesanan || '');
    if ((altResi && altResi !== cleanCode) || (altOrder && altOrder !== cleanCode)) {
      const dup2 = await _rsCheckDupInTransaksi(altResi, altOrder);
      if (dup2) {
        return {
          ok: false,
          kind: 'rejected',
          reason: 'ALREADY_IN_TRX',
          title: 'DITOLAK: Sudah Pernah Diinput',
          detail: (resi.no_resi || resi.no_pesanan || cleanCode) + ' • ' + dup2.id,
          trxId: dup2.id
        };
      }
    }

    return {
      ok: true,
      code: cleanCode,
      resi
    };
  }

  // --------------------------------------------------------------------------
  // Supabase Realtime Channel (Broadcast + Presence)
  // --------------------------------------------------------------------------
  function _rsUpdatePresenceCounts() {
    if (!_rs.channel) {
      _rs.receiverCount = 0;
      _rs.scannerCount = 0;
      _rsSyncAllUI();
      return;
    }
    let rx = 0;
    let sc = 0;
    try {
      const st = _rs.channel.presenceState() || {};
      Object.keys(st).forEach((key) => {
        const metas = Array.isArray(st[key]) ? st[key] : [];
        if (metas.some((m) => m && m.role === 'receiver')) rx++;
        if (metas.some((m) => m && m.role === 'scanner')) sc++;
      });
    } catch (_) {}
    _rs.receiverCount = rx;
    _rs.scannerCount = sc;
    _rsSyncAllUI();
  }

  async function _rsDisconnectChannel(clearRoleStorage = false) {
    _rs.connected = false;
    _rs.presenceSynced = false;
    _rs.receiverCount = 0;
    _rs.scannerCount = 0;
    _rs.pendingAcks.forEach((p) => clearTimeout(p.timer));
    _rs.pendingAcks.clear();

    if (_rs.channel) {
      const old = _rs.channel;
      _rs.channel = null;
      try { await old.untrack(); } catch (_) {}
      try {
        const sb = _rsClient();
        if (sb && typeof sb.removeChannel === 'function') sb.removeChannel(old);
      } catch (_) {}
    }

    _rs.role = '';
    if (clearRoleStorage) {
      try { localStorage.removeItem(LS_ROLE); } catch (_) {}
    }
    _rsSyncAllUI();
  }

  async function _rsConnectChannel(role, pairCode) {
    const sb = _rsClient();
    if (!sb || typeof sb.channel !== 'function') {
      _rsToast('error', 'Supabase Realtime belum tersedia.');
      return false;
    }
    const cleanPair = _rsNormPair(pairCode);
    if (cleanPair.length < 4) {
      _rsToast('warning', 'Kode pairing minimal 4 karakter.');
      return false;
    }

    await _rsDisconnectChannel(false);
    _rs.code = cleanPair;
    _rs.role = role;
    try { localStorage.setItem(LS_CODE, cleanPair); } catch (_) {}
    if (role === 'receiver') {
      try { localStorage.setItem(LS_ROLE, role === 'scanner' ? 'scanner' : 'receiver'); } catch (_) {}
    }

    const chName = 'kasir-remote-scan-' + cleanPair;
    const ch = sb.channel(chName, {
      config: {
        broadcast: { self: false, ack: true },
        presence: { key: _rs.deviceId }
      }
    });

    ch.on('presence', { event: 'sync' }, () => {
      _rs.presenceSynced = true;
      _rsUpdatePresenceCounts();
    });
    ch.on('presence', { event: 'join' }, () => _rsUpdatePresenceCounts());
    ch.on('presence', { event: 'leave' }, () => _rsUpdatePresenceCounts());

    if (role === 'receiver') {
      ch.on('broadcast', { event: 'resi_scan' }, (msg) => {
        _rsHandleIncomingScanOnLaptop(msg && msg.payload ? msg.payload : msg);
      });
    } else if (role === 'scanner') {
      ch.on('broadcast', { event: 'resi_ack' }, (msg) => {
        _rsHandleAckOnPhone(msg && msg.payload ? msg.payload : msg);
      });
    }

    _rs.channel = ch;

    return await new Promise((resolve) => {
      let settled = false;
      const done = (ok) => {
        if (!settled) {
          settled = true;
          resolve(ok);
        }
      };
      const timeout = setTimeout(() => {
        if (!_rs.connected) _rsSyncAllUI();
        done(false);
      }, 8000);

      ch.subscribe(async (status) => {
        if (ch !== _rs.channel) return;
        if (status === 'SUBSCRIBED') {
          _rs.connected = true;
          try {
            const label = (typeof currentShop !== 'undefined' && currentShop) ? String(currentShop) : (role === 'receiver' ? 'Laptop' : 'HP');
            await ch.track({
              role,
              label,
              device_id: _rs.deviceId,
              joined_at: new Date().toISOString()
            });
          } catch (_) {}
          _rsUpdatePresenceCounts();
          clearTimeout(timeout);
          done(true);
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          _rs.connected = false;
          _rsSyncAllUI();
          clearTimeout(timeout);
          done(false);
        }
      });
    });
  }

  // --------------------------------------------------------------------------
  // Laptop Receiver Logic & Antrean Scan Masuk
  // --------------------------------------------------------------------------
  function _rsIsLaptopBusy() {
    const confirmModal = document.getElementById('modal-resi-confirm');
    const confirmOpen = Boolean(confirmModal && !confirmModal.classList.contains('hidden'));
    const swalOpen = Boolean(window.Swal && typeof window.Swal.isVisible === 'function' && window.Swal.isVisible());
    const scanBusy = Boolean(typeof _resiState !== 'undefined' && _resiState && _resiState.scanBusy);
    const hasActiveLinked = Boolean(window._activePendingResi && (window._activePendingResi.id || window._activePendingResi.is_manual || window._activePendingResi.no_resi || window._activePendingResi.no_pesanan));
    return confirmOpen || swalOpen || scanBusy || hasActiveLinked;
  }

  async function _rsSendAck(payload) {
    if (!_rs.channel || !_rs.connected) return;
    try {
      await _rs.channel.send({
        type: 'broadcast',
        event: 'resi_ack',
        payload
      });
    } catch (_) {}
  }

  function _rsMatchesActiveOrQueue(code, noPesanan, noResi) {
    const targets = [_rsNormCode(code), _rsNormCode(noPesanan), _rsNormCode(noResi)].filter(Boolean);
    const active = window._activePendingResi;
    if (active) {
      const aKeys = [_rsNormCode(active.no_pesanan), _rsNormCode(active.no_resi)].filter(Boolean);
      if (targets.some((t) => aKeys.includes(t))) return 'active';
    }
    const inQ = _rs.queue.some((q) => {
      const qKeys = [_rsNormCode(q.code), _rsNormCode(q.no_pesanan), _rsNormCode(q.no_resi)].filter(Boolean);
      return targets.some((t) => qKeys.includes(t));
    });
    return inQ ? 'queued' : '';
  }

  async function _rsOpenOnLaptop(code) {
    if (typeof window.changeTab === 'function' && !document.getElementById('resi-scan-input')) {
      window.changeTab('penjualan');
      await new Promise((r) => setTimeout(r, 180));
    }
    const scanEl = document.getElementById('resi-scan-input');
    if (scanEl) scanEl.value = code;
    if (typeof window.lookupAndPromptResi === 'function') {
      return await window.lookupAndPromptResi(code);
    }
    _rsToast('warning', 'Modul lookup resi belum siap untuk: ' + code);
    return false;
  }

  async function _rsHandleIncomingScanOnLaptop(p) {
    if (!p || !p.code) return;
    const msgId = String(p.msg_id || '');
    const code = _rsNormCode(p.code);
    const noPesanan = String(p.no_pesanan || '');
    const noResi = String(p.no_resi || '');

    const dupWhere = _rsMatchesActiveOrQueue(code, noPesanan, noResi);
    if (dupWhere === 'active') {
      await _rsSendAck({ msg_id: msgId, code, status: 'rejected_active', message: 'Resi sedang aktif di form laptop.' });
      _rsToast('info', 'Resi ' + code + ' sedang aktif di laptop.', 2600);
      return;
    }
    if (dupWhere === 'queued') {
      await _rsSendAck({ msg_id: msgId, code, status: 'rejected_queued', message: 'Resi sudah ada di antrean laptop.' });
      return;
    }

    const isManualResi = Boolean(p.is_manual);
    if (_rsIsLaptopBusy()) {
      _rs.queue.push({
        msg_id: msgId,
        code,
        no_pesanan: noPesanan,
        no_resi: noResi,
        shop_label: String(p.shop_label || p.platform || ''),
        is_manual: isManualResi,
        received_at: new Date().toISOString()
      });
      _rsRenderQueuePill();
      await _rsSendAck({
        msg_id: msgId,
        code,
        is_manual: isManualResi,
        status: 'queued',
        position: _rs.queue.length,
        message: (isManualResi ? 'Manual masuk antrean laptop (#' : 'Masuk antrean laptop (#') + _rs.queue.length + ').'
      });
      _rsToast('info', (isManualResi ? 'Scan resi manual HP masuk antrean (#' : 'Scan HP masuk antrean (#') + _rs.queue.length + '): ' + (noResi || noPesanan || code), 3200);
      return;
    }

    await _rsSendAck({
      msg_id: msgId,
      code,
      is_manual: isManualResi,
      status: 'opened',
      message: isManualResi ? 'Dibuka di laptop (Manual / Belum di Pending).' : 'Langsung dibuka di laptop.'
    });
    _rsToast(isManualResi ? 'warning' : 'success', (isManualResi ? 'Scan resi manual dari HP: ' : 'Scan diterima dari HP: ') + (noResi || noPesanan || code), 2500);
    const opened = await _rsOpenOnLaptop(code);
    if (!opened) {
      await _rsSendAck({
        msg_id: msgId,
        code,
        is_manual: isManualResi,
        status: 'cancelled_laptop',
        message: 'Dibatalkan atau tidak dipasang di laptop.'
      });
    }
  }

  async function processNextQueuedRemoteScan() {
    if (!_rs.queue.length) return;
    if (_rsIsLaptopBusy()) {
      _rsToast('warning', 'Selesaikan atau tutup transaksi resi yang sedang aktif dulu.');
      return;
    }
    const item = _rs.queue.shift();
    _rsRenderQueuePill();
    await _rsOpenOnLaptop(item.code);
  }

  function clearRemoteScanQueue() {
    _rs.queue = [];
    _rsRenderQueuePill();
    _rsToast('info', 'Antrean scan HP dibersihkan.');
  }

  // --------------------------------------------------------------------------
  // HP Scanner Logic (Validasi DB -> Kirim ke Laptop)
  // --------------------------------------------------------------------------
  function _rsPushHpLog(entry) {
    _rs.hpLogs.unshift({
      msg_id: entry.msg_id || ('log-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6)),
      code: entry.code || '-',
      status: entry.status || 'info', // 'sent' | 'opened' | 'queued' | 'rejected' | 'warning'
      title: entry.title || '',
      detail: entry.detail || '',
      time: _rsTimeStr()
    });
    if (_rs.hpLogs.length > 25) _rs.hpLogs.length = 25;
    _rsRenderHpLogs();
  }

  function _rsHandleAckOnPhone(ack) {
    if (!ack || !ack.msg_id) return;
    const pending = _rs.pendingAcks.get(ack.msg_id);
    if (pending) {
      clearTimeout(pending.timer);
      _rs.pendingAcks.delete(ack.msg_id);
    }
    const logItem = _rs.hpLogs.find((x) => x.msg_id === ack.msg_id);
    if (ack.status === 'opened') {
      if (ack.is_manual) {
        if (logItem) { logItem.status = 'warning'; logItem.title = 'Manual \u2022 Dibuka di laptop'; }
        _rsSetHpBanner('warn', 'Dibuka di Laptop (Manual)', ack.code);
      } else {
        if (logItem) { logItem.status = 'opened'; logItem.title = 'Dibuka di laptop'; }
        _rsSetHpBanner('ok', 'Dibuka di Laptop', ack.code);
      }
    } else if (ack.status === 'queued') {
      if (ack.is_manual) {
        if (logItem) { logItem.status = 'warning'; logItem.title = 'Manual \u2022 Antrean laptop #' + (ack.position || '?'); }
        _rsSetHpBanner('warn', 'Manual Masuk Antrean Laptop #' + (ack.position || '?'), ack.code);
      } else {
        if (logItem) { logItem.status = 'queued'; logItem.title = 'Antrean laptop #' + (ack.position || '?'); }
        _rsSetHpBanner('ok', 'Masuk Antrean Laptop #' + (ack.position || '?'), ack.code);
      }
    } else if (ack.status === 'cancelled_laptop') {
      if (logItem) { logItem.status = 'warning'; logItem.title = ack.message || 'Dibatalkan / tidak dipasang di laptop'; }
      _rsSetHpBanner('warn', ack.message || 'Tidak Dipasang di Laptop', ack.code);
    } else if (String(ack.status || '').startsWith('rejected')) {
      if (logItem) { logItem.status = 'rejected'; logItem.title = ack.message || 'Ditolak laptop'; }
      _rsFeedback('rejected');
      _rsSetHpBanner('err', ack.message || 'Ditolak Laptop', ack.code);
    }
    _rsRenderHpLogs();
  }

  function _rsSetHpBanner(tone, title, sub) {
    const el = document.getElementById('rs-hp-status-banner');
    if (!el) return;
    const cls = tone === 'ok'
      ? 'bg-emerald-600/95 border-emerald-400 text-white'
      : tone === 'err'
        ? 'bg-rose-600/95 border-rose-400 text-white'
        : tone === 'warn'
          ? 'bg-amber-500/95 border-amber-300 text-slate-950'
          : 'bg-slate-800/90 border-slate-600 text-white';
    el.className = 'rounded-2xl border px-3.5 py-2.5 transition-all ' + cls;
    el.innerHTML =
      '<p class="text-xs sm:text-sm font-black leading-tight">' + _rsEsc(title) + '</p>' +
      (sub ? '<p class="text-[11px] font-mono opacity-95 mt-0.5 break-all">' + _rsEsc(sub) + '</p>' : '');
  }

  async function _rsProcessPhoneScan(rawCode, isManual = false) {
    const cleanCode = _rsNormCode(rawCode);
    if (!cleanCode) return;

    const now = Date.now();
    if (!isManual && _rs.lastScanned.code === cleanCode && (now - _rs.lastScanned.at) < SAME_CODE_COOLDOWN_MS) {
      return;
    }
    if (_rs.scanBusy) return;

    _rs.scanBusy = true;
    _rs.lastScanned = { code: cleanCode, at: now };
    _rsSetHpBanner('info', 'Memeriksa resi di database...', cleanCode);

    try {
      const check = await _rsValidateResiOnPhone(cleanCode);
      if (!check.ok) {
        _rsFeedback(check.kind === 'rejected' ? 'rejected' : 'warning');
        _rsSetHpBanner(check.kind === 'rejected' ? 'err' : 'warn', check.title, check.detail);
        _rsPushHpLog({
          code: cleanCode,
          status: check.kind === 'rejected' ? 'rejected' : 'warning',
          title: check.title,
          detail: check.detail
        });
        return;
      }

      const resi = check.resi || {};
      const dedupeKey = _rsNormCode(resi.no_resi || resi.no_pesanan || cleanCode);
      const lastSentAt = _rs.sentMap.get(dedupeKey) || 0;
      if (!isManual && lastSentAt && (Date.now() - lastSentAt) < SENT_RESEND_COOLDOWN_MS) {
        _rsFeedback('warning');
        _rsSetHpBanner('warn', 'Baru Saja Dikirim ke Laptop', resi.no_resi || resi.no_pesanan || cleanCode);
        return;
      }

      if (!_rs.connected || !_rs.channel) {
        _rsFeedback('warning');
        _rsSetHpBanner('warn', 'Koneksi Realtime Putus', 'Cek internet lalu tekan Hubungkan Ulang.');
        _rsPushHpLog({ code: cleanCode, status: 'warning', title: 'Belum terkirim (offline)', detail: 'Channel Realtime belum aktif.' });
        return;
      }

      if (_rs.receiverCount <= 0) {
        _rsFeedback('rejected');
        _rsSetHpBanner('err', 'Laptop Belum Terhubung!', 'Aktifkan "Terima di Laptop" dengan kode ' + _rs.code);
        _rsPushHpLog({ code: cleanCode, status: 'warning', title: 'Tidak dikirim (laptop offline)', detail: 'Kode room: ' + _rs.code });
        return;
      }

      const isManualResi = Boolean(check.is_manual);
      const msgId = 'scan-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
      const payload = {
        msg_id: msgId,
        code: cleanCode,
        no_pesanan: resi.no_pesanan || '',
        no_resi: resi.no_resi || '',
        shop_label: resi.shop_label || '',
        platform: resi.platform || '',
        is_manual: isManualResi,
        sent_at: new Date().toISOString()
      };

      const sendStatus = await _rs.channel.send({
        type: 'broadcast',
        event: 'resi_scan',
        payload
      });

      if (sendStatus !== 'ok') {
        _rsFeedback('warning');
        _rsSetHpBanner('warn', 'Gagal Mengirim ke Laptop', 'Status: ' + String(sendStatus));
        _rsPushHpLog({ msg_id: msgId, code: cleanCode, status: 'warning', title: 'Gagal kirim (' + sendStatus + ')', detail: '' });
        return;
      }

      _rs.sentMap.set(dedupeKey, Date.now());
      _rsFeedback(isManualResi ? 'warning' : 'sent');
      const disp = (resi.no_resi ? resi.no_resi + ' / ' : '') + (resi.no_pesanan || cleanCode);
      if (isManualResi) {
        _rsSetHpBanner('warn', 'Terkirim ke Laptop (Manual / Belum di Pending)', disp);
        _rsPushHpLog({ msg_id: msgId, code: resi.no_resi || resi.no_pesanan || cleanCode, status: 'warning', title: 'Manual \u2022 Terkirim (menunggu konfirmasi laptop)', detail: 'Belum di pending' });
      } else {
        _rsSetHpBanner('ok', 'Terkirim ke Laptop', disp);
        _rsPushHpLog({ msg_id: msgId, code: resi.no_resi || resi.no_pesanan || cleanCode, status: 'sent', title: 'Terkirim (menunggu konfirmasi laptop)', detail: resi.shop_label || resi.platform || '' });
      }

      const timer = setTimeout(() => {
        _rs.pendingAcks.delete(msgId);
        const lg = _rs.hpLogs.find((x) => x.msg_id === msgId && (x.status === 'sent' || (isManualResi && x.title === 'Manual \u2022 Terkirim (menunggu konfirmasi laptop)')));
        if (lg) {
          lg.title = isManualResi ? 'Manual \u2022 Terkirim (cek layar laptop)' : 'Terkirim (cek layar laptop)';
          _rsRenderHpLogs();
        }
      }, ACK_TIMEOUT_MS);
      _rs.pendingAcks.set(msgId, { timer });
    } catch (err) {
      console.error('[remote-scanner] HP scan error:', err);
      _rsFeedback('warning');
      _rsSetHpBanner('warn', 'Error Saat Memeriksa Resi', err && err.message ? err.message : 'Gagal');
    } finally {
      _rs.scanBusy = false;
    }
  }

  function _rsGetFormats(mode) {
    const cfg = (typeof window.getSetting === 'function') ? window.getSetting('scanner_config', {}) : {};
    if (typeof _getFormatsForMode === 'function') {
      try {
        const res = _getFormatsForMode(mode, cfg);
        if (res && Array.isArray(res.values) && res.values.length) return res.values;
      } catch (_) {}
    }
    const F = window.Html5QrcodeSupportedFormats;
    if (!F) return [];
    if (mode === '1d') {
      return [F.CODE_128, F.CODE_39, F.EAN_13, F.EAN_8, F.ITF, F.CODABAR].filter((v) => v !== undefined);
    }
    return [F.QR_CODE, F.DATA_MATRIX, F.PDF_417, F.AZTEC].filter((v) => v !== undefined);
  }

  async function _rsStopHpCamera() {
    if (_rs.hpScanner) {
      const inst = _rs.hpScanner;
      _rs.hpScanner = null;
      try { if (inst.isScanning) await inst.stop(); } catch (_) {}
      try { await inst.clear(); } catch (_) {}
    }
    try {
      const reader = document.getElementById('rs-hp-reader');
      const video = reader ? reader.querySelector('video') : null;
      if (video && video.srcObject && typeof video.srcObject.getTracks === 'function') {
        video.srcObject.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
        video.srcObject = null;
      }
    } catch (_) {}
  }

  function _rsSetHpCameraView(paused, descText) {
    _rs.hpPaused = Boolean(paused);
    const readerEl = document.getElementById('rs-hp-reader');
    const panelEl = document.getElementById('rs-hp-paused-panel');
    const descEl = document.getElementById('rs-hp-paused-desc');
    if (readerEl) readerEl.classList.toggle('hidden', _rs.hpPaused);
    if (panelEl) {
      panelEl.classList.toggle('hidden', !_rs.hpPaused);
      panelEl.style.display = _rs.hpPaused ? 'flex' : 'none';
      if (_rs.hpPaused) _rsIcons(panelEl);
    }
    if (descEl && descText) descEl.textContent = String(descText);
  }

  async function _rsPauseHpCamera(descText) {
    _rsSetHpCameraView(true, descText || 'Kamera dimatikan otomatis setelah 1 resi dipindai.');
    await _rsStopHpCamera();
    await _rsReleaseWakeLock();
  }

  async function _rsStartHpCamera(modeOverride) {
    if (_rs.hpStarting) return;
    if (typeof window.Html5Qrcode === 'undefined') {
      _rsSetHpBanner('err', 'Library Scanner Tidak Tersedia', 'Muat ulang aplikasi.');
      return;
    }
    const cfg = (typeof window.getSetting === 'function') ? window.getSetting('scanner_config', {}) : {};
    const savedMode = (typeof _getSavedScannerMode === 'function') ? _getSavedScannerMode(cfg) : '2d';
    const nextMode = (modeOverride === '1d' || modeOverride === '2d') ? modeOverride : (_rs.hpMode || savedMode || '2d');
    _rs.hpMode = nextMode;
    if (typeof _saveScannerMode === 'function') {
      try { _saveScannerMode(nextMode); } catch (_) {}
    }
    _rsSyncModeButtons();

    _rsSetHpCameraView(false);
    _rs.hpStarting = true;
    try {
      await _rsStopHpCamera();
      const formats = _rsGetFormats(nextMode);
      const initCfg = formats.length ? { formatsToSupport: formats, verbose: false } : { verbose: false };
      _rs.hpScanner = new window.Html5Qrcode('rs-hp-reader', initCfg);

      const fps = nextMode === '1d' ? Number(cfg.fps_1d || cfg.fps || 15) : Number(cfg.fps || 12);
      const aspectRatio = nextMode === '1d' ? Number(cfg.aspect_ratio_1d || 1.5) : Number(cfg.aspect_ratio || 1.0);
      const facingMode = String(cfg.facing_mode || 'environment');

      await _rs.hpScanner.start(
        { facingMode },
        {
          fps,
          aspectRatio,
          qrbox: (vw, vh) => {
            const w = Math.max(120, Number(vw || 300));
            const h = Math.max(100, Number(vh || 300));
            if (nextMode === '1d') {
              return { width: Math.min(w - 20, Math.round(w * 0.88)), height: Math.min(h - 20, Math.max(92, Math.round(h * 0.4))) };
            }
            const side = Math.min(w, h) - 24;
            return { width: Math.min(260, Math.max(160, Math.round(side * 0.72))), height: Math.min(260, Math.max(160, Math.round(side * 0.72))) };
          }
        },
        async (decodedText) => {
          if (_rs.hpPaused || _rs.scanBusy) return;
          const cleanCode = _rsNormCode(decodedText);
          if (!cleanCode) return;
          await _rsPauseHpCamera('Scan selesai (' + cleanCode + '). Kamera dimatikan untuk hemat baterai.');
          await _rsProcessPhoneScan(cleanCode, false);
        },
        () => {}
      );
      _rsAcquireWakeLock();
      _rsSetHpBanner('info', 'Siap Scan (' + (nextMode === '1d' ? 'Barcode 1D' : 'QR / 2D') + ')', 'Arahkan kamera ke resi paket.');
    } catch (err) {
      await _rsStopHpCamera();
      const msg = /permission|notallowed/i.test(String(err))
        ? 'Izin kamera ditolak. Aktifkan izin kamera browser.'
        : 'Kamera gagal dibuka. Gunakan input manual di bawah.';
      _rsSetHpCameraView(true, msg);
      _rsSetHpBanner('err', 'Kamera Gagal Aktif', msg);
    } finally {
      _rs.hpStarting = false;
    }
  }

  function _rsSyncModeButtons() {
    const b1 = document.getElementById('rs-btn-mode-1d');
    const b2 = document.getElementById('rs-btn-mode-2d');
    if (b1 && b2) {
      b1.className = 'flex-1 py-2 rounded-xl text-xs font-black transition-all ' + (_rs.hpMode === '1d' ? 'bg-cyan-500 text-slate-950' : 'bg-slate-800 text-slate-300 border border-slate-700');
      b2.className = 'flex-1 py-2 rounded-xl text-xs font-black transition-all ' + (_rs.hpMode === '2d' ? 'bg-cyan-500 text-slate-950' : 'bg-slate-800 text-slate-300 border border-slate-700');
    }
  }

  function _rsRenderHpLogs() {
    const wrap = document.getElementById('rs-hp-log-list');
    if (!wrap) return;
    if (!_rs.hpLogs.length) {
      wrap.innerHTML = '<p class="text-[11px] text-slate-400 text-center py-3">Belum ada hasil scan pada sesi ini.</p>';
      return;
    }
    wrap.innerHTML = _rs.hpLogs.map((l) => {
      const dotCls = (l.status === 'opened' || l.status === 'queued' || l.status === 'sent')
        ? 'bg-emerald-400'
        : l.status === 'rejected'
          ? 'bg-rose-500'
          : 'bg-amber-400';
      const txtCls = l.status === 'rejected' ? 'text-rose-300' : (l.status === 'warning' ? 'text-amber-300' : 'text-emerald-300');
      return [
        '<div class="flex items-start gap-2 px-2.5 py-2 rounded-xl bg-slate-800/80 border border-slate-700/80">',
        '  <span class="w-2 h-2 rounded-full ' + dotCls + ' mt-1.5 shrink-0"></span>',
        '  <div class="min-w-0 flex-1">',
        '    <div class="flex items-center justify-between gap-2">',
        '      <span class="text-[11px] font-mono font-bold text-white truncate">' + _rsEsc(l.code) + '</span>',
        '      <span class="text-[10px] text-slate-400 shrink-0">' + _rsEsc(l.time) + '</span>',
        '    </div>',
        '    <p class="text-[10px] font-bold ' + txtCls + ' leading-snug">' + _rsEsc(l.title) + (l.detail ? ' <span class="text-slate-400 font-normal">• ' + _rsEsc(l.detail) + '</span>' : '') + '</p>',
        '  </div>',
        '</div>'
      ].join('');
    }).join('');
  }

  // --------------------------------------------------------------------------
  // UI Modals & Queue Pill
  // --------------------------------------------------------------------------
  function _rsEnsureMounted() {
    if (_rs.modalsMounted || !document.body) return;
    _rs.modalsMounted = true;

    if (!document.getElementById('modal-rs-hub')) {
      const hub = document.createElement('div');
      hub.id = 'modal-rs-hub';
      hub.className = 'fixed inset-0 z-[1060] hidden flex items-center justify-center p-3 sm:p-4';
      hub.innerHTML = [
        '<div class="absolute inset-0 bg-slate-900/70 backdrop-blur-sm" onclick="closeRemoteScannerModal()"></div>',
        '<div class="relative bg-white rounded-2xl w-full max-w-md shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">',
        '  <div class="p-4 border-b bg-slate-50 flex items-center justify-between gap-2">',
        '    <div class="min-w-0">',
        '      <h3 class="text-base font-black text-slate-800 flex items-center gap-2">',
        '        <i data-lucide="smartphone" class="w-5 h-5 text-cyan-600 shrink-0"></i>',
        '        <span>Mode 2 Perangkat</span>',
        '      </h3>',
        '      <p class="text-[11px] text-slate-500">HP hanya scan, hasil otomatis masuk ke laptop.</p>',
        '    </div>',
        '    <button type="button" onclick="closeRemoteScannerModal()" class="w-8 h-8 rounded-full hover:bg-slate-200 flex items-center justify-center text-slate-500 shrink-0"><i data-lucide="x" class="w-5 h-5"></i></button>',
        '  </div>',
        '  <div class="p-4 space-y-4 overflow-y-auto">',
        '    <div id="rs-hub-status" class="p-3 rounded-xl border border-slate-200 bg-slate-50 text-xs text-slate-700"></div>',
        '    <div class="space-y-1.5">',
        '      <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Kode Pairing (sama di Laptop &amp; HP)</label>',
        '      <div class="flex gap-2">',
        '        <input type="text" id="rs-pair-input" maxlength="8" autocomplete="off" placeholder="Contoh: 482913"',
        '          class="flex-1 px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-base font-mono font-black tracking-widest uppercase text-center text-slate-800 outline-none focus:ring-2 focus:ring-cyan-500">',
        '        <button type="button" onclick="window._rsActionGenCode()" title="Acak Kode Baru" class="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold border border-slate-200">Acak</button>',
        '      </div>',
        '      <button type="button" onclick="window._rsActionCopyLink()" class="w-full py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold flex items-center justify-center gap-1.5">',
        '        <i data-lucide="link" class="w-3.5 h-3.5"></i>',
        '        <span>Salin Link Pairing untuk Dibuka di HP</span>',
        '      </button>',
        '    </div>',
        '    <div class="grid grid-cols-1 gap-2.5">',
        '      <button type="button" onclick="window._rsActionStartReceiver()" class="w-full p-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-left flex items-center gap-3 shadow-sm">',
        '        <div class="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center shrink-0"><i data-lucide="monitor" class="w-5 h-5"></i></div>',
        '        <div>',
        '          <p class="text-sm font-black">Terima Scan di Laptop</p>',
        '          <p class="text-[11px] text-indigo-100">Aktifkan agar hasil scan dari HP langsung terbuka.</p>',
        '        </div>',
        '      </button>',
        '      <button type="button" onclick="window._rsActionStartPhone()" class="w-full p-3.5 rounded-xl bg-cyan-600 hover:bg-cyan-700 text-white text-left flex items-center gap-3 shadow-sm">',
        '        <div class="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center shrink-0"><i data-lucide="scan-line" class="w-5 h-5"></i></div>',
        '        <div>',
        '          <p class="text-sm font-black">Jadikan HP sebagai Scanner</p>',
        '          <p class="text-[11px] text-cyan-50">Kamera jeda otomatis tiap 1 scan; duplikat ditolak, non-pending dikirim manual.</p>',
        '        </div>',
        '      </button>',
        '      <button type="button" id="rs-btn-disconnect" onclick="window._rsActionDisconnect()" class="hidden w-full py-2.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold">Putuskan Koneksi 2 Perangkat</button>',
        '    </div>',
        '  </div>',
        '</div>'
      ].join('\n');
      document.body.appendChild(hub);
    }

    if (!document.getElementById('modal-rs-hp-scanner')) {
      const hp = document.createElement('div');
      hp.id = 'modal-rs-hp-scanner';
      hp.className = 'fixed inset-0 z-[10020] hidden flex flex-col bg-slate-950 text-white';
      hp.innerHTML = [
        '<div class="px-3.5 py-3 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">',
        '  <div class="min-w-0">',
        '    <p class="text-xs font-black tracking-wide flex items-center gap-1.5">',
        '      <span id="rs-hp-conn-dot" class="w-2.5 h-2.5 rounded-full bg-amber-400 shrink-0"></span>',
        '      <span id="rs-hp-conn-text" class="truncate">Menghubungkan...</span>',
        '    </p>',
        '    <p id="rs-hp-room-label" class="text-[10px] font-mono text-slate-400">Kode: -</p>',
        '  </div>',
        '  <button type="button" onclick="closeRemotePhoneScanner()" class="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold shrink-0">Tutup</button>',
        '</div>',
        '<div class="p-3 space-y-2.5 flex-1 overflow-y-auto flex flex-col max-w-lg w-full mx-auto">',
        '  <div id="rs-hp-status-banner" class="rounded-2xl border px-3.5 py-2.5 bg-slate-800/90 border-slate-600 text-white">',
        '    <p class="text-xs font-black">Menyiapkan kamera scanner...</p>',
        '  </div>',
        '  <div class="rounded-2xl overflow-hidden bg-black border border-slate-700 min-h-[220px] flex items-center justify-center relative">',
        '    <div id="rs-hp-reader" class="w-full"></div>',
        '    <div id="rs-hp-paused-panel" class="hidden w-full p-5 flex flex-col items-center justify-center text-center gap-3 bg-slate-900/95" style="display:none">',
        '      <div class="w-12 h-12 rounded-2xl bg-slate-800 border border-slate-700 flex items-center justify-center text-cyan-400"><i data-lucide="camera-off" class="w-6 h-6"></i></div>',
        '      <div class="space-y-0.5">',
        '        <p class="text-sm font-black text-white">Kamera Dimatikan</p>',
        '        <p id="rs-hp-paused-desc" class="text-[11px] text-slate-400">Hemat baterai setelah 1 resi dipindai.</p>',
        '      </div>',
        '      <button type="button" id="rs-btn-next-scan" onclick="window._rsActionNextScan()" class="w-full max-w-xs py-3 px-4 rounded-xl bg-cyan-500 hover:bg-cyan-400 active:scale-[0.98] text-slate-950 text-sm font-black flex items-center justify-center gap-2 shadow-lg shadow-cyan-500/20">',
        '        <i data-lucide="camera" class="w-4 h-4"></i>',
        '        <span>Scan Resi Berikutnya</span>',
        '      </button>',
        '    </div>',
        '  </div>',
        '  <div class="flex gap-2">',
        '    <button type="button" id="rs-btn-mode-1d" onclick="window._rsActionSwitchMode(\'1d\')" class="flex-1 py-2 rounded-xl text-xs font-black bg-slate-800 text-slate-300 border border-slate-700">Barcode 1D</button>',
        '    <button type="button" id="rs-btn-mode-2d" onclick="window._rsActionSwitchMode(\'2d\')" class="flex-1 py-2 rounded-xl text-xs font-black bg-cyan-500 text-slate-950">QR / Kode 2D</button>',
        '  </div>',
        '  <div class="flex gap-2">',
        '    <input type="text" id="rs-hp-manual-input" autocomplete="off" enterkeyhint="send" placeholder="Atau ketik no. resi / pesanan..."',
        '      onkeydown="if(event.key === \'Enter\'){ event.preventDefault(); window._rsActionManualSend(); }"',
        '      class="flex-1 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs font-mono font-bold uppercase text-white outline-none focus:ring-2 focus:ring-cyan-500">',
        '    <button type="button" onclick="window._rsActionManualSend()" class="px-3.5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-black shrink-0">Kirim</button>',
        '  </div>',
        '  <div class="space-y-1.5 pt-1">',
        '    <div class="flex items-center justify-between">',
        '      <p class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Riwayat Scan Sesi Ini</p>',
        '      <button type="button" onclick="window._rsActionReconnect()" class="text-[10px] font-bold text-cyan-400 hover:underline">Hubungkan Ulang</button>',
        '    </div>',
        '    <div id="rs-hp-log-list" class="space-y-1.5 max-h-48 overflow-y-auto"></div>',
        '  </div>',
        '</div>'
      ].join('\n');
      document.body.appendChild(hp);
    }

    if (!document.getElementById('rs-receiver-queue-pill')) {
      const pill = document.createElement('div');
      pill.id = 'rs-receiver-queue-pill';
      pill.className = 'hidden fixed bottom-36 right-3 lg:bottom-20 lg:right-5 z-[991] max-w-xs bg-slate-900 text-white rounded-2xl shadow-2xl border border-slate-700 p-3 space-y-2';
      document.body.appendChild(pill);
    }

    _rsIcons(document.getElementById('modal-rs-hub'));
  }

  function _rsRenderQueuePill() {
    const pill = document.getElementById('rs-receiver-queue-pill');
    if (!pill) return;
    if (!_rs.queue.length) {
      pill.classList.add('hidden');
      pill.innerHTML = '';
      return;
    }
    const next = _rs.queue[0];
    pill.classList.remove('hidden');
    pill.innerHTML = [
      '<div class="flex items-center justify-between gap-2">',
      '  <p class="text-[11px] font-black text-cyan-300">Antrean Scan HP (' + _rs.queue.length + ')</p>',
      '  <button type="button" onclick="window.clearRemoteScanQueue()" class="text-[10px] text-slate-400 hover:text-rose-300">Bersihkan</button>',
      '</div>',
      '<p class="text-[11px] font-mono text-white truncate">Berikutnya: ' + _rsEsc(next.no_resi || next.no_pesanan || next.code) + (next.is_manual ? ' <span class="text-amber-300 font-sans font-bold">[MANUAL]</span>' : '') + '</p>',
      '<button type="button" onclick="window.processNextQueuedRemoteScan()" class="w-full py-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-black">Proses Berikutnya</button>'
    ].join('');
  }

  function _rsSyncAllUI() {
    const dot = document.getElementById('rs-bar-dot');
    const barBtn = document.getElementById('btn-rs-bar-open');
    if (dot) {
      if (_rs.role === 'receiver' && _rs.connected) {
        dot.className = 'w-2 h-2 rounded-full shrink-0 ' + (_rs.scannerCount > 0 ? 'bg-emerald-500' : 'bg-cyan-500');
      } else if (_rs.role === 'scanner' && _rs.connected) {
        dot.className = 'w-2 h-2 rounded-full shrink-0 ' + (_rs.receiverCount > 0 ? 'bg-emerald-500' : 'bg-amber-500');
      } else {
        dot.className = 'w-2 h-2 rounded-full shrink-0 bg-slate-300';
      }
    }
    if (barBtn) {
      barBtn.title = _rs.role === 'receiver'
        ? ('Mode Terima Laptop aktif • Kode ' + _rs.code + ' • HP online: ' + _rs.scannerCount)
        : 'Aktifkan Mode 2 Perangkat (HP Scanner -> Laptop)';
    }

    const hubStatus = document.getElementById('rs-hub-status');
    const btnDisc = document.getElementById('rs-btn-disconnect');
    if (hubStatus) {
      if (!_rs.role) {
        hubStatus.className = 'p-3 rounded-xl border border-slate-200 bg-slate-50 text-xs text-slate-600';
        hubStatus.innerHTML = '<b>Status:</b> Belum aktif. Pilih <b>Terima Scan di Laptop</b> di komputer kasir, lalu buka <b>Jadikan HP sebagai Scanner</b> di HP dengan kode yang sama.';
        if (btnDisc) btnDisc.classList.add('hidden');
      } else {
        const isOk = _rs.connected && (_rs.role === 'receiver' ? _rs.scannerCount > 0 : _rs.receiverCount > 0);
        hubStatus.className = 'p-3 rounded-xl border text-xs ' + (isOk ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-amber-50 border-amber-200 text-amber-800');
        hubStatus.innerHTML =
          '<b>Peran:</b> ' + (_rs.role === 'receiver' ? 'Laptop (Penerima)' : 'HP (Scanner)') +
          ' • <b>Kode:</b> <span class="font-mono font-black">' + _rsEsc(_rs.code) + '</span><br>' +
          '<b>Koneksi:</b> ' + (_rs.connected ? 'Terhubung' : 'Menghubungkan...') +
          ' • Laptop online: <b>' + _rs.receiverCount + '</b> • HP online: <b>' + _rs.scannerCount + '</b>';
        if (btnDisc) btnDisc.classList.remove('hidden');
      }
    }

    const hpDot = document.getElementById('rs-hp-conn-dot');
    const hpTxt = document.getElementById('rs-hp-conn-text');
    const hpRoom = document.getElementById('rs-hp-room-label');
    if (hpRoom) hpRoom.textContent = 'Kode Pairing: ' + (_rs.code || '-');
    if (hpDot && hpTxt) {
      if (!_rs.connected) {
        hpDot.className = 'w-2.5 h-2.5 rounded-full bg-amber-400 shrink-0';
        hpTxt.textContent = 'Menghubungkan ke server...';
      } else if (_rs.receiverCount > 0) {
        hpDot.className = 'w-2.5 h-2.5 rounded-full bg-emerald-400 shrink-0';
        hpTxt.textContent = 'Laptop Terhubung (' + _rs.receiverCount + ')';
      } else {
        hpDot.className = 'w-2.5 h-2.5 rounded-full bg-rose-500 shrink-0';
        hpTxt.textContent = 'Laptop Belum Online';
      }
    }
    _rsRenderQueuePill();
  }

  function openRemoteScannerModal() {
    _rsEnsureMounted();
    const modal = document.getElementById('modal-rs-hub');
    if (!modal) return;
    const inp = document.getElementById('rs-pair-input');
    if (inp && !inp.value) inp.value = _rs.code || _rsGenPairCode();
    _rsSyncAllUI();
    modal.classList.remove('hidden');
    modal.style.display = 'flex';
    _rsIcons(modal);
  }

  function closeRemoteScannerModal() {
    const modal = document.getElementById('modal-rs-hub');
    if (!modal) return;
    modal.classList.add('hidden');
    modal.style.display = 'none';
  }

  async function closeRemotePhoneScanner() {
    await _rsStopHpCamera();
    await _rsReleaseWakeLock();
    _rsSetHpCameraView(false);
    const hp = document.getElementById('modal-rs-hp-scanner');
    if (hp) {
      hp.classList.add('hidden');
      hp.style.display = 'none';
    }
    await _rsDisconnectChannel(false);
  }

  // --------------------------------------------------------------------------
  // Action Handlers
  // --------------------------------------------------------------------------
  window._rsActionGenCode = function () {
    const inp = document.getElementById('rs-pair-input');
    const c = _rsGenPairCode();
    if (inp) inp.value = c;
    _rs.code = c;
    try { localStorage.setItem(LS_CODE, c); } catch (_) {}
  };

  window._rsActionCopyLink = async function () {
    const inp = document.getElementById('rs-pair-input');
    const c = _rsNormPair(inp ? inp.value : _rs.code);
    if (c.length < 4) {
      _rsToast('warning', 'Isi kode pairing dulu (min 4 karakter).');
      return;
    }
    const url = window.location.origin + window.location.pathname + '?scan_pair=' + encodeURIComponent(c);
    try {
      await navigator.clipboard.writeText(url);
      _rsToast('success', 'Link pairing disalin! Buka link itu di HP.');
    } catch (_) {
      if (window.Swal) {
        window.Swal.fire({ title: 'Link Pairing HP', input: 'text', inputValue: url, confirmButtonColor: '#0891b2' });
      } else {
        _rsToast('info', url, 5000);
      }
    }
  };

  window._rsActionStartReceiver = async function () {
    const inp = document.getElementById('rs-pair-input');
    const c = _rsNormPair(inp ? inp.value : _rs.code);
    if (c.length < 4) {
      _rsToast('warning', 'Kode pairing minimal 4 karakter.');
      return;
    }
    _rsToast('info', 'Mengaktifkan mode terima scan di laptop...');
    const ok = await _rsConnectChannel('receiver', c);
    if (ok) {
      _rsToast('success', 'Laptop siap menerima scan (Kode: ' + c + ').', 3500);
    } else {
      _rsToast('error', 'Gagal terhubung ke Supabase Realtime. Cek koneksi internet.');
    }
  };

  window._rsActionStartPhone = async function () {
    _rsUnlockAudio();
    const inp = document.getElementById('rs-pair-input');
    const c = _rsNormPair(inp ? inp.value : _rs.code);
    if (c.length < 4) {
      _rsToast('warning', 'Kode pairing minimal 4 karakter.');
      return;
    }
    closeRemoteScannerModal();
    _rsEnsureMounted();
    const hp = document.getElementById('modal-rs-hp-scanner');
    if (hp) {
      hp.classList.remove('hidden');
      hp.style.display = 'flex';
    }
    _rsSetHpCameraView(false);
    _rsRenderHpLogs();
    await _rsConnectChannel('scanner', c);
    await _rsStartHpCamera();
  };

  window._rsActionSwitchMode = async function (mode) {
    await _rsStartHpCamera(mode);
  };

  window._rsActionNextScan = async function () {
    _rsUnlockAudio();
    if (_rs.scanBusy || _rs.hpStarting) return;
    _rs.lastScanned = { code: '', at: 0 };
    await _rsStartHpCamera(_rs.hpMode);
  };

  window._rsActionManualSend = async function () {
    const el = document.getElementById('rs-hp-manual-input');
    const val = el ? el.value : '';
    if (!String(val || '').trim()) return;
    if (el) el.value = '';
    await _rsProcessPhoneScan(val, true);
  };

  window._rsActionReconnect = async function () {
    if (!_rs.code) return;
    _rsSetHpBanner('info', 'Menghubungkan ulang...', 'Kode: ' + _rs.code);
    await _rsConnectChannel('scanner', _rs.code);
    _rsSyncAllUI();
  };

  window._rsActionDisconnect = async function () {
    await _rsStopHpCamera();
    await _rsReleaseWakeLock();
    await _rsDisconnectChannel(true);
    _rsToast('info', 'Mode 2 perangkat dinonaktifkan.');
  };

  // --------------------------------------------------------------------------
  // Init & Deep-link ?scan_pair=XXXXXX
  // --------------------------------------------------------------------------
  function _rsInit() {
    _rs.deviceId = _rsGetOrInitDeviceId();
    try { _rs.code = _rsNormPair(localStorage.getItem(LS_CODE) || ''); } catch (_) {}

    let pairParam = '';
    try {
      const qs = new URLSearchParams(window.location.search);
      pairParam = _rsNormPair(qs.get('scan_pair') || '');
      if (pairParam) {
        _rs.code = pairParam;
        localStorage.setItem(LS_CODE, pairParam);
        qs.delete('scan_pair');
        const nextUrl = window.location.pathname + (qs.toString() ? '?' + qs.toString() : '') + window.location.hash;
        window.history.replaceState({}, '', nextUrl);
      }
    } catch (_) {}

    _rsEnsureMounted();

    // Auto-reconnect hanya untuk peran laptop (receiver)
    let savedRole = '';
    try { savedRole = localStorage.getItem(LS_ROLE) || ''; } catch (_) {}
    if (!pairParam && (savedRole === 'receiver' || savedRole === 'scanner') && _rs.code.length >= 4) {
      setTimeout(() => { _rsConnectChannel(savedRole, _rs.code); }, 700);
    }

    if (pairParam.length >= 4) {
      setTimeout(() => { openRemoteScannerModal(); }, 600);
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        const hp = document.getElementById('modal-rs-hp-scanner');
        if (hp && !hp.classList.contains('hidden') && !_rs.hpPaused && _rs.hpScanner) {
          _rsAcquireWakeLock();
        }
      }
    });

    window.addEventListener('beforeunload', () => {
      try { if (_rs.channel) _rs.channel.untrack(); } catch (_) {}
    });

    _rsSyncAllUI();
  }

  window.openRemoteScannerModal = openRemoteScannerModal;
  window.closeRemoteScannerModal = closeRemoteScannerModal;
  window.closeRemotePhoneScanner = closeRemotePhoneScanner;
  window.processNextQueuedRemoteScan = processNextQueuedRemoteScan;
  window.clearRemoteScanQueue = clearRemoteScanQueue;
  window.syncRemoteScannerBarUI = _rsSyncAllUI;

  if (document.readyState === 'loading') {
    window.addEventListener('online', () => {
    try {
      const savedRole = localStorage.getItem(LS_ROLE) || '';
      const savedCode = _rsNormPair(localStorage.getItem(LS_CODE) || '');
      if ((savedRole === 'receiver' || savedRole === 'scanner') && savedCode.length >= 4 && !_rs.channel) {
        _rsConnectChannel(savedRole, savedCode);
      }
    } catch (_) {}
  });
  document.addEventListener('DOMContentLoaded', _rsInit);
  } else {
    _rsInit();
  }
})();