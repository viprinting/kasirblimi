// ============================================================================
// js/realtime-app.js
// - fetchBalances() -> RPC get_balances() + renderBalancesUI()
// - changeTab() selaras dengan renderFormPenjualan / renderFormPembelian /
//   renderFormOperasional / initRiwayatStructure / fetchTransactions & nav-active
// - Supabase Realtime (transaksi, piutang, utang, stok, pelanggan, toko,
//   metode_pembayaran, app_settings) dengan saldo_field_key dinamis
// - checkPendingOrdersCount() tahan error 400 (fallback client-side bila filter
//   kolom `sisa` tidak cocok dengan skema tabel piutang)
// ============================================================================

const _RT_RIWAYAT_AUTO_FETCH = true;

const _rtState = {
  channel: null,
  connected: false,
  lastVersion: null,
  pendingCount: 0,
  balanceTimer: null,
  configTimer: null,
  balancePromise: null,
  piutangFallbackMode: true,
  currentTab: 'penjualan',
  isBooted: false
};

function _rtIsAdmin() {
  if (typeof isAdminMode !== 'undefined' && isAdminMode) return true;
  const shop = (typeof activeShopConfig !== 'undefined') ? activeShopConfig : null;
  return Boolean(shop && shop.is_admin);
}

function _rtGetSetting(key, fallback = '') {
  if (typeof getSetting === 'function') {
    const val = getSetting(key, undefined);
    if (val !== undefined && val !== null && val !== '') return val;
  }
  if (typeof appConfig !== 'undefined' && appConfig && appConfig.settings) {
    const v = appConfig.settings[key];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return fallback;
}

function _rtReadVersionLabel() {
  const candidates = [
    _rtGetSetting('app_version', ''),
    _rtGetSetting('versi_aplikasi', ''),
    _rtGetSetting('app.version', ''),
    (typeof appConfig !== 'undefined' && appConfig) ? appConfig.version : '',
    window.lastBalances ? window.lastBalances.version : ''
  ];
  for (const c of candidates) {
    const s = String(c || '').trim();
    if (s) return s;
  }
  const domVer = document.querySelector('[data-app-version], #app-version-text, #footer-version');
  if (domVer && domVer.textContent.trim()) return domVer.textContent.trim();
  return '1.0.0';
}

function _rtToast(type, msg, dur = 2600) {
  if (typeof toast === 'function') toast(type, msg, dur);
  else console.log(`[realtime:${type}] ${msg}`);
}

function _rtEsc(v) {
  if (typeof escapeHtml === 'function') return escapeHtml(v);
  return String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function _rtAttr(v) {
  if (typeof escapeAttr === 'function') return escapeAttr(v);
  return _rtEsc(v).replace(/`/g, '&#96;');
}

function _rtGetSaldoFieldMap() {
  const map = {};
  const list = (typeof getPaymentMethods === 'function')
    ? getPaymentMethods({ includeInactive: false, includeBendahara: true })
    : ((typeof appConfig !== 'undefined' && Array.isArray(appConfig?.metode_pembayaran)) ? appConfig.metode_pembayaran : []);

  list.forEach((m) => {
    if (!m || !m.nama_db) return;
    const key = String(m.saldo_field_key || m.nama_db).trim();
    if (key) map[String(m.nama_db).trim()] = key;
  });
  return map;
}

// ============================================================================
// FETCH BALANCES (RPC get_balances -> renderBalancesUI)
// ============================================================================
async function fetchBalances(options = {}) {
  if (!supabaseClient) return window.lastBalances || null;
  if (_rtState.balancePromise && !options.force) return _rtState.balancePromise;

  const silent = Boolean(options.silent);
  if (!silent && !window.lastBalances && typeof window.showBalanceLoading === 'function') {
    window.showBalanceLoading();
  }

  _rtState.balancePromise = (async () => {
    try {
      const { data, error } = await supabaseClient.rpc('get_balances');
      if (error) throw error;

      const payload = (data && typeof data === 'object' && !Array.isArray(data)) ? data : {};
      window.lastBalances = payload;
      window.currentBalances = payload;
      window.balancesData = payload;

      if (payload.version && !_rtState.lastVersion) {
        _rtState.lastVersion = String(payload.version).trim();
      }

      if (typeof window.renderBalancesUI === 'function') {
        window.renderBalancesUI(payload);
      }
      window.dispatchEvent(new CustomEvent('balancesUpdated', { detail: payload }));
      return payload;
    } catch (err) {
      console.error('[realtime] fetchBalances gagal:', err);
      if (typeof window.renderBalancesUI === 'function' && !window.lastBalances) {
        window.renderBalancesUI({});
      }
      if (!silent) {
        _rtToast('error', `Gagal memuat saldo: ${err.message || err}`, 3500);
      }
      return window.lastBalances || null;
    } finally {
      _rtState.balancePromise = null;
    }
  })();

  return _rtState.balancePromise;
}

function _rtScheduleBalanceRefresh() {
  clearTimeout(_rtState.balanceTimer);
  _rtState.balanceTimer = setTimeout(() => {
    fetchBalances({ silent: true, saldoFieldMap: _rtGetSaldoFieldMap() }).catch(() => {});
  }, 350);
}

function _rtScheduleConfigRefresh(tableName) {
  clearTimeout(_rtState.configTimer);
  _rtState.configTimer = setTimeout(async () => {
    try {
      if (typeof window.loadAppSettings === 'function') {
        await window.loadAppSettings({ force: true });
      }
      _rtApplyBrandingFromConfig();
      if (tableName === 'metode_pembayaran' || tableName === 'toko') {
        _rtScheduleBalanceRefresh();
      }
      window.dispatchEvent(new CustomEvent('appConfigUpdated', { detail: { table: tableName } }));
      if (tableName === 'app_settings') {
        checkAppVersionOnWake({ silent: true });
      }
    } catch (err) {
      console.warn('[realtime] refresh config gagal:', err);
    }
  }, 450);
}

// ============================================================================
// SUPABASE REALTIME
// ============================================================================
function setupSupabaseRealtime() {
  if (!supabaseClient || typeof supabaseClient.channel !== 'function') return null;

  if (_rtState.channel) {
    try { supabaseClient.removeChannel(_rtState.channel); } catch (_) {}
    _rtState.channel = null;
  }

  window.saldoFieldKeyMap = _rtGetSaldoFieldMap();

  const ch = supabaseClient.channel('kasir-modern-realtime');

  ch.on('postgres_changes', { event: '*', schema: 'public', table: 'transaksi' }, (payload) => {
    _rtScheduleBalanceRefresh();
    window.dispatchEvent(new CustomEvent('realtimeTransaksi', { detail: payload }));
    if (document.getElementById('section-riwayat') && typeof window.fetchTransactions === 'function') {
      window.fetchTransactions({ silent: true }).catch(() => {});
    }
  });

  ch.on('postgres_changes', { event: '*', schema: 'public', table: 'piutang' }, () => {
    _rtScheduleBalanceRefresh();
    checkPendingOrdersCount();
    if (document.getElementById('section-piutang') && typeof window.fetchPiutangList === 'function') {
      window.fetchPiutangList({ showLoading: false, silent: true });
    }
  });

  ch.on('postgres_changes', { event: '*', schema: 'public', table: 'utang' }, () => {
    _rtScheduleBalanceRefresh();
    if (document.getElementById('section-utang') && typeof window.fetchUtangList === 'function') {
      window.fetchUtangList({ showLoading: false, silent: true });
    }
  });

  ch.on('postgres_changes', { event: '*', schema: 'public', table: 'stok' }, () => {
    if (document.getElementById('section-kelola-stok') && typeof window.fetchKelolaStok === 'function') {
      window.fetchKelolaStok({ render: true });
    } else if (typeof window.fetchStok === 'function') {
      window.fetchStok({ silent: true });
    }
  });

  ch.on('postgres_changes', { event: '*', schema: 'public', table: 'pelanggan' }, () => {
    if (document.getElementById('section-kelola-pelanggan') && typeof window.fetchKelolaPelanggan === 'function') {
      window.fetchKelolaPelanggan({ render: true });
    }
  });

  ['toko', 'metode_pembayaran', 'app_settings'].forEach((cfgTable) => {
    ch.on('postgres_changes', { event: '*', schema: 'public', table: cfgTable }, () => {
      _rtScheduleConfigRefresh(cfgTable);
    });
  });

  ch.subscribe((status) => {
    const wasConnected = _rtState.connected;
    _rtState.connected = (status === 'SUBSCRIBED');
    if (status === 'SUBSCRIBED' && !wasConnected) {
      syncDataAfterDisconnect();
    }
  });

  _rtState.channel = ch;
  return ch;
}

async function syncDataAfterDisconnect() {
  if (!navigator.onLine || !supabaseClient) return false;
  try {
    if (typeof window.loadAppSettings === 'function') {
      await window.loadAppSettings({ force: true });
    }
    _rtApplyBrandingFromConfig();
    await fetchBalances({ silent: true });
    await checkPendingOrdersCount();
    return true;
  } catch (err) {
    console.warn('[realtime] syncDataAfterDisconnect gagal:', err);
    return false;
  }
}

// ============================================================================
// PENDING ORDERS BADGE & NOTIFICATION (TAHAN PERBEDAAN NAMA KOLOM piutang)
// ============================================================================
async function checkPendingOrdersCount() {
  if (!supabaseClient) return _rtState.pendingCount;
  try {
    const pendingTbl = String(_rtGetSetting('pending_orders_table', '') || '').trim();
    if (pendingTbl) {
      const { count, error } = await supabaseClient
        .from(pendingTbl)
        .select('*', { count: 'exact', head: true })
        .not('status', 'in', '(SELESAI,BATAL,CANCEL,DIHAPUS)');
      if (!error && typeof count === 'number') {
        _rtState.pendingCount = count;
        updatePendingNotification(count);
        return count;
      }
    }

    if (!_rtState.piutangFallbackMode) {
      const { count, error } = await supabaseClient
        .from('piutang')
        .select('*', { count: 'exact', head: true })
        .gt('sisa', 0);
      if (!error && typeof count === 'number') {
        _rtState.pendingCount = count;
        updatePendingNotification(count);
        return count;
      }
      // Hentikan request HEAD yang gagal agar Console tidak penuh error 400
      _rtState.piutangFallbackMode = true;
    }

    const { data, error: listErr } = await supabaseClient
      .from('piutang')
      .select('*')
      .limit(500);
    if (!listErr && Array.isArray(data)) {
      const unpaid = data.filter((r) => {
        if (!r || typeof r !== 'object') return false;
        const sisaVal = r.sisa ?? r.sisa_tagihan ?? r.Sisa;
        if (sisaVal !== undefined && sisaVal !== null) {
          const num = Number(String(sisaVal).replace(/[^0-9.-]/g, ''));
          if (Number.isFinite(num)) return num > 0;
        }
        const st = String(r.status ?? r.Status ?? '').trim().toUpperCase();
        return st !== '' && st !== 'LUNAS' && st !== 'SELESAI' && st !== 'BATAL' && st !== 'DIHAPUS';
      }).length;
      _rtState.pendingCount = unpaid;
      updatePendingNotification(unpaid);
      return unpaid;
    }
  } catch (err) {
    console.warn('[realtime] checkPendingOrdersCount error:', err);
  }
  return _rtState.pendingCount;
}

function updatePendingNotification(count = 0) {
  const n = Math.max(0, Number(count || 0));
  document.querySelectorAll('[data-pending-badge], #pending-badge, #nav-pending-badge').forEach((el) => {
    el.textContent = n > 99 ? '99+' : String(n);
    el.classList.toggle('hidden', n <= 0);
  });
}

// ============================================================================
// BRANDING & VERSION CHECK ON WAKE
// ============================================================================
function _rtApplyBrandingFromConfig() {
  if (typeof window.applyAppBrandingToDOM === 'function') {
    window.applyAppBrandingToDOM();
  }
  const title = String(_rtGetSetting('app_title', '') || '').trim();
  const logoUrl = String(
    (typeof window.getLogoUrl === 'function' ? window.getLogoUrl() : '') ||
    _rtGetSetting('logo_url', '') ||
    ''
  ).trim();
  const version = _rtReadVersionLabel();
  const creator = String(_rtGetSetting('creator_label', '') || '').trim();

  if (title) document.title = title;
  if (version && version !== '1.0.0' && !_rtState.lastVersion) {
    _rtState.lastVersion = version;
  }

  document.querySelectorAll('[data-app-title]').forEach((el) => { if (title) el.textContent = title; });
  document.querySelectorAll('[data-app-version]').forEach((el) => { if (version) el.textContent = version; });
  document.querySelectorAll('[data-app-creator]').forEach((el) => { if (creator) el.textContent = creator; });
  if (logoUrl) {
    document.querySelectorAll('[data-app-logo]').forEach((el) => {
      if (el.tagName === 'IMG') el.src = logoUrl;
    });
  }
}

async function checkAppVersionOnWake(options = {}) {
  if (!supabaseClient || !navigator.onLine) return false;
  try {
    const { data, error } = await supabaseClient
      .from('app_settings')
      .select('value_json')
      .eq('key', 'app_version')
      .maybeSingle();
    if (error || !data) return false;
    const remoteVer = String(data.value_json ?? '').trim();
    if (!remoteVer) return false;

    if (!_rtState.lastVersion) {
      _rtState.lastVersion = remoteVer;
      return false;
    }
    if (remoteVer !== _rtState.lastVersion) {
      _rtState.lastVersion = remoteVer;
      if (!options.silent) {
        _rtToast('info', `Versi baru tersedia (${remoteVer}). Memuat ulang aplikasi...`, 2200);
      }
      setTimeout(() => {
        if ('caches' in window) {
          caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))).finally(() => location.reload());
        } else {
          location.reload();
        }
      }, 1500);
      return true;
    }
  } catch (_) {}
  return false;
}

// ============================================================================
// SMART KEYBOARD DETECTOR & TOOLTIPS
// ============================================================================
function _rtInitKeyboardDetector() {
  document.addEventListener('keydown', (e) => {
    const enabled = String(_rtGetSetting('enable_admin_shortcut', 'true')) !== 'false';
    if (!enabled) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'm') {
      e.preventDefault();
      if (typeof window.loginAdmin === 'function') {
        window.loginAdmin();
      } else if (typeof window.showAdminLoginModal === 'function') {
        window.showAdminLoginModal();
      }
    }
    if (e.key === 'Escape') {
      document.querySelectorAll('[id^="modal-"]').forEach((m) => {
        if (!m.classList.contains('hidden')) {
          m.classList.add('hidden');
          m.style.display = 'none';
        }
      });
    }
  });
}

function initTooltips() {
  document.querySelectorAll('[data-tooltip]').forEach((el) => {
    if (!el.getAttribute('title')) {
      el.setAttribute('title', el.getAttribute('data-tooltip') || '');
    }
  });
}

// ============================================================================
// NAVIGASI UTAMA: changeTab, handleNavLainnya, showMenuAction
// ============================================================================
function _rtSetActiveNavButton(tabName) {
  document.querySelectorAll('[data-nav-tab]').forEach((btn) => {
    const isMatch = btn.getAttribute('data-nav-tab') === tabName;
    btn.classList.toggle('nav-active', isMatch);
    btn.classList.remove('active');
    btn.setAttribute('aria-current', isMatch ? 'page' : 'false');
  });
}

function changeTab(tabName) {
  const rawTab = String(tabName || '').trim().toLowerCase();
  const aliasMap = { jual: 'penjualan', beli: 'pembelian', biaya: 'operasional', laporan: 'riwayat' };
  const tab = aliasMap[rawTab] || rawTab || 'penjualan';

  _rtState.currentTab = tab;
  _rtSetActiveNavButton(tab);

  const container = document.getElementById('menu-container');
  if (!container) return;

  window.scrollTo({ top: 0, behavior: 'auto' });

  if (tab === 'penjualan') {
    if (typeof window.renderFormPenjualan === 'function') {
      window.renderFormPenjualan();
    } else {
      container.innerHTML = '<div class="modern-card p-6 text-center text-xs text-rose-600">Modul renderFormPenjualan belum termuat.</div>';
    }
    return;
  }

  if (tab === 'pembelian') {
    if (typeof window.renderFormPembelian === 'function') {
      window.renderFormPembelian();
    } else {
      container.innerHTML = '<div class="modern-card p-6 text-center text-xs text-rose-600">Modul renderFormPembelian belum termuat.</div>';
    }
    return;
  }

  if (tab === 'operasional') {
    if (typeof window.setOperasionalMode === 'function') {
      window.setOperasionalMode('operasional');
    }
    if (typeof window.renderFormOperasional === 'function') {
      window.renderFormOperasional();
    } else {
      container.innerHTML = '<div class="modern-card p-6 text-center text-xs text-rose-600">Modul renderFormOperasional belum termuat.</div>';
    }
    return;
  }

  if (tab === 'riwayat') {
    if (typeof window.initRiwayatStructure === 'function') {
      window.initRiwayatStructure();
    }
    if (!_RT_RIWAYAT_AUTO_FETCH && typeof window.fetchTransactions === 'function') {
      window.fetchTransactions();
    }
    return;
  }

  if (tab === 'utang' && typeof window.fetchUtangList === 'function') {
    window.fetchUtangList({ showLoading: true });
    return;
  }
  if (tab === 'piutang' && typeof window.fetchPiutangList === 'function') {
    window.fetchPiutangList({ showLoading: true });
    return;
  }
  if (tab === 'transfer' && typeof window.showTransferForm === 'function') {
    window.showTransferForm();
    return;
  }
  if (tab === 'cancel' && typeof window.fetchCancelList === 'function') {
    window.fetchCancelList({ showLoading: true });
    return;
  }
  if (tab === 'pending' && typeof window.fetchPendingOrders === 'function') {
    window.fetchPendingOrders({ showLoading: true });
    return;
  }
  if (tab === 'stok' && typeof window.fetchKelolaStok === 'function') {
    window.fetchKelolaStok();
    return;
  }
  if (tab === 'pelanggan' && typeof window.fetchKelolaPelanggan === 'function') {
    window.fetchKelolaPelanggan();
    return;
  }
  if (tab === 'pengaturan' && typeof window.showPengaturanAdmin === 'function') {
    window.showPengaturanAdmin();
    return;
  }
  if (tab === 'lainnya') {
    handleNavLainnya();
    return;
  }
  if (tab === 'panduan') {
    const panduanUrl = String(_rtGetSetting('panduan_pdf_url', '') || '').trim();
    if (panduanUrl) {
      window.open(panduanUrl, '_blank', 'noopener');
    } else {
      _rtToast('info', 'URL panduan PDF belum diatur di Pengaturan Global.');
    }
    return;
  }

  _rtApplyBrandingFromConfig();
}

function handleNavLainnya() {
  _rtState.currentTab = 'lainnya';
  _rtSetActiveNavButton('lainnya');

  const container = document.getElementById('menu-container');
  if (!container) return;

  window.scrollTo({ top: 0, behavior: 'auto' });

  const title = String(_rtGetSetting('app_title', document.title || 'Kasir Modern') || 'Kasir Modern');
  const version = _rtReadVersionLabel();
  const creator = String(_rtGetSetting('creator_label', '') || '');
  const logoUrl = String(
    (typeof window.getLogoUrl === 'function' ? window.getLogoUrl() : '') ||
    _rtGetSetting('logo_url', '') ||
    ''
  ).trim();
  const panduanUrl = String(_rtGetSetting('panduan_pdf_url', '') || '').trim();

  const tile = (label, desc, icon, color, action) => [
    `<button type="button" onclick="${action}" class="modern-card p-4 text-left hover:shadow-md transition-all flex items-start gap-3">`,
    `  <div class="w-10 h-10 rounded-xl ${color} flex items-center justify-center shrink-0"><i data-lucide="${icon}" class="w-5 h-5"></i></div>`,
    `  <div class="min-w-0"><p class="text-sm font-black text-slate-800">${_rtEsc(label)}</p><p class="text-[11px] text-slate-500 mt-0.5">${_rtEsc(desc)}</p></div>`,
    '</button>'
  ].join('\n');

  container.innerHTML = [
    '<div id="section-lainnya" class="space-y-4">',
    '  <div class="modern-card p-4 sm:p-5 flex items-center gap-3.5">',
    logoUrl
      ? `    <img src="${_rtAttr(logoUrl)}" alt="Logo" class="w-12 h-12 rounded-2xl object-contain bg-slate-50 border border-slate-200 p-1">`
      : '    <div class="w-12 h-12 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shrink-0"><i data-lucide="layout-grid" class="w-6 h-6"></i></div>',
    '    <div class="min-w-0">',
    `      <h2 class="text-base font-black text-slate-800 truncate">${_rtEsc(title)}</h2>`,
    `      <p class="text-xs text-slate-500">${_rtEsc(version)}${creator ? ' • ' + _rtEsc(creator) : ''}</p>`,
    '    </div>',
    '  </div>',
    '  <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">',
    tile('Utang Supplier', 'Catat & lunasi utang satuan / multi-pay', 'credit-card', 'bg-rose-100 text-rose-600', "changeTab('utang')"),
    tile('Piutang Pelanggan', 'Pantau tagihan DP & pelunasan', 'hand-coins', 'bg-amber-100 text-amber-600', "changeTab('piutang')"),
    tile('Transfer Dompet', 'Pindah buku saldo antar rekening', 'arrow-left-right', 'bg-indigo-100 text-indigo-600', "changeTab('transfer')"),
    tile('Pesanan Pending', 'Antrean order belum selesai / DP', 'clock', 'bg-blue-100 text-blue-600', "changeTab('pending')"),
    tile('Riwayat Cancel', 'Arsip audit transaksi dibatalkan', 'ban', 'bg-slate-200 text-slate-700', "changeTab('cancel')"),
    tile('Kelola Stok', 'Tambah barang, edit harga & kategori', 'package', 'bg-emerald-100 text-emerald-600', "changeTab('stok')"),
    tile('Kelola Pelanggan', 'Edit data & warna badge member', 'users', 'bg-teal-100 text-teal-600', "changeTab('pelanggan')"),
    tile('2 Perangkat (Scan HP)', 'Jadikan HP scanner otomatis ke laptop', 'smartphone', 'bg-cyan-100 text-cyan-700', "window.openRemoteScannerModal && window.openRemoteScannerModal()"),
    _rtIsAdmin() ? tile('Pengaturan Admin', 'Kelola cabang, dompet & global', 'settings-2', 'bg-purple-100 text-purple-600', "changeTab('pengaturan')") : '',
    panduanUrl ? tile('Panduan PDF', 'Buka dokumen petunjuk penggunaan', 'book-open', 'bg-sky-100 text-sky-600', "changeTab('panduan')") : '',
    '  </div>',
    '</div>'
  ].join('\n');

  if (typeof refreshIcons === 'function') refreshIcons(container);
}

function showMenuAction(action) {
  changeTab(action);
}

// ============================================================================
// SINKRONISASI SAAT PILIH TOKO & BOOTSTRAP
// ============================================================================
function _rtAfterShopReady() {
  const curShop = (typeof activeShopConfig !== 'undefined' && activeShopConfig)
    ? activeShopConfig
    : (typeof getShopConfig === 'function' ? getShopConfig() : null);
  if (!curShop) return;

  if (typeof activeShopConfig !== 'undefined' && !activeShopConfig) {
    activeShopConfig = curShop;
  }
  if (typeof currentShop !== 'undefined' && !currentShop && curShop.nama) {
    currentShop = curShop.nama;
  }

  if (typeof window.applyAppBrandingToDOM === 'function') {
    try {
      window.applyAppBrandingToDOM();
    } catch (err) {
      console.error('[realtime] applyAppBrandingToDOM error:', err);
    }
  }
  if (typeof window.updateIdentityUI === 'function') {
    try {
      window.updateIdentityUI();
    } catch (err) {
      console.error('[realtime] updateIdentityUI error:', err);
    }
  }

  fetchBalances({ silent: false });
  const menuEl = document.getElementById('menu-container');
  if (menuEl && !menuEl.innerHTML.trim()) {
    const targetTab = curShop.default_tab || (curShop.is_admin ? 'stok' : 'penjualan');
    changeTab(targetTab);
  }
}

function _rtWrapSelectShop() {
  if (typeof window.selectShop !== 'function' || window.selectShop._rtWrapped) return;
  const origSelectShop = window.selectShop;
  const wrapped = function (...args) {
    const res = origSelectShop.apply(this, args);
    if (res && typeof res.then === 'function') {
      return res.then((val) => { _rtAfterShopReady(); return val; });
    }
    _rtAfterShopReady();
    return res;
  };
  wrapped._rtWrapped = true;
  window.selectShop = wrapped;
}

_rtWrapSelectShop();

async function _rtBootstrapApp() {
  if (_rtState.isBooted) return;
  _rtState.isBooted = true;

  _rtWrapSelectShop();

  try {
    if (typeof window.loadAppSettings === 'function') {
      await window.loadAppSettings({ force: false });
    }
  } catch (err) {
    console.warn('[realtime] loadAppSettings saat boot gagal:', err);
  }

  _rtApplyBrandingFromConfig();
  _rtInitKeyboardDetector();
  initTooltips();
  setupSupabaseRealtime();
  checkPendingOrdersCount();
  const _hasActiveShop = (typeof activeShopConfig !== 'undefined' && Boolean(activeShopConfig));
  if (!_hasActiveShop && typeof window.restoreSavedShopSession === 'function') {
    window.restoreSavedShopSession();
  } else {
    _rtAfterShopReady();
  }

  window.addEventListener('online', () => {
    _rtToast('success', 'Koneksi kembali online. Menyinkronkan data...');
    syncDataAfterDisconnect();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkAppVersionOnWake({ silent: false });
      checkPendingOrdersCount();
    }
  });

  if (typeof refreshIcons === 'function') refreshIcons();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', _rtBootstrapApp);
} else {
  _rtBootstrapApp();
}

window.fetchBalances = fetchBalances;
window.setupSupabaseRealtime = setupSupabaseRealtime;
window.syncDataAfterDisconnect = syncDataAfterDisconnect;
window.checkPendingOrdersCount = checkPendingOrdersCount;
window.updatePendingNotification = updatePendingNotification;
window.handleNavLainnya = handleNavLainnya;
window.checkAppVersionOnWake = checkAppVersionOnWake;
window.changeTab = changeTab;
window.showMenuAction = showMenuAction;
window.initTooltips = initTooltips;