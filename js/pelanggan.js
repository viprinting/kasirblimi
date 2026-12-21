// ============================================================================
// js/pelanggan.js
// Manajemen pelanggan (biasa & toko), modal/inline selector, batas jumlah toko
// dari app_settings, toggleStatusToko, dan perhitungan harga getHargaBerlaku.
// ============================================================================

let _pelangganModalTargetInputId = null;
let _pelangganModalOnSelect = null;
let _pelangganModalFilterMode = 'semua'; // 'semua' | 'toko' | 'biasa'

// ============================================================================
// HELPER KONFIGURASI BATAS PELANGGAN TOKO & NORMALISASI
// ============================================================================
function getMaxPelangganToko() {
  if (typeof getSetting !== 'function') return 10;
  const direct = getSetting('max_pelanggan_toko', null);
  if (typeof direct === 'number' && Number.isFinite(direct) && direct > 0) {
    return Math.trunc(direct);
  }
  if (typeof direct === 'string' && /^\d+$/.test(direct.trim())) {
    const parsedDirect = parseInt(direct.trim(), 10);
    if (parsedDirect > 0) return parsedDirect;
  }
  const nested = getSetting('batas_pelanggan_toko.max_toko', 10);
  const parsedNested = Number(nested);
  return (Number.isFinite(parsedNested) && parsedNested > 0) ? Math.trunc(parsedNested) : 10;
}

function _getPesanTokoPenuh(maxToko) {
  if (typeof getSetting === 'function') {
    const customMsg = getSetting('batas_pelanggan_toko.pesan_penuh', '');
    if (customMsg) return String(customMsg);
  }
  return `Maksimal hanya ${maxToko} pelanggan yang bisa dijadikan TOKO.`;
}

function generateKodeToko(nama) {
  const base = String(nama || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return base || `toko_${Date.now()}`;
}

function _normalizePelangganRow(row) {
  if (!row || typeof row !== 'object') return null;
  const nama = String(row.nama ?? '').trim();
  if (!nama) return null;
  const isToko = Boolean(row.is_toko);
  const kodeToko = row.kode_toko ? String(row.kode_toko).trim().toLowerCase() : (isToko ? generateKodeToko(nama) : null);
  return {
    ...row,
    id: row.id,
    nama,
    is_toko: isToko,
    kode_toko: kodeToko
  };
}

function _syncPelangganAliases(rows) {
  const normalized = (Array.isArray(rows) ? rows : [])
    .map(_normalizePelangganRow)
    .filter(Boolean)
    .sort((a, b) => a.nama.localeCompare(b.nama, 'id', { sensitivity: 'base' }));

  dataPelangganGlobal = normalized;
  pelangganList = normalized;
  allCustomers = normalized;

  if (activePelangganObj) {
    const refreshed = getPelangganByName(activePelangganObj.nama);
    if (refreshed) activePelangganObj = refreshed;
  }

  window.dispatchEvent(new CustomEvent('pelangganUpdated', { detail: { pelanggan: normalized } }));
  return normalized;
}

function getPelangganByName(nama) {
  const needle = String(nama || '').trim().toUpperCase();
  if (!needle) return null;
  return (dataPelangganGlobal || []).find((p) => String(p.nama || '').trim().toUpperCase() === needle) || null;
}

function getPelangganTokoList() {
  return (dataPelangganGlobal || []).filter((p) => Boolean(p.is_toko));
}

function getActiveTokoCount() {
  return getPelangganTokoList().length;
}

function formatNamaPelangganDenganInisial(nama, shopObj = null) {
  const clean = String(nama || '').trim();
  if (!clean || clean === '-') return clean;

  const shop = shopObj || activeShopConfig || (typeof getShopConfig === 'function' ? getShopConfig() : null);
  if (!shop || shop.pakai_inisial_pelanggan === false || !shop.inisial) {
    return clean;
  }

  const tag = `(${String(shop.inisial).trim().toUpperCase()})`;
  if (clean.toUpperCase().endsWith(tag)) return clean;
  if (/\([A-Z0-9]{1,3}\)\s*$/i.test(clean)) return clean;
  return `${clean} ${tag}`;
}

// ============================================================================
// PERHITUNGAN HARGA BERLAKU (JSONB harga_toko -> fallback harga_jual_umum)
// ============================================================================
function parseHargaTokoMap(hargaTokoRaw) {
  if (!hargaTokoRaw) return {};
  if (typeof hargaTokoRaw === 'object' && !Array.isArray(hargaTokoRaw)) {
    return { ...hargaTokoRaw };
  }
  if (typeof hargaTokoRaw === 'string') {
    try {
      const parsed = JSON.parse(hargaTokoRaw);
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (_) {
      return {};
    }
  }
  return {};
}

function getHargaBerlaku(productObj, pelangganObj = null) {
  if (!productObj || typeof productObj !== 'object') return 0;

  const fallbackUmum = Number(
    productObj.harga_jual_umum ??
    productObj.harga_umum ??
    productObj.harga ??
    0
  );
  const safeUmum = Number.isFinite(fallbackUmum) ? Math.max(0, Math.round(fallbackUmum)) : 0;

  const cust = (pelangganObj === undefined || pelangganObj === null)
    ? activePelangganObj
    : (typeof pelangganObj === 'string' ? getPelangganByName(pelangganObj) : pelangganObj);

  if (cust && cust.is_toko && cust.kode_toko) {
    const map = parseHargaTokoMap(productObj.harga_toko);
    const kode = String(cust.kode_toko).trim().toLowerCase();
    const matchedKey = Object.keys(map).find((k) => String(k).trim().toLowerCase() === kode);
    if (matchedKey !== undefined && map[matchedKey] !== null && map[matchedKey] !== '') {
      const special = Number(map[matchedKey]);
      if (Number.isFinite(special) && special >= 0) {
        return Math.round(special);
      }
    }
  }

  return safeUmum;
}

// ============================================================================
// FETCH DATA PELANGGAN DARI SUPABASE (CHUNKED, TANPA BATAS 1.000 BARIS)
// ============================================================================
let _pelangganFetchPromise = null;
let _pelangganHasLoaded = false;

async function fetchPelanggan(options = {}) {
  if (!supabaseClient) return dataPelangganGlobal || [];

  if (_pelangganFetchPromise) {
    if (options.showLoading && typeof showLoading === 'function') {
      showLoading('Memuat pelanggan...');
    }
    try {
      return await _pelangganFetchPromise;
    } finally {
      if (options.showLoading && typeof hideLoading === 'function') {
        hideLoading();
      }
    }
  }

  const limit = Number((typeof getSetting === 'function' ? getSetting('ui_config.chunk_fetch_limit', 1000) : 1000) || 1000);

  if (options.showLoading && typeof showLoading === 'function') {
    showLoading('Memuat pelanggan...');
  }

  _pelangganFetchPromise = (async () => {
    let allRows = [];
    let from = 0;
    let hadError = false;

    while (true) {
      const { data, error } = await supabaseClient
        .from('pelanggan')
        .select('*')
        .order('nama', { ascending: true })
        .range(from, from + limit - 1);

      if (error) {
        hadError = true;
        console.warn('[pelanggan] Gagal fetch:', error);
        if (!options.silent && typeof toast === 'function') {
          toast('error', `Gagal memuat pelanggan: ${error.message}`);
        }
        break;
      }

      if (!Array.isArray(data) || data.length === 0) break;
      allRows = allRows.concat(data);
      if (data.length < limit) break;
      from += limit;
    }

    if (hadError && allRows.length === 0) {
      return dataPelangganGlobal || [];
    }

    if (!hadError) {
      _pelangganHasLoaded = true;
    }
    return _syncPelangganAliases(allRows);
  })();

  try {
    return await _pelangganFetchPromise;
  } finally {
    _pelangganFetchPromise = null;
    if (options.showLoading && typeof hideLoading === 'function') {
      hideLoading();
    }
  }
}
const loadPelanggan = fetchPelanggan;

// ============================================================================
// MODAL DAFTAR PELANGGAN (#modalPelanggan)
// ============================================================================
async function openModalPelanggan(targetInputId = null, onSelectCallback = null) {
  _pelangganModalTargetInputId = (typeof targetInputId === 'string' && targetInputId.trim()) ? targetInputId.trim() : null;
  _pelangganModalOnSelect = (typeof onSelectCallback === 'function') ? onSelectCallback : null;

  if (!dataPelangganGlobal.length) {
    await fetchPelanggan({ showLoading: true });
  }

  const modal = document.getElementById('modalPelanggan');
  const searchInput = document.getElementById('searchModalPelanggan');
  if (!modal) return;

  modal.classList.remove('hidden');
  modal.style.display = 'flex';
  activeModal = 'modalPelanggan';

  if (searchInput) {
    const existingInput = _pelangganModalTargetInputId ? document.getElementById(_pelangganModalTargetInputId) : null;
    searchInput.value = existingInput && existingInput.value ? existingInput.value : '';
    setTimeout(() => searchInput.focus(), 80);
  }

  filterModalPelanggan();
  if (typeof refreshIcons === 'function') refreshIcons(modal);
}

function closeModalPelanggan() {
  const modal = document.getElementById('modalPelanggan');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.style.display = 'none';
  if (activeModal === 'modalPelanggan') activeModal = null;
}

function setFilterModeModalPelanggan(mode = 'semua') {
  _pelangganModalFilterMode = ['semua', 'toko', 'biasa'].includes(mode) ? mode : 'semua';
  filterModalPelanggan();
}

function filterModalPelanggan() {
  const searchInput = document.getElementById('searchModalPelanggan');
  const listEl = document.getElementById('listDaftarPelanggan');
  const btnManual = document.getElementById('btn-manual-pelanggan');
  const manualText = document.getElementById('manual-text-pelanggan');
  if (!listEl) return;

  const query = String(searchInput?.value || '').trim();
  const qLower = query.toLowerCase();

  let items = (dataPelangganGlobal || []).filter((p) => {
    if (_pelangganModalFilterMode === 'toko' && !p.is_toko) return false;
    if (_pelangganModalFilterMode === 'biasa' && p.is_toko) return false;
    if (!qLower) return true;
    return (
      String(p.nama || '').toLowerCase().includes(qLower) ||
      String(p.kode_toko || '').toLowerCase().includes(qLower)
    );
  });

  if (!items.length) {
    listEl.innerHTML = [
      '<li class="py-8 px-4 text-center text-xs font-medium text-slate-400">',
      query
        ? `Pelanggan "${escapeHtml(query)}" belum terdaftar. Klik tombol di bawah untuk menggunakannya.`
        : 'Belum ada data pelanggan.',
      '</li>'
    ].join('\n');
  } else {
    listEl.innerHTML = items.map((p) => {
      const isSelected = activePelangganObj && String(activePelangganObj.id) === String(p.id);
      const badge = p.is_toko
        ? `<span class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 border border-amber-200 text-[9px] font-extrabold uppercase shrink-0">TOKO${p.kode_toko ? ' • ' + escapeHtml(p.kode_toko) : ''}</span>`
        : '<span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[9px] font-bold uppercase shrink-0">Umum</span>';

      return [
        '<li>',
        `  <button type="button" onclick="pilihPelangganDariModal('${escapeAttr(p.nama)}')" class="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-left transition-all ${isSelected ? 'bg-blue-50 border border-blue-200' : 'hover:bg-slate-50 border border-transparent'}">`,
        '    <div class="min-w-0">',
        `      <p class="text-sm font-bold text-slate-800 truncate">${escapeHtml(p.nama)}</p>`,
        '    </div>',
        `    ${badge}`,
        '  </button>',
        '</li>'
      ].join('\n');
    }).join('\n');
  }

  const exactMatch = query && (dataPelangganGlobal || []).some(
    (p) => String(p.nama || '').trim().toLowerCase() === qLower
  );

  if (btnManual && manualText) {
    if (query && !exactMatch) {
      manualText.textContent = query.toUpperCase();
      btnManual.classList.remove('hidden');
    } else {
      btnManual.classList.add('hidden');
    }
  }
}

function _applySelectedPelanggan(pelangganObj) {
  activePelangganObj = pelangganObj || null;

  const fallbackTarget = _pelangganModalTargetInputId || 'pelanggan';
  const targetInput = document.getElementById(fallbackTarget) || document.getElementById('input-pelanggan');
  if (targetInput && pelangganObj) {
    targetInput.value = pelangganObj.nama;
    targetInput.dispatchEvent(new Event('change', { bubbles: true }));
  }

  if (typeof _pelangganModalOnSelect === 'function') {
    _pelangganModalOnSelect(pelangganObj);
  }

  window.dispatchEvent(new CustomEvent('activePelangganChanged', {
    detail: { pelanggan: pelangganObj }
  }));
}

function pilihPelangganDariModal(nama) {
  const found = getPelangganByName(nama) || { id: null, nama: String(nama || '').trim().toUpperCase(), is_toko: false, kode_toko: null };
  _applySelectedPelanggan(found);
  closeModalPelanggan();
  if (typeof toast === 'function') {
    toast('info', found.is_toko ? `Pelanggan TOKO: ${found.nama}` : `Pelanggan: ${found.nama}`);
  }
}

async function pilihPelangganManual() {
  const searchInput = document.getElementById('searchModalPelanggan');
  const rawName = String(searchInput?.value || '').trim().toUpperCase();
  if (!rawName) return;

  const existing = getPelangganByName(rawName);
  if (existing) {
    pilihPelangganDariModal(existing.nama);
    return;
  }

  // Tawarkan simpan sebagai pelanggan biasa atau gunakan langsung
  let shouldSave = true;
  if (window.Swal && typeof window.Swal.fire === 'function') {
    const res = await window.Swal.fire({
      title: 'Pelanggan Baru',
      html: `Tambahkan <b>${escapeHtml(rawName)}</b> ke daftar pelanggan?`,
      icon: 'question',
      showDenyButton: true,
      showCancelButton: true,
      confirmButtonText: 'Simpan & Gunakan',
      denyButtonText: 'Pakai Saja',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#2563eb',
      denyButtonColor: '#64748b',
      customClass: { popup: 'rounded-3xl' }
    });
    if (res.isDismissed) return;
    shouldSave = res.isConfirmed;
  }

  if (shouldSave && supabaseClient) {
    const created = await tambahPelangganBaru({ nama: rawName, is_toko: false, silentToast: true });
    if (created) {
      _applySelectedPelanggan(created);
      closeModalPelanggan();
      if (typeof toast === 'function') toast('success', `Pelanggan "${created.nama}" ditambahkan & dipilih.`);
      return;
    }
  }

  _applySelectedPelanggan({ id: null, nama: rawName, is_toko: false, kode_toko: null });
  closeModalPelanggan();
}

// ============================================================================
// PENCARIAN PELANGGAN INLINE (AUTOCOMPLETE INPUT KASIR)
// ============================================================================
function filterPelangganInline(inputEl, dropdownId = 'dropdown-pelanggan-inline', _skipAutoFetch = false) {
  const dropdown = document.getElementById(dropdownId);
  if (!dropdown || !inputEl) return;

  const hasData = Array.isArray(dataPelangganGlobal) && dataPelangganGlobal.length > 0;
  if (!hasData && !_pelangganHasLoaded && !_skipAutoFetch && typeof supabaseClient !== 'undefined' && supabaseClient) {
    dropdown.innerHTML = `<div class="p-3 text-xs text-slate-400 text-center">Memuat daftar pelanggan...</div>`;
    dropdown.classList.remove('hidden');

    if (!inputEl.dataset.pelangganWaiting) {
      inputEl.dataset.pelangganWaiting = '1';
      fetchPelanggan({ silent: true })
        .catch(() => {})
        .then(() => {
          delete inputEl.dataset.pelangganWaiting;
          if (document.activeElement === inputEl || !dropdown.classList.contains('hidden')) {
            filterPelangganInline(inputEl, dropdownId, true);
          }
        });
    }
    return;
  }

  const query = String(inputEl.value || '').trim().toLowerCase();
  const matches = (dataPelangganGlobal || [])
    .filter((p) => !query || String(p.nama || '').toLowerCase().includes(query) || String(p.kode_toko || '').toLowerCase().includes(query))
    .slice(0, 12);

  if (!matches.length) {
    dropdown.innerHTML = `<div class="p-3 text-xs text-slate-400 text-center">Tidak ditemukan. Enter untuk pakai nama baru.</div>`;
    dropdown.classList.remove('hidden');
    return;
  }

  dropdown.innerHTML = matches.map((p) => {
    const badge = p.is_toko
      ? '<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-[9px] font-black uppercase">TOKO</span>'
      : '';
    return [
      `<button type="button" onmousedown="event.preventDefault(); selectPelangganInline('${escapeAttr(p.nama)}', '${escapeAttr(inputEl.id)}', '${escapeAttr(dropdownId)}')" class="w-full flex items-center justify-between gap-2 px-3 py-2 text-left hover:bg-blue-50 transition-colors border-b border-slate-100 last:border-b-0">`,
      `  <span class="text-xs font-bold text-slate-800 truncate">${escapeHtml(p.nama)}</span>`,
      `  ${badge}`,
      '</button>'
    ].join('\n');
  }).join('\n');
  dropdown.classList.remove('hidden');
}

if (typeof document !== 'undefined' && !window._kasirvipPelangganPreloadBound) {
  window._kasirvipPelangganPreloadBound = true;

  const _maybePreloadPelanggan = () => {
    if (typeof supabaseClient === 'undefined' || !supabaseClient) return;
    if ((Array.isArray(dataPelangganGlobal) && dataPelangganGlobal.length > 0) || _pelangganHasLoaded || _pelangganFetchPromise) return;
    fetchPelanggan({ silent: true }).catch(() => {});
  };

  document.addEventListener('focusin', (e) => {
    const target = e.target;
    if (!target || target.tagName !== 'INPUT') return;
    if (target.id === 'pelanggan' || String(target.getAttribute('oninput') || '').includes('filterPelangganInline')) {
      _maybePreloadPelanggan();
    }
  });

  const _preloadIfShopReady = () => {
    const sel = document.getElementById('shop-selector');
    if (sel && sel.style.display !== 'none') return;
    _maybePreloadPelanggan();
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(_preloadIfShopReady, 150));
  } else {
    setTimeout(_preloadIfShopReady, 150);
  }
}
function selectPelangganInline(nama, inputId = 'pelanggan', dropdownId = 'dropdown-pelanggan-inline') {
  const found = getPelangganByName(nama) || { id: null, nama: String(nama || '').trim().toUpperCase(), is_toko: false, kode_toko: null };
  activePelangganObj = found;

  const inputEl = document.getElementById(inputId);
  if (inputEl) {
    inputEl.value = found.nama;
    inputEl.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const dropdown = document.getElementById(dropdownId);
  if (dropdown) dropdown.classList.add('hidden');

  window.dispatchEvent(new CustomEvent('activePelangganChanged', {
    detail: { pelanggan: found }
  }));
}

function clearActivePelanggan(inputId = 'pelanggan') {
  activePelangganObj = null;
  const inputEl = document.getElementById(inputId);
  if (inputEl) inputEl.value = '';
  window.dispatchEvent(new CustomEvent('activePelangganChanged', {
    detail: { pelanggan: null }
  }));
}

// ============================================================================
// TAMBAH PELANGGAN BARU (CEK BATAS max_pelanggan_toko DARI app_settings)
// ============================================================================
async function tambahPelangganBaru(options = {}) {
  const nama = String(options.nama || '').trim().toUpperCase();
  const wantToko = Boolean(options.is_toko);
  const maxToko = getMaxPelangganToko();

  if (!nama) {
    if (typeof toast === 'function') toast('warning', 'Nama pelanggan wajib diisi.');
    return null;
  }

  const dup = getPelangganByName(nama);
  if (dup) {
    if (!options.silentToast && typeof toast === 'function') {
      toast('warning', `Pelanggan "${nama}" sudah terdaftar.`);
    }
    return dup;
  }

  if (wantToko) {
    const currentTokoCount = getActiveTokoCount();
    if (currentTokoCount >= maxToko) {
      const msg = _getPesanTokoPenuh(maxToko);
      if (window.Swal) {
        await window.Swal.fire({ icon: 'warning', title: 'Batas Pelanggan TOKO Tercapai', text: msg, confirmButtonColor: '#2563eb' });
      } else if (typeof toast === 'function') {
        toast('warning', msg, 3500);
      }
      return null;
    }
  }

  if (!supabaseClient) {
    if (typeof toast === 'function') toast('error', 'Tidak dapat menyimpan pelanggan saat offline.');
    return null;
  }

  const kodeToko = wantToko
    ? generateKodeToko(options.kode_toko || nama)
    : null;

  try {
    if (typeof showLoading === 'function') showLoading('Menyimpan pelanggan...');
    const { data, error } = await supabaseClient
      .from('pelanggan')
      .insert([{ nama, is_toko: wantToko, kode_toko: kodeToko }])
      .select()
      .single();

    if (error) {
      if (typeof toast === 'function') toast('error', `Gagal menyimpan pelanggan: ${error.message}`);
      return null;
    }

    const saved = _normalizePelangganRow(data);
    _syncPelangganAliases([...dataPelangganGlobal, saved]);
    if (!options.silentToast && typeof toast === 'function') {
      toast('success', `Pelanggan "${saved.nama}" berhasil ditambahkan.`);
    }
    return saved;
  } finally {
    if (typeof hideLoading === 'function') hideLoading();
  }
}

async function showModalTambahPelanggan(defaultIsToko = false) {
  const maxToko = getMaxPelangganToko();
  const tokoCount = getActiveTokoCount();
  const tokoPenuh = tokoCount >= maxToko;

  if (window.Swal && typeof window.Swal.fire === 'function') {
    const { value: formValues } = await window.Swal.fire({
      title: 'Tambah Pelanggan Baru',
      html: [
        '<div class="text-left space-y-3 mt-2">',
        '  <div>',
        '    <label class="block text-[11px] font-bold text-slate-500 uppercase mb-1">Nama Pelanggan</label>',
        '    <input id="swal-plg-nama" type="text" class="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm font-bold uppercase outline-none focus:ring-2 focus:ring-blue-500" placeholder="Nama lengkap / nama toko">',
        '  </div>',
        '  <label class="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">',
        `    <input id="swal-plg-toko" type="checkbox" class="mt-0.5 w-4 h-4 accent-amber-500" ${defaultIsToko && !tokoPenuh ? 'checked' : ''} ${tokoPenuh ? 'disabled' : ''}>`,
        '    <span class="text-xs leading-snug">',
        '      <strong class="block text-slate-700">Status Pelanggan TOKO (Harga Khusus)</strong>',
        `      <span class="text-slate-500">Terpakai ${tokoCount} / ${maxToko} slot${tokoPenuh ? ' (Penuh)' : ''}</span>`,
        '    </span>',
        '  </label>',
        '  <div id="swal-plg-kode-wrap" class="hidden">',
        '    <label class="block text-[11px] font-bold text-slate-500 uppercase mb-1">Kode Toko (Opsional)</label>',
        '    <input id="swal-plg-kode" type="text" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-mono outline-none focus:ring-2 focus:ring-amber-400" placeholder="otomatis dari nama">',
        '  </div>',
        '</div>'
      ].join('\n'),
      didOpen: () => {
        const chk = document.getElementById('swal-plg-toko');
        const wrap = document.getElementById('swal-plg-kode-wrap');
        if (chk && wrap) {
          const syncWrap = () => wrap.classList.toggle('hidden', !chk.checked);
          chk.addEventListener('change', syncWrap);
          syncWrap();
        }
        const namaInput = document.getElementById('swal-plg-nama');
        if (namaInput) namaInput.focus();
      },
      focusConfirm: false,
      showCancelButton: true,
      confirmButtonText: 'Simpan',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#2563eb',
      customClass: { popup: 'rounded-3xl' },
      preConfirm: () => {
        const nama = String(document.getElementById('swal-plg-nama')?.value || '').trim().toUpperCase();
        const isToko = Boolean(document.getElementById('swal-plg-toko')?.checked);
        const kode = String(document.getElementById('swal-plg-kode')?.value || '').trim();
        if (!nama) {
          window.Swal.showValidationMessage('Nama pelanggan wajib diisi.');
          return false;
        }
        return { nama, is_toko: isToko, kode_toko: kode };
      }
    });

    if (formValues) {
      return tambahPelangganBaru(formValues);
    }
    return null;
  }

  const nama = window.prompt('Nama pelanggan baru:');
  if (!nama) return null;
  return tambahPelangganBaru({ nama, is_toko: defaultIsToko });
}

// ============================================================================
// TOGGLE STATUS TOKO (DENGAN VALIDASI BATAS max_pelanggan_toko)
// ============================================================================
async function toggleStatusToko(pelangganId, forceNextState = null) {
  const target = (dataPelangganGlobal || []).find((p) => String(p.id) === String(pelangganId));
  if (!target) {
    if (typeof toast === 'function') toast('error', 'Data pelanggan tidak ditemukan.');
    return false;
  }

  const nextState = (forceNextState === null || forceNextState === undefined)
    ? !Boolean(target.is_toko)
    : Boolean(forceNextState);

  const maxToko = getMaxPelangganToko();
  if (nextState && !target.is_toko) {
    const currentCount = getActiveTokoCount();
    if (currentCount >= maxToko) {
      const msg = _getPesanTokoPenuh(maxToko);
      if (window.Swal) {
        await window.Swal.fire({ icon: 'warning', title: 'Batas Pelanggan TOKO Tercapai', text: msg, confirmButtonColor: '#2563eb' });
      } else if (typeof toast === 'function') {
        toast('warning', msg, 3500);
      }
      return false;
    }
  }

  if (!supabaseClient) {
    if (typeof toast === 'function') toast('error', 'Perangkat sedang offline.');
    return false;
  }

  const nextKode = nextState
    ? (target.kode_toko || generateKodeToko(target.nama))
    : target.kode_toko;

  try {
    if (typeof showLoading === 'function') showLoading('Memperbarui status...');
    const { data, error } = await supabaseClient
      .from('pelanggan')
      .update({ is_toko: nextState, kode_toko: nextKode })
      .eq('id', target.id)
      .select()
      .single();

    if (error) {
      if (typeof toast === 'function') toast('error', `Gagal memperbarui status toko: ${error.message}`);
      return false;
    }

    const updated = _normalizePelangganRow(data);
    const nextList = dataPelangganGlobal.map((p) => (String(p.id) === String(updated.id) ? updated : p));
    _syncPelangganAliases(nextList);

    if (typeof toast === 'function') {
      toast('success', updated.is_toko
        ? `"${updated.nama}" sekarang berstatus TOKO (${updated.kode_toko}).`
        : `"${updated.nama}" dikembalikan ke pelanggan biasa.`
      );
    }
    return updated;
  } finally {
    if (typeof hideLoading === 'function') hideLoading();
  }
}

// ============================================================================
// RENDER PANEL KELOLA PELANGGAN INLINE (ADMIN / TAB PELANGGAN)
// ============================================================================
function renderPelangganAdminView(containerId = 'menu-container', filterQuery = '', filterMode = 'semua') {
  const container = document.getElementById(containerId);
  if (!container) return;

  const maxToko = getMaxPelangganToko();
  const tokoCount = getActiveTokoCount();
  const q = String(filterQuery || '').trim().toLowerCase();

  const list = (dataPelangganGlobal || []).filter((p) => {
    if (filterMode === 'toko' && !p.is_toko) return false;
    if (filterMode === 'biasa' && p.is_toko) return false;
    if (!q) return true;
    return String(p.nama || '').toLowerCase().includes(q) || String(p.kode_toko || '').toLowerCase().includes(q);
  });

  const rowsHtml = list.length
    ? list.map((p) => {
        const toggleClasses = p.is_toko
          ? 'bg-amber-500 text-white hover:bg-amber-600'
          : 'bg-slate-100 text-slate-600 hover:bg-amber-50 hover:text-amber-700 border border-slate-200';
        return [
          '<div class="flex items-center justify-between gap-3 p-3.5 rounded-2xl bg-white border border-slate-200/80 shadow-sm">',
          '  <div class="min-w-0">',
          `    <p class="text-sm font-bold text-slate-800 truncate">${escapeHtml(p.nama)}</p>`,
          `    <p class="text-[11px] font-medium text-slate-400 mt-0.5">${p.is_toko ? 'Kode Toko: <span class="font-mono text-amber-700 font-bold">' + escapeHtml(p.kode_toko || '-') + '</span>' : 'Pelanggan Umum'}</p>`,
          '  </div>',
          `  <button type="button" onclick="toggleStatusToko(${String(JSON.stringify(p.id ?? '')).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/'/g,'&#39;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}).then(() => renderPelangganAdminView('${escapeAttr(containerId)}', document.getElementById('search-pelanggan-inline')?.value || '', '${escapeAttr(filterMode)}'))" class="px-3 py-1.5 rounded-xl text-[11px] font-bold transition-all active:scale-95 shrink-0 ${toggleClasses}">`,
          `    ${p.is_toko ? 'TOKO Aktif' : 'Jadikan TOKO'}`,
          '  </button>',
          '</div>'
        ].join('\n');
      }).join('\n')
    : '<div class="p-8 text-center text-xs font-medium text-slate-400 bg-white rounded-2xl border border-dashed border-slate-200">Tidak ada pelanggan yang cocok.</div>';

  container.innerHTML = [
    '<div class="space-y-4">',
    '  <div class="modern-card p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">',
    '    <div>',
    '      <h2 class="text-lg font-black text-slate-800">Kelola Pelanggan</h2>',
    `      <p class="text-xs text-slate-500 mt-0.5">Total: <b>${dataPelangganGlobal.length}</b> pelanggan • Slot TOKO: <b>${tokoCount} / ${maxToko}</b></p>`,
    '    </div>',
    `    <button type="button" onclick="showModalTambahPelanggan(false).then((ok) => { if (ok) renderPelangganAdminView('${escapeAttr(containerId)}', document.getElementById('search-pelanggan-inline')?.value || '', '${escapeAttr(filterMode)}'); })" class="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-lg shadow-blue-500/20 active:scale-95 transition-all flex items-center justify-center gap-2 shrink-0">`,
    '      <i data-lucide="user-plus" class="w-4 h-4"></i>',
    '      <span>Tambah Pelanggan</span>',
    '    </button>',
    '  </div>',
    '  <div class="modern-card p-3 sm:p-4 space-y-3">',
    '    <div class="flex flex-col sm:flex-row gap-2">',
    '      <div class="relative flex-1">',
    '        <i data-lucide="search" class="absolute left-3 top-3 w-4 h-4 text-slate-400"></i>',
    `        <input type="text" id="search-pelanggan-inline" value="${escapeAttr(filterQuery)}" oninput="renderPelangganAdminView('${escapeAttr(containerId)}', this.value, '${escapeAttr(filterMode)}')" placeholder="Cari nama atau kode toko..." class="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm outline-none focus:ring-2 focus:ring-blue-500">`,
    '      </div>',
    '      <div class="flex gap-1.5">',
    `        <button type="button" onclick="renderPelangganAdminView('${escapeAttr(containerId)}', document.getElementById('search-pelanggan-inline')?.value || '', 'semua')" class="px-3 py-2 rounded-xl text-xs font-bold ${filterMode === 'semua' ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-600'}">Semua</button>`,
    `        <button type="button" onclick="renderPelangganAdminView('${escapeAttr(containerId)}', document.getElementById('search-pelanggan-inline')?.value || '', 'toko')" class="px-3 py-2 rounded-xl text-xs font-bold ${filterMode === 'toko' ? 'bg-amber-500 text-white' : 'bg-slate-100 text-slate-600'}">TOKO</button>`,
    `        <button type="button" onclick="renderPelangganAdminView('${escapeAttr(containerId)}', document.getElementById('search-pelanggan-inline')?.value || '', 'biasa')" class="px-3 py-2 rounded-xl text-xs font-bold ${filterMode === 'biasa' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600'}">Umum</button>`,
    '      </div>',
    '    </div>',
    `    <div class="space-y-2">${rowsHtml}</div>`,
    '  </div>',
    '</div>'
  ].join('\n');

  if (typeof refreshIcons === 'function') refreshIcons(container);
}