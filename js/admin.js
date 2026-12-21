// ============================================================================
// js/admin.js
// Kelola Stok & Harga multi-toko (cascade update kategori), Kelola Pelanggan
// (cascade update nama/warna), openModalTambahBarang, cekNamaBarang,
// simpanBarangBaru, dan paksaUpdateSemuaPerangkat.
// ============================================================================

const _admState = {
  stokRows: [],
  pelangganRows: [],
  stokSearch: '',
  stokKategoriFilter: '',
  stokShopFilter: '',
  pelangganSearch: '',
  stokSearchTimer: null,
  pelangganSearchTimer: null,
  isSaving: false,
  editStokRow: null,
  editPelangganRow: null
};

function _admEsc(v) {
  if (typeof escapeHtml === 'function') return escapeHtml(v);
  return String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function _admAttr(v) {
  if (typeof escapeAttr === 'function') return escapeAttr(v);
  return _admEsc(v).replace(/`/g, '&#96;');
}
function _admJsArg(v) {
  return _admAttr(String(v ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
}
function _admRp(v, prefix = true) {
  if (typeof formatRupiah === 'function') return formatRupiah(v, prefix);
  const n = Math.round(Number(v || 0));
  return (prefix ? 'Rp ' : '') + n.toLocaleString('id-ID');
}
function _admUnmask(v) {
  if (typeof unmask === 'function') return unmask(v);
  return parseInt(String(v ?? '').replace(/[^0-9-]/g, ''), 10) || 0;
}
function _admMask(el) {
  if (typeof maskNominal === 'function') return maskNominal(el);
  if (el && typeof el === 'object' && 'value' in el) {
    const n = _admUnmask(el.value);
    el.value = n > 0 ? n.toLocaleString('id-ID') : '';
    return el.value;
  }
  const n = _admUnmask(el);
  return n > 0 ? n.toLocaleString('id-ID') : '';
}
function _admToast(type, msg, dur = 2800) {
  if (typeof toast === 'function') toast(type, msg, dur);
  else console.log(`[admin:${type}] ${msg}`);
}
function _admIsAdmin() {
  if (typeof isAdminMode !== 'undefined' && isAdminMode) return true;
  const shop = (typeof activeShopConfig !== 'undefined') ? activeShopConfig : null;
  return Boolean(shop && shop.is_admin);
}
function _admGetShops() {
  if (typeof getShopList === 'function') return getShopList({ includeInactive: true, includeAdmin: false });
  if (typeof appConfig !== 'undefined' && Array.isArray(appConfig?.toko)) {
    return appConfig.toko.filter((t) => !t.is_admin);
  }
  return [];
}

function _ensureAdminModalHost() {
  if (document.getElementById('modal-admin-form')) return;
  const m = document.createElement('div');
  m.id = 'modal-admin-form';
  m.className = 'hidden fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm items-end sm:items-center justify-center p-0 sm:p-4';
  m.onclick = (e) => { if (e.target === m) _admCloseModal(); };
  m.innerHTML = [
    '<div class="w-full sm:max-w-lg max-h-[92vh] bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden">',
    '  <div class="flex items-center justify-between px-5 py-4 border-b border-slate-100 shrink-0">',
    '    <h3 id="adm-modal-title" class="text-sm font-black text-slate-800 flex items-center gap-2">Form</h3>',
    '    <button type="button" onclick="_admCloseModal()" class="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100"><i data-lucide="x" class="w-4 h-4"></i></button>',
    '  </div>',
    '  <div id="adm-modal-body" class="p-5 overflow-y-auto custom-scrollbar space-y-3.5 flex-1"></div>',
    '  <div id="adm-modal-footer" class="px-5 py-3.5 border-t border-slate-100 bg-slate-50 flex gap-2 shrink-0"></div>',
    '</div>'
  ].join('\n');
  document.body.appendChild(m);
}
function _admOpenModal() {
  _ensureAdminModalHost();
  const m = document.getElementById('modal-admin-form');
  if (!m) return;
  m.classList.remove('hidden');
  m.style.display = 'flex';
  if (typeof activeModal !== 'undefined') activeModal = 'modal-admin-form';
  if (typeof refreshIcons === 'function') refreshIcons(m);
}
function _admCloseModal() {
  const m = document.getElementById('modal-admin-form');
  if (!m) return;
  m.classList.add('hidden');
  m.style.display = 'none';
  if (typeof activeModal !== 'undefined' && activeModal === 'modal-admin-form') activeModal = null;
}

async function _admFetchAll(tableName, orderCol = 'nama') {
  if (!supabaseClient) throw new Error('Koneksi Supabase tidak tersedia.');
  let collected = [];
  let from = 0;
  const step = 1000;
  let activeOrder = orderCol;
  while (true) {
    let q = supabaseClient.from(tableName).select('*');
    if (activeOrder) q = q.order(activeOrder, { ascending: true });
    const { data, error } = await q.range(from, from + step - 1);
    if (error) {
      if (String(error.code || '') === '42703' && activeOrder) {
        activeOrder = null;
        collected = [];
        from = 0;
        continue;
      }
      throw new Error(error.message || `Gagal memuat ${tableName}.`);
    }
    if (!Array.isArray(data) || !data.length) break;
    collected = collected.concat(data);
    if (data.length < step) break;
    from += step;
  }
  return collected;
}

// ============================================================================
// KELOLA STOK & HARGA MULTI-TOKO (CASCADE UPDATE KATEGORI)
// ============================================================================
async function fetchKelolaStok(options = {}) {
  const shouldRender = options.render !== false;
  if (shouldRender && typeof showLoading === 'function') showLoading('Memuat katalog stok & harga...');
  try {
    const rows = await _admFetchAll('stok', 'nama');
    _admState.stokRows = rows;
    window.dataStokGlobal = rows;
    if (typeof window.syncStokCache === 'function') window.syncStokCache(rows);
    if (shouldRender) renderKelolaStok(options.targetId);
    return rows;
  } catch (err) {
    _admToast('error', err.message, 4000);
    if (shouldRender) renderKelolaStok(options.targetId, err.message);
    return _admState.stokRows;
  } finally {
    if (shouldRender && typeof hideLoading === 'function') hideLoading();
  }
}

function renderKelolaStok(targetId = 'menu-container', errorMsg = '') {
  const container = document.getElementById(targetId || 'menu-container');
  if (!container) return;

  const shops = _admGetShops();
  const categories = Array.from(new Set(
    _admState.stokRows.map((r) => String(r.kategori || 'UMUM').trim().toUpperCase()).filter(Boolean)
  )).sort();

  const q = _admState.stokSearch.trim().toLowerCase();
  const fKat = _admState.stokKategoriFilter.trim().toUpperCase();
  const filtered = _admState.stokRows.filter((r) => {
    const kat = String(r.kategori || 'UMUM').trim().toUpperCase();
    if (fKat && kat !== fKat) return false;
    if (q) {
      const hay = `${r.nama || ''} ${kat} ${r.kode || ''} ${r.barcode || ''} ${r.satuan || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const listHtml = errorMsg
    ? `<div class="modern-card p-6 text-center text-xs font-bold text-rose-600">${_admEsc(errorMsg)}</div>`
    : (filtered.length
        ? `<div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">${filtered.map((r) => {
            const keyId = r.id ?? r.nama;
            const nama = String(r.nama || '-').toUpperCase();
            const kat = String(r.kategori || 'UMUM').toUpperCase();
            const hJual = Number(r.harga_jual ?? r.harga ?? 0);
            const hToko = Number(r.harga_toko ?? r.harga_grosir ?? hJual);
            const hModal = Number(r.harga_modal ?? r.modal ?? 0);
            const stokVal = Number(r.stok ?? 0);
            return [
              '<div class="modern-card p-4 space-y-2.5">',
              '  <div class="flex items-start justify-between gap-2">',
              '    <div class="min-w-0">',
              `      <p class="text-sm font-black text-slate-800 uppercase truncate">${_admEsc(nama)}</p>`,
              `      <p class="text-[10px] font-bold text-indigo-600 uppercase mt-0.5">${_admEsc(kat)}${r.satuan ? ' • ' + _admEsc(r.satuan) : ''}</p>`,
              '    </div>',
              `    <span class="px-2 py-0.5 rounded-full text-[10px] font-black shrink-0 ${stokVal <= 5 ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'}">Stok: ${stokVal}</span>`,
              '  </div>',
              '  <div class="grid grid-cols-3 gap-2 text-[11px] pt-1 border-t border-slate-100">',
              `    <div><p class="text-[9px] font-bold uppercase text-slate-400">Umum</p><p class="font-mono font-black text-slate-800">${_admEsc(_admRp(hJual, false))}</p></div>`,
              `    <div><p class="text-[9px] font-bold uppercase text-slate-400">Toko</p><p class="font-mono font-bold text-amber-600">${_admEsc(_admRp(hToko, false))}</p></div>`,
              _admIsAdmin()
                ? `    <div class="text-right"><p class="text-[9px] font-bold uppercase text-slate-400">Modal</p><p class="font-mono font-bold text-slate-500">${_admEsc(_admRp(hModal, false))}</p></div>`
                : '    <div></div>',
              '  </div>',
              '  <div class="flex justify-end gap-1.5 pt-1">',
              `    <button type="button" onclick="_admOpenEditStok('${_admJsArg(keyId)}')" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-700 text-white text-[11px] font-bold"><i data-lucide="pencil" class="w-3 h-3"></i><span>Edit</span></button>`,
              '  </div>',
              '</div>'
            ].join('\n');
          }).join('\n')}</div>`
        : '<div class="modern-card p-10 text-center text-xs font-medium text-slate-400">Tidak ada barang sesuai filter.</div>');

  container.innerHTML = [
    '<div id="section-kelola-stok" class="space-y-4">',
    '  <div class="modern-card p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">',
    '    <div>',
    '      <h2 class="text-base sm:text-lg font-black text-slate-800 flex items-center gap-2"><i data-lucide="package" class="w-5 h-5 text-indigo-600"></i><span>Kelola Stok &amp; Harga</span></h2>',
    `      <p class="text-xs text-slate-500 mt-0.5">${_admState.stokRows.length} item katalog • ${shops.length} cabang aktif</p>`,
    '    </div>',
    '    <div class="flex flex-wrap items-center gap-2">',
    '      <button type="button" onclick="openModalTambahBarang()" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm active:scale-95 transition-all"><i data-lucide="plus" class="w-4 h-4"></i><span>Barang Baru</span></button>',
    '      <button type="button" onclick="_admOpenCascadeKategoriModal()" class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-bold"><i data-lucide="git-branch" class="w-3.5 h-3.5"></i><span>Ganti Kategori Massal</span></button>',
    '      <button type="button" onclick="fetchKelolaStok()" class="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 border border-slate-200" title="Segarkan"><i data-lucide="refresh-cw" class="w-4 h-4"></i></button>',
    '    </div>',
    '  </div>',
    '  <div class="modern-card p-3 flex flex-col sm:flex-row gap-2">',
    '    <div class="relative flex-1 min-w-0">',
    '      <i data-lucide="search" class="absolute left-3 top-2.5 w-4 h-4 text-slate-400"></i>',
    `      <input type="text" id="adm-stok-search" value="${_admAttr(_admState.stokSearch)}" oninput="_admOnStokSearch(this.value)" placeholder="Cari nama barang, kategori, kode..." class="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm outline-none focus:ring-2 focus:ring-indigo-400">`,
    '    </div>',
    '    <select onchange="_admState.stokKategoriFilter = this.value; renderKelolaStok()" class="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none">',
    '      <option value="">Semua Kategori</option>',
    categories.map((k) => `<option value="${_admAttr(k)}" ${fKat === k ? 'selected' : ''}>${_admEsc(k)}</option>`).join('\n'),
    '    </select>',
    '  </div>',
    listHtml,
    '</div>'
  ].join('\n');

  if (typeof refreshIcons === 'function') refreshIcons(container);
}

function _admOnStokSearch(val) {
  _admState.stokSearch = String(val || '');
  clearTimeout(_admState.stokSearchTimer);
  _admState.stokSearchTimer = setTimeout(() => {
    renderKelolaStok();
    const el = document.getElementById('adm-stok-search');
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }, 180);
}

function openModalTambahBarang(presetNama = '') {
  _admState.editStokRow = null;
  _ensureAdminModalHost();
  document.getElementById('adm-modal-title').innerHTML = '<i data-lucide="package-plus" class="w-4 h-4 text-indigo-600"></i> Tambah Barang Baru';
  document.getElementById('adm-modal-body').innerHTML = [
    '<div class="space-y-1">',
    '  <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Nama Barang <span class="text-rose-600">*</span></label>',
    `  <input type="text" id="nb-nama" value="${_admAttr(presetNama)}" oninput="cekNamaBarang(this.value)" placeholder="Contoh: KERTAS A4 80GR" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold uppercase outline-none focus:ring-2 focus:ring-indigo-500">`,
    '  <p id="nb-nama-status" class="text-[10px] font-bold text-slate-400 min-h-[14px]"></p>',
    '</div>',
    '<div class="grid grid-cols-2 gap-3">',
    '  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Kategori</label><input type="text" id="nb-kategori" value="UMUM" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold uppercase outline-none focus:ring-2 focus:ring-indigo-500"></div>',
    '  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Satuan</label><input type="text" id="nb-satuan" value="PCS" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold uppercase outline-none focus:ring-2 focus:ring-indigo-500"></div>',
    '</div>',
    '<div class="grid grid-cols-2 sm:grid-cols-3 gap-3">',
    '  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Harga Umum</label><input type="text" inputmode="numeric" id="nb-harga-jual" oninput="_admMask(this)" placeholder="0" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-right outline-none"></div>',
    '  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Harga Toko</label><input type="text" inputmode="numeric" id="nb-harga-toko" oninput="_admMask(this)" placeholder="0" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-right outline-none"></div>',
    '  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Harga Modal</label><input type="text" inputmode="numeric" id="nb-harga-modal" oninput="_admMask(this)" placeholder="0" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-right outline-none"></div>',
    '</div>',
    '<div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Stok Awal</label><input type="number" id="nb-stok" value="0" min="0" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold outline-none"></div>'
  ].join('\n');
  document.getElementById('adm-modal-footer').innerHTML = [
    '<button type="button" onclick="_admCloseModal()" class="px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold">Batal</button>',
    '<button type="button" id="btn-simpan-barang-baru" onclick="simpanBarangBaru()" class="flex-1 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm">Simpan Barang</button>'
  ].join('\n');
  _admOpenModal();
  if (presetNama) cekNamaBarang(presetNama);
}

function cekNamaBarang(rawNama) {
  const clean = String(rawNama || '').trim().toUpperCase();
  const statusEl = document.getElementById('nb-nama-status');
  const btn = document.getElementById('btn-simpan-barang-baru');
  if (!clean) {
    if (statusEl) { statusEl.textContent = ''; statusEl.className = 'text-[10px] font-bold text-slate-400 min-h-[14px]'; }
    if (btn) btn.disabled = false;
    return false;
  }
  const exists = _admState.stokRows.some((r) => String(r.nama || '').trim().toUpperCase() === clean);
  if (exists) {
    if (statusEl) {
      statusEl.textContent = `Nama "${clean}" sudah terdaftar di katalog!`;
      statusEl.className = 'text-[10px] font-bold text-rose-600 min-h-[14px]';
    }
    if (btn) btn.disabled = true;
    return true;
  }
  if (statusEl) {
    statusEl.textContent = 'Nama tersedia.';
    statusEl.className = 'text-[10px] font-bold text-emerald-600 min-h-[14px]';
  }
  if (btn) btn.disabled = false;
  return false;
}

async function simpanBarangBaru() {
  if (_admState.isSaving || !supabaseClient) return false;
  const nama = String(document.getElementById('nb-nama')?.value || '').trim().toUpperCase();
  if (!nama) { _admToast('warning', 'Nama barang wajib diisi.'); return false; }
  if (cekNamaBarang(nama)) { _admToast('warning', 'Nama barang sudah ada.'); return false; }

  const kategori = String(document.getElementById('nb-kategori')?.value || 'UMUM').trim().toUpperCase();
  const satuan = String(document.getElementById('nb-satuan')?.value || 'PCS').trim().toUpperCase();
  const hargaJual = Math.max(0, _admUnmask(document.getElementById('nb-harga-jual')?.value || 0));
  const hargaTokoRaw = Math.max(0, _admUnmask(document.getElementById('nb-harga-toko')?.value || 0));
  const hargaModal = Math.max(0, _admUnmask(document.getElementById('nb-harga-modal')?.value || 0));
  const stok = Math.max(0, parseInt(document.getElementById('nb-stok')?.value || '0', 10) || 0);

  const rowPayload = {
    nama,
    kategori,
    satuan,
    harga_jual: hargaJual,
    harga_toko: hargaTokoRaw > 0 ? hargaTokoRaw : hargaJual,
    harga_modal: hargaModal,
    stok
  };

  _admState.isSaving = true;
  if (typeof showLoading === 'function') showLoading('Menyimpan barang baru...');
  try {
    const { error } = await supabaseClient.from('stok').insert([rowPayload]);
    if (error) throw error;
    _admCloseModal();
    _admToast('success', `Barang "${nama}" berhasil ditambahkan.`);
    await fetchKelolaStok({ render: Boolean(document.getElementById('section-kelola-stok')) });
    return true;
  } catch (err) {
    _admToast('error', err.message || 'Gagal menambah barang.', 4000);
    return false;
  } finally {
    _admState.isSaving = false;
    if (typeof hideLoading === 'function') hideLoading();
  }
}

function _admOpenEditStok(keyId) {
  const row = _admState.stokRows.find((r) => String(r.id ?? r.nama) === String(keyId));
  if (!row) return;
  _admState.editStokRow = row;
  _ensureAdminModalHost();
  document.getElementById('adm-modal-title').innerHTML = '<i data-lucide="pencil" class="w-4 h-4 text-indigo-600"></i> Edit Barang &amp; Harga';
  document.getElementById('adm-modal-body').innerHTML = [
    `<div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Nama Barang</label><input type="text" id="es-nama" value="${_admAttr(row.nama || '')}" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold uppercase outline-none"></div>`,
    '<div class="grid grid-cols-2 gap-3">',
    `  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Kategori</label><input type="text" id="es-kategori" value="${_admAttr(row.kategori || 'UMUM')}" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold uppercase outline-none"></div>`,
    `  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Satuan</label><input type="text" id="es-satuan" value="${_admAttr(row.satuan || 'PCS')}" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold uppercase outline-none"></div>`,
    '</div>',
    '<div class="grid grid-cols-3 gap-2">',
    `  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Umum</label><input type="text" inputmode="numeric" id="es-harga-jual" value="${_admAttr(_admMask(row.harga_jual ?? row.harga ?? 0))}" oninput="_admMask(this)" class="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-right outline-none"></div>`,
    `  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Toko</label><input type="text" inputmode="numeric" id="es-harga-toko" value="${_admAttr(_admMask(row.harga_toko ?? row.harga_grosir ?? 0))}" oninput="_admMask(this)" class="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-right outline-none"></div>`,
    `  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Modal</label><input type="text" inputmode="numeric" id="es-harga-modal" value="${_admAttr(_admMask(row.harga_modal ?? row.modal ?? 0))}" oninput="_admMask(this)" class="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-right outline-none"></div>`,
    '</div>',
    `<div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Stok</label><input type="number" id="es-stok" value="${Number(row.stok || 0)}" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold outline-none"></div>`
  ].join('\n');
  document.getElementById('adm-modal-footer').innerHTML = [
    '<button type="button" onclick="_admCloseModal()" class="px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold">Batal</button>',
    '<button type="button" onclick="_admSaveEditStok()" class="flex-1 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black">Simpan Perubahan</button>'
  ].join('\n');
  _admOpenModal();
}

async function _admSaveEditStok() {
  if (_admState.isSaving || !_admState.editStokRow || !supabaseClient) return false;
  const oldRow = _admState.editStokRow;
  const updates = {
    nama: String(document.getElementById('es-nama')?.value || oldRow.nama).trim().toUpperCase(),
    kategori: String(document.getElementById('es-kategori')?.value || 'UMUM').trim().toUpperCase(),
    satuan: String(document.getElementById('es-satuan')?.value || 'PCS').trim().toUpperCase(),
    harga_jual: Math.max(0, _admUnmask(document.getElementById('es-harga-jual')?.value || 0)),
    harga_toko: Math.max(0, _admUnmask(document.getElementById('es-harga-toko')?.value || 0)),
    harga_modal: Math.max(0, _admUnmask(document.getElementById('es-harga-modal')?.value || 0)),
    stok: parseInt(document.getElementById('es-stok')?.value || '0', 10) || 0
  };
  _admState.isSaving = true;
  if (typeof showLoading === 'function') showLoading('Memperbarui data stok...');
  try {
    let q = supabaseClient.from('stok').update(updates);
    q = (oldRow.id !== undefined && oldRow.id !== null) ? q.eq('id', oldRow.id) : q.eq('nama', oldRow.nama);
    const { error } = await q;
    if (error) throw error;
    _admCloseModal();
    _admToast('success', 'Data stok diperbarui.');
    await fetchKelolaStok();
    return true;
  } catch (err) {
    _admToast('error', err.message, 4000);
    return false;
  } finally {
    _admState.isSaving = false;
    if (typeof hideLoading === 'function') hideLoading();
  }
}

function _admOpenCascadeKategoriModal() {
  const categories = Array.from(new Set(
    _admState.stokRows.map((r) => String(r.kategori || 'UMUM').trim().toUpperCase()).filter(Boolean)
  )).sort();
  if (!categories.length) {
    _admToast('info', 'Belum ada kategori stok.');
    return;
  }
  _ensureAdminModalHost();
  document.getElementById('adm-modal-title').innerHTML = '<i data-lucide="git-branch" class="w-4 h-4 text-amber-600"></i> Cascade Update Kategori';
  document.getElementById('adm-modal-body').innerHTML = [
    '<p class="text-xs text-slate-600 leading-relaxed">Semua barang pada kategori lama akan dipindahkan sekaligus ke kategori baru.</p>',
    `<div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Kategori Lama</label><select id="ck-lama" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none">${categories.map((k) => `<option value="${_admAttr(k)}">${_admEsc(k)}</option>`).join('')}</select></div>`,
    '<div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Kategori Baru</label><input type="text" id="ck-baru" placeholder="Mis. KERTAS &amp; ATK" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold uppercase outline-none focus:ring-2 focus:ring-amber-400"></div>'
  ].join('\n');
  document.getElementById('adm-modal-footer').innerHTML = [
    '<button type="button" onclick="_admCloseModal()" class="px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold">Batal</button>',
    '<button type="button" onclick="_admExecuteCascadeKategori()" class="flex-1 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black">Terapkan Massal</button>'
  ].join('\n');
  _admOpenModal();
}

async function _admExecuteCascadeKategori() {
  if (!supabaseClient) return false;
  const lama = String(document.getElementById('ck-lama')?.value || '').trim().toUpperCase();
  const baru = String(document.getElementById('ck-baru')?.value || '').trim().toUpperCase();
  if (!lama || !baru || lama === baru) {
    _admToast('warning', 'Masukkan nama kategori baru yang berbeda.');
    return false;
  }
  if (typeof showLoading === 'function') showLoading(`Memindahkan kategori ${lama} -> ${baru}...`);
  try {
    const { error } = await supabaseClient.from('stok').update({ kategori: baru }).eq('kategori', lama);
    if (error) throw error;
    _admCloseModal();
    _admToast('success', `Kategori "${lama}" berhasil diubah menjadi "${baru}".`);
    await fetchKelolaStok();
    return true;
  } catch (err) {
    _admToast('error', err.message, 4000);
    return false;
  } finally {
    if (typeof hideLoading === 'function') hideLoading();
  }
}

// ============================================================================
// KELOLA PELANGGAN (CASCADE UPDATE NAMA & WARNA)
// ============================================================================
async function fetchKelolaPelanggan(options = {}) {
  const shouldRender = options.render !== false;
  if (shouldRender && typeof showLoading === 'function') showLoading('Memuat daftar pelanggan...');
  try {
    const rows = await _admFetchAll('pelanggan', 'nama');
    _admState.pelangganRows = rows;
    window.dataPelangganGlobal = rows;
    if (shouldRender) renderKelolaPelanggan(options.targetId);
    return rows;
  } catch (err) {
    _admToast('error', err.message, 4000);
    if (shouldRender) renderKelolaPelanggan(options.targetId, err.message);
    return _admState.pelangganRows;
  } finally {
    if (shouldRender && typeof hideLoading === 'function') hideLoading();
  }
}

function renderKelolaPelanggan(targetId = 'menu-container', errorMsg = '') {
  const container = document.getElementById(targetId || 'menu-container');
  if (!container) return;

  const q = _admState.pelangganSearch.trim().toLowerCase();
  const filtered = _admState.pelangganRows.filter((p) => {
    if (!q) return true;
    return `${p.nama || ''} ${p.no_wa || ''} ${p.telepon || ''} ${p.alamat || ''}`.toLowerCase().includes(q);
  });

  const listHtml = errorMsg
    ? `<div class="modern-card p-6 text-center text-xs font-bold text-rose-600">${_admEsc(errorMsg)}</div>`
    : (filtered.length
        ? `<div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">${filtered.map((p) => {
            const keyId = p.id ?? p.nama;
            const isToko = Boolean(p.is_toko);
            const warna = String(p.warna || '').trim();
            return [
              '<div class="modern-card p-4 space-y-2">',
              '  <div class="flex items-start justify-between gap-2">',
              '    <div class="min-w-0">',
              `      <p class="text-sm font-black text-slate-800 uppercase truncate flex items-center gap-1.5">${warna ? `<span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${_admAttr(warna)}"></span>` : ''}<span>${_admEsc(p.nama || '-')}</span></p>`,
              `      <p class="text-[11px] font-mono text-slate-400 mt-0.5">${_admEsc(p.no_wa || p.telepon || '-')}</p>`,
              '    </div>',
              isToko
                ? '<span class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 text-[10px] font-black shrink-0">TOKO</span>'
                : '<span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-bold shrink-0">UMUM</span>',
              '  </div>',
              p.alamat ? `<p class="text-[11px] text-slate-500 truncate">${_admEsc(p.alamat)}</p>` : '',
              '  <div class="flex justify-end pt-1">',
              `    <button type="button" onclick="_admOpenEditPelanggan('${_admJsArg(keyId)}')" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-700 text-white text-[11px] font-bold"><i data-lucide="pencil" class="w-3 h-3"></i><span>Edit</span></button>`,
              '  </div>',
              '</div>'
            ].join('\n');
          }).join('\n')}</div>`
        : '<div class="modern-card p-10 text-center text-xs font-medium text-slate-400">Tidak ada pelanggan sesuai pencarian.</div>');

  container.innerHTML = [
    '<div id="section-kelola-pelanggan" class="space-y-4">',
    '  <div class="modern-card p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">',
    '    <div>',
    '      <h2 class="text-base sm:text-lg font-black text-slate-800 flex items-center gap-2"><i data-lucide="users" class="w-5 h-5 text-emerald-600"></i><span>Kelola Pelanggan</span></h2>',
    `      <p class="text-xs text-slate-500 mt-0.5">${_admState.pelangganRows.length} pelanggan terdaftar • Cascade nama &amp; warna otomatis</p>`,
    '    </div>',
    '    <div class="flex items-center gap-2">',
    '      <button type="button" onclick="_admOpenEditPelanggan(null)" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black"><i data-lucide="user-plus" class="w-4 h-4"></i><span>Tambah</span></button>',
    '      <button type="button" onclick="fetchKelolaPelanggan()" class="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 border border-slate-200"><i data-lucide="refresh-cw" class="w-4 h-4"></i></button>',
    '    </div>',
    '  </div>',
    '  <div class="modern-card p-3">',
    `    <input type="text" id="adm-pel-search" value="${_admAttr(_admState.pelangganSearch)}" oninput="_admOnPelSearch(this.value)" placeholder="Cari nama, nomor WA, atau alamat..." class="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm outline-none focus:ring-2 focus:ring-emerald-400">`,
    '  </div>',
    listHtml,
    '</div>'
  ].join('\n');

  if (typeof refreshIcons === 'function') refreshIcons(container);
}

function _admOnPelSearch(val) {
  _admState.pelangganSearch = String(val || '');
  clearTimeout(_admState.pelangganSearchTimer);
  _admState.pelangganSearchTimer = setTimeout(() => {
    renderKelolaPelanggan();
    const el = document.getElementById('adm-pel-search');
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }, 180);
}

function _admOpenEditPelanggan(keyId) {
  const row = keyId ? _admState.pelangganRows.find((p) => String(p.id ?? p.nama) === String(keyId)) : null;
  _admState.editPelangganRow = row || null;
  _ensureAdminModalHost();
  document.getElementById('adm-modal-title').innerHTML = row
    ? '<i data-lucide="pencil" class="w-4 h-4 text-emerald-600"></i> Edit Pelanggan (Cascade)'
    : '<i data-lucide="user-plus" class="w-4 h-4 text-emerald-600"></i> Tambah Pelanggan';
  document.getElementById('adm-modal-body').innerHTML = [
    `<div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Nama Pelanggan *</label><input type="text" id="ep-nama" value="${_admAttr(row?.nama || '')}" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold uppercase outline-none"></div>`,
    `<div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">No. WhatsApp / Telepon</label><input type="text" id="ep-wa" value="${_admAttr(row?.no_wa || row?.telepon || '')}" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono outline-none"></div>`,
    `<div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Alamat</label><input type="text" id="ep-alamat" value="${_admAttr(row?.alamat || '')}" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none"></div>`,
    '<div class="grid grid-cols-2 gap-3 items-center">',
    `  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Warna Badge</label><input type="color" id="ep-warna" value="${_admAttr(row?.warna || '#2563eb')}" class="w-full h-9 p-1 bg-white border border-slate-200 rounded-xl cursor-pointer"></div>`,
    `  <label class="flex items-center gap-2 pt-4 text-xs font-bold text-slate-700 cursor-pointer"><input type="checkbox" id="ep-is-toko" class="w-4 h-4 accent-amber-500" ${row?.is_toko ? 'checked' : ''}><span>Member / Toko</span></label>`,
    '</div>',
    row ? '<p class="text-[10px] text-amber-700 bg-amber-50 border border-amber-200 p-2 rounded-lg">Jika nama diubah, sistem akan ikut menyelaraskan nama pada tabel <code>piutang</code> &amp; <code>transaksi</code>.</p>' : ''
  ].join('\n');
  document.getElementById('adm-modal-footer').innerHTML = [
    '<button type="button" onclick="_admCloseModal()" class="px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold">Batal</button>',
    '<button type="button" onclick="_admSavePelanggan()" class="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black">Simpan Pelanggan</button>'
  ].join('\n');
  _admOpenModal();
}

async function _admSavePelanggan() {
  if (_admState.isSaving || !supabaseClient) return false;
  const nama = String(document.getElementById('ep-nama')?.value || '').trim().toUpperCase();
  if (!nama) { _admToast('warning', 'Nama pelanggan wajib diisi.'); return false; }

  const payload = {
    nama,
    no_wa: String(document.getElementById('ep-wa')?.value || '').trim() || null,
    alamat: String(document.getElementById('ep-alamat')?.value || '').trim() || null,
    warna: String(document.getElementById('ep-warna')?.value || '').trim() || null,
    is_toko: Boolean(document.getElementById('ep-is-toko')?.checked)
  };

  _admState.isSaving = true;
  if (typeof showLoading === 'function') showLoading('Menyimpan data pelanggan...');
  try {
    const oldRow = _admState.editPelangganRow;
    if (!oldRow) {
      const { error } = await supabaseClient.from('pelanggan').insert([payload]);
      if (error) throw error;
      _admToast('success', `Pelanggan "${nama}" ditambahkan.`);
    } else {
      let q = supabaseClient.from('pelanggan').update(payload);
      q = (oldRow.id !== undefined && oldRow.id !== null) ? q.eq('id', oldRow.id) : q.eq('nama', oldRow.nama);
      const { error } = await q;
      if (error) throw error;

      const oldNama = String(oldRow.nama || '').trim().toUpperCase();
      if (oldNama && oldNama !== nama) {
        await supabaseClient.from('piutang').update({ nama_pelanggan: nama }).eq('nama_pelanggan', oldNama);
        await supabaseClient.from('transaksi').update({ subjek: nama }).eq('subjek', oldNama);
      }
      _admToast('success', `Pelanggan "${nama}" diperbarui.`);
    }
    _admCloseModal();
    await fetchKelolaPelanggan();
    return true;
  } catch (err) {
    _admToast('error', err.message, 4000);
    return false;
  } finally {
    _admState.isSaving = false;
    if (typeof hideLoading === 'function') hideLoading();
  }
}

// ============================================================================
// PAKSA UPDATE SEMUA PERANGKAT (NAIKKAN VERSI app_settings)
// ============================================================================
async function paksaUpdateSemuaPerangkat() {
  if (!supabaseClient) { _admToast('error', 'Koneksi Supabase tidak tersedia.'); return false; }
  const curVer = (typeof getSetting === 'function') ? String(getSetting('app_version', '1.0.0')) : '1.0.0';
  const nextBuild = `${curVer.split('+')[0]}+${Date.now().toString().slice(-5)}`;

  if (window.Swal && typeof window.Swal.fire === 'function') {
    const res = await window.Swal.fire({
      title: 'Paksa Update Semua Perangkat?',
      text: `Versi aplikasi akan dinaikkan ke ${nextBuild} agar seluruh perangkat memuat ulang cache.`,
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: 'Ya, Paksa Update',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#4f46e5',
      customClass: { popup: 'rounded-3xl' }
    });
    if (!res.isConfirmed) return false;
  }

  try {
    const { error } = await supabaseClient
      .from('app_settings')
      .upsert({ key: 'app_version', value_json: nextBuild, updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) throw error;
    _admToast('success', `Versi diperbarui ke ${nextBuild}. Perangkat lain akan menyegarkan otomatis.`);
    if (typeof window.loadAppSettings === 'function') await window.loadAppSettings({ force: true });
    return true;
  } catch (err) {
    _admToast('error', err.message || 'Gagal memaksa update.', 4000);
    return false;
  }
}

window.fetchKelolaStok = fetchKelolaStok;
window.renderKelolaStok = renderKelolaStok;
window.openModalTambahBarang = openModalTambahBarang;
window.cekNamaBarang = cekNamaBarang;
window.simpanBarangBaru = simpanBarangBaru;
window.fetchKelolaPelanggan = fetchKelolaPelanggan;
window.renderKelolaPelanggan = renderKelolaPelanggan;
window.paksaUpdateSemuaPerangkat = paksaUpdateSemuaPerangkat;