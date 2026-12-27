// ============================================================================
// js/transaksi-form.js
// Formulir Penjualan, Pembelian, Operasional & Refund (100% dinamis dari DB).
// Bagian 1: Helper config, Mode Pintas generik, UI Penjualan, Item, Kalkulasi,
//           collectItems, dan salinEstimasiWA.
// ============================================================================

let _pembelianItems = [];
let _operasionalItems = [];
let _operasionalMode = 'operasional'; // 'operasional' | 'refund'
let _refundRefTrx = null;
let _trxListenersBound = false;

// ============================================================================
// HELPER KONFIGURASI DINAMIS CABANG & APP_SETTINGS
// ============================================================================
function _getCurrentShopObj() {
  return activeShopConfig || (typeof getShopConfig === 'function' ? getShopConfig() : null);
}

function _isPakaiModePintas(shopObj = null) {
  const shop = shopObj || _getCurrentShopObj();
  return Boolean(shop && shop.pakai_mode_pintas);
}

function _isPakaiLabelInisial(shopObj = null) {
  const shop = shopObj || _getCurrentShopObj();
  if (!shop) return false;
  if (shop.pakai_label_inisial !== undefined && shop.pakai_label_inisial !== null) {
    return Boolean(shop.pakai_label_inisial);
  }
  return shop.pakai_inisial_pelanggan !== false;
}

function _isTampilJenisOrderan(shopObj = null) {
  const shop = shopObj || _getCurrentShopObj();
  if (!shop) return true;
  if (shop.tampil_jenis_orderan !== undefined && shop.tampil_jenis_orderan !== null) {
    return Boolean(shop.tampil_jenis_orderan);
  }
  return shop.tampilkan_jenis_orderan !== false;
}

function _getKategoriSistem() {
  const raw = (typeof getSetting === 'function') ? getSetting('kategori_sistem', {}) : {};
  const obj = (raw && typeof raw === 'object') ? raw : {};
  return {
    penjualan: String(obj.penjualan || 'PENJUALAN'),
    pembelian: String(obj.pembelian || 'PEMBELIAN'),
    operasional: String(obj.operasional || 'OPERASIONAL'),
    pengembalian_dana: String(obj.pengembalian_dana || 'PENGEMBALIAN DANA'),
    pengembalian_dana_rpc: String(obj.pengembalian_dana_rpc || 'PENGEMBALIAN_DANA'),
    prefix_refund: String(obj.prefix_refund || '[REFUND] '),
    default_pelanggan: String(obj.default_pelanggan || 'UMUM'),
    default_supplier_operasional: String(obj.default_supplier_operasional || 'Operasional'),
    default_kategori_pembelian: String(obj.default_kategori_pembelian || 'PEMBELIAN')
  };
}

function _getSpecialSingleRuleConfig() {
  const nested = (typeof getSetting === 'function') ? getSetting('produk_khusus_aturan', null) : null;
  const direct = (typeof getSetting === 'function') ? getSetting('special_single_items', null) : null;

  let names = [];
  if (Array.isArray(direct)) {
    names = direct;
  } else if (direct && typeof direct === 'object' && Array.isArray(direct.nama_items)) {
    names = direct.nama_items;
  } else if (nested && typeof nested === 'object' && Array.isArray(nested.nama_items)) {
    names = nested.nama_items;
  }

  const normalizedNames = names
    .map((x) => String(x || '').trim().toLowerCase())
    .filter(Boolean);

  const src = (nested && typeof nested === 'object') ? nested : ((direct && typeof direct === 'object') ? direct : {});
  return {
    nama_items: normalizedNames,
    max_qty: Number(src.max_qty || 1),
    eksklusif: src.eksklusif !== false,
    kosongkan_pelanggan: Boolean(src.kosongkan_pelanggan),
    nilai_pelanggan: String(src.nilai_pelanggan ?? '-')
  };
}

function _matchSpecialSingleItem(namaBarang) {
  const needle = String(namaBarang || '').trim().toLowerCase();
  if (!needle) return null;
  const cfg = _getSpecialSingleRuleConfig();
  if (!cfg.nama_items.includes(needle)) return null;
  return cfg;
}

function _getDefaultOrderTypeKode() {
  const list = (typeof getOrderTypes === 'function') ? getOrderTypes() : [];
  if (!list.length) return 'LAIN-LAIN';
  const def = list.find((item) => item.is_default) || list[list.length - 1];
  return String(def.kode || 'LAIN-LAIN').toUpperCase();
}

function _getSelectedOrderType() {
  if (!_isTampilJenisOrderan()) return '';
  const checked = document.querySelector('input[name="pj-jenis-orderan"]:checked');
  if (checked && checked.value) {
    return String(checked.value).trim().toUpperCase();
  }
  return currentOrderType || _getDefaultOrderTypeKode();
}

function _getActivePaymentMeta(radioName) {
  const escaped = (window.CSS && typeof window.CSS.escape === 'function')
    ? window.CSS.escape(radioName)
    : radioName;
  const checked = document.querySelector(`input[name="${escaped}"]:checked`);
  if (!checked) {
    return { rawValue: '', metodeDb: '', butuhRef: false, labelRef: '' };
  }
  const rawValue = String(checked.value || '').trim();
  const butuhRef = checked.getAttribute('data-butuh-ref') === '1';
  const labelRef = checked.getAttribute('data-label-ref') || 'No. Referensi';
  const metodeDb = (typeof getSelectedPaymentMethod === 'function')
    ? getSelectedPaymentMethod(radioName, true)
    : rawValue;

  return { rawValue, metodeDb, butuhRef, labelRef };
}

const _PJ_ORDER_REF_METHOD_RE = /(pesanan|order|resi|shopee|tiktok|tokopedia|lazada|ecom)/i;
const _PJ_MANUAL_ORDER_TEXT_RE = /(?:\b(?:no\.?\s*(?:pesanan|order|resi)|nomor\s*(?:pesanan|order|resi)|order\s*id)\b|\b(?:pesanan|order|resi)\s*[:#=-]\s*(?=[a-z0-9-]*\d)[a-z0-9-]{6,}\b|\b(?:pesanan|order|resi)\s+(?!\d+(?:pcs|lbr|lembar|box|dus|rim|cm|mm|kg|gr|gram|ml|liter|set|lusin|kodi|pak|pack|unit|buah|bh|btg|batang|rol|roll|biji)\b)(?=[a-z0-9]*\d)[a-z0-9]{8,}\b|\[(?:SHOPEE|TIKTOK|TOKOPEDIA|LAZADA|ECOM)(?:\s+MANUAL)?\]|\bSPXID[A-Z0-9]{6,}\b|(?:^|[^A-Z0-9])2[4-9](?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*\d)[A-Z0-9]{7,10}(?![A-Z0-9]))/i;

function _isPjOrderRefMethod(metaArg) {
  const meta = metaArg || (typeof _getActivePaymentMeta === 'function' ? _getActivePaymentMeta('pj-metode') : {});
  const lbl = String(meta?.labelRef || meta?.label_referensi || document.getElementById('pj-metode-ref-label')?.textContent || '');
  const raw = String(meta?.rawValue || meta?.kode || meta?.nama || '');
  return _PJ_ORDER_REF_METHOD_RE.test(lbl) || _PJ_ORDER_REF_METHOD_RE.test(raw);
}

function _pjGetAllowedAutoOrderCodes() {
  const active = (typeof window !== 'undefined' && window._activePendingResi) ? window._activePendingResi : null;
  if (!active) return [];
  return [active.no_pesanan, active.no_resi]
    .map((v) => String(v || '').trim().toUpperCase())
    .filter(Boolean);
}

function _pjHasManualOrderText(rawText) {
  let text = String(rawText || '').trim();
  if (!text) return false;
  const active = (typeof window !== 'undefined' && window._activePendingResi) ? window._activePendingResi : null;
  const stripLiteral = (src, needle) => {
    const n = String(needle || '').trim();
    if (!n) return src;
    const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return src.replace(new RegExp(esc, 'gi'), ' ');
  };
  if (active) {
    const fallbackTag = active.no_pesanan
      ? ('[' + (active.platform || 'ECOM') + '] Pesanan ' + active.no_pesanan + (active.no_resi ? ' | Resi ' + active.no_resi : ''))
      : '';
    if (active.note_tag) text = stripLiteral(text, active.note_tag);
    if (fallbackTag) text = stripLiteral(text, fallbackTag);
    if (active.no_pesanan && String(active.no_pesanan).trim().length >= 5) text = stripLiteral(text, active.no_pesanan);
    if (active.no_resi && String(active.no_resi).trim().length >= 5) text = stripLiteral(text, active.no_resi);
  }
  return _PJ_MANUAL_ORDER_TEXT_RE.test(text);
}

function _syncPjOrderRefLock() {
  const refWrap = document.getElementById('pj-metode-ref-wrapper');
  const refEl = document.getElementById('pj-metode-ref-input');
  const isOrderRef = _isPjOrderRefMethod();
  const isEditNow = (typeof editMode !== 'undefined' && Boolean(editMode));
  if (isOrderRef) {
    if (refWrap) refWrap.classList.add('hidden');
    if (refEl) {
      refEl.required = false;
      refEl.readOnly = true;
      refEl.tabIndex = -1;
      if (!isEditNow) {
        const allowed = _pjGetAllowedAutoOrderCodes();
        refEl.value = allowed[0] || '';
      }
    }
    return;
  }
  if (!refEl) return;
  if (refEl.dataset.origPlaceholder === undefined) {
    refEl.dataset.origPlaceholder = refEl.getAttribute('placeholder') || '';
  }
  refEl.readOnly = false;
  refEl.tabIndex = 0;
  refEl.placeholder = refEl.dataset.origPlaceholder || '';
  refEl.classList.remove('bg-slate-100', 'text-slate-600', 'cursor-not-allowed', 'select-none');
  refEl.classList.add('bg-slate-50');
}

window._isPjOrderRefMethod = _isPjOrderRefMethod;
window._syncPjOrderRefLock = _syncPjOrderRefLock;

if (typeof document !== 'undefined' && !window._pjOrderRefLockBound) {
  window._pjOrderRefLockBound = true;
  document.addEventListener('change', (e) => {
    if (e && e.target && e.target.name === 'pj-metode') {
      _syncPjOrderRefLock();
      setTimeout(_syncPjOrderRefLock, 0);
      setTimeout(_syncPjOrderRefLock, 60);
    }
  });
  document.addEventListener('focusin', (e) => {
    if (e && e.target && e.target.id === 'pj-metode-ref-input') {
      _syncPjOrderRefLock();
    }
  });
}

function _isShopeeOrRefRequired(radioName, refInputId) {
  const meta = _getActivePaymentMeta(radioName);
  const refEl = document.getElementById(refInputId);
  const refValue = String(refEl?.value || '').trim();
  if (meta.butuhRef && !refValue) {
    return { ok: false, meta, refValue: '' };
  }
  return { ok: true, meta, refValue };
}

function _formatPelangganForSave(rawName, shopObj = null) {
  const kat = _getKategoriSistem();
  const clean = String(rawName || '').trim();
  const baseName = clean || kat.default_pelanggan;
  if (baseName === '-') return '-';

  if (!_isPakaiLabelInisial(shopObj)) {
    return baseName.toUpperCase();
  }

  if (typeof formatNamaPelangganDenganInisial === 'function') {
    return formatNamaPelangganDenganInisial(baseName.toUpperCase(), shopObj);
  }
  return baseName.toUpperCase();
}

// ============================================================================
// MODE PINTAS GENERIK (BERBASIS FLAG pakai_mode_pintas DI CONFIG TOKO)
// ============================================================================
function setModePintas(enabled, options = {}) {
  const shop = _getCurrentShopObj();
  if (!_isPakaiModePintas(shop)) {
    isModePintas = false;
    document.body.classList.remove('mode-pintas-active');
    return false;
  }

  isModePintas = Boolean(enabled);
  document.body.classList.toggle('mode-pintas-active', isModePintas);

  if (options.persist !== false && shop && shop.kode) {
    try {
      localStorage.setItem(`${STORAGE_KEYS.MODE_PINTAS}_${shop.kode}`, isModePintas ? '1' : '0');
    } catch (_) {}
  }

  // Sinkronkan tombol switch Mode Pintas bila sedang ter-render
  const btnNormal = document.getElementById('btn-mode-normal');
  const btnPintas = document.getElementById('btn-mode-pintas');
  if (btnNormal && btnPintas) {
    btnNormal.className = !isModePintas
      ? 'px-3 py-1.5 rounded-lg text-[11px] font-bold bg-white text-blue-600 shadow-sm transition-all'
      : 'px-3 py-1.5 rounded-lg text-[11px] font-bold text-slate-500 hover:text-slate-700 transition-all';
    btnPintas.className = isModePintas
      ? 'px-3 py-1.5 rounded-lg text-[11px] font-bold bg-blue-600 text-white shadow-sm transition-all'
      : 'px-3 py-1.5 rounded-lg text-[11px] font-bold text-slate-500 hover:text-slate-700 transition-all';
  }

  // Bila beralih ke mode pintas dan item belum ada, pastikan minimal 1 baris tersedia
  if (currentTab === 'penjualan' && (!Array.isArray(cartItems) || cartItems.length === 0)) {
    addItem();
  }

  if (typeof calcTotal === 'function') calcTotal();
  return isModePintas;
}

function toggleModePintas() {
  return setModePintas(!isModePintas);
}

// ============================================================================
// RENDER FORM PENJUALAN (RESPONSIF DESKTOP 2-KOLOM + MOBILE MODE PINTAS)
// ============================================================================
function _buildOrderTypeRadiosHTML() {
  if (!_isTampilJenisOrderan()) return '';

  const orderTypes = (typeof getOrderTypes === 'function') ? getOrderTypes() : [];
  if (!orderTypes.length) return '';

  const activeKode = String(currentOrderType || _getDefaultOrderTypeKode()).toUpperCase();
  const cols = orderTypes.length === 1 ? 'grid-cols-1' : (orderTypes.length === 2 ? 'grid-cols-2' : 'grid-cols-3');

  const itemsHtml = orderTypes.map((ot) => {
    const checked = ot.kode === activeKode;
    const id = `pj-order-${sanitizeDomId(ot.kode)}`;
    return [
      '<label class="relative block">',
      `  <input type="radio" id="${escapeAttr(id)}" name="pj-jenis-orderan" value="${escapeAttr(ot.kode)}" class="peer sr-only" ${checked ? 'checked' : ''} onchange="currentOrderType = this.value">`,
      '  <span class="flex items-center justify-center px-2 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-600 text-[11px] font-bold cursor-pointer select-none transition-all hover:bg-slate-100 peer-checked:bg-slate-800 peer-checked:text-white peer-checked:border-slate-800 peer-checked:shadow-sm">',
      `    <span class="truncate">${escapeHtml(ot.label)}</span>`,
      '  </span>',
      '</label>'
    ].join('\n');
  }).join('\n');

  return [
    '<div class="hide-on-pintas space-y-1.5">',
    '  <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Jenis Orderan</label>',
    `  <div class="grid ${cols} gap-2">${itemsHtml}</div>`,
    '</div>'
  ].join('\n');
}

function renderFormPenjualan(options = {}) {
  const container = document.getElementById('menu-container');
  if (!container) return;

  const shop = _getCurrentShopObj();
  if (shop && shop.is_admin && !shop.bisa_transaksi && !editMode) {
    container.innerHTML = [
      '<div class="modern-card p-6 text-center space-y-3">',
      '  <div class="w-12 h-12 rounded-2xl bg-slate-100 text-slate-500 mx-auto flex items-center justify-center">',
      '    <i data-lucide="shield-alert" class="w-6 h-6"></i>',
      '  </div>',
      '  <h2 class="text-base font-black text-slate-800">Mode Administrator Aktif</h2>',
      '  <p class="text-xs text-slate-500 max-w-md mx-auto">Akun ini berfokus pada pengelolaan master stok, pelanggan, laporan, dan pengaturan sistem. Gunakan menu di samping atau bawah.</p>',
      '</div>'
    ].join('\n');
    if (typeof refreshIcons === 'function') refreshIcons(container);
    return;
  }

  const canPintas = _isPakaiModePintas(shop);
  if (!canPintas && isModePintas) {
    isModePintas = false;
    document.body.classList.remove('mode-pintas-active');
  } else if (canPintas) {
    document.body.classList.toggle('mode-pintas-active', isModePintas);
  }

  if (!Array.isArray(cartItems) || cartItems.length === 0) {
    cartItems = [{
      stok_id: null,
      nama_barang: '',
      qty: 1,
      harga: 0,
      harga_master: 0,
      kategori: '',
      is_manual: false,
      max_qty: null,
      special_rule: null
    }];
  }

  if (!currentOrderType) {
    currentOrderType = _getDefaultOrderTypeKode();
  }

  const _rawEditSubjek = (editMode && activeEditTrx && activeEditTrx.subjek && String(activeEditTrx.subjek).trim() !== '-')
    ? String(activeEditTrx.subjek).trim()
    : '';
  const pelangganVal = activePelangganObj?.nama || (options.pelanggan || _rawEditSubjek);
  const defaultMethod = (editMode && activeEditTrx && activeEditTrx.metode)
    ? String(activeEditTrx.metode).trim()
    : (selectedPaymentMethod || (shop?.default_cash_metode || ''));
  const editDiskon = (editMode && activeEditTrx) ? Number(activeEditTrx.diskon || 0) : 0;
  const editDp = (editMode && activeEditTrx) ? Number(activeEditTrx.masuk || 0) : 0;
  const editKeterangan = (editMode && activeEditTrx && activeEditTrx.catatan_revisi) ? activeEditTrx.catatan_revisi : '';
  let editRefVal = '';
  if (editMode && activeEditTrx && activeEditTrx.keterangan) {
    const _refMatch = String(activeEditTrx.keterangan).match(/\)\s+\[([^\]]+)\](?:\s+-|\s*$)/);
    if (_refMatch && _refMatch[1] && !/^(DIHAPUS|REFUND|UTANG|NON-?KAS)/i.test(_refMatch[1].trim())) {
      editRefVal = _refMatch[1].trim();
    }
  }

  const editBanner = (editMode && activeEditId)
    ? [
        '<div class="flex items-center justify-between gap-3 p-3 rounded-2xl bg-amber-50 border border-amber-200 text-amber-800">',
        '  <div class="flex items-center gap-2 min-w-0">',
        '    <i data-lucide="edit-3" class="w-4 h-4 shrink-0"></i>',
        `    <p class="text-xs font-bold truncate">Mode Edit Transaksi: <span class="font-mono">${escapeHtml(activeEditId)}</span></p>`,
        '  </div>',
        '  <button type="button" onclick="cancelEditToRiwayat()" class="px-3 py-1 rounded-xl bg-white border border-amber-300 text-[11px] font-bold hover:bg-amber-100 shrink-0">Batal Edit</button>',
        '</div>'
      ].join('\n')
    : '';

  const modeSwitchHtml = canPintas
    ? [
        '<div class="inline-flex items-center p-1 rounded-xl bg-slate-100 border border-slate-200 shrink-0">',
        `  <button type="button" id="btn-mode-normal" onclick="setModePintas(false)" class="px-3 py-1.5 rounded-lg text-[11px] font-bold transition-all ${!isModePintas ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}">Lengkap</button>`,
        `  <button type="button" id="btn-mode-pintas" onclick="setModePintas(true)" class="px-3 py-1.5 rounded-lg text-[11px] font-bold transition-all ${isModePintas ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-500 hover:text-slate-700'}">Pintas</button>`,
        '</div>'
      ].join('\n')
    : '';

  const metodeHtml = (typeof generatePaymentMethodHTML === 'function')
    ? generatePaymentMethodHTML({
        name: 'pj-metode',
        idPrefix: 'pj-metode',
        selected: defaultMethod,
        refValue: editRefVal,
        includeBendahara: false,
        includeShopee: true,
        refWrapperId: 'pj-metode-ref-wrapper',
        refLabelId: 'pj-metode-ref-label',
        refInputId: 'pj-metode-ref-input',
        onChange: 'calcTotal(); if (window._syncPjOrderRefLock) window._syncPjOrderRefLock();'
      })
    : '';

  container.innerHTML = [
    '<div id="section-form-kasir" class="space-y-4">',
    editBanner,
    '  <div class="modern-card p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">',
    '    <div class="min-w-0">',
    `      <h2 class="text-base sm:text-lg font-black text-slate-800 flex items-center gap-2"><i data-lucide="shopping-bag" class="w-5 h-5 text-blue-600"></i><span>${editMode ? 'Edit Penjualan' : 'Transaksi Penjualan'}</span></h2>`,
    `      <p class="text-xs text-slate-500 mt-0.5">${escapeHtml(shop ? shop.label_tampil : 'Kasir')} • ${formatDateText(new Date(), 'weekday')}</p>`,
    '    </div>',
    '    <div class="flex items-center gap-2">',
    modeSwitchHtml,
    '      <button type="button" onclick="resetFormTransaksi({ confirm: true })" title="Kosongkan Form" class="p-2 rounded-xl bg-slate-100 hover:bg-red-50 text-slate-500 hover:text-red-600 border border-slate-200 transition-all active:scale-95">',
    '        <i data-lucide="rotate-ccw" class="w-4 h-4"></i>',
    '      </button>',
    '    </div>',
    '  </div>',
    '  <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">',
    '    <!-- KOLOM KIRI: PELANGGAN & DAFTAR BARANG -->',
    '    <div class="lg:col-span-7 xl:col-span-8 space-y-4">',
    '      <div id="resi-scan-bar-slot"></div>',
    '      <div class="modern-card p-4 space-y-3 hide-on-pintas">',
    '        <div class="flex items-center justify-between gap-2">',
    '          <label for="pelanggan" class="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Pelanggan</label>',
    '          <span id="pj-pelanggan-badge" class="hidden px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 border border-amber-200 text-[9px] font-black uppercase">Harga TOKO Aktif</span>',
    '        </div>',
    '        <div class="flex gap-2">',
    '          <div class="relative flex-1">',
    '            <i data-lucide="user" class="absolute left-3 top-3 w-4 h-4 text-slate-400"></i>',
    `            <input type="text" id="pelanggan" autocomplete="off" value="${escapeAttr(pelangganVal)}"`,
    '              oninput="filterPelangganInline(this, \'dropdown-pelanggan-inline\')"',
    '              onblur="setTimeout(() => document.getElementById(\'dropdown-pelanggan-inline\')?.classList.add(\'hidden\'), 160)"',
    '              placeholder="Ketik nama atau pilih dari daftar..."',
    '              class="w-full pl-9 pr-8 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold uppercase text-slate-800 outline-none focus:ring-2 focus:ring-blue-500">',
    '            <button type="button" onclick="clearActivePelanggan(\'pelanggan\')" title="Bersihkan" class="absolute right-2.5 top-2.5 text-slate-400 hover:text-red-500">',
    '              <i data-lucide="x" class="w-4 h-4"></i>',
    '            </button>',
    '            <div id="dropdown-pelanggan-inline" class="hidden absolute left-0 right-0 mt-1 bg-white border border-slate-200 rounded-xl shadow-xl z-30 max-h-56 overflow-y-auto custom-scrollbar"></div>',
    '          </div>',
    '          <button type="button" onclick="openModalPelanggan(\'pelanggan\')" class="px-3.5 py-2.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-xs font-bold shrink-0 flex items-center gap-1.5 active:scale-95 transition-all">',
    '            <i data-lucide="users" class="w-4 h-4"></i>',
    '            <span class="hidden sm:inline">Daftar</span>',
    '          </button>',
    '        </div>',
    '      </div>',
    '      <div class="modern-card p-4 space-y-3">',
    '        <div class="flex items-center justify-between gap-2">',
    '          <h3 class="text-xs font-extrabold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">',
    '            <i data-lucide="list-plus" class="w-4 h-4 text-blue-500"></i>',
    '            <span>Item Barang / Jasa</span>',
    '          </h3>',
    '          <button type="button" onclick="addItem()" class="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold flex items-center gap-1 shadow-sm active:scale-95 transition-all">',
    '            <i data-lucide="plus" class="w-3.5 h-3.5"></i>',
    '            <span>Tambah Item</span>',
    '          </button>',
    '        </div>',
    '        <div id="kasir-items-container" class="space-y-2.5"></div>',
    '        <button type="button" onclick="addItem()" class="w-full py-2.5 rounded-xl border border-dashed border-slate-300 hover:border-blue-400 hover:bg-blue-50/40 text-xs font-bold text-slate-500 hover:text-blue-600 transition-all flex items-center justify-center gap-1.5">',
    '          <i data-lucide="plus-circle" class="w-4 h-4"></i>',
    '          <span>Tambah Baris Barang</span>',
    '        </button>',
    '      </div>',
    '      <div class="modern-card p-4 space-y-3 hide-on-pintas">',
    _buildOrderTypeRadiosHTML(),
    '        <div class="space-y-1.5">',
    '          <span class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Keterangan</span>',
    `          <input type="hidden" id="pj-catatan" value="${escapeAttr(editKeterangan)}">`,
    `          <div id="pj-catatan-display" class="${String(editKeterangan || '').trim() ? 'text-sm font-semibold text-slate-800 leading-snug break-words whitespace-pre-wrap select-text' : 'text-xs font-medium italic text-slate-400 leading-snug'}">${String(editKeterangan || '').trim() ? escapeHtml(String(editKeterangan).trim()) : 'Belum ada keterangan'}</div>`,
    '        </div>',
    '      </div>',
    '    </div>',
    '    <!-- KOLOM KANAN: RINGKASAN, METODE BAYAR & AKSI -->',
    '    <div class="lg:col-span-5 xl:col-span-4 space-y-4 lg:sticky lg:top-20">',
    '      <div class="modern-card p-4 space-y-4">',
    '        <div class="space-y-1.5">',
    '          <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Metode Pembayaran</label>',
    metodeHtml,
    '        </div>',
    '        <div class="grid grid-cols-2 gap-3 hide-on-pintas">',
    '          <div>',
    '            <label for="pj-diskon" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">Diskon (Rp)</label>',
    `            <input type="text" inputmode="numeric" id="pj-diskon" value="${editDiskon > 0 ? maskNominal(editDiskon) : ''}" oninput="maskNominal(this); calcTotal()" placeholder="0" class="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-right font-mono outline-none focus:ring-2 focus:ring-red-400">`,
    '          </div>',
    '          <div>',
    '            <label for="pj-dp" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">DP / Dibayar (Rp)</label>',
    `            <input type="text" inputmode="numeric" id="pj-dp" value="${editDp > 0 ? maskNominal(editDp) : ''}" oninput="maskNominal(this); calcTotal()" placeholder="0" class="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-right font-mono outline-none focus:ring-2 focus:ring-emerald-500">`,
    '          </div>',
    '        </div>',
    '        <div class="rounded-2xl bg-slate-900 text-white p-4 space-y-1.5">',
    '          <div class="flex justify-between text-xs text-slate-400 hide-on-pintas">',
    '            <span>Subtotal</span>',
    '            <span id="pj-subtotal-display" class="font-mono font-semibold">Rp 0</span>',
    '          </div>',
    '          <div id="pj-diskon-row" class="hidden flex justify-between text-xs text-rose-300">',
    '            <span>Diskon</span>',
    '            <span id="pj-diskon-display" class="font-mono font-semibold">- Rp 0</span>',
    '          </div>',
    '          <div class="flex justify-between items-baseline pt-1 border-t border-slate-700/80">',
    '            <span class="text-xs font-bold uppercase tracking-wider text-slate-300">Total Akhir</span>',
    '            <span id="pj-total-display" class="text-2xl font-black font-mono tabular-nums text-emerald-400">Rp 0</span>',
    '          </div>',
    '          <div id="pj-sisa-row" class="hidden flex justify-between text-[11px] text-amber-300 pt-1">',
    '            <span>Sisa Piutang</span>',
    '            <span id="pj-sisa-display" class="font-mono font-bold">Rp 0</span>',
    '          </div>',
    '        </div>',
    '        <div id="kasir-action-bar" class="bg-white/95 backdrop-blur-sm flex gap-2">',
    '          <button type="button" onclick="salinEstimasiWA()" class="hide-on-pintas px-3.5 py-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 font-bold text-xs flex items-center justify-center gap-1.5 active:scale-95 transition-all shrink-0" title="Salin Estimasi WhatsApp">',
    '            <i data-lucide="message-square" class="w-4 h-4"></i>',
    '            <span class="hidden sm:inline lg:hidden xl:inline">Estimasi WA</span>',
    '          </button>',
    '          <button type="button" onclick="tampilkanKonfirmasi()" class="flex-1 py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-black text-sm shadow-lg shadow-blue-500/25 flex items-center justify-center gap-2 active:scale-95 transition-all">',
    '            <i data-lucide="check-circle" class="w-4 h-4"></i>',
    `            <span>${editMode ? 'Simpan Perubahan' : 'Proses & Simpan'}</span>`,
    '          </button>',
    '        </div>',
    '      </div>',
    '    </div>',
    '  </div>',
    '</div>'
  ].join('\n');

  renderCartRows();
  _updatePelangganTokoBadge();
  calcTotal();
  if (typeof refreshIcons === 'function') refreshIcons(container);
  if (typeof window.mountResiScanBar === 'function') window.mountResiScanBar();
}

function _updatePelangganTokoBadge() {
  const badge = document.getElementById('pj-pelanggan-badge');
  if (!badge) return;
  const isToko = Boolean(activePelangganObj && activePelangganObj.is_toko);
  badge.classList.toggle('hidden', !isToko);
  if (isToko && activePelangganObj.kode_toko) {
    badge.textContent = `Harga TOKO • ${activePelangganObj.kode_toko}`;
  }
}

// ============================================================================
// ITEM KERANJANG: addItem, renderCartRows, removeItem, adjustItemQty, onProductSelected
// ============================================================================
function renderCartRows() {
  const listEl = document.getElementById('kasir-items-container');
  if (!listEl) return;

  if (!Array.isArray(cartItems) || cartItems.length === 0) {
    listEl.innerHTML = '<div class="py-6 text-center text-xs text-slate-400">Belum ada barang. Klik "Tambah Item" untuk mulai.</div>';
    return;
  }

  listEl.innerHTML = cartItems.map((item, idx) => {
    const qty = Number(item.qty || 1);
    const harga = Number(item.harga || 0);
    const subtotal = Math.max(0, qty * harga);
    const hasSpecial = Boolean(item.special_rule || _matchSpecialSingleItem(item.nama_barang));
    const maxQtyAttr = item.max_qty ? ` max="${Number(item.max_qty)}"` : '';

    return [
      `<div class="kasir-item p-3 rounded-2xl bg-slate-50 border border-slate-200/90 space-y-2.5" data-row-index="${idx}">`,
      '  <div class="kasir-item-top flex items-start gap-2">',
      '    <div class="relative flex-1 min-w-0">',
      `      <input type="hidden" class="item-stok-id" value="${escapeAttr(item.stok_id ?? '')}">`,
      `      <input type="text" readonly onclick="openProductModal(${idx}, this.value)"`,
      `        value="${escapeAttr(item.nama_barang || '')}"`,
      '        placeholder="Tap untuk pilih barang / jasa..."',
      '        class="item-nama w-full px-3 py-2.5 pr-9 bg-white border border-slate-200 rounded-xl text-xs sm:text-sm font-bold uppercase text-slate-800 cursor-pointer outline-none focus:ring-2 focus:ring-blue-500">',
      `      <button type="button" onclick="openProductModal(${idx}, '')" class="absolute right-2 top-2 p-1 text-slate-400 hover:text-blue-600" title="Cari Barang">`,
      '        <i data-lucide="search" class="w-4 h-4"></i>',
      '      </button>',
      '    </div>',
      `    <button type="button" onclick="removeItem(${idx})" class="mt-1 p-2 rounded-xl text-slate-400 hover:text-red-600 hover:bg-red-50 transition-all shrink-0" title="Hapus Baris">`,
      '      <i data-lucide="trash-2" class="w-4 h-4"></i>',
      '    </button>',
      '  </div>',
      '  <div class="kasir-item-bottom grid grid-cols-12 gap-2 items-end">',
      '    <div class="qty-wrapper col-span-5 sm:col-span-4">',
      '      <label class="block text-[9px] font-bold uppercase text-slate-400 mb-1">Qty</label>',
      '      <div class="flex items-center bg-white border border-slate-200 rounded-xl overflow-hidden">',
      `        <button type="button" onclick="adjustItemQty(${idx}, -1)" class="w-8 h-9 flex items-center justify-center text-slate-600 hover:bg-slate-100 font-black">-</button>`,
      `        <input type="number" min="1"${maxQtyAttr} value="${qty}" oninput="syncItemFromDom(${idx})" class="qty-input w-full h-9 text-center text-xs sm:text-sm font-black outline-none">`,
      `        <button type="button" onclick="adjustItemQty(${idx}, 1)" class="w-8 h-9 flex items-center justify-center text-slate-600 hover:bg-slate-100 font-black">+</button>`,
      '      </div>',
      '    </div>',
      '    <div class="col-span-7 sm:col-span-4 hide-on-pintas">',
      '      <label class="block text-[9px] font-bold uppercase text-slate-400 mb-1">Harga Satuan</label>',
      `      <input type="text" inputmode="numeric" value="${harga > 0 ? maskNominal(harga) : ''}"`,
      `        data-stok-id="${escapeAttr(item.stok_id ?? '')}"`,
      `        data-harga-master="${escapeAttr(item.harga_master ?? harga)}"`,
      `        oninput="maskNominal(this); syncItemFromDom(${idx}); checkPriceChange(${idx}, this.value)"`,
      '        placeholder="0"',
      '        class="item-harga w-full h-9 px-3 bg-white border border-slate-200 rounded-xl text-xs sm:text-sm font-bold text-right font-mono outline-none focus:ring-2 focus:ring-blue-500">',
      '    </div>',
      '    <div class="col-span-12 sm:col-span-4 text-right hide-on-pintas">',
      '      <span class="block text-[9px] font-bold uppercase text-slate-400 mb-0.5">Subtotal</span>',
      `      <span class="item-subtotal block text-sm font-black font-mono tabular-nums text-slate-800">${formatRupiah(subtotal)}</span>`,
      '    </div>',
      '  </div>',
      hasSpecial ? '  <p class="text-[10px] font-bold text-indigo-600 flex items-center gap-1"><i data-lucide="info" class="w-3 h-3"></i> Item khusus (eksklusif / batas qty aktif)</p>' : '',
      '  <div class="price-change-slot"></div>',
      '</div>'
    ].join('\n');
  }).join('\n');

  if (typeof refreshIcons === 'function') refreshIcons(listEl);
}

function addItem(prefill = null, openModalImmediately = false) {
  if (!Array.isArray(cartItems)) cartItems = [];

  // Cek apakah di keranjang sudah ada item khusus eksklusif
  const existingExclusive = cartItems.find((it) => {
    const r = _matchSpecialSingleItem(it?.nama_barang);
    return r && r.eksklusif;
  });
  if (existingExclusive) {
    if (typeof toast === 'function') {
      toast('warning', `Item "${existingExclusive.nama_barang}" bersifat eksklusif dan tidak boleh digabung dengan item lain.`);
    }
    return false;
  }

  const newRow = {
    stok_id: prefill?.stok_id ?? null,
    nama_barang: String(prefill?.nama_barang || '').trim(),
    qty: Number(prefill?.qty || 1),
    harga: Number(prefill?.harga || 0),
    harga_master: Number(prefill?.harga_master ?? prefill?.harga ?? 0),
    kategori: String(prefill?.kategori || '').trim(),
    is_manual: Boolean(prefill?.is_manual),
    max_qty: prefill?.max_qty ?? null,
    special_rule: prefill?.special_rule ?? null
  };

  cartItems.push(newRow);
  const newIndex = cartItems.length - 1;
  renderCartRows();
  calcTotal();

  if (openModalImmediately && typeof openProductModal === 'function') {
    openProductModal(newIndex, '');
  }
  return newIndex;
}

function removeItem(rowIndex) {
  if (!Array.isArray(cartItems)) return;
  if (cartItems.length <= 1) {
    cartItems = [{
      stok_id: null,
      nama_barang: '',
      qty: 1,
      harga: 0,
      harga_master: 0,
      kategori: '',
      is_manual: false,
      max_qty: null,
      special_rule: null
    }];
  } else {
    cartItems.splice(rowIndex, 1);
  }
  renderCartRows();
  calcTotal();
}

function adjustItemQty(rowIndex, delta) {
  if (!Array.isArray(cartItems) || !cartItems[rowIndex]) return;
  const item = cartItems[rowIndex];
  const rule = item.special_rule || _matchSpecialSingleItem(item.nama_barang);
  const maxQty = rule?.max_qty || item.max_qty || 999999;

  const currentQty = Math.max(1, Number(item.qty || 1));
  let nextQty = currentQty + Number(delta || 0);
  if (nextQty < 1) nextQty = 1;
  if (nextQty > maxQty) {
    nextQty = maxQty;
    if (typeof toast === 'function') toast('warning', `Qty maksimal untuk item ini adalah ${maxQty}.`);
  }

  item.qty = nextQty;
  const rowEl = document.querySelector(`.kasir-item[data-row-index="${rowIndex}"]`);
  const qtyEl = rowEl?.querySelector('.qty-input');
  if (qtyEl) qtyEl.value = String(nextQty);
  const subEl = rowEl?.querySelector('.item-subtotal');
  if (subEl) subEl.textContent = formatRupiah(nextQty * Number(item.harga || 0));

  calcTotal();
}

function syncItemFromDom(rowIndex) {
  if (!Array.isArray(cartItems) || !cartItems[rowIndex]) return;
  const rowEl = document.querySelector(`.kasir-item[data-row-index="${rowIndex}"]`);
  if (!rowEl) return;

  const qtyEl = rowEl.querySelector('.qty-input');
  const hargaEl = rowEl.querySelector('.item-harga');
  const subEl = rowEl.querySelector('.item-subtotal');

  const item = cartItems[rowIndex];
  const rule = item.special_rule || _matchSpecialSingleItem(item.nama_barang);
  const maxQty = rule?.max_qty || item.max_qty || null;

  let qty = parseInt(qtyEl?.value || '1', 10);
  if (!Number.isFinite(qty) || qty < 1) qty = 1;
  if (maxQty && qty > maxQty) {
    qty = maxQty;
    if (qtyEl) qtyEl.value = String(maxQty);
    if (typeof toast === 'function') toast('warning', `Qty maksimal untuk item ini adalah ${maxQty}.`);
  }

  const harga = hargaEl ? unmask(hargaEl.value) : Number(item.harga || 0);
  item.qty = qty;
  item.harga = Math.max(0, harga);

  if (subEl) subEl.textContent = formatRupiah(item.qty * item.harga);
  calcTotal();
}

window.onProductSelected = function (payload, rowIndex) {
  if (!Array.isArray(cartItems)) cartItems = [];
  const rule = payload?.special_rule || _matchSpecialSingleItem(payload?.nama_barang);

  // Jika item khusus eksklusif dipilih, sisakan hanya baris ini dan terapkan aturan pelanggan
  if (rule && rule.eksklusif) {
    const exclusiveItem = {
      ...payload,
      qty: Math.min(Number(payload.qty || 1), Number(rule.max_qty || 1)),
      max_qty: Number(rule.max_qty || 1),
      special_rule: rule
    };
    const hadOthers = cartItems.some((it, i) => i !== rowIndex && String(it?.nama_barang || '').trim());
    cartItems = [exclusiveItem];
    if (hadOthers && typeof toast === 'function') {
      toast('info', `Item eksklusif dipilih: baris lain dibersihkan dan qty dibatasi maks ${exclusiveItem.max_qty}.`);
    }
    if (rule.kosongkan_pelanggan) {
      const pelInput = document.getElementById('pelanggan');
      if (pelInput) pelInput.value = rule.nilai_pelanggan;
      activePelangganObj = null;
      _updatePelangganTokoBadge();
    }
  } else {
    cartItems[rowIndex] = {
      ...(cartItems[rowIndex] || {}),
      ...payload,
      qty: Math.max(1, Number(cartItems[rowIndex]?.qty || payload.qty || 1))
    };
  }

  renderCartRows();
  calcTotal();
  if (typeof checkPriceChange === 'function') {
    checkPriceChange(rule && rule.eksklusif ? 0 : rowIndex);
  }
};

// ============================================================================
// COLLECT ITEMS & CALC TOTAL
// ============================================================================
function collectItems() {
  const result = [];
  const list = Array.isArray(cartItems) ? cartItems : [];

  list.forEach((item, idx) => {
    const rowEl = document.querySelector(`.kasir-item[data-row-index="${idx}"]`);
    const nama = String(rowEl?.querySelector('.item-nama')?.value ?? item?.nama_barang ?? '').trim().toUpperCase();
    const qtyRaw = rowEl?.querySelector('.qty-input')?.value ?? item?.qty ?? 0;
    const qty = Math.max(0, parseInt(qtyRaw, 10) || 0);
    const hargaEl = rowEl?.querySelector('.item-harga');
    const harga = hargaEl ? unmask(hargaEl.value) : Math.max(0, unmask(item?.harga ?? 0));
    const stokId = item?.stok_id ?? (rowEl?.querySelector('.item-stok-id')?.value || null);
    const hargaMaster = Number(item?.harga_master ?? hargaEl?.dataset?.hargaMaster ?? harga);
    const kategori = String(item?.kategori || '').trim().toUpperCase();

    if (!nama || qty <= 0) return;

    result.push({
      rowIndex: idx,
      stok_id: stokId === '' ? null : stokId,
      nama,
      nama_barang: nama,
      qty,
      harga,
      harga_master: Number.isFinite(hargaMaster) ? hargaMaster : harga,
      subtotal: qty * harga,
      kategori,
      is_manual: Boolean(item?.is_manual || !stokId)
    });
  });

  return result;
}

function calcTotal() {
  const items = collectItems();
  const subtotal = items.reduce((sum, it) => sum + Number(it.subtotal || 0), 0);

  const diskonEl = document.getElementById('pj-diskon');
  const dpEl = document.getElementById('pj-dp');

  const diskonRaw = diskonEl ? Math.max(0, unmask(diskonEl.value)) : 0;
  const diskon = Math.min(diskonRaw, subtotal);
  const total = Math.max(0, subtotal - diskon);

  const dpText = String(dpEl?.value || '').trim();
  const hasExplicitDp = dpText !== '';
  const dpNominal = hasExplicitDp ? Math.max(0, unmask(dpText)) : 0;
  const sisa = Math.max(0, total - dpNominal);

  const subDisp = document.getElementById('pj-subtotal-display');
  const disRow = document.getElementById('pj-diskon-row');
  const disDisp = document.getElementById('pj-diskon-display');
  const totDisp = document.getElementById('pj-total-display');
  const sisaRow = document.getElementById('pj-sisa-row');
  const sisaDisp = document.getElementById('pj-sisa-display');

  if (subDisp) subDisp.textContent = formatRupiah(subtotal);
  if (disRow && disDisp) {
    disRow.classList.toggle('hidden', diskon <= 0);
    disDisp.textContent = `- ${formatRupiah(diskon)}`;
  }
  if (totDisp) totDisp.textContent = formatRupiah(total);
  if (sisaRow && sisaDisp) {
    sisaRow.classList.toggle('hidden', sisa <= 0);
    sisaDisp.textContent = formatRupiah(sisa);
  }

  return {
    items,
    subtotal,
    diskon,
    total,
    hasExplicitDp,
    dp: dpNominal,
    sisa
  };
}

// ============================================================================
// SALIN ESTIMASI WHATSAPP (TEMPLATE DARI app_settings.estimasi_wa_config)
// ============================================================================
async function salinEstimasiWA() {
  const summary = calcTotal();
  if (!summary.items.length) {
    if (typeof toast === 'function') toast('warning', 'Tambahkan minimal 1 barang terlebih dahulu.');
    return false;
  }

  const cfg = (typeof getSetting === 'function') ? (getSetting('estimasi_wa_config', {}) || {}) : {};
  const shop = _getCurrentShopObj();
  const header = String(cfg.header || '*Rincian Pesanan:*');
  const labelTotal = String(cfg.label_total || 'TOTAL ESTIMASI');
  const labelMinDp = String(cfg.label_min_dp || 'Minimal DP');
  const labelNormal = String(cfg.label_normal || '');
  const labelPromo = String(cfg.label_promo || '');

  const pelRaw = String(document.getElementById('pelanggan')?.value || '').trim();
  const lines = [];

  if (shop && shop.label_tampil) {
    lines.push(`*${shop.label_tampil.toUpperCase()}*`);
  }
  if (pelRaw && pelRaw !== '-') {
    lines.push(`Pelanggan: *${pelRaw.toUpperCase()}*`);
  }
  lines.push('');
  lines.push(header);

  summary.items.forEach((it, idx) => {
    const tag = (it.harga_master > 0 && it.harga < it.harga_master) ? labelPromo : labelNormal;
    lines.push(`${idx + 1}. ${it.nama} (${it.qty} x ${formatRupiah(it.harga)})${tag} = *${formatRupiah(it.subtotal)}*`);
  });

  lines.push('');
  if (summary.diskon > 0) {
    lines.push(`Subtotal: ${formatRupiah(summary.subtotal)}`);
    lines.push(`Diskon: -${formatRupiah(summary.diskon)}`);
  }
  lines.push(`*${labelTotal}: ${formatRupiah(summary.total)}*`);

  if (summary.hasExplicitDp && summary.dp > 0 && summary.dp < summary.total) {
    lines.push(`${labelMinDp}: *${formatRupiah(summary.dp)}*`);
    lines.push(`Sisa Pelunasan: ${formatRupiah(summary.sisa)}`);
  } else if (cfg.min_dp_percent && Number(cfg.min_dp_percent) > 0) {
    const pct = Number(cfg.min_dp_percent) / 100;
    const roundStep = Number(cfg.min_dp_round_up || 1);
    const minDp = Math.ceil((summary.total * pct) / roundStep) * roundStep;
    lines.push(`${labelMinDp}: *${formatRupiah(minDp)}*`);
  }

  const text = lines.join('\n');
  if (typeof clipboard === 'function') {
    await clipboard(text, 'Estimasi pesanan disalin untuk WhatsApp!');
  }
  return text;
}

// === [END_PART_5A] ===

// === [START_PART_5B] ===
// ============================================================================
// Bagian 2: Konfirmasi, runScript (RPC process_transaction), updateHargaTokoBackground,
//           savePenjualan, Pembelian, Operasional & Refund (1 versi saveOperasional),
//           resetFormTransaksi, dan newTrxSameCustomer.
// ============================================================================

// ============================================================================
// KONFIRMASI SIMPAN PENJUALAN (#modal-konfirmasi)
// ============================================================================
function _validatePenjualanForm() {
  const summary = calcTotal();
  if (!summary.items.length) {
    if (typeof toast === 'function') toast('warning', 'Tambahkan minimal 1 barang dengan nama dan qty valid.');
    return null;
  }

  // Validasi item khusus eksklusif & max_qty
  for (const it of summary.items) {
    const rule = _matchSpecialSingleItem(it.nama);
    if (rule) {
      if (rule.eksklusif && summary.items.length > 1) {
        if (typeof toast === 'function') {
          toast('warning', `Item "${it.nama}" harus disimpan sendiri tanpa digabung barang lain.`);
        }
        return null;
      }
      if (rule.max_qty && it.qty > rule.max_qty) {
        if (typeof toast === 'function') {
          toast('warning', `Qty maksimal untuk "${it.nama}" adalah ${rule.max_qty}.`);
        }
        return null;
      }
    }
  }

  _syncPjOrderRefLock();
  const isEditNow = (typeof editMode !== 'undefined' && Boolean(editMode));
  const refCheck = _isShopeeOrRefRequired('pj-metode', 'pj-metode-ref-input');
  const isOrderRef = _isPjOrderRefMethod(refCheck.meta);
  const refInput = document.getElementById('pj-metode-ref-input');
  if (isOrderRef) {
    const allowedCodes = _pjGetAllowedAutoOrderCodes();
    if (!isEditNow) {
      refCheck.refValue = allowedCodes[0] || '';
      if (refInput) refInput.value = refCheck.refValue;
    }
    refCheck.ok = true;
  }
  if (!refCheck.ok) {
    if (typeof toast === 'function') {
      toast('warning', `${refCheck.meta.labelRef} wajib diisi untuk metode ${refCheck.meta.rawValue}.`);
    }
    if (refInput) refInput.focus();
    return null;
  }
  if (!isEditNow) {
    if (isOrderRef && refCheck.refValue) {
      const allowedCodes = _pjGetAllowedAutoOrderCodes();
      if (!allowedCodes.includes(refCheck.refValue.toUpperCase())) {
        if (refInput) refInput.value = allowedCodes[0] || '';
        if (typeof toast === 'function') {
          toast('warning', 'Nomor pesanan hanya boleh terisi otomatis dari Scan Resi atau Daftar Resi Pending.');
        }
        return null;
      }
    } else if (!isOrderRef && refCheck.refValue && _pjHasManualOrderText(refCheck.refValue)) {
      if (typeof toast === 'function') {
        toast('warning', 'Nomor pesanan/resi tidak boleh diketik manual di kolom referensi.');
      }
      if (refInput) refInput.focus();
      return null;
    }
    const catatanEl = document.getElementById('pj-catatan');
    if (catatanEl && _pjHasManualOrderText(catatanEl.value)) {
      if (typeof toast === 'function') {
        toast('warning', 'Nomor pesanan/resi hanya boleh masuk otomatis dari Scan Resi atau Daftar Resi Pending (bukan diketik di Keterangan).');
      }
      if (catatanEl.type !== 'hidden' && typeof catatanEl.focus === 'function') catatanEl.focus();
      return null;
    }
  }

  const zeroPriceItems = summary.items.filter((it) => Number(it.harga || 0) <= 0);
  if (zeroPriceItems.length > 0 && typeof toast === 'function') {
    toast('warning', 'Ada item dengan harga Rp 0. Periksa kembali sebelum menyimpan.');
    return null;
  }

  return {
    ...summary,
    metodeMeta: refCheck.meta,
    refValue: refCheck.refValue,
    jenisOrderan: _getSelectedOrderType()
  };
}

function _syncPjCatatanDisplay(rawVal) {
  const hiddenEl = document.getElementById('pj-catatan');
  const val = (rawVal === undefined)
    ? String(hiddenEl?.value || '').trim()
    : String(rawVal || '').trim();
  if (hiddenEl && rawVal !== undefined && hiddenEl.value !== val) {
    hiddenEl.value = val;
  }
  const dispEl = document.getElementById('pj-catatan-display');
  if (dispEl) {
    if (val) {
      dispEl.textContent = val;
      dispEl.className = 'text-sm font-semibold text-slate-800 leading-snug break-words whitespace-pre-wrap select-text';
    } else {
      dispEl.textContent = 'Belum ada keterangan';
      dispEl.className = 'text-xs font-medium italic text-slate-400 leading-snug';
    }
  }
}
if (typeof window !== 'undefined') window._syncPjCatatanDisplay = _syncPjCatatanDisplay;

function tampilkanKonfirmasi() {
  const validated = _validatePenjualanForm();
  if (!validated) return false;

  const modal = document.getElementById('modal-konfirmasi');
  const listEl = document.getElementById('rincian-barang-container');
  if (!modal || !listEl) return savePenjualan();

  listEl.innerHTML = validated.items.map((it) => [
    '<div class="flex items-start justify-between gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200/80">',
    '  <div class="min-w-0">',
    `    <p class="text-xs font-bold text-slate-800 uppercase leading-snug">${escapeHtml(it.nama)}</p>`,
    `    <p class="text-[11px] text-slate-500 mt-0.5">${it.qty} x ${formatRupiah(it.harga)}</p>`,
    '  </div>',
    `  <span class="text-xs font-black font-mono text-slate-800 shrink-0">${formatRupiah(it.subtotal)}</span>`,
    '</div>'
  ].join('\n')).join('\n');

  const rowJenisEl = document.getElementById('row-konfirmasi-jenis');
  const jenisEl = document.getElementById('konfirmasi-jenis');
  const metodeEl = document.getElementById('konfirmasi-metode');
  const subEl = document.getElementById('konfirmasi-subtotal');
  const rowDiskonEl = document.getElementById('row-konfirmasi-diskon');
  const diskonEl = document.getElementById('konfirmasi-diskon');
  const dpEl = document.getElementById('konfirmasi-dp');
  const totalEl = document.getElementById('konfirmasi-total');

  const showJenisOrderan = _isTampilJenisOrderan();
  if (rowJenisEl) rowJenisEl.classList.toggle('hidden', !showJenisOrderan);
  if (jenisEl) jenisEl.textContent = showJenisOrderan ? (validated.jenisOrderan || '-') : '';
  if (metodeEl) {
    metodeEl.textContent = validated.refValue
      ? `${validated.metodeMeta.metodeDb} (${validated.refValue})`
      : validated.metodeMeta.metodeDb;
  }
  if (subEl) subEl.textContent = formatRupiah(validated.subtotal);
  if (rowDiskonEl && diskonEl) {
    rowDiskonEl.classList.toggle('hidden', validated.diskon <= 0);
    diskonEl.textContent = `- ${formatRupiah(validated.diskon)}`;
  }
  if (dpEl) {
    dpEl.textContent = validated.dp >= validated.total && validated.total > 0
      ? `${formatRupiah(validated.dp)} (Lunas)`
      : `${formatRupiah(validated.dp)}${validated.sisa > 0 ? ' (Piutang: ' + formatRupiah(validated.sisa) + ')' : ''}`;
  }
  if (totalEl) totalEl.textContent = formatRupiah(validated.total);

  modal.classList.remove('hidden');
  modal.style.display = 'flex';
  activeModal = 'modal-konfirmasi';
  if (typeof refreshIcons === 'function') refreshIcons(modal);
  return true;
}

function tutupKonfirmasi() {
  const modal = document.getElementById('modal-konfirmasi');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.style.display = 'none';
  if (activeModal === 'modal-konfirmasi') activeModal = null;
}

// ============================================================================
// RUN SCRIPT -> SUPABASE RPC process_transaction (ATOMIK)
// ============================================================================
async function runScript(payload) {
  if (!supabaseClient) {
    throw new Error('Koneksi Supabase tidak tersedia (perangkat sedang offline).');
  }

  let res = await supabaseClient.rpc('process_transaction', { payload });

  // Kompatibilitas bila nama parameter SQL di server adalah p_payload
  if (
    res.error &&
    (String(res.error.code || '').toUpperCase() === 'PGRST202' ||
      /could not find the function.*process_transaction/i.test(String(res.error.message || '')))
  ) {
    res = await supabaseClient.rpc('process_transaction', { p_payload: payload });
  }

  if (res.error) {
    throw new Error(res.error.message || 'Gagal memproses transaksi di database.');
  }

  const data = res.data;
  if (data && typeof data === 'object' && data.success === false) {
    throw new Error(data.message || data.error || 'Transaksi ditolak oleh server.');
  }

  // Picu event sinkronisasi & pembaruan saldo global secara non-blocking
  window.dispatchEvent(new CustomEvent('transactionSaved', { detail: { payload, response: data } }));
  if (typeof window.fetchBalances === 'function') {
    window.fetchBalances({ silent: true }).catch(() => {});
  }
  if (typeof fetchMasterStock === 'function') {
    fetchMasterStock({ silent: true }).catch(() => {});
  }

  return data;
}

// ============================================================================
// UPDATE HARGA KHUSUS TOKO DI BACKGROUND (JSONB stok.harga_toko)
// ============================================================================
async function updateHargaTokoBackground(items, pelangganObj = null) {
  const cust = pelangganObj || activePelangganObj;
  if (!supabaseClient || !cust || !cust.is_toko || !cust.kode_toko) return;
  if (!Array.isArray(items) || !items.length) return;

  const kodeToko = String(cust.kode_toko).trim().toLowerCase();
  const candidates = items.filter((it) => {
    if (!it || !it.stok_id || it.is_manual) return false;
    const stock = (typeof getStockById === 'function') ? getStockById(it.stok_id) : null;
    if (!stock) return false;
    const prevPrice = (typeof getHargaBerlaku === 'function')
      ? getHargaBerlaku(stock, cust)
      : Number(stock.harga_jual_umum || 0);
    return Number(it.harga || 0) > 0 && Number(it.harga) !== prevPrice;
  });

  if (!candidates.length) return;

  for (const cand of candidates) {
    try {
      const stock = getStockById(cand.stok_id);
      if (!stock) continue;
      const currentMap = (typeof parseHargaTokoMap === 'function')
        ? parseHargaTokoMap(stock.harga_toko)
        : { ...(stock.harga_toko || {}) };
      const nextMap = { ...currentMap, [kodeToko]: Math.round(Number(cand.harga)) };

      const { data, error } = await supabaseClient
        .from('stok')
        .update({ harga_toko: nextMap })
        .eq('id', stock.id)
        .select()
        .single();

      if (!error && data) {
        productMaster = productMaster.map((p) => (String(p.id) === String(data.id) ? data : p));
        allProducts = productMaster;
      }
    } catch (err) {
      console.warn('[transaksi-form] updateHargaTokoBackground gagal:', err);
    }
  }
}

// ============================================================================
// SAVE PENJUALAN (MEMBACA SELURUH FLAG & CONFIG DARI DATABASE)
// ============================================================================
function _showFloatingNewTrxButton(customerName) {
  const wrap = document.getElementById('floating-new-trx');
  const label = document.getElementById('floating-customer-name');
  if (!wrap || !customerName || customerName === '-') return;
  if (label) label.textContent = customerName;
  wrap.classList.remove('hidden');
}

function _hideFloatingNewTrxButton() {
  const wrap = document.getElementById('floating-new-trx');
  if (wrap) wrap.classList.add('hidden');
}

async function savePenjualan() {
  if (isSubmitting) return false;
  const validated = _validatePenjualanForm();
  if (!validated) return false;

  tutupKonfirmasi();

  const shop = _getCurrentShopObj();
  const kat = _getKategoriSistem();
  const orderTypes = (typeof getOrderTypes === 'function') ? getOrderTypes() : [];

  // Periksa aturan special_single_items untuk mengosongkan pelanggan bila diset di DB
  const specialHit = validated.items
    .map((it) => _matchSpecialSingleItem(it.nama))
    .find(Boolean);

  const rawPelanggan = (specialHit && specialHit.kosongkan_pelanggan)
    ? specialHit.nilai_pelanggan
    : String(document.getElementById('pelanggan')?.value || '').trim();

  const formattedPelanggan = _formatPelangganForSave(rawPelanggan, shop);
  const catatanTambahan = String(document.getElementById('pj-catatan')?.value || '').trim();

  // Pastikan jenis_orderan hanya disematkan bila aktif di toko & cocok dengan master jenis_orderan
  let jenisOrderan = '';
  if (_isTampilJenisOrderan(shop) && orderTypes.length > 0) {
    const validKodes = orderTypes.map((o) => o.kode);
    const chosen = String(validated.jenisOrderan || '').toUpperCase();
    jenisOrderan = validKodes.includes(chosen) ? chosen : _getDefaultOrderTypeKode();
  }

  const refText = validated.refValue ? ` [${validated.refValue}]` : '';
  const ketItems = validated.items.map((it) => `${it.nama} (${it.qty})`).join(', ');
  const ketPrefix = jenisOrderan ? `[${jenisOrderan}] ` : '';
  let keterangan = `${ketPrefix}${ketItems}${refText}${catatanTambahan ? ' - ' + catatanTambahan : ''}`;
  if (
    typeof window !== 'undefined' &&
    window._activePendingResi &&
    typeof window._ubDetectShippingType === 'function' &&
    typeof window._ubPrependShippingToKeterangan === 'function' &&
    !/\b(INSTANT\s*\/\s*SAMEDAY|REGULER\s*\/\s*HEMAT\s*\/\s*KARGO)\b/i.test(keterangan)
  ) {
    const _ar = window._activePendingResi;
    const _shipInput = Object.assign(
      {},
      (_ar.raw_payload && typeof _ar.raw_payload === 'object') ? _ar.raw_payload : {},
      _ar,
      { keterangan: `${_ar.keterangan || ''} ${catatanTambahan || ''}`.trim() }
    );
    const _shipType = window._ubDetectShippingType(_shipInput);
    if (_shipType) {
      keterangan = window._ubPrependShippingToKeterangan(keterangan, _shipType);
    }
  }

  const payload = {
    type: kat.penjualan,
    oldId: (editMode && activeEditId) ? activeEditId : null,
    id: (editMode && activeEditId) ? activeEditId : undefined,
    waktu_klien: (editMode && activeEditTrx && activeEditTrx.waktu) ? activeEditTrx.waktu : getWaktuKlien(),
    pelanggan: formattedPelanggan,
    subjek: formattedPelanggan,
    metode: validated.metodeMeta.metodeDb,
    referensi: validated.refValue || null,
    jenis_orderan: jenisOrderan || null,
    kategori: kat.penjualan,
    keterangan,
    subtotal: validated.subtotal,
    diskon: validated.diskon,
    total: validated.total,
    dp: validated.dp,
    sisa: validated.sisa,
    toko_kode: shop?.kode || null,
    toko_nama: shop?.nama || currentShop || null,
    items: validated.items.map((it) => ({
      stok_id: it.stok_id,
      nama: it.nama,
      qty: it.qty,
      harga: it.harga,
      subtotal: it.subtotal,
      kategori: it.kategori || jenisOrderan || kat.penjualan
    }))
  };

  isSubmitting = true;
  if (typeof showLoading === 'function') showLoading('Menyimpan penjualan...');
  try {
    const response = await runScript(payload);
    const _extractSavedTrxId = (r) => {
      if (typeof r === 'string' || typeof r === 'number') {
        const s = String(r).trim();
        return s || null;
      }
      if (r && typeof r === 'object') {
        const c = r.id ?? r.trx_id ?? r.transaksi_id ?? r.id_transaksi
          ?? r.data?.id ?? r.data?.trx_id ?? r.data?.transaksi_id ?? r.data?.id_transaksi
          ?? r.result?.id ?? r.result?.trx_id ?? r.result?.transaksi_id ?? null;
        if (c !== null && c !== undefined && String(c).trim() !== '') return String(c).trim();
      }
      return null;
    };
    const savedId = _extractSavedTrxId(response) || activeEditId || null;
    const isLinkedResi = Boolean(
      !editMode &&
      window._activePendingResi &&
      !window._activePendingResi.is_manual &&
      window._activePendingResi.id
    );

    lastSavedTrxId = savedId;
    lastSavedCustomer = (formattedPelanggan && formattedPelanggan !== '-') ? rawPelanggan.toUpperCase() : '';
    const savedCustObj = activePelangganObj;

    // Sinkronisasi harga khusus pelanggan TOKO di background (lewati jika berasal dari snapshot resi)
    if (savedCustObj && savedCustObj.is_toko && !isLinkedResi) {
      updateHargaTokoBackground(validated.items, savedCustObj).catch(() => {});
    }

    if (isLinkedResi && typeof window.confirmLinkedPendingResi === 'function') {
      if (savedId) {
        await window.confirmLinkedPendingResi(savedId);
        if (typeof window.fetchTransactions === 'function') {
          window.fetchTransactions({ force: true, showLoading: false }).catch(() => {});
        }
      } else {
        console.warn('[transaksi-form] savedId kosong dari process_transaction:', response);
        if (typeof toast === 'function') {
          toast('warning', 'Transaksi tersimpan tanpa ID; cek dan kunci resi pending secara manual.', 5000);
        }
        if (typeof window.refreshResiPendingList === 'function') {
          window.refreshResiPendingList().catch(() => {});
        }
      }
    } else if (typeof window.refreshResiPendingList === 'function') {
      window.refreshResiPendingList().catch(() => {});
    }

    const wasEditMode = Boolean(editMode);
    if (typeof toast === 'function') {
      toast('success', wasEditMode ? 'Perubahan transaksi disimpan!' : 'Transaksi penjualan berhasil disimpan!');
    }

    await resetFormTransaksi({ cancelEdit: true, keepFloatingCustomer: !wasEditMode && Boolean(lastSavedCustomer) });
    if (!wasEditMode && lastSavedCustomer) {
      _showFloatingNewTrxButton(lastSavedCustomer);
    }
    if (wasEditMode) {
      if (typeof window.fetchBalances === 'function') window.fetchBalances({ silent: true }).catch(() => {});
      if (typeof window.fetchTransactions === 'function') window.fetchTransactions({ force: true, showLoading: false }).catch(() => {});
      if (typeof window.changeTab === 'function') window.changeTab('riwayat');
    }

    return response;
  } catch (err) {
    console.error('[transaksi-form] savePenjualan error:', err);
    if (window.Swal) {
      await window.Swal.fire({ icon: 'error', title: 'Gagal Menyimpan', text: err.message, confirmButtonColor: '#2563eb' });
    } else if (typeof toast === 'function') {
      toast('error', err.message, 4000);
    }
    return false;
  } finally {
    isSubmitting = false;
    if (typeof hideLoading === 'function') hideLoading();
  }
}

// ============================================================================
// FORM & SIMPAN PEMBELIAN (STOK / ALAT)
// ============================================================================
function renderFormPembelian() {
  const container = document.getElementById('menu-container');
  if (!container) return;

  const shop = _getCurrentShopObj();
  const kat = _getKategoriSistem();
  if (!_pembelianItems.length) {
    _pembelianItems = [{ stok_id: null, nama_barang: '', qty: 1, harga_beli: 0, kategori: kat.default_kategori_pembelian }];
  }

  const editPbDibayar = (editMode && activeEditTrx) ? Math.max(0, Number(activeEditTrx.keluar || 0)) : 0;
  let editPbKat = String(kat.default_kategori_pembelian || 'PEMBELIAN').toUpperCase();
  if (editMode && activeEditTrx) {
    const _pbKetMatch = String(activeEditTrx.keterangan || '').match(/^\s*\[([^\]]+)\]/);
    const _pbItemKat = (_pembelianItems[0] && _pembelianItems[0].kategori) ? String(_pembelianItems[0].kategori).trim().toUpperCase() : '';
    const _pbCandidate = String((_pbKetMatch && _pbKetMatch[1]) || _pbItemKat || '').trim().toUpperCase();
    const _pbAllowed = ['STOK', 'ALAT', String(kat.pembelian || 'PEMBELIAN').toUpperCase()];
    if (_pbAllowed.includes(_pbCandidate)) editPbKat = _pbCandidate;
  }
  const _pbDefaultMetode = (editMode && activeEditTrx && activeEditTrx.metode)
    ? String(activeEditTrx.metode).trim()
    : (shop?.default_cash_metode || '');

  const metodeHtml = (typeof generatePaymentMethodHTML === 'function')
    ? generatePaymentMethodHTML({
        name: 'pb-metode',
        idPrefix: 'pb-metode',
        selected: _pbDefaultMetode,
        includeBendahara: true,
        includeShopee: false,
        refWrapperId: 'pb-metode-ref-wrapper',
        refLabelId: 'pb-metode-ref-label',
        refInputId: 'pb-metode-ref-input'
      })
    : '';

  const editBanner = (editMode && activeEditId)
    ? `<div class="flex items-center justify-between gap-2 p-3 rounded-2xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-bold"><span>Mode Edit Pembelian: <span class="font-mono">${escapeHtml(activeEditId)}</span></span><button type="button" onclick="cancelEditToRiwayat()" class="px-3 py-1 rounded-xl bg-white border border-amber-300">Batal Edit</button></div>`
    : '';

  container.innerHTML = [
    '<div class="space-y-4">',
    editBanner,
    '  <div class="modern-card p-4 sm:p-5 flex items-center justify-between gap-3">',
    '    <div>',
    `      <h2 class="text-base sm:text-lg font-black text-slate-800 flex items-center gap-2"><i data-lucide="truck" class="w-5 h-5 text-indigo-600"></i><span>${editMode ? 'Edit Pembelian' : 'Pembelian Stok / Alat'}</span></h2>`,
    '      <p class="text-xs text-slate-500 mt-0.5">Menambah stok barang atau belanja kebutuhan produksi</p>',
    '    </div>',
    '    <button type="button" onclick="resetFormTransaksi({ confirm: true })" class="p-2 rounded-xl bg-slate-100 hover:bg-red-50 text-slate-500 hover:text-red-600 border border-slate-200"><i data-lucide="rotate-ccw" class="w-4 h-4"></i></button>',
    '  </div>',
    '  <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">',
    '    <div class="lg:col-span-7 xl:col-span-8 space-y-4">',
    '      <div class="modern-card p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">',
    '        <div>',
    '          <label for="pb-supplier" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">Supplier / Toko</label>',
    `          <input type="text" id="pb-supplier" value="${escapeAttr(editMode && activeEditTrx ? (activeEditTrx.subjek || '') : '')}" placeholder="Nama supplier..." class="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold uppercase outline-none focus:ring-2 focus:ring-indigo-500">`,
    '        </div>',
    '        <div>',
    '          <label for="pb-kategori" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">Jenis Pembelian</label>',
    '          <select id="pb-kategori" class="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold outline-none focus:ring-2 focus:ring-indigo-500">',
    `            <option value="STOK"${editPbKat === 'STOK' ? ' selected' : ''}>STOK (Tambah Qty Barang)</option>`,
    `            <option value="ALAT"${editPbKat === 'ALAT' ? ' selected' : ''}>ALAT / PERLENGKAPAN</option>`,
    `            <option value="${escapeAttr(kat.pembelian)}"${editPbKat === String(kat.pembelian || '').toUpperCase() ? ' selected' : ''}>${escapeHtml(kat.pembelian)}</option>`,
    '          </select>',
    '        </div>',
    '      </div>',
    '      <div class="modern-card p-4 space-y-3">',
    '        <div class="flex items-center justify-between">',
    '          <h3 class="text-xs font-extrabold uppercase tracking-wider text-slate-500">Daftar Item Pembelian</h3>',
    '          <button type="button" onclick="addPembelianItem()" class="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold flex items-center gap-1"><i data-lucide="plus" class="w-3.5 h-3.5"></i> Tambah</button>',
    '        </div>',
    '        <div id="pembelian-items-container" class="space-y-2.5"></div>',
    '      </div>',
    '    </div>',
    '    <div class="lg:col-span-5 xl:col-span-4 lg:sticky lg:top-20">',
    '      <div class="modern-card p-4 space-y-4">',
    '        <div class="space-y-1.5">',
    '          <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Sumber Dana Pembayaran</label>',
    metodeHtml,
    '        </div>',
    '        <div>',
    '          <label for="pb-dibayar" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">Dibayar Sekarang (Kosong = 0)</label>',
    `          <input type="text" inputmode="numeric" id="pb-dibayar" value="${editPbDibayar > 0 ? maskNominal(editPbDibayar) : ''}" oninput="maskNominal(this); calcPembelianTotal()" placeholder="0" class="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-right font-mono outline-none focus:ring-2 focus:ring-indigo-500">`,
    '        </div>',
    '        <div class="rounded-2xl bg-slate-900 text-white p-4 space-y-1.5">',
    '          <div class="flex justify-between items-baseline">',
    '            <span class="text-xs font-bold uppercase text-slate-300">Total Pembelian</span>',
    '            <span id="pb-total-display" class="text-2xl font-black font-mono text-indigo-300">Rp 0</span>',
    '          </div>',
    '          <div id="pb-utang-row" class="hidden flex justify-between text-[11px] text-amber-300">',
    '            <span>Sisa Utang</span>',
    '            <span id="pb-utang-display" class="font-mono font-bold">Rp 0</span>',
    '          </div>',
    '        </div>',
    '        <button type="button" onclick="savePembelian()" class="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-sm shadow-lg shadow-indigo-500/25 flex items-center justify-center gap-2 active:scale-95 transition-all">',
    '          <i data-lucide="save" class="w-4 h-4"></i>',
    `          <span>${editMode ? 'Simpan Perubahan' : 'Simpan Pembelian'}</span>`,
    '        </button>',
    '      </div>',
    '    </div>',
    '  </div>',
    '</div>'
  ].join('\n');

  renderPembelianRows();
  calcPembelianTotal();
  if (typeof refreshIcons === 'function') refreshIcons(container);
}

function renderPembelianRows() {
  const el = document.getElementById('pembelian-items-container');
  if (!el) return;

  el.innerHTML = _pembelianItems.map((it, idx) => [
    `<div class="pb-item p-3 rounded-2xl bg-slate-50 border border-slate-200/90 space-y-2" data-pb-index="${idx}">`,
    '  <div class="flex gap-2 items-center">',
    `    <input type="text" value="${escapeAttr(it.nama_barang || '')}" oninput="_pembelianItems[${idx}].nama_barang = this.value.toUpperCase()" placeholder="Nama barang / bahan..." class="flex-1 px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs sm:text-sm font-bold uppercase outline-none focus:ring-2 focus:ring-indigo-400">`,
    `    <button type="button" onclick="openProductModal(${idx}, _pembelianItems[${idx}].nama_barang, (p) => { _pembelianItems[${idx}].stok_id = p.stok_id; _pembelianItems[${idx}].nama_barang = p.nama_barang; _pembelianItems[${idx}].harga_beli = Number(p.harga_beli_terbaru || 0); renderPembelianRows(); calcPembelianTotal(); })" class="p-2 rounded-xl bg-white border border-slate-200 text-slate-500 hover:text-indigo-600" title="Pilih dari Stok"><i data-lucide="search" class="w-4 h-4"></i></button>`,
    `    <button type="button" onclick="removePembelianItem(${idx})" class="p-2 rounded-xl text-slate-400 hover:text-red-600 hover:bg-red-50"><i data-lucide="trash-2" class="w-4 h-4"></i></button>`,
    '  </div>',
    '  <div class="grid grid-cols-12 gap-2 items-center">',
    '    <div class="col-span-4">',
    `      <input type="number" min="1" value="${Number(it.qty || 1)}" oninput="_pembelianItems[${idx}].qty = Math.max(1, parseInt(this.value || '1', 10)); calcPembelianTotal()" class="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-bold text-center outline-none">`,
    '    </div>',
    '    <div class="col-span-5">',
    `      <input type="text" inputmode="numeric" value="${it.harga_beli > 0 ? maskNominal(it.harga_beli) : ''}" oninput="maskNominal(this); _pembelianItems[${idx}].harga_beli = unmask(this.value); calcPembelianTotal()" placeholder="Harga beli" class="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-bold text-right font-mono outline-none">`,
    '    </div>',
    '    <div class="col-span-3 text-right">',
    `      <span id="pb-sub-${idx}" class="text-xs font-black font-mono text-slate-700">${formatRupiah(Number(it.qty || 1) * Number(it.harga_beli || 0), false)}</span>`,
    '    </div>',
    '  </div>',
    '</div>'
  ].join('\n')).join('\n');

  if (typeof refreshIcons === 'function') refreshIcons(el);
}

function addPembelianItem() {
  const kat = _getKategoriSistem();
  _pembelianItems.push({ stok_id: null, nama_barang: '', qty: 1, harga_beli: 0, kategori: kat.default_kategori_pembelian });
  renderPembelianRows();
  calcPembelianTotal();
}

function removePembelianItem(idx) {
  if (_pembelianItems.length <= 1) {
    const kat = _getKategoriSistem();
    _pembelianItems = [{ stok_id: null, nama_barang: '', qty: 1, harga_beli: 0, kategori: kat.default_kategori_pembelian }];
  } else {
    _pembelianItems.splice(idx, 1);
  }
  renderPembelianRows();
  calcPembelianTotal();
}

function calcPembelianTotal() {
  let total = 0;
  _pembelianItems.forEach((it, idx) => {
    const sub = Math.max(0, Number(it.qty || 0) * Number(it.harga_beli || 0));
    total += sub;
    const subEl = document.getElementById(`pb-sub-${idx}`);
    if (subEl) subEl.textContent = formatRupiah(sub, false);
  });

  const bayarStr = String(document.getElementById('pb-dibayar')?.value || '').trim();
  const hasExplicit = bayarStr !== '';
  const dibayar = hasExplicit ? Math.max(0, unmask(bayarStr)) : 0;
  const utang = Math.max(0, total - dibayar);

  const totEl = document.getElementById('pb-total-display');
  const utangRow = document.getElementById('pb-utang-row');
  const utangEl = document.getElementById('pb-utang-display');

  if (totEl) totEl.textContent = formatRupiah(total);
  if (utangRow && utangEl) {
    utangRow.classList.toggle('hidden', !(hasExplicit && utang > 0));
    utangEl.textContent = formatRupiah(utang);
  }
  return { total, dibayar, utang, hasExplicit };
}

async function savePembelian() {
  if (isSubmitting) return false;
  const kat = _getKategoriSistem();
  const shop = _getCurrentShopObj();

  const validItems = _pembelianItems
    .map((it) => ({
      stok_id: it.stok_id || null,
      nama: String(it.nama_barang || '').trim().toUpperCase(),
      qty: Math.max(0, parseInt(it.qty || 0, 10)),
      harga: Math.max(0, Number(it.harga_beli || 0))
    }))
    .filter((it) => it.nama && it.qty > 0);

  if (!validItems.length) {
    if (typeof toast === 'function') toast('warning', 'Isi minimal 1 item pembelian.');
    return false;
  }

  const calc = calcPembelianTotal();
  if (calc.total <= 0) {
    if (typeof toast === 'function') toast('warning', 'Total pembelian harus lebih dari Rp 0.');
    return false;
  }

  const supplier = String(document.getElementById('pb-supplier')?.value || '').trim().toUpperCase() || 'SUPPLIER';
  const kategoriBeli = String(document.getElementById('pb-kategori')?.value || kat.default_kategori_pembelian).toUpperCase();
  const metodeMeta = _getActivePaymentMeta('pb-metode');

  const payload = {
    type: kat.pembelian,
    oldId: (editMode && activeEditId) ? activeEditId : null,
    id: (editMode && activeEditId) ? activeEditId : undefined,
    waktu_klien: (editMode && activeEditTrx && activeEditTrx.waktu) ? activeEditTrx.waktu : getWaktuKlien(),
    supplier,
    subjek: supplier,
    kategori: kategoriBeli,
    metode: metodeMeta.metodeDb,
    total: calc.total,
    dibayar: calc.dibayar,
    dp: calc.dibayar,
    sisa: calc.utang,
    keterangan: `[${kategoriBeli}] ${validItems.map((it) => `${it.nama} (${it.qty})`).join(', ')}`,
    toko_kode: shop?.kode || null,
    toko_nama: shop?.nama || currentShop || null,
    items: validItems.map((it) => ({
      stok_id: it.stok_id,
      nama: it.nama,
      qty: it.qty,
      harga: it.harga,
      subtotal: it.qty * it.harga,
      kategori: kategoriBeli
    }))
  };

  isSubmitting = true;
  if (typeof showLoading === 'function') showLoading('Menyimpan pembelian...');
  try {
    const res = await runScript(payload);
    const wasEditMode = Boolean(editMode);
    if (typeof toast === 'function') toast('success', wasEditMode ? 'Perubahan pembelian berhasil disimpan!' : 'Pembelian berhasil disimpan!');
    await resetFormTransaksi({ cancelEdit: true });
    if (wasEditMode) {
      if (typeof window.fetchBalances === 'function') window.fetchBalances({ silent: true }).catch(() => {});
      if (typeof window.fetchTransactions === 'function') window.fetchTransactions({ force: true, showLoading: false }).catch(() => {});
      if (typeof window.changeTab === 'function') window.changeTab('riwayat');
    }
    return res;
  } catch (err) {
    console.error('[transaksi-form] savePembelian error:', err);
    if (typeof toast === 'function') toast('error', err.message, 4000);
    return false;
  } finally {
    isSubmitting = false;
    if (typeof hideLoading === 'function') hideLoading();
  }
}

// ============================================================================
// FORM OPERASIONAL & REFUND (SATU VERSI saveOperasional TANPA DUPLIKASI)
// ============================================================================
function setOperasionalMode(mode = 'operasional') {
  _operasionalMode = (mode === 'refund') ? 'refund' : 'operasional';
  renderFormOperasional();
}

function prefillRefundFromTransaction(trx) {
  if (!trx || typeof trx !== 'object') return;
  _refundRefTrx = trx;
  _operasionalMode = 'refund';
  if (typeof window.changeTab === 'function') {
    window.changeTab('operasional');
  } else {
    renderFormOperasional();
  }
}

function renderFormOperasional() {
  const container = document.getElementById('menu-container');
  if (!container) return;

  const shop = _getCurrentShopObj();
  const kat = _getKategoriSistem();

  if (!_operasionalItems.length) {
    _operasionalItems = [{ keterangan: '', nominal: 0 }];
  }

  const metodeHtml = (typeof generatePaymentMethodHTML === 'function')
    ? generatePaymentMethodHTML({
        name: 'op-metode',
        idPrefix: 'op-metode',
        selected: shop?.default_cash_metode || '',
        includeBendahara: true,
        includeShopee: false,
        refWrapperId: 'op-metode-ref-wrapper',
        refLabelId: 'op-metode-ref-label',
        refInputId: 'op-metode-ref-input'
      })
    : '';

  const isRefund = _operasionalMode === 'refund';

  const bodyHtml = isRefund
    ? [
        '<div class="modern-card p-4 space-y-3 border-rose-200">',
        '  <div class="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">',
        '    Catat pengembalian dana pelanggan. Dana akan keluar dari metode pembayaran yang dipilih.',
        '  </div>',
        '  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">',
        '    <div>',
        '      <label for="rf-id-trx" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">ID Transaksi Asal (Opsional)</label>',
        `      <input type="text" id="rf-id-trx" value="${escapeAttr(_refundRefTrx?.id || '')}" placeholder="TRX-..." class="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-mono outline-none focus:ring-2 focus:ring-rose-400">`,
        '    </div>',
        '    <div>',
        '      <label for="rf-pelanggan" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">Nama Pelanggan</label>',
        `      <input type="text" id="rf-pelanggan" value="${escapeAttr(_refundRefTrx?.subjek || _refundRefTrx?.nama_pelanggan || '')}" placeholder="Nama penerima refund..." class="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold uppercase outline-none focus:ring-2 focus:ring-rose-400">`,
        '    </div>',
        '  </div>',
        '  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">',
        '    <div>',
        '      <label for="rf-nominal" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">Nominal Refund (Rp) <span class="text-red-500">*</span></label>',
        `      <input type="text" inputmode="numeric" id="rf-nominal" value="${_refundRefTrx?.masuk ? maskNominal(_refundRefTrx.masuk) : ''}" oninput="maskNominal(this); calcOperasionalTotal()" placeholder="0" class="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-black text-right font-mono outline-none focus:ring-2 focus:ring-rose-400">`,
        '    </div>',
        '    <div>',
        '      <label for="rf-alasan" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">Alasan Refund <span class="text-red-500">*</span></label>',
        '      <input type="text" id="rf-alasan" placeholder="Contoh: salah cetak / batal pesanan" class="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm outline-none focus:ring-2 focus:ring-rose-400">',
        '    </div>',
        '  </div>',
        '</div>'
      ].join('\n')
    : [
        '<div class="modern-card p-4 space-y-3">',
        '  <div>',
        '    <label for="op-subjek" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">Penerima / Pos Biaya</label>',
        `    <input type="text" id="op-subjek" value="${escapeAttr(editMode && activeEditTrx ? (activeEditTrx.subjek || '') : kat.default_supplier_operasional)}" placeholder="Mis. Listrik, Karyawan, Kurir..." class="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold outline-none focus:ring-2 focus:ring-amber-400">`,
        '  </div>',
        '  <div class="flex items-center justify-between pt-1">',
        '    <h3 class="text-xs font-extrabold uppercase tracking-wider text-slate-500">Rincian Biaya</h3>',
        '    <button type="button" onclick="addOperasionalItem()" class="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-bold flex items-center gap-1"><i data-lucide="plus" class="w-3.5 h-3.5"></i> Baris</button>',
        '  </div>',
        '  <div id="operasional-items-container" class="space-y-2"></div>',
        '</div>'
      ].join('\n');

  container.innerHTML = [
    '<div class="space-y-4">',
    '  <div class="modern-card p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">',
    '    <div>',
    `      <h2 class="text-base sm:text-lg font-black text-slate-800 flex items-center gap-2"><i data-lucide="${isRefund ? 'undo-2' : 'calculator'}" class="w-5 h-5 ${isRefund ? 'text-rose-600' : 'text-amber-500'}"></i><span>${isRefund ? 'Pengembalian Dana (Refund)' : 'Biaya & Operasional'}</span></h2>`,
    '      <p class="text-xs text-slate-500 mt-0.5">Catat pengeluaran operasional multi-baris atau refund pelanggan</p>',
    '    </div>',
    '    <div class="inline-flex p-1 rounded-xl bg-slate-100 border border-slate-200">',
    `      <button type="button" onclick="setOperasionalMode('operasional')" class="px-3 py-1.5 rounded-lg text-[11px] font-bold transition-all ${!isRefund ? 'bg-white text-amber-600 shadow-sm' : 'text-slate-500'}">Operasional</button>`,
    `      <button type="button" onclick="setOperasionalMode('refund')" class="px-3 py-1.5 rounded-lg text-[11px] font-bold transition-all ${isRefund ? 'bg-rose-600 text-white shadow-sm' : 'text-slate-500'}">Refund</button>`,
    '    </div>',
    '  </div>',
    '  <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">',
    `    <div class="lg:col-span-7 xl:col-span-8 space-y-4">${bodyHtml}</div>`,
    '    <div class="lg:col-span-5 xl:col-span-4 lg:sticky lg:top-20">',
    '      <div class="modern-card p-4 space-y-4">',
    '        <div class="space-y-1.5">',
    '          <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Sumber Dana</label>',
    metodeHtml,
    '        </div>',
    '        <div class="rounded-2xl bg-slate-900 text-white p-4 flex justify-between items-baseline">',
    `          <span class="text-xs font-bold uppercase text-slate-300">${isRefund ? 'Total Refund' : 'Total Biaya'}</span>`,
    `          <span id="op-total-display" class="text-2xl font-black font-mono ${isRefund ? 'text-rose-400' : 'text-amber-400'}">Rp 0</span>`,
    '        </div>',
    `        <button type="button" onclick="saveOperasional()" class="w-full py-3 rounded-xl ${isRefund ? 'bg-rose-600 hover:bg-rose-700 shadow-rose-500/25' : 'bg-amber-500 hover:bg-amber-600 shadow-amber-500/25'} text-white font-black text-sm shadow-lg flex items-center justify-center gap-2 active:scale-95 transition-all">`,
    '          <i data-lucide="save" class="w-4 h-4"></i>',
    `          <span>${isRefund ? 'Simpan Refund' : 'Simpan Operasional'}</span>`,
    '        </button>',
    '      </div>',
    '    </div>',
    '  </div>',
    '</div>'
  ].join('\n');

  if (!isRefund) renderOperasionalRows();
  calcOperasionalTotal();
  if (typeof refreshIcons === 'function') refreshIcons(container);
}

function renderOperasionalRows() {
  const el = document.getElementById('operasional-items-container');
  if (!el) return;

  el.innerHTML = _operasionalItems.map((it, idx) => [
    `<div class="flex gap-2 items-center p-2.5 rounded-xl bg-slate-50 border border-slate-200/80">`,
    `  <input type="text" value="${escapeAttr(it.keterangan || '')}" oninput="_operasionalItems[${idx}].keterangan = this.value" placeholder="Keterangan biaya..." class="flex-1 min-w-0 px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs sm:text-sm outline-none focus:ring-2 focus:ring-amber-400">`,
    `  <input type="text" inputmode="numeric" value="${it.nominal > 0 ? maskNominal(it.nominal) : ''}" oninput="maskNominal(this); _operasionalItems[${idx}].nominal = unmask(this.value); calcOperasionalTotal()" placeholder="Rp 0" class="w-32 sm:w-36 px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs sm:text-sm font-bold text-right font-mono outline-none focus:ring-2 focus:ring-amber-400">`,
    `  <button type="button" onclick="removeOperasionalItem(${idx})" class="p-2 text-slate-400 hover:text-red-600 rounded-lg hover:bg-red-50 shrink-0"><i data-lucide="trash-2" class="w-4 h-4"></i></button>`,
    '</div>'
  ].join('\n')).join('\n');

  if (typeof refreshIcons === 'function') refreshIcons(el);
}

function addOperasionalItem() {
  _operasionalItems.push({ keterangan: '', nominal: 0 });
  renderOperasionalRows();
}

function removeOperasionalItem(idx) {
  if (_operasionalItems.length <= 1) {
    _operasionalItems = [{ keterangan: '', nominal: 0 }];
  } else {
    _operasionalItems.splice(idx, 1);
  }
  renderOperasionalRows();
  calcOperasionalTotal();
}

function calcOperasionalTotal() {
  let total = 0;
  if (_operasionalMode === 'refund') {
    total = Math.max(0, unmask(document.getElementById('rf-nominal')?.value || 0));
  } else {
    total = _operasionalItems.reduce((sum, it) => sum + Math.max(0, Number(it.nominal || 0)), 0);
  }
  const el = document.getElementById('op-total-display');
  if (el) el.textContent = formatRupiah(total);
  return total;
}

// SATU versi saveOperasional untuk menangani Operasional multi-baris maupun Refund
async function saveOperasional() {
  if (isSubmitting) return false;

  const kat = _getKategoriSistem();
  const shop = _getCurrentShopObj();
  const metodeMeta = _getActivePaymentMeta('op-metode');
  let payload = null;

  if (_operasionalMode === 'refund') {
    const idAsal = String(document.getElementById('rf-id-trx')?.value || '').trim();
    const pelanggan = String(document.getElementById('rf-pelanggan')?.value || '').trim().toUpperCase() || kat.default_pelanggan;
    const nominal = Math.max(0, unmask(document.getElementById('rf-nominal')?.value || 0));
    const alasan = String(document.getElementById('rf-alasan')?.value || '').trim();

    if (nominal <= 0 || !alasan) {
      if (typeof toast === 'function') toast('warning', 'Nominal refund dan alasan wajib diisi.');
      return false;
    }

    const keterangan = `${kat.prefix_refund}${idAsal ? '[' + idAsal + '] ' : ''}${alasan}`;
    const ketDb = (pelanggan && pelanggan !== '-' && pelanggan !== kat.default_pelanggan)
      ? `${keterangan} (${pelanggan})`
      : keterangan;
    payload = {
      type: kat.pengembalian_dana_rpc,
      oldId: (editMode && activeEditId) ? activeEditId : null,
      waktu_klien: getWaktuKlien(),
      kategori: kat.pengembalian_dana,
      metode: metodeMeta.metodeDb,
      subjek: pelanggan,
      pelanggan,
      nominal,
      total: nominal,
      keluar: nominal,
      ref_trx_id: idAsal || null,
      ket: ketDb,
      keterangan: ketDb,
      toko_kode: shop?.kode || null,
      toko_nama: shop?.nama || currentShop || null,
      items: [{ nama: ketDb, keterangan: ketDb, qty: 1, harga: nominal, nominal, subtotal: nominal, kategori: kat.pengembalian_dana }]
    };
  } else {
    const validItems = _operasionalItems
      .map((it) => ({
        nama: String(it.keterangan || '').trim(),
        qty: 1,
        harga: Math.max(0, Number(it.nominal || 0))
      }))
      .filter((it) => it.nama && it.harga > 0);

    if (!validItems.length) {
      if (typeof toast === 'function') toast('warning', 'Isi minimal 1 baris biaya beserta nominalnya.');
      return false;
    }

    const total = validItems.reduce((sum, it) => sum + it.harga, 0);
    const defaultSup = kat.default_supplier_operasional || 'Operasional';
    const subjek = String(document.getElementById('op-subjek')?.value || '').trim() || defaultSup;
    const ketBase = validItems.map((it) => `${it.nama} (${formatRupiah(it.harga, false)})`).join('; ');
    const isCustomSubjek = subjek && subjek !== '-' && subjek.toLowerCase() !== String(defaultSup).toLowerCase();
    const ketSingle = isCustomSubjek ? `${subjek} - ${ketBase}` : ketBase;

    payload = {
      type: validItems.length > 1 ? 'OPERASIONAL_MULTI' : kat.operasional,
      oldId: (editMode && activeEditId) ? activeEditId : null,
      waktu_klien: getWaktuKlien(),
      kategori: kat.operasional,
      metode: metodeMeta.metodeDb,
      subjek,
      supplier: subjek,
      isBayarNanti: false,
      nominal: total,
      total,
      keluar: total,
      ket: validItems.length > 1 ? ketBase : ketSingle,
      keterangan: validItems.length > 1 ? ketBase : ketSingle,
      toko_kode: shop?.kode || null,
      toko_nama: shop?.nama || currentShop || null,
      items: validItems.map((it) => ({
        nama: it.nama,
        keterangan: it.nama,
        qty: 1,
        harga: it.harga,
        nominal: it.harga,
        subtotal: it.harga,
        kategori: kat.operasional
      }))
    };
  }

  isSubmitting = true;
  if (typeof showLoading === 'function') {
    showLoading(_operasionalMode === 'refund' ? 'Menyimpan refund...' : 'Menyimpan biaya operasional...');
  }
  try {
    const res = await runScript(payload);
    if (typeof toast === 'function') {
      toast('success', _operasionalMode === 'refund' ? 'Refund berhasil dicatat!' : 'Biaya operasional berhasil disimpan!');
    }
    _refundRefTrx = null;
    resetFormTransaksi({ cancelEdit: true });
    return res;
  } catch (err) {
    console.error('[transaksi-form] saveOperasional error:', err);
    if (typeof toast === 'function') toast('error', err.message, 4000);
    return false;
  } finally {
    isSubmitting = false;
    if (typeof hideLoading === 'function') hideLoading();
  }
}

// ============================================================================
// RESET FORM & TRANSAKSI BARU PELANGGAN SAMA
// ============================================================================
async function cancelEditToRiwayat() {
  await resetFormTransaksi({ cancelEdit: true });
  if (typeof window.changeTab === 'function') {
    window.changeTab('riwayat');
  }
}
if (typeof window !== 'undefined') window.cancelEditToRiwayat = cancelEditToRiwayat;

function _parseItemsForEdit(detailJson) {
  if (Array.isArray(detailJson)) return detailJson;
  if (typeof detailJson === 'string' && detailJson.trim()) {
    try {
      const parsed = JSON.parse(detailJson);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && Array.isArray(parsed.items)) return parsed.items;
    } catch (_) {}
  } else if (detailJson && typeof detailJson === 'object' && Array.isArray(detailJson.items)) {
    return detailJson.items;
  }
  return [];
}

function loadTransactionForEdit(trx) {
  if (!trx || !trx.id) {
    if (typeof toast === 'function') toast('error', 'Data transaksi tidak valid untuk diedit.');
    return false;
  }
  const katUpper = String(trx.kategori || '').trim().toUpperCase();
  if (katUpper !== 'PENJUALAN' && katUpper !== 'PEMBELIAN') {
    if (typeof toast === 'function') toast('warning', 'Mode Edit hanya mendukung transaksi Penjualan dan Pembelian.');
    return false;
  }

  const rawItems = _parseItemsForEdit(trx.detail_json);
  if (!rawItems.length) {
    if (typeof toast === 'function') toast('warning', 'Rincian item transaksi kosong atau tidak dapat dibaca.');
    return false;
  }

  const kat = _getKategoriSistem();
  const shop = _getCurrentShopObj();

  if (typeof window.clearLinkedPendingResi === 'function') {
    window.clearLinkedPendingResi({ silent: true });
  }
  if (typeof isModePintas !== 'undefined') isModePintas = false;
  document.body.classList.remove('mode-pintas-active');

  if (katUpper === 'PENJUALAN') {
    const mappedCart = rawItems.map((it) => {
      const nama = String(it?.nama || it?.nama_barang || '').trim().toUpperCase();
      const qtyRaw = Number(it?.qty ?? it?.jumlah ?? 1);
      const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? qtyRaw : 1;
      const subRaw = Number(it?.subtotal ?? it?.total);
      const hargaRaw = Number(it?.harga ?? it?.harga_satuan ?? it?.price);
      const harga = Number.isFinite(hargaRaw) ? hargaRaw : (Number.isFinite(subRaw) && qty > 0 ? subRaw / qty : 0);
      const rule = (typeof _matchSpecialSingleItem === 'function') ? _matchSpecialSingleItem(nama) : null;
      return {
        stok_id: it?.stok_id || null,
        nama_barang: nama,
        qty,
        harga: Math.max(0, harga),
        harga_master: Math.max(0, harga),
        kategori: String(it?.kategori || '').trim().toUpperCase(),
        is_manual: Boolean(it?.is_manual),
        max_qty: rule?.max_qty || null,
        special_rule: rule || null
      };
    }).filter((it) => it.nama_barang);

    if (!mappedCart.length) {
      if (typeof toast === 'function') toast('warning', 'Tidak ada item valid pada transaksi ini.');
      return false;
    }

    editMode = true;
    activeEditId = String(trx.id);
    activeEditTrx = trx;
    cartItems = mappedCart;

    const rawSub = String(trx.subjek || '').trim();
    const normSub = rawSub.toUpperCase();
    const normStripped = normSub.replace(/\s+\([A-Z]\)$/, '').trim();
    let matchedCust = null;
    if (normSub && normSub !== '-') {
      const custPool = (typeof masterPelanggan !== 'undefined' && Array.isArray(masterPelanggan))
        ? masterPelanggan
        : (Array.isArray(window.masterPelanggan) ? window.masterPelanggan : []);
      matchedCust = custPool.find((c) => String(c?.nama || '').trim().toUpperCase() === normSub)
        || custPool.find((c) => String(c?.nama || '').trim().toUpperCase() === normStripped)
        || null;
    }
    activePelangganObj = matchedCust;
    selectedPaymentMethod = String(trx.metode || '').trim() || (shop?.default_cash_metode || '');

    const orderTypes = (typeof _getOrderTypes === 'function')
      ? _getOrderTypes()
      : (typeof getOrderTypes === 'function' ? getOrderTypes() : []);
    let matchedOrderType = _getDefaultOrderTypeKode();
    if (trx.keterangan && Array.isArray(orderTypes) && orderTypes.length) {
      const ketUp = String(trx.keterangan).toUpperCase();
      const hitOt = orderTypes.find((o) => o && o.kode && ketUp.includes('[' + String(o.kode).toUpperCase() + ']'));
      if (hitOt) matchedOrderType = String(hitOt.kode).toUpperCase();
    }
    currentOrderType = matchedOrderType;

    if (typeof window.changeTab === 'function') {
      window.changeTab('penjualan');
    } else {
      renderFormPenjualan();
    }
    return true;
  }

  const mappedPb = rawItems.map((it) => {
    const nama = String(it?.nama || it?.nama_barang || '').trim().toUpperCase();
    const qtyRaw = Number(it?.qty ?? it?.jumlah ?? 1);
    const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? qtyRaw : 1;
    const subRaw = Number(it?.subtotal ?? it?.total);
    const hargaRaw = Number(it?.harga ?? it?.harga_beli ?? it?.harga_satuan ?? it?.price);
    const harga = Number.isFinite(hargaRaw) ? hargaRaw : (Number.isFinite(subRaw) && qty > 0 ? subRaw / qty : 0);
    return {
      stok_id: it?.stok_id || null,
      nama_barang: nama,
      qty,
      harga_beli: Math.max(0, harga),
      kategori: String(it?.kategori || kat.default_kategori_pembelian).trim().toUpperCase()
    };
  }).filter((it) => it.nama_barang);

  if (!mappedPb.length) {
    if (typeof toast === 'function') toast('warning', 'Tidak ada item valid pada pembelian ini.');
    return false;
  }

  editMode = true;
  activeEditId = String(trx.id);
  activeEditTrx = trx;
  _pembelianItems = mappedPb;

  if (typeof window.changeTab === 'function') {
    window.changeTab('pembelian');
  } else {
    renderFormPembelian();
  }
  return true;
}
if (typeof window !== 'undefined') window.loadTransactionForEdit = loadTransactionForEdit;

async function resetFormTransaksi(options = {}) {
  if (options.confirm && window.Swal && typeof window.Swal.fire === 'function') {
    const res = await window.Swal.fire({
      title: 'Kosongkan Form?',
      text: 'Seluruh input pada form saat ini akan dibersihkan.',
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Ya, Bersihkan',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#ef4444',
      customClass: { popup: 'rounded-3xl' }
    });
    if (!res.isConfirmed) return false;
  }

  const kat = _getKategoriSistem();
  if (options.cancelEdit !== false) {
    editMode = false;
    activeEditId = null;
    activeEditTrx = null;
  }

  if (!options.keepPendingResi && typeof window.clearLinkedPendingResi === 'function') {
    window.clearLinkedPendingResi({ silent: true });
  }

  cartItems = [{
    stok_id: null,
    nama_barang: '',
    qty: 1,
    harga: 0,
    harga_master: 0,
    kategori: '',
    is_manual: false,
    max_qty: null,
    special_rule: null
  }];
  _pembelianItems = [{ stok_id: null, nama_barang: '', qty: 1, harga_beli: 0, kategori: kat.default_kategori_pembelian }];
  _operasionalItems = [{ keterangan: '', nominal: 0 }];
  _refundRefTrx = null;
  currentOrderType = _getDefaultOrderTypeKode();

  if (!options.keepCustomer) {
    activePelangganObj = null;
  }
  if (!options.keepFloatingCustomer) {
    _hideFloatingNewTrxButton();
  }

  if (currentTab === 'pembelian') {
    renderFormPembelian();
  } else if (currentTab === 'operasional') {
    renderFormOperasional();
  } else {
    renderFormPenjualan({ pelanggan: options.keepCustomer ? (activePelangganObj?.nama || lastSavedCustomer) : '' });
  }
  return true;
}

function newTrxSameCustomer() {
  const customerName = lastSavedCustomer || activePelangganObj?.nama || '';
  _hideFloatingNewTrxButton();

  const existingCust = (customerName && typeof getPelangganByName === 'function')
    ? getPelangganByName(customerName)
    : null;
  activePelangganObj = existingCust || (customerName ? { id: null, nama: customerName, is_toko: false, kode_toko: null } : null);

  if (currentTab !== 'penjualan' && typeof window.changeTab === 'function') {
    window.changeTab('penjualan');
  }
  resetFormTransaksi({ cancelEdit: true, keepCustomer: true, keepFloatingCustomer: false });
  if (typeof toast === 'function' && customerName) {
    toast('info', `Transaksi baru untuk ${customerName}`);
  }
}

// ============================================================================
// LISTENER SINKRONISASI HARGA TOKO & KONFIGURASI
// ============================================================================
function _bindTransaksiFormListeners() {
  if (_trxListenersBound) return;
  _trxListenersBound = true;

  window.addEventListener('activePelangganChanged', () => {
    _updatePelangganTokoBadge();
    if (currentTab !== 'penjualan' || !Array.isArray(cartItems)) return;

    let changed = false;
    cartItems.forEach((it) => {
      if (!it || !it.stok_id || it.is_manual) return;
      const stock = (typeof getStockById === 'function') ? getStockById(it.stok_id) : null;
      if (!stock || typeof getHargaBerlaku !== 'function') return;
      const nextPrice = getHargaBerlaku(stock, activePelangganObj);
      if (nextPrice !== it.harga_master) {
        it.harga = nextPrice;
        it.harga_master = nextPrice;
        changed = true;
      }
    });

    if (changed) {
      renderCartRows();
      calcTotal();
    }
  });

  window.addEventListener('appConfigUpdated', () => {
    if (currentTab === 'penjualan' && document.getElementById('section-form-kasir')) {
      const hasInput = Array.isArray(cartItems) && cartItems.some((it) => String(it?.nama_barang || '').trim());
      if (!hasInput && !editMode) {
        renderFormPenjualan();
      }
    }
  });
}

_bindTransaksiFormListeners();

