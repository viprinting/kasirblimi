// ============================================================================
// js/produk-scanner.js
// Fetch master stok, modal pemilih produk dinamis (fallback_kode_toko dari DB),
// selectProduct, selectManual (bug argumen diperbaiki), kunciHargaKhususToko,
// checkPriceChange, dan barcode scanner resi berbasis html5-qrcode.
// ============================================================================

let _scannerCallback = null;
let _scannerTargetInputId = null;
let _scannerStarting = false;
let _productModalOnSelect = null;

// ============================================================================
// HELPER NORMALISASI & ATURAN PRODUK KHUSUS DARI app_settings
// ============================================================================
function _normalizeStockRow(row) {
  if (!row || typeof row !== 'object') return null;
  const nama = String(row.nama_barang ?? row.nama ?? '').trim();
  if (!nama) return null;

  const hargaUmum = Number(row.harga_jual_umum ?? row.harga_umum ?? row.harga ?? 0);
  const hargaBeli = Number(row.harga_beli_terbaru ?? row.harga_beli ?? 0);
  const hargaReseller = Number(row.harga_jual_reseller ?? 0);
  const sisaStok = Number(row.sisa_stok ?? row.stok ?? 0);

  return {
    ...row,
    id: row.id,
    nama_barang: nama,
    kategori: String(row.kategori ?? '').trim(),
    sisa_stok: Number.isFinite(sisaStok) ? sisaStok : 0,
    harga_beli_terbaru: Number.isFinite(hargaBeli) ? hargaBeli : 0,
    harga_jual_umum: Number.isFinite(hargaUmum) ? hargaUmum : 0,
    harga_jual_reseller: Number.isFinite(hargaReseller) ? hargaReseller : 0,
    harga_toko: (typeof parseHargaTokoMap === 'function')
      ? parseHargaTokoMap(row.harga_toko)
      : (row.harga_toko && typeof row.harga_toko === 'object' ? row.harga_toko : {})
  };
}

function getKnownKodeTokoList() {
  const fromSetting = (typeof getSetting === 'function')
    ? getSetting('fallback_kode_toko', [])
    : [];
  const settingList = Array.isArray(fromSetting)
    ? fromSetting.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean)
    : [];

  const fromPelanggan = (typeof getPelangganTokoList === 'function')
    ? getPelangganTokoList()
        .map((p) => String(p.kode_toko || '').trim().toLowerCase())
        .filter(Boolean)
    : [];

  return Array.from(new Set([...fromPelanggan, ...settingList]));
}

function getSpecialProductRule(namaBarang) {
  if (typeof getSetting !== 'function') return null;
  const rule = getSetting('produk_khusus_aturan', null);
  if (!rule || typeof rule !== 'object') return null;

  const list = Array.isArray(rule.nama_items)
    ? rule.nama_items.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean)
    : [];
  const needle = String(namaBarang || '').trim().toLowerCase();
  if (!needle || !list.includes(needle)) return null;

  return {
    max_qty: Number(rule.max_qty || 1),
    eksklusif: Boolean(rule.eksklusif),
    kosongkan_pelanggan: Boolean(rule.kosongkan_pelanggan),
    nilai_pelanggan: String(rule.nilai_pelanggan ?? '-')
  };
}

function getStockById(stokId) {
  return (productMaster || []).find((item) => String(item.id) === String(stokId)) || null;
}

function getStockByName(namaBarang) {
  const needle = String(namaBarang || '').trim().toLowerCase();
  if (!needle) return null;
  return (productMaster || []).find((item) => String(item.nama_barang || '').trim().toLowerCase() === needle) || null;
}

// ============================================================================
// FETCH MASTER STOK (CHUNKED, SUPABASE TABEL stok)
// ============================================================================
async function fetchMasterStock(options = {}) {
  if (!supabaseClient) return productMaster || [];

  const limit = Number((typeof getSetting === 'function' ? getSetting('ui_config.chunk_fetch_limit', 1000) : 1000) || 1000);
  let allRows = [];
  let from = 0;

  try {
    if (options.showLoading && typeof showLoading === 'function') {
      showLoading('Memuat stok barang...');
    }

    while (true) {
      const { data, error } = await supabaseClient
        .from('stok')
        .select('*')
        .order('nama_barang', { ascending: true })
        .range(from, from + limit - 1);

      if (error) {
        console.warn('[produk-scanner] Gagal fetch stok:', error);
        if (!options.silent && typeof toast === 'function') {
          toast('error', `Gagal memuat data stok: ${error.message}`);
        }
        break;
      }

      if (!Array.isArray(data) || data.length === 0) break;
      allRows = allRows.concat(data);
      if (data.length < limit) break;
      from += limit;
    }

    const normalized = allRows
      .map(_normalizeStockRow)
      .filter(Boolean)
      .sort((a, b) => a.nama_barang.localeCompare(b.nama_barang, 'id', { sensitivity: 'base' }));

    productMaster = normalized;
    allProducts = normalized;

    window.dispatchEvent(new CustomEvent('stockUpdated', { detail: { stok: normalized } }));
    return normalized;
  } finally {
    if (options.showLoading && typeof hideLoading === 'function') {
      hideLoading();
    }
  }
}

// ============================================================================
// MODAL PEMILIH PRODUK (#product-modal)
// ============================================================================
async function openProductModal(rowIndex = 0, prefillQuery = '', onSelectCallback = null) {
  const safeIdx = Number.isFinite(Number(rowIndex)) ? Number(rowIndex) : 0;
  activeProductInputIndex = safeIdx;
  activeRowIndex = safeIdx;
  _productModalOnSelect = (typeof onSelectCallback === 'function') ? onSelectCallback : null;

  if (!productMaster.length) {
    await fetchMasterStock({ showLoading: true });
  }

  const modal = document.getElementById('product-modal');
  const searchInput = document.getElementById('modal-search');
  if (!modal) return;

  modal.classList.remove('hidden');
  modal.style.display = 'flex';
  activeModal = 'product-modal';

  if (searchInput) {
    searchInput.value = (typeof prefillQuery === 'string') ? prefillQuery : '';
    setTimeout(() => searchInput.focus(), 80);
  }

  filterProducts();
  if (typeof refreshIcons === 'function') refreshIcons(modal);
}

function closeProductModal(event = null) {
  const modal = document.getElementById('product-modal');
  if (!modal) return;
  if (event && event.target && event.currentTarget && event.target !== event.currentTarget) {
    return;
  }
  modal.classList.add('hidden');
  modal.style.display = 'none';
  if (activeModal === 'product-modal') activeModal = null;
}

function filterProducts() {
  const searchInput = document.getElementById('modal-search');
  const listEl = document.getElementById('product-list');
  const btnManual = document.getElementById('btn-manual-add');
  if (!listEl) return;

  const rawQuery = String(searchInput?.value || '').trim();
  const qLower = rawQuery.toLowerCase();
  const knownStoreCodes = getKnownKodeTokoList();
  const activeIsToko = Boolean(activePelangganObj && activePelangganObj.is_toko && activePelangganObj.kode_toko);

  const filtered = (productMaster || []).filter((item) => {
    if (!qLower) return true;
    return (
      String(item.nama_barang || '').toLowerCase().includes(qLower) ||
      String(item.kategori || '').toLowerCase().includes(qLower)
    );
  });

  // Render daftar produk (dibatasi agar scrolling HP tetap ringan)
  const displaySlice = qLower ? filtered.slice(0, 120) : filtered.slice(0, 80);

  if (!displaySlice.length) {
    listEl.innerHTML = [
      '<div class="py-8 px-4 text-center text-xs font-medium text-slate-400">',
      rawQuery
        ? `Barang "${escapeHtml(rawQuery.toUpperCase())}" tidak ada di stok. Gunakan tombol "Tambah Barang Baru" di atas.`
        : 'Data stok masih kosong.',
      '</div>'
    ].join('\n');
  } else {
    listEl.innerHTML = displaySlice.map((item) => {
      const hargaBerlaku = (typeof getHargaBerlaku === 'function')
        ? getHargaBerlaku(item, activePelangganObj)
        : Number(item.harga_jual_umum || 0);
      const hargaUmum = Number(item.harga_jual_umum || 0);
      const isHargaKhusus = activeIsToko && hargaBerlaku !== hargaUmum;
      const stokHabis = Number(item.sisa_stok || 0) <= 0;
      const specialRule = getSpecialProductRule(item.nama_barang);

      // Ringkasan harga khusus yang terisi sesuai kode_toko dari DB + fallback_kode_toko
      let tokoChipsHtml = '';
      if (isAdminMode && knownStoreCodes.length > 0 && item.harga_toko) {
        const filled = knownStoreCodes
          .filter((code) => item.harga_toko[code] !== undefined && item.harga_toko[code] !== null && item.harga_toko[code] !== '')
          .slice(0, 4);
        if (filled.length > 0) {
          tokoChipsHtml = '<div class="flex flex-wrap gap-1 mt-1.5">' +
            filled.map((code) => `<span class="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-700 text-[9px] font-bold">${escapeHtml(code)}: ${formatRupiah(item.harga_toko[code], false)}</span>`).join('') +
            '</div>';
        }
      }

      const badges = [
        item.kategori ? `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[9px] font-bold uppercase">${escapeHtml(item.kategori)}</span>` : '',
        `<span class="px-1.5 py-0.5 rounded ${stokHabis ? 'bg-red-50 text-red-600' : 'bg-emerald-50 text-emerald-700'} text-[9px] font-bold">Stok: ${item.sisa_stok}</span>`,
        isHargaKhusus ? '<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-[9px] font-extrabold uppercase">Harga Toko</span>' : '',
        specialRule ? '<span class="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[9px] font-bold uppercase">Khusus</span>' : ''
      ].filter(Boolean).join(' ');

      return [
        `<button type="button" onclick="selectProduct(${String(JSON.stringify(item.id ?? '')).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/'/g,'&#39;').replace(/</g,'&lt;').replace(/>/g,'&gt;')})" class="w-full text-left p-3 rounded-xl border border-slate-200/80 hover:border-blue-300 hover:bg-blue-50/40 bg-white transition-all active:scale-[0.99]">`,
        '  <div class="flex items-start justify-between gap-2">',
        '    <div class="min-w-0 flex-1">',
        `      <p class="text-xs sm:text-sm font-bold text-slate-800 uppercase leading-snug">${escapeHtml(item.nama_barang)}</p>`,
        `      <div class="flex flex-wrap items-center gap-1 mt-1">${badges}</div>`,
        `      ${tokoChipsHtml}`,
        '    </div>',
        '    <div class="text-right shrink-0">',
        `      <p class="text-xs sm:text-sm font-black font-mono tabular-nums ${isHargaKhusus ? 'text-amber-600' : 'text-blue-600'}">${formatRupiah(hargaBerlaku)}</p>`,
        isHargaKhusus ? `<p class="text-[10px] text-slate-400 line-through font-mono">${formatRupiah(hargaUmum)}</p>` : '',
        '    </div>',
        '  </div>',
        '</button>'
      ].join('\n');
    }).join('\n');

    if (filtered.length > displaySlice.length) {
      listEl.innerHTML += `<p class="text-center text-[10px] text-slate-400 py-2">Menampilkan ${displaySlice.length} dari ${filtered.length} barang. Persempit kata kunci untuk hasil lebih spesifik.</p>`;
    }
  }

  // Tampilkan tombol tambah manual bila nama belum ada yang cocok persis
  if (btnManual) {
    const exactExists = rawQuery && (productMaster || []).some(
      (item) => String(item.nama_barang || '').trim().toLowerCase() === qLower
    );
    if (rawQuery && !exactExists) {
      btnManual.textContent = `Gunakan Barang Baru: "${rawQuery.toUpperCase()}"`;
      btnManual.classList.remove('hidden');
    } else {
      btnManual.classList.add('hidden');
    }
  }
}

function _applyRowItemSelection(rowIndex, payload) {
  // Update array cartItems bila digunakan oleh kasir.js
  if (Array.isArray(cartItems) && rowIndex >= 0 && cartItems[rowIndex] && typeof cartItems[rowIndex] === 'object') {
    cartItems[rowIndex] = {
      ...cartItems[rowIndex],
      ...payload
    };
  }

  // Sinkronkan juga ke DOM row bila elemen .kasir-item tersedia
  const rowEl = document.querySelector(`.kasir-item[data-row-index="${rowIndex}"], [data-item-index="${rowIndex}"]`);
  if (rowEl) {
    const nameInput = rowEl.querySelector('.item-nama, [data-field="nama"]');
    const priceInput = rowEl.querySelector('.item-harga, [data-field="harga"]');
    const qtyInput = rowEl.querySelector('.qty-input, [data-field="qty"]');
    const idInput = rowEl.querySelector('.item-stok-id, [data-field="stok_id"]');

    if (nameInput) nameInput.value = payload.nama_barang || '';
    if (idInput) idInput.value = payload.stok_id ?? '';
    if (priceInput) {
      priceInput.value = payload.harga ? maskNominal(payload.harga) : '';
      priceInput.dataset.hargaMaster = String(payload.harga_master ?? payload.harga ?? 0);
      priceInput.dataset.stokId = String(payload.stok_id ?? '');
    }
    if (qtyInput && payload.max_qty && Number(qtyInput.value || 1) > payload.max_qty) {
      qtyInput.value = String(payload.max_qty);
    }
  }

  if (typeof _productModalOnSelect === 'function') {
    _productModalOnSelect(payload, rowIndex);
  }
  if (typeof window.onProductSelected === 'function') {
    window.onProductSelected(payload, rowIndex);
  }

  window.dispatchEvent(new CustomEvent('productSelected', {
    detail: { rowIndex, item: payload }
  }));
}

function selectProduct(productId, rowIndexOverride = null) {
  const item = getStockById(productId);
  if (!item) {
    if (typeof toast === 'function') toast('error', 'Produk tidak ditemukan di cache stok.');
    return false;
  }

  const targetRow = (rowIndexOverride !== null && Number.isFinite(Number(rowIndexOverride)))
    ? Number(rowIndexOverride)
    : Number(activeProductInputIndex >= 0 ? activeProductInputIndex : 0);

  const hargaBerlaku = (typeof getHargaBerlaku === 'function')
    ? getHargaBerlaku(item, activePelangganObj)
    : Number(item.harga_jual_umum || 0);

  const specialRule = getSpecialProductRule(item.nama_barang);

  if (specialRule && specialRule.kosongkan_pelanggan) {
    const pelInput = document.getElementById('pelanggan') || document.getElementById('input-pelanggan');
    if (pelInput) pelInput.value = specialRule.nilai_pelanggan;
    activePelangganObj = null;
  }

  _applyRowItemSelection(targetRow, {
    stok_id: item.id,
    nama_barang: item.nama_barang,
    kategori: item.kategori,
    harga: hargaBerlaku,
    harga_master: hargaBerlaku,
    harga_jual_umum: item.harga_jual_umum,
    harga_beli_terbaru: item.harga_beli_terbaru,
    sisa_stok: item.sisa_stok,
    is_manual: false,
    special_rule: specialRule,
    max_qty: specialRule ? specialRule.max_qty : null
  });

  closeProductModal();
  checkPriceChange(targetRow);
  return true;
}

// Perbaikan bug argumen: mendukung selectManual(), selectManual('NAMA'),
// selectManual('NAMA', rowIndex), atau aman bila dipanggil dari event onclick DOM.
function selectManual(manualNameOrEvent = null, rowIndexOverride = null) {
  let rawName = '';
  if (typeof manualNameOrEvent === 'string') {
    rawName = manualNameOrEvent;
  } else {
    rawName = String(document.getElementById('modal-search')?.value || '');
  }

  const cleanName = rawName.trim().toUpperCase();
  if (!cleanName) {
    if (typeof toast === 'function') toast('warning', 'Ketik nama barang baru terlebih dahulu.');
    return false;
  }

  const targetRow = (rowIndexOverride !== null && Number.isFinite(Number(rowIndexOverride)))
    ? Number(rowIndexOverride)
    : Number(activeProductInputIndex >= 0 ? activeProductInputIndex : 0);

  const specialRule = getSpecialProductRule(cleanName);

  if (specialRule && specialRule.kosongkan_pelanggan) {
    const pelInput = document.getElementById('pelanggan') || document.getElementById('input-pelanggan');
    if (pelInput) pelInput.value = specialRule.nilai_pelanggan;
    activePelangganObj = null;
  }

  _applyRowItemSelection(targetRow, {
    stok_id: null,
    nama_barang: cleanName,
    kategori: '',
    harga: 0,
    harga_master: 0,
    harga_jual_umum: 0,
    is_manual: true,
    special_rule: specialRule,
    max_qty: specialRule ? specialRule.max_qty : null
  });

  closeProductModal();

  // Fokus otomatis ke input harga baris tujuan bila ada
  const rowEl = document.querySelector(`.kasir-item[data-row-index="${targetRow}"], [data-item-index="${targetRow}"]`);
  const priceInput = rowEl?.querySelector('.item-harga, [data-field="harga"]');
  if (priceInput) setTimeout(() => priceInput.focus(), 80);

  return true;
}

// ============================================================================
// DETEKSI PERUBAHAN HARGA & KUNCI HARGA KHUSUS TOKO (JSONB harga_toko)
// ============================================================================
function checkPriceChange(rowIndexOrEl = 0, explicitNewPrice = null) {
  let rowIndex = 0;
  let rowEl = null;

  if (rowIndexOrEl && typeof rowIndexOrEl === 'object' && rowIndexOrEl.nodeType === 1) {
    rowEl = rowIndexOrEl.closest('.kasir-item, [data-item-index]') || rowIndexOrEl;
    rowIndex = Number(rowEl.getAttribute('data-row-index') ?? rowEl.getAttribute('data-item-index') ?? 0);
  } else {
    rowIndex = Number(rowIndexOrEl || 0);
    rowEl = document.querySelector(`.kasir-item[data-row-index="${rowIndex}"], [data-item-index="${rowIndex}"]`);
  }

  const cartItem = Array.isArray(cartItems) ? cartItems[rowIndex] : null;
  const priceInput = rowEl?.querySelector('.item-harga, [data-field="harga"]');
  const stokId = cartItem?.stok_id || priceInput?.dataset?.stokId || null;
  const stockItem = stokId ? getStockById(stokId) : null;

  const currentPrice = (explicitNewPrice !== null)
    ? unmask(explicitNewPrice)
    : (priceInput ? unmask(priceInput.value) : Number(cartItem?.harga || 0));

  const baselinePrice = stockItem
    ? ((typeof getHargaBerlaku === 'function') ? getHargaBerlaku(stockItem, activePelangganObj) : Number(stockItem.harga_jual_umum || 0))
    : unmask(priceInput?.dataset?.hargaMaster ?? cartItem?.harga_master ?? 0);

  const isTokoCustomer = Boolean(activePelangganObj && activePelangganObj.is_toko && activePelangganObj.kode_toko);
  const changed = Boolean(stockItem && currentPrice > 0 && currentPrice !== baselinePrice);

  let indicatorEl = rowEl?.querySelector('.price-change-indicator');
  if (rowEl && !indicatorEl && (changed || rowEl.querySelector('.price-change-slot'))) {
    const slot = rowEl.querySelector('.price-change-slot') || rowEl;
    indicatorEl = document.createElement('div');
    indicatorEl.className = 'price-change-indicator mt-1.5 flex items-center justify-between gap-2 text-[11px]';
    slot.appendChild(indicatorEl);
  }

  if (indicatorEl) {
    if (!changed) {
      indicatorEl.innerHTML = '';
      indicatorEl.classList.add('hidden');
    } else if (isTokoCustomer) {
      indicatorEl.classList.remove('hidden');
      indicatorEl.innerHTML = [
        `<span class="text-amber-700 font-semibold">Berubah dari ${formatRupiah(baselinePrice)}</span>`,
        `<button type="button" onclick="kunciHargaKhususToko(${String(JSON.stringify(stockItem.id ?? '')).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/'/g,'&#39;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}, ${currentPrice}, '${escapeAttr(activePelangganObj.kode_toko)}')" class="px-2 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-[10px] font-extrabold active:scale-95 transition-all shrink-0">`,
        '  Kunci Harga Toko',
        '</button>'
      ].join('\n');
    } else {
      indicatorEl.classList.remove('hidden');
      indicatorEl.innerHTML = `<span class="text-slate-500 font-medium">Harga master: ${formatRupiah(baselinePrice)}</span>`;
    }
  }

  return { changed, currentPrice, baselinePrice, stokId, isTokoCustomer };
}

async function kunciHargaKhususToko(stokId, hargaBaru, kodeTokoOverride = null, skipConfirm = false) {
  const item = getStockById(stokId);
  if (!item) {
    if (typeof toast === 'function') toast('error', 'Barang tidak ditemukan di tabel stok.');
    return false;
  }

  const kodeToko = String(kodeTokoOverride || activePelangganObj?.kode_toko || '').trim().toLowerCase();
  if (!kodeToko) {
    if (typeof toast === 'function') toast('warning', 'Pilih pelanggan berstatus TOKO terlebih dahulu.');
    return false;
  }

  const nominal = unmask(hargaBaru);
  if (nominal <= 0) {
    if (typeof toast === 'function') toast('warning', 'Harga khusus harus lebih dari 0.');
    return false;
  }

  const existingMap = (typeof parseHargaTokoMap === 'function')
    ? parseHargaTokoMap(item.harga_toko)
    : { ...(item.harga_toko || {}) };
  const oldSpecial = existingMap[kodeToko] !== undefined ? Number(existingMap[kodeToko]) : Number(item.harga_jual_umum || 0);

  if (!skipConfirm && window.Swal && typeof window.Swal.fire === 'function') {
    const res = await window.Swal.fire({
      title: 'Kunci Harga Khusus TOKO?',
      html: [
        '<div class="text-left text-xs space-y-1.5 bg-slate-50 p-3 rounded-xl border border-slate-200 mt-2">',
        `  <p><span class="text-slate-500">Barang:</span> <b>${escapeHtml(item.nama_barang)}</b></p>`,
        `  <p><span class="text-slate-500">Kode Toko:</span> <b class="font-mono text-amber-700">${escapeHtml(kodeToko)}</b></p>`,
        `  <p><span class="text-slate-500">Harga Lama:</span> <b>${formatRupiah(oldSpecial)}</b></p>`,
        `  <p><span class="text-slate-500">Harga Baru:</span> <b class="text-emerald-600">${formatRupiah(nominal)}</b></p>`,
        '</div>'
      ].join('\n'),
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Ya, Kunci Harga',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#f59e0b',
      customClass: { popup: 'rounded-3xl' }
    });
    if (!res.isConfirmed) return false;
  }

  if (!supabaseClient) {
    if (typeof toast === 'function') toast('error', 'Tidak dapat menyimpan harga saat offline.');
    return false;
  }

  const nextMap = {
    ...existingMap,
    [kodeToko]: nominal
  };

  try {
    if (typeof showLoading === 'function') showLoading('Mengunci harga toko...');
    const { data, error } = await supabaseClient
      .from('stok')
      .update({ harga_toko: nextMap })
      .eq('id', item.id)
      .select()
      .single();

    if (error) {
      if (typeof toast === 'function') toast('error', `Gagal mengunci harga toko: ${error.message}`);
      return false;
    }

    const updatedRow = _normalizeStockRow(data);
    productMaster = productMaster.map((p) => (String(p.id) === String(updatedRow.id) ? updatedRow : p));
    allProducts = productMaster;

    if (typeof toast === 'function') {
      toast('success', `Harga khusus ${kodeToko} dikunci ke ${formatRupiah(nominal)}.`);
    }
    window.dispatchEvent(new CustomEvent('stockUpdated', { detail: { stok: productMaster, updatedItem: updatedRow } }));
    return updatedRow;
  } finally {
    if (typeof hideLoading === 'function') hideLoading();
  }
}

// ============================================================================
// SCANNER QR / KODE 2D & BARCODE 1D RESI (html5-qrcode)
// ============================================================================
function _playScannerBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 1100;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    setTimeout(() => {
      osc.stop();
      ctx.close().catch(() => {});
    }, 110);
  } catch (_) {}
}

const _SCANNER_MODE_STORAGE_KEY = 'kasirvip_scanner_mode';
const _DEFAULT_2D_FORMATS = ['QR_CODE', 'DATA_MATRIX', 'PDF_417', 'AZTEC'];
const _DEFAULT_1D_FORMATS = [
  'CODE_128', 'CODE_39', 'CODE_93',
  'EAN_13', 'EAN_8', 'UPC_A', 'UPC_E',
  'ITF', 'CODABAR'
];
const _SCANNER_FORMAT_LABELS = {
  QR_CODE: 'QR Code',
  DATA_MATRIX: 'Data Matrix',
  PDF_417: 'PDF417',
  AZTEC: 'Aztec',
  MAXICODE: 'MaxiCode',
  CODE_128: 'Code 128',
  CODE_39: 'Code 39',
  CODE_93: 'Code 93',
  EAN_13: 'EAN-13',
  EAN_8: 'EAN-8',
  UPC_A: 'UPC-A',
  UPC_E: 'UPC-E',
  ITF: 'ITF',
  CODABAR: 'Codabar',
  RSS_14: 'RSS-14',
  RSS_EXPANDED: 'RSS Expanded'
};

let _scannerMode = '2d';
let _scannerSwitching = false;

function _normalizeScannerMode(mode) {
  return String(mode || '').trim().toLowerCase() === '1d' ? '1d' : '2d';
}

function _getSavedScannerMode(cfg = {}) {
  try {
    const saved = localStorage.getItem(_SCANNER_MODE_STORAGE_KEY);
    if (saved === '1d' || saved === '2d') return saved;
  } catch (_) {}
  const def = String(cfg?.default_mode || '').trim().toLowerCase();
  return def === '1d' ? '1d' : '2d';
}

function _saveScannerMode(mode) {
  try {
    localStorage.setItem(_SCANNER_MODE_STORAGE_KEY, _normalizeScannerMode(mode));
  } catch (_) {}
}

function _getFormatsForMode(mode, cfg = {}) {
  const F = (typeof window !== 'undefined' && window.Html5QrcodeSupportedFormats)
    ? window.Html5QrcodeSupportedFormats
    : null;
  const normalizedMode = _normalizeScannerMode(mode);

  let names;
  if (normalizedMode === '1d') {
    names = Array.isArray(cfg?.formats_1d) && cfg.formats_1d.length
      ? cfg.formats_1d
      : _DEFAULT_1D_FORMATS;
  } else {
    if (Array.isArray(cfg?.formats_2d) && cfg.formats_2d.length) {
      names = cfg.formats_2d;
    } else if (Array.isArray(cfg?.formats) && cfg.formats.length) {
      const only2D = cfg.formats
        .map((x) => String(x || '').trim().toUpperCase())
        .filter((x) => _DEFAULT_2D_FORMATS.includes(x) || x === 'MAXICODE');
      names = only2D.length ? only2D : _DEFAULT_2D_FORMATS;
    } else {
      names = _DEFAULT_2D_FORMATS;
    }
  }

  const cleanNames = Array.from(new Set(
    names.map((x) => String(x || '').trim().toUpperCase()).filter(Boolean)
  ));

  const values = F
    ? cleanNames.map((n) => F[n]).filter((val) => val !== undefined)
    : [];
  const activeNames = F
    ? cleanNames.filter((n) => F[n] !== undefined)
    : cleanNames;

  return { names: activeNames, values };
}

function _getScannerModeMeta(mode, cfg = {}) {
  const normalizedMode = _normalizeScannerMode(mode);
  const { names } = _getFormatsForMode(normalizedMode, cfg);
  const labels = names.map((n) => _SCANNER_FORMAT_LABELS[n] || n.replace(/_/g, ' '));
  const hintList = labels.length ? labels.join(', ') : '-';

  if (normalizedMode === '1d') {
    return {
      mode: '1d',
      shortLabel: '1D',
      icon: 'barcode',
      title: 'Arahkan Kamera ke Barcode 1D',
      subtitle: 'Posisikan garis barcode mendatar di dalam kotak. Pastikan pencahayaan cukup.',
      hint: `Format 1D aktif: ${hintList}`
    };
  }
  return {
    mode: '2d',
    shortLabel: '2D',
    icon: 'qr-code',
    title: 'Arahkan Kamera ke QR Code / Kode 2D',
    subtitle: 'Posisikan QR Code, Data Matrix, PDF417, atau Aztec di dalam kotak. Pastikan pencahayaan cukup.',
    hint: `Format 2D aktif: ${hintList}`
  };
}

function _ensureScannerModeUI(modal, readerEl) {
  if (!modal || !readerEl || !readerEl.parentNode) return null;
  let bar = document.getElementById('scanner-mode-switcher');
  if (bar) return bar;

  bar = document.createElement('div');
  bar.id = 'scanner-mode-switcher';
  bar.className = 'w-full bg-slate-50 border-y border-slate-200 px-3 py-2.5';
  bar.innerHTML = `
    <div class="grid grid-cols-2 gap-2">
      <button type="button" id="scanner-mode-btn-2d" onclick="switchScannerMode('2d')"
        class="flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs font-bold border transition-all active:scale-95">
        <i data-lucide="qr-code" class="w-4 h-4 shrink-0"></i>
        <span>QR / Kode 2D</span>
      </button>
      <button type="button" id="scanner-mode-btn-1d" onclick="switchScannerMode('1d')"
        class="flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs font-bold border transition-all active:scale-95">
        <i data-lucide="barcode" class="w-4 h-4 shrink-0"></i>
        <span>Barcode 1D</span>
      </button>
    </div>
    <p id="scanner-mode-hint" class="text-[10px] text-slate-500 text-center mt-1.5 leading-snug"></p>
  `;
  readerEl.parentNode.insertBefore(bar, readerEl);
  if (typeof refreshIcons === 'function') refreshIcons(bar);
  return bar;
}

function _updateScannerModeUI(mode, isBusy = false) {
  const modal = document.getElementById('scanner-modal');
  const readerEl = document.getElementById('reader');
  if (!modal) return;

  const cfg = (typeof getSetting === 'function') ? getSetting('scanner_config', {}) : {};
  const meta = _getScannerModeMeta(mode, cfg);

  if (readerEl) {
    _ensureScannerModeUI(modal, readerEl);
    readerEl.style.minHeight = meta.mode === '1d' ? '220px' : '300px';
  }

  const activeCls = 'flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs font-bold border transition-all active:scale-95 bg-blue-600 text-white border-blue-600 shadow-sm';
  const idleCls = 'flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs font-bold border transition-all active:scale-95 bg-white text-slate-600 border-slate-200 hover:bg-slate-100';
  const busyCls = isBusy ? ' opacity-60 pointer-events-none cursor-wait' : '';

  const btn2d = document.getElementById('scanner-mode-btn-2d');
  const btn1d = document.getElementById('scanner-mode-btn-1d');
  if (btn2d) {
    btn2d.className = (meta.mode === '2d' ? activeCls : idleCls) + busyCls;
    btn2d.disabled = Boolean(isBusy);
    btn2d.setAttribute('aria-pressed', String(meta.mode === '2d'));
  }
  if (btn1d) {
    btn1d.className = (meta.mode === '1d' ? activeCls : idleCls) + busyCls;
    btn1d.disabled = Boolean(isBusy);
    btn1d.setAttribute('aria-pressed', String(meta.mode === '1d'));
  }

  const hintEl = document.getElementById('scanner-mode-hint');
  if (hintEl) {
    hintEl.textContent = isBusy
      ? `Mengalihkan kamera ke mode ${meta.mode === '1d' ? 'Barcode 1D' : 'QR / Kode 2D'}...`
      : meta.hint;
  }

  const titleEl = modal.querySelector('h2, h3, h4');
  if (titleEl && /arahkan kamera|qr code|kode 2d|barcode/i.test(titleEl.textContent || '')) {
    titleEl.textContent = meta.title;
  }
  const subEl = Array.from(modal.querySelectorAll('p')).find(
    (p) => p.id !== 'scanner-mode-hint' && /posisikan|kamera belakang|pencahayaan|data matrix|barcode/i.test(p.textContent || '')
  );
  if (subEl) {
    subEl.textContent = meta.subtitle;
  }

  const headerIcon = Array.from(
    modal.querySelectorAll('[data-lucide="qr-code"], [data-lucide="barcode"], [data-lucide="scan-line"], svg.lucide-qr-code, svg.lucide-barcode, svg.lucide-scan-line')
  ).find((el) => !el.closest('button') && !el.closest('#scanner-mode-switcher'));
  if (headerIcon) {
    headerIcon.outerHTML = `<i data-lucide="${meta.icon}" class="w-5 h-5 text-blue-600"></i>`;
    if (typeof refreshIcons === 'function') refreshIcons(modal);
  }
}

async function switchScannerMode(nextMode) {
  const targetMode = _normalizeScannerMode(nextMode);
  if (_scannerSwitching || _scannerStarting) return;
  if (targetMode === _scannerMode && html5QrcodeScanner) return;

  const savedCb = _scannerCallback;
  const savedTarget = _scannerTargetInputId;
  _scannerSwitching = true;
  _saveScannerMode(targetMode);
  _updateScannerModeUI(targetMode, true);

  try {
    if (html5QrcodeScanner) {
      await tutupScanner(true);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    await bukaScanner(savedCb, savedTarget, targetMode);
  } finally {
    _scannerSwitching = false;
    _updateScannerModeUI(_scannerMode, false);
  }
}
window.switchScannerMode = switchScannerMode;

async function bukaScanner(onSuccessCallback = null, targetInputId = null, modeOverride = null) {
  if (_scannerStarting) return;
  if (typeof window === 'undefined' || typeof window.Html5Qrcode === 'undefined') {
    if (typeof toast === 'function') toast('error', 'Library scanner QR Code / Barcode belum termuat.');
    return;
  }

  const cfg = (typeof getSetting === 'function') ? getSetting('scanner_config', {}) : {};
  const activeMode = _normalizeScannerMode(modeOverride || _getSavedScannerMode(cfg));
  _scannerMode = activeMode;
  if (modeOverride === '1d' || modeOverride === '2d') _saveScannerMode(activeMode);

  _scannerCallback = (typeof onSuccessCallback === 'function') ? onSuccessCallback : null;
  _scannerTargetInputId = (typeof targetInputId === 'string' && targetInputId.trim()) ? targetInputId.trim() : null;

  const modal = document.getElementById('scanner-modal');
  const readerEl = document.getElementById('reader');
  if (!modal || !readerEl) return;

  modal.classList.remove('hidden');
  modal.style.display = 'flex';
  activeModal = 'scanner-modal';
  _scannerStarting = true;

  _ensureScannerModeUI(modal, readerEl);
  _updateScannerModeUI(activeMode, true);
  if (typeof refreshIcons === 'function') refreshIcons(modal);

  const fps = activeMode === '1d'
    ? Number(cfg.fps_1d || cfg.fps || 15)
    : Number(cfg.fps || 12);
  const aspectRatio = activeMode === '1d'
    ? Number(cfg.aspect_ratio_1d || 1.5)
    : Number(cfg.aspect_ratio || 1.0);
  const facingMode = String(cfg.facing_mode || 'environment');
  const { values: formatsToSupport } = _getFormatsForMode(activeMode, cfg);

  const qrboxFn = (viewfinderWidth, viewfinderHeight) => {
    const vw = Number(viewfinderWidth || 300);
    const vh = Number(viewfinderHeight || 300);
    const maxW = Math.max(50, vw - 16);
    const maxH = Math.max(50, vh - 16);

    if (activeMode === '1d') {
      const cfgW = Number(cfg.qrbox_1d_width || cfg.qrbox_width || 0);
      const cfgH = Number(cfg.qrbox_1d_height || cfg.qrbox_height || 0);
      const preferredW = cfgW > 0 ? cfgW : Math.round(vw * 0.88);
      const preferredH = cfgH > 0 ? cfgH : Math.round(Math.min(136, Math.max(96, vh * 0.42)));
      const width = Math.min(maxW, Math.max(Math.min(200, maxW), preferredW));
      const height = Math.min(maxH, Math.max(Math.min(84, maxH), preferredH));
      return { width, height };
    }

    const minEdge = Math.min(vw, vh);
    const maxEdge = Math.max(50, minEdge - 16);
    const cfgSize = Number(cfg.qrbox_size || 0);
    const preferred = cfgSize > 0 ? cfgSize : Math.round(minEdge * 0.72);
    const size = Math.min(maxEdge, Math.max(Math.min(180, maxEdge), Math.min(280, preferred)));
    return { width: size, height: size };
  };

  try {
    if (html5QrcodeScanner) {
      await tutupScanner(true);
    }

    const initConfig = formatsToSupport.length
      ? { formatsToSupport, verbose: false }
      : { verbose: false };
    html5QrcodeScanner = new window.Html5Qrcode('reader', initConfig);

    await html5QrcodeScanner.start(
      { facingMode },
      {
        fps,
        qrbox: qrboxFn,
        aspectRatio
      },
      async (decodedText, decodedResult) => {
        const cleanCode = String(decodedText || '').trim();
        if (!cleanCode) return;

        const formatName = decodedResult && decodedResult.result && decodedResult.result.format
          ? String(decodedResult.result.format.formatName || '')
          : '';
        const modeUsed = _scannerMode;

        _playScannerBeep();
        const cb = _scannerCallback;
        const tId = _scannerTargetInputId;

        await tutupScanner(false);

        if (tId) {
          const targetEl = document.getElementById(tId);
          if (targetEl) {
            targetEl.value = cleanCode;
            targetEl.dispatchEvent(new Event('input', { bubbles: true }));
            targetEl.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }
        if (typeof cb === 'function') {
          cb(cleanCode);
        }
        window.dispatchEvent(new CustomEvent('barcodeScanned', {
          detail: { code: cleanCode, mode: modeUsed, format: formatName }
        }));
        const label = modeUsed === '1d' ? '1D' : '2D';
        if (typeof toast === 'function') toast('success', `Resi terbaca (${label}): ${cleanCode}`);
      },
      () => {
        // Error decode per frame diabaikan agar scanner berjalan mulus
      }
    );
  } catch (err) {
    console.warn('[produk-scanner] Gagal membuka kamera:', err);
    await tutupScanner(false);
    const msg = /permission|notallowed/i.test(String(err))
      ? 'Izin kamera ditolak. Aktifkan akses kamera di pengaturan browser Anda.'
      : `Tidak dapat mengakses kamera untuk mode ${activeMode === '1d' ? 'Barcode 1D' : 'QR / Kode 2D'}.`;
    if (typeof toast === 'function') toast('error', msg, 3500);
  } finally {
    _scannerStarting = false;
    _updateScannerModeUI(_scannerMode, false);
  }
}
async function tutupScanner(keepModalOpen = false) {
  if (html5QrcodeScanner) {
    const instance = html5QrcodeScanner;
    html5QrcodeScanner = null;
    try {
      if (instance.isScanning) {
        await instance.stop();
      }
    } catch (_) {}
    try {
      await instance.clear();
    } catch (_) {}
  }

  if (!keepModalOpen) {
    const modal = document.getElementById('scanner-modal');
    if (modal) {
      modal.classList.add('hidden');
      modal.style.display = 'none';
    }
    if (activeModal === 'scanner-modal') activeModal = null;
    _scannerCallback = null;
    _scannerTargetInputId = null;
  }
}

const openBarcodeScanner = bukaScanner;
const startScanner = bukaScanner;