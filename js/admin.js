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
function _admFormatNum(val) {
  const n = Math.round(Number(val ?? 0));
  return (Number.isFinite(n) && n > 0) ? n.toLocaleString('id-ID') : '';
}
function _admMask(el) {
  if (el && typeof el === 'object' && 'value' in el) {
    if (typeof maskNominal === 'function') return maskNominal(el);
    const n = _admUnmask(el.value);
    el.value = n > 0 ? n.toLocaleString('id-ID') : '';
    return el.value;
  }
  return _admFormatNum(el);
}
function _admParseHargaToko(raw) {
  if (typeof parseHargaTokoMap === 'function') {
    const m = parseHargaTokoMap(raw);
    return (m && typeof m === 'object' && !Array.isArray(m)) ? { ...m } : {};
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return { ...raw };
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { ...parsed };
    } catch (_) {}
  }
  return {};
}
function _admGetStokKey(r) {
  return r?.id ?? r?.nama_barang ?? r?.nama ?? '';
}
function _admGetStokNama(r) {
  return String(r?.nama_barang ?? r?.nama ?? '').trim();
}
function _admGetStokQty(r) {
  const raw = r?.sisa_stok;
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}
function _admGetKategoriList() {
  return Array.from(new Set(
    _admState.stokRows.map((r) => String(r.kategori || 'UMUM').trim().toUpperCase()).filter(Boolean)
  )).sort();
}
function _admGetKnownTokoKeys() {
  const keys = new Set();
  if (typeof getKnownKodeTokoList === 'function') {
    (getKnownKodeTokoList() || []).forEach((k) => {
      const c = String(k || '').trim().toLowerCase();
      if (c) keys.add(c);
    });
  }
  _admState.stokRows.forEach((r) => {
    Object.keys(_admParseHargaToko(r.harga_toko)).forEach((k) => {
      const c = String(k || '').trim().toLowerCase();
      if (c) keys.add(c);
    });
  });
  return Array.from(keys).sort();
}
function _admBuildTokoPriceRowHtml(key = '', val = '') {
  const valStr = (val !== '' && val !== null && val !== undefined && Number(val) === 0) ? '0' : _admFormatNum(val);
  return [
    '<div data-toko-price-row="1" class="flex items-center gap-2">',
    `  <input type="text" list="adm-toko-key-list" data-toko-key="1" value="${_admAttr(key)}" placeholder="kode_toko (mis. galeri)" class="flex-1 min-w-0 px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-[11px] font-mono lowercase outline-none focus:ring-2 focus:ring-indigo-400">`,
    `  <input type="text" inputmode="numeric" data-toko-val="1" value="${_admAttr(valStr)}" oninput="_admMask(this)" placeholder="0" class="w-28 shrink-0 px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-[11px] font-mono font-bold text-right outline-none focus:ring-2 focus:ring-indigo-400">`,
    '  <button type="button" onclick="this.closest(\'[data-toko-price-row]\')?.remove()" class="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 shrink-0" title="Hapus channel"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>',
    '</div>'
  ].join('\n');
}
function _admAddHargaTokoRow(listId) {
  const host = document.getElementById(listId);
  if (!host) return;
  const hint = host.parentElement?.querySelector('[data-toko-empty-hint]');
  if (hint) hint.remove();
  const wrap = document.createElement('div');
  wrap.innerHTML = _admBuildTokoPriceRowHtml('', '');
  const rowEl = wrap.firstElementChild;
  if (rowEl) {
    host.appendChild(rowEl);
    if (typeof refreshIcons === 'function') refreshIcons(rowEl);
    const keyInput = rowEl.querySelector('[data-toko-key]');
    if (keyInput) keyInput.focus();
  }
}
function _admCollectHargaTokoEditor(listId) {
  const host = document.getElementById(listId);
  const result = {};
  if (!host) return result;
  host.querySelectorAll('[data-toko-price-row]').forEach((row) => {
    const key = String(row.querySelector('[data-toko-key]')?.value || '').trim().toLowerCase();
    if (!key) return;
    const rawVal = row.querySelector('[data-toko-val]')?.value || '';
    result[key] = Math.round(Math.max(0, _admUnmask(rawVal)));
  });
  return result;
}
function _admBuildTokoPriceEditorHtml(listId, initialMap = {}) {
  const entries = Object.entries(initialMap || {}).sort((a, b) => a[0].localeCompare(b[0]));
  const knownKeys = _admGetKnownTokoKeys();
  return [
    '<div class="space-y-2 p-3 rounded-xl bg-amber-50/60 border border-amber-200/80">',
    '  <div class="flex items-center justify-between gap-2">',
    '    <label class="text-[10px] font-extrabold uppercase tracking-wider text-amber-800">Harga Khusus Toko / Channel</label>',
    `    <button type="button" onclick="_admAddHargaTokoRow('${_admJsArg(listId)}')" class="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-[10px] font-black"><i data-lucide="plus" class="w-3 h-3"></i><span>Tambah</span></button>`,
    '  </div>',
    `  <datalist id="adm-toko-key-list">${knownKeys.map((k) => `<option value="${_admAttr(k)}"></option>`).join('')}</datalist>`,
    `  <div id="${_admAttr(listId)}" class="space-y-1.5">`,
    entries.length ? entries.map(([k, v]) => _admBuildTokoPriceRowHtml(k, v)).join('\n') : '',
    '  </div>',
    entries.length ? '' : '  <p data-toko-empty-hint="1" class="text-[10px] text-amber-700/80">Belum ada harga khusus per channel. Klik Tambah bila diperlukan.</p>',
    '</div>'
  ].join('\n');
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
    const rows = await _admFetchAll('stok', 'nama_barang');
    rows.sort((a, b) => _admGetStokNama(a).localeCompare(_admGetStokNama(b), 'id', { sensitivity: 'base' }));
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
  const isAdmin = _admIsAdmin();
  const categories = _admGetKategoriList();

  const q = _admState.stokSearch.trim().toLowerCase();
  const fKat = _admState.stokKategoriFilter.trim().toUpperCase();
  const filtered = _admState.stokRows.filter((r) => {
    const namaRaw = _admGetStokNama(r);
    const kat = String(r.kategori || 'UMUM').trim().toUpperCase();
    if (fKat && kat !== fKat) return false;
    if (q) {
      const tokoKeys = Object.keys(_admParseHargaToko(r.harga_toko)).join(' ');
      const hay = `${namaRaw} ${kat} ${tokoKeys}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const listHtml = errorMsg
    ? `<div class="modern-card p-6 text-center text-xs font-bold text-rose-600">${_admEsc(errorMsg)}</div>`
    : (filtered.length
        ? `<div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">${filtered.map((r) => {
            const keyId = _admGetStokKey(r);
            const nama = (_admGetStokNama(r) || '-').toUpperCase();
            const kat = String(r.kategori || 'UMUM').trim().toUpperCase() || 'UMUM';
            const hUmum = Number(r.harga_jual_umum ?? 0) || 0;
            const hReseller = Number(r.harga_jual_reseller ?? 0) || 0;
            const hModal = Number(r.harga_beli_terbaru ?? 0) || 0;
            const tokoMap = _admParseHargaToko(r.harga_toko);
            const tokoEntries = Object.entries(tokoMap)
              .filter(([, v]) => Number(v) > 0)
              .sort((a, b) => a[0].localeCompare(b[0]));
            const tokoShown = tokoEntries.slice(0, 4);
            const tokoExtra = tokoEntries.length - tokoShown.length;
            const tokoChipsHtml = tokoEntries.length
              ? `<div class="flex flex-wrap gap-1 pt-0.5">${tokoShown.map(([k, v]) => `<span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200/70 text-[9px] font-bold font-mono">${_admEsc(k)}: ${_admEsc(_admRp(v, false))}</span>`).join('')}${tokoExtra > 0 ? `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[9px] font-bold">+${tokoExtra}</span>` : ''}</div>`
              : '';
            const stokQty = _admGetStokQty(r);
            const stokLabel = stokQty === null ? '-' : stokQty.toLocaleString('id-ID');
            const stokBadgeCls = stokQty === null
              ? 'bg-slate-100 text-slate-500'
              : (stokQty <= 5 ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700');

            return [
              '<div class="modern-card p-4 space-y-2.5">',
              '  <div class="flex items-start justify-between gap-2">',
              '    <div class="min-w-0">',
              `      <p class="text-sm font-black text-slate-800 uppercase truncate" title="${_admAttr(nama)}">${_admEsc(nama)}</p>`,
              `      <p class="text-[10px] font-bold text-indigo-600 uppercase mt-0.5">${_admEsc(kat)}</p>`,
              '    </div>',
              `    <span class="px-2 py-0.5 rounded-full text-[10px] font-black shrink-0 ${stokBadgeCls}">Stok: ${_admEsc(stokLabel)}</span>`,
              '  </div>',
              `  <div class="grid ${isAdmin ? 'grid-cols-3' : 'grid-cols-2'} gap-2 text-[11px] pt-1 border-t border-slate-100">`,
              `    <div><p class="text-[9px] font-bold uppercase text-slate-400">Umum</p><p class="font-mono font-black text-slate-800">${_admEsc(_admRp(hUmum, false))}</p></div>`,
              `    <div><p class="text-[9px] font-bold uppercase text-slate-400">Reseller</p><p class="font-mono font-bold text-amber-600">${_admEsc(_admRp(hReseller, false))}</p></div>`,
              isAdmin
                ? `    <div class="text-right"><p class="text-[9px] font-bold uppercase text-slate-400">Modal</p><p class="font-mono font-bold text-slate-500">${_admEsc(_admRp(hModal, false))}</p></div>`
                : '',
              '  </div>',
              tokoChipsHtml,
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
    `      <input type="text" id="adm-stok-search" value="${_admAttr(_admState.stokSearch)}" oninput="_admOnStokSearch(this.value)" placeholder="Cari nama barang, kategori, kode toko..." class="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm outline-none focus:ring-2 focus:ring-indigo-400">`,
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
  const categories = _admGetKategoriList();
  document.getElementById('adm-modal-title').innerHTML = '<i data-lucide="package-plus" class="w-4 h-4 text-indigo-600"></i> Tambah Barang Baru';
  document.getElementById('adm-modal-body').innerHTML = [
    '<div class="space-y-1">',
    '  <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Nama Barang <span class="text-rose-600">*</span></label>',
    `  <input type="text" id="nb-nama" value="${_admAttr(presetNama)}" oninput="cekNamaBarang(this.value)" placeholder="Contoh: KERTAS A4 80GR" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold uppercase outline-none focus:ring-2 focus:ring-indigo-500">`,
    '  <p id="nb-nama-status" class="text-[10px] font-bold text-slate-400 min-h-[14px]"></p>',
    '</div>',
    '<div class="grid grid-cols-2 gap-3">',
    '  <div>',
    '    <label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Kategori</label>',
    '    <input type="text" id="nb-kategori" list="adm-kat-list" value="UMUM" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold uppercase outline-none focus:ring-2 focus:ring-indigo-500">',
    `    <datalist id="adm-kat-list">${categories.map((k) => `<option value="${_admAttr(k)}"></option>`).join('')}</datalist>`,
    '  </div>',
    '  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Stok Awal</label><input type="number" id="nb-stok" step="any" value="0" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold outline-none focus:ring-2 focus:ring-indigo-500"></div>',
    '</div>',
    '<div class="grid grid-cols-2 sm:grid-cols-3 gap-3">',
    '  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Harga Umum</label><input type="text" inputmode="numeric" id="nb-harga-umum" oninput="_admMask(this)" placeholder="0" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-right outline-none"></div>',
    '  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Harga Reseller</label><input type="text" inputmode="numeric" id="nb-harga-reseller" oninput="_admMask(this)" placeholder="0" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-right outline-none"></div>',
    '  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Harga Beli / Modal</label><input type="text" inputmode="numeric" id="nb-harga-modal" oninput="_admMask(this)" placeholder="0" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-right outline-none"></div>',
    '</div>',
    _admBuildTokoPriceEditorHtml('nb-toko-prices', {})
  ].join('\n');
  document.getElementById('adm-modal-footer').innerHTML = [
    '<button type="button" onclick="_admCloseModal()" class="px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold">Batal</button>',
    '<button type="button" id="btn-simpan-barang-baru" onclick="simpanBarangBaru()" class="flex-1 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm disabled:opacity-50 disabled:cursor-not-allowed">Simpan Barang</button>'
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
  const exists = _admState.stokRows.some((r) => _admGetStokNama(r).toUpperCase() === clean);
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

  const kategori = String(document.getElementById('nb-kategori')?.value || 'UMUM').trim().toUpperCase() || 'UMUM';
  const hargaUmum = Math.max(0, _admUnmask(document.getElementById('nb-harga-umum')?.value || 0));
  const hargaReseller = Math.max(0, _admUnmask(document.getElementById('nb-harga-reseller')?.value || 0));
  const hargaModal = Math.max(0, _admUnmask(document.getElementById('nb-harga-modal')?.value || 0));
  const rawStok = String(document.getElementById('nb-stok')?.value ?? '0').trim();
  const stokAwal = Number.isFinite(Number(rawStok)) && rawStok !== '' ? Number(rawStok) : 0;
  const hargaTokoMap = _admCollectHargaTokoEditor('nb-toko-prices');

  const rowPayload = {
    nama_barang: nama,
    kategori,
    masuk: stokAwal > 0 ? stokAwal : 0,
    keluar: stokAwal < 0 ? Math.abs(stokAwal) : 0,
    sisa_stok: stokAwal,
    harga_beli_terbaru: hargaModal,
    harga_jual_umum: hargaUmum,
    harga_jual_reseller: hargaReseller,
    harga_toko: hargaTokoMap,
    last_updated: new Date().toISOString()
  };

  _admState.isSaving = true;
  if (typeof showLoading === 'function') showLoading('Menyimpan barang baru...');
  try {
    const { error } = await supabaseClient.from('stok').insert([rowPayload]);
    if (error) throw error;
    _admCloseModal();
    _admToast('success', `Barang "${nama}" berhasil ditambahkan.`);
    await fetchKelolaStok({ render: Boolean(document.getElementById('section-kelola-stok')) });
    if (typeof fetchMasterStock === 'function') fetchMasterStock({ silent: true }).catch(() => {});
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
  const row = _admState.stokRows.find((r) => String(_admGetStokKey(r)) === String(keyId));
  if (!row) return;
  _admState.editStokRow = row;
  const isAdmin = _admIsAdmin();
  const categories = _admGetKategoriList();
  const stokQty = _admGetStokQty(row);
  const tokoMap = _admParseHargaToko(row.harga_toko);
  _ensureAdminModalHost();
  document.getElementById('adm-modal-title').innerHTML = '<i data-lucide="pencil" class="w-4 h-4 text-indigo-600"></i> Edit Barang &amp; Harga';
  document.getElementById('adm-modal-body').innerHTML = [
    '<div class="space-y-1">',
    `  <label class="block text-[10px] font-extrabold uppercase text-slate-500">Nama Barang</label><input type="text" id="es-nama" value="${_admAttr(_admGetStokNama(row))}" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold uppercase outline-none focus:ring-2 focus:ring-indigo-500">`,
    '  <p class="text-[10px] text-slate-400">Mengubah nama hanya memperbarui master stok, tidak mengubah riwayat transaksi lama.</p>',
    '</div>',
    '<div class="grid grid-cols-2 gap-3">',
    '  <div>',
    `    <label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Kategori</label><input type="text" id="es-kategori" list="adm-kat-list" value="${_admAttr(row.kategori || 'UMUM')}" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold uppercase outline-none focus:ring-2 focus:ring-indigo-500">`,
    `    <datalist id="adm-kat-list">${categories.map((k) => `<option value="${_admAttr(k)}"></option>`).join('')}</datalist>`,
    '  </div>',
    '  <div>',
    `    <label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Sisa Stok</label><input type="number" id="es-stok" step="any" value="${stokQty !== null ? stokQty : ''}" placeholder="Belum diset" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold outline-none focus:ring-2 focus:ring-indigo-500">`,
    `    <p class="text-[9px] text-slate-400 mt-0.5">Masuk: ${Number(row.masuk || 0).toLocaleString('id-ID')} • Keluar: ${Number(row.keluar || 0).toLocaleString('id-ID')}</p>`,
    '  </div>',
    '</div>',
    `<div class="grid ${isAdmin ? 'grid-cols-3' : 'grid-cols-2'} gap-2">`,
    `  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Harga Umum</label><input type="text" inputmode="numeric" id="es-harga-umum" value="${_admAttr(_admFormatNum(row.harga_jual_umum))}" oninput="_admMask(this)" placeholder="0" class="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-right outline-none"></div>`,
    `  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Harga Reseller</label><input type="text" inputmode="numeric" id="es-harga-reseller" value="${_admAttr(_admFormatNum(row.harga_jual_reseller))}" oninput="_admMask(this)" placeholder="0" class="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-right outline-none"></div>`,
    isAdmin
      ? `  <div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Modal / Beli</label><input type="text" inputmode="numeric" id="es-harga-modal" value="${_admAttr(_admFormatNum(row.harga_beli_terbaru))}" oninput="_admMask(this)" placeholder="0" class="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-right outline-none"></div>`
      : '',
    '</div>',
    '<p class="text-[10px] text-slate-400 -mt-1.5">Kosongkan Sisa Stok bila tidak ingin mengubah nilai stok saat ini.</p>',
    _admBuildTokoPriceEditorHtml('es-toko-prices', tokoMap)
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
  const oldNama = _admGetStokNama(oldRow);
  const newNama = String(document.getElementById('es-nama')?.value || oldNama).trim().toUpperCase();
  if (!newNama) { _admToast('warning', 'Nama barang wajib diisi.'); return false; }

  if (newNama !== oldNama.toUpperCase()) {
    const dup = _admState.stokRows.some((r) => {
      const sameRow = (oldRow.id !== undefined && oldRow.id !== null)
        ? String(r.id) === String(oldRow.id)
        : _admGetStokNama(r).toUpperCase() === oldNama.toUpperCase();
      return !sameRow && _admGetStokNama(r).toUpperCase() === newNama;
    });
    if (dup) { _admToast('warning', `Nama "${newNama}" sudah dipakai barang lain.`); return false; }
  }

  const updates = {
    nama_barang: newNama,
    kategori: String(document.getElementById('es-kategori')?.value || 'UMUM').trim().toUpperCase() || 'UMUM',
    harga_jual_umum: Math.max(0, _admUnmask(document.getElementById('es-harga-umum')?.value || 0)),
    harga_jual_reseller: Math.max(0, _admUnmask(document.getElementById('es-harga-reseller')?.value || 0)),
    harga_toko: _admCollectHargaTokoEditor('es-toko-prices'),
    last_updated: new Date().toISOString()
  };

  if (_admIsAdmin()) {
    const modalEl = document.getElementById('es-harga-modal');
    if (modalEl) updates.harga_beli_terbaru = Math.max(0, _admUnmask(modalEl.value || 0));
  }

  const rawStok = String(document.getElementById('es-stok')?.value ?? '').trim();
  if (rawStok !== '') {
    const parsedStok = Number(rawStok);
    if (!Number.isFinite(parsedStok)) {
      _admToast('warning', 'Nilai sisa stok tidak valid.');
      return false;
    }
    updates.sisa_stok = parsedStok;
  }

  _admState.isSaving = true;
  if (typeof showLoading === 'function') showLoading('Memperbarui data stok...');
  try {
    let q = supabaseClient.from('stok').update(updates);
    q = (oldRow.id !== undefined && oldRow.id !== null) ? q.eq('id', oldRow.id) : q.eq('nama_barang', oldNama);
    const { error } = await q;
    if (error) throw error;
    _admCloseModal();
    _admToast('success', 'Data stok diperbarui.');
    await fetchKelolaStok();
    if (typeof fetchMasterStock === 'function') fetchMasterStock({ silent: true }).catch(() => {});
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
    const rawMatches = Array.from(new Set(
      _admState.stokRows
        .filter((r) => r.kategori !== null && r.kategori !== undefined && String(r.kategori).trim().toUpperCase() === lama)
        .map((r) => r.kategori)
    ));
    let qCasc = supabaseClient.from('stok').update({ kategori: baru, last_updated: new Date().toISOString() });
    qCasc = rawMatches.length ? qCasc.in('kategori', rawMatches) : qCasc.eq('kategori', lama);
    const { error } = await qCasc;
    if (error) throw error;
    _admCloseModal();
    _admToast('success', `Kategori "${lama}" berhasil diubah menjadi "${baru}".`);
    await fetchKelolaStok();
    if (typeof fetchMasterStock === 'function') fetchMasterStock({ silent: true }).catch(() => {});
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
function _admNormalizeHex(raw, fallback = '#FFFFFF') {
  const s = String(raw || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toUpperCase() : fallback;
}
function _admGetPelangganKodeTokoOptions() {
  const keys = new Set();
  if (typeof _admGetKnownTokoKeys === 'function') {
    (_admGetKnownTokoKeys() || []).forEach((k) => {
      const c = String(k || '').trim().toLowerCase();
      if (c) keys.add(c);
    });
  } else if (typeof getKnownKodeTokoList === 'function') {
    (getKnownKodeTokoList() || []).forEach((k) => {
      const c = String(k || '').trim().toLowerCase();
      if (c) keys.add(c);
    });
  }
  _admState.pelangganRows.forEach((p) => {
    const c = String(p.kode_toko || '').trim().toLowerCase();
    if (c) keys.add(c);
  });
  return Array.from(keys).sort();
}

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
    return `${p.nama || ''} ${p.telepon || ''} ${p.kode_toko || ''} ${p.alamat || ''}`.toLowerCase().includes(q);
  });

  const listHtml = errorMsg
    ? `<div class="modern-card p-6 text-center text-xs font-bold text-rose-600">${_admEsc(errorMsg)}</div>`
    : (filtered.length
        ? `<div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">${filtered.map((p) => {
            const keyId = p.id ?? p.nama;
            const isToko = Boolean(p.is_toko);
            const kodeToko = String(p.kode_toko || '').trim().toLowerCase();
            const warna = String(p.warna || '').trim();
            return [
              '<div class="modern-card p-4 space-y-2">',
              '  <div class="flex items-start justify-between gap-2">',
              '    <div class="min-w-0">',
              `      <p class="text-sm font-black text-slate-800 uppercase truncate flex items-center gap-1.5">${warna ? `<span class="w-2.5 h-2.5 rounded-full border border-slate-300/90 shrink-0" style="background:${_admAttr(warna)}"></span>` : ''}<span>${_admEsc(p.nama || '-')}</span></p>`,
              `      <p class="text-[11px] font-mono text-slate-400 mt-0.5">${_admEsc(p.telepon || '-')}</p>`,
              '    </div>',
              isToko
                ? `<span class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 text-[10px] font-black shrink-0 uppercase">TOKO${kodeToko ? ' • ' + _admEsc(kodeToko) : ''}</span>`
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
    `      <p class="text-xs text-slate-500 mt-0.5">${_admState.pelangganRows.length} pelanggan terdaftar • Cascade nama otomatis</p>`,
    '    </div>',
    '    <div class="flex items-center gap-2">',
    '      <button type="button" onclick="_admOpenEditPelanggan(null)" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black"><i data-lucide="user-plus" class="w-4 h-4"></i><span>Tambah</span></button>',
    '      <button type="button" onclick="fetchKelolaPelanggan()" class="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 border border-slate-200"><i data-lucide="refresh-cw" class="w-4 h-4"></i></button>',
    '    </div>',
    '  </div>',
    '  <div class="modern-card p-3">',
    `    <input type="text" id="adm-pel-search" value="${_admAttr(_admState.pelangganSearch)}" oninput="_admOnPelSearch(this.value)" placeholder="Cari nama, telepon, kode toko, atau alamat..." class="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm outline-none focus:ring-2 focus:ring-emerald-400">`,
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
  const warnaInit = _admNormalizeHex(row?.warna, '#FFFFFF');
  const isTokoInit = Boolean(row?.is_toko);
  const kodeTokoOptions = _admGetPelangganKodeTokoOptions();
  _ensureAdminModalHost();
  document.getElementById('adm-modal-title').innerHTML = row
    ? '<i data-lucide="pencil" class="w-4 h-4 text-emerald-600"></i> Edit Pelanggan (Cascade)'
    : '<i data-lucide="user-plus" class="w-4 h-4 text-emerald-600"></i> Tambah Pelanggan';
  document.getElementById('adm-modal-body').innerHTML = [
    `<div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Nama Pelanggan *</label><input type="text" id="ep-nama" value="${_admAttr(row?.nama || '')}" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold uppercase outline-none focus:ring-2 focus:ring-emerald-400"></div>`,
    `<div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">No. WhatsApp / Telepon</label><input type="text" id="ep-wa" value="${_admAttr(row?.telepon || '')}" placeholder="08..." class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono outline-none focus:ring-2 focus:ring-emerald-400"></div>`,
    `<div><label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Alamat</label><input type="text" id="ep-alamat" value="${_admAttr(row?.alamat || '')}" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-emerald-400"></div>`,
    '<div class="grid grid-cols-2 gap-3 items-center">',
    '  <div>',
    '    <label class="block text-[10px] font-extrabold uppercase text-slate-500 mb-1">Warna Badge</label>',
    '    <div class="flex items-center gap-2">',
    `      <input type="color" id="ep-warna" value="${_admAttr(warnaInit)}" oninput="const l = document.getElementById('ep-warna-hex'); if (l) l.textContent = this.value.toUpperCase();" class="w-12 h-9 p-1 bg-white border border-slate-200 rounded-xl cursor-pointer shrink-0">`,
    `      <span id="ep-warna-hex" class="text-[11px] font-mono font-bold text-slate-600">${_admEsc(warnaInit)}</span>`,
    '    </div>',
    '  </div>',
    `  <label class="flex items-center gap-2 pt-4 text-xs font-bold text-slate-700 cursor-pointer"><input type="checkbox" id="ep-is-toko" onchange="document.getElementById('ep-kode-toko-wrap')?.classList.toggle('hidden', !this.checked)" class="w-4 h-4 accent-amber-500" ${isTokoInit ? 'checked' : ''}><span>Member / Toko</span></label>`,
    '</div>',
    `<div id="ep-kode-toko-wrap" class="${isTokoInit ? '' : 'hidden'} space-y-1 p-3 rounded-xl bg-amber-50/70 border border-amber-200/80">`,
    '  <label class="block text-[10px] font-extrabold uppercase text-amber-800">Kode Toko / Channel</label>',
    `  <input type="text" id="ep-kode-toko" list="adm-pel-kode-toko-list" value="${_admAttr(row?.kode_toko || '')}" placeholder="mis. galeri, shopee_blimi" class="w-full px-3 py-2 bg-white border border-amber-200 rounded-xl text-xs font-mono lowercase outline-none focus:ring-2 focus:ring-amber-400">`,
    `  <datalist id="adm-pel-kode-toko-list">${kodeTokoOptions.map((k) => `<option value="${_admAttr(k)}"></option>`).join('')}</datalist>`,
    '  <p class="text-[10px] text-amber-700/80">Digunakan untuk mencocokkan harga khusus pada kolom <code>harga_toko</code> di katalog stok.</p>',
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

  const oldRow = _admState.editPelangganRow;
  const dup = _admState.pelangganRows.some((p) => {
    if (oldRow) {
      const sameRow = (oldRow.id !== undefined && oldRow.id !== null)
        ? String(p.id) === String(oldRow.id)
        : String(p.nama || '').trim().toUpperCase() === String(oldRow.nama || '').trim().toUpperCase();
      if (sameRow) return false;
    }
    return String(p.nama || '').trim().toUpperCase() === nama;
  });
  if (dup) { _admToast('warning', `Nama pelanggan "${nama}" sudah terdaftar.`); return false; }

  const isToko = Boolean(document.getElementById('ep-is-toko')?.checked);
  const rawKodeToko = String(document.getElementById('ep-kode-toko')?.value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');

  const payload = {
    nama,
    telepon: String(document.getElementById('ep-wa')?.value || '').trim() || null,
    alamat: String(document.getElementById('ep-alamat')?.value || '').trim() || null,
    warna: _admNormalizeHex(document.getElementById('ep-warna')?.value, '#FFFFFF'),
    is_toko: isToko,
    kode_toko: isToko ? (rawKodeToko || null) : null
  };

  _admState.isSaving = true;
  if (typeof showLoading === 'function') showLoading('Menyimpan data pelanggan...');
  try {
    if (!oldRow) {
      const { error } = await supabaseClient.from('pelanggan').insert([payload]);
      if (error) throw error;
      _admToast('success', `Pelanggan "${nama}" ditambahkan.`);
    } else {
      let q = supabaseClient.from('pelanggan').update(payload);
      q = (oldRow.id !== undefined && oldRow.id !== null) ? q.eq('id', oldRow.id) : q.eq('nama', oldRow.nama);
      const { error } = await q;
      if (error) throw error;

      const oldRaw = String(oldRow.nama || '');
      const oldNama = oldRaw.trim().toUpperCase();
      if (oldNama && oldNama !== nama) {
        const oldMatches = Array.from(new Set([oldRaw, oldRaw.trim(), oldNama].filter(Boolean)));
        const cascadeWarnings = [];

        const { error: errPiutang } = await supabaseClient
          .from('piutang')
          .update({ nama_pelanggan: nama })
          .in('nama_pelanggan', oldMatches);
        if (errPiutang) cascadeWarnings.push(`piutang: ${errPiutang.message}`);

        const { error: errTrx } = await supabaseClient
          .from('transaksi')
          .update({ subjek: nama })
          .in('subjek', oldMatches);
        if (errTrx) cascadeWarnings.push(`transaksi: ${errTrx.message}`);

        if (cascadeWarnings.length) {
          _admToast('warning', `Pelanggan "${nama}" tersimpan, namun sebagian cascade gagal (${cascadeWarnings.join('; ')}).`, 5000);
        } else {
          _admToast('success', `Pelanggan "${nama}" diperbarui beserta riwayat piutang & transaksi.`);
        }
      } else {
        _admToast('success', `Pelanggan "${nama}" diperbarui.`);
      }
    }
    _admCloseModal();
    await fetchKelolaPelanggan();
    if (typeof fetchPelanggan === 'function') fetchPelanggan({ silent: true }).catch(() => {});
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