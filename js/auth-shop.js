// ============================================================================
// js/auth-shop.js
// Pemilih toko dinamis (#shop-selector), loginAdmin berbasis SHA-256 server/DB,
// shortcut admin opsional, identitas adaptif sidebar/mobile, dan skeleton saldo.
// ============================================================================

let _adminShortcutBound = false;
let _authConfigListenerBound = false;

// ============================================================================
// HELPER KONFIGURASI ADMIN & SHORTCUT
// ============================================================================
function isAdminShortcutEnabled() {
  if (typeof getSetting !== 'function') return false;
  const directFlag = getSetting('enable_admin_shortcut', null);
  if (directFlag !== null && directFlag !== undefined) {
    return directFlag === true || String(directFlag).toLowerCase() === 'true';
  }
  const nestedFlag = getSetting('auth_ui_config.shortcut_ctrl_m_enabled', false);
  return nestedFlag === true || String(nestedFlag).toLowerCase() === 'true';
}

function getAdminShopConfig() {
  const shops = (typeof getActiveShops === 'function') ? getActiveShops(true) : [];
  const adminShop = shops.find((s) => s.is_admin);
  if (adminShop) return adminShop;

  const roleName = (typeof getSetting === 'function')
    ? getSetting('auth_ui_config.admin_role_name', 'ADMINISTRATOR')
    : 'ADMINISTRATOR';
  const displayName = (typeof getSetting === 'function')
    ? getSetting('auth_ui_config.admin_display_name', 'Administrator')
    : 'Administrator';
  const subtitle = (typeof getSetting === 'function')
    ? getSetting('auth_ui_config.admin_subtitle', 'Akses Penuh Semua Data')
    : 'Akses Penuh Semua Data';

  return {
    kode: String(roleName).toLowerCase(),
    nama: String(roleName),
    label_tampil: String(displayName),
    alamat: String(subtitle),
    ikon_lucide: 'lock',
    inisial: '',
    warna: 'slate',
    is_admin: true,
    bisa_transaksi: false,
    default_tab: 'stok'
  };
}

function _getShopBadgeHtml(shop, sizeClass = 'w-12 h-12', textClass = 'text-lg') {
  const color = (typeof getThemeColorClasses === 'function')
    ? getThemeColorClasses(shop?.warna || 'blue')
    : { bg: 'bg-blue-600' };

  const inisial = String(shop?.inisial || '').trim();
  const ikon = String(shop?.ikon_lucide || (shop?.is_admin ? 'lock' : 'store')).trim();

  if (inisial) {
    return `<div class="${sizeClass} ${color.bg} text-white rounded-2xl flex items-center justify-center ${textClass} font-black shrink-0 shadow-md">${escapeHtml(inisial.toUpperCase())}</div>`;
  }
  return `<div class="${sizeClass} ${color.bg} text-white rounded-2xl flex items-center justify-center shrink-0 shadow-md"><i data-lucide="${escapeAttr(ikon)}" class="w-5 h-5"></i></div>`;
}

// ============================================================================
// RENDER DINAMIS #shop-selector DARI DATABASE (getActiveShops)
// ============================================================================
function renderShopSelector(options = {}) {
  const container = document.getElementById('shop-selector-list');
  const statusEl = document.getElementById('shop-selector-status');
  const selectorEl = document.getElementById('shop-selector');
  if (!container) return;

  if (typeof applyAppBrandingToDOM === 'function') {
    applyAppBrandingToDOM();
  }

  const shops = (typeof getActiveShops === 'function') ? getActiveShops(true) : [];

  if (!shops.length) {
    const errText = (appConfig && appConfig.lastError)
      ? appConfig.lastError
      : 'Daftar toko belum tersedia. Pastikan tabel "toko" sudah diisi di Supabase.';

    container.innerHTML = [
      '<div class="p-4 rounded-2xl bg-slate-800/90 border border-slate-700 text-center space-y-3">',
      '  <div class="w-11 h-11 rounded-2xl bg-amber-500/15 text-amber-400 mx-auto flex items-center justify-center">',
      '    <i data-lucide="wifi-off" class="w-5 h-5"></i>',
      '  </div>',
      `  <p class="text-xs text-slate-300 leading-relaxed">${escapeHtml(errText)}</p>`,
      '  <button type="button" onclick="reloadShopSelectorConfig()" class="w-full py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-all active:scale-95 flex items-center justify-center gap-2">',
      '    <i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i>',
      '    <span>Coba Muat Ulang</span>',
      '  </button>',
      '</div>'
    ].join('\n');

    if (statusEl) {
      statusEl.textContent = (navigator.onLine === false)
        ? 'Perangkat sedang offline.'
        : 'Menunggu koneksi konfigurasi database.';
      statusEl.classList.remove('hidden');
    }
    if (typeof refreshIcons === 'function') refreshIcons(container);
    return;
  }

  const regularShops = shops.filter((s) => !s.is_admin);
  const adminShops = shops.filter((s) => s.is_admin);

  const renderCard = (shop) => {
    const color = (typeof getThemeColorClasses === 'function')
      ? getThemeColorClasses(shop.warna)
      : { bg: 'bg-blue-600', bgSoft: 'bg-blue-50', text: 'text-blue-600' };

    const isAdmin = Boolean(shop.is_admin);
    const cardClasses = isAdmin
      ? 'w-full group flex items-center gap-3.5 p-3.5 rounded-2xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 hover:border-slate-500 text-left transition-all active:scale-[0.98]'
      : 'w-full group flex items-center gap-3.5 p-4 rounded-2xl bg-white hover:bg-slate-50 border border-slate-200/90 shadow-lg shadow-slate-950/20 text-left transition-all active:scale-[0.98]';

    const titleColor = isAdmin ? 'text-slate-100' : 'text-slate-800';
    const subColor = isAdmin ? 'text-slate-400' : 'text-slate-500';
    const chevronColor = isAdmin ? 'text-slate-500 group-hover:text-slate-200' : 'text-slate-300 group-hover:text-slate-600';
    const badgeTag = isAdmin
      ? '<span class="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded-md bg-slate-700 text-slate-300 text-[9px] font-bold uppercase tracking-wide">Admin</span>'
      : '';

    const clickAttr = isAdmin
      ? `onclick="loginAdmin('${escapeAttr(shop.kode)}')"`
      : `onclick="selectShop('${escapeAttr(shop.kode)}')"`;

    return [
      `<button type="button" ${clickAttr} class="${cardClasses}">`,
      `  ${_getShopBadgeHtml(shop, 'w-12 h-12', 'text-lg')}`,
      '  <div class="flex-1 min-w-0">',
      `    <p class="text-sm font-black ${titleColor} truncate flex items-center">${escapeHtml(shop.label_tampil)}${badgeTag}</p>`,
      `    <p class="text-xs ${subColor} truncate mt-0.5">${escapeHtml(shop.alamat || '-')}</p>`,
      '  </div>',
      `  <i data-lucide="${isAdmin ? 'shield' : 'chevron-right'}" class="w-4 h-4 ${chevronColor} transition-transform group-hover:translate-x-0.5 shrink-0"></i>`,
      '</button>'
    ].join('\n');
  };

  let html = regularShops.map(renderCard).join('\n');
  if (adminShops.length > 0) {
    html += [
      '<div class="pt-2 flex items-center gap-3">',
      '  <span class="h-px flex-1 bg-slate-700/80"></span>',
      '  <span class="text-[10px] font-bold uppercase tracking-widest text-slate-500">Akses Khusus</span>',
      '  <span class="h-px flex-1 bg-slate-700/80"></span>',
      '</div>',
      adminShops.map(renderCard).join('\n')
    ].join('\n');
  }

  container.innerHTML = html;

  if (statusEl) {
    if (appConfig && appConfig.fromCache) {
      statusEl.textContent = 'Menampilkan cache lokal — menyinkronkan data terbaru...';
      statusEl.classList.remove('hidden');
    } else if (appConfig && appConfig.offline) {
      statusEl.textContent = 'Mode offline aktif (menggunakan konfigurasi tersimpan).';
      statusEl.classList.remove('hidden');
    } else {
      statusEl.textContent = '';
      statusEl.classList.add('hidden');
    }
  }

  if (options.show === true && selectorEl) {
    selectorEl.style.display = 'flex';
  }
  if (typeof refreshIcons === 'function') refreshIcons(container);
}

async function reloadShopSelectorConfig() {
  const statusEl = document.getElementById('shop-selector-status');
  if (statusEl) {
    statusEl.textContent = 'Memuat ulang konfigurasi dari server...';
    statusEl.classList.remove('hidden');
  }
  if (typeof refreshAppSettings === 'function') {
    await refreshAppSettings({ force: true });
  }
  renderShopSelector();
}

// ============================================================================
// VERIFIKASI PASSWORD ADMIN (SHA-256 RPC SERVER -> FALLBACK app_settings)
// Tidak ada password maupun hash hardcode di file JavaScript.
// ============================================================================
async function _verifyAdminPasswordHash(plainPassword) {
  if (!plainPassword) return { ok: false, reason: 'empty' };
  if (typeof sha256Hex !== 'function') {
    return { ok: false, reason: 'missing_crypto' };
  }

  const inputHash = String(await sha256Hex(plainPassword)).trim().toLowerCase();

  if (!supabaseClient) {
    return { ok: false, reason: 'offline' };
  }

  // Jalur utama (aman): RPC server-side verify_admin_password()
  try {
    const rpcRes = await supabaseClient.rpc('verify_admin_password', {
      p_password_sha256: inputHash
    });
    if (!rpcRes.error && typeof rpcRes.data === 'boolean') {
      return { ok: rpcRes.data, reason: rpcRes.data ? 'rpc_ok' : 'wrong_password' };
    }
    const errMsg = String(rpcRes.error?.message || '');
    const errCode = String(rpcRes.error?.code || '').toUpperCase();
    const rpcMissing =
      errCode === '42883' ||
      errCode === 'PGRST202' ||
      /could not find the function|does not exist/i.test(errMsg);

    if (!rpcMissing && rpcRes.error) {
      console.warn('[auth-shop] RPC verify_admin_password error:', rpcRes.error);
    }
  } catch (err) {
    console.warn('[auth-shop] Exception RPC verify_admin_password:', err);
  }

  // Fallback: baca hash SHA-256 dari tabel app_settings bila kebijakan RLS mengizinkan
  try {
    const { data, error } = await supabaseClient
      .from('app_settings')
      .select('key, value_json')
      .in('key', ['admin_auth_secret', 'auth_ui_config']);

    if (!error && Array.isArray(data) && data.length > 0) {
      const secretRow = data.find((r) => r.key === 'admin_auth_secret');
      const uiRow = data.find((r) => r.key === 'auth_ui_config');
      const storedHash = String(
        secretRow?.value_json?.admin_password_sha256 ||
        uiRow?.value_json?.admin_password_sha256 ||
        ''
      ).trim().toLowerCase();

      if (storedHash) {
        return { ok: storedHash === inputHash, reason: storedHash === inputHash ? 'table_ok' : 'wrong_password' };
      }
    }
  } catch (err) {
    console.warn('[auth-shop] Fallback query app_settings gagal:', err);
  }

  return { ok: false, reason: 'rpc_missing' };
}

async function loginAdmin(adminKodeOrObj = null) {
  const adminShop = (typeof adminKodeOrObj === 'string' && typeof getShopConfig === 'function')
    ? (getShopConfig(adminKodeOrObj) || getAdminShopConfig())
    : (adminKodeOrObj && typeof adminKodeOrObj === 'object' ? adminKodeOrObj : getAdminShopConfig());

  let password = '';

  if (typeof window !== 'undefined' && window.Swal && typeof window.Swal.fire === 'function') {
    const result = await window.Swal.fire({
      title: adminShop.label_tampil || 'Login Administrator',
      text: 'Masukkan password administrator untuk membuka akses penuh.',
      input: 'password',
      inputPlaceholder: 'Password administrator...',
      inputAttributes: {
        autocapitalize: 'off',
        autocorrect: 'off',
        autocomplete: 'current-password'
      },
      showCancelButton: true,
      confirmButtonText: 'Masuk',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#2563eb',
      customClass: {
        popup: 'rounded-3xl',
        input: 'rounded-xl',
        confirmButton: 'rounded-xl font-bold',
        cancelButton: 'rounded-xl font-bold'
      },
      inputValidator: (value) => {
        if (!value || !String(value).trim()) {
          return 'Password wajib diisi.';
        }
        return null;
      }
    });
    if (!result.isConfirmed) return false;
    password = String(result.value || '');
  } else {
    const prompted = window.prompt(`Masukkan password ${adminShop.label_tampil || 'Administrator'}:`);
    if (prompted === null) return false;
    password = String(prompted);
  }

  if (typeof showLoading === 'function') showLoading('Memverifikasi...');
  let verifyResult = { ok: false, reason: 'unknown' };
  try {
    verifyResult = await _verifyAdminPasswordHash(password);
  } finally {
    if (typeof hideLoading === 'function') hideLoading();
  }

  if (verifyResult.ok) {
    cachedAdminLoginOk = true;
    try {
      localStorage.setItem(STORAGE_KEYS.ADMIN_SESSION, '1');
      if (password && typeof sha256Hex === 'function') {
        const verifiedHash = String(await sha256Hex(password)).trim().toLowerCase();
        sessionStorage.setItem('kasirvip_admin_sha256', verifiedHash);
      }
    } catch (_) {}
    if (typeof toast === 'function') toast('success', `Selamat datang, ${adminShop.label_tampil}!`);
    return selectShop(adminShop.kode, { skipAuth: true });
  }

  if (verifyResult.reason === 'rpc_missing') {
    const msg = 'Verifikasi admin belum aktif di Supabase. Jalankan sql/02_rpc_dan_migrasi_opsional.sql (fungsi verify_admin_password) terlebih dahulu.';
    if (window.Swal) {
      await window.Swal.fire({ icon: 'warning', title: 'Setup SQL Belum Lengkap', text: msg, confirmButtonColor: '#2563eb' });
    } else if (typeof toast === 'function') {
      toast('warning', msg, 4500);
    }
    return false;
  }

  if (verifyResult.reason === 'offline') {
    if (typeof toast === 'function') toast('error', 'Perangkat sedang offline. Login admin butuh koneksi server.');
    return false;
  }

  if (typeof toast === 'function') toast('error', 'Password administrator salah.');
  return false;
}

// ============================================================================
// SELECT SHOP (SIMPAN kode_toko & TERAPKAN KONFIGURASI CABANG)
// ============================================================================
function selectShop(shopIdentifier, options = {}) {
  const shop = (typeof getShopConfig === 'function')
    ? getShopConfig(shopIdentifier)
    : null;

  if (!shop) {
    if (typeof toast === 'function') toast('error', 'Konfigurasi toko tidak ditemukan di database.');
    renderShopSelector({ show: true });
    return false;
  }

  if (shop.is_admin && !options.skipAuth) {
    const hasSession = (() => {
      try { return localStorage.getItem(STORAGE_KEYS.ADMIN_SESSION) === '1'; } catch (_) { return false; }
    })();
    if (!hasSession) {
      return loginAdmin(shop);
    }
  }

  activeShopConfig = shop;
  currentShop = shop.nama;
  isAdminMode = Boolean(shop.is_admin);

  try {
    // Simpan kode_toko sebagai kunci utama & shopName untuk kompatibilitas instan index.html
    localStorage.setItem(STORAGE_KEYS.SHOP_CODE, shop.kode);
    localStorage.setItem(STORAGE_KEYS.SHOP_NAME, shop.nama);
    if (shop.is_admin) {
      localStorage.setItem(STORAGE_KEYS.ADMIN_SESSION, '1');
    } else {
      localStorage.removeItem(STORAGE_KEYS.ADMIN_SESSION);
    }
  } catch (_) {}

  // Atur Mode Pintas berbasis flag DB & preferensi terakhir
  if (shop.pakai_mode_pintas) {
    const savedMode = (() => {
      try { return localStorage.getItem(`${STORAGE_KEYS.MODE_PINTAS}_${shop.kode}`); } catch (_) { return null; }
    })();
    isModePintas = (savedMode === null) ? Boolean(shop.default_mode_pintas) : savedMode === '1';
  } else {
    isModePintas = false;
  }
  document.body.classList.toggle('mode-pintas-active', isModePintas);

  // Sembunyikan overlay pemilih toko
  const selectorEl = document.getElementById('shop-selector');
  if (selectorEl) selectorEl.style.display = 'none';

  // Terapkan default metode cash & filter sesuai cabang
  if (typeof getActualCashMethod === 'function') {
    selectedCashMethod = getActualCashMethod(shop);
    if (!selectedPaymentMethod) {
      selectedPaymentMethod = selectedCashMethod;
    }
  }

  // Reset konteks pelanggan aktif bila berpindah cabang
  if (!options.keepCustomer) {
    activePelangganObj = null;
  }

  if (typeof applyAppBrandingToDOM === 'function') {
    applyAppBrandingToDOM();
  }
  updateIdentityUI();
  showBalanceLoading();

  const targetTab = options.tab || shop.default_tab || (isAdminMode ? 'stok' : 'penjualan');
  if (typeof window.changeTab === 'function' && !options.skipTabChange) {
    window.changeTab(targetTab);
  } else {
    currentTab = targetTab;
    currentView = targetTab;
  }

  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('shopChanged', { detail: { shop } }));
  }

  return true;
}

function restoreSavedShopSession() {
  let savedCode = '';
  let savedName = '';
  try {
    savedCode = localStorage.getItem(STORAGE_KEYS.SHOP_CODE) || '';
    savedName = localStorage.getItem(STORAGE_KEYS.SHOP_NAME) || '';
  } catch (_) {}

  const lookup = savedCode || savedName;
  if (!lookup) {
    renderShopSelector({ show: true });
    return false;
  }

  const shop = (typeof getShopConfig === 'function') ? getShopConfig(lookup) : null;
  if (!shop || shop.is_aktif === false) {
    resetShop(true);
    return false;
  }

  return selectShop(shop.kode, { skipAuth: shop.is_admin, skipTabChange: true });
}

// ============================================================================
// RESET SHOP (LOGOUT / GANTI CABANG)
// ============================================================================
async function resetShop(skipConfirm = false) {
  if (!skipConfirm && typeof window !== 'undefined' && window.Swal && typeof window.Swal.fire === 'function') {
    const res = await window.Swal.fire({
      title: 'Ganti Toko / Akun?',
      text: 'Sesi aktif saat ini akan ditutup dan Anda kembali ke layar pemilihan cabang.',
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Ya, Ganti',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#ef4444',
      customClass: {
        popup: 'rounded-3xl',
        confirmButton: 'rounded-xl font-bold',
        cancelButton: 'rounded-xl font-bold'
      }
    });
    if (!res.isConfirmed) return false;
  }

  try {
    localStorage.removeItem(STORAGE_KEYS.SHOP_CODE);
    localStorage.removeItem(STORAGE_KEYS.SHOP_NAME);
    localStorage.removeItem(STORAGE_KEYS.ADMIN_SESSION);
    sessionStorage.removeItem('kasirvip_admin_sha256');
  } catch (_) {}

  currentShop = '';
  activeShopConfig = null;
  isAdminMode = false;
  isModePintas = false;
  activePelangganObj = null;
  cachedAdminLoginOk = false;

  document.body.classList.remove('mode-pintas-active');
  updateAdminNavVisibility();

  const balEl = document.getElementById('balance-container');
  if (balEl) balEl.innerHTML = '';

  if (typeof applyAppBrandingToDOM === 'function') {
    applyAppBrandingToDOM();
  }
  renderShopSelector({ show: true });
  return true;
}

// ============================================================================
// UPDATE IDENTITY UI (ADAPTIF HEADER MOBILE & SIDEBAR DESKTOP)
// ============================================================================
function updateAdminNavVisibility() {
  const showAdmin = Boolean(isAdminMode || (activeShopConfig && activeShopConfig.is_admin));

  document.querySelectorAll('[data-admin-only="true"]').forEach((el) => {
    const isSidebarBtn = el.classList.contains('sidebar-nav-btn');
    if (showAdmin) {
      el.classList.remove('hidden');
      if (!isSidebarBtn) {
        el.classList.add('flex');
      }
    } else {
      el.classList.add('hidden');
      if (!isSidebarBtn) {
        el.classList.remove('flex');
      }
    }
  });
}

function updateIdentityUI() {
  const shop = activeShopConfig || (typeof getShopConfig === 'function' ? getShopConfig() : null);
  const nameText = shop ? shop.label_tampil : 'Pilih Toko';
  const color = (typeof getThemeColorClasses === 'function')
    ? getThemeColorClasses(shop?.warna || 'slate')
    : { bg: 'bg-slate-700', border: 'border-slate-200' };

  const inisial = String(shop?.inisial || '').trim();
  const ikon = String(shop?.ikon_lucide || (shop?.is_admin ? 'lock' : 'user')).trim();

  // Header ringkas (mobile + kanan atas desktop)
  const headerName = document.getElementById('identity-name');
  const headerIconWrap = document.getElementById('identity-icon-wrapper');
  if (headerName) headerName.textContent = nameText;
  if (headerIconWrap) {
    if (shop && inisial) {
      headerIconWrap.className = `w-7 h-7 flex items-center justify-center ${color.bg} text-white rounded-lg shadow-sm font-black text-xs shrink-0`;
      headerIconWrap.textContent = inisial.toUpperCase();
    } else {
      headerIconWrap.className = `w-7 h-7 flex items-center justify-center ${shop ? color.bg + ' text-white' : 'bg-white text-slate-400 border border-slate-100'} rounded-lg shadow-sm shrink-0`;
      headerIconWrap.innerHTML = `<i data-lucide="${escapeAttr(ikon)}" class="w-3.5 h-3.5"></i>`;
    }
  }

  // Sidebar desktop
  const sideName = document.getElementById('side-identity-name');
  const sideIconWrap = document.getElementById('side-identity-icon-wrapper');
  const sideSubtitle = document.getElementById('side-app-subtitle');
  if (sideName) sideName.textContent = nameText;
  if (sideSubtitle && shop) {
    sideSubtitle.textContent = shop.alamat || shop.label_tampil;
  }
  if (sideIconWrap) {
    if (shop && inisial) {
      sideIconWrap.className = `w-9 h-9 flex items-center justify-center ${color.bg} text-white rounded-xl shadow-sm font-black text-sm shrink-0`;
      sideIconWrap.textContent = inisial.toUpperCase();
    } else {
      sideIconWrap.className = `w-9 h-9 flex items-center justify-center ${shop ? color.bg + ' text-white' : 'bg-slate-100 text-slate-400 border border-slate-200'} rounded-xl shadow-sm shrink-0`;
      sideIconWrap.innerHTML = `<i data-lucide="${escapeAttr(ikon)}" class="w-4 h-4"></i>`;
    }
  }

  updateAdminNavVisibility();
  if (typeof refreshIcons === 'function') refreshIcons();
}

// ============================================================================
// DOMPET SALDO DINAMIS: VISIBILITY PER CABANG & SKELETON LOADING
// ============================================================================
function getVisibleBalanceWallets(shopObj = null) {
  const shop = shopObj || activeShopConfig || (typeof getShopConfig === 'function' ? getShopConfig() : null);
  const allWallets = (typeof getPaymentMethods === 'function')
    ? getPaymentMethods({ walletOnly: true, includeInactive: false })
    : [];

  if (!allWallets.length) return [];

  const allowBendahara = shop ? shop.tampilkan_bendahara !== false : true;
  const keys = (shop && Array.isArray(shop.saldo_tampil_keys)) ? shop.saldo_tampil_keys : [];

  let filtered = allWallets.filter((w) => allowBendahara || !w.is_bendahara);

  if (keys.length > 0) {
    const keySet = new Set(keys.map((k) => String(k).trim().toLowerCase()));
    filtered = filtered.filter((w) => {
      const fKey = String(w.saldo_field_key || '').trim().toLowerCase();
      const dbKey = String(w.nama_db || '').trim().toLowerCase();
      return (fKey && keySet.has(fKey)) || keySet.has(dbKey);
    });
  }

  return filtered;
}

function getWalletDisplayLabel(wallet, shopObj = null) {
  const shop = shopObj || activeShopConfig;
  if (
    shop &&
    shop.default_cash_metode &&
    shop.label_cash_saldo &&
    String(wallet?.nama_db || '').toLowerCase() === String(shop.default_cash_metode).toLowerCase()
  ) {
    return shop.label_cash_saldo;
  }
  return wallet?.label_singkat || wallet?.label_tampil || wallet?.nama_db || '-';
}

function showBalanceLoading() {
  const container = document.getElementById('balance-container');
  if (!container) return;

  const shop = activeShopConfig || (typeof getShopConfig === 'function' ? getShopConfig() : null);
  const wallets = getVisibleBalanceWallets(shop);

  if (!wallets.length) {
    container.innerHTML = [
      '<div class="animate-pulse flex items-center gap-2 overflow-hidden">',
      '  <div class="h-8 w-24 rounded-xl bg-slate-200/80"></div>',
      '  <div class="h-8 w-24 rounded-xl bg-slate-200/80"></div>',
      '  <div class="h-8 w-24 rounded-xl bg-slate-200/80 hidden sm:block"></div>',
      '</div>'
    ].join('\n');
    return;
  }

  const chips = wallets.map((w) => {
    const color = (typeof getThemeColorClasses === 'function')
      ? getThemeColorClasses(w.warna)
      : { bgSoft: 'bg-slate-100', border: 'border-slate-200', textDark: 'text-slate-700' };
    const lbl = getWalletDisplayLabel(w, shop);
    return [
      `<div class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border ${color.bgSoft} ${color.border} shrink-0">`,
      `  <span class="text-[10px] font-black ${color.textDark}">${escapeHtml(lbl)}</span>`,
      '  <span class="inline-block h-3 w-12 rounded bg-slate-300/70"></span>',
      '</div>'
    ].join('\n');
  }).join('\n');

  container.innerHTML = [
    '<div class="animate-pulse flex items-center gap-1.5 sm:gap-2 overflow-x-auto custom-scrollbar py-0.5">',
    chips,
    '</div>'
  ].join('\n');
}

function _getCachedBalancesPayload() {
  if (window.lastBalances && typeof window.lastBalances === 'object' && Object.keys(window.lastBalances).length > 0) {
    return window.lastBalances;
  }
  if (window.balancesData && typeof window.balancesData === 'object' && Object.keys(window.balancesData).length > 0) {
    return window.balancesData;
  }
  if (typeof currentBalances !== 'undefined' && Array.isArray(currentBalances) && currentBalances.length > 0) {
    return { balances: currentBalances };
  }
  if (window.currentBalances && typeof window.currentBalances === 'object' && !Array.isArray(window.currentBalances) && Object.keys(window.currentBalances).length > 0) {
    return window.currentBalances;
  }
  if (typeof saldoMap !== 'undefined' && saldoMap && typeof saldoMap === 'object' && Object.keys(saldoMap).length > 0) {
    return saldoMap;
  }
  return null;
}

function renderBalancesUI(balancesPayload = null) {
  const container = document.getElementById('balance-container');
  if (!container) return;

  const shop = activeShopConfig || (typeof getShopConfig === 'function' ? getShopConfig() : null);
  const wallets = getVisibleBalanceWallets(shop);

  const effectivePayload = (balancesPayload !== null && balancesPayload !== undefined)
    ? balancesPayload
    : _getCachedBalancesPayload();

  const rawMap = {};
  if (effectivePayload && Array.isArray(effectivePayload.balances)) {
    effectivePayload.balances.forEach((b) => {
      if (b.saldo_field_key) rawMap[b.saldo_field_key] = Number(b.saldo || 0);
      if (b.nama_db) rawMap[String(b.nama_db).toLowerCase()] = Number(b.saldo || 0);
    });
  } else if (effectivePayload && effectivePayload.legacy_map && typeof effectivePayload.legacy_map === 'object') {
    Object.assign(rawMap, effectivePayload.legacy_map);
  } else if (effectivePayload && typeof effectivePayload === 'object') {
    Object.assign(rawMap, effectivePayload);
  }

  if (!wallets.length) {
    container.innerHTML = '<span class="text-xs font-bold text-slate-400">Dompet saldo belum dikonfigurasi</span>';
    return;
  }

  const chips = wallets.map((w) => {
    const color = (typeof getThemeColorClasses === 'function')
      ? getThemeColorClasses(w.warna)
      : { bgSoft: 'bg-slate-50', border: 'border-slate-200', text: 'text-slate-600', textDark: 'text-slate-800' };
    const lbl = getWalletDisplayLabel(w, shop);
    const val = (w.saldo_field_key && rawMap[w.saldo_field_key] !== undefined)
      ? Number(rawMap[w.saldo_field_key])
      : Number(rawMap[String(w.nama_db || '').toLowerCase()] ?? 0);

    return [
      `<div title="${escapeAttr(w.label_tampil || w.nama_db)}" class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border ${color.bgSoft} ${color.border} shrink-0">`,
      `  <span class="text-[10px] font-black ${color.text}">${escapeHtml(lbl)}</span>`,
      `  <span class="text-[11px] sm:text-xs font-black font-mono tabular-nums ${val < 0 ? 'text-red-600' : color.textDark}">${formatRupiah(val, false)}</span>`,
      '</div>'
    ].join('\n');
  }).join('\n');

  container.innerHTML = [
    '<div class="flex items-center gap-1.5 sm:gap-2 overflow-x-auto custom-scrollbar py-0.5">',
    chips,
    '</div>'
  ].join('\n');
}

// ============================================================================
// LISTENER SHORTCUT ADMIN (Ctrl+M hanya jika enable_admin_shortcut === true)
// ============================================================================
function _bindAdminShortcut() {
  if (_adminShortcutBound) return;
  _adminShortcutBound = true;

  document.addEventListener('keydown', (event) => {
    if (!isAdminShortcutEnabled()) return;
    if (!event.ctrlKey || event.altKey || event.shiftKey) return;

    const targetKey = String(
      (typeof getSetting === 'function' ? getSetting('auth_ui_config.shortcut_key', 'm') : 'm') || 'm'
    ).trim().toLowerCase();

    if (String(event.key || '').toLowerCase() !== targetKey) return;

    event.preventDefault();
    if (!isAdminMode) {
      loginAdmin();
    }
  });
}

function _bindAuthConfigRefresh() {
  if (_authConfigListenerBound) return;
  _authConfigListenerBound = true;

  window.addEventListener('appConfigUpdated', () => {
    if (currentShop && typeof getShopConfig === 'function') {
      const updated = getShopConfig(localStorage.getItem(STORAGE_KEYS.SHOP_CODE) || currentShop);
      if (updated) {
        activeShopConfig = updated;
        currentShop = updated.nama;
      }
      updateIdentityUI();
      const cachedBalances = _getCachedBalancesPayload();
      if (!cachedBalances) {
        showBalanceLoading();
        if (typeof window.fetchBalances === 'function') {
          window.fetchBalances({ silent: true }).catch(() => {});
        }
      } else {
        renderBalancesUI(cachedBalances);
      }
    } else {
      const selectorEl = document.getElementById('shop-selector');
      if (selectorEl && window.getComputedStyle(selectorEl).display !== 'none') {
        renderShopSelector();
      }
    }
  });
}

_bindAdminShortcut();
_bindAuthConfigRefresh();