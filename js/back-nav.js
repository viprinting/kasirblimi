/* ============================================================================
 * BACK-NAV.JS — Navigasi Tombol Kembali HP (popstate) & Tutup Modal Otomatis
 * Kasir Blimi (PWA Standalone) — 2026-12-25
 * ============================================================================ */
(function () {
  'use strict';

  if (window.__kasirBackNavInstalled) return;
  window.__kasirBackNavInstalled = true;

  const TAB_ALIAS = { jual: 'penjualan', beli: 'pembelian', biaya: 'operasional', laporan: 'riwayat' };
  const MAX_TAB_STACK = 25;
  const EXIT_CONFIRM_MS = 2200;
  const EXIT_GUARD_RESET_MS = 1200;

  // Daftar modal/overlay sesuai z-index & fungsi tutup asli dari audit repo
  const MODAL_REGISTRY = [
    { id: 'modal-rs-hp-scanner',     zHint: 10020, hideMode: 'class', close: () => _callFn('closeRemotePhoneScanner') },
    { id: 'scanner-modal',           zHint: 10000, hideMode: 'both',  close: () => _callFn('tutupScanner') },
    { id: 'modal-rs-hub',            zHint: 1060,  hideMode: 'class', close: () => _callFn('closeRemoteScannerModal') },
    { id: 'modal-resi-confirm',      zHint: 1050,  hideMode: 'both',  close: () => _callFn('closeResiConfirmModal') },
    { id: 'modal-resi-upload-batch', zHint: 1050,  hideMode: 'class', close: () => _callFn('closeResiUploadBatchModal') },
    { id: 'modal-resi-pending-list', zHint: 1040,  hideMode: 'both',  close: () => _callFn('closePendingResiListModal') },
    { id: 'modalPelanggan',          zHint: 1000,  hideMode: 'both',  close: () => _callFn('closeModalPelanggan') },
    { id: 'product-modal',           zHint: 1000,  hideMode: 'both',  close: () => _callFn('closeProductModal') },
    { id: 'modal-tambah-barang',     zHint: 1000,  hideMode: 'both',  close: () => _callFn('closeModalTambahBarang') },
    { id: 'general-modal',           zHint: 999,   hideMode: 'both',  close: () => _callFn('closeGeneralModal') },
    {
      id: 'ai-help-panel',
      zHint: 999,
      hideMode: 'class',
      close: () => {
        if (_callFn('closeAiHelp')) return true;
        const p = document.getElementById('ai-help-panel');
        const b = document.getElementById('ai-help-backdrop');
        const f = document.getElementById('ai-help-fab');
        if (p) p.classList.add('hidden');
        if (b) b.classList.add('hidden');
        if (f) f.classList.remove('hidden');
        return Boolean(p);
      },
    },
    { id: 'modal-konfirmasi',        zHint: 100,   hideMode: 'both',  close: () => _callFn('tutupKonfirmasi') },
    { id: 'modal-admin-form',        zHint: 50,    hideMode: 'both',  close: () => _callFn('_admCloseModal') },
    { id: 'modal-keuangan-single',   zHint: 50,    hideMode: 'both',  close: () => _callFn('_kwCloseModal', 'modal-keuangan-single') },
    { id: 'modal-keuangan-multi',    zHint: 50,    hideMode: 'both',  close: () => _callFn('_kwCloseModal', 'modal-keuangan-multi') },
    { id: 'modal-riwayat-date',      zHint: 50,    hideMode: 'both',  close: () => _callFn('closeDateModal') },
    { id: 'modal-riwayat-filter',    zHint: 50,    hideMode: 'both',  close: () => _callFn('closeAdvancedFilter') },
    { id: 'modal-riwayat-detail',    zHint: 50,    hideMode: 'both',  close: () => _callFn('closeRiwayatDetail') },
  ];

  const KNOWN_MODAL_IDS = new Set(MODAL_REGISTRY.map((m) => m.id));
  const MODAL_BY_ID = new Map(MODAL_REGISTRY.map((m) => [m.id, m]));
  const EXCLUDE_GENERIC_IDS = new Set(['shop-selector', 'loading-overlay', 'ai-help-backdrop', 'ai-help-fab']);

  let _tabStack = [];
  let _openSeq = 0;
  const _modalOpenOrder = new Map();
  const _modalLastVisible = new Map();

  let _armed = false;
  let _isExiting = false;
  let _exitConfirmUntil = 0;
  let _exitToastTimer = null;
  let _inBackNav = false;
  let _navWrapDepth = 0;
  let _shopWasVisible = false;

  function _callFn(name) {
    const fn = window[name];
    if (typeof fn !== 'function') return false;
    try {
      const args = Array.prototype.slice.call(arguments, 1);
      fn.apply(window, args);
      return true;
    } catch (err) {
      console.warn('[back-nav] gagal memanggil ' + name + ':', err);
      return false;
    }
  }

  function _normTab(tabName) {
    const raw = String(tabName || '').trim().toLowerCase();
    return TAB_ALIAS[raw] || raw || 'penjualan';
  }

  function _getCurrentTab() {
    try {
      if (typeof _rtState !== 'undefined' && _rtState && _rtState.currentTab) {
        return _normTab(_rtState.currentTab);
      }
    } catch (_) {}
    return 'penjualan';
  }

  function _pushTab(tabName) {
    const tab = _normTab(tabName);
    if (!tab || tab === 'panduan') return;
    if (_tabStack[_tabStack.length - 1] === tab) return;
    _tabStack.push(tab);
    if (_tabStack.length > MAX_TAB_STACK) {
      _tabStack = _tabStack.slice(_tabStack.length - MAX_TAB_STACK);
    }
  }

  function _resetTabStack(tabName) {
    _tabStack = [_normTab(tabName || _getCurrentTab())];
  }

  function _isElVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.classList && el.classList.contains('hidden')) return false;
    const cs = window.getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  }

  function _isLoadingActive() {
    const ov = document.getElementById('loading-overlay');
    if (_isElVisible(ov)) return true;
    try {
      if (typeof Swal !== 'undefined' && Swal.isVisible && Swal.isVisible() && Swal.isLoading && Swal.isLoading()) {
        return true;
      }
    } catch (_) {}
    return false;
  }

  function _isSwalDialogVisible() {
    try {
      if (typeof Swal === 'undefined' || !Swal.isVisible || !Swal.isVisible()) return false;
      const popup = Swal.getPopup ? Swal.getPopup() : null;
      const container = Swal.getContainer ? Swal.getContainer() : null;
      // Abaikan toast SweetAlert agar tombol Back tidak sekadar menutup notifikasi singkat
      if (popup && popup.classList.contains('swal2-toast')) return false;
      if (container && container.classList.contains('swal2-toast-shown')) return false;
      return true;
    } catch (_) {
      return false;
    }
  }

  function _recordModalVisibility(el) {
    if (!el || !el.id) return;
    const vis = _isElVisible(el);
    const prev = Boolean(_modalLastVisible.get(el.id));
    if (vis && !prev) {
      _openSeq += 1;
      _modalOpenOrder.set(el.id, _openSeq);
    }
    _modalLastVisible.set(el.id, vis);
  }

  function _scanModalStatesOnce() {
    KNOWN_MODAL_IDS.forEach((id) => {
      const el = document.getElementById(id);
      if (el) _recordModalVisibility(el);
    });
  }

  function _getVisibleTopModal() {
    const candidates = [];

    for (const entry of MODAL_REGISTRY) {
      const el = document.getElementById(entry.id);
      if (!el || !_isElVisible(el)) continue;
      const cs = window.getComputedStyle(el);
      const parsedZ = parseInt(cs.zIndex, 10);
      const effZ = Number.isFinite(parsedZ) ? parsedZ : entry.zHint;
      candidates.push({
        id: entry.id,
        el,
        entry,
        z: effZ,
        seq: _modalOpenOrder.get(entry.id) || 0,
      });
    }

    // Cadangan untuk modal masa depan berawalan id="modal-*" yang fixed
    document.querySelectorAll('[id^="modal-"]').forEach((el) => {
      if (!el.id || KNOWN_MODAL_IDS.has(el.id) || EXCLUDE_GENERIC_IDS.has(el.id)) return;
      if (!_isElVisible(el)) return;
      const cs = window.getComputedStyle(el);
      if (cs.position !== 'fixed') return;
      const parsedZ = parseInt(cs.zIndex, 10);
      candidates.push({
        id: el.id,
        el,
        entry: { id: el.id, hideMode: 'class', close: () => false },
        z: Number.isFinite(parsedZ) ? parsedZ : 40,
        seq: _modalOpenOrder.get(el.id) || 0,
      });
    });

    if (!candidates.length) return null;
    candidates.sort((a, b) => (b.z - a.z) || (b.seq - a.seq));
    return candidates[0];
  }

  function _closeModalCandidate(cand) {
    if (!cand) return false;
    let closed = false;
    try {
      closed = Boolean(cand.entry.close());
    } catch (err) {
      console.warn('[back-nav] error saat menutup ' + cand.id + ':', err);
      closed = false;
    }

    // Jika fungsi asli belum terpasang atau modal masih tampak, sembunyikan secara aman
    if (!closed || _isElVisible(cand.el)) {
      cand.el.classList.add('hidden');
      if (cand.entry.hideMode === 'both') {
        cand.el.style.display = 'none';
      }
      try {
        if (typeof activeModal !== 'undefined' && activeModal === cand.id) activeModal = null;
      } catch (_) {}
      try {
        if (typeof _syncBodyScrollLock === 'function') _syncBodyScrollLock();
      } catch (_) {}
    }

    _modalLastVisible.set(cand.id, _isElVisible(cand.el));
    return true;
  }

  // Toast DOM ringan (tidak memakai Swal.fire sehingga tidak mengganggu Swal.isVisible())
  function _ensureExitToastEl() {
    let el = document.getElementById('kv-back-exit-toast');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'kv-back-exit-toast';
    el.setAttribute('aria-live', 'polite');
    el.style.cssText = [
      'position:fixed',
      'left:50%',
      'bottom:84px',
      'transform:translateX(-50%) translateY(10px)',
      'z-index:11000',
      'background:rgba(15,23,42,0.92)',
      'color:#ffffff',
      'padding:10px 16px',
      'border-radius:999px',
      'font-size:12px',
      'font-weight:700',
      'letter-spacing:0.01em',
      'box-shadow:0 10px 25px rgba(15,23,42,0.28)',
      'pointer-events:none',
      'opacity:0',
      'transition:opacity .18s ease, transform .18s ease',
      'white-space:nowrap',
    ].join(';');
    document.body.appendChild(el);
    return el;
  }

  function _showPillToast(msg, ms) {
    const el = _ensureExitToastEl();
    el.textContent = msg;
    el.style.opacity = '1';
    el.style.transform = 'translateX(-50%) translateY(0)';
    if (_exitToastTimer) clearTimeout(_exitToastTimer);
    _exitToastTimer = setTimeout(_hideExitToast, ms || EXIT_CONFIRM_MS);
  }

  function _hideExitToast() {
    if (_exitToastTimer) {
      clearTimeout(_exitToastTimer);
      _exitToastTimer = null;
    }
    const el = document.getElementById('kv-back-exit-toast');
    if (!el) return;
    el.style.opacity = '0';
    el.style.transform = 'translateX(-50%) translateY(10px)';
  }

  function _ensureGuardEntry() {
    if (_isExiting) return;
    try {
      const st = window.history.state;
      if (st && st.__kvBack && st.role === 'guard') {
        _armed = true;
        return;
      }
      if (!st || !st.__kvBack || st.role !== 'exit') {
        window.history.replaceState({ __kvBack: true, role: 'exit' }, '', window.location.href);
      }
      window.history.pushState({ __kvBack: true, role: 'guard' }, '', window.location.href);
      _armed = true;
    } catch (_) {}
  }

  function _repushGuard() {
    if (_isExiting) return;
    try {
      window.history.pushState({ __kvBack: true, role: 'guard' }, '', window.location.href);
    } catch (_) {}
  }

  function _handleDoubleBackExit() {
    const now = Date.now();
    if (now < _exitConfirmUntil) {
      _exitConfirmUntil = 0;
      _hideExitToast();
      _isExiting = true;
      try { window.history.back(); } catch (_) {}
      setTimeout(() => { _isExiting = false; }, EXIT_GUARD_RESET_MS);
      return;
    }
    _exitConfirmUntil = now + EXIT_CONFIRM_MS;
    _showPillToast('Tekan sekali lagi untuk keluar', EXIT_CONFIRM_MS);
    _repushGuard();
  }

  function _onPopState() {
    if (!_armed || _isExiting) return;

    const st = window.history.state;
    // Abaikan jika somehow mendarat kembali di guard sendiri
    if (st && st.__kvBack && st.role === 'guard') return;

    if (typeof isHandlingPopState !== 'undefined') isHandlingPopState = true;
    try {
      // 1. Sedang proses loading / simpan transaksi: jangan ganggu
      if (_isLoadingActive()) {
        _repushGuard();
        _showPillToast('Mohon tunggu proses selesai...', 1800);
        return;
      }

      // 2. Dialog SweetAlert2 (bukan toast) selalu paling atas
      if (_isSwalDialogVisible()) {
        _exitConfirmUntil = 0;
        _hideExitToast();
        try { Swal.close(); } catch (_) {}
        _repushGuard();
        return;
      }

      // 3. Layar pilih toko (#shop-selector): tidak boleh ditutup paksa
      const shopGate = document.getElementById('shop-selector');
      if (_isElVisible(shopGate)) {
        _handleDoubleBackExit();
        return;
      }

      // 4. Tutup modal/overlay/scanner/panel AI paling atas
      const topModal = _getVisibleTopModal();
      if (topModal) {
        _exitConfirmUntil = 0;
        _hideExitToast();
        _closeModalCandidate(topModal);
        _repushGuard();
        return;
      }

      // 5. Kembali ke tab sebelumnya di riwayat navigasi
      if (_tabStack.length > 1) {
        _exitConfirmUntil = 0;
        _hideExitToast();
        _tabStack.pop();
        const prevTab = _tabStack[_tabStack.length - 1] || 'penjualan';
        _inBackNav = true;
        try {
          if (typeof window.changeTab === 'function') window.changeTab(prevTab);
        } finally {
          _inBackNav = false;
        }
        _repushGuard();
        return;
      }

      // 6. Jika berada di tab selain penjualan tanpa riwayat sebelumnya, arahkan ke penjualan dulu
      const curTab = _getCurrentTab();
      if (curTab !== 'penjualan') {
        _exitConfirmUntil = 0;
        _hideExitToast();
        _resetTabStack('penjualan');
        _inBackNav = true;
        try {
          if (typeof window.changeTab === 'function') window.changeTab('penjualan');
        } finally {
          _inBackNav = false;
        }
        _repushGuard();
        return;
      }

      // 7. Root tab (penjualan) tanpa modal: konfirmasi tekan sekali lagi untuk keluar
      _handleDoubleBackExit();
    } finally {
      setTimeout(() => {
        if (typeof isHandlingPopState !== 'undefined') isHandlingPopState = false;
      }, 0);
    }
  }

  function _wrapNavigationFunctions() {
    if (typeof window.changeTab === 'function' && !window.changeTab.__kvBackWrapped) {
      const origChangeTab = window.changeTab;
      const wrappedChangeTab = function (tabName) {
        const norm = _normTab(tabName);
        if (!_inBackNav && _navWrapDepth === 0 && norm !== 'panduan') {
          _pushTab(norm);
          _exitConfirmUntil = 0;
          _hideExitToast();
        }
        _navWrapDepth += 1;
        try {
          return origChangeTab.apply(this, arguments);
        } finally {
          _navWrapDepth -= 1;
        }
      };
      wrappedChangeTab.__kvBackWrapped = true;
      window.changeTab = wrappedChangeTab;
    }

    if (typeof window.handleNavLainnya === 'function' && !window.handleNavLainnya.__kvBackWrapped) {
      const origLainnya = window.handleNavLainnya;
      const wrappedLainnya = function () {
        if (!_inBackNav && _navWrapDepth === 0) {
          _pushTab('lainnya');
          _exitConfirmUntil = 0;
          _hideExitToast();
        }
        _navWrapDepth += 1;
        try {
          return origLainnya.apply(this, arguments);
        } finally {
          _navWrapDepth -= 1;
        }
      };
      wrappedLainnya.__kvBackWrapped = true;
      window.handleNavLainnya = wrappedLainnya;
    }
  }

  function _setupObserver() {
    const shopEl = document.getElementById('shop-selector');
    _shopWasVisible = _isElVisible(shopEl);
    _scanModalStatesOnce();

    if (typeof MutationObserver === 'undefined' || !document.body) return;

    const mo = new MutationObserver((mutations) => {
      for (let i = 0; i < mutations.length; i++) {
        const m = mutations[i];
        if (m.type === 'attributes') {
          const t = m.target;
          if (!t || !t.id) continue;
          if (t.id === 'shop-selector') {
            const nowVis = _isElVisible(t);
            if (_shopWasVisible && !nowVis) {
              _resetTabStack(_getCurrentTab());
              _exitConfirmUntil = 0;
              _hideExitToast();
            }
            _shopWasVisible = nowVis;
            continue;
          }
          if (MODAL_BY_ID.has(t.id) || (t.id.indexOf('modal-') === 0 && !EXCLUDE_GENERIC_IDS.has(t.id))) {
            _recordModalVisibility(t);
          }
        } else if (m.type === 'childList' && m.addedNodes && m.addedNodes.length) {
          for (let j = 0; j < m.addedNodes.length; j++) {
            const n = m.addedNodes[j];
            if (!n || n.nodeType !== 1) continue;
            if (n.id && (MODAL_BY_ID.has(n.id) || (n.id.indexOf('modal-') === 0 && !EXCLUDE_GENERIC_IDS.has(n.id)))) {
              _recordModalVisibility(n);
            }
          }
        }
      }
    });

    mo.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class', 'style'],
    });
  }

  function _init() {
    _wrapNavigationFunctions();
    _resetTabStack(_getCurrentTab());
    _setupObserver();

    window.addEventListener('popstate', _onPopState);
    window.addEventListener('pageshow', (e) => {
      if (e && e.persisted) {
        _isExiting = false;
        _ensureGuardEntry();
      }
    });

    // Pasang guard sedikit setelah DOMContentLoaded agar remote-scanner.js selesai replaceState ?scan_pair=
    setTimeout(_ensureGuardEntry, 180);

    // Pastikan guard tetap aktif setelah interaksi pengguna pertama (kompatibel Android Chrome intervention)
    const armOnGesture = () => {
      if (_isExiting) return;
      _ensureGuardEntry();
    };
    window.addEventListener('pointerdown', armOnGesture, { passive: true, capture: true });
    window.addEventListener('keydown', armOnGesture, { passive: true, capture: true });
  }

  window.__kasirBackNav = {
    getTabStack: () => _tabStack.slice(),
    getTopModalId: () => {
      const m = _getVisibleTopModal();
      return m ? m.id : null;
    },
    resetToTab: (tab) => _resetTabStack(tab),
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _init, { once: true });
  } else {
    _init();
  }
})();