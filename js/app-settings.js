// ============================================================================
// js/app-settings.js
// Pengelola konfigurasi dinamis dari Supabase (toko, metode_pembayaran, app_settings).
// Dilengkapi cache localStorage instan, auto-refresh background, & fallback ramah.
// ============================================================================

const CONFIG_REFRESH_MIN_INTERVAL_MS = 10000;
let _appConfigRefreshPromise = null;
let _lastConfigAttemptMs = 0;

// Peta token warna statis Tailwind (aman untuk Play CDN tanpa JIT scan)
const THEME_COLOR_MAP = Object.freeze({
  blue: {
    bg: 'bg-blue-600',
    bgHover: 'hover:bg-blue-700',
    bgSoft: 'bg-blue-50',
    bgLight: 'bg-blue-100',
    text: 'text-blue-600',
    textDark: 'text-blue-700',
    border: 'border-blue-200',
    borderStrong: 'border-blue-500',
    ring: 'focus:ring-blue-500',
    shadow: 'shadow-blue-500/25',
    badge: 'bg-blue-100 text-blue-700 border-blue-200',
    peerChecked: 'peer-checked:bg-blue-600 peer-checked:text-white peer-checked:border-blue-600 peer-checked:shadow-md peer-checked:shadow-blue-500/20'
  },
  orange: {
    bg: 'bg-orange-500',
    bgHover: 'hover:bg-orange-600',
    bgSoft: 'bg-orange-50',
    bgLight: 'bg-orange-100',
    text: 'text-orange-600',
    textDark: 'text-orange-700',
    border: 'border-orange-200',
    borderStrong: 'border-orange-500',
    ring: 'focus:ring-orange-500',
    shadow: 'shadow-orange-500/25',
    badge: 'bg-orange-100 text-orange-700 border-orange-200',
    peerChecked: 'peer-checked:bg-orange-500 peer-checked:text-white peer-checked:border-orange-500 peer-checked:shadow-md peer-checked:shadow-orange-500/20'
  },
  purple: {
    bg: 'bg-purple-600',
    bgHover: 'hover:bg-purple-700',
    bgSoft: 'bg-purple-50',
    bgLight: 'bg-purple-100',
    text: 'text-purple-600',
    textDark: 'text-purple-700',
    border: 'border-purple-200',
    borderStrong: 'border-purple-500',
    ring: 'focus:ring-purple-500',
    shadow: 'shadow-purple-500/25',
    badge: 'bg-purple-100 text-purple-700 border-purple-200',
    peerChecked: 'peer-checked:bg-purple-600 peer-checked:text-white peer-checked:border-purple-600 peer-checked:shadow-md peer-checked:shadow-purple-500/20'
  },
  emerald: {
    bg: 'bg-emerald-600',
    bgHover: 'hover:bg-emerald-700',
    bgSoft: 'bg-emerald-50',
    bgLight: 'bg-emerald-100',
    text: 'text-emerald-600',
    textDark: 'text-emerald-700',
    border: 'border-emerald-200',
    borderStrong: 'border-emerald-500',
    ring: 'focus:ring-emerald-500',
    shadow: 'shadow-emerald-500/25',
    badge: 'bg-emerald-100 text-emerald-700 border-emerald-200',
    peerChecked: 'peer-checked:bg-emerald-600 peer-checked:text-white peer-checked:border-emerald-600 peer-checked:shadow-md peer-checked:shadow-emerald-500/20'
  },
  green: {
    bg: 'bg-green-600',
    bgHover: 'hover:bg-green-700',
    bgSoft: 'bg-green-50',
    bgLight: 'bg-green-100',
    text: 'text-green-600',
    textDark: 'text-green-700',
    border: 'border-green-200',
    borderStrong: 'border-green-500',
    ring: 'focus:ring-green-500',
    shadow: 'shadow-green-500/25',
    badge: 'bg-green-100 text-green-700 border-green-200',
    peerChecked: 'peer-checked:bg-green-600 peer-checked:text-white peer-checked:border-green-600 peer-checked:shadow-md peer-checked:shadow-green-500/20'
  },
  amber: {
    bg: 'bg-amber-500',
    bgHover: 'hover:bg-amber-600',
    bgSoft: 'bg-amber-50',
    bgLight: 'bg-amber-100',
    text: 'text-amber-600',
    textDark: 'text-amber-700',
    border: 'border-amber-200',
    borderStrong: 'border-amber-500',
    ring: 'focus:ring-amber-500',
    shadow: 'shadow-amber-500/25',
    badge: 'bg-amber-100 text-amber-700 border-amber-200',
    peerChecked: 'peer-checked:bg-amber-500 peer-checked:text-white peer-checked:border-amber-500 peer-checked:shadow-md peer-checked:shadow-amber-500/20'
  },
  red: {
    bg: 'bg-red-600',
    bgHover: 'hover:bg-red-700',
    bgSoft: 'bg-red-50',
    bgLight: 'bg-red-100',
    text: 'text-red-600',
    textDark: 'text-red-700',
    border: 'border-red-200',
    borderStrong: 'border-red-500',
    ring: 'focus:ring-red-500',
    shadow: 'shadow-red-500/25',
    badge: 'bg-red-100 text-red-700 border-red-200',
    peerChecked: 'peer-checked:bg-red-600 peer-checked:text-white peer-checked:border-red-600 peer-checked:shadow-md peer-checked:shadow-red-500/20'
  },
  rose: {
    bg: 'bg-rose-600',
    bgHover: 'hover:bg-rose-700',
    bgSoft: 'bg-rose-50',
    bgLight: 'bg-rose-100',
    text: 'text-rose-600',
    textDark: 'text-rose-700',
    border: 'border-rose-200',
    borderStrong: 'border-rose-500',
    ring: 'focus:ring-rose-500',
    shadow: 'shadow-rose-500/25',
    badge: 'bg-rose-100 text-rose-700 border-rose-200',
    peerChecked: 'peer-checked:bg-rose-600 peer-checked:text-white peer-checked:border-rose-600 peer-checked:shadow-md peer-checked:shadow-rose-500/20'
  },
  indigo: {
    bg: 'bg-indigo-600',
    bgHover: 'hover:bg-indigo-700',
    bgSoft: 'bg-indigo-50',
    bgLight: 'bg-indigo-100',
    text: 'text-indigo-600',
    textDark: 'text-indigo-700',
    border: 'border-indigo-200',
    borderStrong: 'border-indigo-500',
    ring: 'focus:ring-indigo-500',
    shadow: 'shadow-indigo-500/25',
    badge: 'bg-indigo-100 text-indigo-700 border-indigo-200',
    peerChecked: 'peer-checked:bg-indigo-600 peer-checked:text-white peer-checked:border-indigo-600 peer-checked:shadow-md peer-checked:shadow-indigo-500/20'
  },
  cyan: {
    bg: 'bg-cyan-600',
    bgHover: 'hover:bg-cyan-700',
    bgSoft: 'bg-cyan-50',
    bgLight: 'bg-cyan-100',
    text: 'text-cyan-600',
    textDark: 'text-cyan-700',
    border: 'border-cyan-200',
    borderStrong: 'border-cyan-500',
    ring: 'focus:ring-cyan-500',
    shadow: 'shadow-cyan-500/25',
    badge: 'bg-cyan-100 text-cyan-700 border-cyan-200',
    peerChecked: 'peer-checked:bg-cyan-600 peer-checked:text-white peer-checked:border-cyan-600 peer-checked:shadow-md peer-checked:shadow-cyan-500/20'
  },
  teal: {
    bg: 'bg-teal-600',
    bgHover: 'hover:bg-teal-700',
    bgSoft: 'bg-teal-50',
    bgLight: 'bg-teal-100',
    text: 'text-teal-600',
    textDark: 'text-teal-700',
    border: 'border-teal-200',
    borderStrong: 'border-teal-500',
    ring: 'focus:ring-teal-500',
    shadow: 'shadow-teal-500/25',
    badge: 'bg-teal-100 text-teal-700 border-teal-200',
    peerChecked: 'peer-checked:bg-teal-600 peer-checked:text-white peer-checked:border-teal-600 peer-checked:shadow-md peer-checked:shadow-teal-500/20'
  },
  pink: {
    bg: 'bg-pink-600',
    bgHover: 'hover:bg-pink-700',
    bgSoft: 'bg-pink-50',
    bgLight: 'bg-pink-100',
    text: 'text-pink-600',
    textDark: 'text-pink-700',
    border: 'border-pink-200',
    borderStrong: 'border-pink-500',
    ring: 'focus:ring-pink-500',
    shadow: 'shadow-pink-500/25',
    badge: 'bg-pink-100 text-pink-700 border-pink-200',
    peerChecked: 'peer-checked:bg-pink-600 peer-checked:text-white peer-checked:border-pink-600 peer-checked:shadow-md peer-checked:shadow-pink-500/20'
  },
  slate: {
    bg: 'bg-slate-700',
    bgHover: 'hover:bg-slate-800',
    bgSoft: 'bg-slate-100',
    bgLight: 'bg-slate-200',
    text: 'text-slate-600',
    textDark: 'text-slate-800',
    border: 'border-slate-300',
    borderStrong: 'border-slate-600',
    ring: 'focus:ring-slate-500',
    shadow: 'shadow-slate-500/25',
    badge: 'bg-slate-100 text-slate-700 border-slate-300',
    peerChecked: 'peer-checked:bg-slate-700 peer-checked:text-white peer-checked:border-slate-700 peer-checked:shadow-md peer-checked:shadow-slate-500/20'
  }
});

function getThemeColorClasses(colorToken) {
  const key = String(colorToken || 'blue').trim().toLowerCase();
  return THEME_COLOR_MAP[key] || THEME_COLOR_MAP.blue;
}

function _safeReadCache() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.APP_CONFIG_CACHE);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch (err) {
    return null;
  }
}

function _safeWriteCache(payload) {
  try {
    localStorage.setItem(STORAGE_KEYS.APP_CONFIG_CACHE, JSON.stringify(payload));
  } catch (err) {
    console.warn('[app-settings] Gagal menyimpan cache localStorage:', err);
  }
}

function _sortByUrutan(list) {
  return [...(Array.isArray(list) ? list : [])].sort((a, b) => {
    const ua = Number(a?.urutan ?? 999);
    const ub = Number(b?.urutan ?? 999);
    if (ua !== ub) return ua - ub;
    return Number(a?.id ?? 0) - Number(b?.id ?? 0);
  });
}

function _ensureArray(val, fallback = []) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : fallback;
    } catch (_) {
      return fallback;
    }
  }
  return fallback;
}

function _normalizeShopRow(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    ...row,
    kode: String(row.kode || '').trim(),
    nama: String(row.nama || '').trim(),
    label_tampil: String(row.label_tampil || row.nama || '').trim(),
    alamat: String(row.alamat || '').trim(),
    tagline_nota: String(row.tagline_nota || '').trim(),
    logo_url: row.logo_url ? String(row.logo_url).trim() : '',
    inisial: row.inisial ? String(row.inisial).trim() : '',
    ikon_lucide: row.ikon_lucide ? String(row.ikon_lucide).trim() : '',
    warna: String(row.warna || 'blue').trim().toLowerCase(),
    is_admin: Boolean(row.is_admin),
    bisa_transaksi: row.bisa_transaksi !== false,
    pakai_mode_pintas: Boolean(row.pakai_mode_pintas),
    default_mode_pintas: Boolean(row.default_mode_pintas),
    tampilkan_jenis_orderan: row.tampilkan_jenis_orderan !== false,
    pakai_inisial_pelanggan: row.pakai_inisial_pelanggan !== false,
    format_judul_resi: Boolean(row.format_judul_resi),
    tampilkan_bendahara: row.tampilkan_bendahara !== false,
    lihat_kata_tersembunyi: Boolean(row.lihat_kata_tersembunyi),
    default_cash_metode: row.default_cash_metode ? String(row.default_cash_metode).trim() : '',
    label_cash_saldo: String(row.label_cash_saldo || 'C:').trim(),
    saldo_tampil_keys: _ensureArray(row.saldo_tampil_keys, []),
    filter_kategori_keys: _ensureArray(row.filter_kategori_keys, []),
    filter_metode_keys: _ensureArray(row.filter_metode_keys, []),
    transfer_metode_keys: _ensureArray(row.transfer_metode_keys, []),
    default_tab: String(row.default_tab || 'penjualan').trim(),
    urutan: Number(row.urutan ?? 10),
    is_aktif: row.is_aktif !== false
  };
}

function _normalizeMethodRow(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    ...row,
    nama_db: String(row.nama_db || '').trim(),
    label_tampil: String(row.label_tampil || row.nama_db || '').trim(),
    label_filter: String(row.label_filter || row.label_tampil || row.nama_db || '').trim(),
    label_singkat: row.label_singkat ? String(row.label_singkat).trim() : '',
    label_transfer: row.label_transfer ? String(row.label_transfer).trim() : '',
    form_group_key: row.form_group_key ? String(row.form_group_key).trim() : '',
    tipe: String(row.tipe || 'cash').trim().toLowerCase(),
    saldo_field_key: row.saldo_field_key ? String(row.saldo_field_key).trim() : '',
    punya_dompet_saldo: Boolean(row.punya_dompet_saldo),
    masuk_total_kasir: Boolean(row.masuk_total_kasir),
    is_bendahara: Boolean(row.is_bendahara),
    butuh_referensi: Boolean(row.butuh_referensi),
    label_referensi: row.label_referensi ? String(row.label_referensi).trim() : '',
    tampil_di_form_bayar: Boolean(row.tampil_di_form_bayar),
    tampil_di_filter_riwayat: Boolean(row.tampil_di_filter_riwayat),
    tampil_di_transfer: Boolean(row.tampil_di_transfer),
    warna: String(row.warna || 'blue').trim().toLowerCase(),
    ikon_lucide: String(row.ikon_lucide || 'wallet').trim(),
    urutan: Number(row.urutan ?? 10),
    is_aktif: row.is_aktif !== false
  };
}

function _friendlyDbError(err, tableName) {
  if (!err) return '';
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || err || '');
  if (code === '42P01' || code === 'PGRST205' || /does not exist|could not find the table/i.test(msg)) {
    return `Tabel "${tableName}" belum tersedia di Supabase. Jalankan sql/01_skema_pengaturan_dinamis.sql terlebih dahulu.`;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'Perangkat sedang offline. Menampilkan konfigurasi tersimpan.';
  }
  if (/failed to fetch|network|timeout/i.test(msg)) {
    return `Gagal terhubung ke server untuk memuat "${tableName}". Periksa koneksi internet Anda.`;
  }
  return `Gagal memuat tabel "${tableName}": ${msg}`;
}

function _syncGlobalConfigAliases() {
  tokoList = appConfig.toko;
  metodePembayaranList = appConfig.metodePembayaran;
  window.appConfig = appConfig;

  const brandVersion = getSetting('branding.app_version', '');
  if (brandVersion) {
    CURRENT_APP_VERSION = String(brandVersion);
  }

  const storedShop = currentShop || (() => {
    try { return localStorage.getItem(STORAGE_KEYS.SHOP_NAME) || ''; } catch (_) { return ''; }
  })();
  if (storedShop) {
    activeShopConfig = getShopConfig(storedShop);
  }
}

function _dispatchConfigUpdated(source) {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('appConfigUpdated', {
      detail: {
        source: source || 'refresh',
        config: appConfig
      }
    }));
  }
}

function applyAppBrandingToDOM() {
  if (typeof document === 'undefined') return;

  const appTitle = getSetting('branding.app_title', '');
  const themeColor = getSetting('branding.theme_color', '');
  const creatorLabel = getSetting('branding.creator_label', '');
  const versionText = getSetting('branding.app_version', CURRENT_APP_VERSION);
  const logoUrl = getLogoUrl(activeShopConfig || currentShop || null);

  if (appTitle) {
    document.title = appTitle;
    const appleTitle = document.querySelector('meta[name="apple-mobile-web-app-title"]');
    if (appleTitle) appleTitle.setAttribute('content', appTitle);
    const sideTitle = document.getElementById('side-app-title');
    if (sideTitle) sideTitle.textContent = appTitle;
  }

  if (themeColor) {
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', themeColor);
    document.documentElement.style.setProperty('--app-primary', themeColor);
  }

  const sideCreator = document.getElementById('side-creator-label');
  if (sideCreator && creatorLabel) {
    sideCreator.textContent = creatorLabel;
  }

  const versionEl = document.getElementById('app-version-display');
  if (versionEl && versionText) {
    versionEl.textContent = `v${versionText}`;
  }

  const selectorFooter = document.getElementById('shop-selector-footer');
  if (selectorFooter) {
    const parts = [creatorLabel, versionText ? `v${versionText}` : ''].filter(Boolean);
    selectorFooter.textContent = parts.join(' • ');
  }

  // Logo hanya dirender jika tersedia di database (fallback ikon Lucide store)
  const applyLogoToBox = (el, fallbackIconSize) => {
    if (!el) return;
    if (logoUrl) {
      el.innerHTML = '';
      const img = document.createElement('img');
      img.src = logoUrl;
      img.alt = appTitle || 'Logo';
      img.className = 'w-full h-full object-cover';
      img.onerror = () => {
        el.innerHTML = `<i data-lucide="store" class="${fallbackIconSize} text-white"></i>`;
        if (typeof refreshIcons === 'function') refreshIcons(el);
      };
      el.appendChild(img);
    } else if (!el.querySelector('svg') && !el.querySelector('[data-lucide]')) {
      el.innerHTML = `<i data-lucide="store" class="${fallbackIconSize} text-white"></i>`;
      if (typeof refreshIcons === 'function') refreshIcons(el);
    }
  };

  applyLogoToBox(document.getElementById('shop-selector-logo'), 'w-10 h-10');
  applyLogoToBox(document.getElementById('side-brand-logo'), 'w-5 h-5');
}

function _hydrateFromCache() {
  const cached = _safeReadCache();
  if (!cached) return false;

  const hasData =
    (Array.isArray(cached.toko) && cached.toko.length > 0) ||
    (Array.isArray(cached.metodePembayaran) && cached.metodePembayaran.length > 0) ||
    (cached.settings && typeof cached.settings === 'object' && Object.keys(cached.settings).length > 0);

  if (!hasData) return false;

  appConfig.toko = _sortByUrutan((cached.toko || []).map(_normalizeShopRow).filter(Boolean));
  appConfig.metodePembayaran = _sortByUrutan((cached.metodePembayaran || []).map(_normalizeMethodRow).filter(Boolean));
  appConfig.settings = (cached.settings && typeof cached.settings === 'object') ? cached.settings : {};
  appConfig.lastSyncedAt = cached.lastSyncedAt || null;
  appConfig.loaded = true;
  appConfig.fromCache = true;

  _syncGlobalConfigAliases();
  applyAppBrandingToDOM();
  return true;
}

async function refreshAppSettings(options = {}) {
  const { silent = false, background = false } = options;

  if (_appConfigRefreshPromise) {
    return _appConfigRefreshPromise;
  }

  const now = Date.now();
  if (background && now - _lastConfigAttemptMs < CONFIG_REFRESH_MIN_INTERVAL_MS && appConfig.loaded && !appConfig.fromCache) {
    return appConfig;
  }
  _lastConfigAttemptMs = now;

  isRefreshingConfig = true;

  _appConfigRefreshPromise = (async () => {
    try {
      if (!supabaseClient) {
        appConfig.offline = true;
        isSupabaseConnected = false;
        appConfig.lastError = 'Koneksi Supabase belum tersedia (offline atau library CDN gagal dimuat).';
        _syncGlobalConfigAliases();
        if (!silent) console.warn('[app-settings]', appConfig.lastError);
        _dispatchConfigUpdated('offline');
        return appConfig;
      }

      const [tokoRes, metodeRes, settingsRes] = await Promise.allSettled([
        supabaseClient
          .from('toko')
          .select('*')
          .order('urutan', { ascending: true })
          .order('id', { ascending: true }),
        supabaseClient
          .from('metode_pembayaran')
          .select('*')
          .order('urutan', { ascending: true })
          .order('id', { ascending: true }),
        supabaseClient
          .from('app_settings')
          .select('key, kategori, deskripsi, value_json, is_public, updated_at')
          .eq('is_public', true)
      ]);

      const tableErrors = {};
      let successCount = 0;

      // 1. Proses tabel toko
      if (tokoRes.status === 'fulfilled' && !tokoRes.value.error) {
        successCount++;
        const rows = Array.isArray(tokoRes.value.data) ? tokoRes.value.data : [];
        if (rows.length > 0) {
          appConfig.toko = _sortByUrutan(rows.map(_normalizeShopRow).filter(Boolean));
        } else if (!appConfig.toko.length) {
          tableErrors.toko = 'Tabel "toko" masih kosong. Jalankan seed di sql/01_skema_pengaturan_dinamis.sql.';
        }
      } else {
        const errObj = tokoRes.status === 'rejected' ? tokoRes.reason : tokoRes.value.error;
        tableErrors.toko = _friendlyDbError(errObj, 'toko');
      }

      // 2. Proses tabel metode_pembayaran
      if (metodeRes.status === 'fulfilled' && !metodeRes.value.error) {
        successCount++;
        const rows = Array.isArray(metodeRes.value.data) ? metodeRes.value.data : [];
        if (rows.length > 0) {
          appConfig.metodePembayaran = _sortByUrutan(rows.map(_normalizeMethodRow).filter(Boolean));
        } else if (!appConfig.metodePembayaran.length) {
          tableErrors.metode_pembayaran = 'Tabel "metode_pembayaran" masih kosong. Jalankan seed di sql/01_skema_pengaturan_dinamis.sql.';
        }
      } else {
        const errObj = metodeRes.status === 'rejected' ? metodeRes.reason : metodeRes.value.error;
        tableErrors.metode_pembayaran = _friendlyDbError(errObj, 'metode_pembayaran');
      }

      // 3. Proses tabel app_settings
      if (settingsRes.status === 'fulfilled' && !settingsRes.value.error) {
        successCount++;
        const rows = Array.isArray(settingsRes.value.data) ? settingsRes.value.data : [];
        if (rows.length > 0) {
          const map = {};
          rows.forEach((row) => {
            if (row && row.key) {
              map[String(row.key)] = row.value_json;
            }
          });
          appConfig.settings = map;
        } else if (!Object.keys(appConfig.settings || {}).length) {
          tableErrors.app_settings = 'Tabel "app_settings" masih kosong. Jalankan seed di sql/01_skema_pengaturan_dinamis.sql.';
        }
      } else {
        const errObj = settingsRes.status === 'rejected' ? settingsRes.reason : settingsRes.value.error;
        tableErrors.app_settings = _friendlyDbError(errObj, 'app_settings');
      }

      appConfig.tableErrors = tableErrors;

      if (successCount > 0) {
        isSupabaseConnected = true;
        appConfig.offline = false;
        appConfig.loaded = true;
        appConfig.fromCache = false;
        appConfig.lastSyncedAt = new Date().toISOString();
        const errList = Object.values(tableErrors).filter(Boolean);
        appConfig.lastError = errList.length > 0 ? errList[0] : null;

        _safeWriteCache({
          toko: appConfig.toko,
          metodePembayaran: appConfig.metodePembayaran,
          settings: appConfig.settings,
          lastSyncedAt: appConfig.lastSyncedAt
        });
      } else {
        appConfig.offline = true;
        isSupabaseConnected = false;
        const firstErr = Object.values(tableErrors).find(Boolean) || 'Gagal memuat konfigurasi dari Supabase.';
        appConfig.lastError = firstErr;
      }

      _syncGlobalConfigAliases();
      applyAppBrandingToDOM();
      _dispatchConfigUpdated(successCount > 0 ? (background ? 'background-refresh' : 'refresh') : 'error');

      if (!silent && appConfig.lastError) {
        console.warn('[app-settings]', appConfig.lastError, tableErrors);
      }

      return appConfig;
    } catch (err) {
      appConfig.offline = true;
      appConfig.lastError = _friendlyDbError(err, 'konfigurasi');
      _syncGlobalConfigAliases();
      if (!silent) console.warn('[app-settings] Exception:', err);
      _dispatchConfigUpdated('error');
      return appConfig;
    } finally {
      isRefreshingConfig = false;
      _appConfigRefreshPromise = null;
    }
  })();

  return _appConfigRefreshPromise;
}

async function loadAppSettings(options = {}) {
  const { force = false, silent = false } = options;
  const hasCache = _hydrateFromCache();

  if (hasCache && !force) {
    // Kembalikan cache instan, lalu perbarui otomatis di belakang layar
    refreshAppSettings({ silent: true, background: true }).catch(() => {});
    return appConfig;
  }

  return refreshAppSettings({ force, silent, background: false });
}

// ============================================================================
// HELPER PEMBACA KONFIGURASI DINAMIS
// ============================================================================

function getSetting(keyPath, defaultValue = null) {
  if (!keyPath || typeof keyPath !== 'string') return defaultValue;
  const settings = appConfig && appConfig.settings ? appConfig.settings : {};

  if (Object.prototype.hasOwnProperty.call(settings, keyPath)) {
    return settings[keyPath] !== undefined && settings[keyPath] !== null
      ? settings[keyPath]
      : defaultValue;
  }

  const parts = keyPath.split('.').filter(Boolean);
  if (!parts.length) return defaultValue;

  let current = settings[parts[0]];
  if (current === undefined || current === null) return defaultValue;

  for (let i = 1; i < parts.length; i++) {
    if (typeof current === 'object' && current !== null && Object.prototype.hasOwnProperty.call(current, parts[i])) {
      current = current[parts[i]];
    } else {
      return defaultValue;
    }
  }

  return current !== undefined && current !== null ? current : defaultValue;
}

function getActiveShops(includeAdmin = true) {
  const list = _sortByUrutan(appConfig.toko || []).filter((t) => t && t.is_aktif !== false);
  return includeAdmin ? list : list.filter((t) => !t.is_admin);
}

function getShopConfig(nameOrCode = null) {
  const list = appConfig.toko || [];
  if (!list.length) return null;

  let lookup = '';
  if (nameOrCode && typeof nameOrCode === 'object') {
    lookup = String(nameOrCode.kode || nameOrCode.nama || '').trim();
  } else if (typeof nameOrCode === 'string' && nameOrCode.trim()) {
    lookup = nameOrCode.trim();
  } else {
    lookup = String(currentShop || (() => {
      try { return localStorage.getItem(STORAGE_KEYS.SHOP_NAME) || ''; } catch (_) { return ''; }
    })()).trim();
  }

  if (!lookup) return null;
  const needle = lookup.toLowerCase();

  return (
    list.find((t) => String(t.nama || '').trim().toLowerCase() === needle) ||
    list.find((t) => String(t.kode || '').trim().toLowerCase() === needle) ||
    list.find((t) => String(t.label_tampil || '').trim().toLowerCase() === needle) ||
    null
  );
}

function getPaymentMethods(options = {}) {
  const opts = typeof options === 'string' ? { tipe: options } : (options || {});
  const includeInactive = Boolean(opts.includeInactive);
  const includeBendahara = opts.includeBendahara !== false;
  const formOnly = Boolean(opts.formOnly || opts.tampilDiFormBayar);
  const filterOnly = Boolean(opts.filterOnly || opts.tampilDiFilterRiwayat);
  const transferOnly = Boolean(opts.transferOnly || opts.tampilDiTransfer);
  const walletOnly = Boolean(opts.walletOnly || opts.punyaDompetSaldo);

  let tipeList = null;
  if (opts.tipe) {
    tipeList = (Array.isArray(opts.tipe) ? opts.tipe : [opts.tipe]).map((x) => String(x).toLowerCase());
  }

  let allowedSet = null;
  if (Array.isArray(opts.keys) && opts.keys.length > 0) {
    allowedSet = new Set(opts.keys.map((k) => String(k).trim().toLowerCase()));
  }

  return _sortByUrutan(appConfig.metodePembayaran || []).filter((m) => {
    if (!m) return false;
    if (!includeInactive && m.is_aktif === false) return false;
    if (!includeBendahara && m.is_bendahara) return false;
    if (formOnly && !m.tampil_di_form_bayar) return false;
    if (filterOnly && !m.tampil_di_filter_riwayat) return false;
    if (transferOnly && !m.tampil_di_transfer) return false;
    if (walletOnly && !m.punya_dompet_saldo) return false;
    if (tipeList && !tipeList.includes(String(m.tipe || '').toLowerCase())) return false;
    if (allowedSet) {
      const dbMatch = allowedSet.has(String(m.nama_db || '').trim().toLowerCase());
      const grpMatch = m.form_group_key && allowedSet.has(String(m.form_group_key).trim().toLowerCase());
      const lblMatch = allowedSet.has(String(m.label_tampil || '').trim().toLowerCase());
      if (!dbMatch && !grpMatch && !lblMatch) return false;
    }
    return true;
  });
}

function getActualCashMethod(shopNameOrObj = null) {
  const shop = getShopConfig(shopNameOrObj);
  const allActive = getPaymentMethods({ includeInactive: false });

  if (shop && shop.default_cash_metode) {
    const match = allActive.find(
      (m) => m.nama_db.toLowerCase() === shop.default_cash_metode.toLowerCase()
    );
    if (match) return match.nama_db;
    console.warn(`[app-settings] default_cash_metode "${shop.default_cash_metode}" untuk "${shop.kode}" belum terdaftar/aktif di metode_pembayaran.`);
    return shop.default_cash_metode;
  }

  // Toko non-admin tidak boleh diam-diam jatuh ke Cash toko lain
  if (shop && !shop.is_admin) {
    const shopLabel = String(shop.label_tampil || shop.nama || '').trim().toLowerCase();
    if (shopLabel) {
      const matchByName = allActive.find(
        (m) => m.tipe === 'cash' && m.nama_db.toLowerCase().includes(shopLabel)
      );
      if (matchByName) return matchByName.nama_db;
    }
    return '';
  }

  const firstCash = allActive.find((m) => m.tipe === 'cash');
  return firstCash ? firstCash.nama_db : '';
}

function getFilterCategories(shopNameOrObj = null) {
  const shop = getShopConfig(shopNameOrObj);
  if (shop && Array.isArray(shop.filter_kategori_keys) && shop.filter_kategori_keys.length > 0) {
    return [...shop.filter_kategori_keys];
  }
  const master = getSetting('filter_kategori_master.semua_opsi', null);
  if (Array.isArray(master) && master.length > 0) {
    return [...master];
  }
  return ['SEMUA', 'MASUK', 'KELUAR', 'PENJUALAN', 'OPERASIONAL', 'STOK', 'ALAT'];
}

function getOrderTypes() {
  const raw = getSetting('jenis_orderan', []);
  if (!Array.isArray(raw) || raw.length === 0) {
    return [{ kode: 'LAIN-LAIN', label: 'LAIN-LAIN', regex: null, tarif_bonus: 0, is_default: true }];
  }
  return raw
    .filter((item) => item && typeof item === 'object' && item.kode)
    .map((item) => ({
      kode: String(item.kode).trim().toUpperCase(),
      label: String(item.label || item.kode).trim(),
      regex: item.regex ? String(item.regex) : null,
      tarif_bonus: Number(item.tarif_bonus || 0),
      is_default: Boolean(item.is_default)
    }));
}

function getLogoUrl(shopNameOrObj = null) {
  // Paksa logo tampilan awal & sidebar memakai icon-512x512.png
  return 'icon-512x512.png?v=20261221-vip1';
}

function isAppConfigReady() {
  return Boolean(appConfig.loaded && appConfig.toko.length > 0 && appConfig.metodePembayaran.length > 0);
}

function getAppConfigStatus() {
  return {
    loaded: appConfig.loaded,
    ready: isAppConfigReady(),
    fromCache: appConfig.fromCache,
    offline: appConfig.offline,
    lastSyncedAt: appConfig.lastSyncedAt,
    lastError: appConfig.lastError,
    tableErrors: { ...(appConfig.tableErrors || {}) },
    counts: {
      toko: appConfig.toko.length,
      metodePembayaran: appConfig.metodePembayaran.length,
      settings: Object.keys(appConfig.settings || {}).length
    }
  };
}

// ============================================================================
// SHA-256 HEX (Web Crypto API + Fallback Pure-JS untuk HTTP LAN non-localhost)
// ============================================================================
function _encodeUtf8Bytes(str) {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str);
  }
  const utf8 = unescape(encodeURIComponent(str));
  const out = new Uint8Array(utf8.length);
  for (let i = 0; i < utf8.length; i++) out[i] = utf8.charCodeAt(i);
  return out;
}

function _sha256PureJs(input) {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ]);

  const bytes = _encodeUtf8Bytes(String(input ?? ''));
  const bitLen = bytes.length * 8;
  const totalLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const hiBits = Math.floor(bitLen / 0x100000000);
  const loBits = bitLen >>> 0;
  view.setUint32(totalLen - 8, hiBits, false);
  view.setUint32(totalLen - 4, loBits, false);

  const rotr = (n, x) => (x >>> n) | (x << (32 - n));
  const w = new Uint32Array(64);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(7, w[i - 15]) ^ rotr(18, w[i - 15]) ^ (w[i - 15] >>> 3);
      const s1 = rotr(17, w[i - 2]) ^ rotr(19, w[i - 2]) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ ((~e) & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  return Array.from(H).map((v) => v.toString(16).padStart(8, '0')).join('');
}

async function sha256Hex(plainText) {
  const text = String(plainText ?? '');
  try {
    if (typeof window !== 'undefined' && window.crypto && window.crypto.subtle && typeof window.crypto.subtle.digest === 'function') {
      const data = _encodeUtf8Bytes(text);
      const hashBuffer = await window.crypto.subtle.digest('SHA-256', data);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch (_) {
    // Fallback otomatis ke pure-JS SHA-256
  }
  return _sha256PureJs(text);
}

// Auto-refresh ringan saat koneksi perangkat kembali online
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    refreshAppSettings({ silent: true, background: true }).catch(() => {});
  });
}