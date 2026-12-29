// ============================================================================
// js/riwayat.js
// Bagian 1/2: State, konfigurasi dinamis dari DB, filter kata sensitif,
//             initRiwayatStructure responsif, fetchTransactions chunking 1000,
//             setFilter & smart fetch, openAdvancedFilter, date modal &
//             shiftMonth, filterByCategoryFromSummary, dismissCategoryTooltip,
//             dan updateRevisiBadge.
// ============================================================================

const _RIWAYAT_TOOLTIP_KEY = 'kasir_modern_riwayat_cat_tooltip_dismissed';

const _riwayatState = {
  viewMode: 'normal',        // 'normal' | 'ringkasan' | 'omset' | 'rincian' | 'rekapan'
  period: 'hari_ini',       // 'hari_ini' | 'kemarin' | '7_hari' | 'bulan_ini' | 'bulan_lalu' | 'semua' | 'kustom'
  monthKey: '',              // 'YYYY-MM'
  dateStart: '',             // 'YYYY-MM-DD'
  dateEnd: '',               // 'YYYY-MM-DD'
  search: '',
  itemSearch: '',
  categories: [],            // array kode/nama kategori uppercase
  methods: [],               // array nama_db lowercase
  tipe: 'semua',             // 'semua' | 'masuk' | 'keluar'
  onlyRevisi: false,
  onlyPiutang: false,
  shippingFilter: 'semua',   // 'semua' | 'instant_sameday' | 'reguler_hemat_kargo' | 'offline'
  tokoKode: 'semua',
  sortBy: 'waktu_desc',      // 'waktu_desc' | 'waktu_asc' | 'nominal_desc'
  page: 1,
  pageSize: 30,
  ringkasanScope: 'all',     // 'all' | 'chunk' (per 1000 transaksi)
  ringkasanPage: 1,
  ringkasanChunkSize: 1000,
  omsetScope: 'all',         // 'all' | 'chunk' (per 1000 transaksi)
  omsetChunkPage: 1,
  omsetChunkSize: 1000,
  omsetDayPage: 1,
  omsetDayPageSize: 30,      // 30 | 60 | 100 | 1000 | 0 (semua)
  rekapanPage: 1,
  rekapanPageSize: 1000,     // 100 | 250 | 500 | 1000
  isLoadingMore: false,
  bgLoadedCount: 0,
  bgTotalCount: 0,
  bgError: '',
  hasMoreServer: false,
  _fetchSeq: 0,
  _pendingSearch: null,
  _bgRenderDeferred: false,
  allRows: [],               // raw data hasil fetch Supabase
  filteredRows: [],          // data lolos filter (termasuk kata sensitif non-admin)
  cacheStartIso: null,
  cacheEndIso: null,
  cacheCoversAll: false,
  lastFetchedAt: 0,
  isFetching: false,
  tooltipDismissed: false,
  tooltipCategory: ''
};

let _riwayatSearchTimer = null;
let _riwayatInitDone = false;

try {
  _riwayatState.tooltipDismissed = localStorage.getItem(_RIWAYAT_TOOLTIP_KEY) === '1';
} catch (_) {}

// ============================================================================
// HELPER KONFIGURASI DINAMIS TOKO, METODE, KATEGORI & TIMEZONE
// ============================================================================
function _getRiwayatShopObj() {
  if (typeof activeShopConfig !== 'undefined' && activeShopConfig) return activeShopConfig;
  return (typeof getShopConfig === 'function') ? getShopConfig() : null;
}

function _isRiwayatAdmin() {
  if (typeof isAdminMode !== 'undefined' && isAdminMode) return true;
  const shop = _getRiwayatShopObj();
  return Boolean(shop && shop.is_admin);
}

function _getTzOffsetMinutes() {
  const raw = (typeof getSetting === 'function') ? getSetting('timezone_offset_minutes', null) : null;
  if (raw === null || raw === undefined || typeof raw === 'boolean' || String(raw).trim() === '') {
    return 480; // Default WITA (UTC+8)
  }
  const num = Number(raw);
  if (Number.isFinite(num) && num >= -720 && num <= 840) return Math.trunc(num);
  return 480; // Default WITA (UTC+8)
}

function _formatOffsetString(offsetMinutes) {
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `${sign}${hh}:${mm}`;
}

function _toLocalDateKey(input) {
  if (!input) return '';
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) {
    return input.trim();
  }
  const d = (input instanceof Date) ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  const shifted = new Date(d.getTime() + (_getTzOffsetMinutes() * 60000));
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function _getTodayDateKey() {
  return _toLocalDateKey(new Date());
}

function _getMonthKeyFromDateKey(dateKey) {
  return String(dateKey || _getTodayDateKey()).slice(0, 7);
}

function _addDaysToDateKey(dateKey, deltaDays) {
  const parts = String(dateKey).split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return _getTodayDateKey();
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + Number(deltaDays || 0)));
  return dt.toISOString().slice(0, 10);
}

function _getMonthRangeKeys(monthKey) {
  const mKey = /^\d{4}-\d{2}$/.test(String(monthKey || '')) ? String(monthKey) : _getTodayDateKey().slice(0, 7);
  const [year, month] = mKey.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    monthKey: mKey,
    start: `${year}-${String(month).padStart(2, '0')}-01`,
    end: `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
  };
}

function _buildIsoRangeFromDateKeys(startKey, endKey) {
  const offsetStr = _formatOffsetString(_getTzOffsetMinutes());
  return {
    startIso: startKey ? `${startKey}T00:00:00.000${offsetStr}` : null,
    endIso: endKey ? `${endKey}T23:59:59.999${offsetStr}` : null
  };
}

function _formatMonthLabel(monthKey) {
  if (!/^\d{4}-\d{2}$/.test(String(monthKey || ''))) return '-';
  const [y, m] = monthKey.split('-').map(Number);
  const bulan = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  return `${bulan[(m - 1) % 12]} ${y}`;
}

function _formatShortDateLabel(dateKey) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateKey || ''))) return dateKey || '-';
  const [y, m, d] = dateKey.split('-').map(Number);
  const bulan = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  return `${d} ${bulan[(m - 1) % 12]} ${y}`;
}

function _formatWaktuRiwayat(isoStr) {
  if (!isoStr) return { tgl: '-', jam: '', full: '-' };
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return { tgl: String(isoStr), jam: '', full: String(isoStr) };
  const shifted = new Date(d.getTime() + (_getTzOffsetMinutes() * 60000));
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = shifted.getUTCFullYear();
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mi = String(shifted.getUTCMinutes()).padStart(2, '0');
  return {
    tgl: `${dd}/${mm}/${yyyy}`,
    jam: `${hh}:${mi}`,
    full: `${dd}/${mm}/${yyyy} ${hh}:${mi}`
  };
}

function _ensureDefaultPeriodInitialized() {
  if (_riwayatState.period === 'semua') return;
  if (_riwayatState.monthKey && _riwayatState.dateStart && _riwayatState.dateEnd) return;
  const today = _getTodayDateKey();
  _riwayatState.period = 'hari_ini';
  _riwayatState.monthKey = today.slice(0, 7);
  _riwayatState.dateStart = today;
  _riwayatState.dateEnd = today;
}

function _getRingkasTitle() {
  const shop = _getRiwayatShopObj();
  const isAdm = _isRiwayatAdmin();
  const customTitle = (typeof getSetting === 'function') ? getSetting('riwayat_config.judul_ringkas', '') : '';
  if (isAdm) {
    return customTitle ? String(customTitle) : 'Riwayat & Laporan Semua Cabang';
  }
  if (shop && shop.label_tampil) {
    return `Riwayat ${shop.label_tampil}`;
  }
  return 'Riwayat Transaksi';
}

function _getNormalizedFilterCategories() {
  const raw = (typeof getFilterCategories === 'function') ? getFilterCategories() : [];
  if (!Array.isArray(raw)) return [];
  return raw.map((c) => {
    if (typeof c === 'string') {
      const val = c.trim().toUpperCase();
      return { value: val, label: val, match: [val], warna: 'slate' };
    }
    if (!c || typeof c !== 'object') return null;
    const value = String(c.value ?? c.kode ?? c.kategori ?? c.nama ?? '').trim().toUpperCase();
    if (!value) return null;
    const label = String(c.label ?? c.label_tampil ?? c.nama ?? value).trim();
    const matchList = Array.isArray(c.match)
      ? c.match.map((m) => String(m || '').trim().toUpperCase()).filter(Boolean)
      : [value];
    return { value, label, match: matchList, warna: String(c.warna || 'slate') };
  }).filter(Boolean);
}

function _getNormalizedPaymentMethods() {
  const isAdm = _isRiwayatAdmin();
  const raw = (typeof getPaymentMethods === 'function')
    ? getPaymentMethods({ includeInactive: true, includeBendahara: isAdm })
    : [];
  if (!Array.isArray(raw)) return [];
  return raw.map((m) => {
    if (typeof m === 'string') {
      const clean = m.trim();
      return {
        nama_db: clean,
        label_tampil: clean,
        label_singkat: clean,
        warna: 'slate',
        is_aktif: true,
        is_bendahara: false
      };
    }
    if (!m || typeof m !== 'object') return null;
    const namaDb = String(m.nama_db ?? m.kode ?? m.nama ?? '').trim();
    if (!namaDb) return null;
    return {
      ...m,
      nama_db: namaDb,
      label_tampil: String(m.label_tampil ?? m.label ?? namaDb).trim(),
      label_singkat: String(m.label_singkat ?? m.label_tampil ?? namaDb).trim(),
      warna: String(m.warna || 'slate'),
      is_aktif: m.is_aktif !== false,
      is_bendahara: Boolean(m.is_bendahara)
    };
  }).filter(Boolean);
}

function _getDisplayMethodLabel(namaDb, shortMode = false) {
  const rawName = String(namaDb || '').trim();
  if (!rawName) return '-';

  const shop = _getRiwayatShopObj();
  if (
    shop &&
    shop.default_cash_metode &&
    shop.label_cash_saldo &&
    rawName.toLowerCase() === String(shop.default_cash_metode).trim().toLowerCase()
  ) {
    return shortMode ? String(shop.label_cash_saldo) : `${shop.label_cash_saldo}`;
  }

  const allMethods = _getNormalizedPaymentMethods();
  const found = allMethods.find((m) => m.nama_db.toLowerCase() === rawName.toLowerCase());
  if (found) {
    return shortMode ? (found.label_singkat || found.label_tampil) : (found.label_tampil || found.nama_db);
  }
  return rawName;
}

function _getHiddenKeywordsNonAdmin() {
  if (_isRiwayatAdmin()) return [];
  if (typeof getSetting !== 'function') return [];

  const raw = getSetting('hidden_keywords_non_admin', []);
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string') {
    list = raw.split(',');
  } else if (raw && typeof raw === 'object' && Array.isArray(raw.keywords)) {
    list = raw.keywords;
  }
  return list
    .map((k) => String(k || '').trim().toLowerCase())
    .filter(Boolean);
}

function _isHiddenForNonAdmin(row, keywordsCache = null) {
  const keywords = Array.isArray(keywordsCache) ? keywordsCache : _getHiddenKeywordsNonAdmin();
  if (!keywords.length || !row) return false;

  const haystack = [
    row.kategori,
    row.tipe,
    row.subjek,
    row.nama_pelanggan,
    row.metode,
    row.keterangan,
    row.catatan_revisi,
    row.keterangan_selesai,
    typeof row.detail_json === 'string' ? row.detail_json : JSON.stringify(row.detail_json || '')
  ].join(' ').toLowerCase();

  return keywords.some((kw) => haystack.includes(kw));
}

function _parseTrxDetailJson(row) {
  if (!row || row.detail_json === null || row.detail_json === undefined) return {};
  if (typeof row.detail_json === 'object') return row.detail_json;
  if (typeof row.detail_json === 'string') {
    try {
      const parsed = JSON.parse(row.detail_json);
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (_) {
      return {};
    }
  }
  return {};
}

function _parseTrxDetailItems(row) {
  const detail = _parseTrxDetailJson(row);
  if (Array.isArray(detail)) return detail;
  if (Array.isArray(detail.items)) return detail.items;
  if (Array.isArray(detail.barang)) return detail.barang;
  return [];
}

function _hasPendingRevisi(row) {
  const catatan = String(row?.catatan_revisi || '').trim();
  const selesai = String(row?.keterangan_selesai || '').trim();
  return Boolean(catatan && !selesai);
}

function _getTrxPelanggan(row) {
  return String(row?.subjek ?? row?.nama_pelanggan ?? '').trim() || '-';
}

function _getTrxBranchKode(row) {
  const detail = _parseTrxDetailJson(row);
  return String(row?.toko_kode ?? detail?.toko_kode ?? detail?.kode_toko ?? '').trim().toLowerCase();
}

function _getPeriodChipLabel() {
  switch (_riwayatState.period) {
    case 'hari_ini':
      return 'Hari Ini';
    case 'kemarin':
      return 'Kemarin';
    case '7_hari':
      return '7 Hari Terakhir';
    case 'bulan_ini':
      return _formatMonthLabel(_riwayatState.monthKey);
    case 'bulan_lalu':
      return _formatMonthLabel(_riwayatState.monthKey);
    case 'semua':
      return 'Semua Waktu';
    case 'kustom':
      return `${_formatShortDateLabel(_riwayatState.dateStart)} – ${_formatShortDateLabel(_riwayatState.dateEnd)}`;
    default:
      return _formatMonthLabel(_riwayatState.monthKey);
  }
}

function _countActiveAdvancedFilters() {
  let count = 0;
  if (_riwayatState.categories.length > 0) count += 1;
  if (_riwayatState.methods.length > 0) count += 1;
  if (_riwayatState.tipe !== 'semua') count += 1;
  if (_riwayatState.onlyRevisi) count += 1;
  if (_riwayatState.onlyPiutang) count += 1;
  if (_riwayatState.shippingFilter && _riwayatState.shippingFilter !== 'semua') count += 1;
  if (_isRiwayatAdmin() && _riwayatState.tokoKode !== 'semua') count += 1;
  if (_riwayatState.sortBy !== 'waktu_desc') count += 1;
  return count;
}

// ============================================================================
// STRUKTUR DOM & MODAL RIWAYAT (RESPONSIF LAPTOP / TABLET / HP)
// ============================================================================
function _ensureRiwayatModalsExist() {
  if (!document.getElementById('modal-riwayat-date')) {
    const dateModal = document.createElement('div');
    dateModal.id = 'modal-riwayat-date';
    dateModal.className = 'hidden fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm items-end sm:items-center justify-center p-0 sm:p-4';
    dateModal.onclick = (e) => { if (e.target === dateModal) closeDateModal(); };
    dateModal.innerHTML = [
      '<div class="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 overflow-hidden">',
      '  <div class="flex items-center justify-between px-5 py-4 border-b border-slate-100">',
      '    <h3 class="text-sm font-black text-slate-800 flex items-center gap-2"><i data-lucide="calendar" class="w-4 h-4 text-blue-600"></i> Pilih Periode Waktu</h3>',
      '    <button type="button" onclick="closeDateModal()" class="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700"><i data-lucide="x" class="w-4 h-4"></i></button>',
      '  </div>',
      '  <div class="p-5 space-y-4">',
      '    <div class="grid grid-cols-2 sm:grid-cols-3 gap-2">',
      '      <button type="button" onclick="applyQuickDatePreset(\'hari_ini\')" class="py-2.5 px-3 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 transition-all">Hari Ini</button>',
      '      <button type="button" onclick="applyQuickDatePreset(\'kemarin\')" class="py-2.5 px-3 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 transition-all">Kemarin</button>',
      '      <button type="button" onclick="applyQuickDatePreset(\'7_hari\')" class="py-2.5 px-3 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 transition-all">7 Hari</button>',
      '      <button type="button" onclick="applyQuickDatePreset(\'bulan_ini\')" class="py-2.5 px-3 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 transition-all">Bulan Ini</button>',
      '      <button type="button" onclick="applyQuickDatePreset(\'bulan_lalu\')" class="py-2.5 px-3 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 transition-all">Bulan Lalu</button>',
      '      <button type="button" onclick="applyQuickDatePreset(\'semua\')" class="py-2.5 px-3 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-amber-50 hover:border-amber-300 hover:text-amber-700 transition-all">Semua</button>',
      '    </div>',
      '    <div class="pt-3 border-t border-slate-100 space-y-3">',
      '      <p class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Rentang Tanggal Kustom</p>',
      '      <div class="grid grid-cols-2 gap-3">',
      '        <div>',
      '          <label for="rw-date-start" class="block text-[10px] font-bold text-slate-500 mb-1">Dari Tanggal</label>',
      '          <input type="date" id="rw-date-start" class="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500">',
      '        </div>',
      '        <div>',
      '          <label for="rw-date-end" class="block text-[10px] font-bold text-slate-500 mb-1">Sampai Tanggal</label>',
      '          <input type="date" id="rw-date-end" class="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500">',
      '        </div>',
      '      </div>',
      '      <button type="button" onclick="applyCustomDateRange()" class="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-black shadow-lg shadow-blue-500/20 active:scale-95 transition-all">Terapkan Rentang Kustom</button>',
      '    </div>',
      '  </div>',
      '</div>'
    ].join('\n');
    document.body.appendChild(dateModal);
  }

  if (!document.getElementById('modal-riwayat-filter')) {
    const filterModal = document.createElement('div');
    filterModal.id = 'modal-riwayat-filter';
    filterModal.className = 'hidden fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm items-end sm:items-center justify-center p-0 sm:p-4';
    filterModal.onclick = (e) => { if (e.target === filterModal) closeAdvancedFilter(); };
    filterModal.innerHTML = [
      '<div class="w-full sm:max-w-lg max-h-[90vh] bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden">',
      '  <div class="flex items-center justify-between px-5 py-4 border-b border-slate-100 shrink-0">',
      '    <h3 class="text-sm font-black text-slate-800 flex items-center gap-2"><i data-lucide="sliders-horizontal" class="w-4 h-4 text-blue-600"></i> Filter Lanjutan</h3>',
      '    <button type="button" onclick="closeAdvancedFilter()" class="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700"><i data-lucide="x" class="w-4 h-4"></i></button>',
      '  </div>',
      '  <div id="rw-adv-filter-body" class="p-5 overflow-y-auto custom-scrollbar space-y-4 flex-1"></div>',
      '  <div class="px-5 py-3.5 border-t border-slate-100 bg-slate-50 flex gap-2 shrink-0">',
      '    <button type="button" onclick="resetAdvancedFilter()" class="px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-600 hover:bg-slate-100 text-xs font-bold">Reset Filter</button>',
      '    <button type="button" onclick="applyAdvancedFilter()" class="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-black shadow-lg shadow-blue-500/20 active:scale-95 transition-all">Terapkan Filter</button>',
      '  </div>',
      '</div>'
    ].join('\n');
    document.body.appendChild(filterModal);
  }

  if (!document.getElementById('modal-riwayat-detail')) {
    const detailModal = document.createElement('div');
    detailModal.id = 'modal-riwayat-detail';
    detailModal.className = 'hidden fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm items-end sm:items-center justify-center p-0 sm:p-4';
    detailModal.onclick = (e) => { if (e.target === detailModal && typeof window.closeRiwayatDetail === 'function') window.closeRiwayatDetail(); };
    detailModal.innerHTML = [
      '<div class="w-full sm:max-w-xl max-h-[92vh] bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden">',
      '  <div class="flex items-center justify-between px-5 py-4 border-b border-slate-100 shrink-0">',
      '    <h3 class="text-sm font-black text-slate-800 flex items-center gap-2"><i data-lucide="receipt" class="w-4 h-4 text-blue-600"></i> Detail Transaksi</h3>',
      '    <button type="button" onclick="if (typeof closeRiwayatDetail === \'function\') closeRiwayatDetail()" class="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700"><i data-lucide="x" class="w-4 h-4"></i></button>',
      '  </div>',
      '  <div id="rw-detail-body" class="p-5 overflow-y-auto custom-scrollbar space-y-4 flex-1"></div>',
      '  <div id="rw-detail-actions" class="px-5 py-3.5 border-t border-slate-100 bg-slate-50 shrink-0"></div>',
      '</div>'
    ].join('\n');
    document.body.appendChild(detailModal);
  }
}

function initRiwayatStructure(options = {}) {
  const container = document.getElementById('menu-container');
  if (!container) return;

  _ensureDefaultPeriodInitialized();
  _ensureRiwayatModalsExist();

  const shop = _getRiwayatShopObj();
  const titleText = _getRingkasTitle();
  const subText = _isRiwayatAdmin()
    ? 'Pantau seluruh transaksi, omset, revisi & rekap barang'
    : (shop?.alamat || 'Pantau transaksi, omset & rekap harian');

  const modes = [
    { key: 'normal', label: 'Normal', icon: 'list' },
    { key: 'ringkasan', label: 'Ringkasan', icon: 'pie-chart' },
    { key: 'omset', label: 'Omset', icon: 'trending-up' },
    { key: 'rincian', label: 'Rincian Lengkap', icon: 'file-text' },
    { key: 'rekapan', label: 'Rekapan Penjualan', icon: 'package' },
    { key: 'barang_terjual', label: 'Barang Terjual', icon: 'boxes' }
  ];

  const modeTabsHtml = modes.map((m) => {
    const active = _riwayatState.viewMode === m.key;
    return [
      `<button type="button" data-rw-mode="${m.key}" onclick="setFilter('viewMode', '${m.key}')"`,
      `  class="rw-mode-btn inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all shrink-0 ${active ? 'bg-slate-900 text-white shadow-sm' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}">`,
      `  <i data-lucide="${m.icon}" class="w-3.5 h-3.5"></i>`,
      `  <span>${escapeHtml(m.label)}</span>`,
      '</button>'
    ].join('\n');
  }).join('\n');

  container.innerHTML = [
    '<div id="section-riwayat" class="space-y-4">',
    '  <!-- HEADER -->',
    '  <div class="modern-card p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">',
    '    <div class="min-w-0">',
    `      <h2 id="rw-header-title" class="text-base sm:text-lg font-black text-slate-800 flex items-center gap-2"><i data-lucide="history" class="w-5 h-5 text-blue-600 shrink-0"></i><span class="truncate">${escapeHtml(titleText)}</span></h2>`,
    `      <p class="text-xs text-slate-500 mt-0.5 truncate">${escapeHtml(subText)}</p>`,
    '    </div>',
    '    <div class="flex items-center gap-2 shrink-0">',
    '      <button type="button" onclick="if (typeof downloadExcel === \'function\') downloadExcel()" id="btn-rw-export" class="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-bold transition-all active:scale-95" title="Ekspor Excel">',
    '        <i data-lucide="download" class="w-3.5 h-3.5"></i><span>Ekspor</span>',
    '      </button>',
    '      <button type="button" onclick="fetchTransactions({ force: true, showLoading: true })" class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 border border-slate-200 text-xs font-bold transition-all active:scale-95">',
    '        <i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i><span class="hidden sm:inline">Segarkan</span>',
    '      </button>',
    '    </div>',
    '  </div>',
    '',
    '  <!-- KPI RINGKAS -->',
    '  <div id="riwayat-kpi-strip" class="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3"></div>',
    '',
    '  <!-- TOOLBAR PENCARIAN, TANGGAL, FILTER & REVISI -->',
    '  <div class="modern-card p-3 sm:p-4 space-y-3">',
    '    <div class="flex flex-col lg:flex-row gap-2.5">',
    '      <div class="relative flex-1 min-w-0">',
    '        <i data-lucide="search" class="absolute left-3 top-3 w-4 h-4 text-slate-400"></i>',
    `        <input type="text" id="rw-search-input" value="${escapeAttr(_riwayatState.search)}" oninput="onRiwayatSearchInput(this.value)" placeholder="Cari pelanggan, keterangan, barang, ID, atau metode..." class="w-full pl-9 pr-8 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm outline-none focus:ring-2 focus:ring-blue-500">`,
    `        <button type="button" id="rw-search-clear" onclick="onRiwayatSearchClear()" class="${_riwayatState.search ? '' : 'hidden'} absolute right-2.5 top-2.5 text-slate-400 hover:text-red-500"><i data-lucide="x" class="w-4 h-4"></i></button>`,
    '      </div>',
    '      <div class="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">',
    '        <div class="inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 overflow-hidden">',
    '          <button type="button" onclick="shiftMonth(-1)" title="Bulan Sebelumnya" class="px-2.5 py-2.5 hover:bg-slate-200 text-slate-600 transition-colors"><i data-lucide="chevron-left" class="w-4 h-4"></i></button>',
    `          <div class="inline-flex items-center gap-1 shrink-0" data-rw-day-shift="1"><button type="button" onclick="shiftRiwayatDay(-1)" title="Geser 1 hari mundur" class="px-2 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold whitespace-nowrap transition-all">-1 Hari</button><button type="button" onclick="shiftRiwayatDay(1)" title="Geser 1 hari maju" class="px-2 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold whitespace-nowrap transition-all">+1 Hari</button></div><button type="button" onclick="openDateModal()" id="rw-period-btn" class="px-2.5 sm:px-3 py-2 text-xs font-extrabold text-slate-700 hover:text-blue-700 whitespace-nowrap flex items-center gap-1.5"><i data-lucide="calendar" class="w-3.5 h-3.5 text-blue-600"></i><span id="rw-period-label">${escapeHtml(_getPeriodChipLabel())}</span></button>`,
    '          <button type="button" onclick="shiftMonth(1)" title="Bulan Berikutnya" class="px-2.5 py-2.5 hover:bg-slate-200 text-slate-600 transition-colors"><i data-lucide="chevron-right" class="w-4 h-4"></i></button>',
    '        </div>',
    '        <button type="button" onclick="openAdvancedFilter()" class="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 transition-all active:scale-95">',
    '          <i data-lucide="sliders-horizontal" class="w-3.5 h-3.5"></i>',
    '          <span>Filter</span>',
    '          <span id="rw-filter-count-badge" class="hidden px-1.5 py-0.5 rounded-full bg-blue-600 text-white text-[9px] font-black">0</span>',
    '        </button>',
    '        <button type="button" id="btn-filter-revisi" onclick="setFilter(\'onlyRevisi\', !_riwayatState.onlyRevisi)" class="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl border text-xs font-bold transition-all active:scale-95 bg-white border-slate-200 text-slate-700 hover:bg-amber-50">',
    '          <i data-lucide="flag" class="w-3.5 h-3.5"></i>',
    '          <span class="hidden sm:inline">Revisi</span>',
    '          <span id="revisi-badge-count" class="hidden px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[9px] font-black">0</span>',
    '        </button>',
    '      </div>',
    '    </div>',
    '',
    '    <!-- TAB MODE TAMPILAN -->',
    `    <div class="flex items-center gap-1.5 overflow-x-auto custom-scrollbar pb-0.5">${modeTabsHtml}</div>`,
    '',
    '    <!-- ACTIVE FILTER CHIPS -->',
    '    <div id="riwayat-active-chips" class="hidden flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-100"></div>',
    '  </div>',
    '',
    '  <!-- TOOLTIP KATEGORI DARI RINGKASAN -->',
    '  <div id="riwayat-category-tooltip" class="hidden"></div>',
    '',
    '  <!-- KONTEN UTAMA RIWAYAT -->',
    '  <div id="riwayat-list-container" class="space-y-3"></div>',
    '',
    '  <!-- PAGINASI -->',
    '  <div id="riwayat-pagination-container"></div>',
    '</div>'
  ].join('\n');

  _riwayatInitDone = true;
  _syncRiwayatToolbarState();
  if (typeof refreshIcons === 'function') refreshIcons(container);

  if (options.autoFetch !== false) {
    const stale = !_riwayatState.lastFetchedAt || (Date.now() - _riwayatState.lastFetchedAt > 120000);
    if (!_riwayatState.allRows.length || stale || options.forceFetch) {
      fetchTransactions({ showLoading: !_riwayatState.allRows.length, force: Boolean(options.forceFetch) });
    } else {
      _applyFiltersAndRender();
    }
  }
}

// ============================================================================
// FETCH TRANSAKSI CHUNKING 1.000 BARIS (BEBAS BATAS SUPABASE)
// ============================================================================
function stopRiwayatBackgroundFetch() {
  _riwayatState._fetchSeq = (Number(_riwayatState._fetchSeq) || 0) + 1;
  _riwayatState.isLoadingMore = false;
  _riwayatState.bgError = '';
  if (typeof _rw2RenderBgProgressBanner === 'function') _rw2RenderBgProgressBanner();
}
window.stopRiwayatBackgroundFetch = stopRiwayatBackgroundFetch;

function _rw2ScheduleDeferredBgRender(listEl) {
  _riwayatState._bgRenderDeferred = true;
  if (!listEl || listEl._rw2FocusOutBound) return;
  listEl._rw2FocusOutBound = true;
  listEl.addEventListener('focusout', () => {
    setTimeout(() => {
      if (!_riwayatState._bgRenderDeferred) return;
      const ae = document.activeElement;
      if (ae && listEl.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/i.test(ae.tagName)) return;
      _riwayatState._bgRenderDeferred = false;
      if (typeof window.renderRiwayat === 'function') window.renderRiwayat();
    }, 120);
  });
}

function _rw2SyncPiutangRows(rows) {
  if (!Array.isArray(rows) || !rows.length || typeof _rw2GetPiutangCache !== 'function') return;
  const pCache = _rw2GetPiutangCache();
  for (const r of rows) {
    if (r && r.id && Object.prototype.hasOwnProperty.call(r, '_piutang')) {
      pCache.set(String(r.id), r._piutang || null);
    }
  }
}

async function _runRiwayatBackgroundFetch(ctx) {
  const {
    fetchSeq,
    usedRpc,
    BG_BATCH_SIZE,
    HARD_MAX_ROWS,
    fallbackChunkSize,
    isoRange,
    normIso,
    pKategori,
    pMetode,
    pSearch,
    pToko,
    pShowDeleted,
    pOnlyRevisi,
    useAllRange,
    silent,
    initialOffset,
    seenIds
  } = ctx;

  let offset = initialOffset;
  let collected = ctx.collected;
  let truncatedByGuard = false;
  const serverTotal = Number(_riwayatState.serverTotalCount || 0);

  try {
    while (collected.length < HARD_MAX_ROWS) {
      await new Promise((resolve) => setTimeout(resolve, 30));
      if (fetchSeq !== _riwayatState._fetchSeq) return;

      const remaining = HARD_MAX_ROWS - collected.length;
      let batchRows = [];
      let hasMore = false;

      if (usedRpc) {
        const batchLimit = Math.min(BG_BATCH_SIZE, remaining);
        const rpcParams = {
          p_start:        normIso(isoRange.startIso),
          p_end:          normIso(isoRange.endIso),
          p_kategori:     pKategori,
          p_metode:       pMetode,
          p_search:       pSearch,
          p_toko_kode:    pToko,
          p_show_deleted: Boolean(pShowDeleted),
          p_only_revisi:  Boolean(pOnlyRevisi),
          p_shipping:     (_riwayatState._lastRpcParams && _riwayatState._lastRpcParams.p_shipping !== undefined) ? _riwayatState._lastRpcParams.p_shipping : null,
          p_limit:        batchLimit,
          p_offset:       offset
        };
        let { data: rpcRes, error: rpcErr } = await supabaseClient.rpc('get_riwayat_transaksi', rpcParams);
        if (fetchSeq !== _riwayatState._fetchSeq) return;
        if (!rpcErr && typeof rpcRes === 'string') {
          try { rpcRes = JSON.parse(rpcRes); } catch (_) {}
        }
        if (rpcErr) {
          console.warn('[riwayat-bg] Gagal RPC batch offset', offset, rpcErr);
          _riwayatState.bgError = String(rpcErr.message || 'Gagal memuat lanjutan');
          _riwayatState.isLoadingMore = false;
          _riwayatState.hasMoreServer = true;
          if (typeof _rw2RenderBgProgressBanner === 'function') _rw2RenderBgProgressBanner();
          return;
        }
        batchRows = Array.isArray(rpcRes?.rows) ? rpcRes.rows : [];
        const _bgTotal = Number(rpcRes?.total_count ?? serverTotal ?? 0);
        if (_bgTotal > 0) {
          _riwayatState.serverTotalCount = _bgTotal;
          _riwayatState.bgTotalCount = _bgTotal;
        }
        hasMore = (typeof rpcRes?.has_more === 'boolean')
          ? rpcRes.has_more
          : (_bgTotal > 0 ? (offset + batchRows.length) < _bgTotal : batchRows.length >= batchLimit);
        if (_bgTotal > 0 && (offset + batchRows.length) >= _bgTotal) {
          hasMore = false;
        }
      } else {
        const size = Math.min(fallbackChunkSize, remaining);
        let query = supabaseClient
          .from('transaksi')
          .select('*')
          .order('waktu', { ascending: false })
          .range(offset, offset + size - 1);
        if (isoRange.startIso) query = query.gte('waktu', isoRange.startIso);
        if (isoRange.endIso) query = query.lte('waktu', isoRange.endIso);
        const { data, error } = await query;
        if (fetchSeq !== _riwayatState._fetchSeq) return;
        if (error) {
          console.warn('[riwayat-bg] Gagal fallback batch offset', offset, error);
          _riwayatState.bgError = String(error.message || 'Gagal memuat lanjutan');
          _riwayatState.isLoadingMore = false;
          _riwayatState.hasMoreServer = true;
          if (typeof _rw2RenderBgProgressBanner === 'function') _rw2RenderBgProgressBanner();
          return;
        }
        batchRows = Array.isArray(data) ? data : [];
        hasMore = batchRows.length >= size;
      }

      if (batchRows.length === 0) {
        hasMore = false;
      } else {
        const uniqueNew = [];
        for (const r of batchRows) {
          if (r && r.id !== undefined && r.id !== null && r.id !== '') {
            const key = String(r.id);
            if (seenIds.has(key)) continue;
            seenIds.add(key);
          }
          uniqueNew.push(r);
        }
        if (uniqueNew.length > 0) {
          _rw2SyncPiutangRows(uniqueNew);
          collected = collected.concat(uniqueNew);
        }
        offset += batchRows.length;
      }

      if (collected.length >= HARD_MAX_ROWS && hasMore) {
        truncatedByGuard = true;
        hasMore = false;
      }

      _riwayatState.allRows = collected;
      _riwayatState.bgLoadedCount = collected.length;
      _riwayatState.hasMoreServer = Boolean(hasMore || truncatedByGuard);
      window.allTransactions = collected;
      window.riwayatData = collected;

      if (!hasMore) {
        _riwayatState.isLoadingMore = false;
        _riwayatState.bgError = '';
        _riwayatState.cacheCoversAll = useAllRange && !pKategori && !pMetode && !pSearch && !pToko && !pShowDeleted && !pOnlyRevisi && !truncatedByGuard;
        _riwayatState.lastFetchedAt = Date.now();
        if (truncatedByGuard && !silent && typeof toast === 'function') {
          toast('warning', `Dibatasi maks ${HARD_MAX_ROWS.toLocaleString('id-ID')} transaksi. Persempit rentang tanggal agar lebih akurat.`);
        }
      }

      const listEl = document.getElementById('riwayat-list-container');
      const ae = document.activeElement;
      const isEditingListInput = Boolean(listEl && ae && listEl.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/i.test(ae.tagName));
      if (isEditingListInput) {
        _rw2ScheduleDeferredBgRender(listEl);
        _applyFiltersAndRender({ skipListRender: true });
      } else {
        _riwayatState._bgRenderDeferred = false;
        _applyFiltersAndRender();
      }

      if (!hasMore) break;
    }
  } catch (err) {
    if (fetchSeq !== _riwayatState._fetchSeq) return;
    console.warn('[riwayat-bg] Exception:', err);
    _riwayatState.bgError = String(err?.message || err || 'Gangguan jaringan');
    _riwayatState.isLoadingMore = false;
    _riwayatState.hasMoreServer = true;
    if (typeof _rw2RenderBgProgressBanner === 'function') _rw2RenderBgProgressBanner();
  }
}

async function fetchTransactions(options = {}) {
  if (!supabaseClient) {
    if (typeof toast === 'function') toast('error', 'Perangkat sedang offline. Tidak bisa memuat riwayat.');
    return _riwayatState.allRows;
  }

  _ensureDefaultPeriodInitialized();

  // Tarik 1000 baris pertama agar loading cepat selesai; sisanya ditarik otomatis di latar belakang
  const FIRST_BATCH_SIZE = 1000;
  const BG_BATCH_SIZE = 1000;
  const HARD_MAX_ROWS = 50000;
  const limitRaw = (typeof getSetting === 'function') ? getSetting('ui_config.chunk_fetch_limit', 1000) : 1000;
  const fallbackChunkSize = Math.max(100, Math.min(1000, Number(limitRaw) || 1000));

  const useAllRange = (_riwayatState.period === 'semua');
  const isoRange = useAllRange
    ? { startIso: null, endIso: null }
    : _buildIsoRangeFromDateKeys(_riwayatState.dateStart, _riwayatState.dateEnd);

  const normIso = (v) => {
    if (!v) return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? String(v) : d.toISOString();
  };

  // Siapkan parameter filter server-side untuk RPC get_riwayat_transaksi
  const isAdmin = (typeof _isRiwayatAdmin === 'function') ? _isRiwayatAdmin() : false;
  const shopObj = (typeof _getRiwayatShopObj === 'function') ? _getRiwayatShopObj() : null;
  const rawToko = String(_riwayatState.tokoKode ?? (!isAdmin ? (shopObj?.kode || '') : '')).trim().toLowerCase();
  const pToko = (!rawToko || rawToko === 'semua' || rawToko === 'all' || isAdmin) ? null : rawToko;

  const selCats = Array.isArray(_riwayatState.categories) ? _riwayatState.categories.filter(Boolean) : [];
  const pKategori = (selCats.length === 1) ? String(selCats[0]).trim() : null;

  const selMethods = Array.isArray(_riwayatState.methods) ? _riwayatState.methods.filter(Boolean) : [];
  const pMetode = (selMethods.length === 1) ? String(selMethods[0]).trim() : null;

  const pSearch = String(_riwayatState.search || '').trim() || null;
  if (typeof _riwayatState.showDeleted !== 'boolean') _riwayatState.showDeleted = false;
  const pShowDeleted = _riwayatState.showDeleted;
  const pOnlyRevisi = Boolean(_riwayatState.onlyRevisi);

  const fetchSeq = (_riwayatState._fetchSeq = (Number(_riwayatState._fetchSeq) || 0) + 1);
  _riwayatState._pendingSearch = pSearch;
  _riwayatState.isLoadingMore = false;
  _riwayatState.bgError = '';
  _riwayatState.bgLoadedCount = 0;
  _riwayatState.bgTotalCount = 0;

  if (options.showLoading && typeof showLoading === 'function') {
    showLoading('Memuat riwayat transaksi...');
  }
  _riwayatState.isFetching = true;

  let collected = [];
  let usedRpc = false;
  let rpcMissing = false;
  let firstHasMore = false;
  let initialOffset = 0;
  let bgPromise = null;

  try {
    // 1. Batch pertama RPC get_riwayat_transaksi (limit 1000)
    const pShippingRaw = String(_riwayatState.shippingFilter || '').trim().toLowerCase();
    const pShipping = (!pShippingRaw || pShippingRaw === 'semua' || pShippingRaw === 'all') ? null : pShippingRaw;
    const rpcParams = {
      p_start:        normIso(isoRange.startIso),
      p_end:          normIso(isoRange.endIso),
      p_kategori:     pKategori,
      p_metode:       pMetode,
      p_search:       pSearch,
      p_toko_kode:    pToko,
      p_show_deleted: Boolean(pShowDeleted),
      p_only_revisi:  Boolean(pOnlyRevisi),
      p_shipping:     pShipping,
      p_limit:        FIRST_BATCH_SIZE,
      p_offset:       0
    };
    _riwayatState._lastRpcParams = Object.assign({}, rpcParams);
    /* KASIR_SMART_SEARCH_RIWAYAT_V1 */
    const _ssCall = (window.KasirSmartSearch && typeof window.KasirSmartSearch.searchRiwayatForHook === 'function')
      ? await window.KasirSmartSearch.searchRiwayatForHook(supabaseClient, rpcParams, _riwayatState)
      : await supabaseClient.rpc('get_riwayat_transaksi', rpcParams);
    if (_ssCall && _ssCall._stale) return _riwayatState.allRows;
    let { data: rpcRes, error: rpcErr } = _ssCall;
    if (!rpcErr && typeof rpcRes === 'string') {
      try { rpcRes = JSON.parse(rpcRes); } catch (_) {}
    }

    if (rpcErr) {
      const msg = String(rpcErr.message || '');
      const code = String(rpcErr.code || '').toUpperCase();
      if (code === 'PGRST202' || /could not find the function.*get_riwayat_transaksi/i.test(msg)) {
        rpcMissing = true;
      } else {
        console.error('[riwayat] Gagal RPC get_riwayat_transaksi:', rpcErr);
        if (!options.silent && typeof toast === 'function') {
          toast('error', `Gagal memuat riwayat: ${rpcErr.message}`);
        }
        return _riwayatState.allRows;
      }
    } else {
      usedRpc = true;
      if (rpcRes && typeof rpcRes === 'object') {
        const _srvTotal = Number(rpcRes.total_count ?? 0);
        const _srvMasuk = Number(rpcRes.sum_masuk ?? 0);
        const _srvKeluar = Number(rpcRes.sum_keluar ?? 0);
        const _hasActive = Object.prototype.hasOwnProperty.call(rpcRes, 'active_count') && rpcRes.active_count !== null && rpcRes.active_count !== undefined;
        const _hasTransfer = Object.prototype.hasOwnProperty.call(rpcRes, 'transfer_count') && rpcRes.transfer_count !== null && rpcRes.transfer_count !== undefined;
        const _hasRevisi = Object.prototype.hasOwnProperty.call(rpcRes, 'revisi_count') && rpcRes.revisi_count !== null && rpcRes.revisi_count !== undefined;
        const _hasArus = Object.prototype.hasOwnProperty.call(rpcRes, 'arus_bersih') && rpcRes.arus_bersih !== null && rpcRes.arus_bersih !== undefined;
        _riwayatState.serverUsedRpc       = true;
        _riwayatState.serverTotalCount    = Number.isFinite(_srvTotal) ? _srvTotal : 0;
        _riwayatState.serverSumMasuk      = Number.isFinite(_srvMasuk) ? _srvMasuk : 0;
        _riwayatState.serverSumKeluar     = Number.isFinite(_srvKeluar) ? _srvKeluar : 0;
        _riwayatState.serverArusBersih    = _hasArus ? Number(rpcRes.arus_bersih) : (_riwayatState.serverSumMasuk - _riwayatState.serverSumKeluar);
        _riwayatState.serverActiveCount   = _hasActive ? Number(rpcRes.active_count) : null;
        _riwayatState.serverTransferCount = _hasTransfer ? Number(rpcRes.transfer_count) : 0;
        _riwayatState.serverDeletedCount  = Number(rpcRes.deleted_count ?? 0);
        _riwayatState.serverRevisiCount   = _hasRevisi ? Number(rpcRes.revisi_count) : null;
      }
      const rows = Array.isArray(rpcRes?.rows) ? rpcRes.rows : [];
      if (rows.length === 0) {
        console.warn('[riwayat] RPC 0 rows:', { rpcParams, total_count: rpcRes?.total_count, has_more: rpcRes?.has_more });
      }
      collected = rows;
      initialOffset = rows.length;
      const _computedHasMore = Number(_riwayatState.serverTotalCount) > 0
        ? initialOffset < Number(_riwayatState.serverTotalCount)
        : false;
      firstHasMore = ((typeof rpcRes?.has_more === 'boolean') ? rpcRes.has_more : _computedHasMore)
        && rows.length > 0 && rows.length < HARD_MAX_ROWS;
      if (Number(_riwayatState.serverTotalCount) > 0 && initialOffset >= Number(_riwayatState.serverTotalCount)) {
        firstHasMore = false;
      }
      if (firstHasMore && rows.length < FIRST_BATCH_SIZE) {
        console.info(`[riwayat] RPC get_riwayat_transaksi mengembalikan ${rows.length} baris (batas SQL server belum 1000). Sisa ditarik bertahap di latar belakang.`);
      }
    }

    // 2. Jalur cadangan jika RPC belum dipasang di Supabase (batch pertama 1000 baris)
    if (rpcMissing && !usedRpc) {
      let query = supabaseClient
        .from('transaksi')
        .select('*')
        .order('waktu', { ascending: false })
        .range(0, fallbackChunkSize - 1);

      if (isoRange.startIso) query = query.gte('waktu', isoRange.startIso);
      if (isoRange.endIso) query = query.lte('waktu', isoRange.endIso);

      const { data, error } = await query;
      if (error) {
        console.error('[riwayat] Gagal fetch transaksi (fallback):', error);
        if (!options.silent && typeof toast === 'function') {
          toast('error', `Gagal memuat riwayat: ${error.message}`);
        }
        return _riwayatState.allRows;
      }
      const rows = Array.isArray(data) ? data : [];
      collected = rows;
      initialOffset = rows.length;
      firstHasMore = rows.length >= fallbackChunkSize && rows.length < HARD_MAX_ROWS;
      _riwayatState.serverUsedRpc = false;
      _riwayatState.serverTotalCount = 0;
      _riwayatState.serverActiveCount = null;
      _riwayatState.serverRevisiCount = null;
    }

    if (fetchSeq !== _riwayatState._fetchSeq) {
      return _riwayatState.allRows;
    }

    const seenIds = new Set();
    const dedupedFirst = [];
    for (const r of collected) {
      if (r && r.id !== undefined && r.id !== null && r.id !== '') {
        const key = String(r.id);
        if (seenIds.has(key)) continue;
        seenIds.add(key);
      }
      dedupedFirst.push(r);
    }
    collected = dedupedFirst;

    _rw2SyncPiutangRows(collected);

    _riwayatState.allRows = collected;
    _riwayatState.cacheCoversAll = useAllRange && !pKategori && !pMetode && !pSearch && !pToko && !pShipping && !pShowDeleted && !pOnlyRevisi && !firstHasMore;
    _riwayatState.cacheStartIso = isoRange.startIso;
    _riwayatState.cacheEndIso = isoRange.endIso;
    _riwayatState.cacheSearch = pSearch;
    _riwayatState.cacheKategori = pKategori;
    _riwayatState.cacheMetode = pMetode;
    _riwayatState.cacheTokoKode = pToko;
    _riwayatState.cacheShowDeleted = Boolean(pShowDeleted);
    _riwayatState.cacheOnlyRevisi = Boolean(pOnlyRevisi);
    _riwayatState.lastFetchedAt = Date.now();
    _riwayatState.hasMoreServer = Boolean(firstHasMore);
    _riwayatState.isLoadingMore = Boolean(firstHasMore);
    _riwayatState.bgLoadedCount = collected.length;
    _riwayatState.bgTotalCount = usedRpc ? (Number(_riwayatState.serverTotalCount) || 0) : 0;

    // Sinkronkan alias global agar modul lain (ekspor Excel, nota, dashboard) dapat memakai
    window.allTransactions = collected;
    window.riwayatData = collected;

    updateRevisiBadge();
    _applyFiltersAndRender();

    if (firstHasMore) {
      bgPromise = _runRiwayatBackgroundFetch({
        fetchSeq,
        usedRpc,
        BG_BATCH_SIZE,
        HARD_MAX_ROWS,
        fallbackChunkSize,
        isoRange,
        normIso,
        pKategori,
        pMetode,
        pSearch,
        pToko,
        pShowDeleted,
        pOnlyRevisi,
        useAllRange,
        silent: Boolean(options.silent),
        initialOffset,
        seenIds,
        collected
      });
    }
  } finally {
    if (fetchSeq === _riwayatState._fetchSeq) {
      _riwayatState.isFetching = false;
      _riwayatState._pendingSearch = null;
    }
    if (options.showLoading && typeof hideLoading === 'function') {
      hideLoading();
    }
  }

  if (options.waitAll && bgPromise) {
    await bgPromise;
    return _riwayatState.allRows;
  }
  return collected;
}

// ============================================================================
// FILTERING CLIENT-SIDE (TERMASUK hidden_keywords_non_admin)
// ============================================================================
function _rowMatchesCategory(row, selectedCats, normalizedMaster) {
  if (!selectedCats.length) return true;
  const rowKat = String(row?.kategori || '').trim().toUpperCase();
  const rowTipe = String(row?.tipe || '').trim().toUpperCase();

  return selectedCats.some((sel) => {
    const def = normalizedMaster.find((m) => m.value === sel);
    const matchTokens = def ? def.match : [sel];
    return matchTokens.some((tok) => rowKat === tok || rowTipe === tok || rowKat.includes(tok));
  });
}

function _applyFiltersAndRender(options = {}) {
  const hiddenKeywords = _getHiddenKeywordsNonAdmin();
  const normCats = _getNormalizedFilterCategories();
  const qLower = String(_riwayatState.search || '').trim().toLowerCase();
  const useDateFilter = _riwayatState.period !== 'semua';

  let rows = (_riwayatState.allRows || []).filter((row) => {
    if (!row) return false;

    // 1. Filter kata sensitif khusus non-admin dari DB (hidden_keywords_non_admin)
    if (!_isRiwayatAdmin() && _isHiddenForNonAdmin(row, hiddenKeywords)) {
      return false;
    }

    // 2. Rentang tanggal lokal (WITA)
    if (useDateFilter) {
      const dKey = _toLocalDateKey(row.waktu);
      if (_riwayatState.dateStart && dKey < _riwayatState.dateStart) return false;
      if (_riwayatState.dateEnd && dKey > _riwayatState.dateEnd) return false;
    }

    // 3. Filter cabang (admin saja)
    if (_isRiwayatAdmin() && _riwayatState.tokoKode !== 'semua') {
      const branchKode = _getTrxBranchKode(row);
      const wantKode = String(_riwayatState.tokoKode).toLowerCase();
      if (branchKode && branchKode !== wantKode) return false;
      if (!branchKode && !String(_getTrxPelanggan(row)).toLowerCase().includes(wantKode)) return false;
    }

    // 4. Filter kategori dari getFilterCategories()
    if (!_rowMatchesCategory(row, _riwayatState.categories, normCats)) {
      return false;
    }

    // 5. Filter metode pembayaran dari getPaymentMethods()
    if (_riwayatState.methods.length > 0) {
      const rowMethod = String(row.metode || '').trim().toLowerCase();
      if (!_riwayatState.methods.includes(rowMethod)) return false;
    }

    // 6. Filter arus dana masuk / keluar
    const masuk = Number(row.masuk || 0);
    const keluar = Number(row.keluar || 0);
    if (_riwayatState.tipe === 'masuk' && masuk <= 0) return false;
    if (_riwayatState.tipe === 'keluar' && keluar <= 0) return false;

    // 7. Filter revisi aktif
    if (_riwayatState.onlyRevisi && !_hasPendingRevisi(row)) return false;

    // 8. Filter piutang/sisa
    if (_riwayatState.onlyPiutang) {
      const detail = _parseTrxDetailJson(row);
      const sisa = Number(detail?.sisa ?? 0);
      if (sisa <= 0) return false;
    }
    // 8b. Filter jenis pengiriman (2 kategori + transaksi langsung/offline)
    if (_riwayatState.shippingFilter && _riwayatState.shippingFilter !== 'semua') {
      const shipKind = _rwDetectRowShippingKind(row);
      if (shipKind !== _riwayatState.shippingFilter) return false;
    }

    // 9. Pencarian bebas (ID, pelanggan, keterangan, metode, item detail_json)
    if (qLower) {
      const itemsText = _parseTrxDetailItems(row).map((it) => `${it.nama || it.nama_barang || ''}`).join(' ');
      const hay = [
        row.id,
        row.subjek,
        row.nama_pelanggan,
        row.kategori,
        row.tipe,
        row.metode,
        _getDisplayMethodLabel(row.metode, false),
        row.keterangan,
        row.catatan_revisi,
        itemsText
      ].join(' ').toLowerCase();
      if (!hay.includes(qLower)) return false;
    }

    return true;
  });

  // Pengurutan (aman untuk format waktu, nominal penjualan/piutang, dan tie-breaker deterministik)
  const _parseTimeMs = (val) => {
    if (!val) return 0;
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    const s = String(val).trim();
    if (!s) return 0;
    const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)
      ? s.replace(' ', 'T')
      : s;
    const t = Date.parse(normalized);
    if (Number.isFinite(t)) return t;
    const t2 = new Date(s).getTime();
    return Number.isFinite(t2) ? t2 : 0;
  };
  const _nominalVal = (r) => {
    const masuk = Math.max(0, Number(r?.masuk || 0));
    const keluar = Math.max(0, Number(r?.keluar || 0));
    const base = Math.max(masuk, keluar);
    if (typeof _rw2CalcSalesTurnover === 'function') {
      const calc = _rw2CalcSalesTurnover(r);
      if (calc && calc.isSales && Number(calc.omset || 0) > base) {
        return Number(calc.omset);
      }
    }
    return base;
  };
  const sortMode = String(_riwayatState.sortBy || 'waktu_desc');
  rows = rows.slice().sort((a, b) => {
    const ta = _parseTimeMs(a?.waktu);
    const tb = _parseTimeMs(b?.waktu);
    if (sortMode === 'waktu_asc') {
      if (ta !== tb) return ta - tb;
      return String(a?.id || '').localeCompare(String(b?.id || ''));
    }
    if (sortMode === 'nominal_desc') {
      const nb = _nominalVal(b);
      const na = _nominalVal(a);
      if (nb !== na) return nb - na;
      return tb - ta;
    }
    if (tb !== ta) return tb - ta;
    return String(b?.id || '').localeCompare(String(a?.id || ''));
  });

  _riwayatState.filteredRows = rows;
  window.filteredTransactions = rows;

  const totalPages = Math.max(1, Math.ceil(rows.length / _riwayatState.pageSize));
  if (_riwayatState.page > totalPages) _riwayatState.page = totalPages;
  if (_riwayatState.page < 1) _riwayatState.page = 1;

  _syncRiwayatToolbarState();
  updateRevisiBadge();

  if (options && options.skipListRender) {
    _rw2RenderKpiStrip(rows);
    if (typeof _rw2RenderBgProgressBanner === 'function') _rw2RenderBgProgressBanner();
    return;
  }
  if (typeof window.renderRiwayat === 'function') {
    window.renderRiwayat();
  }
}

function _isRangeCoveredByCache(targetPeriod, targetStart, targetEnd) {
  if (_riwayatState.cacheCoversAll && _riwayatState.lastFetchedAt > 0) return true;
  if (targetPeriod === 'semua') return false;
  if (!_riwayatState.cacheStartIso || !_riwayatState.cacheEndIso) return false;
  const req = _buildIsoRangeFromDateKeys(targetStart, targetEnd);
  const cStart = new Date(_riwayatState.cacheStartIso).getTime();
  const cEnd = new Date(_riwayatState.cacheEndIso).getTime();
  const rStart = new Date(req.startIso).getTime();
  const rEnd = new Date(req.endIso).getTime();
  return rStart >= cStart && rEnd <= cEnd;
}

// ============================================================================
// SET FILTER & SMART FETCH
// ============================================================================
async function setFilter(keyOrPatch, value = undefined, options = {}) {
  const prevPeriod = _riwayatState.period;
  const prevStart = _riwayatState.dateStart;
  const prevEnd = _riwayatState.dateEnd;

  const patch = (keyOrPatch && typeof keyOrPatch === 'object')
    ? keyOrPatch
    : { [keyOrPatch]: value };

  Object.keys(patch).forEach((k) => {
    if (Object.prototype.hasOwnProperty.call(_riwayatState, k)) {
      _riwayatState[k] = patch[k];
    }
  });

  // Reset halaman ke 1 saat kriteria filter berubah (kecuali saat pindah halaman / ukuran hal / ganti mode)
  const _isPagOnly = Object.keys(patch).every((k) => [
    'page', 'pageSize', 'ringkasanPage', 'ringkasanScope',
    'omsetChunkPage', 'omsetScope', 'omsetDayPage', 'omsetDayPageSize',
    'rekapanPage', 'rekapanPageSize', 'viewMode'
  ].includes(k));
  if (!_isPagOnly) {
    _riwayatState.page = 1;
    _riwayatState.ringkasanPage = 1;
    _riwayatState.omsetChunkPage = 1;
    _riwayatState.omsetDayPage = 1;
    _riwayatState.rekapanPage = 1;
  }

  // Jika user keluar dari filter kategori spesifik, bersihkan info tooltip aktif
  if (Object.prototype.hasOwnProperty.call(patch, 'categories') && (!Array.isArray(_riwayatState.categories) || !_riwayatState.categories.length)) {
    _riwayatState.tooltipCategory = '';
  }

  const dateChanged = (
    prevPeriod !== _riwayatState.period ||
    prevStart !== _riwayatState.dateStart ||
    prevEnd !== _riwayatState.dateEnd
  );

  const _nextSearchVal = String(_riwayatState.search || '').trim() || null;
  const _selCats = Array.isArray(_riwayatState.categories) ? _riwayatState.categories.filter(Boolean) : [];
  const _nextKatVal = (_selCats.length === 1) ? String(_selCats[0]).trim() : null;
  const _selMethods = Array.isArray(_riwayatState.methods) ? _riwayatState.methods.filter(Boolean) : [];
  const _nextMetVal = (_selMethods.length === 1) ? String(_selMethods[0]).trim() : null;
  const _nextRevisiVal = Boolean(_riwayatState.onlyRevisi);
  const _nextShowDelVal = Boolean(_riwayatState.showDeleted);
  const _isAdm = (typeof _isRiwayatAdmin === 'function') ? _isRiwayatAdmin() : false;
  const _shopO = (typeof _getRiwayatShopObj === 'function') ? _getRiwayatShopObj() : null;
  const _rawTk = String(_riwayatState.tokoKode ?? (!_isAdm ? (_shopO?.kode || '') : '')).trim().toLowerCase();
  const _nextTokoVal = (!_rawTk || _rawTk === 'semua' || _rawTk === 'all' || _isAdm) ? null : _rawTk;

  const _cacheFilteredByServer = Boolean(
    _riwayatState.cacheSearch ||
    _riwayatState.cacheKategori ||
    _riwayatState.cacheMetode ||
    _riwayatState.cacheTokoKode ||
    _riwayatState.cacheOnlyRevisi ||
    _riwayatState.cacheShowDeleted
  );
  const _searchChanged = (_riwayatState.cacheSearch ?? null) !== _nextSearchVal;
  const _inFlightSearchDiff = Boolean(_riwayatState.isFetching) && ((_riwayatState._pendingSearch ?? null) !== _nextSearchVal);
  const _serverFilterChanged = (
    _searchChanged ||
    (_riwayatState.cacheKategori ?? null) !== _nextKatVal ||
    (_riwayatState.cacheMetode ?? null) !== _nextMetVal ||
    (_riwayatState.cacheTokoKode ?? null) !== _nextTokoVal ||
    Boolean(_riwayatState.cacheOnlyRevisi) !== _nextRevisiVal ||
    Boolean(_riwayatState.cacheShowDeleted) !== _nextShowDelVal
  );
  /* KASIR_SMART_FALLBACK_SCOPE_V1 */
  const _hasSmartHook = Boolean(window.KasirSmartSearch && typeof window.KasirSmartSearch.searchRiwayatForHook === 'function');
  const _needSearchRefetch = _inFlightSearchDiff || (
    _searchChanged && (
      Boolean(_riwayatState.cacheSearch) ||
      Boolean(_riwayatState._smartSearchActive) ||
      Boolean(_riwayatState.hasMoreServer) ||
      (_hasSmartHook && Boolean(_nextSearchVal))
    )
  );
  const _needSmartScopeRefresh = Boolean(
    dateChanged && _hasSmartHook && (Boolean(_nextSearchVal) || Boolean(_riwayatState._smartSearchActive))
  );
  const _needServerRefetch = _needSearchRefetch || _needSmartScopeRefresh || (
    _serverFilterChanged && (_cacheFilteredByServer || _nextShowDelVal || Boolean(_riwayatState.hasMoreServer))
  );

  const mustFetchAll = (_riwayatState.period === 'semua' && prevPeriod !== 'semua');
  const needBlockingFetch = Boolean(
    options.forceFetch ||
    mustFetchAll ||
    (dateChanged && (_riwayatState.isLoadingMore || !_isRangeCoveredByCache(_riwayatState.period, _riwayatState.dateStart, _riwayatState.dateEnd)))
  );
  if (needBlockingFetch || _needServerRefetch) {
    await fetchTransactions({ showLoading: needBlockingFetch, force: Boolean(options.forceFetch) });
    return;
  }

  _applyFiltersAndRender();
}

function onRiwayatSearchInput(val) {
  const clearBtn = document.getElementById('rw-search-clear');
  if (clearBtn) clearBtn.classList.toggle('hidden', !String(val || '').trim());

  if (_riwayatSearchTimer) {
    clearTimeout(_riwayatSearchTimer);
    _riwayatSearchTimer = null;
  }
  _riwayatSearchTimer = setTimeout(() => {
    _riwayatSearchTimer = null;
    setFilter('search', String(val || ''));
  }, 180);
}

function onRiwayatSearchClear() {
  if (_riwayatSearchTimer) {
    clearTimeout(_riwayatSearchTimer);
    _riwayatSearchTimer = null;
  }
  const input = document.getElementById('rw-search-input');
  if (input) input.value = '';
  const clearBtn = document.getElementById('rw-search-clear');
  if (clearBtn) clearBtn.classList.add('hidden');
  if (window.KasirSmartSearch && typeof window.KasirSmartSearch.clearBanner === 'function') window.KasirSmartSearch.clearBanner();
  setFilter('search', '');
}

// ============================================================================
// SYNC TOOLBAR, ACTIVE CHIPS, BADGE REVISI & TOOLTIP KATEGORI
// ============================================================================
function _syncRiwayatToolbarState() {
  const periodLabel = document.getElementById('rw-period-label');
  if (periodLabel) periodLabel.textContent = _getPeriodChipLabel();

  const headerTitle = document.getElementById('rw-header-title');
  if (headerTitle) {
    const span = headerTitle.querySelector('span');
    if (span) span.textContent = _getRingkasTitle();
  }

  document.querySelectorAll('.rw-mode-btn').forEach((btn) => {
    const isAct = btn.getAttribute('data-rw-mode') === _riwayatState.viewMode;
    btn.className = `rw-mode-btn inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all shrink-0 ${isAct ? 'bg-slate-900 text-white shadow-sm' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`;
  });

  const filterBadge = document.getElementById('rw-filter-count-badge');
  const filterCount = _countActiveAdvancedFilters();
  if (filterBadge) {
    filterBadge.textContent = String(filterCount);
    filterBadge.classList.toggle('hidden', filterCount <= 0);
  }

  const revBtn = document.getElementById('btn-filter-revisi');
  if (revBtn) {
    revBtn.className = _riwayatState.onlyRevisi
      ? 'inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl border text-xs font-bold transition-all active:scale-95 bg-rose-600 border-rose-600 text-white shadow-sm'
      : 'inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl border text-xs font-bold transition-all active:scale-95 bg-white border-slate-200 text-slate-700 hover:bg-amber-50';
  }

  _renderActiveFilterChips();
  _renderCategoryTooltipBanner();
}

function _renderActiveFilterChips() {
  const wrap = document.getElementById('riwayat-active-chips');
  if (!wrap) return;

  const chips = [];
  const normCats = _getNormalizedFilterCategories();

  _riwayatState.categories.forEach((cat) => {
    const found = normCats.find((c) => c.value === cat);
    chips.push(`<button type="button" onclick="setFilter('categories', _riwayatState.categories.filter((x) => x !== '${escapeAttr(cat)}'))" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-bold hover:bg-blue-100"><span>Kategori: ${escapeHtml(found?.label || cat)}</span><i data-lucide="x" class="w-3 h-3"></i></button>`);
  });

  _riwayatState.methods.forEach((m) => {
    chips.push(`<button type="button" onclick="setFilter('methods', _riwayatState.methods.filter((x) => x !== '${escapeAttr(m)}'))" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold hover:bg-emerald-100"><span>Metode: ${escapeHtml(_getDisplayMethodLabel(m, true))}</span><i data-lucide="x" class="w-3 h-3"></i></button>`);
  });

  if (_riwayatState.tipe !== 'semua') {
    chips.push(`<button type="button" onclick="setFilter('tipe', 'semua')" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-bold"><span>Arus: ${escapeHtml(_riwayatState.tipe.toUpperCase())}</span><i data-lucide="x" class="w-3 h-3"></i></button>`);
  }
  if (_riwayatState.onlyRevisi) {
    chips.push(`<button type="button" onclick="setFilter('onlyRevisi', false)" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-bold"><span>Revisi Aktif</span><i data-lucide="x" class="w-3 h-3"></i></button>`);
  }
  if (_riwayatState.onlyPiutang) {
    chips.push(`<button type="button" onclick="setFilter('onlyPiutang', false)" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200 text-[10px] font-bold"><span>Ada Piutang/Sisa</span><i data-lucide="x" class="w-3 h-3"></i></button>`);
  }
  if (_riwayatState.shippingFilter && _riwayatState.shippingFilter !== 'semua') {
    const shipLabelMap = {
      instant_sameday: 'INSTANT / SAMEDAY',
      reguler_hemat_kargo: 'REGULER / HEMAT / KARGO',
      offline: 'Langsung / Offline'
    };
    const shipLbl = shipLabelMap[_riwayatState.shippingFilter] || _riwayatState.shippingFilter;
    chips.push(`<button type="button" onclick="setFilter('shippingFilter', 'semua')" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-cyan-50 text-cyan-700 border border-cyan-200 text-[10px] font-bold"><span>Pengiriman: ${escapeHtml(shipLbl)}</span><i data-lucide="x" class="w-3 h-3"></i></button>`);
  }
  if (_isRiwayatAdmin() && _riwayatState.tokoKode !== 'semua') {
    chips.push(`<button type="button" onclick="setFilter('tokoKode', 'semua')" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-purple-50 text-purple-700 border border-purple-200 text-[10px] font-bold"><span>Cabang: ${escapeHtml(_riwayatState.tokoKode.toUpperCase())}</span><i data-lucide="x" class="w-3 h-3"></i></button>`);
  }

  if (chips.length > 0) {
    chips.push('<button type="button" onclick="resetAdvancedFilter()" class="px-2 py-1 text-[10px] font-bold text-slate-500 hover:text-red-600 underline">Hapus Semua</button>');
    wrap.innerHTML = chips.join('\n');
    wrap.classList.remove('hidden');
    if (typeof refreshIcons === 'function') refreshIcons(wrap);
  } else {
    wrap.innerHTML = '';
    wrap.classList.add('hidden');
  }
}

function updateRevisiBadge() {
  const hiddenKeywords = _getHiddenKeywordsNonAdmin();
  const count = (_riwayatState.allRows || []).filter((r) => {
    if (!r || !_hasPendingRevisi(r)) return false;
    if (!_isRiwayatAdmin() && _isHiddenForNonAdmin(r, hiddenKeywords)) return false;
    return true;
  }).length;

  const badgeTargets = [
    document.getElementById('revisi-badge-count'),
    document.getElementById('nav-revisi-badge'),
    ...Array.from(document.querySelectorAll('[data-revisi-badge]'))
  ].filter(Boolean);

  badgeTargets.forEach((el) => {
    el.textContent = count > 99 ? '99+' : String(count);
    el.classList.toggle('hidden', count <= 0);
  });
  return count;
}

function filterByCategoryFromSummary(categoryName) {
  const clean = String(categoryName || '').trim().toUpperCase();
  if (!clean) return;
  _riwayatState.tooltipCategory = clean;
  setFilter({
    categories: [clean],
    viewMode: 'normal',
    page: 1
  });
  if (typeof toast === 'function') toast('info', `Menampilkan kategori: ${clean}`);
}

function _renderCategoryTooltipBanner() {
  const el = document.getElementById('riwayat-category-tooltip');
  if (!el) return;

  if (_riwayatState.viewMode !== 'ringkasan' || _riwayatState.tooltipDismissed) {
    el.innerHTML = '';
    el.classList.add('hidden');
    return;
  }

  el.className = 'flex items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-blue-50 border border-blue-200 text-blue-800 text-xs';
  el.innerHTML = [
    '<div class="flex items-center gap-2 min-w-0">',
    '  <i data-lucide="lightbulb" class="w-4 h-4 text-blue-600 shrink-0"></i>',
    '  <p class="leading-snug">Tips: Klik salah satu kartu <b>kategori</b> di bawah untuk langsung memfilter daftar transaksi normal.</p>',
    '</div>',
    '<button type="button" onclick="dismissCategoryTooltip()" class="px-2.5 py-1 rounded-xl bg-white border border-blue-200 text-[10px] font-bold hover:bg-blue-100 shrink-0">Mengerti</button>'
  ].join('\n');
  if (typeof refreshIcons === 'function') refreshIcons(el);
}

function dismissCategoryTooltip() {
  _riwayatState.tooltipDismissed = true;
  try {
    localStorage.setItem(_RIWAYAT_TOOLTIP_KEY, '1');
  } catch (_) {}
  _renderCategoryTooltipBanner();
}

// ============================================================================
// DATE MODAL & SHIFT MONTH
// ============================================================================
async function shiftRiwayatDay(deltaDays) {
  const step = Number(deltaDays) || 0;
  if (!step) return;

  _ensureDefaultPeriodInitialized();
  const today = _getTodayDateKey();

  let baseStart = _riwayatState.dateStart || today;
  let baseEnd = _riwayatState.dateEnd || baseStart;

  if (_riwayatState.period === 'kemarin') {
    baseStart = _addDaysToDateKey(today, -1);
    baseEnd = baseStart;
  } else if (_riwayatState.period === 'bulan_ini' || _riwayatState.period === 'bulan_lalu') {
    const rng = _getMonthRangeKeys(_riwayatState.monthKey || today.slice(0, 7));
    baseStart = step < 0 ? rng.start : rng.end;
    baseEnd = baseStart;
  } else if (_riwayatState.period === 'semua') {
    baseStart = today;
    baseEnd = today;
  }

  const nextStart = _addDaysToDateKey(baseStart, step);
  const nextEnd = _addDaysToDateKey(baseEnd, step);

  await setFilter({
    period: 'kustom',
    dateStart: nextStart,
    dateEnd: nextEnd,
    monthKey: _getMonthKeyFromDateKey(nextStart),
    page: 1,
    omsetDayPage: 1,
    ringkasanPage: 1,
    rekapanPage: 1
  });
}
window.shiftRiwayatDay = shiftRiwayatDay;
function openDateModal() {
  _ensureRiwayatModalsExist();
  const modal = document.getElementById('modal-riwayat-date');
  if (!modal) return;
  const sEl = document.getElementById('rw-date-start');
  const eEl = document.getElementById('rw-date-end');
  if (sEl) sEl.value = _riwayatState.dateStart || _getTodayDateKey();
  if (eEl) eEl.value = _riwayatState.dateEnd || _getTodayDateKey();
  modal.classList.remove('hidden');
  modal.style.display = 'flex';
  if (typeof activeModal !== 'undefined') activeModal = 'modal-riwayat-date';
  if (typeof refreshIcons === 'function') refreshIcons(modal);
}

function closeDateModal() {
  const modal = document.getElementById('modal-riwayat-date');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.style.display = 'none';
  if (typeof activeModal !== 'undefined' && activeModal === 'modal-riwayat-date') activeModal = null;
}

function applyQuickDatePreset(preset) {
  const today = _getTodayDateKey();
  let nextStart = today;
  let nextEnd = today;
  let nextMonthKey = today.slice(0, 7);

  if (preset === 'hari_ini') {
    nextStart = today;
    nextEnd = today;
  } else if (preset === 'kemarin') {
    const y = _addDaysToDateKey(today, -1);
    nextStart = y;
    nextEnd = y;
    nextMonthKey = y.slice(0, 7);
  } else if (preset === '7_hari') {
    nextStart = _addDaysToDateKey(today, -6);
    nextEnd = today;
  } else if (preset === 'bulan_ini') {
    const r = _getMonthRangeKeys(today.slice(0, 7));
    nextStart = r.start;
    nextEnd = r.end;
    nextMonthKey = r.monthKey;
  } else if (preset === 'bulan_lalu') {
    const [y, m] = today.slice(0, 7).split('-').map(Number);
    const prevDate = new Date(Date.UTC(y, m - 2, 1));
    const prevKey = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;
    const r = _getMonthRangeKeys(prevKey);
    nextStart = r.start;
    nextEnd = r.end;
    nextMonthKey = r.monthKey;
  } else if (preset === 'semua') {
    nextStart = null;
    nextEnd = null;
    nextMonthKey = null;
  }

  closeDateModal();
  setFilter({
    period: preset,
    monthKey: nextMonthKey,
    dateStart: nextStart,
    dateEnd: nextEnd
  }, undefined, { forceFetch: preset === 'semua' });
}

function applyCustomDateRange() {
  const s = String(document.getElementById('rw-date-start')?.value || '').trim();
  const e = String(document.getElementById('rw-date-end')?.value || '').trim();
  if (!s || !e) {
    if (typeof toast === 'function') toast('warning', 'Pilih tanggal awal dan tanggal akhir.');
    return;
  }
  const startKey = s <= e ? s : e;
  const endKey = s <= e ? e : s;
  closeDateModal();
  setFilter({
    period: 'kustom',
    monthKey: startKey.slice(0, 7),
    dateStart: startKey,
    dateEnd: endKey
  });
}

function shiftMonth(delta) {
  _ensureDefaultPeriodInitialized();
  const baseKey = _riwayatState.monthKey || _getTodayDateKey().slice(0, 7);
  const [year, month] = baseKey.split('-').map(Number);
  const target = new Date(Date.UTC(year, (month - 1) + Number(delta || 0), 1));
  const nextMonthKey = `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, '0')}`;
  const range = _getMonthRangeKeys(nextMonthKey);

  const thisMonthKey = _getTodayDateKey().slice(0, 7);
  setFilter({
    period: nextMonthKey === thisMonthKey ? 'bulan_ini' : 'bulan_lalu',
    monthKey: range.monthKey,
    dateStart: range.start,
    dateEnd: range.end
  });
}

// ============================================================================
// MODAL FILTER LANJUTAN (DINAMIS DARI getFilterCategories & getPaymentMethods)
// ============================================================================
function _rwExtractResiFromRow(row) {
  const ket = String(row?.keterangan || '');
  const ref = String(row?.referensi || row?.no_resi || row?._no_resi || '');
  const m = ket.match(/(?:\|\s*)?Resi\s*:?\s*([A-Z0-9-]{6,})/i);
  if (m && m[1]) return m[1].trim().toUpperCase();
  const courierRe = /\b(SPXID[A-Z0-9]+|NLID[A-Z0-9]+|JY\d{8,}|JX[A-Z0-9]+|ID\d{10,}|CM\d{8,}|JT\d{8,}|LP\d{10,}|JP\d{8,}|TK\d{8,})\b/i;
  const r = ref.match(courierRe);
  if (r && r[1]) return r[1].trim().toUpperCase();
  const b = ket.match(/\[\s*(SPXID[A-Z0-9]+|NLID[A-Z0-9]+|JY\d{8,}|JX[A-Z0-9]+|ID\d{10,}|CM\d{8,}|JT\d{8,}|LP\d{10,}|JP\d{8,}|TK\d{8,})\s*\]/i);
  return (b && b[1]) ? b[1].trim().toUpperCase() : '';
}

function _rwDetectRowShippingKind(row) {
  const srvKind = String(row?._shipping_kind || '').trim().toLowerCase();
  if (srvKind === 'instant_sameday') {
    return 'instant_sameday';
  }

  const shipMeta = [
    row?.jenis_pengiriman,
    row?.layanan_pengiriman,
    row?.shipping_type,
    row?._ekspedisi,
    row?.ekspedisi,
    row?.courier
  ].filter(Boolean).join(' ').toUpperCase();
  const ket = String(row?.keterangan || '').toUpperCase();
  const ref = String(row?.referensi || row?.no_resi || row?._no_resi || '').toUpperCase();
  const pel = String(row?.pelanggan || row?.subjek || '').toUpperCase();
  const resi = _rwExtractResiFromRow(row);
  const instantRe = /\b(INSTANT|SAMEDAY|SAME[-_\s]*DAY|GOSEND|GO[-_\s]*SEND|GOJEK|GO[-_\s]*JEK|GRABEXPRESS|GRAB[-_\s]*EXPRESS|GRAB\s*INSTANT|GRAB\s*SEND|GRABSEND|SHOPEE\s*INSTANT|SPX\s*INSTANT|LALAMOVE|MAXIM|BORZO)\b/;
  const hasMarketCtx = Boolean(srvKind && srvKind !== 'offline') || Boolean(resi) || /\[(?:SHOPEE|TIKTOK|TOKOPEDIA|LAZADA|OTHER|INSTAN)/.test(`${ket} ${pel}`);

  // Prioritas 1: Metadata ekspedisi/layanan (aman meskipun tanpa nomor resi)
  if (shipMeta && (instantRe.test(shipMeta) || /\bINSTAN\b/.test(shipMeta))) {
    return 'instant_sameday';
  }

  // Prioritas 2: Teks transaksi eksplisit layanan Instant/Sameday (hindari false positive "LEM INSTAN")
  const textBlob = `${ket} ${ref} ${pel} ${resi}`;
  if (instantRe.test(textBlob) || (hasMarketCtx && /\bINSTAN\b/.test(textBlob))) {
    return 'instant_sameday';
  }

  // Prioritas 3: Hormati klasifikasi server bila sudah tersedia (reguler_hemat_kargo / offline)
  if (srvKind === 'reguler_hemat_kargo' || srvKind === 'offline') {
    return srvKind;
  }

  // Prioritas 4 (fallback tanpa RPC): deteksi resi, kurir reguler, atau tag order marketplace
  const rawResiVal = String(row?._no_resi || row?.no_resi || '').trim();
  if (resi || rawResiVal) {
    return 'reguler_hemat_kargo';
  }
  if (/\b(REGULER|REGULAR|HEMAT|ECONOMY|EKONOMI|KARGO|CARGO|JTR|SICEPAT(?:\s*GOKIL)?|SPX\s*(?:HEMAT|STANDARD|EXPRESS)|JNT(?:\s*CARGO)?|J&T|ANTERAJA|ID\s*EXPRESS|FASTTRACK|NINJA)\b/.test(`${shipMeta} ${textBlob}`)) {
    return 'reguler_hemat_kargo';
  }
  if (/\[(?:SHOPEE|TIKTOK|TOKOPEDIA|LAZADA|OTHER)(?:\s+MANUAL)?\]\s*RESI\s+[A-Z0-9-]{4,}/.test(`${ket} ${pel}`)) {
    return 'reguler_hemat_kargo';
  }
  if (/\[(?:SHOPEE|TIKTOK|TOKOPEDIA|LAZADA|OTHER)(?:\s+MANUAL)?\]\s*PESANAN\s+[A-Z0-9-]{4,}/.test(`${ket} ${pel}`)) {
    return 'instant_sameday';
  }

  return 'offline';
}

function openAdvancedFilter() {
  _ensureRiwayatModalsExist();
  const modal = document.getElementById('modal-riwayat-filter');
  const body = document.getElementById('rw-adv-filter-body');
  if (!modal || !body) return;

  const categories = _getNormalizedFilterCategories();
  const methods = _getNormalizedPaymentMethods();
  const isAdm = _isRiwayatAdmin();
  const activeShops = (isAdm && typeof getActiveShops === 'function')
    ? getActiveShops(false)
    : [];

  const catHtml = categories.length
    ? categories.map((c) => {
        const checked = _riwayatState.categories.includes(c.value);
        return [
          '<label class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold cursor-pointer select-none transition-all hover:bg-slate-50 has-[:checked]:bg-blue-600 has-[:checked]:text-white has-[:checked]:border-blue-600 border-slate-200 text-slate-700">',
          `  <input type="checkbox" name="rw-adv-cat" value="${escapeAttr(c.value)}" class="sr-only" ${checked ? 'checked' : ''}>`,
          `  <span>${escapeHtml(c.label)}</span>`,
          '</label>'
        ].join('\n');
      }).join('\n')
    : '<p class="text-xs text-slate-400">Kategori filter belum dikonfigurasi di database.</p>';

  const metHtml = methods.length
    ? methods.map((m) => {
        const val = m.nama_db.toLowerCase();
        const checked = _riwayatState.methods.includes(val);
        const lbl = _getDisplayMethodLabel(m.nama_db, false);
        return [
          '<label class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold cursor-pointer select-none transition-all hover:bg-slate-50 has-[:checked]:bg-emerald-600 has-[:checked]:text-white has-[:checked]:border-emerald-600 border-slate-200 text-slate-700">',
          `  <input type="checkbox" name="rw-adv-metode" value="${escapeAttr(val)}" class="sr-only" ${checked ? 'checked' : ''}>`,
          `  <span>${escapeHtml(lbl)}${m.is_aktif ? '' : ' (Nonaktif)'}</span>`,
          '</label>'
        ].join('\n');
      }).join('\n')
    : '<p class="text-xs text-slate-400">Metode pembayaran belum dikonfigurasi di database.</p>';

  const branchHtml = (isAdm && activeShops.length > 0)
    ? [
        '<div class="space-y-2">',
        '  <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Filter Cabang</label>',
        '  <select id="rw-adv-toko" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500">',
        `    <option value="semua" ${_riwayatState.tokoKode === 'semua' ? 'selected' : ''}>Semua Cabang</option>`,
        activeShops.map((s) => `<option value="${escapeAttr(s.kode)}" ${_riwayatState.tokoKode === s.kode ? 'selected' : ''}>${escapeHtml(s.label_tampil)}</option>`).join('\n'),
        '  </select>',
        '</div>'
      ].join('\n')
    : '';

  body.innerHTML = [
    '<div class="space-y-2">',
    '  <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Arus Dana</label>',
    '  <div class="grid grid-cols-3 gap-2">',
    ['semua', 'masuk', 'keluar'].map((tp) => {
      const label = tp === 'semua' ? 'Semua' : (tp === 'masuk' ? 'Uang Masuk' : 'Uang Keluar');
      return `<label class="flex items-center justify-center py-2 px-3 rounded-xl border text-xs font-bold cursor-pointer has-[:checked]:bg-slate-900 has-[:checked]:text-white has-[:checked]:border-slate-900 border-slate-200 text-slate-600"><input type="radio" name="rw-adv-tipe" value="${tp}" class="sr-only" ${_riwayatState.tipe === tp ? 'checked' : ''}>${label}</label>`;
    }).join('\n'),
    '  </div>',
    '</div>',
    '<div class="space-y-2">',
    '  <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Kategori Transaksi</label>',
    `  <div class="flex flex-wrap gap-1.5">${catHtml}</div>`,
    '</div>',
    '<div class="space-y-2">',
    '  <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Metode Pembayaran</label>',
    `  <div class="flex flex-wrap gap-1.5">${metHtml}</div>`,
    '</div>',
    branchHtml,
    '<div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">',
    `  <label class="flex items-center gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer"><input type="checkbox" id="rw-adv-revisi" class="w-4 h-4 accent-rose-600" ${_riwayatState.onlyRevisi ? 'checked' : ''}><span class="text-xs font-bold text-slate-700">Hanya Revisi Aktif</span></label>`,
    `  <label class="flex items-center gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer"><input type="checkbox" id="rw-adv-piutang" class="w-4 h-4 accent-amber-500" ${_riwayatState.onlyPiutang ? 'checked' : ''}><span class="text-xs font-bold text-slate-700">Ada Sisa / Piutang</span></label>`,
    '    <div class="space-y-1.5">',
    '      <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Jenis Pengiriman / Transaksi</label>',
    '      <select id="rw-adv-shipping" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500">',
    `        <option value="semua" ${_riwayatState.shippingFilter === 'semua' ? 'selected' : ''}>Semua Pengiriman &amp; Transaksi</option>`,
    `        <option value="instant_sameday" ${_riwayatState.shippingFilter === 'instant_sameday' ? 'selected' : ''}>INSTANT / SAMEDAY</option>`,
    `        <option value="reguler_hemat_kargo" ${_riwayatState.shippingFilter === 'reguler_hemat_kargo' ? 'selected' : ''}>REGULER / HEMAT / KARGO</option>`,
    `        <option value="offline" ${_riwayatState.shippingFilter === 'offline' ? 'selected' : ''}>Transaksi Langsung / Offline</option>`,
    '      </select>',
    '    </div>',
    '</div>',
    '<div class="space-y-2">',
    '  <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Urutkan</label>',
    '  <select id="rw-adv-sort" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500">',
    `    <option value="waktu_desc" ${_riwayatState.sortBy === 'waktu_desc' ? 'selected' : ''}>Terbaru ke Terlama</option>`,
    `    <option value="waktu_asc" ${_riwayatState.sortBy === 'waktu_asc' ? 'selected' : ''}>Terlama ke Terbaru</option>`,
    `    <option value="nominal_desc" ${_riwayatState.sortBy === 'nominal_desc' ? 'selected' : ''}>Nominal Terbesar</option>`,
    '  </select>',
    '</div>'
  ].join('\n');

  modal.classList.remove('hidden');
  modal.style.display = 'flex';
  if (typeof activeModal !== 'undefined') activeModal = 'modal-riwayat-filter';
  if (typeof refreshIcons === 'function') refreshIcons(modal);
}

function closeAdvancedFilter() {
  const modal = document.getElementById('modal-riwayat-filter');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.style.display = 'none';
  if (typeof activeModal !== 'undefined' && activeModal === 'modal-riwayat-filter') activeModal = null;
}

function applyAdvancedFilter() {
  const categories = Array.from(document.querySelectorAll('input[name="rw-adv-cat"]:checked')).map((el) => el.value);
  const methods = Array.from(document.querySelectorAll('input[name="rw-adv-metode"]:checked')).map((el) => el.value);
  const tipe = document.querySelector('input[name="rw-adv-tipe"]:checked')?.value || 'semua';
  const onlyRevisi = Boolean(document.getElementById('rw-adv-revisi')?.checked);
  const onlyPiutang = Boolean(document.getElementById('rw-adv-piutang')?.checked);
  const shippingFilter = document.getElementById('rw-adv-shipping')?.value || 'semua';
  const tokoKode = document.getElementById('rw-adv-toko')?.value || 'semua';
  const sortBy = document.getElementById('rw-adv-sort')?.value || 'waktu_desc';

  closeAdvancedFilter();
  setFilter({ categories, methods, tipe, onlyRevisi, onlyPiutang, shippingFilter, tokoKode, sortBy });
}

function resetAdvancedFilter() {
  _riwayatState.shippingFilter = 'semua';
  closeAdvancedFilter();
  setFilter({
    categories: [],
    methods: [],
    tipe: 'semua',
    onlyRevisi: false,
    onlyPiutang: false,
    shippingFilter: 'semua',
    tokoKode: 'semua',
    sortBy: 'waktu_desc',
    tooltipCategory: ''
  });
}

// === [END_PART_6A] ===

// ============================================================================
// Bagian 2/2 (Part 6B): renderRiwayat(), KPI Strip, 5 Mode Tampilan,
// Paginasi, Modal Detail, Nota JPG, Revisi & Soft Delete Admin.
// ============================================================================
function _rw2Esc(v) {
  if (typeof escapeHtml === 'function') return escapeHtml(v);
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function _rw2Rp(v, prefix = true) {
  if (typeof formatRupiah === 'function') return formatRupiah(v, prefix);
  const n = Math.round(Number(v || 0));
  return (prefix ? 'Rp ' : '') + n.toLocaleString('id-ID');
}
function _rw2IsDeleted(row) {
  return String(row?.kategori || '').trim().toUpperCase() === 'DIHAPUS';
}
function _rw2IsTransfer(row) {
  const kat = String(row?.kategori || '').toUpperCase();
  const tp = String(row?.tipe || '').toUpperCase();
  return kat.includes('TRANSFER') || kat.includes('PINDAH') || tp === 'TRANSFER';
}
function _rw2RowIdxById(idOrRow) {
  const rows = _riwayatState.filteredRows || [];
  if (idOrRow && typeof idOrRow === 'object') return rows.indexOf(idOrRow);
  return rows.findIndex((r) => String(r?.id ?? '') === String(idOrRow ?? ''));
}

function _rw2RpcTotalNota() {
  return null;
}

function _rw2CanUseServerKpi() {
  if (!_riwayatState.serverUsedRpc) return false;
  const p = _riwayatState._lastRpcParams;
  if (!p || typeof p !== 'object') return false;

  const isEmpty = (v) => {
    if (v === null || v === undefined) return true;
    const s = String(v).trim().toLowerCase();
    return s === '' || s === 'semua' || s === 'all';
  };

  const selCats = Array.isArray(_riwayatState.categories) ? _riwayatState.categories.filter((x) => !isEmpty(x)) : [];
  if (selCats.length > 1) return false;
  const wantKat = selCats.length === 1 ? String(selCats[0]).trim().toLowerCase() : '';
  const paramKat = isEmpty(p.p_kategori) ? '' : String(p.p_kategori).trim().toLowerCase();
  if (wantKat !== paramKat) return false;

  const selMethods = Array.isArray(_riwayatState.methods) ? _riwayatState.methods.filter((x) => !isEmpty(x)) : [];
  if (selMethods.length > 1) return false;
  const wantMet = selMethods.length === 1 ? String(selMethods[0]).trim().toLowerCase() : '';
  const paramMet = isEmpty(p.p_metode) ? '' : String(p.p_metode).trim().toLowerCase();
  if (wantMet !== paramMet) return false;

  if (!isEmpty(_riwayatState.tipe)) return false;
  if (_riwayatState.onlyPiutang) return false;

  const wantShip = isEmpty(_riwayatState.shippingFilter) ? '' : String(_riwayatState.shippingFilter).trim().toLowerCase();
  const paramShip = isEmpty(p.p_shipping) ? '' : String(p.p_shipping).trim().toLowerCase();
  if (wantShip !== paramShip) return false;

  if (Boolean(_riwayatState.showDeleted) !== Boolean(p.p_show_deleted)) return false;
  if (Boolean(_riwayatState.onlyRevisi) !== Boolean(p.p_only_revisi)) return false;

  const wantSearch = String(_riwayatState.search || '').trim();
  const paramSearch = String(p.p_search || '').trim();
  if (wantSearch !== paramSearch) return false;

  const isAdm = (typeof _isRiwayatAdmin === 'function') ? _isRiwayatAdmin() : false;
  if (isAdm) {
    const wantToko = isEmpty(_riwayatState.tokoKode) ? '' : String(_riwayatState.tokoKode).trim().toLowerCase();
    const paramToko = isEmpty(p.p_toko_kode) ? '' : String(p.p_toko_kode).trim().toLowerCase();
    if (wantToko !== paramToko) return false;
  } else if (typeof _getHiddenKeywordsNonAdmin === 'function' && typeof _isHiddenForNonAdmin === 'function') {
    const hiddenKw = _getHiddenKeywordsNonAdmin();
    if (Array.isArray(hiddenKw) && hiddenKw.length > 0) {
      const hasHidden = (_riwayatState.allRows || []).some((r) => _isHiddenForNonAdmin(r, hiddenKw));
      if (hasHidden) return false;
    }
  }
  return true;
}

function _rw2RenderKpiStrip(rows) {
  const el = document.getElementById('riwayat-kpi-strip');
  if (!el) return;

  const useServer = _rw2CanUseServerKpi();
  let totalMasuk = 0;
  let totalKeluar = 0;
  let activeCount = 0;
  let revisiCount = 0;

  if (useServer) {
    totalMasuk = Number(_riwayatState.serverSumMasuk || 0);
    totalKeluar = Number(_riwayatState.serverSumKeluar || 0);
    activeCount = (_riwayatState.serverActiveCount !== null && _riwayatState.serverActiveCount !== undefined)
      ? Number(_riwayatState.serverActiveCount)
      : Number(_riwayatState.serverTotalCount || 0);
    revisiCount = (_riwayatState.serverRevisiCount !== null && _riwayatState.serverRevisiCount !== undefined)
      ? Number(_riwayatState.serverRevisiCount)
      : (rows || []).filter((r) => r && !_rw2IsDeleted(r) && _hasPendingRevisi(r)).length;
  } else {
    (rows || []).forEach((r) => {
      if (_rw2IsDeleted(r)) return;
      if (_hasPendingRevisi(r)) revisiCount++;
      if (_rw2IsTransfer(r)) return;
      activeCount++;
      totalMasuk += Number(r.masuk || 0);
      totalKeluar += Number(r.keluar || 0);
    });
  }

  const net = useServer && Number.isFinite(Number(_riwayatState.serverArusBersih))
    ? Number(_riwayatState.serverArusBersih)
    : (totalMasuk - totalKeluar);

  const loadedCount = Array.isArray(rows) ? rows.length : 0;
  const srvTotal = Number(_riwayatState.serverTotalCount || activeCount || 0);
  const kpiSub = useServer
    ? (_riwayatState.isLoadingMore
      ? `Memuat ${loadedCount.toLocaleString('id-ID')}/${srvTotal.toLocaleString('id-ID')} \u2022 Supabase RPC`
      : (revisiCount > 0
        ? `${revisiCount.toLocaleString('id-ID')} perlu revisi \u2022 Supabase RPC`
        : `${loadedCount.toLocaleString('id-ID')} baris dimuat \u2022 Supabase RPC`))
    : (revisiCount > 0
      ? `${revisiCount.toLocaleString('id-ID')} perlu revisi \u2022 filter lokal`
      : `${loadedCount.toLocaleString('id-ID')} baris tampil`);

  const card = (label, val, sub, cls) => [
    '<div class="modern-card p-3 sm:p-4">',
    `  <p class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">${_rw2Esc(label)}</p>`,
    `  <p class="text-sm sm:text-base font-black font-mono tabular-nums mt-1 ${cls}">${_rw2Esc(val)}</p>`,
    sub ? `  <p class="text-[10px] text-slate-500 mt-0.5 truncate">${_rw2Esc(sub)}</p>` : '',
    '</div>'
  ].join('\n');

  el.innerHTML = [
    card('Pemasukan', _rw2Rp(totalMasuk), useServer ? 'Supabase RPC (tanpa transfer & hapus)' : 'Tanpa transfer & hapus', 'text-emerald-600'),
    card('Pengeluaran', _rw2Rp(totalKeluar), useServer ? 'Supabase RPC (tanpa transfer & hapus)' : 'Tanpa transfer & hapus', 'text-rose-600'),
    card('Arus Bersih', _rw2Rp(net), net >= 0 ? 'Surplus periode ini' : 'Defisit periode ini', net >= 0 ? 'text-blue-600' : 'text-rose-600'),
    card('Transaksi Aktif', `${activeCount.toLocaleString('id-ID')} trx`, kpiSub, 'text-slate-800')
  ].join('\n');
}
/* KASIR_CLEAN_SEARCH_EMPTY_V1 */
/* KASIR_HIDE_BULAN_INI_V1 */
function _rw2IsViewingCurrentMonth() {
  const st = (typeof _riwayatState === 'object' && _riwayatState) ? _riwayatState : {};
  let curMonthKey = '';
  if (typeof _getTodayDateKey === 'function') {
    curMonthKey = String(_getTodayDateKey() || '').trim().slice(0, 7);
  }
  if (!/^\d{4}-\d{2}$/.test(curMonthKey)) {
    try {
      curMonthKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Makassar', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
    } catch (_) {
      const now = new Date();
      curMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    }
  }
  const parts = curMonthKey.split('-');
  const curY = parseInt(parts[0], 10);
  const curM = parseInt(parts[1], 10);
  const lastDay = String(new Date(curY, curM, 0).getDate()).padStart(2, '0');
  const curStart = `${curMonthKey}-01`;
  const curEnd = `${curMonthKey}-${lastDay}`;

  const p = String(st.period || '').trim().toLowerCase();
  const mk = String(st.monthKey || '').trim().slice(0, 7);
  const ds = String(st.dateStart || '').trim().slice(0, 10);
  const de = String(st.dateEnd || '').trim().slice(0, 10);

  const matchesFullCurRange = Boolean(ds === curStart && de === curEnd);
  if (matchesFullCurRange) return true;
  if (p === 'bulan_ini') {
    const mkOk = !mk || mk === curMonthKey;
    const rangeOk = (!ds && !de) || matchesFullCurRange;
    if (mkOk && rangeOk) return true;
  }
  if ((p === 'bulan_lalu' || p === 'month') && mk === curMonthKey && !ds && !de) return true;
  return false;
}
function _rw2RenderEmpty(listEl, pagEl) {
  if (pagEl) pagEl.innerHTML = '';
  const st = (typeof _riwayatState === 'object' && _riwayatState) ? _riwayatState : {};
  const qMain = String(st.search || '').trim();
  const qItem = String(st.itemSearch || '').trim();
  const hasSearch = Boolean(qMain || qItem);

  if (hasSearch) {
    const ssMeta = st._smartSearchMeta;
    const ssQuery = String((ssMeta && ssMeta.original_query) || '').trim().toLowerCase();
    const curQuery = String(qMain || qItem || '').trim().toLowerCase();
    const metaMatchesQuery = !ssQuery || !curQuery || ssQuery === curQuery;
    const hasFallbackRows = Boolean(
      metaMatchesQuery && ssMeta && (
        (Array.isArray(ssMeta.rows) && ssMeta.rows.length > 0) ||
        Number(ssMeta.total_count || 0) > 0 ||
        Boolean(ssMeta.pending_match)
      )
    );
    if (hasFallbackRows) {
      listEl.innerHTML = '';
      return;
    }
    const qLabel = [qMain, qItem].filter(Boolean).join(' / ');
    listEl.innerHTML = [
      '<div class="modern-card p-6 sm:p-8 text-center space-y-2">',
      '  <div class="w-10 h-10 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto"><i data-lucide="search-x" class="w-5 h-5"></i></div>',
      `  <div><p class="text-sm font-black text-slate-700">Tidak ada transaksi yang cocok</p><p class="text-xs text-slate-500 mt-0.5">Tidak ditemukan data untuk <b>${_rw2Esc(qLabel)}</b>.</p></div>`,
      '</div>'
    ].join('\n');
    if (typeof refreshIcons === 'function') refreshIcons(listEl);
    return;
  }

  const periodLabel = typeof _getPeriodChipLabel === 'function' ? _getPeriodChipLabel() : 'periode ini';
  const hideCurrentMonthBtn = _rw2IsViewingCurrentMonth();
  const allBtnClass = hideCurrentMonthBtn
    ? 'px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold'
    : 'px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold';
  const actionButtons = [
    hideCurrentMonthBtn ? '' : '    <button type="button" onclick="applyQuickDatePreset(\'bulan_ini\')" class="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold">Lihat Bulan Ini</button>',
    `    <button type="button" onclick="applyQuickDatePreset('semua')" class="${allBtnClass}">Tampilkan Semua</button>`
  ].filter(Boolean).join('\n');
  listEl.innerHTML = [
    '<div class="modern-card p-8 sm:p-10 text-center space-y-3">',
    '  <div class="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto"><i data-lucide="inbox" class="w-6 h-6"></i></div>',
    `  <div><p class="text-sm font-black text-slate-700">Belum ada transaksi</p><p class="text-xs text-slate-500 mt-0.5">Tidak ditemukan data pada filter <b>${_rw2Esc(periodLabel)}</b>.</p></div>`,
    '  <div class="flex flex-wrap justify-center gap-2 pt-1">',
    actionButtons,
    '  </div>',
    '</div>'
  ].join('\n');
  if (typeof refreshIcons === 'function') refreshIcons(listEl);
}

function _rw2GetBgProgressEl() {
  let el = document.getElementById('riwayat-bg-progress');
  if (el) return el;
  const listEl = document.getElementById('riwayat-list-container');
  if (!listEl || !listEl.parentNode) return null;
  el = document.createElement('div');
  el.id = 'riwayat-bg-progress';
  el.className = 'hidden';
  listEl.parentNode.insertBefore(el, listEl);
  return el;
}

function _rw2RenderBgProgressBanner() {
  const el = _rw2GetBgProgressEl();
  if (!el) return;
  if (_riwayatState.isLoadingMore) {
    const loaded = Number(_riwayatState.bgLoadedCount || (_riwayatState.allRows || []).length || 0);
    const total = Number(_riwayatState.bgTotalCount || _riwayatState.serverTotalCount || 0);
    const hasPct = total > 0 && total >= loaded;
    const pct = hasPct ? Math.min(99, Math.round((loaded / total) * 100)) : 0;
    const text = hasPct
      ? `Memuat data lanjutan di latar belakang: ${loaded.toLocaleString('id-ID')} / ${total.toLocaleString('id-ID')} transaksi (${pct}%)`
      : `Memuat data lanjutan di latar belakang: ${loaded.toLocaleString('id-ID')} transaksi dimuat...`;
    el.className = 'modern-card px-3.5 py-2.5 border border-blue-200 bg-blue-50/80 space-y-1.5';
    el.innerHTML = [
      '<div class="flex flex-wrap items-center justify-between gap-2">',
      '  <div class="flex items-center gap-2 min-w-0">',
      '    <span class="w-3.5 h-3.5 rounded-full border-2 border-blue-600 border-t-transparent animate-spin shrink-0"></span>',
      `    <span class="text-xs font-bold text-blue-800 truncate">${_rw2Esc(text)}</span>`,
      '  </div>',
      '  <button type="button" onclick="stopRiwayatBackgroundFetch()" class="px-2.5 py-1 rounded-lg bg-white hover:bg-blue-100 border border-blue-200 text-blue-700 text-[11px] font-bold shrink-0">Hentikan</button>',
      '</div>',
      '<div class="w-full h-1.5 rounded-full bg-blue-100 overflow-hidden">',
      `  <div class="h-full rounded-full bg-blue-600 transition-all duration-300" style="width:${hasPct ? pct : 65}%"></div>`,
      '</div>'
    ].join('\n');
    return;
  }
  if (_riwayatState.bgError) {
    const loaded = Number((_riwayatState.allRows || []).length || 0);
    el.className = 'modern-card px-3.5 py-2.5 border border-amber-200 bg-amber-50 flex flex-wrap items-center justify-between gap-2';
    el.innerHTML = [
      `  <span class="text-xs font-bold text-amber-800">Penarikan latar belakang berhenti di ${loaded.toLocaleString('id-ID')} transaksi: ${_rw2Esc(_riwayatState.bgError)}</span>`,
      '  <div class="flex items-center gap-1.5 shrink-0">',
      '    <button type="button" onclick="fetchTransactions({ force: true, showLoading: false })" class="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold">Muat Ulang</button>',
      '    <button type="button" onclick="_riwayatState.bgError=\'\';_rw2RenderBgProgressBanner()" class="px-2 py-1 rounded-lg bg-white border border-amber-200 text-amber-700 text-[11px] font-bold">Tutup</button>',
      '  </div>'
    ].join('\n');
    return;
  }
  el.className = 'hidden';
  el.innerHTML = '';
}
window._rw2RenderBgProgressBanner = _rw2RenderBgProgressBanner;

function _rw2BuildPagBarHtml(cfg) {
  const totalPages = Math.max(1, Number(cfg.totalPages || 1));
  const cur = Math.min(Math.max(1, Number(cfg.page || 1)), totalPages);
  const showAlways = Boolean(cfg.showAlways);
  if (!showAlways && totalPages <= 1) return '';

  const sizeOptsHtml = Array.isArray(cfg.pageSizeOptions) && cfg.pageSizeOptions.length && cfg.onSizeFn
    ? `<select onchange="${cfg.onSizeFn}(Number(this.value))" class="px-2 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500">` +
        cfg.pageSizeOptions.map((opt) => {
          const val = Number(opt);
          const lbl = val === 0 ? (cfg.zeroLabel || 'Semua') : `${val.toLocaleString('id-ID')} / hal`;
          const sel = Number(cfg.pageSize) === val ? ' selected' : '';
          return `<option value="${val}"${sel}>${_rw2Esc(lbl)}</option>`;
        }).join('') +
      '</select>'
    : '';

  const navHtml = totalPages > 1
    ? [
        '<div class="flex items-center gap-1.5">',
        `  <button type="button" onclick="${cfg.onPageFn}(1)" ${cur <= 1 ? 'disabled' : ''} class="px-2 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold disabled:opacity-40" title="Halaman Pertama">&laquo;</button>`,
        `  <button type="button" onclick="${cfg.onPageFn}(${cur - 1})" ${cur <= 1 ? 'disabled' : ''} class="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold disabled:opacity-40">Sebelumnya</button>`,
        '  <span class="inline-flex items-center gap-1 text-xs font-bold text-slate-600 px-1">',
        '    <span>Hal</span>',
        `    <input type="number" min="1" max="${totalPages}" value="${cur}" onchange="${cfg.onPageFn}(Number(this.value))" class="w-14 px-1.5 py-1 rounded-lg border border-slate-200 bg-white text-center text-xs font-black text-slate-800 outline-none focus:ring-2 focus:ring-blue-500">`,
        `    <span>/ ${totalPages.toLocaleString('id-ID')}</span>`,
        '  </span>',
        `  <button type="button" onclick="${cfg.onPageFn}(${cur + 1})" ${cur >= totalPages ? 'disabled' : ''} class="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold disabled:opacity-40">Berikutnya</button>`,
        `  <button type="button" onclick="${cfg.onPageFn}(${totalPages})" ${cur >= totalPages ? 'disabled' : ''} class="px-2 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold disabled:opacity-40" title="Halaman Terakhir">&raquo;</button>`,
        '</div>'
      ].join('\n')
    : '';

  return [
    '<div class="modern-card p-3 flex flex-wrap items-center justify-between gap-2">',
    `  <span class="text-xs font-bold text-slate-600">${_rw2Esc(cfg.totalLabel || '')}</span>`,
    navHtml,
    `  <div class="flex flex-wrap items-center gap-1.5">${sizeOptsHtml}${cfg.extraHtml || ''}</div>`,
    '</div>'
  ].join('\n');
}

function _rw2RenderPagination(pagEl, totalRows) {
  if (!pagEl) return;
  const pageSize = Math.max(10, Number(_riwayatState.pageSize || 30));
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
  const cur = Math.min(Math.max(1, Number(_riwayatState.page || 1)), totalPages);
  _riwayatState.page = cur;
  const start = totalRows > 0 ? ((cur - 1) * pageSize + 1) : 0;
  const end = Math.min(totalRows, cur * pageSize);
  pagEl.innerHTML = _rw2BuildPagBarHtml({
    page: cur,
    totalPages,
    totalLabel: `Menampilkan ${start.toLocaleString('id-ID')}–${end.toLocaleString('id-ID')} dari ${totalRows.toLocaleString('id-ID')} transaksi`,
    pageSize,
    pageSizeOptions: [30, 50, 100, 250, 500, 1000],
    onPageFn: 'setRiwayatPage',
    onSizeFn: 'setRiwayatPageSize',
    showAlways: totalRows > 1000
  });
}
const _rw2PiutDetailState = { items: [], query: '', limit: 50 };

function _rw2FmtInt(n) {
  return Math.max(0, Math.round(Number(n) || 0)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function _rw2ParseIdrNum(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  let s = String(raw || '').trim().replace(/,/g, '');
  if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

function _rw2FormatRawRpInText(str) {
  return String(str || '').replace(/Rp\s*([0-9]+)(?![0-9.,])/gi, (_, num) => {
    const n = Number(num);
    return Number.isFinite(n) ? _rw2Rp(n) : `Rp ${num}`;
  });
}

function _rw2IsPenerimaanPiutang(r) {
  if (!r) return false;
  const kat = String(r.kategori || '').trim().toUpperCase();
  if (kat === 'PENERIMAAN PIUTANG' || kat === 'PELUNASAN PIUTANG') return true;
  const det = _parseTrxDetailJson(r);
  if (det && typeof det === 'object' && String(det.kind || '').toUpperCase() === 'PENERIMAAN_PIUTANG') return true;
  const ket = String(r.keterangan || '').trim();
  return /^Penerimaan Piutang:/i.test(ket) || /^Pelunasan:\s*.*\[TRX-/i.test(ket);
}

function _rw2ParsePiutangReceipt(r) {
  if (!r) return null;
  const det = _parseTrxDetailJson(r) || {};
  const rawKet = String(r.keterangan || '');
  const structCount = (det && typeof det === 'object' && Array.isArray(det.allocations)) ? det.allocations.length : -1;
  const cacheKey = `${structCount}:${rawKet.length}:${rawKet.slice(0, 64)}:${rawKet.slice(-48)}:${Number(r.masuk || 0)}`;
  if (r._piutReceiptCache && r._piutReceiptCache.key === cacheKey) {
    return r._piutReceiptCache.value;
  }

  let workKet = rawKet.trim();
  let deletedNote = '';
  const delMatch = workKet.match(/\s*\[DIHAPUS:\s*([\s\S]*?)\]\s*$/i);
  if (delMatch) {
    deletedNote = delMatch[1].trim();
    workKet = workKet.slice(0, delMatch.index).trim();
  }

  let ref = (det && typeof det === 'object' && det.ref) ? String(det.ref).trim() : '';
  const refMatch = workKet.match(/\s*\u2022\s*Ref:\s*([^\[]+?)\s*$/i);
  if (refMatch) {
    if (!ref) ref = refMatch[1].trim();
    workKet = workKet.slice(0, refMatch.index).trim();
  }

  const allocations = [];
  let isStructured = false;
  if (structCount > 0) {
    isStructured = true;
    for (const a of det.allocations) {
      if (!a || typeof a !== 'object') continue;
      const idPenjualan = String(a.id_penjualan ?? a.id_ref ?? a.id ?? '').trim();
      const pelanggan = String(a.pelanggan ?? a.nama_pelanggan ?? a.nama ?? 'PELANGGAN').trim() || 'PELANGGAN';
      const nominal = _rw2ParseIdrNum(a.nominal ?? a.bayar ?? 0);
      if (idPenjualan || nominal > 0) {
        allocations.push({ id_penjualan: idPenjualan || '-', pelanggan, nominal });
      }
    }
  } else if (/^Penerimaan Piutang:/i.test(workKet)) {
    const reMulti = /(?:^Penerimaan Piutang:\s*|,\s*)([^,\[\]]+?)\s*\[(TRX-[^\]]+)\]\s*\(Rp\s*([0-9.,]+)\)/gi;
    let m;
    while ((m = reMulti.exec(workKet)) !== null) {
      allocations.push({
        pelanggan: String(m[1] || 'PELANGGAN').trim() || 'PELANGGAN',
        id_penjualan: String(m[2] || '').trim(),
        nominal: _rw2ParseIdrNum(m[3])
      });
    }
  } else {
    const mSingle = workKet.match(/^Pelunasan:\s*([^,\[\]]+?)\s*\[(TRX-[^\]]+)\](?:\s*\(Rp\s*([0-9.,]+)\))?/i);
    if (mSingle) {
      allocations.push({
        pelanggan: String(mSingle[1] || 'PELANGGAN').trim() || 'PELANGGAN',
        id_penjualan: String(mSingle[2] || '').trim(),
        nominal: mSingle[3] ? _rw2ParseIdrNum(mSingle[3]) : Math.max(0, Number(r.masuk || 0))
      });
    }
  }

  let pelSummary = [];
  if (det && typeof det === 'object' && Array.isArray(det.ringkasan_pelanggan) && det.ringkasan_pelanggan.length > 0) {
    pelSummary = det.ringkasan_pelanggan.map((p) => ({
      nama: String(p.nama || 'PELANGGAN').trim() || 'PELANGGAN',
      jumlah_nota: Number(p.jumlah_nota || 0),
      total: _rw2ParseIdrNum(p.total || 0)
    }));
  } else if (allocations.length > 0) {
    const map = new Map();
    for (const a of allocations) {
      const k = a.pelanggan.toUpperCase();
      if (!map.has(k)) map.set(k, { nama: a.pelanggan, jumlah_nota: 0, total: 0 });
      const entry = map.get(k);
      entry.jumlah_nota += 1;
      entry.total += Number(a.nominal || 0);
    }
    pelSummary = [...map.values()].sort((a, b) => (b.total - a.total) || a.nama.localeCompare(b.nama));
  }

  const sumAlloc = allocations.reduce((acc, a) => acc + Number(a.nominal || 0), 0);
  const masukNum = Number(r.masuk || 0);
  const total = masukNum > 0 ? masukNum : (Number(det.total || 0) > 0 ? Number(det.total) : sumAlloc);
  const jumlahNota = allocations.length || Number(det.jumlah_nota || 0);
  const jumlahPelanggan = pelSummary.length || Number(det.jumlah_pelanggan || 0);

  let summaryLine = '';
  if (allocations.length === 1) {
    const a = allocations[0];
    summaryLine = `Pelunasan 1 nota \u2022 ${a.pelanggan} [${a.id_penjualan}] (${_rw2Rp(a.nominal)})`;
  } else if (allocations.length >= 2 && allocations.length <= 3) {
    summaryLine = `Pelunasan ${allocations.length} nota \u2022 ` +
      allocations.map((a) => `${a.pelanggan} [${a.id_penjualan}] (${_rw2Rp(a.nominal)})`).join(', ');
  } else if (jumlahNota > 3) {
    summaryLine = `Pelunasan ${_rw2FmtInt(jumlahNota)} nota`;
    if (jumlahPelanggan > 1) {
      const topNames = pelSummary.slice(0, 2).map((p) => p.nama).join(', ');
      summaryLine += ` \u2022 ${_rw2FmtInt(jumlahPelanggan)} pelanggan${topNames ? ` (${topNames}${jumlahPelanggan > 2 ? ', dll.' : ''})` : ''}`;
    } else if (pelSummary.length === 1) {
      summaryLine += ` \u2022 ${pelSummary[0].nama}`;
    } else if (r.subjek) {
      summaryLine += ` \u2022 ${String(r.subjek).trim()}`;
    }
  } else {
    summaryLine = _rw2FormatRawRpInText(workKet || 'Penerimaan Piutang');
  }
  if (ref && !summaryLine.toLowerCase().includes(ref.toLowerCase())) {
    summaryLine += ` \u2022 Ref: ${ref}`;
  }

  const value = {
    isStructured,
    allocations,
    pelSummary,
    jumlahNota,
    jumlahPelanggan,
    total,
    ref,
    deletedNote,
    summaryLine,
    rawCleaned: _rw2FormatRawRpInText(workKet)
  };
  r._piutReceiptCache = { key: cacheKey, value };
  return value;
}

function _rw2RenderPiutAllocRowsHtml(filtered, limit) {
  if (!filtered.length) {
    return '<tr><td colspan="3" class="p-4 text-center text-slate-400">Tidak ada nota yang cocok dengan pencarian.</td></tr>';
  }
  return filtered.slice(0, limit).map((a, i) => (
    `<tr class="border-t border-slate-100 hover:bg-slate-50/70">` +
      `<td class="px-2.5 py-2 text-slate-400 font-mono text-[10px] align-top">${i + 1}</td>` +
      `<td class="px-2.5 py-2 align-top">` +
        `<p class="font-bold text-slate-700 leading-tight">${_rw2Esc(a.pelanggan)}</p>` +
        `<p class="text-[10px] font-mono text-slate-400 mt-0.5">${_rw2Esc(a.id_penjualan)}</p>` +
      `</td>` +
      `<td class="px-2.5 py-2 text-right font-mono font-bold text-slate-800 whitespace-nowrap align-top tabular-nums">${_rw2Esc(_rw2Rp(a.nominal))}</td>` +
    `</tr>`
  )).join('');
}

function _rw2UpdatePiutDetailDom() {
  const tbody = document.getElementById('rw2-piut-tbody');
  const infoEl = document.getElementById('rw2-piut-count');
  const moreBtn = document.getElementById('rw2-piut-more-btn');
  const footer = document.getElementById('rw2-piut-footer');
  if (!tbody) return;
  const q = String(_rw2PiutDetailState.query || '').trim().toLowerCase();
  const filtered = q
    ? _rw2PiutDetailState.items.filter((a) =>
        a.pelanggan.toLowerCase().includes(q) || a.id_penjualan.toLowerCase().includes(q))
    : _rw2PiutDetailState.items;
  const limit = Math.max(50, Number(_rw2PiutDetailState.limit || 50));
  tbody.innerHTML = _rw2RenderPiutAllocRowsHtml(filtered, limit);
  const shown = Math.min(filtered.length, limit);
  if (infoEl) {
    infoEl.textContent = `Menampilkan ${_rw2FmtInt(shown)} dari ${_rw2FmtInt(filtered.length)} nota`;
  }
  const rem = filtered.length - shown;
  if (footer) footer.classList.toggle('hidden', rem <= 0);
  if (moreBtn) {
    if (rem > 0) {
      moreBtn.classList.remove('hidden');
      moreBtn.textContent = `Tampilkan +${Math.min(100, rem)} nota (sisa ${_rw2FmtInt(rem)})`;
    } else {
      moreBtn.classList.add('hidden');
    }
  }
}

window._rw2FilterPiutDetail = function (val) {
  _rw2PiutDetailState.query = String(val || '');
  _rw2PiutDetailState.limit = 50;
  _rw2UpdatePiutDetailDom();
};

window._rw2MorePiutDetail = function () {
  _rw2PiutDetailState.limit = Number(_rw2PiutDetailState.limit || 50) + 100;
  _rw2UpdatePiutDetailDom();
};

function _rw2EscapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function _rw2IsJenisOrderanEnabledForShop(shop) {
  if (!shop || typeof shop !== 'object') return null;
  if (shop.tampil_jenis_orderan !== undefined && shop.tampil_jenis_orderan !== null) {
    return Boolean(shop.tampil_jenis_orderan);
  }
  return shop.tampilkan_jenis_orderan !== false;
}

function _rw2ShouldHideJenisOrderan(row = null) {
  const activeShop = (typeof _getRiwayatShopObj === 'function') ? _getRiwayatShopObj() : null;
  const getShop = (typeof getShopConfig === 'function') ? getShopConfig : null;

  // Cabang non-admin: selalu ikuti flag cabang aktif
  if (activeShop && !activeShop.is_admin) {
    return _rw2IsJenisOrderanEnabledForShop(activeShop) === false;
  }

  // Administrator: cek cabang transaksi / filter cabang dulu, lalu flag Administrator
  if (row && getShop) {
    const rowBranch = (typeof _getTrxBranchKode === 'function') ? _getTrxBranchKode(row) : '';
    if (rowBranch) {
      const enabled = _rw2IsJenisOrderanEnabledForShop(getShop(rowBranch));
      if (enabled === false) return true;
      if (enabled === true) return false;
    }
  }

  if (typeof _riwayatState !== 'undefined' && _riwayatState?.tokoKode && getShop) {
    const filterKode = String(_riwayatState.tokoKode).trim();
    if (filterKode && filterKode.toLowerCase() !== 'all' && filterKode.toLowerCase() !== 'semua') {
      const enabled = _rw2IsJenisOrderanEnabledForShop(getShop(filterKode));
      if (enabled === false) return true;
      if (enabled === true) return false;
    }
  }

  if (activeShop) {
    return _rw2IsJenisOrderanEnabledForShop(activeShop) === false;
  }
  return false;
}

function _rw2FormatKeteranganTampil(row) {
  const raw = String(row?.keterangan || '');
  if (!raw || !_rw2ShouldHideJenisOrderan(row)) return raw;

  const det = (typeof _parseTrxDetailJson === 'function') ? _parseTrxDetailJson(row) : null;
  const codes = new Set();
  const orderTypes = (typeof getOrderTypes === 'function') ? getOrderTypes() : [];
  if (Array.isArray(orderTypes)) {
    orderTypes.forEach((ot) => {
      const k = String(ot?.kode || '').trim().toUpperCase();
      if (k && k !== 'DIHAPUS') codes.add(k);
    });
  }
  const detJenis = String(det?.jenis_orderan || row?.jenis_orderan || '').trim().toUpperCase();
  if (detJenis && detJenis !== 'DIHAPUS') codes.add(detJenis);
  if (codes.size === 0) codes.add('LAIN-LAIN');

  const patterns = [...codes]
    .sort((a, b) => b.length - a.length)
    .map((c) => _rw2EscapeRegExp(c).replace(/\s*\/\s*/g, '\\s*\\/\\s*').replace(/\s+/g, '\\s+'));
  const tagRe = new RegExp('\\[\\s*(?:' + patterns.join('|') + ')\\s*\\](?!\\s*Pesanan\\b)', 'gi');

  return raw
    .replace(tagRe, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+-\s+-\s+/g, ' - ')
    .replace(/^\s*[-|•:,]+\s*/, '')
    .replace(/\s*[-|•:,]+\s*$/, '')
    .trim();
}

function _rw2RenderNormalOrRincian(listEl, pagEl, rows, detailed) {
  const pageSize = Math.max(10, Number(_riwayatState.pageSize || 30));
  const start = (Math.max(1, _riwayatState.page) - 1) * pageSize;
  const slice = rows.slice(start, start + pageSize);

  listEl.innerHTML = slice.map((r, offset) => {
    const idx = start + offset;
    const isDel = _rw2IsDeleted(r);
    const isTrf = _rw2IsTransfer(r);
    const isRev = _hasPendingRevisi(r);
    const pel = _getTrxPelanggan(r) || r.subjek || r.nama_pelanggan || '-';
    const masuk = Number(r.masuk || 0);
    const keluar = Number(r.keluar || 0);
    const tipeUp = String(r.tipe || '').trim().toUpperCase();
    const katLow = String(r.kategori || '').trim().toLowerCase();
    const isIn = (masuk > 0 || keluar > 0)
      ? (masuk >= keluar && masuk > 0)
      : (tipeUp === 'MASUK' || (tipeUp !== 'KELUAR' && (katLow === 'penjualan' || katLow === 'pelunasan piutang')));
    const amtVal = isIn ? masuk : (keluar > 0 ? keluar : masuk);
    const methodLabel = _getDisplayMethodLabel(r.metode, true) || r.metode || '-';
    const items = _parseTrxDetailItems(r);
    const detailObj = _parseTrxDetailJson(r) || {};
    const billing = _rw2CalcBilling(r, items, detailObj);
    const sisa = billing.sisa;
    const branch = _isRiwayatAdmin() ? _getTrxBranchKode(r) : '';
    const piutInfo = _rw2IsPenerimaanPiutang(r) ? _rw2ParsePiutangReceipt(r) : null;

    let itemsHtml = '';
    if (piutInfo && detailed && piutInfo.pelSummary.length > 0) {
      const topPel = piutInfo.pelSummary.slice(0, 5);
      itemsHtml = '<div class="mt-2 pt-2 border-t border-slate-100 space-y-1">' +
        topPel.map((p) =>
          `<div class="flex justify-between gap-2 text-[11px] text-slate-600"><span class="truncate">${_rw2Esc(p.nama)} <span class="text-slate-400">(${_rw2FmtInt(p.jumlah_nota)} nota)</span></span><span class="font-mono font-bold shrink-0 tabular-nums">${_rw2Esc(_rw2Rp(p.total, false))}</span></div>`
        ).join('') +
        (piutInfo.pelSummary.length > 5 ? `<p class="text-[10px] text-slate-400">+${_rw2FmtInt(piutInfo.pelSummary.length - 5)} pelanggan lainnya (buka Detail untuk cari nota)</p>` : '') +
        '</div>';
    } else if (detailed && items.length > 0) {
      itemsHtml = '<div class="mt-2 pt-2 border-t border-slate-100 space-y-1">' +
        items.map((it) => {
          const nm = it.nama || it.nama_barang || '-';
          const q = Number(it.qty || 1);
          const h = Number(it.harga || it.harga_satuan || 0);
          const sub = Number(it.subtotal ?? (q * h));
          return `<div class="flex justify-between gap-2 text-[11px] text-slate-600"><span class="truncate">${_rw2Esc(nm)} <span class="text-slate-400">x${q}</span></span><span class="font-mono font-bold shrink-0">${_rw2Esc(_rw2Rp(sub, false))}</span></div>`;
        }).join('') +
        '</div>';
    } else if (items.length > 0) {
      const ketUp = String(r.keterangan || '').toUpperCase();
      const extraItems = items
        .map((it) => String(it.nama || it.nama_barang || '').trim())
        .filter((nm) => nm && !ketUp.includes(nm.toUpperCase()));
      const uniqueExtra = [...new Set(extraItems)];
      const preview = uniqueExtra.slice(0, 2).join(', ');
      if (preview) itemsHtml = `<p class="text-[11px] text-slate-500 truncate mt-1">${_rw2Esc(preview)}${uniqueExtra.length > 2 ? ` +${uniqueExtra.length - 2} item` : ''}</p>`;
    }

    const badges = [
      r.kategori ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${isDel ? 'bg-rose-100 text-rose-700' : (isTrf ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-100 text-slate-600')}">${_rw2Esc(r.kategori)}</span>` : '',
      branch ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700 uppercase">${_rw2Esc(branch)}</span>` : '',
      isRev ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-100 text-amber-800">REVISI</span>' : '',
      (piutInfo && piutInfo.jumlahNota > 0) ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-50 text-emerald-700 border border-emerald-200">${_rw2FmtInt(piutInfo.jumlahNota)} nota</span>` : '',
      (piutInfo && piutInfo.jumlahPelanggan > 1) ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-50 text-sky-700 border border-sky-200">${_rw2FmtInt(piutInfo.jumlahPelanggan)} pelanggan</span>` : '',
      (piutInfo && piutInfo.ref) ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-violet-50 text-violet-700 border border-violet-200">Ref: ${_rw2Esc(piutInfo.ref)}</span>` : '',
      (!piutInfo && billing.diskon > 0) ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-50 text-rose-600 border border-rose-200">Diskon -${_rw2Esc(_rw2Rp(billing.diskon, false))}</span>` : '',
      (!piutInfo && billing.diskon > 0) ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-blue-50 text-blue-700">Tagihan ${_rw2Esc(_rw2Rp(billing.totalTagihan, false))}</span>` : '',
      (!piutInfo && sisa > 0) ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-orange-100 text-orange-700">Sisa ${_rw2Esc(_rw2Rp(sisa, false))}</span>` : ''
    ].filter(Boolean).join('');

    return [
      `<div class="modern-card p-3.5 sm:p-4 ${isDel ? 'opacity-60' : ''}">`,
      '  <div class="flex items-start justify-between gap-3">',
      '    <div class="min-w-0 flex-1">',
      `      <div class="flex flex-wrap items-center gap-1.5"><span class="text-xs sm:text-sm font-black text-slate-800 ${isDel ? 'line-through' : ''} truncate">${_rw2Esc(pel)}</span>${badges}</div>`,
      `      <p class="text-[10px] sm:text-[11px] text-slate-400 mt-0.5 font-mono">${_rw2Esc(_rw2FormatWaktu(r.waktu))} • ${_rw2Esc(methodLabel)}${r.id ? ' • ' + _rw2Esc(String(r.id)) : ''}</p>`,
      piutInfo
        ? `<p class="text-[11px] text-slate-600 mt-1 truncate">${_rw2Esc(piutInfo.summaryLine)}</p>${piutInfo.deletedNote ? `<p class="text-[10px] text-rose-600 mt-0.5 truncate">Dihapus: ${_rw2Esc(piutInfo.deletedNote)}</p>` : ''}`
        : (_rw2FormatKeteranganTampil(r) ? `<p class="text-[11px] text-slate-600 mt-1 break-words">${_rw2Esc(_rw2FormatKeteranganTampil(r))}</p>` : ''),
      itemsHtml,
      r.catatan_revisi ? `<p class="text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 mt-1.5">Revisi: ${_rw2Esc(r.catatan_revisi)}</p>` : '',
      '    </div>',
      '    <div class="text-right shrink-0">',
      `      <p class="text-xs sm:text-sm font-black font-mono tabular-nums ${isDel ? 'text-slate-400 line-through' : (isTrf ? 'text-indigo-600' : (isIn ? 'text-emerald-600' : 'text-rose-600'))}">${isTrf ? '' : (isIn ? '+' : '-')}${_rw2Esc(_rw2Rp(amtVal))}</p>`,
      '      <div class="flex justify-end gap-1 mt-2">',
      `        <button type="button" onclick="openTrxDetailModalByIdx(${idx})" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-bold">Detail</button>`,
      (String(r?.kategori || '').trim().toLowerCase() === 'penjualan' ? `        <button type="button" onclick="if(typeof shareNotaJPG==='function') shareNotaJPG(_riwayatState.filteredRows[${idx}])" class="px-2 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-[10px] font-bold">Nota</button>` : ''),
      `        <button type="button" onclick="copyTrxText(${idx})" class="px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[10px] font-bold">Salin</button>`,
      '      </div>',
      '    </div>',
      '  </div>',
      '</div>'
    ].join('\n');
  }).join('\n');

  _rw2RenderPagination(pagEl, rows.length);
  if (typeof refreshIcons === 'function') refreshIcons(listEl);
}

function _rw2RenderRingkasan(listEl, pagEl, rows) {
  const totalRows = rows.length;
  const chunkSize = Math.max(100, Number(_riwayatState.ringkasanChunkSize || 1000));
  const canChunk = totalRows > 1000;
  if (!canChunk && _riwayatState.ringkasanScope !== 'all') {
    _riwayatState.ringkasanScope = 'all';
    _riwayatState.ringkasanPage = 1;
  }
  const useChunk = canChunk && _riwayatState.ringkasanScope === 'chunk';
  const totalPages = Math.max(1, Math.ceil(totalRows / chunkSize));
  const curPage = Math.min(Math.max(1, Number(_riwayatState.ringkasanPage || 1)), totalPages);
  _riwayatState.ringkasanPage = curPage;

  const startIdx = (curPage - 1) * chunkSize;
  const endIdx = Math.min(totalRows, startIdx + chunkSize);
  const activeRows = useChunk ? rows.slice(startIdx, endIdx) : rows;

  const map = new Map();
  activeRows.forEach((r) => {
    if (_rw2IsDeleted(r)) return;
    const kat = String(r.kategori || 'LAINNYA').trim().toUpperCase();
    const cur = map.get(kat) || { kat, count: 0, masuk: 0, keluar: 0 };
    cur.count++;
    cur.masuk += Number(r.masuk || 0);
    cur.keluar += Number(r.keluar || 0);
    map.set(kat, cur);
  });
  const list = Array.from(map.values()).sort((a, b) => Math.max(b.masuk, b.keluar) - Math.max(a.masuk, a.keluar));
  const noticeHtml = useChunk
    ? `<div class="modern-card px-3.5 py-2 border border-amber-200 bg-amber-50 text-[11px] font-bold text-amber-800">Ringkasan halaman ${curPage}/${totalPages}: transaksi ${(startIdx + 1).toLocaleString('id-ID')}–${endIdx.toLocaleString('id-ID')} dari ${totalRows.toLocaleString('id-ID')}. KPI di atas tetap total keseluruhan.</div>`
    : '';

  if (!list.length) {
    if (useChunk) {
      listEl.innerHTML = noticeHtml + '<div class="modern-card p-6 text-center text-xs font-bold text-slate-500">Semua transaksi pada halaman ini berstatus terhapus. Gunakan tombol navigasi di bawah untuk pindah halaman atau lihat Semua.</div>';
      if (pagEl) {
        pagEl.innerHTML = _rw2BuildPagBarHtml({
          page: curPage,
          totalPages,
          totalLabel: `Bagian ${curPage}/${totalPages}: baris ${(startIdx + 1).toLocaleString('id-ID')}–${endIdx.toLocaleString('id-ID')} dari ${totalRows.toLocaleString('id-ID')} trx`,
          onPageFn: 'setRingkasanPage',
          extraHtml: `<button type="button" onclick="setRingkasanScope('all')" class="px-2.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold">Semua (${totalRows.toLocaleString('id-ID')})</button>`,
          showAlways: true
        });
      }
      return;
    }
    _rw2RenderEmpty(listEl, pagEl);
    return;
  }

  listEl.innerHTML = noticeHtml + '<div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">' + list.map((g, i) => {
    const net = g.masuk - g.keluar;
    return [
      `<button type="button" data-kat-idx="${i}" onclick="filterByCategoryFromSummary(this.getAttribute('data-kat'))" data-kat="${escapeAttr(g.kat)}" class="modern-card p-4 text-left hover:border-blue-300 transition-all space-y-1.5">`,
      `  <div class="flex items-center justify-between gap-2"><span class="text-xs font-black text-slate-800">${_rw2Esc(g.kat)}</span><span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-bold">${g.count} trx</span></div>`,
      '  <div class="grid grid-cols-3 gap-2 text-[11px] font-mono tabular-nums">',
      `    <div><p class="text-[9px] font-sans uppercase text-slate-400 font-bold">Masuk</p><p class="text-emerald-600 font-bold">${_rw2Esc(_rw2Rp(g.masuk, false))}</p></div>`,
      `    <div><p class="text-[9px] font-sans uppercase text-slate-400 font-bold">Keluar</p><p class="text-rose-600 font-bold">${_rw2Esc(_rw2Rp(g.keluar, false))}</p></div>`,
      `    <div class="text-right"><p class="text-[9px] font-sans uppercase text-slate-400 font-bold">Bersih</p><p class="font-black ${net >= 0 ? 'text-blue-600' : 'text-rose-600'}">${_rw2Esc(_rw2Rp(net, false))}</p></div>`,
      '  </div>',
      '</button>'
    ].join('\n');
  }).join('\n') + '</div>';

  if (pagEl) {
    if (!canChunk) {
      pagEl.innerHTML = '';
    } else if (useChunk) {
      pagEl.innerHTML = _rw2BuildPagBarHtml({
        page: curPage,
        totalPages,
        totalLabel: `Bagian ${curPage}/${totalPages}: baris ${(startIdx + 1).toLocaleString('id-ID')}–${endIdx.toLocaleString('id-ID')} dari ${totalRows.toLocaleString('id-ID')} trx`,
        onPageFn: 'setRingkasanPage',
        extraHtml: `<button type="button" onclick="setRingkasanScope('all')" class="px-2.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold">Semua (${totalRows.toLocaleString('id-ID')})</button>`,
        showAlways: true
      });
    } else {
      pagEl.innerHTML = _rw2BuildPagBarHtml({
        page: 1,
        totalPages: 1,
        totalLabel: `Ringkasan gabungan seluruh ${totalRows.toLocaleString('id-ID')} transaksi (${list.length} kategori, cocok KPI)`,
        extraHtml: `<button type="button" onclick="setRingkasanScope('chunk')" class="px-2.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold">Bagi per 1.000 (${totalPages} hal)</button>`,
        showAlways: true
      });
    }
  }
}

function _rw2IsPurePenjualan(row) {
  if (!row) return false;
  if (typeof _rw2IsDeleted === 'function' && _rw2IsDeleted(row)) return false;
  if (typeof _rw2IsTransfer === 'function' && _rw2IsTransfer(row)) return false;
  if (typeof _rw2IsPenerimaanPiutang === 'function' && _rw2IsPenerimaanPiutang(row)) return false;
  const ket = String(row?.keterangan || '');
  if (/\[DIHAPUS/i.test(ket)) return false;
  const kat = String(row?.kategori || '').trim().toUpperCase();
  return kat === 'PENJUALAN';
}

function _rw2SumDetailJsonItems(items) {
  if (!Array.isArray(items) || !items.length) return 0;
  return items.reduce((acc, it) => {
    const qtyRaw = it?.qty ?? it?.jumlah;
    const qtyNum = Number(qtyRaw);
    const qty = (qtyRaw !== undefined && qtyRaw !== null && String(qtyRaw).trim() !== '' && Number.isFinite(qtyNum)) ? qtyNum : 1;

    const hargaRaw = it?.harga ?? it?.harga_satuan ?? it?.price;
    const hargaNum = Number(hargaRaw);
    const harga = (hargaRaw !== undefined && hargaRaw !== null && String(hargaRaw).trim() !== '' && Number.isFinite(hargaNum)) ? hargaNum : 0;

    const subRaw = it?.subtotal ?? it?.total;
    const subNum = Number(subRaw);
    const hasSub = subRaw !== undefined && subRaw !== null && String(subRaw).trim() !== '' && Number.isFinite(subNum);
    return acc + (hasSub ? subNum : (qty * harga));
  }, 0);
}

function _rw2CalcSalesTurnover(row) {
  const isSales = _rw2IsPurePenjualan(row);
  const masuk = Math.max(0, Number(row?.masuk || 0));
  const keluar = Math.max(0, Number(row?.keluar || 0));

  // Non-penjualan (Penerimaan Piutang, Pelunasan Piutang, TRANSFER, dll.) tidak dihitung sebagai omset
  if (!isSales) {
    return {
      isSales: false,
      omset: 0,
      sisa: 0,
      masuk,
      keluar
    };
  }

  const items = (typeof _parseTrxDetailItems === 'function') ? _parseTrxDetailItems(row) : [];
  const detailObj = (typeof _parseTrxDetailJson === 'function') ? _parseTrxDetailJson(row) : {};
  const billing = (typeof _rw2CalcBilling === 'function') ? _rw2CalcBilling(row, items, detailObj) : null;
  const diskon = Math.max(0, Number(row?.diskon ?? billing?.diskon ?? 0));
  const itemsSum = _rw2SumDetailJsonItems(items);

  if (!billing) {
    const omsetFallback = itemsSum > 0 ? Math.max(0, itemsSum - diskon) : masuk;
    return {
      isSales: true,
      omset: omsetFallback,
      sisa: 0,
      masuk,
      keluar
    };
  }

  const sisa = Math.max(0, Number(billing.sisa || 0));
  const totalTagihan = Math.max(0, Number(billing.totalTagihan || 0));
  const piutangTotal = (billing.hasPiutang && billing.piutangTotal !== null && billing.piutangTotal !== undefined)
    ? Math.max(0, Number(billing.piutangTotal || 0))
    : 0;

  // Prioritas utama mengikuti detail_json (items_sum - diskon)
  let omset = 0;
  if (itemsSum > 0) {
    omset = Math.max(0, itemsSum - diskon);
  } else if (totalTagihan > 0) {
    omset = totalTagihan;
  } else if (piutangTotal > 0) {
    omset = piutangTotal;
  } else if (billing.subtotalKotor > 0) {
    omset = Math.max(0, Number(billing.subtotalKotor) - diskon);
  } else {
    omset = masuk + sisa;
  }

  return {
    isSales: true,
    omset,
    sisa,
    masuk,
    keluar
  };
}

const _rw2OmsetRpcState = {
  key: '',
  data: null,
  fetchedAt: 0,
  loadingKey: '',
  errorKey: '',
  errorMsg: '',
};
const _RW2_OMSET_RPC_TTL_MS = 15000;

function _rw2IsEmptyFilterVal(v) {
  if (v === null || v === undefined) return true;
  const s = String(v).trim().toLowerCase();
  return s === '' || s === 'semua' || s === 'all';
}

function _rw2HasNonEmptyArrayFilter(arr) {
  if (!Array.isArray(arr) || !arr.length) return false;
  return arr.some((x) => !_rw2IsEmptyFilterVal(x));
}

function _rw2GetOmsetRpcRequest(useChunk) {
  if (useChunk) return null;
  if (typeof supabaseClient === 'undefined' || !supabaseClient || typeof supabaseClient.rpc !== 'function') return null;
  const p = _riwayatState._lastRpcParams;
  if (!p || typeof p !== 'object') return null;

  if (!_rw2IsEmptyFilterVal(p.p_kategori)) return null;
  if (!_rw2IsEmptyFilterVal(p.p_metode)) return null;
  if (!_rw2IsEmptyFilterVal(p.p_shipping)) return null;
  if (p.p_show_deleted) return null;
  if (p.p_only_revisi) return null;

  if (_rw2HasNonEmptyArrayFilter(_riwayatState.categories)) return null;
  if (_rw2HasNonEmptyArrayFilter(_riwayatState.methods)) return null;
  if (!_rw2IsEmptyFilterVal(_riwayatState.tipe)) return null;
  if (!_rw2IsEmptyFilterVal(_riwayatState.shippingFilter)) return null;
  if (_riwayatState.onlyRevisi || _riwayatState.onlyPiutang || _riwayatState.showDeleted) return null;

  const isAdm = (typeof _isRiwayatAdmin === 'function') ? _isRiwayatAdmin() : false;
  if (isAdm) {
    const wantToko = _rw2IsEmptyFilterVal(_riwayatState.tokoKode) ? '' : String(_riwayatState.tokoKode).trim().toLowerCase();
    const paramToko = _rw2IsEmptyFilterVal(p.p_toko_kode) ? '' : String(p.p_toko_kode).trim().toLowerCase();
    if (wantToko !== paramToko) return null;
  }

  const stSearch = Object.prototype.hasOwnProperty.call(_riwayatState, 'search')
    ? _riwayatState.search
    : (Object.prototype.hasOwnProperty.call(_riwayatState, 'searchQuery') ? _riwayatState.searchQuery : null);
  if (stSearch !== null && String(stSearch || '').trim() !== String(p.p_search || '').trim()) {
    return null;
  }

  return {
    p_start: p.p_start || null,
    p_end: p.p_end || null,
    p_toko_kode: p.p_toko_kode || null,
    p_search: p.p_search || null,
  };
}

function _rw2RequestOmsetRpc(rpcReq, cacheKey) {
  if (_rw2OmsetRpcState.loadingKey === cacheKey) return;
  if (_rw2OmsetRpcState.errorKey === cacheKey && (Date.now() - _rw2OmsetRpcState.fetchedAt) < _RW2_OMSET_RPC_TTL_MS) return;

  _rw2OmsetRpcState.loadingKey = cacheKey;
  supabaseClient
    .rpc('get_omset_penjualan_harian', rpcReq)
    .then(({ data, error }) => {
      if (_rw2OmsetRpcState.loadingKey === cacheKey) _rw2OmsetRpcState.loadingKey = '';
      if (error || !data || data.success === false) {
        _rw2OmsetRpcState.errorKey = cacheKey;
        _rw2OmsetRpcState.errorMsg = (error && error.message) || (data && data.error) || 'Gagal memuat RPC omset';
        _rw2OmsetRpcState.fetchedAt = Date.now();
        console.warn('[riwayat] fallback lokal omset (RPC gagal):', _rw2OmsetRpcState.errorMsg);
      } else {
        _rw2OmsetRpcState.key = cacheKey;
        _rw2OmsetRpcState.data = data;
        _rw2OmsetRpcState.errorKey = '';
        _rw2OmsetRpcState.errorMsg = '';
        _rw2OmsetRpcState.fetchedAt = Date.now();
      }
      if ((_riwayatState.viewMode || 'normal') === 'omset') {
        const listEl = document.getElementById('riwayat-list-container');
        const pagEl = document.getElementById('riwayat-pagination-container');
        const curRows = Array.isArray(_riwayatState.filteredRows) ? _riwayatState.filteredRows : [];
        if (listEl && curRows.length) {
          _rw2RenderOmset(listEl, pagEl, curRows);
        }
      }
    })
    .catch((err) => {
      if (_rw2OmsetRpcState.loadingKey === cacheKey) _rw2OmsetRpcState.loadingKey = '';
      _rw2OmsetRpcState.errorKey = cacheKey;
      _rw2OmsetRpcState.errorMsg = String((err && err.message) || err || 'Error jaringan');
      _rw2OmsetRpcState.fetchedAt = Date.now();
      console.warn('[riwayat] fallback lokal omset (exception):', _rw2OmsetRpcState.errorMsg);
    });
}

function _rw2RenderOmset(listEl, pagEl, rows) {
  const totalRows = rows.length;
  const chunkSize = Math.max(100, Number(_riwayatState.omsetChunkSize || 1000));
  const canChunk = totalRows > 1000;
  if (!canChunk && _riwayatState.omsetScope !== 'all') {
    _riwayatState.omsetScope = 'all';
    _riwayatState.omsetChunkPage = 1;
  }
  const useChunk = canChunk && _riwayatState.omsetScope === 'chunk';
  const totalChunkPages = Math.max(1, Math.ceil(totalRows / chunkSize));
  const curChunkPage = Math.min(Math.max(1, Number(_riwayatState.omsetChunkPage || 1)), totalChunkPages);
  _riwayatState.omsetChunkPage = curChunkPage;

  const startIdx = (curChunkPage - 1) * chunkSize;
  const endIdx = Math.min(totalRows, startIdx + chunkSize);
  const activeRows = useChunk ? rows.slice(startIdx, endIdx) : rows;

  const rpcReq = _rw2GetOmsetRpcRequest(useChunk);
  const firstId = rows[0]?.id || '';
  const cacheKey = rpcReq
    ? JSON.stringify([rpcReq.p_start, rpcReq.p_end, rpcReq.p_toko_kode, rpcReq.p_search, firstId])
    : '';

  const hasFreshRpc = Boolean(
    rpcReq &&
    _rw2OmsetRpcState.data &&
    _rw2OmsetRpcState.key === cacheKey &&
    (Date.now() - _rw2OmsetRpcState.fetchedAt) < _RW2_OMSET_RPC_TTL_MS
  );
  if (rpcReq && !hasFreshRpc) {
    _rw2RequestOmsetRpc(rpcReq, cacheKey);
  }
  const useRpcData = Boolean(rpcReq && _rw2OmsetRpcState.data && _rw2OmsetRpcState.key === cacheKey);

  let days = [];
  let totalPenjualan = 0;
  let totalSisaPiutang = 0;
  let salesTrxCount = 0;
  let totalPiutangReceipt = 0;

  if (useRpcData) {
    const rpcData = _rw2OmsetRpcState.data;
    totalPenjualan = Math.max(0, Number(rpcData.total_omset || 0));
    totalSisaPiutang = Math.max(0, Number(rpcData.total_sisa_piutang || 0));
    salesTrxCount = Math.max(0, Number(rpcData.total_nota || 0));
    totalPiutangReceipt = Math.max(0, Number(rpcData.total_penerimaan_piutang || 0));

    const dailyArr = Array.isArray(rpcData.daily) ? rpcData.daily : [];
    days = dailyArr
      .map((d) => ({
        dk: String(d?.tgl_wita || 'Tanpa Tanggal'),
        count: Math.max(0, Number(d?.jml_nota || 0)),
        salesCount: Math.max(0, Number(d?.jml_nota || 0)),
        omset: Math.max(0, Number(d?.omset_penjualan || 0)),
        sisa: Math.max(0, Number(d?.sisa_piutang_sekarang || 0)),
      }))
      .filter((d) => d.salesCount > 0 || d.omset > 0)
      .sort((a, b) => b.dk.localeCompare(a.dk));
  } else {
    const byDay = new Map();
    activeRows.forEach((r) => {
      if (_rw2IsDeleted(r) || _rw2IsTransfer(r)) return;
      if (typeof _rw2IsPenerimaanPiutang === 'function' && _rw2IsPenerimaanPiutang(r)) {
        totalPiutangReceipt += Math.max(0, Number(r?.masuk || 0));
        return;
      }
      if (!_rw2IsPurePenjualan(r)) return;
      const calc = _rw2CalcSalesTurnover(r);
      if (!calc.isSales) return;

      const dk = _toLocalDateKey(r.waktu) || 'Tanpa Tanggal';
      totalPenjualan += calc.omset;
      totalSisaPiutang += calc.sisa;
      salesTrxCount++;

      const dObj = byDay.get(dk) || { dk, count: 0, salesCount: 0, omset: 0, sisa: 0 };
      dObj.count++;
      dObj.salesCount++;
      dObj.omset += calc.omset;
      dObj.sisa += calc.sisa;
      byDay.set(dk, dObj);
    });
    days = Array.from(byDay.values()).sort((a, b) => b.dk.localeCompare(a.dk));
  }

  const daySizeRaw = Number(_riwayatState.omsetDayPageSize);
  const dayPageSize = Number.isFinite(daySizeRaw) && daySizeRaw >= 0 ? (daySizeRaw === 0 ? 0 : Math.max(10, daySizeRaw)) : 30;
  const totalDayPages = (!useChunk && dayPageSize > 0) ? Math.max(1, Math.ceil(days.length / dayPageSize)) : 1;
  const curDayPage = Math.min(Math.max(1, Number(_riwayatState.omsetDayPage || 1)), totalDayPages);
  _riwayatState.omsetDayPage = curDayPage;
  const pagedDays = (!useChunk && dayPageSize > 0)
    ? days.slice((curDayPage - 1) * dayPageSize, curDayPage * dayPageSize)
    : days;

  const dayRows = pagedDays.map((d) => [
    '<div class="flex items-center justify-between gap-3 py-2.5 border-b border-slate-100 last:border-0 text-xs">',
    '  <div class="min-w-0">',
    `    <span class="font-bold text-slate-700">${_rw2Esc(typeof _formatShortDateLabel === 'function' ? _formatShortDateLabel(d.dk) : d.dk)}</span>`,
    `    <span class="text-[10px] text-slate-400 ml-1.5">(${Number(d.salesCount || 0).toLocaleString('id-ID')} nota)</span>`,
    d.sisa > 0 ? `    <span class="ml-1.5 px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 text-[10px] font-bold">Sisa ${_rw2Esc(_rw2Rp(d.sisa, false))}</span>` : '',
    '  </div>',
    '  <div class="font-mono tabular-nums text-right shrink-0">',
    `    <span class="text-emerald-600 font-black">${_rw2Esc(_rw2Rp(d.omset))}</span>`,
    '  </div>',
    '</div>'
  ].join('\n')).join('');

  let noticeHtml = '';
  if (useChunk) {
    noticeHtml = `<div class="modern-card px-3.5 py-2 border border-amber-200 bg-amber-50 text-[11px] font-bold text-amber-800">Omset halaman ${curChunkPage}/${totalChunkPages}: transaksi ${(startIdx + 1).toLocaleString('id-ID')}–${endIdx.toLocaleString('id-ID')} dari ${totalRows.toLocaleString('id-ID')} trx.</div>`;
  } else if (!useRpcData && rpcReq && _rw2OmsetRpcState.loadingKey === cacheKey) {
    noticeHtml = `<div class="modern-card px-3.5 py-2 border border-blue-200 bg-blue-50 text-[11px] font-bold text-blue-700">Menghitung total penjualan penuh dari Supabase RPC (sementara dari ${totalRows.toLocaleString('id-ID')} trx yang termuat)...</div>`;
  }

  const dayHeader = (!useChunk && totalDayPages > 1)
    ? `Omset Penjualan Harian (Hal ${curDayPage}/${totalDayPages} • ${days.length.toLocaleString('id-ID')} hari)`
    : `Omset Penjualan Harian (${days.length.toLocaleString('id-ID')} hari • ${salesTrxCount.toLocaleString('id-ID')} nota)`;

  listEl.innerHTML = [
    noticeHtml,
    '<div class="grid grid-cols-1 gap-3">',
    '  <div class="modern-card p-4 space-y-2">',
    '    <div class="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-slate-100">',
    `      <h3 class="text-xs font-extrabold uppercase tracking-wider text-slate-500">${_rw2Esc(dayHeader)}</h3>`,
    '      <div class="text-right font-mono tabular-nums">',
    `        <span class="text-xs font-black text-emerald-700">Total Penjualan: ${_rw2Esc(_rw2Rp(totalPenjualan))}</span>`,
    totalSisaPiutang > 0 ? `        <span class="block text-[10px] font-bold text-amber-700">Termasuk piutang belum lunas: ${_rw2Esc(_rw2Rp(totalSisaPiutang, false))}</span>` : '',
    totalPiutangReceipt > 0 ? `        <span class="block text-[10px] font-semibold text-slate-400">Di luar omset — Penerimaan piutang: ${_rw2Esc(_rw2Rp(totalPiutangReceipt, false))}</span>` : '',
    '      </div>',
    '    </div>',
    dayRows || '<p class="text-xs text-slate-400">Belum ada data penjualan.</p>',
    '  </div>',
    '</div>'
  ].join('\n');

  if (pagEl) {
    if (useChunk) {
      pagEl.innerHTML = _rw2BuildPagBarHtml({
        page: curChunkPage,
        totalPages: totalChunkPages,
        totalLabel: `Bagian ${curChunkPage}/${totalChunkPages}: baris ${(startIdx + 1).toLocaleString('id-ID')}–${endIdx.toLocaleString('id-ID')} dari ${totalRows.toLocaleString('id-ID')} trx`,
        onPageFn: 'setOmsetChunkPage',
        extraHtml: `<button type="button" onclick="setOmsetScope('all')" class="px-2.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold">Semua (${totalRows.toLocaleString('id-ID')})</button>`,
        showAlways: true
      });
    } else if (useRpcData) {
      const dStart = days.length > 0 ? ((curDayPage - 1) * (dayPageSize || days.length) + 1) : 0;
      const dEnd = dayPageSize > 0 ? Math.min(days.length, curDayPage * dayPageSize) : days.length;
      pagEl.innerHTML = _rw2BuildPagBarHtml({
        page: curDayPage,
        totalPages: totalDayPages,
        totalLabel: totalDayPages > 1
          ? `Omset Harian ${dStart}–${dEnd} dari ${days.length.toLocaleString('id-ID')} hari (${salesTrxCount.toLocaleString('id-ID')} nota penuh • Supabase RPC)`
          : `Total lengkap ${salesTrxCount.toLocaleString('id-ID')} nota (${days.length.toLocaleString('id-ID')} hari • Supabase RPC)`,
        pageSize: dayPageSize,
        pageSizeOptions: days.length > 30 ? [30, 60, 100, 1000, 0] : [],
        zeroLabel: 'Semua hari',
        onPageFn: 'setOmsetDayPage',
        onSizeFn: 'setOmsetDayPageSize',
        extraHtml: '',
        showAlways: true
      });
    } else if (totalDayPages > 1 || canChunk) {
      const toggleBtn = canChunk
        ? `<button type="button" onclick="setOmsetScope('chunk')" class="px-2.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold">Per 1.000 trx (${totalChunkPages} hal)</button>`
        : '';
      const dStart = days.length > 0 ? ((curDayPage - 1) * (dayPageSize || days.length) + 1) : 0;
      const dEnd = dayPageSize > 0 ? Math.min(days.length, curDayPage * dayPageSize) : days.length;
      pagEl.innerHTML = _rw2BuildPagBarHtml({
        page: curDayPage,
        totalPages: totalDayPages,
        totalLabel: totalDayPages > 1
          ? `Omset Harian ${dStart}–${dEnd} dari ${days.length.toLocaleString('id-ID')} hari (${salesTrxCount.toLocaleString('id-ID')} nota)`
          : `Filter lokal aktif: ${salesTrxCount.toLocaleString('id-ID')} nota dari ${totalRows.toLocaleString('id-ID')} trx`,
        pageSize: dayPageSize,
        pageSizeOptions: days.length > 30 ? [30, 60, 100, 1000, 0] : [],
        zeroLabel: 'Semua hari',
        onPageFn: 'setOmsetDayPage',
        onSizeFn: 'setOmsetDayPageSize',
        extraHtml: toggleBtn,
        showAlways: canChunk
      });
    } else {
      pagEl.innerHTML = '';
    }
  }
}
function _rw2RenderRekapanFallback(listEl, pagEl, rows) {
  const itemMap = new Map();
  rows.forEach((r) => {
    if (_rw2IsDeleted(r) || _rw2IsTransfer(r)) return;
    _parseTrxDetailItems(r).forEach((it) => {
      const nm = String(it.nama || it.nama_barang || 'ITEM').trim().toUpperCase();
      const q = Number(it.qty || 1);
      const sub = Number(it.subtotal ?? (q * Number(it.harga || it.harga_satuan || 0)));
      const cur = itemMap.get(nm) || { nm, qty: 0, total: 0 };
      cur.qty += q; cur.total += sub;
      itemMap.set(nm, cur);
    });
  });
  const list = Array.from(itemMap.values()).sort((a, b) => b.total - a.total);
  if (!list.length) { _rw2RenderEmpty(listEl, pagEl); return; }

  const pageSize = Math.max(50, Math.min(1000, Number(_riwayatState.rekapanPageSize || 1000)));
  const totalPages = Math.max(1, Math.ceil(list.length / pageSize));
  const cur = Math.min(Math.max(1, Number(_riwayatState.rekapanPage || 1)), totalPages);
  _riwayatState.rekapanPage = cur;
  const startIdx = (cur - 1) * pageSize;
  const slice = list.slice(startIdx, startIdx + pageSize);

  window._rekapanPaginationMeta = {
    isGrouped: false,
    page: cur,
    pageSize,
    totalPages,
    totalItems: list.length,
    totalGroups: 0,
    sourceTrxCount: rows.length,
    displayStart: startIdx + 1,
    displayEnd: startIdx + slice.length
  };

  listEl.innerHTML = '<div class="modern-card p-4 overflow-x-auto"><table class="w-full text-xs"><thead><tr class="text-left text-[10px] uppercase text-slate-400 border-b"><th class="pb-2">Nama Barang</th><th class="pb-2 text-right">Qty</th><th class="pb-2 text-right">Total</th></tr></thead><tbody>' +
    slice.map((it) => `<tr class="border-b border-slate-100 last:border-0"><td class="py-2 font-bold text-slate-700">${_rw2Esc(it.nm)}</td><td class="py-2 text-right font-mono">${it.qty}</td><td class="py-2 text-right font-mono font-black text-blue-600">${_rw2Esc(_rw2Rp(it.total))}</td></tr>`).join('') +
    '</tbody></table></div>';

  _rw2RenderRekapanPaginationBar();
}

function _rw2RenderRekapanPaginationBar() {
  const pagEl = document.getElementById('riwayat-pagination-container');
  if (!pagEl || _riwayatState.viewMode !== 'rekapan') return;
  const meta = window._rekapanPaginationMeta;
  if (!meta) { pagEl.innerHTML = ''; return; }
  const showAlways = Number(meta.sourceTrxCount || 0) > 1000 || Number(meta.totalItems || 0) > 1000;
  const unitLabel = meta.isGrouped ? `item (${Number(meta.totalGroups || 0).toLocaleString('id-ID')} grup)` : 'item';
  const totalLabel = meta.totalItems > 0
    ? `Menampilkan ${Number(meta.displayStart || 0).toLocaleString('id-ID')}–${Number(meta.displayEnd || 0).toLocaleString('id-ID')} dari ${Number(meta.totalItems || 0).toLocaleString('id-ID')} ${unitLabel}`
    : '';
  pagEl.innerHTML = _rw2BuildPagBarHtml({
    page: meta.page,
    totalPages: meta.totalPages,
    totalLabel,
    pageSize: meta.pageSize,
    pageSizeOptions: [100, 250, 500, 1000],
    onPageFn: 'setRekapanPage',
    onSizeFn: 'setRekapanPageSize',
    showAlways
  });
}
window._rw2RenderRekapanPaginationBar = _rw2RenderRekapanPaginationBar;
const _barangTerjualState = {
  keyword: '',
  sortBy: 'qty_desc' // 'qty_desc' | 'total_desc' | 'nama_asc'
};

function _rw2ExtractSalesItemsForRekap(row) {
  const kat = String(row?.kategori || '').trim().toLowerCase();
  const tp = String(row?.tipe || '').trim().toUpperCase();
  const isSales = kat === 'penjualan' || kat.includes('penjualan') || tp === 'PENJUALAN';
  if (!isSales) return [];

  const rawItems = (typeof _parseTrxDetailItems === 'function') ? _parseTrxDetailItems(row) : [];
  if (Array.isArray(rawItems) && rawItems.length > 0) {
    return rawItems.map((it) => {
      const nama = String(it?.nama_barang ?? it?.nama ?? it?.item ?? it?.produk ?? row?.subjek ?? 'ITEM').trim() || 'ITEM';
      const qty = Math.max(0, Number(it?.qty ?? it?.jumlah ?? 1) || 0);
      const harga = Math.max(0, Number(it?.harga_satuan ?? it?.harga ?? it?.price ?? 0) || 0);
      const rawSub = Number(it?.subtotal ?? it?.total);
      const subtotal = Number.isFinite(rawSub) && rawSub >= 0 ? rawSub : (qty * harga);
      return { nama, qty, subtotal };
    });
  }

  const masuk = Math.max(0, Number(row?.masuk || 0));
  const fallbackNama = String(row?.subjek || _rw2FormatKeteranganTampil(row) || 'PENJUALAN').trim() || 'PENJUALAN';
  return [{ nama: fallbackNama, qty: 1, subtotal: masuk }];
}

function setBarangTerjualKeyword(val) {
  _barangTerjualState.keyword = String(val || '');
  renderRiwayat();
  const inp = document.getElementById('bt-local-search');
  if (inp) {
    inp.focus();
    const len = inp.value.length;
    inp.setSelectionRange(len, len);
  }
}
window.setBarangTerjualKeyword = setBarangTerjualKeyword;

function setBarangTerjualSort(val) {
  _barangTerjualState.sortBy = ['qty_desc', 'total_desc', 'nama_asc'].includes(val) ? val : 'qty_desc';
  renderRiwayat();
}
window.setBarangTerjualSort = setBarangTerjualSort;

function copyBarangTerjualSummary() {
  const rows = Array.isArray(_riwayatState.filteredRows) ? _riwayatState.filteredRows : [];
  const map = new Map();
  rows.forEach((r) => {
    if (_rw2IsDeleted(r) || _rw2IsTransfer(r)) return;
    const trxId = String(r?.id || r?.invoice || Math.random());
    _rw2ExtractSalesItemsForRekap(r).forEach((it) => {
      const key = it.nama.toUpperCase();
      const cur = map.get(key) || { nama: it.nama, qty: 0, total: 0, notas: new Set() };
      cur.qty += it.qty;
      cur.total += it.subtotal;
      cur.notas.add(trxId);
      map.set(key, cur);
    });
  });
  const list = Array.from(map.values()).sort((a, b) => b.qty - a.qty || b.total - a.total);
  const kw = String(_barangTerjualState.keyword || '').trim().toLowerCase();
  const filtered = kw ? list.filter((x) => x.nama.toLowerCase().includes(kw)) : list;
  const totalQty = filtered.reduce((s, x) => s + x.qty, 0);
  const totalRp = filtered.reduce((s, x) => s + x.total, 0);
  const lines = [
    '*REKAPAN BARANG TERJUAL*',
    ...filtered.map((x, i) => `${i + 1}. ${x.nama} — ${x.qty.toLocaleString('id-ID')} pcs (${_rw2Rp(x.total)})`),
    '',
    `Total Jenis Barang: ${filtered.length.toLocaleString('id-ID')}`,
    `Total Qty: ${totalQty.toLocaleString('id-ID')}`,
    `Total Nilai: ${_rw2Rp(totalRp)}`
  ];
  const txt = lines.join('\n');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(txt).then(() => {
      if (typeof toast === 'function') toast('success', 'Rekapan barang terjual disalin ke clipboard.');
    }).catch(() => {});
  }
}
window.copyBarangTerjualSummary = copyBarangTerjualSummary;

function _rw2RenderBarangTerjual(listEl, pagEl, rows) {
  if (pagEl) pagEl.innerHTML = '';

  const itemMap = new Map();
  let salesTrxCount = 0;

  rows.forEach((r) => {
    if (_rw2IsDeleted(r) || _rw2IsTransfer(r)) return;
    const items = _rw2ExtractSalesItemsForRekap(r);
    if (!items.length) return;
    salesTrxCount++;
    const trxKey = String(r?.id || r?.invoice || salesTrxCount);

    items.forEach((it) => {
      const key = it.nama.toUpperCase();
      const cur = itemMap.get(key) || {
        nama: it.nama,
        qty: 0,
        total: 0,
        notas: new Set()
      };
      cur.qty += it.qty;
      cur.total += it.subtotal;
      cur.notas.add(trxKey);
      itemMap.set(key, cur);
    });
  });

  let list = Array.from(itemMap.values());
  const kw = String(_barangTerjualState.keyword || '').trim().toLowerCase();
  if (kw) {
    list = list.filter((it) => it.nama.toLowerCase().includes(kw));
  }

  const sortBy = _barangTerjualState.sortBy || 'qty_desc';
  list.sort((a, b) => {
    if (sortBy === 'total_desc') return b.total - a.total || b.qty - a.qty;
    if (sortBy === 'nama_asc') return a.nama.localeCompare(b.nama, 'id', { sensitivity: 'base' });
    return b.qty - a.qty || b.total - a.total;
  });

  const sumQty = list.reduce((s, it) => s + it.qty, 0);
  const sumTotal = list.reduce((s, it) => s + it.total, 0);

  const bodyRows = list.length
    ? list.map((it, idx) => {
        const notaCount = it.notas.size;
        const avgPrice = it.qty > 0 ? Math.round(it.total / it.qty) : 0;
        return [
          '<tr class="border-b border-slate-100 hover:bg-slate-50/80 text-xs">',
          `  <td class="py-2.5 px-3 text-slate-400 font-mono">${idx + 1}</td>`,
          `  <td class="py-2.5 px-3 font-bold text-slate-800">${_rw2Esc(it.nama)}</td>`,
          `  <td class="py-2.5 px-3 text-center text-slate-500 font-mono">${notaCount.toLocaleString('id-ID')}</td>`,
          `  <td class="py-2.5 px-3 text-right font-mono font-black text-indigo-700">${it.qty.toLocaleString('id-ID')}</td>`,
          `  <td class="py-2.5 px-3 text-right font-mono text-slate-600">${_rw2Esc(_rw2Rp(avgPrice, false))}</td>`,
          `  <td class="py-2.5 px-3 text-right font-mono font-black text-emerald-700">${_rw2Esc(_rw2Rp(it.total))}</td>`,
          '</tr>'
        ].join('\n');
      }).join('\n')
    : '<tr><td colspan="6" class="py-8 text-center text-xs text-slate-400">Tidak ada barang terjual sesuai filter aktif.</td></tr>';

  listEl.innerHTML = [
    '<div class="modern-card p-4 space-y-3">',
    '  <div class="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">',
    '    <div>',
    '      <h3 class="text-xs font-extrabold uppercase tracking-wider text-slate-700">Rekapan Barang Terjual (Sesuai Filter)</h3>',
    `      <p class="text-[11px] text-slate-500 mt-0.5">${list.length.toLocaleString('id-ID')} jenis barang • ${salesTrxCount.toLocaleString('id-ID')} transaksi penjualan • Total Qty: <span class="font-bold text-slate-700">${sumQty.toLocaleString('id-ID')}</span></p>`,
    '    </div>',
    '    <div class="flex flex-wrap items-center gap-2">',
    `      <input id="bt-local-search" type="text" value="${_rw2Esc(_barangTerjualState.keyword)}" oninput="setBarangTerjualKeyword(this.value)" placeholder="Cari nama barang..." class="px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs outline-none focus:ring-2 focus:ring-blue-500">`,
    `      <select onchange="setBarangTerjualSort(this.value)" class="px-2.5 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold outline-none">`,
    `        <option value="qty_desc" ${sortBy === 'qty_desc' ? 'selected' : ''}>Qty Terbanyak</option>`,
    `        <option value="total_desc" ${sortBy === 'total_desc' ? 'selected' : ''}>Nominal Terbesar</option>`,
    `        <option value="nama_asc" ${sortBy === 'nama_asc' ? 'selected' : ''}>Nama A–Z</option>`,
    '      </select>',
    '      <button type="button" onclick="copyBarangTerjualSummary()" class="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold">Salin Rekap</button>',
    '    </div>',
    '  </div>',
    '  <div class="overflow-x-auto">',
    '    <table class="w-full text-left border-collapse">',
    '      <thead>',
    '        <tr class="border-b border-slate-200 text-[10px] font-extrabold uppercase tracking-wider text-slate-400 bg-slate-50/70">',
    '          <th class="py-2 px-3 w-12">#</th>',
    '          <th class="py-2 px-3">Nama Barang</th>',
    '          <th class="py-2 px-3 text-center w-24">Nota</th>',
    '          <th class="py-2 px-3 text-right w-28">Total Qty</th>',
    '          <th class="py-2 px-3 text-right w-32">Rata-rata</th>',
    '          <th class="py-2 px-3 text-right w-36">Total Nilai</th>',
    '        </tr>',
    '      </thead>',
    `      <tbody>${bodyRows}</tbody>`,
    '      <tfoot>',
    '        <tr class="bg-slate-50 font-black text-xs border-t-2 border-slate-200">',
    '          <td colspan="3" class="py-2.5 px-3 text-slate-700">TOTAL</td>',
    `          <td class="py-2.5 px-3 text-right font-mono text-indigo-800">${sumQty.toLocaleString('id-ID')}</td>`,
    '          <td class="py-2.5 px-3"></td>',
    `          <td class="py-2.5 px-3 text-right font-mono text-emerald-800">${_rw2Esc(_rw2Rp(sumTotal))}</td>`,
    '        </tr>',
    '      </tfoot>',
    '    </table>',
    '  </div>',
    '</div>'
  ].join('\n');
}
function renderRiwayat() {
  const listEl = document.getElementById('riwayat-list-container');
  const pagEl = document.getElementById('riwayat-pagination-container');
  if (!listEl) return;

  const rows = Array.isArray(_riwayatState.filteredRows) ? _riwayatState.filteredRows : [];
  _rw2RenderKpiStrip(rows);
  _rw2RenderBgProgressBanner();

  if (!rows.length) {
    _rw2RenderEmpty(listEl, pagEl);
    return;
  }

  const mode = _riwayatState.viewMode || 'normal';
  if (mode === 'ringkasan') {
    _rw2RenderRingkasan(listEl, pagEl, rows);
  } else if (mode === 'omset') {
    _rw2RenderOmset(listEl, pagEl, rows);
  } else if (mode === 'rekapan') {
    if (typeof window.renderRekapanPenjualan === 'function') {
      try {
        window.renderRekapanPenjualan(listEl, rows);
        _rw2RenderRekapanPaginationBar();
      } catch (err) {
        console.warn('[riwayat] renderRekapanPenjualan error:', err);
        _rw2RenderRekapanFallback(listEl, pagEl, rows);
      }
    } else {
      _rw2RenderRekapanFallback(listEl, pagEl, rows);
    }
  } else if (mode === 'barang_terjual') {
    _rw2RenderBarangTerjual(listEl, pagEl, rows);
  } else if (mode === 'rincian') {
    _rw2RenderNormalOrRincian(listEl, pagEl, rows, true);
  } else {
    _rw2RenderNormalOrRincian(listEl, pagEl, rows, false);
  }
}
function _rw2ScrollToListTop() {
  const listEl = document.getElementById('riwayat-list-container');
  if (listEl) listEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function setRiwayatPage(pageNum) {
  const pageSize = Math.max(10, Number(_riwayatState.pageSize || 30));
  const totalPages = Math.max(1, Math.ceil((_riwayatState.filteredRows || []).length / pageSize));
  _riwayatState.page = Math.min(Math.max(1, Number(pageNum || 1)), totalPages);
  renderRiwayat();
  _rw2ScrollToListTop();
}

function setRiwayatPageSize(size) {
  _riwayatState.pageSize = Math.max(10, Math.min(1000, Number(size) || 30));
  _riwayatState.page = 1;
  renderRiwayat();
  _rw2ScrollToListTop();
}

function setRingkasanScope(scope) {
  _riwayatState.ringkasanScope = scope === 'chunk' ? 'chunk' : 'all';
  _riwayatState.ringkasanPage = 1;
  renderRiwayat();
  _rw2ScrollToListTop();
}

function setRingkasanPage(pageNum) {
  const chunkSize = Math.max(100, Number(_riwayatState.ringkasanChunkSize || 1000));
  const totalPages = Math.max(1, Math.ceil((_riwayatState.filteredRows || []).length / chunkSize));
  _riwayatState.ringkasanScope = 'chunk';
  _riwayatState.ringkasanPage = Math.min(Math.max(1, Number(pageNum || 1)), totalPages);
  renderRiwayat();
  _rw2ScrollToListTop();
}

function setOmsetScope(scope) {
  _riwayatState.omsetScope = scope === 'chunk' ? 'chunk' : 'all';
  _riwayatState.omsetChunkPage = 1;
  renderRiwayat();
  _rw2ScrollToListTop();
}

function setOmsetChunkPage(pageNum) {
  const chunkSize = Math.max(100, Number(_riwayatState.omsetChunkSize || 1000));
  const totalPages = Math.max(1, Math.ceil((_riwayatState.filteredRows || []).length / chunkSize));
  _riwayatState.omsetScope = 'chunk';
  _riwayatState.omsetChunkPage = Math.min(Math.max(1, Number(pageNum || 1)), totalPages);
  renderRiwayat();
  _rw2ScrollToListTop();
}

function setOmsetDayPage(pageNum) {
  _riwayatState.omsetDayPage = Math.max(1, Number(pageNum || 1));
  renderRiwayat();
  _rw2ScrollToListTop();
}

function setOmsetDayPageSize(size) {
  const n = Number(size);
  _riwayatState.omsetDayPageSize = n === 0 ? 0 : Math.max(10, Math.min(1000, n || 30));
  _riwayatState.omsetDayPage = 1;
  renderRiwayat();
  _rw2ScrollToListTop();
}

function setRekapanPage(pageNum) {
  const maxPages = Math.max(1, Number(window._rekapanPaginationMeta?.totalPages || 1));
  _riwayatState.rekapanPage = Math.min(Math.max(1, Number(pageNum || 1)), maxPages);
  renderRiwayat();
  _rw2ScrollToListTop();
}

function setRekapanPageSize(size) {
  _riwayatState.rekapanPageSize = Math.max(50, Math.min(1000, Number(size) || 1000));
  _riwayatState.rekapanPage = 1;
  renderRiwayat();
  _rw2ScrollToListTop();
}

window.setRiwayatPageSize = setRiwayatPageSize;
window.setRingkasanScope = setRingkasanScope;
window.setRingkasanPage = setRingkasanPage;
window.setOmsetScope = setOmsetScope;
window.setOmsetChunkPage = setOmsetChunkPage;
window.setOmsetDayPage = setOmsetDayPage;
window.setOmsetDayPageSize = setOmsetDayPageSize;
window.setRekapanPage = setRekapanPage;
window.setRekapanPageSize = setRekapanPageSize;

function _rw2GetPiutangCache() {
  if (typeof window === 'undefined') return new Map();
  if (!(window._rw2PiutangCache instanceof Map)) {
    window._rw2PiutangCache = new Map();
  }
  return window._rw2PiutangCache;
}

function _rw2ToNum(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  const raw = String(val).trim();
  if (!raw) return null;
  if (/^-?\d+(\.\d{1,2})?$/.test(raw)) {
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  const cleaned = raw.replace(/rp/gi, '').replace(/\s+/g, '');
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(cleaned)) {
    const n = Number(cleaned.replace(/\./g, '').replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  }
  const fallback = Number(cleaned.replace(/[^\d.-]/g, ''));
  return Number.isFinite(fallback) ? fallback : null;
}

function _rw2FormatWaktu(input) {
  if (!input) return '-';
  try {
    if (typeof _formatWaktuRiwayat === 'function') {
      const res = _formatWaktuRiwayat(input);
      if (typeof res === 'string' && res.trim() && res !== '[object Object]') return res.trim();
      if (res && typeof res === 'object') {
        const direct = res.full || res.formatted || res.text || res.label || res.display;
        if (typeof direct === 'string' && direct.trim()) return direct.trim();
        const tgl = res.tanggal || res.tgl || res.date || res.dateStr || '';
        const jam = res.jam || res.waktu || res.time || res.timeStr || '';
        const joined = [tgl, jam].map((x) => String(x || '').trim()).filter(Boolean).join(' ');
        if (joined) return joined;
      }
    }
  } catch (_) {}
  try {
    const d = (input instanceof Date) ? input : new Date(input);
    if (!Number.isNaN(d.getTime())) {
      const offsetMin = (typeof _getTzOffsetMinutes === 'function') ? _getTzOffsetMinutes() : 480;
      const shifted = new Date(d.getTime() + (offsetMin * 60000));
      const dd = String(shifted.getUTCDate()).padStart(2, '0');
      const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
      const yy = shifted.getUTCFullYear();
      const hh = String(shifted.getUTCHours()).padStart(2, '0');
      const mi = String(shifted.getUTCMinutes()).padStart(2, '0');
      return `${dd}/${mm}/${yy} ${hh}:${mi}`;
    }
  } catch (_) {}
  return String(input);
}

function _rw2CalcBilling(row, items = [], detailObj = {}) {
  const safeDetail = (detailObj && typeof detailObj === 'object' && !Array.isArray(detailObj)) ? detailObj : {};
  const merged = {
    ...(safeDetail.summary && typeof safeDetail.summary === 'object' ? safeDetail.summary : {}),
    ...(safeDetail.ringkasan && typeof safeDetail.ringkasan === 'object' ? safeDetail.ringkasan : {}),
    ...(safeDetail.pembayaran && typeof safeDetail.pembayaran === 'object' ? safeDetail.pembayaran : {}),
    ...safeDetail
  };
  const pickNum = (keys, objs) => {
    for (const o of objs) {
      if (!o || typeof o !== 'object') continue;
      for (const k of keys) {
        if (Object.prototype.hasOwnProperty.call(o, k)) {
          const n = _rw2ToNum(o[k]);
          if (n !== null) return n;
        }
      }
    }
    return null;
  };

  const isPenjualan = String(row?.kategori || '').trim().toLowerCase() === 'penjualan';
  const cache = _rw2GetPiutangCache();
  const cachedPiutang = (row && row._piutang !== undefined)
    ? row._piutang
    : ((row?.id && cache.has(String(row.id))) ? cache.get(String(row.id)) : null);
  const p = (cachedPiutang && typeof cachedPiutang === 'object') ? cachedPiutang : null;

  const itemsSum = (Array.isArray(items) ? items : []).reduce((acc, it) => {
    const qty = _rw2ToNum(it?.qty ?? it?.jumlah) ?? 1;
    const harga = _rw2ToNum(it?.harga ?? it?.harga_satuan ?? it?.price) ?? 0;
    const sub = _rw2ToNum(it?.subtotal ?? it?.total);
    return acc + (sub !== null ? sub : (qty * harga));
  }, 0);

  const rawSubtotal = pickNum(['subtotal_kotor', 'subtotalKotor', 'subtotal', 'sub_total', 'total_kotor', 'totalKotor'], [merged, row]);
  const rawDiskon   = pickNum(['diskon', 'discount', 'potongan', 'diskon_rp', 'diskonRp', 'diskon_nominal'], [row, merged]);
  const rawTotal    = pickNum(['total_tagihan', 'totalTagihan', 'total_akhir', 'totalAkhir', 'grand_total', 'grandTotal', 'total_bersih', 'total'], [merged, row]);
  const rawSisa     = pickNum(['sisa', 'sisa_piutang', 'sisaPiutang', 'sisa_tagihan', 'sisaTagihan', 'piutang'], [merged, row]);
  const rawDp       = pickNum(['dp', 'dibayar', 'uang_muka', 'bayar', 'paid'], [merged, row]);

  const masuk = Math.max(0, _rw2ToNum(row?.masuk) ?? 0);
  const keluar = Math.max(0, _rw2ToNum(row?.keluar) ?? 0);
  const baseAmt = masuk > 0 ? masuk : keluar;

  const hasPiutang = Boolean(p);
  const piutangTotal = hasPiutang ? Math.max(0, _rw2ToNum(p.total_tagihan) ?? 0) : null;
  const piutangDp    = hasPiutang ? Math.max(0, _rw2ToNum(p.dp) ?? 0) : null;
  const piutangSisa  = hasPiutang ? Math.max(0, _rw2ToNum(p.sisa_piutang) ?? 0) : null;
  const piutangStatus = hasPiutang ? String(p.status || '').trim() : '';

  const diskon = Math.max(0, rawDiskon ?? 0);

  const subtotalKotor = (rawSubtotal !== null && rawSubtotal > 0)
    ? rawSubtotal
    : (itemsSum > 0
        ? itemsSum
        : (piutangTotal !== null && piutangTotal > 0
            ? piutangTotal + diskon
            : (baseAmt + Math.max(0, rawSisa ?? 0) + diskon)));

  let totalTagihan = 0;
  if (rawTotal !== null && rawTotal >= 0) {
    totalTagihan = rawTotal;
  } else if (subtotalKotor > 0 || diskon > 0) {
    totalTagihan = Math.max(0, subtotalKotor - diskon);
  } else if (piutangTotal !== null) {
    totalTagihan = piutangTotal;
  } else {
    totalTagihan = baseAmt;
  }

  const sisa = hasPiutang ? piutangSisa : Math.max(0, rawSisa ?? 0);
  const dibayar = hasPiutang
    ? (piutangDp !== null ? Math.max(masuk, piutangDp) : masuk)
    : (rawDp !== null ? rawDp : baseAmt);
  const terbayar = hasPiutang
    ? Math.max(dibayar, Math.max(0, (piutangTotal ?? totalTagihan) - sisa))
    : dibayar;
  const piutangLunasSetelahDp = hasPiutang && terbayar > masuk;
  const piutangSelisih = (hasPiutang && piutangTotal !== null && totalTagihan > piutangTotal)
    ? (totalTagihan - piutangTotal)
    : 0;

  return {
    isPenjualan,
    hasPiutang,
    subtotalKotor,
    diskon,
    totalTagihan,
    masuk,
    dibayar,
    terbayar,
    sisa,
    piutangTotal,
    piutangStatus,
    piutangLunasSetelahDp,
    piutangSelisih
  };
}

function _rw2BuildBillingBoxHtml(billing, pendingCheck = false) {
  const statusText = billing.piutangStatus || (billing.sisa > 0 ? 'Belum Lunas' : 'Lunas');
  const statusBadge = billing.isPenjualan && (billing.hasPiutang || billing.sisa > 0)
    ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-black ${billing.sisa > 0 ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}">${_rw2Esc(statusText)}</span>`
    : '';
  const paidInfo = billing.piutangLunasSetelahDp
    ? `<span>DP Awal: <b class="font-mono text-emerald-600">${_rw2Esc(_rw2Rp(billing.masuk))}</b> &bull; Terbayar: <b class="font-mono text-emerald-600">${_rw2Esc(_rw2Rp(billing.terbayar))}</b></span>`
    : `<span>Dibayar: <b class="font-mono text-emerald-600">${_rw2Esc(_rw2Rp(billing.dibayar))}</b></span>`;
  const sisaText = pendingCheck ? 'Memuat...' : _rw2Rp(billing.sisa);
  const sisaClass = pendingCheck
    ? 'text-slate-400'
    : (billing.sisa > 0 ? 'text-amber-600' : (billing.hasPiutang ? 'text-emerald-600' : 'text-slate-600'));
  const showPaidRow = pendingCheck || billing.hasPiutang || billing.sisa > 0 || (billing.totalTagihan > 0 && billing.dibayar !== billing.totalTagihan);
  const warnRow = billing.piutangSelisih > 0
    ? `<p class="text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 mt-1">Catatan: total di tabel piutang (${_rw2Esc(_rw2Rp(billing.piutangTotal))}) berbeda ${_rw2Esc(_rw2Rp(billing.piutangSelisih))} dari Subtotal - Diskon (cek transaksi diskon lama).</p>`
    : '';

  return [
    `  <div class="flex items-center justify-between gap-2"><span class="text-slate-500 font-semibold">Subtotal Kotor</span><span class="font-mono font-bold text-slate-700">${_rw2Esc(_rw2Rp(billing.subtotalKotor))}</span></div>`,
    `  <div class="flex items-center justify-between gap-2"><span class="text-slate-500 font-semibold">Diskon</span><span class="font-mono font-bold ${billing.diskon > 0 ? 'text-rose-600' : 'text-slate-400'}">${billing.diskon > 0 ? '- ' : ''}${_rw2Esc(_rw2Rp(billing.diskon))}</span></div>`,
    `  <div class="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200"><span class="text-slate-800 font-black flex items-center gap-1.5">Total Tagihan ${statusBadge}</span><span class="font-mono font-black text-blue-700 text-sm">${_rw2Esc(_rw2Rp(billing.totalTagihan))}</span></div>`,
    showPaidRow
      ? `  <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pt-1 border-t border-dashed border-slate-200">${paidInfo}<span>Sisa Piutang: <b class="font-mono ${sisaClass}">${_rw2Esc(sisaText)}</b></span></div>`
      : '',
    warnRow
  ].filter(Boolean).join('\n');
}

function _rw2ApplyDetailBillingToDom(r) {
  const trxId = String(r?.id || '');
  const box = document.getElementById('rw2-det-billing-box');
  if (!box || box.dataset.trxId !== trxId) return;

  const items = _parseTrxDetailItems(r);
  const detailObj = _parseTrxDetailJson(r) || {};
  const billing = _rw2CalcBilling(r, items, detailObj);
  box.innerHTML = _rw2BuildBillingBoxHtml(billing, false);

  const sisaTop = document.getElementById('rw2-det-sisa-top');
  if (sisaTop && sisaTop.dataset.trxId === trxId) {
    const statusSuffix = billing.hasPiutang
      ? ` <span class="text-[10px] font-bold ${billing.sisa > 0 ? 'text-amber-600' : 'text-emerald-600'}">(${_rw2Esc(billing.piutangStatus || (billing.sisa > 0 ? 'Belum Lunas' : 'Lunas'))})</span>`
      : '';
    sisaTop.innerHTML = `${_rw2Esc(_rw2Rp(billing.sisa))}${statusSuffix}`;
    sisaTop.className = `font-mono font-bold ${billing.sisa > 0 ? 'text-amber-600' : (billing.hasPiutang ? 'text-emerald-600' : 'text-slate-600')}`;
  }
}

async function _rw2SyncDetailModalFromDb(r) {
  if (!r || !r.id || typeof supabaseClient === 'undefined' || !supabaseClient) return;
  const trxId = String(r.id);
  const isPenjualan = String(r.kategori || '').trim().toLowerCase() === 'penjualan';
  const needDiskon = (r.diskon === undefined || r.diskon === null);
  if (!isPenjualan && !needDiskon) return;

  try {
    const tasks = [];
    if (isPenjualan) {
      tasks.push(
        supabaseClient
          .from('piutang')
          .select('id_penjualan, total_tagihan, dp, sisa_piutang, status')
          .eq('id_penjualan', trxId)
          .maybeSingle()
          .then((res) => ({ kind: 'piutang', res }))
      );
    }
    if (needDiskon) {
      tasks.push(
        supabaseClient
          .from('transaksi')
          .select('id, diskon, masuk')
          .eq('id', trxId)
          .maybeSingle()
          .then((res) => ({ kind: 'transaksi', res }))
      );
    }
    const results = await Promise.all(tasks);
    const cache = _rw2GetPiutangCache();
    for (const item of results) {
      if (item.res && item.res.error) continue;
      if (item.kind === 'piutang') {
        const pData = item.res?.data || null;
        cache.set(trxId, pData);
        r._piutang = pData;
      }
      if (item.kind === 'transaksi' && item.res?.data && item.res.data.diskon !== undefined) {
        r.diskon = item.res.data.diskon;
      }
    }
  } catch (err) {
    console.warn('[riwayat] gagal memuat detail piutang/diskon:', err);
  } finally {
    _rw2ApplyDetailBillingToDom(r);
  }
}

function copyTrxText(idx) {
  const r = (_riwayatState.filteredRows || [])[idx];
  if (!r) return;
  const pel = _getTrxPelanggan(r) || '-';
  if (_rw2IsPenerimaanPiutang(r)) {
    const piut = _rw2ParsePiutangReceipt(r);
    const lines = [
      `*${pel}*`,
      _rw2FormatWaktu(r.waktu),
      `ID: ${r.id || '-'}`,
      `Kategori: ${r.kategori || 'Penerimaan Piutang'}`,
      `Metode: ${_getDisplayMethodLabel(r.metode, false) || r.metode || '-'}`,
      `Total Diterima: *${_rw2Rp(piut.total)}*`,
      piut.jumlahNota > 0 ? `Jumlah Nota: ${_rw2FmtInt(piut.jumlahNota)} nota${piut.jumlahPelanggan > 1 ? ` (${_rw2FmtInt(piut.jumlahPelanggan)} pelanggan)` : ''}` : '',
      piut.ref ? `Ref: ${piut.ref}` : '',
      piut.allocations.length > 0 && piut.allocations.length <= 10
        ? ['Rincian:', ...piut.allocations.map((a) => `- ${a.pelanggan} [${a.id_penjualan}]: ${_rw2Rp(a.nominal)}`)].join('\n')
        : (piut.pelSummary.length > 1
            ? ['Ringkasan Pelanggan:', ...piut.pelSummary.slice(0, 15).map((p) => `- ${p.nama} (${_rw2FmtInt(p.jumlah_nota)} nota): ${_rw2Rp(p.total)}`)].join('\n')
            : ''),
      piut.deletedNote ? `Info Hapus: ${piut.deletedNote}` : ''
    ].filter(Boolean).join('\n');
    if (typeof clipboard === 'function') clipboard(lines, 'Ringkasan penerimaan piutang disalin!');
    return;
  }
  const itemList = _parseTrxDetailItems(r);
  const detailObj = _parseTrxDetailJson(r) || {};
  const billing = _rw2CalcBilling(r, itemList, detailObj);
  const items = itemList.map((it) => {
    const qty = _rw2ToNum(it?.qty ?? it?.jumlah) ?? 1;
    const harga = _rw2ToNum(it?.harga ?? it?.harga_satuan ?? it?.price) ?? 0;
    const sub = _rw2ToNum(it?.subtotal ?? it?.total) ?? (qty * harga);
    return `- ${it.nama || it.nama_barang || '-'} x${qty}: ${_rw2Rp(sub)}`;
  }).join('\n');

  const lines = [
    `*${pel}*`,
    _rw2FormatWaktu(r.waktu),
    `Kategori: ${r.kategori || '-'}`,
    `Metode: ${_getDisplayMethodLabel(r.metode, false) || r.metode || '-'}`,
    items,
    `Subtotal Kotor: ${_rw2Rp(billing.subtotalKotor)}`,
    billing.diskon > 0 ? `Diskon: - ${_rw2Rp(billing.diskon)}` : '',
    `Total Tagihan: *${_rw2Rp(billing.totalTagihan)}*`,
    billing.sisa > 0
      ? `Dibayar: ${_rw2Rp(billing.dibayar)} | Sisa Piutang: ${_rw2Rp(billing.sisa)} (${billing.piutangStatus || 'Belum Lunas'})`
      : (billing.piutangLunasSetelahDp ? `DP Awal: ${_rw2Rp(billing.masuk)} | Terbayar: ${_rw2Rp(billing.terbayar)} (Lunas)` : ''),
    _rw2FormatKeteranganTampil(r) ? `Ket: ${_rw2FormatKeteranganTampil(r)}` : ''
  ].filter(Boolean).join('\n');

  if (typeof clipboard === 'function') clipboard(lines, 'Ringkasan transaksi disalin!');
}

function _rw2ResolveIsMasuk(row) {
  const masuk = Number(row?.masuk || 0);
  const keluar = Number(row?.keluar || 0);
  if (masuk > 0 || keluar > 0) {
    return masuk >= keluar && masuk > 0;
  }

  const tipeUp = String(row?.tipe || '').trim().toUpperCase();
  if (tipeUp === 'MASUK' || tipeUp === 'PEMASUKAN') return true;
  if (tipeUp === 'KELUAR' || tipeUp === 'PENGELUARAN') return false;

  const katUp = String(row?.kategori || '').trim().toUpperCase();
  if (
    katUp === 'PENJUALAN' ||
    katUp === 'PENERIMAAN PIUTANG' ||
    katUp === 'PELUNASAN PIUTANG' ||
    katUp === 'PEMASUKAN' ||
    katUp === 'MODAL' ||
    (katUp.includes('PIUTANG') && !katUp.includes('HAPUS'))
  ) {
    return true;
  }
  if (
    katUp === 'PEMBELIAN' ||
    katUp === 'OPERASIONAL' ||
    katUp === 'BIAYA' ||
    katUp === 'PENGELUARAN' ||
    katUp === 'STOK' ||
    katUp === 'ALAT' ||
    katUp === 'PRIVE' ||
    katUp.includes('PEMBAYARAN UTANG') ||
    katUp.includes('BAYAR UTANG')
  ) {
    return false;
  }

  if (typeof _rw2IsPenerimaanPiutang === 'function' && _rw2IsPenerimaanPiutang(row)) return true;

  const det = (typeof _parseTrxDetailJson === 'function') ? _parseTrxDetailJson(row) : null;
  if (det && typeof det === 'object') {
    const detTipe = String(det.tipe || det.jenis_transaksi || '').trim().toUpperCase();
    if (detTipe === 'MASUK' || detTipe === 'PEMASUKAN') return true;
    if (detTipe === 'KELUAR' || detTipe === 'PENGELUARAN') return false;
  }
  return false;
}

function openTrxDetailModalByIdx(idx) {
  const r = (_riwayatState.filteredRows || [])[idx];
  if (!r) return;
  const trxIdStr = String(r.id || '');
  const pel = _getTrxPelanggan(r) || '-';
  const items = _parseTrxDetailItems(r);
  const detailObj = _parseTrxDetailJson(r) || {};
  const piutInfo = _rw2IsPenerimaanPiutang(r) ? _rw2ParsePiutangReceipt(r) : null;
  const billing = _rw2CalcBilling(r, items, detailObj);
  const isDel = _rw2IsDeleted(r);
  const waktuLabel = _rw2FormatWaktu(r.waktu);
  const isMasukDet = _rw2ResolveIsMasuk(r);
  const nominalTopHtml = isMasukDet
    ? `<div><p class="text-[10px] font-bold uppercase text-slate-400">Masuk</p><p class="font-mono font-black text-emerald-600">${_rw2Esc(_rw2Rp(r.masuk || 0))}</p></div>`
    : `<div><p class="text-[10px] font-bold uppercase text-slate-400">Keluar</p><p class="font-mono font-black text-rose-600">${_rw2Esc(_rw2Rp(r.keluar || 0))}</p></div>`;

  const canFetchDb = Boolean(r.id && typeof supabaseClient !== 'undefined' && supabaseClient);
  const needPiutangCheck = canFetchDb && billing.isPenjualan && !isDel && !billing.hasPiutang && billing.masuk < billing.totalTagihan;
  const sisaTopInitial = needPiutangCheck
    ? 'Memuat...'
    : `${_rw2Esc(_rw2Rp(billing.sisa))}${billing.hasPiutang ? ` <span class="text-[10px] font-bold ${billing.sisa > 0 ? 'text-amber-600' : 'text-emerald-600'}">(${_rw2Esc(billing.piutangStatus || (billing.sisa > 0 ? 'Belum Lunas' : 'Lunas'))})</span>` : ''}`;
  const sisaTopCls = needPiutangCheck
    ? 'text-slate-400'
    : (billing.sisa > 0 ? 'text-amber-600' : (billing.hasPiutang ? 'text-emerald-600' : 'text-slate-600'));

  let itemsTable = '';
  let billingBox = '';
  if (piutInfo) {
    _rw2PiutDetailState.items = piutInfo.allocations || [];
    _rw2PiutDetailState.query = '';
    _rw2PiutDetailState.limit = 50;

    const pelBox = piutInfo.pelSummary.length > 1
      ? '<div class="border border-slate-200 rounded-xl overflow-hidden">' +
          '<div class="bg-slate-50 px-3 py-1.5 text-[10px] font-black uppercase text-slate-500 border-b border-slate-200">Ringkasan per Pelanggan (' + _rw2FmtInt(piutInfo.pelSummary.length) + ')</div>' +
          '<div class="max-h-40 overflow-y-auto"><table class="w-full text-xs"><thead class="bg-slate-50/80 text-[10px] uppercase text-slate-400 sticky top-0"><tr><th class="px-2.5 py-1.5 text-left">Pelanggan</th><th class="px-2.5 py-1.5 text-right">Nota</th><th class="px-2.5 py-1.5 text-right">Total</th></tr></thead><tbody>' +
          piutInfo.pelSummary.map((p) =>
            `<tr class="border-t border-slate-100"><td class="px-2.5 py-1.5 font-bold text-slate-700">${_rw2Esc(p.nama)}</td><td class="px-2.5 py-1.5 text-right font-mono text-slate-500">${_rw2FmtInt(p.jumlah_nota)}</td><td class="px-2.5 py-1.5 text-right font-mono font-bold text-slate-800 whitespace-nowrap tabular-nums">${_rw2Esc(_rw2Rp(p.total))}</td></tr>`
          ).join('') +
          '</tbody></table></div></div>'
      : '';

    const initShown = Math.min(_rw2PiutDetailState.items.length, 50);
    const initRem = _rw2PiutDetailState.items.length - initShown;
    const allocBox = _rw2PiutDetailState.items.length > 0
      ? '<div class="border border-slate-200 rounded-xl overflow-hidden space-y-0">' +
          '<div class="bg-slate-50 px-2.5 py-2 border-b border-slate-200 flex flex-wrap items-center gap-2">' +
            '<input type="text" oninput="window._rw2FilterPiutDetail(this.value)" placeholder="Cari pelanggan atau ID TRX-..." class="flex-1 min-w-[160px] px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-blue-500">' +
            `<span id="rw2-piut-count" class="text-[10px] font-bold text-slate-500 whitespace-nowrap">Menampilkan ${_rw2FmtInt(initShown)} dari ${_rw2FmtInt(_rw2PiutDetailState.items.length)} nota</span>` +
          '</div>' +
          '<div class="max-h-72 overflow-y-auto"><table class="w-full text-xs"><thead class="bg-slate-50 text-[10px] uppercase text-slate-500 sticky top-0"><tr><th class="px-2.5 py-1.5 text-left w-10">#</th><th class="px-2.5 py-1.5 text-left">Pelanggan / ID Nota</th><th class="px-2.5 py-1.5 text-right">Nominal</th></tr></thead>' +
          `<tbody id="rw2-piut-tbody">${_rw2RenderPiutAllocRowsHtml(_rw2PiutDetailState.items, 50)}</tbody></table></div>` +
          `<div class="px-2.5 py-2 bg-slate-50 border-t border-slate-200 text-center${initRem > 0 ? '' : ' hidden'}" id="rw2-piut-footer">` +
            `<button type="button" id="rw2-piut-more-btn" onclick="window._rw2MorePiutDetail()" class="px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 text-[11px] font-bold${initRem > 0 ? '' : ' hidden'}">Tampilkan +${Math.min(100, initRem)} nota (sisa ${_rw2FmtInt(initRem)})</button>` +
          '</div>' +
        '</div>'
      : `<div class="max-h-48 overflow-y-auto bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-[11px] text-slate-600 break-words">${_rw2Esc(piutInfo.rawCleaned || 'Tidak ada rincian nota.')}</div>`;

    itemsTable = [pelBox, allocBox].filter(Boolean).join('\n');
    billingBox = '<div class="bg-emerald-50/70 border border-emerald-200 rounded-xl p-3 space-y-1.5 text-xs">' +
      `<div class="flex justify-between"><span class="text-slate-600">Total Diterima</span><span class="font-mono font-black text-emerald-700 tabular-nums">${_rw2Esc(_rw2Rp(piutInfo.total))}</span></div>` +
      (piutInfo.jumlahNota > 0 ? `<div class="flex justify-between"><span class="text-slate-600">Jumlah Nota Dilunasi</span><span class="font-mono font-bold text-slate-800">${_rw2FmtInt(piutInfo.jumlahNota)} nota</span></div>` : '') +
      (piutInfo.jumlahPelanggan > 0 ? `<div class="flex justify-between"><span class="text-slate-600">Jumlah Pelanggan</span><span class="font-mono font-bold text-slate-800">${_rw2FmtInt(piutInfo.jumlahPelanggan)} pelanggan</span></div>` : '') +
      (piutInfo.ref ? `<div class="flex justify-between gap-2"><span class="text-slate-600">Referensi</span><span class="font-bold text-slate-800 truncate">${_rw2Esc(piutInfo.ref)}</span></div>` : '') +
      '</div>';
  } else {
    itemsTable = items.length
      ? '<div class="border border-slate-200 rounded-xl overflow-hidden"><table class="w-full text-xs"><thead class="bg-slate-50 text-[10px] uppercase text-slate-500"><tr><th class="p-2 text-left">Item</th><th class="p-2 text-right">Qty</th><th class="p-2 text-right hidden sm:table-cell">Harga</th><th class="p-2 text-right">Subtotal</th></tr></thead><tbody>' +
        items.map((it) => {
          const qty = _rw2ToNum(it?.qty ?? it?.jumlah) ?? 1;
          const hargaRaw = _rw2ToNum(it?.harga ?? it?.harga_satuan ?? it?.price);
          const subRaw = _rw2ToNum(it?.subtotal ?? it?.total);
          const sub = subRaw !== null ? subRaw : (qty * (hargaRaw ?? 0));
          const harga = hargaRaw !== null ? hargaRaw : (qty > 0 ? sub / qty : 0);
          return `<tr class="border-t border-slate-100"><td class="p-2"><p class="font-bold text-slate-700">${_rw2Esc(it.nama || it.nama_barang || '-')}</p><p class="text-[10px] font-mono text-slate-400 sm:hidden">@ ${_rw2Esc(_rw2Rp(harga))}</p></td><td class="p-2 text-right font-mono">${qty}</td><td class="p-2 text-right font-mono text-slate-500 hidden sm:table-cell">${_rw2Esc(_rw2Rp(harga))}</td><td class="p-2 text-right font-mono font-bold text-slate-800">${_rw2Esc(_rw2Rp(sub))}</td></tr>`;
        }).join('') +
        '</tbody></table></div>'
      : '<p class="text-xs text-slate-400">Tidak ada rincian item.</p>';

    billingBox = `<div id="rw2-det-billing-box" data-trx-id="${_rw2Esc(trxIdStr)}" class="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-1.5 text-xs">\n${_rw2BuildBillingBoxHtml(billing, needPiutangCheck)}\n</div>`;
  }

  const html = [
    '<div class="space-y-3">',
    `  <div class="flex items-start justify-between gap-2"><div><h3 class="text-base font-black text-slate-800">${_rw2Esc(pel)}</h3><p class="text-[11px] font-mono text-slate-400">${_rw2Esc(waktuLabel)} • ID: ${_rw2Esc(r.id || '-')}</p></div><span class="px-2 py-0.5 rounded-full text-[10px] font-black ${isDel ? 'bg-rose-100 text-rose-700' : 'bg-blue-100 text-blue-700'}">${_rw2Esc(r.kategori || '-')}</span></div>`,
    `  <div class="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs bg-slate-50 p-3 rounded-xl">${nominalTopHtml}<div><p class="text-[10px] font-bold uppercase text-slate-400">Metode</p><p class="font-bold text-slate-700">${_rw2Esc(_getDisplayMethodLabel(r.metode, false) || r.metode || '-')}</p></div><div class="col-span-2 sm:col-span-1"><p class="text-[10px] font-bold uppercase text-slate-400">Sisa / Piutang</p><p id="rw2-det-sisa-top" data-trx-id="${_rw2Esc(trxIdStr)}" class="font-mono font-bold ${sisaTopCls}">${sisaTopInitial}</p></div></div>`,
    piutInfo
      ? `<p class="text-xs text-slate-600"><b>Ringkasan:</b> ${_rw2Esc(piutInfo.summaryLine)}</p>${piutInfo.deletedNote ? `<p class="text-xs text-rose-700 bg-rose-50 border border-rose-200 p-2 rounded-lg"><b>Info Hapus:</b> ${_rw2Esc(piutInfo.deletedNote)}</p>` : ''}`
      : (_rw2FormatKeteranganTampil(r) ? `<p class="text-xs text-slate-600"><b>Keterangan:</b> ${_rw2Esc(_rw2FormatKeteranganTampil(r))}</p>` : ''),
    r.catatan_revisi ? `<p class="text-xs text-amber-800 bg-amber-50 border border-amber-200 p-2 rounded-lg"><b>Catatan Revisi:</b> ${_rw2Esc(r.catatan_revisi)}</p>` : '',
    itemsTable,
    billingBox,
    '  <div class="flex flex-wrap gap-2 pt-2">',
    (String(r?.kategori || '').trim().toLowerCase() === 'penjualan' ? `    <button type="button" onclick="if(typeof shareNotaJPG==='function') shareNotaJPG(_riwayatState.filteredRows[${idx}])" class="px-3 py-2 rounded-xl bg-blue-600 text-white text-xs font-black">Share Nota JPG</button>` : ''),
    `    <button type="button" onclick="copyTrxText(${idx})" class="px-3 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold">Salin WA</button>`,
    `    <button type="button" onclick="openTrxRevisiModal(${idx})" class="px-3 py-2 rounded-xl bg-amber-500 text-white text-xs font-bold">Catat Revisi</button>`,
    (_isRiwayatAdmin() && !isDel && ['penjualan', 'pembelian'].includes(String(r?.kategori || '').trim().toLowerCase())) ? `    <button type="button" onclick="startEditTransaction(${idx})" class="px-3 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold">Edit</button>` : '',
    (_isRiwayatAdmin() && !isDel) ? `    <button type="button" onclick="deleteTransactionSoft(${idx})" class="px-3 py-2 rounded-xl bg-rose-600 text-white text-xs font-bold">Hapus</button>` : '',
    '    <button type="button" onclick="if(typeof closeGeneralModal===\'function\') closeGeneralModal()" class="ml-auto px-3 py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold">Tutup</button>',
    '  </div>',
    '</div>'
  ].join('\n');

  if (typeof openGeneralModal === 'function') openGeneralModal(html, { title: 'Detail Transaksi' });
  if (canFetchDb && !isDel && !piutInfo) {
    _rw2SyncDetailModalFromDb(r);
  }
}
function openTrxDetailModal(idOrRow) {
  const idx = _rw2RowIdxById(idOrRow);
  if (idx >= 0) openTrxDetailModalByIdx(idx);
}

function openTrxRevisiModal(idx) {
  const r = (_riwayatState.filteredRows || [])[idx];
  if (!r) return;
  const html = [
    '<div class="space-y-3">',
    `  <h3 class="text-sm font-black text-slate-800">Catat Revisi (#${_rw2Esc(String(r.id || '').slice(-8))})</h3>`,
    `  <textarea id="rw2-revisi-note" rows="3" class="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-amber-400" placeholder="Jelaskan perubahan yang diperlukan...">${_rw2Esc(r.catatan_revisi || '')}</textarea>`,
    '  <div class="flex justify-end gap-2">',
    '    <button type="button" onclick="if(typeof closeGeneralModal===\'function\') closeGeneralModal()" class="px-3.5 py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold">Batal</button>',
    `    <button type="button" onclick="submitTrxRevisi(${idx})" class="px-4 py-2 rounded-xl bg-amber-500 text-white text-xs font-black">Simpan Revisi</button>`,
    '  </div>',
    '</div>'
  ].join('\n');
  if (typeof openGeneralModal === 'function') openGeneralModal(html);
}

async function submitTrxRevisi(idx) {
  const r = (_riwayatState.filteredRows || [])[idx];
  if (!r || !supabaseClient) return;
  const note = String(document.getElementById('rw2-revisi-note')?.value || '').trim();
  const { error } = await supabaseClient.from('transaksi').update({ catatan_revisi: note || null }).eq('id', r.id);
  if (error) { if (typeof toast === 'function') toast('error', error.message); return; }
  if (typeof closeGeneralModal === 'function') closeGeneralModal();
  if (typeof toast === 'function') toast('success', 'Catatan revisi disimpan.');
  await fetchTransactions({ force: true, showLoading: false });
}

function _rw2GetPaymentMethodsForRefund(preferredMethod) {
  const list = [];
  const pushVal = (v) => {
    const s = String(v || '').trim();
    if (!s) return;
    if (!list.some((x) => x.toLowerCase() === s.toLowerCase())) list.push(s);
  };
  pushVal(preferredMethod);
  const sources = [
    window.METODE_PEMBAYARAN,
    window.metodePembayaran,
    window.APP_SETTINGS?.metode_pembayaran,
    window.appSettings?.metode_pembayaran,
    window._appSettings?.metode_pembayaran,
  ];
  sources.forEach((src) => {
    if (Array.isArray(src)) {
      src.forEach((item) => {
        if (typeof item === 'string') pushVal(item);
        else if (item && typeof item === 'object') pushVal(item.nama || item.name || item.metode || item.kode);
      });
    }
  });
  document.querySelectorAll('select option').forEach((opt) => {
    const txt = String(opt.textContent || '').trim();
    if (/cash|tunai|rekening|bank|bca|bri|bni|mandiri|qris|ewallet|e-wallet|dana|ovo|gopay|shopee/i.test(txt)) {
      pushVal(txt);
    }
  });
  ['Cash', 'Rekening', 'Transfer Bank', 'QRIS'].forEach(pushVal);
  return list;
}

async function _rw2RefreshAfterPaidDelete() {
  if (typeof closeGeneralModal === 'function') {
    try { closeGeneralModal(); } catch (_) {}
  }
  if (typeof window.fetchBalances === 'function') {
    try { await window.fetchBalances({ silent: true }); } catch (_) {}
  }
  if (typeof fetchTransactions === 'function') {
    await fetchTransactions({ force: true, showLoading: false });
  }
}

/* RW2_HAPUS_RESI_V1 */
const _RW2_ADMIN_HASH_KEY = 'kasirvip_admin_sha256';

function _rw2ReadAdminHash() {
  try { return String(sessionStorage.getItem(_RW2_ADMIN_HASH_KEY) || '').trim().toLowerCase(); } catch (_) { return ''; }
}

function _rw2SaveAdminHash(hash) {
  try {
    if (hash) sessionStorage.setItem(_RW2_ADMIN_HASH_KEY, String(hash).trim().toLowerCase());
    else sessionStorage.removeItem(_RW2_ADMIN_HASH_KEY);
  } catch (_) {}
}

async function _rw2Sha256(plainText) {
  if (!window.crypto || !window.crypto.subtle) {
    throw new Error('Browser tidak mendukung SHA-256 (gunakan HTTPS atau localhost).');
  }
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(plainText || '')));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function _rw2PromptAdminHash(msg) {
  let plain = '';
  if (window.Swal && typeof window.Swal.fire === 'function') {
    const res = await window.Swal.fire({
      title: 'Konfirmasi Password Admin',
      text: msg || 'Masukkan password administrator untuk melanjutkan.',
      input: 'password',
      inputPlaceholder: 'Password administrator...',
      showCancelButton: true,
      confirmButtonText: 'Verifikasi',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#2563eb',
      inputValidator: (v) => (!v ? 'Password wajib diisi.' : undefined)
    });
    if (!res.isConfirmed) return null;
    plain = String(res.value || '');
  } else {
    const p = window.prompt(msg || 'Masukkan password administrator:');
    if (p === null || !p) return null;
    plain = String(p);
  }

  let hash = '';
  try {
    hash = String(await _rw2Sha256(plain)).trim().toLowerCase();
  } catch (err) {
    if (typeof toast === 'function') toast('error', err.message || 'Gagal memproses hash password.', 4500);
    return null;
  }

  const check = await supabaseClient.rpc('verify_admin_password', { p_password_sha256: hash });
  if (check.error) {
    if (typeof toast === 'function') toast('error', check.error.message || 'Gagal verifikasi admin.', 4500);
    return null;
  }
  if (check.data !== true) {
    if (typeof toast === 'function') toast('error', 'Password administrator salah.', 4000);
    return null;
  }
  _rw2SaveAdminHash(hash);
  return hash;
}

async function _rw2EnsureAdminHash(msg) {
  const cached = _rw2ReadAdminHash();
  if (cached) return cached;
  return _rw2PromptAdminHash(msg);
}

function _rw2BuildResiOptionHtml(resiPreview, radioName) {
  const rows = Array.isArray(resiPreview?.resi_rows) ? resiPreview.resi_rows : [];
  if (!rows.length) return '';
  const listHtml = rows.map((rr) => {
    const label = [rr.platform || 'RESI', rr.no_pesanan || '-', rr.no_resi || '-'].map((v) => _rw2Esc(v)).join(' / ');
    const cnt = Number(rr.item_count || 0);
    return '<div class="text-[10px] font-mono text-blue-900 truncate">#' + _rw2Esc(rr.id) + ' - ' + label + (cnt > 0 ? ' (' + cnt + ' item)' : '') + '</div>';
  }).join('');
  return [
    '<div class="p-2.5 rounded-xl bg-blue-50 border border-blue-200 space-y-2 text-left">',
    '  <div>',
    '    <div class="text-[11px] font-bold text-blue-900">Tautan Resi (' + rows.length + ' data)</div>',
    '    ' + listHtml,
    '  </div>',
    '  <div class="space-y-1.5">',
    '    <label class="flex items-start gap-2 p-2 rounded-lg bg-white border border-blue-200 cursor-pointer">',
    '      <input type="radio" name="' + _rw2Esc(radioName) + '" value="PENDING_REVIEW" checked class="mt-0.5">',
    '      <span><b class="text-slate-800">Kembalikan ke Antrean Pending (siap scan ulang)</b><span class="block text-[10px] text-slate-500">Mapping pelanggan &amp; item tetap tersimpan; petugas &amp; waktu packing di-reset.</span></span>',
    '    </label>',
    '    <label class="flex items-start gap-2 p-2 rounded-lg bg-white border border-slate-200 cursor-pointer">',
    '      <input type="radio" name="' + _rw2Esc(radioName) + '" value="CANCELLED" class="mt-0.5">',
    '      <span><b class="text-slate-800">Tandai CANCELLED (batal permanen)</b><span class="block text-[10px] text-slate-500">Tidak muncul di daftar Resi Pending.</span></span>',
    '    </label>',
    '  </div>',
    '</div>'
  ].join('\n');
}

function _rw2AfterResiRelease(resiIds, resiAction) {
  const ids = Array.isArray(resiIds) ? resiIds : [];
  if (resiAction === 'PENDING_REVIEW' && typeof window.unmarkPendingResiLocally === 'function') {
    ids.forEach((id) => {
      try { window.unmarkPendingResiLocally(id); } catch (_) {}
    });
  }
  if (typeof window.refreshResiPendingList === 'function') {
    window.refreshResiPendingList({ renderModal: false }).catch(() => {});
  }
}

async function _rw2RunUnpaidResiDeleteModal(row, resiPreview) {
  const trxId = String(row?.id || resiPreview?.id || '').trim();
  if (!trxId) return;
  let resiAction = 'PENDING_REVIEW';
  let catatan = 'Tanpa Keterangan';

  if (window.Swal && typeof window.Swal.fire === 'function') {
    const html = [
      '<div class="text-left space-y-3 text-xs">',
      '  <div class="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900">',
      '    <div class="font-bold">Transaksi ' + _rw2Esc(trxId) + ' terhubung ke resi_import_log</div>',
      '    <div class="text-[11px] mt-0.5">Transaksi akan ditandai <b>DIHAPUS</b> (stok &amp; piutang/utang disesuaikan) dan tautan resi akan dilepas sesuai pilihan di bawah.</div>',
      '  </div>',
      '  ' + _rw2BuildResiOptionHtml(resiPreview, 'rw2-unpaid-resi-action'),
      '  <div class="space-y-1">',
      '    <label class="block text-[11px] font-semibold text-slate-700">Alasan Penghapusan</label>',
      '    <input id="rw2-unpaid-resi-note" type="text" maxlength="200" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs" placeholder="Contoh: salah input / ganti pelanggan / batal order">',
      '  </div>',
      '</div>'
    ].join('\n');

    const res = await window.Swal.fire({
      title: 'Hapus Transaksi Ber-Resi',
      html,
      width: 490,
      showCancelButton: true,
      confirmButtonText: 'Proses & Hapus',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#e11d48',
      preConfirm: () => {
        const popup = window.Swal.getPopup();
        const act = popup.querySelector('input[name="rw2-unpaid-resi-action"]:checked')?.value || 'PENDING_REVIEW';
        const note = String(popup.querySelector('#rw2-unpaid-resi-note')?.value || '').trim() || 'Tanpa Keterangan';
        return { act, note };
      }
    });
    if (!res.isConfirmed || !res.value) return;
    resiAction = res.value.act;
    catatan = res.value.note;
  } else {
    const ok = window.confirm('Hapus transaksi ber-resi ' + trxId + '? Resi akan dikembalikan ke PENDING_REVIEW agar bisa discan ulang.');
    if (!ok) return;
    const ans = window.prompt('Alasan penghapusan (opsional):', '');
    if (ans === null) return;
    catatan = String(ans || '').trim() || 'Tanpa Keterangan';
  }

  let adminHash = await _rw2EnsureAdminHash('Masukkan password administrator untuk menghapus transaksi ber-resi.');
  if (!adminHash) return;

  let data = null;
  let rpcErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (typeof showLoading === 'function') showLoading('Menghapus transaksi & memperbarui resi...');
    try {
      const out = await supabaseClient.rpc('hapus_transaksi_dengan_resi', {
        p_admin_sha256: adminHash,
        p_id: trxId,
        p_catatan: catatan,
        p_resi_action: resiAction,
        p_paid_mode: null,
        p_kelebihan_mode: 'DEPOSIT',
        p_metode_refund: null,
        p_metode_dp_asal: null,
        p_kembalikan_stok: true,
        p_wajib_kosong_piutang: true
      });
      data = out?.data || null;
      rpcErr = out?.error || null;
    } catch (e) {
      rpcErr = e;
    } finally {
      if (typeof hideLoading === 'function') hideLoading();
    }

    if (rpcErr && /UNAUTHORIZED/i.test(String(rpcErr.message || rpcErr)) && attempt === 0) {
      _rw2SaveAdminHash('');
      adminHash = await _rw2PromptAdminHash('Sesi admin perlu verifikasi ulang. Masukkan password administrator.');
      if (!adminHash) return;
      rpcErr = null;
      continue;
    }
    break;
  }

  if (rpcErr || (data && data.success === false)) {
    const msg = String(rpcErr?.message || data?.error || rpcErr || 'Gagal menghapus transaksi ber-resi.');
    if (/PENJUALAN_SUDAH_TERBAYAR/i.test(msg)) {
      let paidPrev = { nama_pelanggan: row?.subjek || '', metode_dp_asal: row?.metode || '' };
      try {
        const { data: pp } = await supabaseClient.rpc('preview_hapus_penjualan_terbayar', { p_id: trxId });
        if (pp && pp.success) paidPrev = pp;
      } catch (_) {}
      await _rw2RunPaidDeleteModal(row, paidPrev, resiPreview);
      return;
    }
    if (typeof toast === 'function') toast('error', msg, 5000);
    return;
  }

  const releasedIds = Array.isArray(data?.resi_ids)
    ? data.resi_ids
    : (Array.isArray(resiPreview?.resi_rows) ? resiPreview.resi_rows.map((x) => x.id) : []);
  const finalAction = data?.resi_action || resiAction;
  _rw2AfterResiRelease(releasedIds, finalAction);
  await _rw2RefreshAfterPaidDelete();

  const resiLabel = releasedIds.length ? ('Resi #' + releasedIds.join(', #')) : 'Resi terkait';
  const statusText = finalAction === 'PENDING_REVIEW'
    ? resiLabel + ' kembali ke PENDING_REVIEW (siap scan ulang).'
    : resiLabel + ' ditandai CANCELLED.';
  if (window.Swal && typeof window.Swal.fire === 'function') {
    await window.Swal.fire({ icon: 'success', title: 'Transaksi Ber-Resi Dihapus', text: statusText });
  } else if (typeof toast === 'function') {
    toast('success', statusText, 4500);
  }
}

async function _rw2RunPaidDeleteModal(row, previewData, resiPreview = null) {
  if (!window.Swal || typeof window.Swal.fire !== 'function') {
    throw new Error('SweetAlert2 tidak tersedia untuk dialog penghapusan transaksi terbayar.');
  }
  const trxId = String(row?.id || previewData?.id || '').trim();
  const hasResi = Boolean(resiPreview && resiPreview.has_resi && Array.isArray(resiPreview.resi_rows) && resiPreview.resi_rows.length > 0);
  const resiOptionHtml = hasResi ? _rw2BuildResiOptionHtml(resiPreview, 'rw2-del-resi-action') : '';
  const prev = previewData || {};
  const namaPelanggan = String(prev.nama_pelanggan || row?.subjek || 'Pelanggan').trim();
  const totalTerbayar = Math.max(0, Number(prev.total_uang_terbayar || 0));
  const dpTrx = Math.max(0, Number(prev.dp_trx_masuk || 0));
  const dpPiutang = Math.max(0, Number(prev.dp_piutang || 0));
  const pelunasanRef = Math.max(0, Number(prev.pelunasan_ref || 0));
  const sisaPiutangLain = Math.max(0, Number(prev.total_sisa_piutang_lain || 0));
  const jmlNotaLain = Math.max(0, Number(prev.jml_nota_piutang_lain || 0));
  const saldoDeposit = Math.max(0, Number(prev.saldo_deposit_sekarang || 0));
  const metodeDpAsal = String(prev.metode_dp_asal || row?.metode || '').trim();
  const needDpMethod = dpTrx > 0 && !metodeDpAsal;

  const methods = _rw2GetPaymentMethodsForRefund(metodeDpAsal);
  const methodOptionsHtml = methods.map((m) => {
    const sel = (metodeDpAsal && metodeDpAsal.toLowerCase() === m.toLowerCase()) ? ' selected' : '';
    return `<option value="${_rw2Esc(m)}"${sel}>${_rw2Esc(m)}</option>`;
  }).join('');

  const defaultMode = sisaPiutangLain > 0 ? 'ITERUSKAN_PIUTANG' : 'DEPOSIT';
  const lockOption2 = sisaPiutangLain > 0;

  const html = [
    '<div class="text-left space-y-3 text-xs">',
    `  <div class="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900">`,
    `    <div class="font-bold">Nota ${_rw2Esc(trxId)} sudah memiliki pembayaran</div>`,
    `    <div class="text-[11px] mt-0.5">Pelanggan: <b>${_rw2Esc(namaPelanggan)}</b> • Total Terbayar: <b>${_rw2Esc(_rw2Rp(totalTerbayar))}</b></div>`,
    `    <div class="text-[10px] text-amber-800 mt-0.5">DP Trx: ${_rw2Esc(_rw2Rp(dpTrx, false))} • DP Piutang: ${_rw2Esc(_rw2Rp(dpPiutang, false))} • Pelunasan: ${_rw2Esc(_rw2Rp(pelunasanRef, false))}</div>`,
    '  </div>',
    '  <div class="grid grid-cols-2 gap-2 text-[11px]">',
    `    <div class="p-2 rounded-lg bg-slate-50 border border-slate-200"><span class="text-slate-500 block">Sisa Piutang Lain</span><b>${_rw2Esc(_rw2Rp(sisaPiutangLain))}</b> <span class="text-slate-400">(${jmlNotaLain} nota)</span></div>`,
    `    <div class="p-2 rounded-lg bg-slate-50 border border-slate-200"><span class="text-slate-500 block">Deposit Saat Ini</span><b>${_rw2Esc(_rw2Rp(saldoDeposit))}</b></div>`,
    '  </div>',
    '  <div class="space-y-1.5">',
    '    <label class="flex items-start gap-2 p-2.5 rounded-xl border border-slate-200 cursor-pointer">',
    `      <input type="radio" name="rw2-del-mode" value="ITERUSKAN_PIUTANG" ${defaultMode === 'ITERUSKAN_PIUTANG' ? 'checked' : ''} class="mt-0.5">`,
    '      <span><b>Opsi 1: Teruskan ke Sisa Piutang (FIFO)</b><span class="block text-[10px] text-slate-500">Potong nota piutang terlama dulu; kelebihan bisa masuk deposit atau refund.</span></span>',
    '    </label>',
    `    <label class="flex items-start gap-2 p-2.5 rounded-xl border border-slate-200 ${lockOption2 ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}">`,
    `      <input type="radio" name="rw2-del-mode" value="DEPOSIT" ${defaultMode === 'DEPOSIT' ? 'checked' : ''} ${lockOption2 ? 'disabled' : ''} class="mt-0.5">`,
    '      <span><b>Opsi 2A: Masukkan ke Deposit Pelanggan</b><span class="block text-[10px] text-slate-500">Aktif bila tidak ada sisa piutang lain.</span></span>',
    '    </label>',
    `    <label class="flex items-start gap-2 p-2.5 rounded-xl border border-slate-200 ${lockOption2 ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}">`,
    `      <input type="radio" name="rw2-del-mode" value="REFUND" ${lockOption2 ? 'disabled' : ''} class="mt-0.5">`,
    '      <span><b>Opsi 2B: Pengembalian Dana (Refund Kas Keluar)</b><span class="block text-[10px] text-slate-500">Aktif bila tidak ada sisa piutang lain.</span></span>',
    '    </label>',
    '  </div>',
    '  <div id="rw2-del-surplus-wrap" class="space-y-1">',
    '    <label class="block text-[11px] font-semibold text-slate-700">Jika uang melebihi sisa piutang (Opsi 1)</label>',
    '    <select id="rw2-del-surplus" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs">',
    '      <option value="DEPOSIT">Masuk Deposit Pelanggan</option>',
    '      <option value="REFUND">Pengembalian Dana (Refund)</option>',
    '    </select>',
    '  </div>',
    '  <div id="rw2-del-refund-wrap" class="space-y-1 hidden">',
    '    <label class="block text-[11px] font-semibold text-slate-700">Dompet / Rekening Keluar (Refund)</label>',
    `    <select id="rw2-del-metode-refund" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs">${methodOptionsHtml}</select>`,
    '  </div>',
    needDpMethod ? [
      '  <div class="space-y-1">',
      '    <label class="block text-[11px] font-semibold text-rose-700">Dompet DP Asal (wajib, metode kosong)</label>',
      `    <select id="rw2-del-metode-dp" class="w-full px-2.5 py-1.5 rounded-lg border border-rose-300 text-xs">${methodOptionsHtml}</select>`,
      '  </div>'
    ].join('\n') : '',
    resiOptionHtml,
    '  <label class="flex items-center gap-2 text-[11px] text-slate-700 pt-1">',
    '    <input type="checkbox" id="rw2-del-restock" checked>',
    '    <span>Kembalikan stok barang ke gudang/toko</span>',
    '  </label>',
    '  <div class="space-y-1">',
    '    <label class="block text-[11px] font-semibold text-slate-700">Catatan / Alasan Pembatalan</label>',
    '    <input id="rw2-del-note" type="text" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs" placeholder="Contoh: Barang kembali / batal order">',
    '  </div>',
    '</div>'
  ].join('\n');

  const res = await window.Swal.fire({
    title: hasResi ? 'Hapus Transaksi Terbayar (Ber-Resi)' : 'Hapus Transaksi Terbayar',
    html,
    width: 490,
    showCancelButton: true,
    confirmButtonText: 'Proses & Hapus',
    cancelButtonText: 'Batal',
    confirmButtonColor: '#e11d48',
    didOpen: () => {
      const popup = window.Swal.getPopup();
      if (!popup) return;
      const syncUi = () => {
        const mode = popup.querySelector('input[name="rw2-del-mode"]:checked')?.value || defaultMode;
        const surplus = popup.querySelector('#rw2-del-surplus')?.value || 'DEPOSIT';
        const surplusWrap = popup.querySelector('#rw2-del-surplus-wrap');
        const refundWrap = popup.querySelector('#rw2-del-refund-wrap');
        if (surplusWrap) surplusWrap.classList.toggle('hidden', mode !== 'ITERUSKAN_PIUTANG');
        const showRefund = (mode === 'REFUND') || (mode === 'ITERUSKAN_PIUTANG' && surplus === 'REFUND');
        if (refundWrap) refundWrap.classList.toggle('hidden', !showRefund);
      };
      popup.querySelectorAll('input[name="rw2-del-mode"]').forEach((el) => el.addEventListener('change', syncUi));
      popup.querySelector('#rw2-del-surplus')?.addEventListener('change', syncUi);
      syncUi();
    },
    preConfirm: () => {
      const popup = window.Swal.getPopup();
      const mode = popup.querySelector('input[name="rw2-del-mode"]:checked')?.value || defaultMode;
      const kelebihanMode = popup.querySelector('#rw2-del-surplus')?.value || 'DEPOSIT';
      const metodeRefund = popup.querySelector('#rw2-del-metode-refund')?.value || null;
      const metodeDpInput = popup.querySelector('#rw2-del-metode-dp')?.value || metodeDpAsal || null;
      const kembalikanStok = Boolean(popup.querySelector('#rw2-del-restock')?.checked);
      const catatan = String(popup.querySelector('#rw2-del-note')?.value || '').trim() || 'Batal transaksi terbayar';
      const resiAction = hasResi
        ? (popup.querySelector('input[name="rw2-del-resi-action"]:checked')?.value || 'PENDING_REVIEW')
        : null;
      if (mode !== 'ITERUSKAN_PIUTANG' && sisaPiutangLain > 0) {
        window.Swal.showValidationMessage(`Pelanggan masih memiliki sisa piutang ${_rw2Rp(sisaPiutangLain)}. Pilih Opsi 1.`);
        return false;
      }
      return { mode, kelebihanMode, metodeRefund, metodeDpAsal: metodeDpInput, kembalikanStok, catatan, resiAction };
    }
  });

  if (!res.isConfirmed || !res.value) return;
  const v = res.value;

  let data = null;
  let rpcErr = null;
  if (hasResi) {
    let adminHash = await _rw2EnsureAdminHash('Masukkan password administrator untuk menghapus transaksi terbayar ber-resi.');
    if (!adminHash) return;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (typeof showLoading === 'function') showLoading('Memproses pembatalan transaksi ber-resi...');
      try {
        const out = await supabaseClient.rpc('hapus_transaksi_dengan_resi', {
          p_admin_sha256: adminHash,
          p_id: trxId,
          p_catatan: v.catatan,
          p_resi_action: v.resiAction || 'PENDING_REVIEW',
          p_paid_mode: v.mode,
          p_kelebihan_mode: v.kelebihanMode,
          p_metode_refund: v.metodeRefund,
          p_metode_dp_asal: v.metodeDpAsal,
          p_kembalikan_stok: v.kembalikanStok,
          p_wajib_kosong_piutang: true,
        });
        data = out?.data || null;
        rpcErr = out?.error || null;
      } catch (e) {
        rpcErr = e;
      } finally {
        if (typeof hideLoading === 'function') hideLoading();
      }
      if (rpcErr && /UNAUTHORIZED/i.test(String(rpcErr.message || rpcErr)) && attempt === 0) {
        _rw2SaveAdminHash('');
        adminHash = await _rw2PromptAdminHash('Sesi admin perlu verifikasi ulang. Masukkan password administrator.');
        if (!adminHash) return;
        rpcErr = null;
        continue;
      }
      break;
    }
  } else {
    if (typeof showLoading === 'function') showLoading('Memproses pembatalan transaksi terbayar...');
    try {
      const out = await supabaseClient.rpc('hapus_penjualan_terbayar', {
        p_id: trxId,
        p_catatan: v.catatan,
        p_mode: v.mode,
        p_kelebihan_mode: v.kelebihanMode,
        p_metode_refund: v.metodeRefund,
        p_metode_dp_asal: v.metodeDpAsal,
        p_kembalikan_stok: v.kembalikanStok,
        p_wajib_kosong_piutang: true,
      });
      data = out?.data || null;
      rpcErr = out?.error || null;
    } catch (e) {
      rpcErr = e;
    } finally {
      if (typeof hideLoading === 'function') hideLoading();
    }
  }

  if (rpcErr || (data && data.success === false)) {
    const msg = String(rpcErr?.message || data?.error || rpcErr || 'Gagal memproses pembatalan.');
    if (typeof toast === 'function') toast('error', msg);
    return;
  }

  if (hasResi) {
    const releasedIds = Array.isArray(data?.resi_ids)
      ? data.resi_ids
      : resiPreview.resi_rows.map((x) => x.id);
    _rw2AfterResiRelease(releasedIds, data?.resi_action || v.resiAction || 'PENDING_REVIEW');
  }

  await _rw2RefreshAfterPaidDelete();

  const paidSum = data?.paid_result || data || {};
  const parts = [`Terbayar: ${_rw2Rp(paidSum?.total_uang_terbayar || totalTerbayar)}`];
  if (Number(paidSum?.nominal_ke_piutang || 0) > 0) parts.push(`Ke Piutang: ${_rw2Rp(paidSum.nominal_ke_piutang)}`);
  if (Number(paidSum?.nominal_ke_deposit || 0) > 0) parts.push(`Deposit: ${_rw2Rp(paidSum.nominal_ke_deposit)}`);
  if (Number(paidSum?.nominal_refund || 0) > 0) parts.push(`Refund: ${_rw2Rp(paidSum.nominal_refund)}`);
  if (hasResi) {
    const releasedIds = Array.isArray(data?.resi_ids) ? data.resi_ids : resiPreview.resi_rows.map((x) => x.id);
    const resiLabel = releasedIds.length ? ('Resi #' + releasedIds.join(', #')) : 'Resi terkait';
    parts.push(`${resiLabel} -> ${data?.resi_action || v.resiAction || 'PENDING_REVIEW'}`);
  }

  if (window.Swal && typeof window.Swal.fire === 'function') {
    await window.Swal.fire({ icon: 'success', title: 'Transaksi Dibatalkan', text: parts.join(' • ') });
  } else if (typeof toast === 'function') {
    toast('success', parts.join(' • '));
  }
}

async function startEditTransaction(idx) {
  const r = (_riwayatState.filteredRows || [])[idx];
  if (!r || !supabaseClient) return;
  if (!_isRiwayatAdmin()) {
    if (typeof toast === 'function') toast('error', 'Hanya Administrator yang dapat mengedit transaksi.');
    return;
  }
  if (typeof window.loadTransactionForEdit !== 'function') {
    if (typeof toast === 'function') toast('error', 'Modul form edit belum termuat. Muat ulang halaman.');
    return;
  }
  const katUpper = String(r.kategori || '').trim().toUpperCase();
  if (katUpper !== 'PENJUALAN' && katUpper !== 'PEMBELIAN') {
    if (typeof toast === 'function') toast('warning', 'Mode Edit hanya mendukung transaksi Penjualan dan Pembelian.');
    return;
  }

  const showBlock = (msg) => {
    if (window.Swal && typeof window.Swal.fire === 'function') {
      window.Swal.fire({ icon: 'warning', title: 'Tidak Dapat Diedit', text: msg, confirmButtonColor: '#2563eb' });
    } else if (typeof toast === 'function') {
      toast('warning', msg, 5000);
    }
  };

  if (typeof showLoading === 'function') showLoading('Memeriksa transaksi...');
  try {
    const { data: fresh, error: freshErr } = await supabaseClient
      .from('transaksi')
      .select('*')
      .eq('id', r.id)
      .maybeSingle();

    if (freshErr) {
      if (typeof toast === 'function') toast('error', 'Gagal membaca data terbaru: ' + freshErr.message);
      return;
    }
    if (!fresh) {
      showBlock(`Transaksi ${r.id} tidak ditemukan di database.`);
      return;
    }

    const freshKat = String(fresh.kategori || '').trim().toUpperCase();
    if (freshKat === 'DIHAPUS') {
      showBlock(`Transaksi ${fresh.id} sudah berstatus DIHAPUS.`);
      return;
    }
    if (freshKat !== 'PENJUALAN' && freshKat !== 'PEMBELIAN') {
      showBlock(`Kategori ${fresh.kategori || '-'} belum didukung Mode Edit.`);
      return;
    }

    const { data: resiImp, error: resiImpErr } = await supabaseClient
      .from('resi_import_log')
      .select('id')
      .eq('transaksi_id', fresh.id)
      .limit(1);
    if (resiImpErr) {
      if (typeof toast === 'function') toast('error', 'Gagal memeriksa resi_import_log: ' + resiImpErr.message);
      return;
    }
    if (Array.isArray(resiImp) && resiImp.length > 0) {
      showBlock(`Transaksi ${fresh.id} terhubung ke resi_import_log. Sesuaikan lewat alur resi/retur terlebih dahulu.`);
      return;
    }

    const { data: resiRet, error: resiRetErr } = await supabaseClient
      .from('resi_return_log')
      .select('id')
      .eq('transaksi_id', fresh.id)
      .limit(1);
    if (resiRetErr) {
      if (typeof toast === 'function') toast('error', 'Gagal memeriksa resi_return_log: ' + resiRetErr.message);
      return;
    }
    if (Array.isArray(resiRet) && resiRet.length > 0) {
      showBlock(`Transaksi ${fresh.id} terhubung ke resi_return_log. Sesuaikan lewat alur retur terlebih dahulu.`);
      return;
    }

    if (freshKat === 'PENJUALAN') {
      const { data: prev, error: prevErr } = await supabaseClient.rpc('preview_hapus_penjualan_terbayar', { p_id: fresh.id });
      if (!prevErr && prev && prev.success && Number(prev.pelunasan_ref || 0) > 0) {
        const idsTxt = Array.isArray(prev.penerimaan_ids) && prev.penerimaan_ids.length
          ? ` (${prev.penerimaan_ids.join(', ')})`
          : '';
        showBlock(`Nota ${fresh.id} sudah memiliki Penerimaan Piutang sebesar ${_rw2Rp(prev.pelunasan_ref)}${idsTxt}. Hapus atau sesuaikan pelunasan piutang terlebih dahulu.`);
        return;
      }

      const { data: piut, error: piutErr } = await supabaseClient
        .from('piutang')
        .select('total_tagihan,dp,sisa_piutang,status')
        .eq('id_penjualan', fresh.id)
        .maybeSingle();
      if (piutErr) {
        if (typeof toast === 'function') toast('error', 'Gagal memeriksa piutang: ' + piutErr.message);
        return;
      }
      if (piut) {
        const selisihTerbayar = Math.max(0, Number(piut.total_tagihan || 0) - Number(piut.sisa_piutang || 0));
        const dpDasar = Math.max(Number(fresh.masuk || 0), Number(piut.dp || 0));
        if (selisihTerbayar > dpDasar + 0.01) {
          showBlock(`Nota ${fresh.id} memiliki selisih pembayaran pada tabel piutang yang tidak tercatat sebagai DP awal. Periksa riwayat piutang terlebih dahulu.`);
          return;
        }
      }
    } else if (freshKat === 'PEMBELIAN') {
      const [bySubjekRes, byKetRes, utangRes] = await Promise.all([
        supabaseClient.from('transaksi').select('id,keterangan').ilike('kategori', 'PEMBAYARAN UTANG').eq('subjek', fresh.id).limit(10),
        supabaseClient.from('transaksi').select('id,keterangan').ilike('kategori', 'PEMBAYARAN UTANG').ilike('keterangan', `%[${fresh.id}]%`).limit(10),
        supabaseClient.from('utang').select('total_tagihan,dp,sisa_utang,status').eq('id_pembelian', fresh.id).maybeSingle()
      ]);
      if (bySubjekRes.error || byKetRes.error || utangRes.error) {
        const errMsg = (bySubjekRes.error || byKetRes.error || utangRes.error).message;
        if (typeof toast === 'function') toast('error', 'Gagal memeriksa utang: ' + errMsg);
        return;
      }
      const payRows = [...(bySubjekRes.data || []), ...(byKetRes.data || [])]
        .filter((row) => !/\[DIHAPUS/i.test(String(row?.keterangan || '')));
      if (payRows.length > 0) {
        const idsTxt = [...new Set(payRows.map((row) => row.id))].join(', ');
        showBlock(`Pembelian ${fresh.id} sudah memiliki Pembayaran Utang aktif (${idsTxt}). Hapus atau sesuaikan pembayaran utang terlebih dahulu.`);
        return;
      }
      if (utangRes.data) {
        const ut = utangRes.data;
        const selisihUtang = Math.max(0, Number(ut.total_tagihan || 0) - Number(ut.sisa_utang || 0));
        const dpDasar = Math.max(Number(fresh.keluar || 0), Number(ut.dp || 0));
        if (selisihUtang > dpDasar + 0.01) {
          showBlock(`Pembelian ${fresh.id} memiliki selisih pembayaran pada tabel utang yang tidak tercatat sebagai DP awal. Periksa riwayat utang terlebih dahulu.`);
          return;
        }
      }
    }

    if (typeof closeGeneralModal === 'function') closeGeneralModal();
    window.loadTransactionForEdit(fresh);
  } catch (err) {
    if (typeof toast === 'function') toast('error', String(err?.message || err || 'Gagal membuka mode edit.'));
  } finally {
    if (typeof hideLoading === 'function') hideLoading();
  }
}
if (typeof window !== 'undefined') window.startEditTransaction = startEditTransaction;

async function deleteTransactionSoft(idx) {
  const r = (_riwayatState.filteredRows || [])[idx];
  if (!r || !supabaseClient) return;
  if (!_isRiwayatAdmin()) { if (typeof toast === 'function') toast('error', 'Hanya Admin yang dapat menghapus transaksi.'); return; }
  const katUpper = String(r.kategori || '').trim().toUpperCase();
  if (katUpper === 'DIHAPUS') {
    if (typeof toast === 'function') toast('warning', 'Transaksi ini sudah berstatus DIHAPUS.');
    return;
  }
  if (typeof supabaseClient.rpc === 'function') {
    try {
      const { data: rp, error: rpErr } = await supabaseClient.rpc('preview_hapus_transaksi_resi', { p_id: r.id });
      if (!rpErr && rp && rp.success) {
        if (rp.is_deleted) {
          if (typeof toast === 'function') toast('warning', 'Transaksi ini sudah berstatus DIHAPUS.');
          return;
        }
        if (rp.has_blocking_return) {
          const retMsg = 'Transaksi ' + r.id + ' memiliki ' + (rp.return_count || 1) + ' data retur di resi_return_log yang masih aktif/terkait. Sesuaikan alur retur terlebih dahulu.';
          if (window.Swal && typeof window.Swal.fire === 'function') {
            await window.Swal.fire({ title: 'Tidak bisa dihapus langsung', text: retMsg, icon: 'warning', confirmButtonText: 'Mengerti' });
          } else if (typeof toast === 'function') {
            toast('warning', retMsg, 5000);
          }
          return;
        }
        if (katUpper === 'PENJUALAN' && rp.is_paid) {
          await _rw2RunPaidDeleteModal(r, rp.paid_preview || {}, rp.has_resi ? rp : null);
          return;
        }
        if (rp.has_resi) {
          await _rw2RunUnpaidResiDeleteModal(r, rp);
          return;
        }
      } else if (rpErr) {
        console.warn('[riwayat] preview_hapus_transaksi_resi gagal, fallback alur lama:', rpErr.message || rpErr);
      }
    } catch (e) {
      console.warn('[riwayat] preview_hapus_transaksi_resi exception, fallback alur lama:', e);
    }
  }
  if (katUpper === 'PENJUALAN' && typeof supabaseClient.rpc === 'function') {
    try {
      const { data: prev, error: prevErr } = await supabaseClient.rpc('preview_hapus_penjualan_terbayar', { p_id: r.id });
      if (!prevErr && prev && prev.success && prev.is_paid) {
        await _rw2RunPaidDeleteModal(r, prev, null);
        return;
      }
    } catch (_) {}
  }
  const extraHint = katUpper === 'TRANSFER SALDO'
    ? ' Kedua sisi transfer (-OUT & -IN) akan ikut ditandai DIHAPUS.'
    : ' Stok dan piutang/utang terkait akan ikut disesuaikan (transaksi ber-resi wajib dibatalkan lewat alur resi/retur).';
  let ok = false;
  let catatan = 'Tanpa Keterangan';
  if (window.Swal && typeof window.Swal.fire === 'function') {
    const res = await window.Swal.fire({
      title: 'Hapus transaksi ini?',
      text: `ID ${r.id} akan ditandai DIHAPUS via hapus_transaksi.${extraHint}`,
      icon: 'warning',
      input: 'text',
      inputLabel: 'Alasan penghapusan (opsional)',
      inputPlaceholder: 'Contoh: salah input / duplikat / batal',
      inputAttributes: { maxlength: '200' },
      showCancelButton: true,
      confirmButtonColor: '#e11d48',
      confirmButtonText: 'Ya, Hapus',
      cancelButtonText: 'Batal'
    });
    ok = res.isConfirmed;
    if (ok) catatan = String(res.value || '').trim() || 'Tanpa Keterangan';
  } else {
    const ans = window.prompt(`Hapus transaksi ${r.id}?${extraHint}\nAlasan penghapusan (opsional):`, '');
    if (ans === null) return;
    ok = true;
    catatan = String(ans || '').trim() || 'Tanpa Keterangan';
  }
  if (!ok) return;
  if (typeof showLoading === 'function') showLoading('Menghapus transaksi...');
  let rpcErr = null;
  try {
    const { error } = await supabaseClient.rpc('hapus_transaksi', { p_id: r.id, p_catatan: catatan });
    rpcErr = error || null;
  } catch (e) {
    rpcErr = e;
  } finally {
    if (typeof hideLoading === 'function') hideLoading();
  }
  if (rpcErr) {
    const msg = String(rpcErr.message || rpcErr || 'Gagal menghapus transaksi.');
    if (/PENJUALAN_SUDAH_TERBAYAR/i.test(msg)) {
      await _rw2RunPaidDeleteModal(r, { nama_pelanggan: r.subjek || '', metode_dp_asal: r.metode || '' });
      return;
    }
    if (window.Swal && typeof window.Swal.fire === 'function' && /resi_(import|return)_log/i.test(msg)) {
      await window.Swal.fire({ title: 'Tidak bisa dihapus langsung', text: msg, icon: 'warning', confirmButtonText: 'Mengerti' });
    } else if (typeof toast === 'function') {
      toast('error', msg);
    }
    return;
  }
  if (typeof closeGeneralModal === 'function') closeGeneralModal();
  if (typeof toast === 'function') toast('success', 'Transaksi ditandai DIHAPUS & stok/saldo terkait disesuaikan.');
  if (typeof window.fetchBalances === 'function') window.fetchBalances({ silent: true }).catch(() => {});
  await fetchTransactions({ force: true, showLoading: false });
}

window.renderRiwayat = renderRiwayat;
window.setRiwayatPage = setRiwayatPage;
window.copyTrxText = copyTrxText;
window.openTrxDetailModal = openTrxDetailModal;
window.openTrxDetailModalByIdx = openTrxDetailModalByIdx;
window.openTrxRevisiModal = openTrxRevisiModal;
window.submitTrxRevisi = submitTrxRevisi;
window.deleteTransactionSoft = deleteTransactionSoft;
// ============================================================================
// MUAT BATCH LANJUTAN (>5000 BARIS) VIA RPC get_riwayat_transaksi
// ============================================================================
async function loadMoreRiwayatTransactions(batchSize = 1000) {
  if (!supabaseClient || _riwayatState.isFetching) return [];
  const currentRows = Array.isArray(_riwayatState.allRows) ? _riwayatState.allRows : [];
  const offset = currentRows.length;
  const limit = Math.max(50, Math.min(1000, Number(batchSize) || 1000));

  const useAllRange = (_riwayatState.period === 'semua');
  const isoRange = useAllRange
    ? { startIso: null, endIso: null }
    : _buildIsoRangeFromDateKeys(_riwayatState.dateStart, _riwayatState.dateEnd);

  const isAdmin = (typeof _isRiwayatAdmin === 'function') ? _isRiwayatAdmin() : false;
  const shopObj = (typeof _getRiwayatShopObj === 'function') ? _getRiwayatShopObj() : null;
  const rawToko = String(_riwayatState.tokoKode ?? (!isAdmin ? (shopObj?.kode || '') : '')).trim().toLowerCase();
  const pToko = (!rawToko || rawToko === 'semua' || rawToko === 'all' || isAdmin) ? null : rawToko;

  const selCats = Array.isArray(_riwayatState.categories) ? _riwayatState.categories.filter(Boolean) : [];
  const selMethods = Array.isArray(_riwayatState.methods) ? _riwayatState.methods.filter(Boolean) : [];

  _riwayatState.isFetching = true;
  try {
    if (typeof showLoading === 'function') showLoading('Memuat batch transaksi berikutnya...');
    const { data: rpcRes, error } = await supabaseClient.rpc('get_riwayat_transaksi', {
      p_start:        isoRange.startIso,
      p_end:          isoRange.endIso,
      p_kategori:     selCats.length === 1 ? String(selCats[0]).trim() : null,
      p_metode:       selMethods.length === 1 ? String(selMethods[0]).trim() : null,
      p_search:       String(_riwayatState.search || '').trim() || null,
      p_toko_kode:    pToko,
      p_show_deleted: Boolean(_riwayatState.showDeleted),
      p_only_revisi:  Boolean(_riwayatState.onlyRevisi),
      p_shipping:     ((v) => (!v || v === 'semua' || v === 'all') ? null : v)(String(_riwayatState.shippingFilter || '').trim().toLowerCase()),
      p_limit:        limit,
      p_offset:       offset
    });
    if (error) {
      if (typeof toast === 'function') toast('error', `Gagal memuat batch lanjutan: ${error.message}`);
      return [];
    }
    const payload = (rpcRes && typeof rpcRes === 'string') ? JSON.parse(rpcRes) : (rpcRes || {});
    const nextRows = Array.isArray(payload.rows) ? payload.rows : [];
    if (nextRows.length > 0) {
      const merged = currentRows.concat(nextRows);
      _riwayatState.allRows = merged;
      window.allTransactions = merged;
      window.riwayatData = merged;
      if (typeof _rw2GetPiutangCache === 'function') {
        const pCache = _rw2GetPiutangCache();
        for (const r of nextRows) {
          if (r && r.id && Object.prototype.hasOwnProperty.call(r, '_piutang')) {
            pCache.set(String(r.id), r._piutang || null);
          }
        }
      }
      _applyFiltersAndRender();
    }
    return nextRows;
  } finally {
    _riwayatState.isFetching = false;
    if (typeof hideLoading === 'function') hideLoading();
  }
}

/* KASIR_SMART_SEARCH_RIWAYAT_V1_BRIDGE */
window._rwSmartBridge = {
  getState: function () { return (typeof _riwayatState !== 'undefined') ? _riwayatState : null; },
  refresh: function (opts) { return (typeof fetchTransactions === 'function') ? fetchTransactions(opts || { showLoading: true, force: true }) : null; },
  setSearch: function (term) {
    const val = String(term || '');
    const inp = document.getElementById('rw-search-input');
    if (inp) inp.value = val;
    const clr = document.getElementById('rw-search-clear');
    if (clr) clr.classList.toggle('hidden', !val.trim());
    if (typeof _riwayatState === 'object' && _riwayatState) _riwayatState._smartSearchActive = false;
    if (typeof setFilter === 'function') setFilter('search', val);
  },
  resetToAll: function (opts) {
    const o = opts || {};
    if (typeof _riwayatState === 'object' && _riwayatState) {
      _riwayatState._smartSearchActive = false;
      if ('kategori' in _riwayatState) _riwayatState.kategori = Array.isArray(_riwayatState.kategori) ? [] : 'semua';
      if ('kategoriFilter' in _riwayatState) _riwayatState.kategoriFilter = Array.isArray(_riwayatState.kategoriFilter) ? [] : 'semua';
      if ('categories' in _riwayatState) _riwayatState.categories = [];
      if ('metode' in _riwayatState) _riwayatState.metode = Array.isArray(_riwayatState.metode) ? [] : 'semua';
      if ('metodeFilter' in _riwayatState) _riwayatState.metodeFilter = Array.isArray(_riwayatState.metodeFilter) ? [] : 'semua';
      if ('shippingFilter' in _riwayatState) _riwayatState.shippingFilter = 'semua';
      if ('onlyRevisi' in _riwayatState) _riwayatState.onlyRevisi = false;
      if ('onlyPiutang' in _riwayatState) _riwayatState.onlyPiutang = false;
      if ('tokoKode' in _riwayatState && typeof _isRiwayatAdmin === 'function' && _isRiwayatAdmin()) _riwayatState.tokoKode = '';
      if (o.dateStart || o.dateEnd) {
        if ('period' in _riwayatState) _riwayatState.period = 'custom';
        if ('dateStart' in _riwayatState) _riwayatState.dateStart = o.dateStart || '';
        if ('dateEnd' in _riwayatState) _riwayatState.dateEnd = o.dateEnd || '';
      } else if (o.clearDate) {
        if ('period' in _riwayatState) _riwayatState.period = 'semua';
        if ('dateStart' in _riwayatState) _riwayatState.dateStart = '';
        if ('dateEnd' in _riwayatState) _riwayatState.dateEnd = '';
      }
      if (o.showDeleted && 'showDeleted' in _riwayatState) _riwayatState.showDeleted = true;
      if (o.kategori && o.kategori !== 'Semua') {
        if ('kategori' in _riwayatState) _riwayatState.kategori = Array.isArray(_riwayatState.kategori) ? [o.kategori] : o.kategori;
        if ('kategoriFilter' in _riwayatState) _riwayatState.kategoriFilter = Array.isArray(_riwayatState.kategoriFilter) ? [o.kategori] : o.kategori;
      }
      if (o.metode && o.metode !== 'Semua') {
        if ('metode' in _riwayatState) _riwayatState.metode = Array.isArray(_riwayatState.metode) ? [o.metode] : o.metode;
        if ('metodeFilter' in _riwayatState) _riwayatState.metodeFilter = Array.isArray(_riwayatState.metodeFilter) ? [o.metode] : o.metode;
      }
      if (o.shipping && o.shipping !== 'Semua' && 'shippingFilter' in _riwayatState) _riwayatState.shippingFilter = o.shipping;
      if (o.search !== undefined) {
        const sVal = String(o.search || '');
        const inp = document.getElementById('rw-search-input');
        if (inp) inp.value = sVal;
        const clr = document.getElementById('rw-search-clear');
        if (clr) clr.classList.toggle('hidden', !sVal.trim());
        if ('search' in _riwayatState) _riwayatState.search = sVal;
      }
    }
    if (typeof _syncRiwayatToolbarState === 'function') _syncRiwayatToolbarState();
    if (typeof _renderActiveFilterChips === 'function') _renderActiveFilterChips();
    if (typeof fetchTransactions === 'function') fetchTransactions({ showLoading: true, force: true });
  }
};
