// ============================================================================
// js/rekapan-export.js
// Mode Rekapan Penjualan (tanpa thead ganda), syncCheckboxes, markPriceEdited,
// prosesUpdateTerpilihLangsung, getProcessedRekapanRows, kirimRekapanKeSpreadsheet,
// salinRekapanKeClipboard, downloadExcel multi-tabel, generateNotaHTML & shareNotaJPG.
// ============================================================================

const _rekapanState = {
  selectedKeys: new Set(), // selalu menyimpan source rowKey (trx_id::item_index)
  editedPrices: new Map(), // source rowKey -> { rowKey, trxId, itemIndex, oldPrice, newPrice, stokId, namaBarang, qty, isToko, kodeToko, pelanggan }
  lastRows: [],
  lastGroups: [],
  groupedItemMap: new Map(), // groupItemKey -> merged item object
  viewMode: 'grouped',       // 'grouped' | 'detail'
  invoiceText: '',
  filterKeyword: '',
  filterTokoOnly: false,
  sortField: 'waktu',        // 'waktu' | 'pelanggan' | 'barang' | 'subtotal'
  sortDir: 'desc',           // 'desc' | 'asc'
  lockTokoPrice: true,
  isUpdating: false
};

// ============================================================================
// HELPER UMUM & RESOLUSI KONFIGURASI DINAMIS DARI DATABASE
// ============================================================================
function _rxEsc(value) {
  if (typeof escapeHtml === 'function') return escapeHtml(value);
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function _rxAttr(value) {
  if (typeof escapeAttr === 'function') return escapeAttr(value);
  return _rxEsc(value).replace(/`/g, '&#96;');
}

function _rxRp(value, withPrefix = true) {
  if (typeof formatRupiah === 'function') return formatRupiah(value, withPrefix);
  const num = Math.round(Number(value || 0));
  const sign = num < 0 ? '-' : '';
  const abs = Math.abs(num).toLocaleString('id-ID');
  return withPrefix ? `${sign}Rp ${abs}` : `${sign}${abs}`;
}

function _rxUnmask(value) {
  if (typeof unmask === 'function') return unmask(value);
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value) : 0;
  const cleaned = String(value ?? '').replace(/[^0-9-]/g, '');
  const parsed = parseInt(cleaned, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function _rxMask(valueOrEl) {
  if (typeof maskNominal === 'function') return maskNominal(valueOrEl);
  if (valueOrEl && typeof valueOrEl === 'object' && 'value' in valueOrEl) {
    const n = _rxUnmask(valueOrEl.value);
    valueOrEl.value = n > 0 ? n.toLocaleString('id-ID') : '';
    return valueOrEl.value;
  }
  const n = _rxUnmask(valueOrEl);
  return n > 0 ? n.toLocaleString('id-ID') : '';
}

function _rxToast(type, message, duration = 2600) {
  if (typeof toast === 'function') {
    toast(type, message, duration);
  } else {
    console.log(`[${type}] ${message}`);
  }
}

function _rxSafeFilePart(text, fallback = 'Laporan') {
  const clean = String(text || '')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean || fallback;
}

function _rxSafeSheetName(name, usedSet) {
  let clean = String(name || 'Sheet')
    .replace(/[:\\/?*\[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 31) || 'Sheet';

  let candidate = clean;
  let counter = 2;
  while (usedSet.has(candidate.toLowerCase())) {
    const suffix = ` ${counter}`;
    candidate = clean.slice(0, 31 - suffix.length) + suffix;
    counter += 1;
  }
  usedSet.add(candidate.toLowerCase());
  return candidate;
}

function _rxGetActiveShop() {
  if (typeof activeShopConfig !== 'undefined' && activeShopConfig) return activeShopConfig;
  return (typeof getShopConfig === 'function') ? getShopConfig() : null;
}

function _rxResolveShopForTrx(trx) {
  const shops = (typeof getActiveShops === 'function') ? getActiveShops(true) : [];
  if (trx && Array.isArray(shops) && shops.length > 0) {
    const detail = _rxParseDetail(trx);
    const code = String(trx.toko_kode ?? detail?.toko_kode ?? detail?.kode_toko ?? '').trim().toLowerCase();
    const nama = String(trx.toko_nama ?? detail?.toko_nama ?? '').trim().toLowerCase();
    if (code) {
      const byCode = shops.find((s) => String(s.kode || '').trim().toLowerCase() === code);
      if (byCode) return byCode;
    }
    if (nama) {
      const byName = shops.find((s) =>
        String(s.nama || '').trim().toLowerCase() === nama ||
        String(s.label_tampil || '').trim().toLowerCase() === nama
      );
      if (byName) return byName;
    }
  }
  const active = _rxGetActiveShop();
  if (active && !active.is_admin) return active;
  return active || (shops.find((s) => !s.is_admin) || null);
}

function _rxParseDetail(row) {
  if (typeof _parseTrxDetailJson === 'function') return _parseTrxDetailJson(row);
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

function _rxExtractItems(row) {
  const detail = _rxParseDetail(row);
  if (Array.isArray(detail)) return { items: detail, shape: 'array', detail };
  if (Array.isArray(detail.items)) return { items: detail.items, shape: 'items', detail };
  if (Array.isArray(detail.barang)) return { items: detail.barang, shape: 'barang', detail };
  return { items: [], shape: 'none', detail };
}

function _rxGetPeriodLabel() {
  if (typeof _getPeriodChipLabel === 'function') return _getPeriodChipLabel();
  if (typeof _riwayatState !== 'undefined' && _riwayatState.dateStart && _riwayatState.dateEnd) {
    return `${_riwayatState.dateStart} s.d. ${_riwayatState.dateEnd}`;
  }
  return 'Periode Aktif';
}

function _rxFormatWaktu(iso) {
  if (typeof _formatWaktuRiwayat === 'function') return _formatWaktuRiwayat(iso);
  if (!iso) return { tgl: '-', jam: '', full: '-' };
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { tgl: String(iso), jam: '', full: String(iso) };
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return { tgl: `${dd}/${mm}/${yyyy}`, jam: `${hh}:${mi}`, full: `${dd}/${mm}/${yyyy} ${hh}:${mi}` };
}

function _rxGetPelangganName(row) {
  if (typeof _getTrxPelanggan === 'function') return _getTrxPelanggan(row);
  return String(row?.subjek ?? row?.nama_pelanggan ?? '').trim() || '-';
}

function _rxLookupCustomerMeta(namaPelanggan) {
  const raw = String(namaPelanggan || '').trim();
  if (!raw || raw === '-') return null;
  // Lepaskan tag inisial toko di akhir nama seperti " (X)" saat mencocokkan ke tabel pelanggan
  const stripped = raw.replace(/\s*\([A-Z0-9]{1,3}\)\s*$/i, '').trim();
  if (typeof getPelangganByName === 'function') {
    return getPelangganByName(raw) || getPelangganByName(stripped) || null;
  }
  const pool = (typeof dataPelangganGlobal !== 'undefined' && Array.isArray(dataPelangganGlobal)) ? dataPelangganGlobal : [];
  return pool.find((p) => {
    const pName = String(p.nama || '').trim().toUpperCase();
    return pName === raw.toUpperCase() || pName === stripped.toUpperCase();
  }) || null;
}

function _rxGetMethodLabel(namaDb, shortMode = false) {
  if (typeof _getDisplayMethodLabel === 'function') return _getDisplayMethodLabel(namaDb, shortMode);
  return String(namaDb || '-').trim() || '-';
}

function _rxGetKategoriSistem() {
  const raw = (typeof getSetting === 'function') ? getSetting('kategori_sistem', {}) : {};
  const obj = (raw && typeof raw === 'object') ? raw : {};
  return {
    penjualan: String(obj.penjualan || 'PENJUALAN').toUpperCase(),
    pembelian: String(obj.pembelian || 'PEMBELIAN').toUpperCase(),
    operasional: String(obj.operasional || 'OPERASIONAL').toUpperCase(),
    pengembalian_dana: String(obj.pengembalian_dana || 'PENGEMBALIAN DANA').toUpperCase()
  };
}

function _rxIsSalesRow(row) {
  if (!row) return false;
  const kat = _rxGetKategoriSistem();
  const rowKat = String(row.kategori || '').trim().toUpperCase();
  const rowTipe = String(row.tipe || '').trim().toUpperCase();
  if (rowKat === kat.penjualan || rowTipe === kat.penjualan) return true;
  if (rowKat.includes('PENJUALAN') || rowTipe.includes('PENJUALAN')) return true;
  return false;
}

function _rxGetExcelConfig(shopObj = null) {
  const raw = (typeof getSetting === 'function') ? getSetting('excel_config', {}) : {};
  const cfg = (raw && typeof raw === 'object') ? raw : {};
  const sheetNames = (cfg.sheet_names && typeof cfg.sheet_names === 'object') ? cfg.sheet_names : {};
  const shopName = String(shopObj?.label_tampil || shopObj?.nama || cfg.nama_usaha_default || 'Laporan').trim();

  return {
    filePrefix: String(cfg.file_prefix || cfg.nama_file_prefix || cfg.nama_file || `Laporan_${shopName}`).trim(),
    judulLaporan: String(cfg.judul_laporan || cfg.judul || `LAPORAN TRANSAKSI ${shopName.toUpperCase()}`).trim(),
    sheetTransaksi: String(sheetNames.transaksi || cfg.sheet_transaksi || 'Transaksi').trim(),
    sheetRekapan: String(sheetNames.rekapan || cfg.sheet_rekapan || 'Rekapan Barang').trim(),
    sheetRingkasan: String(sheetNames.ringkasan || cfg.sheet_ringkasan || 'Ringkasan & Bonus').trim(),
    sheetPiutang: String(sheetNames.piutang || cfg.sheet_piutang || 'Piutang').trim(),
    showBonus: cfg.tampilkan_bonus === true || cfg.show_bonus === true || Number(cfg.bonus_per_order || 0) > 0 || (cfg.bonus_rules && typeof cfg.bonus_rules === 'object' && Object.keys(cfg.bonus_rules).length > 0),
    bonusPerOrder: Number(cfg.bonus_per_order || 0),
    bonusRules: (cfg.bonus_rules && typeof cfg.bonus_rules === 'object') ? cfg.bonus_rules : {},
    bonusLabel: String(cfg.bonus_label || 'Bonus Orderan').trim(),
    includePiutangSheet: cfg.tampilkan_sheet_piutang !== false
  };
}

function _rxGetNotaConfig(shopObj = null) {
  const raw = (typeof getSetting === 'function') ? getSetting('nota_config', {}) : {};
  const cfg = (raw && typeof raw === 'object') ? raw : {};
  const appNama = (typeof getSetting === 'function') ? getSetting('app_branding.nama_aplikasi', 'Kasir') : 'Kasir';

  const headerName = String(
    shopObj?.nota_header ||
    shopObj?.label_tampil ||
    shopObj?.nama ||
    cfg.header ||
    cfg.judul ||
    appNama
  ).trim();

  const alamat = String(
    shopObj?.alamat ||
    cfg.alamat ||
    ''
  ).trim();

  const telepon = String(
    shopObj?.telepon ||
    shopObj?.no_wa ||
    shopObj?.whatsapp ||
    cfg.telepon ||
    cfg.no_wa ||
    cfg.wa ||
    ''
  ).trim();

  const website = String(
    shopObj?.website ||
    cfg.website ||
    ''
  ).trim();

  const footer = String(
    shopObj?.footer_nota ||
    shopObj?.nota_footer ||
    cfg.footer ||
    cfg.catatan_kaki ||
    'Terima kasih atas kepercayaan Anda.'
  ).trim();

  const logoUrl = String(
    shopObj?.logo_url ||
    cfg.logo_url ||
    cfg.logo ||
    ''
  ).trim();

  const warnaKey = String(shopObj?.warna || cfg.warna || cfg.warna_aksen || 'blue').trim();
  const hexPalette = {
    blue: '#2563eb',
    indigo: '#4f46e5',
    emerald: '#059669',
    green: '#16a34a',
    amber: '#d97706',
    orange: '#ea580c',
    rose: '#e11d48',
    red: '#dc2626',
    purple: '#7c3aed',
    slate: '#1e293b',
    cyan: '#0891b2',
    teal: '#0d9488'
  };
  const accentHex = warnaKey.startsWith('#') ? warnaKey : (hexPalette[warnaKey.toLowerCase()] || '#1e293b');

  const widthNum = Number(cfg.lebar_px || cfg.width || 440);
  const scaleNum = Number(cfg.scale || 2);
  const qualityNum = Number(cfg.kualitas || cfg.quality || 0.92);

  return {
    header: headerName,
    subjudul: String(shopObj?.tagline || cfg.subjudul || cfg.tagline || '').trim(),
    alamat,
    telepon,
    website,
    footer,
    logoUrl,
    accentHex,
    inisial: String(shopObj?.inisial || '').trim().toUpperCase(),
    widthPx: Number.isFinite(widthNum) ? Math.max(300, Math.min(720, Math.round(widthNum))) : 440,
    scale: Number.isFinite(scaleNum) ? Math.max(1, Math.min(3, scaleNum)) : 2,
    quality: Number.isFinite(qualityNum) ? Math.max(0.5, Math.min(1, qualityNum)) : 0.92,
    tampilkanLogo: cfg.tampilkan_logo !== false,
    tampilkanAlamat: cfg.tampilkan_alamat !== false,
    tampilkanTelepon: cfg.tampilkan_telepon !== false,
    tampilkanWebsite: cfg.tampilkan_website !== false,
    tampilkanMetode: cfg.tampilkan_metode !== false,
    tampilkanStatus: cfg.tampilkan_status !== false,
    tampilkanId: cfg.tampilkan_id !== false,
    labelLunas: String(cfg.label_lunas || 'LUNAS').trim(),
    labelBelumLunas: String(cfg.label_belum_lunas || 'BELUM LUNAS / DP').trim(),
    jamOperasional: String(shopObj?.jam_operasional || cfg.jam_operasional || '').trim()
  };
}

function _rxGetSourceTransactions(rowsOverride = null) {
  if (Array.isArray(rowsOverride)) return rowsOverride;
  if (typeof _riwayatState !== 'undefined' && Array.isArray(_riwayatState.filteredRows)) {
    return _riwayatState.filteredRows;
  }
  if (Array.isArray(window.filteredTransactions)) return window.filteredTransactions;
  if (Array.isArray(window.allTransactions)) return window.allTransactions;
  return [];
}

// ============================================================================
// GET PROCESSED REKAPAN ROWS (FLATTEN ITEM PENJUALAN DARI detail_json)
// ============================================================================
function _rxGetDateKey(row) {
  if (typeof _toLocalDateKey === 'function' && row && row.waktu) {
    const dk = _toLocalDateKey(row.waktu);
    if (dk) return String(dk);
  }
  if (row && row.waktu) {
    const d = new Date(row.waktu);
    if (!Number.isNaN(d.getTime())) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    }
  }
  return String((row && row.tgl_label) || '-');
}

function getProcessedRekapanRows(rowsOverride = null, options = {}) {
  const source = _rxGetSourceTransactions(rowsOverride);
  const isAdm = (typeof _isRiwayatAdmin === 'function') ? _isRiwayatAdmin() : Boolean(typeof isAdminMode !== 'undefined' && isAdminMode);
  const hiddenKw = (!isAdm && typeof _getHiddenKeywordsNonAdmin === 'function') ? _getHiddenKeywordsNonAdmin() : [];
  const includeAllTypes = Boolean(options.includeAllTypes);
  const ignoreLocalFilter = Boolean(options.ignoreLocalFilter);
  const kwLower = ignoreLocalFilter ? '' : String(_rekapanState.filterKeyword || '').trim().toLowerCase();

  const processed = [];

  source.forEach((trx) => {
    if (!trx) return;
    if (!isAdm && hiddenKw.length > 0 && typeof _isHiddenForNonAdmin === 'function' && _isHiddenForNonAdmin(trx, hiddenKw)) {
      return;
    }
    if (!includeAllTypes && !_rxIsSalesRow(trx)) return;

    const pelanggan = _rxGetPelangganName(trx);
    const custMeta = _rxLookupCustomerMeta(pelanggan);
    const isToko = Boolean(custMeta && custMeta.is_toko);
    const kodeToko = isToko ? String(custMeta.kode_toko || '').trim().toLowerCase() : '';
    const waktuInfo = _rxFormatWaktu(trx.waktu);
    const { items, shape, detail } = _rxExtractItems(trx);
    const jenisOrderan = String(detail?.jenis_orderan || '').trim().toUpperCase();
    const metodeRaw = String(trx.metode || '').trim();
    const metodeLabel = _rxGetMethodLabel(metodeRaw, true);
    const shopTrx = _rxResolveShopForTrx(trx);
    const tokoKode = String(trx.toko_kode ?? detail?.toko_kode ?? shopTrx?.kode ?? '').trim();
    const tokoNama = String(trx.toko_nama ?? detail?.toko_nama ?? shopTrx?.label_tampil ?? '').trim();
    const diskonTrx = Number(trx.diskon ?? detail?.diskon ?? 0);
    const sisaTrxRaw = detail?.sisa ?? detail?.sisa_piutang ?? detail?.sisaPiutang ?? detail?.sisa_tagihan ?? trx.sisa_piutang ?? trx.sisa ?? 0;
    const sisaTrx = Number.isFinite(Number(sisaTrxRaw)) ? Number(sisaTrxRaw) : 0;
    const trxInvoice = String(detail?.invoice ?? detail?.no_invoice ?? trx.invoice ?? '').trim();

    if (items.length > 0) {
      items.forEach((it, idx) => {
        if (!it || typeof it !== 'object') return;
        const namaBarang = String(it.nama_barang ?? it.nama ?? '-').trim().toUpperCase();
        const qty = Math.max(0, Number(it.qty ?? it.jumlah ?? 1));
        const harga = Math.max(0, Number(it.harga ?? it.harga_satuan ?? 0));
        const subtotalRaw = Number(it.subtotal ?? (qty * harga));
        const subtotal = Number.isFinite(subtotalRaw) ? subtotalRaw : (qty * harga);
        const rowKey = `${trx.id}::${idx}`;
        const stokId = it.stok_id ?? it.id_stok ?? null;
        const itemInvoice = String(it.invoice ?? it.no_invoice ?? trxInvoice ?? '').trim();

        processed.push({
          rowKey,
          trx_id: String(trx.id || ''),
          waktu: trx.waktu || '',
          tgl_label: waktuInfo.tgl,
          jam_label: waktuInfo.jam,
          pelanggan,
          is_toko: isToko,
          kode_toko: kodeToko,
          item_index: idx,
          detail_shape: shape,
          has_detail_array: true,
          stok_id: stokId,
          nama_barang: namaBarang,
          kategori: String(it.kategori || jenisOrderan || trx.kategori || '').trim().toUpperCase(),
          jenis_orderan: jenisOrderan,
          invoice: itemInvoice,
          qty,
          harga,
          harga_asli: harga,
          subtotal,
          diskon_trx: idx === 0 ? diskonTrx : 0,
          sisa_trx: idx === 0 ? sisaTrx : 0,
          trx_sisa_total: sisaTrx,
          trx_status_raw: String(detail?.status_bayar ?? detail?.status ?? trx.status ?? '').trim(),
          warna_pelanggan: String(custMeta?.warna || '').trim(),
          metode: metodeRaw,
          metode_label: metodeLabel,
          toko_kode: tokoKode,
          toko_nama: tokoNama
        });
      });
    } else {
      const nominal = Math.max(0, Number(trx.masuk || 0) + diskonTrx);
      const fallbackNama = String(trx.keterangan || trx.kategori || 'TRANSAKSI').trim().toUpperCase();
      processed.push({
        rowKey: `${trx.id}::0`,
        trx_id: String(trx.id || ''),
        waktu: trx.waktu || '',
        tgl_label: waktuInfo.tgl,
        jam_label: waktuInfo.jam,
        pelanggan,
        is_toko: isToko,
        kode_toko: kodeToko,
        item_index: 0,
        detail_shape: shape,
        has_detail_array: false,
        stok_id: null,
        nama_barang: fallbackNama,
        kategori: String(jenisOrderan || trx.kategori || '').trim().toUpperCase(),
        jenis_orderan: jenisOrderan,
        invoice: trxInvoice,
        qty: 1,
        harga: nominal,
        harga_asli: nominal,
        subtotal: nominal,
        diskon_trx: diskonTrx,
        sisa_trx: sisaTrx,
        trx_sisa_total: sisaTrx,
        trx_status_raw: String(detail?.status_bayar ?? detail?.status ?? trx.status ?? '').trim(),
        warna_pelanggan: String(custMeta?.warna || '').trim(),
        metode: metodeRaw,
        metode_label: metodeLabel,
        toko_kode: tokoKode,
        toko_nama: tokoNama
      });
    }
  });

  // Terapkan filter lokal khusus mode Rekapan
  let filtered = processed.filter((row) => {
    if (!ignoreLocalFilter && _rekapanState.filterTokoOnly && !row.is_toko) return false;
    if (kwLower) {
      const hay = [
        row.trx_id,
        row.pelanggan,
        row.kode_toko,
        row.nama_barang,
        row.kategori,
        row.invoice,
        row.metode,
        row.metode_label
      ].join(' ').toLowerCase();
      if (!hay.includes(kwLower)) return false;
    }
    return true;
  });

  // Pengurutan stabil
  const dir = _rekapanState.sortDir === 'asc' ? 1 : -1;
  filtered.sort((a, b) => {
    switch (_rekapanState.sortField) {
      case 'pelanggan':
        return a.pelanggan.localeCompare(b.pelanggan, 'id', { sensitivity: 'base' }) * dir;
      case 'barang':
        return a.nama_barang.localeCompare(b.nama_barang, 'id', { sensitivity: 'base' }) * dir;
      case 'subtotal':
        return (a.subtotal - b.subtotal) * dir;
      default:
        return (new Date(a.waktu || 0).getTime() - new Date(b.waktu || 0).getTime()) * dir;
    }
  });

  if (!options.noCache) {
    _rekapanState.lastRows = filtered;
  }
  return filtered;
}

function buildGroupedRekapanGroups(rows, options = {}) {
  const useEdited = options.useEditedPrices !== false;
  const list = Array.isArray(rows) ? rows : [];
  const groupMap = new Map();

  list.forEach((r) => {
    if (!r) return;
    const dateKey = _rxGetDateKey(r);
    const pelKey = String(r.pelanggan || '-').trim().toUpperCase();
    const groupKey = `${dateKey}__${pelKey}`;

    let g = groupMap.get(groupKey);
    if (!g) {
      g = {
        groupKey,
        dateKey,
        tgl_label: r.tgl_label || dateKey,
        pelanggan: r.pelanggan || '-',
        pelKey,
        is_toko: Boolean(r.is_toko),
        kode_toko: r.kode_toko || '',
        toko_nama: r.toko_nama || '',
        maxWaktuMs: 0,
        trxIdSet: new Set(),
        trxIds: [],
        itemMap: new Map(),
        items: [],
        totalQty: 0,
        totalOmset: 0
      };
      groupMap.set(groupKey, g);
    }

    const wMs = new Date(r.waktu || 0).getTime() || 0;
    if (wMs > g.maxWaktuMs) g.maxWaktuMs = wMs;
    if (r.is_toko) g.is_toko = true;
    if (!g.kode_toko && r.kode_toko) g.kode_toko = r.kode_toko;
    if (!g.toko_nama && r.toko_nama) g.toko_nama = r.toko_nama;
    if (r.trx_id && !g.trxIdSet.has(r.trx_id)) {
      g.trxIdSet.add(r.trx_id);
      g.trxIds.push(r.trx_id);
    }

    // Satukan barang sama dengan harga satuan asal sama; pisahkan jika harga berbeda
    const namaKey = String(r.nama_barang || '-').trim().toUpperCase();
    const baseHarga = Number(r.harga_asli ?? r.harga ?? 0);
    const mergeKey = `${namaKey}__${baseHarga}`;

    let item = g.itemMap.get(mergeKey);
    if (!item) {
      item = {
        groupItemKey: `GRP::${groupKey}::${mergeKey}`,
        groupKey,
        dateKey,
        tgl_label: r.tgl_label || dateKey,
        pelanggan: g.pelanggan,
        is_toko: g.is_toko,
        kode_toko: g.kode_toko,
        toko_nama: g.toko_nama,
        nama_barang: r.nama_barang || '-',
        kategori: r.kategori || '',
        harga: baseHarga,
        harga_asli: baseHarga,
        qty: 0,
        subtotal: 0,
        sources: [],
        invoiceSet: new Set(),
        invoices: [],
        trxIdSet: new Set(),
        has_any_detail_array: false,
        has_all_detail_array: true
      };
      g.itemMap.set(mergeKey, item);
      g.items.push(item);
    }

    const edited = useEdited ? _rekapanState.editedPrices.get(r.rowKey) : null;
    const effPrice = edited ? Number(edited.newPrice) : Number(r.harga ?? baseHarga);
    const qty = Number(r.qty || 0);

    item.qty += qty;
    item.subtotal += qty * effPrice;
    item.sources.push(r);
    if (r.trx_id) item.trxIdSet.add(r.trx_id);
    if (r.has_detail_array) {
      item.has_any_detail_array = true;
    } else {
      item.has_all_detail_array = false;
    }
    const inv = String(r.invoice || '').trim();
    if (inv && !item.invoiceSet.has(inv)) {
      item.invoiceSet.add(inv);
      item.invoices.push(inv);
    }
    if (!item.kategori && r.kategori) item.kategori = r.kategori;
  });

  const dir = _rekapanState.sortDir === 'asc' ? 1 : -1;
  const groups = Array.from(groupMap.values());

  groups.forEach((g) => {
    g.totalQty = 0;
    g.totalOmset = 0;
    g.items.forEach((it) => {
      it.trxCount = it.trxIdSet.size;
      it.hasPartialInvoice = it.invoices.length > 0 && it.sources.some((s) => !String(s.invoice || '').trim());
      g.totalQty += it.qty;
      g.totalOmset += it.subtotal;
      delete it.invoiceSet;
      delete it.trxIdSet;
    });
    g.items.sort((a, b) => {
      if (_rekapanState.sortField === 'subtotal') {
        const diff = (a.subtotal - b.subtotal) * dir;
        if (diff !== 0) return diff;
      }
      const nc = a.nama_barang.localeCompare(b.nama_barang, 'id', { sensitivity: 'base' });
      if (nc !== 0) return nc;
      return a.harga_asli - b.harga_asli;
    });
    delete g.itemMap;
    delete g.trxIdSet;
  });

  groups.sort((a, b) => {
    if (_rekapanState.sortField === 'pelanggan') {
      const pc = a.pelanggan.localeCompare(b.pelanggan, 'id', { sensitivity: 'base' }) * dir;
      if (pc !== 0) return pc;
      return b.dateKey.localeCompare(a.dateKey);
    }
    if (_rekapanState.sortField === 'subtotal') {
      const sc = (a.totalOmset - b.totalOmset) * dir;
      if (sc !== 0) return sc;
      return a.pelanggan.localeCompare(b.pelanggan, 'id', { sensitivity: 'base' });
    }
    if (_rekapanState.sortField === 'barang') {
      const ba = (a.items[0]?.nama_barang || '');
      const bb = (b.items[0]?.nama_barang || '');
      const bc = ba.localeCompare(bb, 'id', { sensitivity: 'base' }) * dir;
      if (bc !== 0) return bc;
      return b.dateKey.localeCompare(a.dateKey);
    }
    // Default: tanggal terbaru, lalu nama pelanggan A-Z
    if (a.dateKey !== b.dateKey) {
      return a.dateKey.localeCompare(b.dateKey) * dir;
    }
    return a.pelanggan.localeCompare(b.pelanggan, 'id', { sensitivity: 'base' });
  });

  return groups;
}

function setRekapanViewMode(mode) {
  _rekapanState.viewMode = 'grouped';
  renderRekapanPenjualan();
}

function _rxFillInvoiceInput(val) {
  const txt = String(val || '').trim();
  _rekapanState.invoiceText = txt;
  const el = document.getElementById('rk-invoice-input');
  if (el) {
    el.value = txt;
    el.focus();
  }
}

async function terapkanInvoiceTerpilih() {
  const inputEl = document.getElementById('rk-invoice-input');
  const invoiceText = String(inputEl?.value ?? _rekapanState.invoiceText ?? '').trim();
  _rekapanState.invoiceText = invoiceText;

  if (_rekapanState.selectedKeys.size === 0) {
    _rxToast('warning', 'Centang minimal 1 barang terlebih dahulu untuk menerapkan invoice.');
    return false;
  }

  if (!supabaseClient) {
    _rxToast('error', 'Koneksi Supabase tidak tersedia (perangkat sedang offline).');
    return false;
  }

  const allSourceRows = getProcessedRekapanRows(null, { ignoreLocalFilter: true, noCache: true });
  const rowByKey = new Map();
  allSourceRows.forEach((r) => rowByKey.set(r.rowKey, r));

  const byTrx = new Map();
  Array.from(_rekapanState.selectedKeys).forEach((k) => {
    const row = rowByKey.get(k);
    if (!row || !row.trx_id) return;
    if (!byTrx.has(row.trx_id)) byTrx.set(row.trx_id, []);
    byTrx.get(row.trx_id).push(row);
  });

  if (byTrx.size === 0) {
    _rxToast('warning', 'Tidak ada baris valid yang terpilih.');
    return false;
  }

  const totalItems = Array.from(byTrx.values()).reduce((s, arr) => s + arr.length, 0);

  if (window.Swal && typeof window.Swal.fire === 'function') {
    const msgTitle = invoiceText ? 'Terapkan Teks Invoice?' : 'Kosongkan Invoice?';
    const msgHtml = invoiceText
      ? `Terapkan invoice <b class="font-mono text-emerald-700">${_rxEsc(invoiceText)}</b> ke <b>${totalItems}</b> item pada <b>${byTrx.size}</b> transaksi?`
      : `Input invoice kosong. Hapus teks invoice dari <b>${totalItems}</b> item pada <b>${byTrx.size}</b> transaksi?`;
    const confirm = await window.Swal.fire({
      title: msgTitle,
      html: `<div class="text-xs text-slate-600 mt-1">${msgHtml}</div>`,
      icon: invoiceText ? 'question' : 'warning',
      showCancelButton: true,
      confirmButtonText: invoiceText ? 'Ya, Terapkan' : 'Ya, Kosongkan',
      cancelButtonText: 'Batal',
      confirmButtonColor: invoiceText ? '#2563eb' : '#d97706',
      customClass: { popup: 'rounded-3xl' }
    });
    if (!confirm.isConfirmed) return false;
  }

  if (typeof showLoading === 'function') showLoading('Menyimpan invoice...');
  const localSource = _rxGetSourceTransactions();
  let okTrx = 0;
  let okItems = 0;
  const failed = [];

  try {
    for (const [trxId, targets] of byTrx.entries()) {
      try {
        const { data: freshRow, error: fetchErr } = await supabaseClient
          .from('transaksi')
          .select('id, detail_json')
          .eq('id', trxId)
          .single();

        if (fetchErr || !freshRow) throw new Error(fetchErr?.message || 'Transaksi tidak ditemukan.');

        let parsed = freshRow.detail_json;
        if (typeof parsed === 'string') {
          try { parsed = JSON.parse(parsed); } catch (_) { parsed = {}; }
        }
        if (parsed === null || parsed === undefined || typeof parsed !== 'object') {
          parsed = {};
        }

        const cloned = JSON.parse(JSON.stringify(parsed));
        if (Array.isArray(cloned)) {
          targets.forEach((t) => {
            if (cloned[t.item_index] && typeof cloned[t.item_index] === 'object') {
              if (invoiceText) cloned[t.item_index].invoice = invoiceText;
              else delete cloned[t.item_index].invoice;
            }
          });
        } else if (Array.isArray(cloned.items)) {
          targets.forEach((t) => {
            if (cloned.items[t.item_index] && typeof cloned.items[t.item_index] === 'object') {
              if (invoiceText) cloned.items[t.item_index].invoice = invoiceText;
              else delete cloned.items[t.item_index].invoice;
            }
          });
        } else if (Array.isArray(cloned.barang)) {
          targets.forEach((t) => {
            if (cloned.barang[t.item_index] && typeof cloned.barang[t.item_index] === 'object') {
              if (invoiceText) cloned.barang[t.item_index].invoice = invoiceText;
              else delete cloned.barang[t.item_index].invoice;
            }
          });
        } else {
          if (invoiceText) cloned.invoice = invoiceText;
          else delete cloned.invoice;
        }

        const { error: updErr } = await supabaseClient
          .from('transaksi')
          .update({ detail_json: cloned })
          .eq('id', trxId);

        if (updErr) throw new Error(updErr.message || 'Gagal memperbarui transaksi.');

        // Perbarui cache lokal agar badge langsung muncul tanpa reload
        localSource.forEach((lr) => {
          if (lr && String(lr.id) === String(trxId)) {
            lr.detail_json = cloned;
          }
        });

        targets.forEach((t) => _rekapanState.selectedKeys.delete(t.rowKey));
        okTrx += 1;
        okItems += targets.length;
      } catch (err) {
        console.error(`[rekapan-export] Gagal simpan invoice ${trxId}:`, err);
        failed.push(`${trxId}: ${err.message}`);
      }
    }

    if (okTrx > 0 && failed.length === 0) {
      _rxToast('success', invoiceText
        ? `Invoice "${invoiceText}" diterapkan ke ${okItems} item (${okTrx} transaksi).`
        : `Invoice dikosongkan pada ${okItems} item (${okTrx} transaksi).`);
    } else if (okTrx > 0) {
      _rxToast('warning', `Sebagian berhasil (${okTrx} trx). Gagal: ${failed.length} trx.`, 4500);
    } else {
      _rxToast('error', `Gagal menyimpan invoice: ${failed[0] || 'Error tidak diketahui'}`, 4500);
    }

    renderRekapanPenjualan();
    return failed.length === 0;
  } finally {
    if (typeof hideLoading === 'function') hideLoading();
  }
}

window.buildGroupedRekapanGroups = buildGroupedRekapanGroups;
window.setRekapanViewMode = setRekapanViewMode;
window._rxFillInvoiceInput = _rxFillInvoiceInput;
window.terapkanInvoiceTerpilih = terapkanInvoiceTerpilih;

// ============================================================================
// RENDER MODE REKAPAN PENJUALAN (STRIKT SATU TAG <thead> & SATU TAG <tbody>)
// ============================================================================
function _updateRekapanKpiLive() {
  const rows = _rekapanState.lastRows || [];
  let totalQty = 0;
  let totalOmset = 0;
  rows.forEach((r) => {
    totalQty += Number(r.qty || 0);
    const edited = _rekapanState.editedPrices.get(r.rowKey);
    const effPrice = edited ? Number(edited.newPrice) : Number(r.harga || 0);
    totalOmset += Number(r.qty || 0) * effPrice;
  });

  // Update Total Omset per grup secara live di mode grouped
  const groupOmsetMap = new Map();
  (_rekapanState.lastGroups || []).forEach((g) => {
    let gSum = 0;
    g.items.forEach((it) => {
      it.sources.forEach((src) => {
        const edited = _rekapanState.editedPrices.get(src.rowKey);
        const effPrice = edited ? Number(edited.newPrice) : Number(src.harga || 0);
        gSum += Number(src.qty || 0) * effPrice;
      });
    });
    groupOmsetMap.set(g.groupKey, gSum);
  });
  document.querySelectorAll('[data-group-omset]').forEach((el) => {
    const gk = el.getAttribute('data-group-omset');
    if (groupOmsetMap.has(gk)) {
      el.textContent = _rxRp(groupOmsetMap.get(gk));
    }
  });

  const elRows = document.getElementById('rk-kpi-rows');
  const elRowsLabel = document.getElementById('rk-kpi-rows-label');
  const elQty = document.getElementById('rk-kpi-qty');
  const elOmset = document.getElementById('rk-kpi-omset');
  const elEdited = document.getElementById('rk-kpi-edited');
  const elHeaderCount = document.getElementById('rk-summary-count');
  const elHeaderTotal = document.getElementById('rk-summary-total');

  const isGrouped = _rekapanState.viewMode !== 'detail';
  const groups = _rekapanState.lastGroups || [];
  const groupCount = groups.length;
  const notaSet = new Set();
  rows.forEach((r, idx) => {
    const trxKey = r && (r.trx_id || r.id || r.invoice || r.rowKey);
    notaSet.add(trxKey ? String(trxKey) : `__row_${idx}`);
  });
  const totalNota = notaSet.size;

  if (elRowsLabel) elRowsLabel.textContent = isGrouped ? 'Nota / Pelanggan' : 'Total Baris Item';
  if (elRows) elRows.textContent = isGrouped ? `${totalNota.toLocaleString('id-ID')} / ${groupCount.toLocaleString('id-ID')}` : rows.length.toLocaleString('id-ID');
  if (elQty) elQty.textContent = totalQty.toLocaleString('id-ID');
  if (elOmset) elOmset.textContent = _rxRp(totalOmset);
  if (elEdited) elEdited.textContent = `${_rekapanState.selectedKeys.size} / ${_rekapanState.editedPrices.size}`;
  if (elHeaderCount) elHeaderCount.textContent = `${totalNota.toLocaleString('id-ID')} Nota / ${groupCount.toLocaleString('id-ID')} Pelanggan (${rows.length.toLocaleString('id-ID')} item)`;
  if (elHeaderTotal) elHeaderTotal.textContent = _rxRp(totalOmset);
}

function _rxRenderInvoiceBadges(invoices, partial = false) {
  if (!Array.isArray(invoices) || invoices.length === 0) {
    return '<span class="text-xs font-bold text-slate-300">-</span>';
  }
  const pills = invoices.map((inv) =>
    `<button type="button" onclick="_rxFillInvoiceInput('${_rxAttr(inv)}')" title="Klik untuk salin ke kotak invoice" class="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 text-[10px] font-bold font-mono whitespace-nowrap transition-colors">${_rxEsc(inv)}</button>`
  ).join(' ');
  const partialTag = partial
    ? '<span class="block text-[9px] font-bold text-amber-600 mt-0.5">sebagian</span>'
    : '';
  return `<div class="flex flex-col items-start gap-1">${pills}${partialTag}</div>`;
}

function _rxRenderNotaButtons(trxIds) {
  const unique = Array.isArray(trxIds) ? trxIds.filter(Boolean) : [];
  if (unique.length === 0) return '<span class="text-xs text-slate-300">-</span>';
  if (unique.length === 1) {
    const id = unique[0];
    return `<button type="button" onclick="shareNotaJPG('${_rxAttr(id)}')" title="Bagikan Nota ${_rxAttr(id)}" class="inline-flex items-center justify-center p-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 transition-all active:scale-95"><i data-lucide="image" class="w-3.5 h-3.5"></i></button>`;
  }
  return `<div class="flex flex-col items-center gap-1">${unique.map((id) => {
    const shortId = id.length > 6 ? id.slice(-4) : id;
    return `<button type="button" onclick="shareNotaJPG('${_rxAttr(id)}')" title="Bagikan Nota ${_rxAttr(id)}" class="inline-flex items-center gap-1 px-1.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-[9px] font-mono font-bold transition-all active:scale-95"><i data-lucide="image" class="w-3 h-3"></i><span>${_rxEsc(shortId)}</span></button>`;
  }).join('')}</div>`;
}

function renderRekapanPenjualan(targetContainer = null, rowsOverride = null) {
  const container = (typeof targetContainer === 'string')
    ? document.getElementById(targetContainer)
    : (targetContainer || document.getElementById('riwayat-list-container') || document.getElementById('menu-container'));
  if (!container) return;

  const rows = getProcessedRekapanRows(rowsOverride);
  const validKeys = new Set(rows.map((r) => r.rowKey));
  // Bersihkan key terpilih yang sudah tidak ada di daftar terfilter
  Array.from(_rekapanState.selectedKeys).forEach((k) => {
    if (!validKeys.has(k)) _rekapanState.selectedKeys.delete(k);
  });

  const groups = buildGroupedRekapanGroups(rows, { useEditedPrices: true });
  _rekapanState.lastGroups = groups;
  _rekapanState.groupedItemMap = new Map();
  groups.forEach((g) => {
    g.items.forEach((it) => {
      _rekapanState.groupedItemMap.set(it.groupItemKey, it);
    });
  });

  const isGrouped = _rekapanState.viewMode !== 'detail';
  const _rkStateHost = (typeof _riwayatState !== 'undefined' && _riwayatState) ? _riwayatState : null;
  const _rkPageSize = Math.max(50, Math.min(1000, Number(_rkStateHost?.rekapanPageSize || 1000)));
  let _rkCurPage = Math.max(1, Number(_rkStateHost?.rekapanPage || 1));
  const _rkSourceTrxCount = Array.isArray(rowsOverride)
    ? rowsOverride.length
    : (Array.isArray(_rkStateHost?.filteredRows) ? _rkStateHost.filteredRows.length : rows.length);
  let _rkPagedGroups = groups;
  let _rkPagedRows = rows;
  let _rkTotalPages = 1;
  let _rkDisplayStart = 0;
  let _rkDisplayEnd = 0;

  if (isGrouped) {
    const _rkGroupPages = [];
    let _curBucket = [];
    let _curItemSum = 0;
    groups.forEach((g) => {
      const gLen = Math.max(1, Array.isArray(g.items) ? g.items.length : 1);
      if (_curBucket.length > 0 && (_curItemSum + gLen) > _rkPageSize) {
        _rkGroupPages.push({ groups: _curBucket, itemCount: _curItemSum });
        _curBucket = [];
        _curItemSum = 0;
      }
      _curBucket.push(g);
      _curItemSum += gLen;
    });
    if (_curBucket.length > 0) _rkGroupPages.push({ groups: _curBucket, itemCount: _curItemSum });
    _rkTotalPages = Math.max(1, _rkGroupPages.length);
    if (_rkCurPage > _rkTotalPages) _rkCurPage = _rkTotalPages;
    const _activeBucket = _rkGroupPages[_rkCurPage - 1] || { groups: [], itemCount: 0 };
    _rkPagedGroups = _activeBucket.groups;
    let _acc = 0;
    for (let _pi = 0; _pi < _rkCurPage - 1; _pi++) _acc += _rkGroupPages[_pi].itemCount;
    _rkDisplayStart = _activeBucket.itemCount > 0 ? (_acc + 1) : 0;
    _rkDisplayEnd = _acc + _activeBucket.itemCount;
  } else {
    _rkTotalPages = Math.max(1, Math.ceil(rows.length / _rkPageSize));
    if (_rkCurPage > _rkTotalPages) _rkCurPage = _rkTotalPages;
    const _sIdx = (_rkCurPage - 1) * _rkPageSize;
    _rkPagedRows = rows.slice(_sIdx, _sIdx + _rkPageSize);
    _rkDisplayStart = _rkPagedRows.length > 0 ? (_sIdx + 1) : 0;
    _rkDisplayEnd = _sIdx + _rkPagedRows.length;
  }

  if (_rkStateHost) {
    _rkStateHost.rekapanPage = _rkCurPage;
    _rkStateHost.rekapanPageSize = _rkPageSize;
  }
  window._rekapanPaginationMeta = {
    isGrouped,
    page: _rkCurPage,
    pageSize: _rkPageSize,
    totalPages: _rkTotalPages,
    totalItems: rows.length,
    totalGroups: groups.length,
    sourceTrxCount: _rkSourceTrxCount,
    displayStart: _rkDisplayStart,
    displayEnd: _rkDisplayEnd
  };

  let tableHeadHtml = '';
  let rowsHtml = '';

  if (isGrouped) {
    tableHeadHtml = [
      '<tr class="bg-slate-50 border-b border-slate-200 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">',
      '  <th class="px-3 py-3 whitespace-nowrap">Tanggal</th>',
      '  <th class="px-3 py-3">Pelanggan</th>',
      '  <th class="px-3 py-3">Invoice</th>',
      '  <th class="px-2 py-3 text-center w-9"><input type="checkbox" id="rekapan-check-all" data-role="check-all" class="w-4 h-4 accent-blue-600 rounded cursor-pointer" onchange="syncCheckboxes(this)"></th>',
      '  <th class="px-3 py-3">Barang</th>',
      '  <th class="px-3 py-3 text-right">Harga</th>',
      '  <th class="px-3 py-3 text-center">Qty</th>',
      '  <th class="px-3 py-3 text-right">Subtotal</th>',
      '  <th class="px-3 py-3 text-right whitespace-nowrap">Total Omset</th>',
      '  <th class="px-2 py-3 text-center">Nota</th>',
      '</tr>'
    ].join('\n');

    rowsHtml = _rkPagedGroups.length
      ? _rkPagedGroups.map((g, gIdx) => {
          const span = g.items.length;
          const groupBg = gIdx % 2 === 0 ? 'bg-white' : 'bg-slate-50/40';
          const custBadge = g.is_toko
            ? '<span class="ml-1 inline-flex px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-[9px] font-black uppercase">TOKO</span>'
            : '';

          return g.items.map((it, itemIdx) => {
            const isFirst = itemIdx === 0;
            const isLast = itemIdx === span - 1;
            const borderCls = isLast ? 'border-b-2 border-slate-200' : 'border-b border-slate-100';

            const firstEditedSrc = it.sources.find((s) => _rekapanState.editedPrices.has(s.rowKey));
            const firstEdited = firstEditedSrc ? _rekapanState.editedPrices.get(firstEditedSrc.rowKey) : null;
            const effPrice = firstEdited ? Number(firstEdited.newPrice) : Number(it.harga_asli || 0);
            const effSubtotal = it.sources.reduce((sum, s) => {
              const ed = _rekapanState.editedPrices.get(s.rowKey);
              return sum + Number(s.qty || 0) * (ed ? Number(ed.newPrice) : Number(s.harga || 0));
            }, 0);
            const isDirty = it.sources.some((s) => {
              const ed = _rekapanState.editedPrices.get(s.rowKey);
              return Boolean(ed && ed.newPrice !== ed.oldPrice);
            });
            const allChecked = it.sources.length > 0 && it.sources.every((s) => _rekapanState.selectedKeys.has(s.rowKey));
            const rowBg = isDirty ? 'bg-amber-50/70' : (allChecked ? 'bg-blue-50/50' : groupBg);
            const inputBorder = isDirty
              ? 'border-amber-400 bg-amber-50 text-amber-900 ring-1 ring-amber-300'
              : 'border-slate-200 bg-white text-slate-800';
            const diffNote = isDirty
              ? `<span class="rk-diff-note block text-[9px] font-bold text-amber-700 mt-0.5">Asal: ${_rxEsc(_rxRp(it.harga_asli, false))}</span>`
              : '<span class="rk-diff-note hidden block text-[9px] font-bold text-amber-700 mt-0.5"></span>';
            const mergedBadge = it.sources.length > 1
              ? `<span class="inline-block ml-1 mt-0.5 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-600 text-[9px] font-bold">${it.sources.length} gabung</span>`
              : '';
            const priceDisabled = !it.has_any_detail_array ? 'disabled title="Transaksi tanpa rincian item detail_json"' : '';

            return [
              `<tr class="${borderCls} transition-colors ${rowBg}" data-row-key="${_rxAttr(it.groupItemKey)}">`,
              isFirst ? [
                `  <td rowspan="${span}" class="px-3 py-2.5 align-top whitespace-nowrap border-b-2 border-slate-200 ${groupBg}">`,
                `    <div class="text-xs font-bold text-slate-700">${_rxEsc(g.tgl_label)}</div>`,
                `    <div class="text-[10px] text-slate-400 mt-0.5">${g.trxIds.length} trx &bull; ${span} brg</div>`,
                '  </td>',
                `  <td rowspan="${span}" class="px-3 py-2.5 align-top min-w-[140px] border-b-2 border-slate-200 ${groupBg}">`,
                `    <div class="text-xs font-black text-slate-800 uppercase leading-snug">${_rxEsc(g.pelanggan)}${custBadge}</div>`,
                g.toko_nama ? `    <div class="text-[10px] text-slate-400 mt-0.5">${_rxEsc(g.toko_nama)}</div>` : '',
                '  </td>'
              ].join('\n') : '',
              '  <td class="px-3 py-2.5 align-top whitespace-nowrap">',
              `    ${_rxRenderInvoiceBadges(it.invoices, it.hasPartialInvoice)}`,
              '  </td>',
              '  <td class="px-2 py-2.5 text-center align-top">',
              `    <input type="checkbox" class="rekapan-row-check w-4 h-4 accent-blue-600 rounded cursor-pointer mt-1" data-group-item-key="${_rxAttr(it.groupItemKey)}" data-row-key="${_rxAttr(it.groupItemKey)}" ${allChecked ? 'checked' : ''} onchange="syncCheckboxes(this)">`,
              '  </td>',
              '  <td class="px-3 py-2.5 align-top min-w-[175px]">',
              `    <div class="text-xs font-bold text-slate-800 uppercase leading-snug">${_rxEsc(it.nama_barang)}</div>`,
              '    <div class="flex flex-wrap items-center">',
              it.kategori ? `      <span class="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[9px] font-bold uppercase">${_rxEsc(it.kategori)}</span>` : '',
              `      ${mergedBadge}`,
              '    </div>',
              '  </td>',
              '  <td class="px-3 py-2.5 text-right align-top min-w-[120px]">',
              `    <input type="text" inputmode="numeric" value="${effPrice > 0 ? _rxMask(effPrice) : ''}"`,
              `      class="rk-price-input w-24 px-2 py-1.5 rounded-lg border text-xs font-bold font-mono text-right outline-none focus:ring-2 focus:ring-blue-500 ${inputBorder}"`,
              `      data-group-item-key="${_rxAttr(it.groupItemKey)}"`,
              `      data-row-key="${_rxAttr(it.groupItemKey)}"`,
              `      data-orig-price="${it.harga_asli}"`,
              `      data-qty="${it.qty}"`,
              `      ${priceDisabled}`,
              '      oninput="markPriceEdited(this)">',
              `    ${diffNote}`,
              '  </td>',
              '  <td class="px-3 py-2.5 text-center align-top whitespace-nowrap">',
              `    <span class="inline-flex px-2 py-0.5 rounded-lg bg-slate-100 text-xs font-black text-slate-700 tabular-nums">${it.qty}</span>`,
              '  </td>',
              '  <td class="px-3 py-2.5 text-right align-top whitespace-nowrap">',
              `    <span class="rk-subtotal-cell text-xs font-bold font-mono tabular-nums text-slate-700">${_rxEsc(_rxRp(effSubtotal))}</span>`,
              '  </td>',
              isFirst ? [
                `  <td rowspan="${span}" class="px-3 py-2.5 text-right align-top whitespace-nowrap border-b-2 border-slate-200 ${groupBg}">`,
                `    <span data-group-omset="${_rxAttr(g.groupKey)}" class="text-xs font-black font-mono tabular-nums text-indigo-700">${_rxEsc(_rxRp(g.totalOmset))}</span>`,
                '  </td>',
                `  <td rowspan="${span}" class="px-2 py-2.5 text-center align-top whitespace-nowrap border-b-2 border-slate-200 ${groupBg}">`,
                `    ${_rxRenderNotaButtons(g.trxIds)}`,
                '  </td>'
              ].join('\n') : '',
              '</tr>'
            ].join('\n');
          }).join('\n');
        }).join('\n')
      : '<tr><td colspan="10" class="py-10 px-4 text-center text-xs font-medium text-slate-400">Tidak ada item penjualan pada periode / filter saat ini.</td></tr>';
  } else {
    tableHeadHtml = [
      '<tr class="bg-slate-50 border-b border-slate-200 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">',
      '  <th class="px-3 py-3 text-center w-10"><input type="checkbox" id="rekapan-check-all" data-role="check-all" class="w-4 h-4 accent-blue-600 rounded cursor-pointer" onchange="syncCheckboxes(this)"></th>',
      '  <th class="px-3 py-3">Tanggal / ID</th>',
      '  <th class="px-3 py-3">Pelanggan</th>',
      '  <th class="px-3 py-3">Invoice</th>',
      '  <th class="px-3 py-3">Barang / Jasa</th>',
      '  <th class="px-3 py-3 text-center">Qty</th>',
      '  <th class="px-3 py-3 text-right">Harga Satuan</th>',
      '  <th class="px-3 py-3 text-right">Subtotal</th>',
      '  <th class="px-3 py-3">Metode</th>',
      '  <th class="px-3 py-3 text-center">Nota</th>',
      '</tr>'
    ].join('\n');

    rowsHtml = _rkPagedRows.length
      ? _rkPagedRows.map((r) => {
          const edited = _rekapanState.editedPrices.get(r.rowKey);
          const effPrice = edited ? Number(edited.newPrice) : Number(r.harga || 0);
          const effSubtotal = Number(r.qty || 0) * effPrice;
          const isChecked = _rekapanState.selectedKeys.has(r.rowKey);
          const isDirty = Boolean(edited && edited.newPrice !== edited.oldPrice);
          const rowBg = isDirty ? 'bg-amber-50/70' : (isChecked ? 'bg-blue-50/50' : 'hover:bg-slate-50');
          const inputBorder = isDirty
            ? 'border-amber-400 bg-amber-50 text-amber-900 ring-1 ring-amber-300'
            : 'border-slate-200 bg-white text-slate-800';
          const custBadge = r.is_toko
            ? '<span class="ml-1 inline-flex px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-[9px] font-black uppercase">TOKO</span>'
            : '';
          const diffNote = isDirty
            ? `<span class="rk-diff-note block text-[9px] font-bold text-amber-700 mt-0.5">Asal: ${_rxEsc(_rxRp(r.harga_asli, false))}</span>`
            : '<span class="rk-diff-note hidden block text-[9px] font-bold text-amber-700 mt-0.5"></span>';

          return [
            `<tr class="border-b border-slate-100 transition-colors ${rowBg}" data-row-key="${_rxAttr(r.rowKey)}">`,
            '  <td class="px-3 py-2.5 text-center align-top">',
            `    <input type="checkbox" class="rekapan-row-check w-4 h-4 accent-blue-600 rounded cursor-pointer mt-1" data-row-key="${_rxAttr(r.rowKey)}" ${isChecked ? 'checked' : ''} onchange="syncCheckboxes(this)">`,
            '  </td>',
            '  <td class="px-3 py-2.5 align-top whitespace-nowrap">',
            `    <div class="text-xs font-bold text-slate-700">${_rxEsc(r.tgl_label)}</div>`,
            `    <div class="text-[10px] font-mono text-slate-400">${_rxEsc(r.trx_id)}</div>`,
            '  </td>',
            '  <td class="px-3 py-2.5 align-top min-w-[140px]">',
            `    <div class="text-xs font-bold text-slate-800 uppercase leading-snug">${_rxEsc(r.pelanggan)}${custBadge}</div>`,
            r.toko_nama ? `    <div class="text-[10px] text-slate-400 mt-0.5">${_rxEsc(r.toko_nama)}</div>` : '',
            '  </td>',
            '  <td class="px-3 py-2.5 align-top whitespace-nowrap">',
            `    ${_rxRenderInvoiceBadges(r.invoice ? [r.invoice] : [])}`,
            '  </td>',
            '  <td class="px-3 py-2.5 align-top min-w-[170px]">',
            `    <div class="text-xs font-bold text-slate-800 uppercase leading-snug">${_rxEsc(r.nama_barang)}</div>`,
            r.kategori ? `    <span class="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[9px] font-bold uppercase">${_rxEsc(r.kategori)}</span>` : '',
            '  </td>',
            '  <td class="px-3 py-2.5 text-center align-top whitespace-nowrap">',
            `    <span class="inline-flex px-2 py-0.5 rounded-lg bg-slate-100 text-xs font-black text-slate-700 tabular-nums">${r.qty}</span>`,
            '  </td>',
            '  <td class="px-3 py-2.5 text-right align-top min-w-[128px]">',
            `    <input type="text" inputmode="numeric" value="${effPrice > 0 ? _rxMask(effPrice) : ''}"`,
            `      class="rk-price-input w-28 px-2.5 py-1.5 rounded-lg border text-xs font-bold font-mono text-right outline-none focus:ring-2 focus:ring-blue-500 ${inputBorder}"`,
            `      data-row-key="${_rxAttr(r.rowKey)}"`,
            `      data-trx-id="${_rxAttr(r.trx_id)}"`,
            `      data-item-index="${r.item_index}"`,
            `      data-orig-price="${r.harga_asli}"`,
            `      data-qty="${r.qty}"`,
            `      data-stok-id="${_rxAttr(r.stok_id ?? '')}"`,
            `      data-nama-barang="${_rxAttr(r.nama_barang)}"`,
            `      data-pelanggan="${_rxAttr(r.pelanggan)}"`,
            `      data-is-toko="${r.is_toko ? '1' : '0'}"`,
            `      data-kode-toko="${_rxAttr(r.kode_toko)}"`,
            `      ${!r.has_detail_array ? 'disabled' : ''}`,
            '      oninput="markPriceEdited(this)">',
            `    ${diffNote}`,
            '  </td>',
            '  <td class="px-3 py-2.5 text-right align-top whitespace-nowrap">',
            `    <span class="rk-subtotal-cell text-xs font-black font-mono tabular-nums text-slate-800">${_rxEsc(_rxRp(effSubtotal))}</span>`,
            '  </td>',
            '  <td class="px-3 py-2.5 align-top whitespace-nowrap">',
            `    <span class="inline-flex px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10px] font-bold">${_rxEsc(r.metode_label)}</span>`,
            '  </td>',
            '  <td class="px-3 py-2.5 text-center align-top whitespace-nowrap">',
            `    <button type="button" onclick="shareNotaJPG('${_rxAttr(r.trx_id)}')" title="Bagikan Nota JPG" class="inline-flex items-center justify-center p-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 transition-all active:scale-95">`,
            '      <i data-lucide="image" class="w-3.5 h-3.5"></i>',
            '    </button>',
            '  </td>',
            '</tr>'
          ].join('\n');
        }).join('\n')
      : '<tr><td colspan="10" class="py-10 px-4 text-center text-xs font-medium text-slate-400">Tidak ada item penjualan pada periode / filter saat ini.</td></tr>';
  }

  const sortValue = `${_rekapanState.sortField}_${_rekapanState.sortDir}`;

  // PENTING: Hanya SATU tag <thead> dan SATU tag <tbody> di dalam tabel ini
  container.innerHTML = [
    '<div class="space-y-3">',
    '  <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5">',
    '    <div class="modern-card p-3.5">',
    `      <p id="rk-kpi-rows-label" class="text-[10px] font-bold uppercase tracking-wider text-slate-400">${isGrouped ? 'Nota / Pelanggan' : 'Total Baris Item'}</p>`,
    '      <p id="rk-kpi-rows" class="text-lg font-black font-mono text-slate-800 mt-0.5">0</p>',
    '    </div>',
    '    <div class="modern-card p-3.5">',
    '      <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total Qty</p>',
    '      <p id="rk-kpi-qty" class="text-lg font-black font-mono text-blue-700 mt-0.5">0</p>',
    '    </div>',
    '    <div class="modern-card p-3.5">',
    '      <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total Nilai Rekapan</p>',
    '      <p id="rk-kpi-omset" class="text-lg font-black font-mono text-emerald-700 mt-0.5">Rp 0</p>',
    '    </div>',
    '    <div class="modern-card p-3.5">',
    '      <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Terpilih / Diedit</p>',
    '      <p id="rk-kpi-edited" class="text-lg font-black font-mono text-amber-600 mt-0.5">0 / 0</p>',
    '    </div>',
    '  </div>',
    '',
    '  <div class="modern-card p-3 sm:p-4 space-y-3">',
    '    <div class="flex flex-col lg:flex-row lg:items-center gap-2.5 pb-3 border-b border-slate-100">',
    '      <span class="inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider text-indigo-700 shrink-0">',
    '        <i data-lucide="file-text" class="w-3.5 h-3.5"></i><span>AKSI REKAPAN</span>',
    '      </span>',
    '      <div class="flex-1 flex flex-wrap sm:flex-nowrap items-center gap-2 min-w-0">',
    `        <input type="text" id="rk-invoice-input" value="${_rxAttr(_rekapanState.invoiceText || '')}" oninput="_rekapanState.invoiceText = this.value" placeholder="Ketik teks invoice..." class="flex-1 min-w-[180px] px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-mono outline-none focus:ring-2 focus:ring-blue-500">`,
    '        <button type="button" onclick="terapkanInvoiceTerpilih()" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-all active:scale-95 shadow-sm shrink-0">',
    '          <i data-lucide="check-circle" class="w-3.5 h-3.5"></i><span>Terapkan</span>',
    '        </button>',
    '        <button type="button" onclick="kirimRekapanKeSpreadsheet()" class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold transition-all active:scale-95 shadow-sm shrink-0">',
    '          <i data-lucide="send" class="w-3.5 h-3.5"></i><span>Kirim Sheet</span>',
    '        </button>',
    '        <button type="button" onclick="salinRekapanKeClipboard()" class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all active:scale-95 shadow-sm shrink-0">',
    '          <i data-lucide="copy" class="w-3.5 h-3.5"></i><span>Salin</span>',
    '        </button>',
    '      </div>',
    '    </div>',
    '',
    '    <div class="flex flex-col xl:flex-row gap-2.5 xl:items-center justify-between">',
    '      <div class="flex flex-wrap items-center gap-2 flex-1 min-w-0">',

    '        <div class="relative flex-1 min-w-[170px] max-w-xs">',
    '          <i data-lucide="search" class="absolute left-3 top-2.5 w-3.5 h-3.5 text-slate-400"></i>',
    `          <input type="text" id="rk-local-search" value="${_rxAttr(_rekapanState.filterKeyword)}" oninput="setRekapanFilterKeyword(this.value)" placeholder="Filter item / pelanggan / invoice..." class="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs outline-none focus:ring-2 focus:ring-blue-500">`,
    '        </div>',
    `        <button type="button" onclick="toggleRekapanTokoOnly()" class="px-3 py-2 rounded-xl border text-xs font-bold transition-all ${_rekapanState.filterTokoOnly ? 'bg-amber-500 text-white border-amber-500' : 'bg-white text-slate-600 border-slate-200 hover:bg-amber-50'}">Hanya TOKO</button>`,
    '        <select onchange="setRekapanSort(this.value)" class="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500">',
    `          <option value="waktu_desc" ${sortValue === 'waktu_desc' ? 'selected' : ''}>Terbaru</option>`,
    `          <option value="waktu_asc" ${sortValue === 'waktu_asc' ? 'selected' : ''}>Terlama</option>`,
    `          <option value="pelanggan_asc" ${sortValue === 'pelanggan_asc' ? 'selected' : ''}>Pelanggan A-Z</option>`,
    `          <option value="barang_asc" ${sortValue === 'barang_asc' ? 'selected' : ''}>Barang A-Z</option>`,
    `          <option value="subtotal_desc" ${sortValue === 'subtotal_desc' ? 'selected' : ''}>Subtotal Terbesar</option>`,
    '        </select>',
    '        <label class="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 cursor-pointer px-2">',
    `          <input type="checkbox" id="rk-lock-toko-price" class="w-3.5 h-3.5 accent-amber-500" ${_rekapanState.lockTokoPrice ? 'checked' : ''} onchange="_rekapanState.lockTokoPrice = this.checked">`,
    '          <span>Kunci ke harga_toko</span>',
    '        </label>',
    '      </div>',
    '      <div class="flex flex-wrap items-center gap-2 shrink-0">',
    '        <button type="button" id="btn-rekapan-update-selected" onclick="prosesUpdateTerpilihLangsung()" disabled class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-black transition-all active:scale-95 shadow-sm">',
    '          <i data-lucide="save" class="w-3.5 h-3.5"></i>',
    '          <span id="rk-btn-update-label">Update Terpilih (0)</span>',
    '        </button>',
    '        <button type="button" onclick="downloadExcel()" class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold transition-all active:scale-95 shadow-sm">',
    '          <i data-lucide="file-spreadsheet" class="w-3.5 h-3.5"></i><span>Excel</span>',
    '        </button>',
    '      </div>',
    '    </div>',
    '',
    '    <div class="flex flex-wrap items-center justify-between gap-2 pt-1 px-1">',
    '      <div>',
    '        <p class="text-[10px] font-extrabold uppercase tracking-wider text-indigo-700">TOTAL REKAPAN PENJUALAN</p>',
    '        <p id="rk-summary-count" class="text-xs font-bold text-slate-600 mt-0.5">0 Nota / Pelanggan</p>',
    '      </div>',
    '      <p id="rk-summary-total" class="text-xl font-black font-mono text-indigo-800">Rp 0</p>',
    '    </div>',
    '',
    '    <div class="overflow-x-auto custom-scrollbar rounded-2xl border border-slate-200 bg-white">',
    '      <table id="rekapan-table" class="w-full text-left border-collapse">',
    `        <thead>${tableHeadHtml}</thead>`,
    `        <tbody id="rekapan-table-body">${rowsHtml}</tbody>`,
    '      </table>',
    '    </div>',
    '  </div>',
    '</div>'
  ].join('\n');

  syncCheckboxes(null);
  _updateRekapanKpiLive();
  if (typeof window._rw2RenderRekapanPaginationBar === 'function') window._rw2RenderRekapanPaginationBar();
  if (typeof refreshIcons === 'function') refreshIcons(container);
}

function setRekapanFilterKeyword(val) {
  _rekapanState.filterKeyword = String(val || '');
  renderRekapanPenjualan();
  const inp = document.getElementById('rk-local-search');
  if (inp) {
    inp.focus();
    const len = inp.value.length;
    inp.setSelectionRange(len, len);
  }
}

function toggleRekapanTokoOnly() {
  _rekapanState.filterTokoOnly = !_rekapanState.filterTokoOnly;
  renderRekapanPenjualan();
}

function setRekapanSort(value) {
  const parts = String(value || 'waktu_desc').split('_');
  _rekapanState.sortField = parts[0] || 'waktu';
  _rekapanState.sortDir = parts[1] === 'asc' ? 'asc' : 'desc';
  renderRekapanPenjualan();
}

// ============================================================================
// SYNC CHECKBOXES & MARK PRICE EDITED
// ============================================================================
function _rxGetCheckboxSourceKeys(chk) {
  if (!chk) return [];
  const gKey = chk.getAttribute('data-group-item-key');
  if (gKey && _rekapanState.groupedItemMap && _rekapanState.groupedItemMap.has(gKey)) {
    return _rekapanState.groupedItemMap.get(gKey).sources.map((s) => s.rowKey);
  }
  const rk = chk.getAttribute('data-row-key');
  return rk ? [rk] : [];
}

function syncCheckboxes(triggerEl = null) {
  const master = document.getElementById('rekapan-check-all');
  const rowChecks = Array.from(document.querySelectorAll('.rekapan-row-check:not(:disabled)'));

  if (triggerEl && (triggerEl === master || triggerEl.getAttribute('data-role') === 'check-all')) {
    const checkAll = Boolean(triggerEl.checked);
    rowChecks.forEach((chk) => {
      chk.checked = checkAll;
      chk.indeterminate = false;
      const srcKeys = _rxGetCheckboxSourceKeys(chk);
      srcKeys.forEach((k) => {
        if (checkAll) _rekapanState.selectedKeys.add(k);
        else _rekapanState.selectedKeys.delete(k);
      });
      const tr = chk.closest('tr');
      const hasEdit = srcKeys.some((k) => _rekapanState.editedPrices.has(k));
      if (tr && !hasEdit) {
        tr.classList.toggle('bg-blue-50/50', checkAll);
      }
    });
  } else if (triggerEl && triggerEl.classList && triggerEl.classList.contains('rekapan-row-check')) {
    const checkVal = Boolean(triggerEl.checked);
    triggerEl.indeterminate = false;
    const srcKeys = _rxGetCheckboxSourceKeys(triggerEl);
    srcKeys.forEach((k) => {
      if (checkVal) _rekapanState.selectedKeys.add(k);
      else _rekapanState.selectedKeys.delete(k);
    });
    const tr = triggerEl.closest('tr');
    const hasEdit = srcKeys.some((k) => _rekapanState.editedPrices.has(k));
    if (tr && !hasEdit) {
      tr.classList.toggle('bg-blue-50/50', checkVal);
    }
  } else {
    // Sinkronisasi visual checkbox per baris dari _rekapanState.selectedKeys
    rowChecks.forEach((chk) => {
      const srcKeys = _rxGetCheckboxSourceKeys(chk);
      if (!srcKeys.length) return;
      const selCnt = srcKeys.filter((k) => _rekapanState.selectedKeys.has(k)).length;
      chk.checked = selCnt === srcKeys.length;
      chk.indeterminate = selCnt > 0 && selCnt < srcKeys.length;
      const tr = chk.closest('tr');
      const hasEdit = srcKeys.some((k) => _rekapanState.editedPrices.has(k));
      if (tr && !hasEdit) {
        tr.classList.toggle('bg-blue-50/50', chk.checked);
      }
    });
  }

  // Perbarui status checkbox header (checked / indeterminate)
  if (master) {
    const checkedCount = rowChecks.filter((c) => c.checked).length;
    const partialCount = rowChecks.filter((c) => c.indeterminate).length;
    if (rowChecks.length === 0) {
      master.checked = false;
      master.indeterminate = false;
    } else if (checkedCount === rowChecks.length) {
      master.checked = true;
      master.indeterminate = false;
    } else if (checkedCount > 0 || partialCount > 0) {
      master.checked = false;
      master.indeterminate = true;
    } else {
      master.checked = false;
      master.indeterminate = false;
    }
  }

  // Hitung berapa baris item sumber yang memiliki perubahan harga aktif
  const editedSelectedCount = Array.from(_rekapanState.selectedKeys)
    .filter((k) => _rekapanState.editedPrices.has(k)).length;
  const totalEdited = _rekapanState.editedPrices.size;
  const activeCount = editedSelectedCount > 0 ? editedSelectedCount : totalEdited;

  const btn = document.getElementById('btn-rekapan-update-selected');
  const lbl = document.getElementById('rk-btn-update-label');
  if (lbl) lbl.textContent = `Update Terpilih (${activeCount})`;
  if (btn) btn.disabled = (activeCount <= 0 || _rekapanState.isUpdating);

  _updateRekapanKpiLive();
}

function markPriceEdited(inputEl) {
  if (!inputEl) return;
  _rxMask(inputEl);

  const groupItemKey = inputEl.getAttribute('data-group-item-key') || '';
  const merged = groupItemKey && _rekapanState.groupedItemMap
    ? _rekapanState.groupedItemMap.get(groupItemKey)
    : null;

  const oldPrice = _rxUnmask(inputEl.getAttribute('data-orig-price') || 0);
  const totalQty = Math.max(0, Number(inputEl.getAttribute('data-qty') || 0));
  const newPrice = Math.max(0, _rxUnmask(inputEl.value));

  const tr = inputEl.closest('tr');
  const subCell = tr?.querySelector('.rk-subtotal-cell');
  const diffNote = tr?.querySelector('.rk-diff-note');
  const rowChk = tr?.querySelector('.rekapan-row-check');

  if (subCell) {
    subCell.textContent = _rxRp(totalQty * newPrice);
  }

  const applyTargets = merged
    ? merged.sources.filter((s) => s.has_detail_array).map((s) => ({
        rowKey: s.rowKey,
        trxId: s.trx_id,
        itemIndex: s.item_index,
        oldPrice: Number(s.harga_asli ?? s.harga ?? oldPrice),
        stokId: s.stok_id || null,
        namaBarang: s.nama_barang || '',
        qty: Math.max(0, Number(s.qty || 0)),
        pelanggan: s.pelanggan || '',
        isToko: Boolean(s.is_toko),
        kodeToko: s.kode_toko || ''
      }))
    : [{
        rowKey: inputEl.getAttribute('data-row-key') || '',
        trxId: inputEl.getAttribute('data-trx-id') || '',
        itemIndex: parseInt(inputEl.getAttribute('data-item-index') || '0', 10),
        oldPrice,
        stokId: inputEl.getAttribute('data-stok-id') || null,
        namaBarang: inputEl.getAttribute('data-nama-barang') || '',
        qty: totalQty,
        pelanggan: inputEl.getAttribute('data-pelanggan') || '',
        isToko: inputEl.getAttribute('data-is-toko') === '1',
        kodeToko: inputEl.getAttribute('data-kode-toko') || ''
      }];

  if (newPrice !== oldPrice) {
    applyTargets.forEach((t) => {
      if (!t.rowKey) return;
      _rekapanState.editedPrices.set(t.rowKey, {
        ...t,
        newPrice
      });
      if (rowChk && !rowChk.disabled) {
        _rekapanState.selectedKeys.add(t.rowKey);
      }
    });

    inputEl.classList.remove('border-slate-200', 'bg-white', 'text-slate-800');
    inputEl.classList.add('border-amber-400', 'bg-amber-50', 'text-amber-900', 'ring-1', 'ring-amber-300');
    if (tr) {
      tr.classList.add('bg-amber-50/70');
      tr.classList.remove('bg-blue-50/50');
    }
    if (diffNote) {
      diffNote.textContent = `Asal: ${_rxRp(oldPrice, false)}`;
      diffNote.classList.remove('hidden');
    }
    if (rowChk && !rowChk.disabled) {
      rowChk.checked = true;
      rowChk.indeterminate = false;
    }
  } else {
    applyTargets.forEach((t) => {
      if (t.rowKey) _rekapanState.editedPrices.delete(t.rowKey);
    });
    inputEl.classList.add('border-slate-200', 'bg-white', 'text-slate-800');
    inputEl.classList.remove('border-amber-400', 'bg-amber-50', 'text-amber-900', 'ring-1', 'ring-amber-300');
    if (tr) tr.classList.remove('bg-amber-50/70');
    if (diffNote) diffNote.classList.add('hidden');
  }

  syncCheckboxes(null);
}

// ============================================================================
// PROSES UPDATE HARGA MASSAL LANGSUNG KE SUPABASE (transaksi + stok.harga_toko)
// ============================================================================
async function prosesUpdateTerpilihLangsung() {
  if (_rekapanState.isUpdating) return false;
  if (!supabaseClient) {
    _rxToast('error', 'Perangkat sedang offline. Tidak dapat memperbarui harga.');
    return false;
  }

  const checkedEdits = Array.from(_rekapanState.selectedKeys)
    .map((k) => _rekapanState.editedPrices.get(k))
    .filter(Boolean);

  const targets = checkedEdits.length > 0
    ? checkedEdits
    : Array.from(_rekapanState.editedPrices.values());

  if (!targets.length) {
    _rxToast('warning', 'Belum ada perubahan harga yang siap diperbarui.');
    return false;
  }

  const invalidZero = targets.find((t) => Number(t.newPrice || 0) <= 0);
  if (invalidZero) {
    _rxToast('warning', `Harga baru untuk "${invalidZero.namaBarang}" harus lebih dari Rp 0.`);
    return false;
  }

  // Kelompokkan berdasarkan trxId
  const byTrx = new Map();
  targets.forEach((t) => {
    if (!byTrx.has(t.trxId)) byTrx.set(t.trxId, []);
    byTrx.get(t.trxId).push(t);
  });

  const lockToko = Boolean(_rekapanState.lockTokoPrice);
  const tokoTargets = lockToko ? targets.filter((t) => t.isToko && t.kodeToko && t.stokId) : [];

  if (window.Swal && typeof window.Swal.fire === 'function') {
    const res = await window.Swal.fire({
      title: 'Update Harga Terpilih?',
      html: [
        '<div class="text-left text-xs space-y-1.5 bg-slate-50 p-3.5 rounded-xl border border-slate-200 mt-2">',
        `  <p>Jumlah item diubah: <b>${targets.length} item</b></p>`,
        `  <p>Transaksi terdampak: <b>${byTrx.size} transaksi</b></p>`,
        `  <p>Kunci harga khusus toko (stok): <b>${tokoTargets.length > 0 ? tokoTargets.length + ' item' : 'Tidak'}</b></p>`,
        '</div>'
      ].join('\n'),
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Ya, Perbarui Sekarang',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#d97706',
      customClass: { popup: 'rounded-3xl' }
    });
    if (!res.isConfirmed) return false;
  }

  _rekapanState.isUpdating = true;
  syncCheckboxes(null);
  if (typeof showLoading === 'function') showLoading('Memperbarui harga transaksi...');

  let okTrx = 0;
  let failTrx = 0;
  let lockedCount = 0;
  const processedKeys = [];

  try {
    const sourceRows = _rxGetSourceTransactions(window.allTransactions);

    for (const [trxId, edits] of byTrx.entries()) {
      try {
        let trxRow = sourceRows.find((r) => String(r.id) === String(trxId));
        if (!trxRow) {
          const { data: freshRow, error: fetchErr } = await supabaseClient
            .from('transaksi')
            .select('*')
            .eq('id', trxId)
            .single();
          if (fetchErr || !freshRow) throw new Error(`Transaksi ${trxId} tidak ditemukan.`);
          trxRow = freshRow;
        }

        const { items, shape, detail } = _rxExtractItems(trxRow);
        if (!items.length || shape === 'none') {
          throw new Error(`Transaksi ${trxId} tidak memiliki array item pada detail_json.`);
        }

        const clonedItems = items.map((it) => ({ ...it }));
        let oldItemsSum = 0;
        clonedItems.forEach((it) => {
          const q = Math.max(0, Number(it.qty ?? it.jumlah ?? 1));
          const h = Math.max(0, Number(it.harga ?? it.harga_satuan ?? 0));
          oldItemsSum += Number(it.subtotal ?? (q * h));
        });

        edits.forEach((ed) => {
          if (clonedItems[ed.itemIndex]) {
            const qty = Math.max(0, Number(clonedItems[ed.itemIndex].qty ?? clonedItems[ed.itemIndex].jumlah ?? ed.qty ?? 1));
            clonedItems[ed.itemIndex].harga = ed.newPrice;
            if ('harga_satuan' in clonedItems[ed.itemIndex]) {
              clonedItems[ed.itemIndex].harga_satuan = ed.newPrice;
            }
            clonedItems[ed.itemIndex].subtotal = qty * ed.newPrice;
          }
        });

        const newItemsSum = clonedItems.reduce((sum, it) => {
          const q = Math.max(0, Number(it.qty ?? it.jumlah ?? 1));
          const h = Math.max(0, Number(it.harga ?? it.harga_satuan ?? 0));
          return sum + (q * h);
        }, 0);

        const diskon = Math.max(0, Number(trxRow.diskon ?? detail?.diskon ?? 0));
        const newTotal = Math.max(0, newItemsSum - diskon);
        const oldTotal = Math.max(0, Number(detail?.total ?? (oldItemsSum - diskon)));
        const oldMasuk = Number(trxRow.masuk || 0);
        const wasPaidInFull = (Number(detail?.sisa ?? 0) <= 0) && Math.abs(oldMasuk - oldTotal) <= 1;

        let nextDetail = null;
        if (shape === 'array') {
          nextDetail = clonedItems;
        } else {
          const key = shape === 'barang' ? 'barang' : 'items';
          nextDetail = {
            ...detail,
            [key]: clonedItems,
            subtotal: newItemsSum,
            total: newTotal,
            sisa: wasPaidInFull ? 0 : Math.max(0, newTotal - oldMasuk)
          };
        }

        const updatePatch = { detail_json: nextDetail };
        if (wasPaidInFull && Number(trxRow.masuk || 0) >= 0) {
          updatePatch.masuk = newTotal;
        }

        const { error: updErr } = await supabaseClient
          .from('transaksi')
          .update(updatePatch)
          .eq('id', trxId);

        if (updErr) throw updErr;

        okTrx += 1;
        edits.forEach((ed) => processedKeys.push(ed.rowKey));
      } catch (err) {
        failTrx += 1;
        console.error(`[rekapan-export] Gagal update ${trxId}:`, err);
      }
    }

    // Sinkronisasi opsional ke JSONB stok.harga_toko untuk pelanggan TOKO
    if (lockToko && tokoTargets.length > 0) {
      const latestPerStock = new Map();
      tokoTargets.forEach((t) => {
        latestPerStock.set(`${t.stokId}::${t.kodeToko}`, t);
      });

      for (const entry of latestPerStock.values()) {
        try {
          let stockRow = (typeof getStockById === 'function') ? getStockById(entry.stokId) : null;
          if (!stockRow) {
            const { data } = await supabaseClient.from('stok').select('*').eq('id', entry.stokId).single();
            stockRow = data;
          }
          if (!stockRow) continue;

          const currentMap = (typeof parseHargaTokoMap === 'function')
            ? parseHargaTokoMap(stockRow.harga_toko)
            : (stockRow.harga_toko && typeof stockRow.harga_toko === 'object' ? { ...stockRow.harga_toko } : {});
          const nextMap = { ...currentMap, [entry.kodeToko]: Math.round(Number(entry.newPrice)) };

          const { data: updatedStock, error: stErr } = await supabaseClient
            .from('stok')
            .update({ harga_toko: nextMap })
            .eq('id', stockRow.id)
            .select()
            .single();

          if (!stErr && updatedStock) {
            lockedCount += 1;
            if (typeof productMaster !== 'undefined' && Array.isArray(productMaster)) {
              productMaster = productMaster.map((p) => (String(p.id) === String(updatedStock.id) ? updatedStock : p));
              if (typeof allProducts !== 'undefined') allProducts = productMaster;
            }
          }
        } catch (err) {
          console.warn('[rekapan-export] Gagal update stok.harga_toko:', err);
        }
      }
    }

    processedKeys.forEach((k) => {
      _rekapanState.editedPrices.delete(k);
      _rekapanState.selectedKeys.delete(k);
    });

    if (typeof fetchTransactions === 'function') {
      await fetchTransactions({ force: true, silent: true });
    }
    if (typeof window.fetchBalances === 'function') {
      window.fetchBalances({ silent: true }).catch(() => {});
    }
    renderRekapanPenjualan();

    const msg = `Berhasil memperbarui ${okTrx} transaksi` +
      (lockedCount > 0 ? `, ${lockedCount} harga toko dikunci` : '') +
      (failTrx > 0 ? ` (${failTrx} gagal)` : '') + '.';
    _rxToast(failTrx > 0 ? 'warning' : 'success', msg, 4000);
    return okTrx > 0;
  } finally {
    _rekapanState.isUpdating = false;
    if (typeof hideLoading === 'function') hideLoading();
    syncCheckboxes(null);
  }
}

// ============================================================================
// HELPER INTEGRASI GOOGLE APPS SCRIPT (doPost simpan_rekapan_harian_v2)
// ============================================================================
function _rxToIsoDateStandard(raw) {
  const str = String(raw || '').trim();
  if (!str) return '';
  const mIso = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (mIso) return `${mIso[1]}-${mIso[2]}-${mIso[3]}`;
  const mDmy = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (mDmy) {
    const dd = String(mDmy[1]).padStart(2, '0');
    const mm = String(mDmy[2]).padStart(2, '0');
    return `${mDmy[3]}-${mm}-${dd}`;
  }
  return '';
}

function _rxEvalPiutangRowPaid(p) {
  if (!p || typeof p !== 'object') return null;
  if (p.is_lunas === true || p.lunas === true) return true;

  const statusStr = String(p.status ?? p.status_bayar ?? p.status_piutang ?? '').trim().toUpperCase();
  const hasBelum = /BELUM|PENDING|SEBAGIAN|CICIL|AKTIF|OPEN|UNPAID|TERUTANG/.test(statusStr);
  const hasLunas = !hasBelum && /\b(LUNAS|PAID|SELESAI)\b/.test(statusStr);

  const sisaCandidates = [p.sisa, p.sisa_piutang, p.sisa_tagihan, p.nominal_sisa];
  let sisaVal = null;
  for (const cand of sisaCandidates) {
    if (cand !== undefined && cand !== null && cand !== '') {
      const num = Number(cand);
      if (Number.isFinite(num)) {
        sisaVal = num;
        break;
      }
    }
  }

  if (sisaVal === null) {
    const totalCand = p.total ?? p.total_tagihan ?? p.total_piutang ?? p.nominal ?? p.jumlah_piutang ?? p.jumlah;
    const bayarCand = p.dp ?? p.terbayar ?? p.sudah_dibayar ?? p.dibayar ?? p.total_bayar ?? p.jumlah_bayar;
    if (totalCand !== undefined && totalCand !== null && totalCand !== '' &&
        bayarCand !== undefined && bayarCand !== null && bayarCand !== '') {
      const t = Number(totalCand);
      const b = Number(bayarCand);
      if (Number.isFinite(t) && Number.isFinite(b)) {
        sisaVal = t - b;
      }
    }
  }

  if (/BATAL|DIHAPUS|CANCEL/.test(statusStr)) return null;
  if (sisaVal !== null) return sisaVal <= 0;
  if (hasBelum) return false;
  if (hasLunas) return true;
  return null;
}

function _rxExtractPiutangTrxIds(p) {
  const keys = ['id_penjualan', 'trx_id', 'id_transaksi', 'transaksi_id', 'id_trx', 'ref_id', 'referensi'];
  const out = [];
  for (const k of keys) {
    const v = p[k];
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      out.push(String(v).trim().toUpperCase());
    }
  }
  if (typeof p.id === 'string' && /^TRX-/i.test(p.id.trim())) {
    out.push(p.id.trim().toUpperCase());
  }
  if (p.detail && typeof p.detail === 'object') {
    for (const k of ['id_penjualan', 'trx_id', 'id_transaksi', 'transaksi_id']) {
      const v = p.detail[k];
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        out.push(String(v).trim().toUpperCase());
      }
    }
  }
  return Array.from(new Set(out));
}

async function _rxFetchAllTableSafe(tableName, selectCols, opts = null) {
  if (typeof supabaseClient === 'undefined' || !supabaseClient) {
    if (opts && typeof opts === 'object') opts.failed = true;
    return [];
  }
  const pageSize = 1000;
  const orderCol = (opts && opts.orderCol) ? String(opts.orderCol) : '';
  const loadWithSelect = async (cols, useOrderCol) => {
    const rows = [];
    let from = 0;
    while (true) {
      let query = supabaseClient.from(tableName).select(cols);
      if (useOrderCol) query = query.order(useOrderCol, { ascending: true });
      const { data, error } = await query.range(from, from + pageSize - 1);
      if (error) {
        if (rows.length > 0 && (error.code === 'PGRST103' || /requested range not satisfiable/i.test(String(error.message || '')))) {
          break;
        }
        throw error;
      }
      if (!Array.isArray(data) || data.length === 0) break;
      rows.push(...data);
      from += data.length;
      if (from >= 200000) break;
    }
    return rows;
  };
  const attempts = [[selectCols, orderCol]];
  if (selectCols !== '*') attempts.push(['*', orderCol]);
  if (orderCol) attempts.push(['*', '']);
  let lastErr = null;
  for (const [cols, ord] of attempts) {
    try {
      return await loadWithSelect(cols, ord);
    } catch (err) {
      lastErr = err;
    }
  }
  console.warn(`[rekapan-export] Gagal membaca tabel ${tableName}:`, lastErr);
  if (opts && typeof opts === 'object') opts.failed = true;
  return [];
}

async function _rxLoadGasLookupMaps() {
  const stokById = new Map();
  const stokByName = new Map();
  const warnaByName = new Map();
  const piutangPaidMap = new Map();

  const memPelanggan = (typeof dataPelangganGlobal !== 'undefined' && Array.isArray(dataPelangganGlobal))
    ? dataPelangganGlobal
    : [];
  memPelanggan.forEach((p) => {
    if (!p || !p.nama) return;
    const w = String(p.warna || '').trim();
    if (w) warnaByName.set(String(p.nama).trim().toUpperCase(), w);
  });

  const registerPiutangRows = (rows) => {
    if (!Array.isArray(rows)) return;
    rows.forEach((p) => {
      if (!p || typeof p !== 'object') return;
      const paidState = _rxEvalPiutangRowPaid(p);
      if (paidState === null) return;
      const ids = _rxExtractPiutangTrxIds(p);
      ids.forEach((idUpper) => {
        const cur = piutangPaidMap.get(idUpper) || { anyUnpaid: false, anyPaid: false };
        if (paidState) cur.anyPaid = true;
        else cur.anyUnpaid = true;
        piutangPaidMap.set(idUpper, cur);
      });
    });
  };

  if (typeof piutangList !== 'undefined' && Array.isArray(piutangList)) {
    registerPiutangRows(piutangList);
  } else if (Array.isArray(window.piutangList)) {
    registerPiutangRows(window.piutangList);
  }

  const piutangFetchOpts = { orderCol: 'id_penjualan', failed: false };
  const [stokRows, pelangganRows, piutangRows] = await Promise.all([
    _rxFetchAllTableSafe('stok', 'id, nama_barang, kategori, harga_jual_reseller'),
    _rxFetchAllTableSafe('pelanggan', 'id, nama, warna, is_toko, kode_toko'),
    _rxFetchAllTableSafe('piutang', '*', piutangFetchOpts)
  ]);

  stokRows.forEach((s) => {
    if (!s || typeof s !== 'object') return;
    if (s.id !== undefined && s.id !== null) {
      stokById.set(String(s.id).trim(), s);
    }
    const nm = String(s.nama_barang ?? s.nama ?? '').trim().toUpperCase();
    if (nm && !stokByName.has(nm)) {
      stokByName.set(nm, s);
    }
  });

  pelangganRows.forEach((p) => {
    if (!p || typeof p !== 'object') return;
    const nm = String(p.nama || '').trim().toUpperCase();
    const w = String(p.warna || '').trim();
    if (nm && w) warnaByName.set(nm, w);
  });

  if (piutangRows.length > 0) {
    piutangPaidMap.clear();
    registerPiutangRows(piutangRows);
  }

  return { stokById, stokByName, warnaByName, piutangPaidMap, piutangLoadFailed: Boolean(piutangFetchOpts.failed) };
}

function _rxResolveWarnaPelanggan(namaPelanggan, warnaByName, fallbackRowWarna) {
  const isValidColor = (c) => /^#[0-9a-f]{3,8}$/i.test(c) || /^[a-z]+$/i.test(c);
  const raw = String(namaPelanggan || '').trim();
  if (raw && raw !== '-') {
    const rawUp = raw.toUpperCase();
    if (warnaByName.has(rawUp)) {
      const c = String(warnaByName.get(rawUp) || '').trim();
      if (isValidColor(c)) return c;
    }
    const strippedUp = raw.replace(/\s*\([A-Z0-9]{1,3}\)\s*$/i, '').trim().toUpperCase();
    if (strippedUp && warnaByName.has(strippedUp)) {
      const c = String(warnaByName.get(strippedUp) || '').trim();
      if (isValidColor(c)) return c;
    }
  }
  const fb = String(fallbackRowWarna || '').trim();
  return isValidColor(fb) ? fb : '#FFFFFF';
}

function _rxIsSourcePaid(s, piutangPaidMap) {
  const trxIdUp = String(s?.trx_id || '').trim().toUpperCase();
  if (trxIdUp && piutangPaidMap.has(trxIdUp)) {
    const st = piutangPaidMap.get(trxIdUp);
    if (st.anyUnpaid) return false;
    if (st.anyPaid) return true;
  }
  const sisa = Number(s?.trx_sisa_total ?? s?.sisa_trx ?? 0);
  if (sisa > 0) return false;
  const rawStatus = String(s?.trx_status_raw || '').trim().toUpperCase();
  if (rawStatus && /BELUM|PENDING|SEBAGIAN|CICIL|UNPAID|TERUTANG/.test(rawStatus)) return false;
  return true;
}

// ============================================================================
// KIRIM REKAPAN KE SPREADSHEET (KONTRAK doPost simpan_rekapan_harian_v2)
// ============================================================================
async function kirimRekapanKeSpreadsheet() {
  const rawCfgSheet = (typeof getSetting === 'function') ? getSetting('rekap_spreadsheet_config', {}) : {};
  let cfgSheet = {};
  if (rawCfgSheet && typeof rawCfgSheet === 'object') {
    cfgSheet = rawCfgSheet;
  } else if (typeof rawCfgSheet === 'string') {
    try { cfgSheet = JSON.parse(rawCfgSheet) || {}; } catch (_) { cfgSheet = {}; }
  }

  const urlCfg = String(cfgSheet.script_url || '').trim();
  const urlLegacy = String((typeof getSetting === 'function' ? getSetting('apps_script_url', '') : '') || '').trim();
  const url = /^https?:\/\//i.test(urlCfg) ? urlCfg : urlLegacy;
  const actionName = String(cfgSheet.action || 'simpan_rekapan_harian_v2').trim() || 'simpan_rekapan_harian_v2';
  const ketBelumBayar = String(cfgSheet.ket_belum_bayar || 'Belum Bayar').trim() || 'Belum Bayar';

  if (!url || !/^https?:\/\//i.test(url)) {
    const msg = 'URL Apps Script belum dikonfigurasi. Isi "rekap_spreadsheet_config.script_url" atau "apps_script_url" pada tabel app_settings di Supabase terlebih dahulu.';
    if (window.Swal) {
      await window.Swal.fire({ icon: 'warning', title: 'Konfigurasi Belum Lengkap', text: msg, confirmButtonColor: '#2563eb' });
    } else {
      _rxToast('warning', msg, 4500);
    }
    return false;
  }

  const rows = getProcessedRekapanRows();
  if (!rows.length) {
    _rxToast('warning', 'Tidak ada baris rekapan untuk dikirim.');
    return false;
  }

  const previewGroups = buildGroupedRekapanGroups(rows, { useEditedPrices: true });
  const previewEntries = [];
  const invalidDates = [];
  const dateSet = new Set();

  previewGroups.forEach((g) => {
    g.items.forEach((it) => {
      const isoDate = _rxToIsoDateStandard(it.dateKey || g.dateKey) || _rxToIsoDateStandard(it.tgl_label || g.tgl_label);
      if (!isoDate) {
        invalidDates.push(String(it.tgl_label || g.tgl_label || '-'));
        return;
      }
      dateSet.add(isoDate);
      previewEntries.push({ g, it, isoDate });
    });
  });

  if (!previewEntries.length) {
    _rxToast('error', `Tanggal transaksi tidak valid untuk dikirim (${invalidDates.slice(0, 3).join(', ')}).`);
    return false;
  }

  // Urutkan kronologis per tanggal, lalu pelanggan A-Z, barang A-Z, harga naik
  previewEntries.sort((a, b) => {
    if (a.isoDate !== b.isoDate) return a.isoDate.localeCompare(b.isoDate);
    const pc = String(a.g.pelanggan || '').localeCompare(String(b.g.pelanggan || ''), 'id', { sensitivity: 'base' });
    if (pc !== 0) return pc;
    const bc = String(a.it.nama_barang || '').localeCompare(String(b.it.nama_barang || ''), 'id', { sensitivity: 'base' });
    if (bc !== 0) return bc;
    return Number(a.it.harga_asli ?? a.it.harga ?? 0) - Number(b.it.harga_asli ?? b.it.harga ?? 0);
  });

  const sortedDates = Array.from(dateSet).sort();
  const totalQty = previewEntries.reduce((s, e) => s + Number(e.it.qty || 0), 0);
  const totalOmset = previewEntries.reduce((s, e) => s + Number(e.it.subtotal || 0), 0);
  const shop = _rxGetActiveShop();
  const periodLabel = _rxGetPeriodLabel();

  // Deteksi filter cabang / kata kunci / lokal aktif untuk peringatan timpa tanggal
  const activeFilters = [];
  const isBranchFiltered = Boolean(
    (shop && !shop.is_admin && shop.kode && String(shop.kode).toLowerCase() !== 'administrator') ||
    (typeof _riwayatState !== 'undefined' && _riwayatState && (
      (_riwayatState.filterToko && !['all', 'semua', ''].includes(String(_riwayatState.filterToko).toLowerCase())) ||
      (_riwayatState.shopFilter && !['all', 'semua', ''].includes(String(_riwayatState.shopFilter).toLowerCase()))
    ))
  );
  if (isBranchFiltered) {
    activeFilters.push(`Cabang: ${shop?.label_tampil || shop?.nama || shop?.kode || 'Terfilter'}`);
  }
  const kwRekapan = String(_rekapanState.filterKeyword || '').trim();
  if (kwRekapan) activeFilters.push(`Kata kunci rekapan: "${kwRekapan}"`);
  if (_rekapanState.filterTokoOnly) activeFilters.push('Filter khusus pelanggan toko');

  if (typeof _riwayatState !== 'undefined' && _riwayatState) {
    const kwRiwayat = String(_riwayatState.searchQuery || _riwayatState.keyword || _riwayatState.filterKeyword || _riwayatState.search || '').trim();
    if (kwRiwayat) activeFilters.push(`Kata kunci riwayat: "${kwRiwayat}"`);
    const fKat = String(_riwayatState.filterKategori || '').trim();
    if (fKat && !['all', 'semua'].includes(fKat.toLowerCase())) activeFilters.push(`Kategori: ${fKat}`);
    const fMet = String(_riwayatState.filterMetode || '').trim();
    if (fMet && !['all', 'semua'].includes(fMet.toLowerCase())) activeFilters.push(`Metode: ${fMet}`);
    const fPel = String(_riwayatState.filterPelanggan || '').trim();
    if (fPel && !['all', 'semua'].includes(fPel.toLowerCase())) activeFilters.push(`Pelanggan: ${fPel}`);
  }

  try {
    const unfilteredCount = getProcessedRekapanRows(null, { ignoreLocalFilter: true, noCache: true }).length;
    if (rows.length < unfilteredCount && activeFilters.length === 0) {
      activeFilters.push(`Filter lokal aktif (${rows.length}/${unfilteredCount} baris)`);
    }
  } catch (_) {}

  const datePreviewText = sortedDates.length > 5
    ? `${sortedDates.slice(0, 4).join(', ')}, ... (+${sortedDates.length - 4} tanggal lain)`
    : sortedDates.join(', ');

  let hostLabel = url;
  try { hostLabel = new URL(url).hostname; } catch (_) {}

  const filterWarningHtml = activeFilters.length > 0
    ? [
        '<div class="text-left text-[11px] leading-relaxed bg-rose-50 text-rose-800 p-3 rounded-xl border border-rose-300 mt-2.5">',
        '  <p class="font-extrabold text-rose-700 mb-1">&#9888; PERINGATAN: Filter Aktif!</p>',
        `  <p>Filter aktif: <b>${_rxEsc(activeFilters.join(' | '))}</b></p>`,
        '  <p class="mt-1">Apps Script akan <b>menghapus &amp; menimpa seluruh baris lama</b> pada tanggal yang sama di Sheet <b>Rekapan Harian</b>, termasuk transaksi lain yang sedang tersembunyi oleh filter.</p>',
        `  <p class="font-mono font-bold text-rose-900 mt-1">Tanggal tertimpa: ${_rxEsc(datePreviewText)}</p>`,
        '</div>'
      ].join('\n')
    : '';

  if (window.Swal && typeof window.Swal.fire === 'function') {
    const confirmRes = await window.Swal.fire({
      title: 'Kirim Rekapan ke Spreadsheet?',
      html: [
        '<div class="text-left text-xs space-y-1.5 bg-slate-50 p-3.5 rounded-xl border border-slate-200 mt-2">',
        `  <p>Cabang: <b>${_rxEsc(shop?.label_tampil || 'Semua')}</b></p>`,
        `  <p>Periode: <b>${_rxEsc(periodLabel)}</b></p>`,
        `  <p>Mode Kirim: <b>Grouped (${previewEntries.length} baris dari ${rows.length} item)</b></p>`,
        `  <p>Tanggal: <b class="font-mono text-[11px]">${_rxEsc(datePreviewText)}</b> (${sortedDates.length} hari)</p>`,
        `  <p>Total Qty / Omset: <b>${totalQty} qty</b> / <b class="text-emerald-700">${_rxEsc(_rxRp(totalOmset))}</b></p>`,
        `  <p>Tujuan: <span class="font-mono text-[11px]">${_rxEsc(hostLabel)}</span></p>`,
        '</div>',
        filterWarningHtml
      ].join('\n'),
      icon: activeFilters.length > 0 ? 'warning' : 'question',
      showCancelButton: true,
      confirmButtonText: activeFilters.length > 0 ? 'Tetap Kirim & Timpa' : 'Kirim Sekarang',
      cancelButtonText: 'Batal',
      confirmButtonColor: activeFilters.length > 0 ? '#dc2626' : '#0d9488',
      customClass: { popup: 'rounded-3xl' }
    });
    if (!confirmRes.isConfirmed) return false;
  }

  let payload = null;
  if (typeof showLoading === 'function') showLoading('Menyiapkan & mengirim data ke Spreadsheet...');
  try {
    const { stokById, stokByName, warnaByName, piutangPaidMap, piutangLoadFailed } = await _rxLoadGasLookupMaps();
    if (piutangLoadFailed) {
      throw new Error('Gagal membaca tabel piutang dari Supabase. Pengiriman dibatalkan agar status belum lunas tidak terkirim sebagai Lunas.');
    }

    const dailyOmsetMap = new Map();
    previewEntries.forEach((entry) => {
      const sub = Math.round(Number(entry.it.subtotal || 0));
      dailyOmsetMap.set(entry.isoDate, (dailyOmsetMap.get(entry.isoDate) || 0) + sub);
    });

    const items = previewEntries.map((entry) => {
      const { g, it, isoDate } = entry;
      const sources = Array.isArray(it.sources) ? it.sources : [];
      const namaBarang = String(it.nama_barang || '-').trim().toUpperCase();

      let stokRow = null;
      for (const s of sources) {
        if (s && s.stok_id !== undefined && s.stok_id !== null && String(s.stok_id).trim() !== '') {
          const found = stokById.get(String(s.stok_id).trim());
          if (found) { stokRow = found; break; }
        }
      }
      if (!stokRow) {
        stokRow = stokByName.get(namaBarang) || null;
      }

      const rawReseller = Number(stokRow?.harga_jual_reseller ?? 0);
      const hargaReseller = (Number.isFinite(rawReseller) && rawReseller >= 0) ? Math.round(rawReseller) : 0;

      const qty = Number(it.qty || 0);
      const subtotal = Math.round(Number(it.subtotal || 0));
      let hargaJual = Number(it.harga_asli ?? it.harga ?? 0);
      if (sources.length > 0) {
        const effPrices = sources.map((s) => {
          const ed = _rekapanState.editedPrices.get(s.rowKey);
          return ed ? Number(ed.newPrice) : Number(s.harga ?? it.harga_asli ?? 0);
        });
        const uniqueEff = Array.from(new Set(effPrices.map((v) => Math.round(v))));
        if (uniqueEff.length === 1) {
          hargaJual = uniqueEff[0];
        } else if (qty > 0) {
          hargaJual = Math.round(subtotal / qty);
        }
      }
      if (!Number.isFinite(hargaJual) || hargaJual < 0) hargaJual = 0;

      let lot = String(it.kategori || '').trim().toUpperCase();
      if (!lot || lot === 'PENJUALAN') {
        lot = String(stokRow?.kategori || '').trim().toUpperCase();
      }

      const trxIdList = [];
      const trxIdSeen = new Set();
      sources.forEach((s) => {
        const tid = String(s?.trx_id || '').trim();
        if (tid && !trxIdSeen.has(tid)) {
          trxIdSeen.add(tid);
          trxIdList.push(tid);
        }
      });

      const invoiceJoined = Array.isArray(it.invoices) ? it.invoices.filter(Boolean).join(', ') : '';

      const allPaid = sources.length > 0 ? sources.every((s) => _rxIsSourcePaid(s, piutangPaidMap)) : true;
      const ketBayar = allPaid ? 'Lunas' : ketBelumBayar;

      const fallbackWarna = sources.find((s) => s && s.warna_pelanggan)?.warna_pelanggan || '';
      const warnaPelanggan = _rxResolveWarnaPelanggan(g.pelanggan, warnaByName, fallbackWarna);

      return {
        tanggal_standar: isoDate,
        tanggal: it.tgl_label || g.tgl_label || isoDate,
        total_omset_harian: Math.round(dailyOmsetMap.get(isoDate) || 0),
        barang: namaBarang,
        harga_reseller: hargaReseller,
        harga_jual: Math.round(hargaJual),
        qty,
        subtotal,
        kategori: lot,
        ketBayar,
        pelanggan: g.pelanggan || '-',
        invoice: invoiceJoined,
        id_transaksi: trxIdList.join(', '),
        warna_pelanggan: warnaPelanggan
      };
    });

    payload = {
      action: actionName,
      items
    };

    // text/plain menghindari CORS preflight OPTIONS pada Google Apps Script Web App
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });

    let resultText = '';
    try { resultText = await response.text(); } catch (_) {}

    if (!response.ok) {
      throw new Error(`Server merespons status ${response.status}`);
    }

    let parsed = null;
    try { parsed = resultText ? JSON.parse(resultText) : null; } catch (_) {}
    if (!parsed && /<html|<!doctype/i.test(resultText)) {
      throw new Error('Respons server bukan JSON (cek izin Deploy Apps Script: Anyone / Siapa saja).');
    }
    if (parsed && (parsed.status === 'error' || parsed.success === false)) {
      throw new Error(parsed.message || parsed.error || 'Apps Script menolak permintaan.');
    }

    _rxToast('success', parsed?.message || `Rekapan (${items.length} baris grup, ${sortedDates.length} tanggal) berhasil dikirim ke Spreadsheet!`);
    return parsed || true;
  } catch (err) {
    console.warn('[rekapan-export] kirimRekapanKeSpreadsheet error:', err);
    if (err instanceof TypeError && payload && window.Swal) {
      const retry = await window.Swal.fire({
        icon: 'info',
        title: 'Kirim Tanpa Balasan CORS?',
        text: 'Browser membatasi pembacaan balasan dari Google Apps Script. Coba kirim ulang dalam mode no-cors? Setelah itu periksa langsung Spreadsheet Anda.',
        showCancelButton: true,
        confirmButtonText: 'Kirim Ulang (no-cors)',
        cancelButtonText: 'Tutup',
        confirmButtonColor: '#0d9488',
        customClass: { popup: 'rounded-3xl' }
      });
      if (retry.isConfirmed) {
        try {
          await fetch(url, {
            method: 'POST',
            mode: 'no-cors',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify(payload)
          });
          _rxToast('info', 'Permintaan dikirim (no-cors). Cek Spreadsheet untuk memverifikasi.');
          return true;
        } catch (retryErr) {
          _rxToast('error', `Gagal kirim ulang (no-cors): ${retryErr.message}`, 4500);
          return false;
        }
      }
    } else {
      _rxToast('error', `Gagal kirim ke Spreadsheet: ${err.message}`, 4500);
    }
    return false;
  } finally {
    if (typeof hideLoading === 'function') hideLoading();
  }
}

// ============================================================================
// SALIN REKAPAN KE CLIPBOARD (TSV SPREADSHEET ATAU TEKS WHATSAPP)
// ============================================================================
async function _rxCopyText(text, successMsg) {
  if (typeof clipboard === 'function') {
    await clipboard(text, successMsg);
    return true;
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    _rxToast('success', successMsg);
    return true;
  } catch (err) {
    _rxToast('error', 'Gagal menyalin ke clipboard.');
    return false;
  }
}

async function salinRekapanKeClipboard(formatMode = null) {
  const rows = getProcessedRekapanRows();
  if (!rows.length) {
    _rxToast('warning', 'Tidak ada data rekapan untuk disalin.');
    return false;
  }

  const isGrouped = _rekapanState.viewMode !== 'detail';
  const groups = buildGroupedRekapanGroups(rows, { useEditedPrices: true });

  let mode = formatMode;
  if (!mode && window.Swal && typeof window.Swal.fire === 'function') {
    const pick = await window.Swal.fire({
      title: 'Pilih Format Salin',
      text: isGrouped
        ? `${groups.length} nota/pelanggan (${rows.length} item) siap disalin.`
        : `${rows.length} baris rekapan siap disalin.`,
      showDenyButton: true,
      showCancelButton: true,
      confirmButtonText: 'Tabel (Excel / Sheets)',
      denyButtonText: 'Teks WhatsApp',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#059669',
      denyButtonColor: '#2563eb',
      customClass: { popup: 'rounded-3xl' }
    });
    if (pick.isDismissed) return false;
    mode = pick.isConfirmed ? 'tsv' : 'wa';
  }
  if (!mode) mode = 'tsv';

  const cleanTab = (v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();

  if (mode === 'wa') {
    const shop = _rxGetActiveShop();
    const totalQty = rows.reduce((s, r) => s + Number(r.qty || 0), 0);
    const totalOmset = groups.reduce((s, g) => s + Number(g.totalOmset || 0), 0);
    const lines = [
      `*REKAPAN PENJUALAN${shop?.label_tampil ? ' - ' + shop.label_tampil.toUpperCase() : ''}*`,
      `Periode: ${_rxGetPeriodLabel()}`,
      ''
    ];
    if (isGrouped) {
      groups.forEach((g, gIdx) => {
        lines.push(`*${gIdx + 1}. ${g.tgl_label} - ${g.pelanggan}*`);
        g.items.forEach((it) => {
          const invTxt = it.invoices.length ? ` [${it.invoices.join(', ')}]` : '';
          lines.push(`- ${it.nama_barang}${invTxt} (${it.qty} x ${_rxRp(it.harga_asli, false)}) = ${_rxRp(it.subtotal)}`);
        });
        lines.push(`  Subtotal: *${_rxRp(g.totalOmset)}*`);
        lines.push('');
      });
    } else {
      rows.forEach((r, idx) => {
        const invTxt = r.invoice ? ` [${r.invoice}]` : '';
        lines.push(`${idx + 1}. ${r.tgl_label} | ${r.pelanggan}${invTxt} | ${r.nama_barang} (${r.qty} x ${_rxRp(r.harga, false)}) = *${_rxRp(r.subtotal)}*`);
      });
      lines.push('');
    }
    const waNotaSet = new Set();
    rows.forEach((r, idx) => {
      const k = r && (r.trx_id || r.id || r.invoice || r.rowKey);
      waNotaSet.add(k ? String(k) : `__row_${idx}`);
    });
    lines.push(`Nota / Pelanggan: *${waNotaSet.size.toLocaleString('id-ID')} Nota / ${groups.length.toLocaleString('id-ID')} Pelanggan*`);
    lines.push(`Total Qty: *${totalQty}*`);
    lines.push(`*TOTAL OMSET: ${_rxRp(totalOmset)}*`);
    const text = lines.join('\n');
    await _rxCopyText(text, 'Rekapan format WhatsApp disalin!');
    return text;
  }

  if (isGrouped) {
    const header = ['Tanggal', 'Pelanggan', 'Invoice', 'Barang', 'Harga', 'Qty', 'Subtotal', 'Total Omset'].join('\t');
    const bodyLines = [];
    groups.forEach((g) => {
      g.items.forEach((it, idx) => {
        bodyLines.push([
          idx === 0 ? cleanTab(g.tgl_label) : '',
          idx === 0 ? cleanTab(g.pelanggan) : '',
          cleanTab(it.invoices.join(', ')),
          cleanTab(it.nama_barang),
          Number(it.harga_asli || 0),
          Number(it.qty || 0),
          Number(it.subtotal || 0),
          idx === 0 ? Number(g.totalOmset || 0) : ''
        ].join('\t'));
      });
    });
    const tsv = `${header}\n${bodyLines.join('\n')}`;
    await _rxCopyText(tsv, `Rekapan terkelompok (${groups.length} nota/pelanggan) disalin! Tempel langsung ke Excel / Sheets.`);
    return tsv;
  }

  const header = ['Tanggal', 'ID Transaksi', 'Pelanggan', 'Invoice', 'Kategori', 'Nama Barang', 'Qty', 'Harga Satuan', 'Subtotal', 'Metode', 'Cabang'].join('\t');
  const body = rows.map((r) => [
    cleanTab(r.tgl_label),
    cleanTab(r.trx_id),
    cleanTab(r.pelanggan),
    cleanTab(r.invoice || ''),
    cleanTab(r.kategori),
    cleanTab(r.nama_barang),
    Number(r.qty || 0),
    Number(r.harga || 0),
    Number(r.subtotal || 0),
    cleanTab(r.metode_label),
    cleanTab(r.toko_nama)
  ].join('\t')).join('\n');

  const tsv = `${header}\n${body}`;
  await _rxCopyText(tsv, `Rekapan TSV (${rows.length} baris) disalin! Tempel langsung ke Excel / Sheets.`);
  return tsv;
}

// ============================================================================
// DOWNLOAD EXCEL MULTI-TABEL (getSetting('excel_config') & NAMA TOKO AKTIF)
// ============================================================================
function downloadExcel(options = {}) {
  if (typeof window === 'undefined' || typeof window.XLSX === 'undefined') {
    _rxToast('error', 'Library Excel (SheetJS / XLSX) belum termuat.');
    return false;
  }

  const sourceTrx = _rxGetSourceTransactions(options.transactions || null);
  const rekapanRows = getProcessedRekapanRows(sourceTrx, { noCache: true, ignoreLocalFilter: true });

  if (!sourceTrx.length && !rekapanRows.length) {
    _rxToast('warning', 'Tidak ada data transaksi pada periode ini untuk diekspor.');
    return false;
  }

  const shop = _rxGetActiveShop();
  const cfg = _rxGetExcelConfig(shop);
  const periodLabel = _rxGetPeriodLabel();
  const usedSheets = new Set();
  const wb = window.XLSX.utils.book_new();

  // ---- SHEET 1: TRANSAKSI + RINGKASAN METODE (MULTI-TABEL) ----
  let totalMasuk = 0;
  let totalKeluar = 0;
  let totalDiskon = 0;
  let totalSisa = 0;
  const perMetode = new Map();
  const perKategori = new Map();
  const perJenisOrder = new Map();
  const piutangRows = [];

  const trxAOA = [
    [cfg.judulLaporan],
    [`Cabang: ${shop?.label_tampil || shop?.nama || 'Semua Cabang'}`, '', `Periode: ${periodLabel}`],
    [`Diekspor: ${_rxFormatWaktu(new Date().toISOString()).full}`],
    [],
    ['No', 'Tanggal', 'Jam', 'ID Transaksi', 'Pelanggan / Subjek', 'Kategori', 'Metode', 'Keterangan', 'Masuk', 'Keluar', 'Diskon', 'Sisa / Piutang', 'Cabang']
  ];

  sourceTrx.forEach((trx, idx) => {
    const w = _rxFormatWaktu(trx.waktu);
    const detail = _rxParseDetail(trx);
    const masuk = Number(trx.masuk || 0);
    const keluar = Number(trx.keluar || 0);
    const diskon = Number(trx.diskon ?? detail?.diskon ?? 0);
    const sisa = Number(detail?.sisa ?? 0);
    const metodeLabel = _rxGetMethodLabel(trx.metode, false);
    const katLabel = String(trx.kategori || trx.tipe || 'LAINNYA').trim().toUpperCase();
    const jenisOrder = String(detail?.jenis_orderan || '').trim().toUpperCase();
    const pelanggan = _rxGetPelangganName(trx);
    const shopTrx = _rxResolveShopForTrx(trx);
    const cabang = String(trx.toko_nama ?? detail?.toko_nama ?? shopTrx?.label_tampil ?? '').trim();

    totalMasuk += masuk;
    totalKeluar += keluar;
    totalDiskon += diskon;
    totalSisa += sisa;

    const mAgg = perMetode.get(metodeLabel) || { masuk: 0, keluar: 0, count: 0 };
    mAgg.masuk += masuk;
    mAgg.keluar += keluar;
    mAgg.count += 1;
    perMetode.set(metodeLabel, mAgg);

    const kAgg = perKategori.get(katLabel) || { masuk: 0, keluar: 0, count: 0 };
    kAgg.masuk += masuk;
    kAgg.keluar += keluar;
    kAgg.count += 1;
    perKategori.set(katLabel, kAgg);

    if (_rxIsSalesRow(trx)) {
      const joKey = jenisOrder || 'LAIN-LAIN';
      const jAgg = perJenisOrder.get(joKey) || { count: 0, omset: 0 };
      jAgg.count += 1;
      jAgg.omset += masuk;
      perJenisOrder.set(joKey, jAgg);
    }

    if (sisa > 0) {
      piutangRows.push([
        piutangRows.length + 1,
        w.tgl,
        String(trx.id || ''),
        pelanggan,
        Number(detail?.total ?? (masuk + sisa)),
        masuk,
        sisa,
        metodeLabel,
        String(trx.keterangan || '')
      ]);
    }

    trxAOA.push([
      idx + 1,
      w.tgl,
      w.jam,
      String(trx.id || ''),
      pelanggan,
      katLabel,
      metodeLabel,
      String(trx.keterangan || ''),
      masuk,
      keluar,
      diskon,
      sisa,
      cabang
    ]);
  });

  trxAOA.push(['', '', '', '', '', '', '', 'TOTAL', totalMasuk, totalKeluar, totalDiskon, totalSisa, '']);
  trxAOA.push(['', '', '', '', '', '', '', 'SELISIH (MASUK - KELUAR)', totalMasuk - totalKeluar, '', '', '', '']);
  trxAOA.push([]);
  trxAOA.push(['RINGKASAN ARUS DANA PER METODE PEMBAYARAN']);
  trxAOA.push(['Metode Pembayaran', 'Jumlah Trx', 'Total Masuk', 'Total Keluar', 'Netto']);
  perMetode.forEach((agg, mName) => {
    trxAOA.push([mName, agg.count, agg.masuk, agg.keluar, agg.masuk - agg.keluar]);
  });

  const wsTrx = window.XLSX.utils.aoa_to_sheet(trxAOA);
  wsTrx['!cols'] = [
    { wch: 5 }, { wch: 12 }, { wch: 7 }, { wch: 20 }, { wch: 24 },
    { wch: 18 }, { wch: 18 }, { wch: 38 }, { wch: 14 }, { wch: 14 },
    { wch: 12 }, { wch: 14 }, { wch: 18 }
  ];
  window.XLSX.utils.book_append_sheet(wb, wsTrx, _rxSafeSheetName(cfg.sheetTransaksi, usedSheets));

  // ---- SHEET 2: REKAPAN BARANG ----
  let rkQty = 0;
  let rkOmset = 0;
  const rkAOA = [
    [`${cfg.sheetRekapan.toUpperCase()} - ${shop?.label_tampil || 'SEMUA CABANG'}`],
    [`Periode: ${periodLabel}`],
    [],
    ['No', 'Tanggal', 'ID Transaksi', 'Pelanggan', 'Status', 'Kategori / Jenis', 'Nama Barang', 'Qty', 'Harga Satuan', 'Subtotal', 'Metode', 'Cabang']
  ];
  rekapanRows.forEach((r, idx) => {
    rkQty += Number(r.qty || 0);
    rkOmset += Number(r.subtotal || 0);
    rkAOA.push([
      idx + 1,
      r.tgl_label,
      r.trx_id,
      r.pelanggan,
      r.is_toko ? 'TOKO' : 'UMUM',
      r.kategori,
      r.nama_barang,
      Number(r.qty || 0),
      Number(r.harga || 0),
      Number(r.subtotal || 0),
      r.metode_label,
      r.toko_nama
    ]);
  });
  rkAOA.push(['', '', '', '', '', '', 'TOTAL', rkQty, '', rkOmset, '', '']);

  const wsRk = window.XLSX.utils.aoa_to_sheet(rkAOA);
  wsRk['!cols'] = [
    { wch: 5 }, { wch: 12 }, { wch: 20 }, { wch: 24 }, { wch: 8 },
    { wch: 16 }, { wch: 34 }, { wch: 8 }, { wch: 14 }, { wch: 15 },
    { wch: 16 }, { wch: 18 }
  ];
  window.XLSX.utils.book_append_sheet(wb, wsRk, _rxSafeSheetName(cfg.sheetRekapan, usedSheets));

  // ---- SHEET 3: RINGKASAN KATEGORI, JENIS ORDERAN & BONUS ----
  const sumAOA = [
    [`${cfg.sheetRingkasan.toUpperCase()} - ${shop?.label_tampil || 'SEMUA CABANG'}`],
    [`Periode: ${periodLabel}`],
    [],
    ['RINGKASAN PER KATEGORI'],
    ['Kategori', 'Jumlah Trx', 'Total Masuk', 'Total Keluar', 'Netto']
  ];
  perKategori.forEach((agg, kName) => {
    sumAOA.push([kName, agg.count, agg.masuk, agg.keluar, agg.masuk - agg.keluar]);
  });

  if (perJenisOrder.size > 0) {
    sumAOA.push([]);
    const bonusHeader = cfg.showBonus ? ['Jenis Orderan', 'Jumlah Order', 'Total Omset', 'Tarif Bonus', cfg.bonusLabel] : ['Jenis Orderan', 'Jumlah Order', 'Total Omset'];
    sumAOA.push(['REKAPAN JENIS ORDERAN' + (cfg.showBonus ? ` & ${cfg.bonusLabel.toUpperCase()}` : '')]);
    sumAOA.push(bonusHeader);

    let totalOrderCount = 0;
    let totalBonusNom = 0;
    perJenisOrder.forEach((agg, joKey) => {
      totalOrderCount += agg.count;
      if (cfg.showBonus) {
        const ruleRate = cfg.bonusRules[joKey] ?? cfg.bonusRules[joKey.toLowerCase()] ?? cfg.bonusPerOrder ?? 0;
        const rateNum = Number(ruleRate) || 0;
        const bonusVal = agg.count * rateNum;
        totalBonusNom += bonusVal;
        sumAOA.push([joKey, agg.count, agg.omset, rateNum, bonusVal]);
      } else {
        sumAOA.push([joKey, agg.count, agg.omset]);
      }
    });

    if (cfg.showBonus) {
      sumAOA.push(['TOTAL', totalOrderCount, '', '', totalBonusNom]);
    } else {
      sumAOA.push(['TOTAL', totalOrderCount, '']);
    }
  }

  const wsSum = window.XLSX.utils.aoa_to_sheet(sumAOA);
  wsSum['!cols'] = [{ wch: 26 }, { wch: 14 }, { wch: 16 }, { wch: 16 }, { wch: 16 }];
  window.XLSX.utils.book_append_sheet(wb, wsSum, _rxSafeSheetName(cfg.sheetRingkasan, usedSheets));

  // ---- SHEET 4: PIUTANG (OPSIONAL JIKA ADA SISA) ----
  if (cfg.includePiutangSheet && piutangRows.length > 0) {
    const piutangAOA = [
      ['DAFTAR TRANSAKSI BELUM LUNAS / PIUTANG'],
      [`Periode: ${periodLabel}`],
      [],
      ['No', 'Tanggal', 'ID Transaksi', 'Pelanggan', 'Total Tagihan', 'Sudah Dibayar', 'Sisa Piutang', 'Metode', 'Keterangan'],
      ...piutangRows,
      ['', '', '', 'TOTAL SISA PIUTANG', '', '', totalSisa, '', '']
    ];
    const wsPiutang = window.XLSX.utils.aoa_to_sheet(piutangAOA);
    wsPiutang['!cols'] = [
      { wch: 5 }, { wch: 12 }, { wch: 20 }, { wch: 24 },
      { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 16 }, { wch: 34 }
    ];
    window.XLSX.utils.book_append_sheet(wb, wsPiutang, _rxSafeSheetName(cfg.sheetPiutang, usedSheets));
  }

  const stamp = (typeof _getTodayDateKey === 'function')
    ? _getTodayDateKey()
    : ((typeof getTodayDateInput === 'function')
      ? getTodayDateInput()
      : new Date(Date.now() + 480 * 60000).toISOString().slice(0, 10));
  const fileName = `${_rxSafeFilePart(cfg.filePrefix, 'Laporan')}_${_rxSafeFilePart(periodLabel, stamp)}_${stamp}.xlsx`;

  try {
    window.XLSX.writeFile(wb, fileName);
    _rxToast('success', `File Excel "${fileName}" berhasil diunduh.`);
    return fileName;
  } catch (err) {
    console.error('[rekapan-export] downloadExcel error:', err);
    _rxToast('error', `Gagal membuat Excel: ${err.message}`);
    return false;
  }
}

// ============================================================================
// GENERATE NOTA HTML & SHARE NOTA JPG (DINAMIS DARI TOKO & app_settings.nota_config)
// ============================================================================
const _rxLogoCache = new Map();
const _RX_LOGO_FAIL_TTL_MS = 5 * 60 * 1000;

function _rxLoadLogoImageCached(url, timeoutMs = 1200) {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl) return Promise.resolve(null);

  const cached = _rxLogoCache.get(cleanUrl);
  if (cached) {
    if (cached.ok && cached.img) return Promise.resolve(cached.img);
    if (!cached.ok && (Date.now() - cached.failAt) < _RX_LOGO_FAIL_TTL_MS) {
      return Promise.resolve(null);
    }
  }

  return new Promise((resolve) => {
    const img = new Image();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (ok && img.naturalWidth > 0) {
        _rxLogoCache.set(cleanUrl, { ok: true, img });
        resolve(img);
      } else {
        _rxLogoCache.set(cleanUrl, { ok: false, failAt: Date.now() });
        resolve(null);
      }
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    if (!/^data:/i.test(cleanUrl)) img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    img.src = cleanUrl;
  });
}

async function _rxPreloadImageCors(url, timeoutMs = 1200) {
  return Boolean(await _rxLoadLogoImageCached(url, timeoutMs));
}
function _rxGetNotaPaymentLabel(namaDb, trx = null) {
  const rawName = String(namaDb || '').trim();
  if (!rawName || rawName === '-') return '-';

  const rawLower = rawName.toLowerCase();
  const bankRe = /\b(rekening|rek|bank|transfer|tf|bca|bri|bni|mandiri|bsi|btn|cimb|danamon|permata|maybank|seabank|jago|jenius|neobank|blu|livin|brimo|wondr|qris|shopee|tokopedia|tiktok|lazada|blibli|marketplace|e-?wallet|ewallet|ovo|dana|gopay|linkaja|shopeepay|virtual\s*account|va|debit|kredit|edc|giro|non[\s-]*tunai|cashless)\b/i;
  const cashRe = /\b(cash|tunai|kas|kasir|bendahara|cod|laci|uang\s*muka)\b/i;

  const sources = [];
  if (typeof appConfig !== 'undefined' && Array.isArray(appConfig?.metodePembayaran)) {
    sources.push(...appConfig.metodePembayaran);
  }
  if (typeof metodePembayaranList !== 'undefined' && Array.isArray(metodePembayaranList)) {
    sources.push(...metodePembayaranList);
  }
  if (typeof getPaymentMethods === 'function') {
    const fromFn = getPaymentMethods({ includeInactive: true, includeBendahara: true });
    if (Array.isArray(fromFn)) sources.push(...fromFn);
  }

  const norm = (v) => String(v || '').trim().toLowerCase();
  const found =
    sources.find((m) => m && norm(m.nama_db) === rawLower) ||
    sources.find((m) => m && (norm(m.label_tampil) === rawLower || norm(m.label_filter) === rawLower || norm(m.label_singkat) === rawLower));

  if (found) {
    const tipe = norm(found.tipe);
    const saldoKey = norm(found.saldo_field_key);
    const combined = [found.nama_db, found.label_tampil, found.label_filter, rawName].join(' ').toLowerCase();

    const bankTypes = ['bank', 'transfer', 'rekening', 'qris', 'ewallet', 'e-wallet', 'marketplace', 'virtual_account'];
    if (bankTypes.includes(tipe) || /^(bank|rek|rekening|qris|marketplace|shopee)/i.test(saldoKey) || bankRe.test(combined)) {
      return 'Rekening';
    }
    if (found.is_bendahara || tipe === 'bendahara' || saldoKey === 'bendahara' || tipe === 'cash' || tipe === 'tunai' || cashRe.test(combined)) {
      return 'Cash';
    }
  }

  if (bankRe.test(rawName)) return 'Rekening';

  const shopList = [];
  const trxShop = (trx && typeof _rxResolveShopForTrx === 'function') ? _rxResolveShopForTrx(trx) : null;
  if (trxShop) shopList.push(trxShop);
  if (typeof appConfig !== 'undefined' && Array.isArray(appConfig?.toko)) shopList.push(...appConfig.toko);
  if (typeof tokoList !== 'undefined' && Array.isArray(tokoList)) shopList.push(...tokoList);

  const isKnownCashLabel = shopList.some((s) => s && (norm(s.default_cash_metode) === rawLower || norm(s.label_cash_saldo) === rawLower));
  if (isKnownCashLabel || /^[a-z0-9]{1,3}:$/i.test(rawName) || cashRe.test(rawName)) {
    return 'Cash';
  }

  return '-';
}
function generateNotaHTML(trx, options = {}) {
  const shop = _rxResolveShopForTrx(trx);
  const cfg = _rxGetNotaConfig(shop);
  if (options.header) cfg.header = options.header;
  if (options.alamat) cfg.alamat = options.alamat;
  if (options.telepon) cfg.telepon = options.telepon;
  if (options.footer) cfg.footer = options.footer;
  if (options.logoUrl !== undefined) cfg.logoUrl = options.logoUrl;

  const w = _rxFormatWaktu(trx?.waktu || new Date().toISOString());
  const pelanggan = _rxGetPelangganName(trx);
  const { items, detail } = _rxExtractItems(trx);
  const diskon = Math.max(0, Number(trx?.diskon ?? detail?.diskon ?? 0));
  const dibayar = Math.max(0, Number(trx?.masuk ?? detail?.dp ?? 0));
  const subtotalItems = items.reduce((s, it) => {
    const q = Math.max(0, Number(it.qty ?? it.jumlah ?? 1));
    const h = Math.max(0, Number(it.harga ?? it.harga_satuan ?? 0));
    return s + Number(it.subtotal ?? (q * h));
  }, 0);
  const subtotal = subtotalItems > 0 ? subtotalItems : Math.max(0, Number(detail?.subtotal ?? (dibayar + diskon + Number(detail?.sisa ?? 0))));
  const total = Math.max(0, Number(detail?.total ?? (subtotal - diskon)));
  const sisa = Math.max(0, Number(detail?.sisa ?? (total - dibayar)));
  const isLunas = sisa <= 0;
  const metodeLabel = _rxGetNotaPaymentLabel(trx?.metode, trx);
  const useLogo = Boolean(options.allowLogo !== false && cfg.tampilkanLogo && cfg.logoUrl);

  const logoBlock = useLogo
    ? `<img src="${_rxAttr(cfg.logoUrl)}"${/^data:/i.test(cfg.logoUrl) ? '' : ' crossorigin="anonymous"'} alt="${_rxAttr(cfg.header)}" style="max-height:56px;max-width:160px;object-fit:contain;margin:0 auto 8px;display:block;">`
    : (cfg.inisial
        ? `<div style="width:46px;height:46px;border-radius:14px;background:${cfg.accentHex};color:#ffffff;font-weight:900;font-size:20px;display:flex;align-items:center;justify-content:center;margin:0 auto 8px;">${_rxEsc(cfg.inisial)}</div>`
        : '');

  const contactLines = [];
  if (cfg.tampilkanAlamat && cfg.alamat) contactLines.push(`<div>${_rxEsc(cfg.alamat)}</div>`);
  if (cfg.tampilkanTelepon && cfg.telepon) contactLines.push(`<div>Telp / WA: ${_rxEsc(cfg.telepon)}</div>`);
  if (cfg.tampilkanWebsite && cfg.website) contactLines.push(`<div>${_rxEsc(cfg.website)}</div>`);
  if (cfg.jamOperasional) contactLines.push(`<div>${_rxEsc(cfg.jamOperasional)}</div>`);

  const itemsHtml = items.length > 0
    ? items.map((it) => {
        const nama = String(it.nama_barang ?? it.nama ?? '-').trim().toUpperCase();
        const qty = Math.max(0, Number(it.qty ?? it.jumlah ?? 1));
        const harga = Math.max(0, Number(it.harga ?? it.harga_satuan ?? 0));
        const sub = Number(it.subtotal ?? (qty * harga));
        return [
          '<tr>',
          `  <td style="padding:7px 0;border-bottom:1px dashed #e2e8f0;vertical-align:top;">`,
          `    <div style="font-size:12px;font-weight:700;color:#0f172a;line-height:1.3;">${_rxEsc(nama)}</div>`,
          `    <div style="font-size:11px;color:#64748b;margin-top:2px;">${qty} x ${_rxEsc(_rxRp(harga))}</div>`,
          '  </td>',
          `  <td style="padding:7px 0 7px 12px;border-bottom:1px dashed #e2e8f0;vertical-align:top;text-align:right;font-family:monospace;font-size:12px;font-weight:800;color:#0f172a;white-space:nowrap;">${_rxEsc(_rxRp(sub))}</td>`,
          '</tr>'
        ].join('\n');
      }).join('\n')
    : [
        '<tr>',
        `  <td style="padding:7px 0;border-bottom:1px dashed #e2e8f0;font-size:12px;font-weight:700;color:#0f172a;">${_rxEsc(String(trx?.keterangan || trx?.kategori || 'TRANSAKSI').toUpperCase())}</td>`,
        `  <td style="padding:7px 0 7px 12px;border-bottom:1px dashed #e2e8f0;text-align:right;font-family:monospace;font-size:12px;font-weight:800;color:#0f172a;white-space:nowrap;">${_rxEsc(_rxRp(subtotal))}</td>`,
        '</tr>'
      ].join('\n');

  const statusBadge = cfg.tampilkanStatus
    ? `<div style="display:inline-block;padding:4px 12px;border-radius:999px;font-size:10px;font-weight:900;letter-spacing:0.06em;border:1.5px solid ${isLunas ? '#059669' : '#d97706'};color:${isLunas ? '#047857' : '#b45309'};background:${isLunas ? '#ecfdf5' : '#fffbeb'};">${_rxEsc(isLunas ? cfg.labelLunas : cfg.labelBelumLunas)}</div>`
    : '';

  return [
    `<div style="width:${cfg.widthPx}px;background:#ffffff;color:#0f172a;font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:24px;box-sizing:border-box;border-top:6px solid ${cfg.accentHex};">`,
    '  <div style="text-align:center;padding-bottom:14px;border-bottom:2px solid #0f172a;">',
    `    ${logoBlock}`,
    `    <div style="font-size:20px;font-weight:900;letter-spacing:-0.02em;color:#0f172a;text-transform:uppercase;">${_rxEsc(cfg.header)}</div>`,
    cfg.subjudul ? `    <div style="font-size:11px;font-weight:600;color:#475569;margin-top:2px;">${_rxEsc(cfg.subjudul)}</div>` : '',
    contactLines.length ? `    <div style="font-size:10.5px;color:#64748b;margin-top:6px;line-height:1.45;">${contactLines.join('')}</div>` : '',
    '  </div>',
    '',
    '  <div style="padding:12px 0;border-bottom:1px solid #cbd5e1;font-size:11.5px;line-height:1.55;">',
    cfg.tampilkanId ? `    <div style="display:flex;justify-content:space-between;gap:12px;"><span style="color:#64748b;">No. Nota</span><span style="font-family:monospace;font-weight:700;color:#0f172a;">${_rxEsc(String(trx?.id || '-'))}</span></div>` : '',
    `    <div style="display:flex;justify-content:space-between;gap:12px;"><span style="color:#64748b;">Tanggal</span><span style="font-weight:700;">${_rxEsc(w.full)}</span></div>`,
    `    <div style="display:flex;justify-content:space-between;gap:12px;"><span style="color:#64748b;">Pelanggan</span><span style="font-weight:800;text-transform:uppercase;">${_rxEsc(pelanggan)}</span></div>`,
    cfg.tampilkanMetode ? `    <div style="display:flex;justify-content:space-between;gap:12px;"><span style="color:#64748b;">Pembayaran</span><span style="font-weight:700;">${_rxEsc(metodeLabel)}</span></div>` : '',
    '  </div>',
    '',
    '  <table style="width:100%;border-collapse:collapse;margin-top:6px;">',
    '    <tbody>',
    itemsHtml,
    '    </tbody>',
    '  </table>',
    '',
    '  <div style="padding:12px 0;font-size:12px;line-height:1.6;">',
    `    <div style="display:flex;justify-content:space-between;"><span style="color:#475569;">Subtotal</span><span style="font-family:monospace;font-weight:700;">${_rxEsc(_rxRp(subtotal))}</span></div>`,
    diskon > 0 ? `    <div style="display:flex;justify-content:space-between;color:#be123c;"><span>Diskon</span><span style="font-family:monospace;font-weight:700;">- ${_rxEsc(_rxRp(diskon))}</span></div>` : '',
    `    <div style="display:flex;justify-content:space-between;align-items:baseline;margin-top:6px;padding-top:8px;border-top:2px solid #0f172a;"><span style="font-size:13px;font-weight:900;text-transform:uppercase;">Total</span><span style="font-family:monospace;font-size:18px;font-weight:900;color:${cfg.accentHex};">${_rxEsc(_rxRp(total))}</span></div>`,
    `    <div style="display:flex;justify-content:space-between;margin-top:4px;"><span style="color:#475569;">Dibayar</span><span style="font-family:monospace;font-weight:700;">${_rxEsc(_rxRp(dibayar))}</span></div>`,
    sisa > 0 ? `    <div style="display:flex;justify-content:space-between;color:#b45309;font-weight:800;"><span>Sisa Tagihan</span><span style="font-family:monospace;">${_rxEsc(_rxRp(sisa))}</span></div>` : '',
    '  </div>',
    '',
    statusBadge ? `  <div style="text-align:center;margin:6px 0 12px;">${statusBadge}</div>` : '',
    '',
    '  <div style="padding-top:12px;border-top:1px dashed #cbd5e1;text-align:center;font-size:10.5px;color:#64748b;line-height:1.5;white-space:pre-line;">',
    _rxEsc(cfg.footer),
    '  </div>',
    '</div>'
  ].join('\n');
}

async function _rxResolveTransaction(trxOrId) {
  if (trxOrId && typeof trxOrId === 'object') return trxOrId;
  const id = String(trxOrId || '').trim();
  if (!id) return null;

  const pool = _rxGetSourceTransactions(window.allTransactions);
  const found = pool.find((r) => String(r.id) === id);
  if (found) return found;

  if (supabaseClient) {
    const { data, error } = await supabaseClient
      .from('transaksi')
      .select('*')
      .eq('id', id)
      .single();
    if (!error && data) return data;
  }
  return null;
}

function _rxIsPenjualanTrx(trx) {
  return String(trx?.kategori || '').trim().toLowerCase() === 'penjualan';
}

function _rxCanvasRoundRect(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function _rxCanvasWrapLines(ctx, text, maxWidth) {
  const raw = String(text ?? '').replace(/\r/g, '');
  const paragraphs = raw.split('\n');
  const lines = [];

  for (let p = 0; p < paragraphs.length; p++) {
    const para = paragraphs[p];
    if (!para.trim()) {
      lines.push('');
      continue;
    }
    const words = para.split(/\s+/).filter(Boolean);
    let current = '';

    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      const testLine = current ? (current + ' ' + word) : word;
      if (ctx.measureText(testLine).width <= maxWidth) {
        current = testLine;
        continue;
      }
      if (current) {
        lines.push(current);
        current = '';
      }
      if (ctx.measureText(word).width <= maxWidth) {
        current = word;
      } else {
        let chunk = '';
        for (let c = 0; c < word.length; c++) {
          const ch = word[c];
          if (chunk && ctx.measureText(chunk + ch).width > maxWidth) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      }
    }
    if (current) lines.push(current);
  }

  return lines;
}

function _rxDrawNotaCanvas2D(trx, cfg, logoImg) {
  const fontSans = "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
  const fontMono = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

  const W = cfg.widthPx;
  const padX = 24;
  const innerW = W - padX * 2;
  const centerX = W / 2;

  const w = _rxFormatWaktu(trx?.waktu || new Date().toISOString());
  const pelanggan = _rxGetPelangganName(trx);
  const { items, detail } = _rxExtractItems(trx);
  const diskon = Math.max(0, Number(trx?.diskon ?? detail?.diskon ?? 0));
  const dibayar = Math.max(0, Number(trx?.masuk ?? detail?.dp ?? 0));
  const subtotalItems = items.reduce((s, it) => {
    const q = Math.max(0, Number(it.qty ?? it.jumlah ?? 1));
    const h = Math.max(0, Number(it.harga ?? it.harga_satuan ?? 0));
    return s + Number(it.subtotal ?? (q * h));
  }, 0);
  const subtotal = subtotalItems > 0 ? subtotalItems : Math.max(0, Number(detail?.subtotal ?? (dibayar + diskon + Number(detail?.sisa ?? 0))));
  const total = Math.max(0, Number(detail?.total ?? (subtotal - diskon)));
  const sisa = Math.max(0, Number(detail?.sisa ?? (total - dibayar)));
  const isLunas = sisa <= 0;
  const metodeLabel = _rxGetNotaPaymentLabel(trx?.metode, trx);

  const contactLines = [];
  if (cfg.tampilkanAlamat && cfg.alamat) contactLines.push(cfg.alamat);
  if (cfg.tampilkanTelepon && cfg.telepon) contactLines.push('Telp / WA: ' + cfg.telepon);
  if (cfg.tampilkanWebsite && cfg.website) contactLines.push(cfg.website);
  if (cfg.jamOperasional) contactLines.push(cfg.jamOperasional);

  const renderItems = items.length > 0
    ? items.map((it) => {
        const q = Math.max(0, Number(it.qty ?? it.jumlah ?? 1));
        const h = Math.max(0, Number(it.harga ?? it.harga_satuan ?? 0));
        return {
          nama: String(it.nama_barang ?? it.nama ?? '-').trim().toUpperCase(),
          meta: q + ' x ' + _rxRp(h),
          sub: Number(it.subtotal ?? (q * h))
        };
      })
    : [{
        nama: String(trx?.keterangan || trx?.kategori || 'PENJUALAN').toUpperCase(),
        meta: '',
        sub: subtotal
      }];

  function renderPass(ctx, dryRun) {
    let y = 26;

    const drawLine = (x1, y1, x2, y2, color, lineW, dash) => {
      if (dryRun) return;
      ctx.save();
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = lineW || 1;
      if (dash && dash.length) ctx.setLineDash(dash);
      const yy = (lineW === 1) ? (Math.round(y1) + 0.5) : y1;
      const yy2 = (lineW === 1) ? (Math.round(y2) + 0.5) : y2;
      ctx.moveTo(x1, yy);
      ctx.lineTo(x2, yy2);
      ctx.stroke();
      ctx.restore();
    };

    const drawCenteredWrapped = (text, font, color, lineH) => {
      ctx.font = font;
      const lines = _rxCanvasWrapLines(ctx, text, innerW);
      if (!dryRun) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillStyle = color;
        for (let i = 0; i < lines.length; i++) {
          ctx.fillText(lines[i], centerX, y + i * lineH);
        }
      }
      y += lines.length * lineH;
    };

    const drawMetaRow = (label, value, useMono, weight) => {
      ctx.font = '500 11.5px ' + fontSans;
      const labelW = ctx.measureText(label).width;
      if (!dryRun) {
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = '#64748b';
        ctx.fillText(label, padX, y);
      }
      ctx.font = String(weight || 700) + ' 11.5px ' + (useMono ? fontMono : fontSans);
      const valMaxW = Math.max(80, innerW - labelW - 14);
      const valLines = _rxCanvasWrapLines(ctx, String(value || '-'), valMaxW);
      if (!dryRun) {
        ctx.textAlign = 'right';
        ctx.textBaseline = 'top';
        ctx.fillStyle = '#0f172a';
        for (let i = 0; i < valLines.length; i++) {
          ctx.fillText(valLines[i], W - padX, y + i * 16);
        }
      }
      y += Math.max(1, valLines.length) * 16 + 2;
    };

    const drawTotalRow = (label, valueText, opts) => {
      const o = opts || {};
      const rowH = o.rowH || 20;
      if (!dryRun) {
        const midY = y + rowH / 2;
        ctx.textBaseline = 'middle';
        ctx.font = (o.lblWeight || 500) + ' ' + (o.lblSize || 12) + 'px ' + fontSans;
        ctx.textAlign = 'left';
        ctx.fillStyle = o.lblColor || '#475569';
        ctx.fillText(label, padX, midY);

        ctx.font = (o.valWeight || 700) + ' ' + (o.valSize || 12) + 'px ' + fontMono;
        ctx.textAlign = 'right';
        ctx.fillStyle = o.valColor || '#0f172a';
        ctx.fillText(valueText, W - padX, midY);
      }
      y += rowH;
    };

    if (!dryRun) {
      ctx.fillStyle = cfg.accentHex;
      ctx.fillRect(0, 0, W, 6);
    }

    if (logoImg && logoImg.naturalWidth > 0 && logoImg.naturalHeight > 0) {
      const ratio = Math.min(160 / logoImg.naturalWidth, 56 / logoImg.naturalHeight, 2);
      const dw = Math.round(logoImg.naturalWidth * ratio);
      const dh = Math.round(logoImg.naturalHeight * ratio);
      if (!dryRun) {
        ctx.drawImage(logoImg, centerX - dw / 2, y, dw, dh);
      }
      y += dh + 10;
    } else if (cfg.inisial) {
      if (!dryRun) {
        ctx.save();
        _rxCanvasRoundRect(ctx, centerX - 23, y, 46, 46, 14);
        ctx.fillStyle = cfg.accentHex;
        ctx.fill();
        ctx.font = '900 20px ' + fontSans;
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(cfg.inisial, centerX, y + 23.5);
        ctx.restore();
      }
      y += 56;
    }

    drawCenteredWrapped(String(cfg.header || '').toUpperCase(), '900 20px ' + fontSans, '#0f172a', 25);
    if (cfg.subjudul) {
      y += 2;
      drawCenteredWrapped(cfg.subjudul, '600 11px ' + fontSans, '#475569', 15);
    }
    if (contactLines.length) {
      y += 6;
      for (let i = 0; i < contactLines.length; i++) {
        drawCenteredWrapped(contactLines[i], '500 10.5px ' + fontSans, '#64748b', 15);
      }
    }

    y += 14;
    drawLine(padX, y, W - padX, y, '#0f172a', 2);
    y += 13;

    if (cfg.tampilkanId) drawMetaRow('No. Nota', String(trx?.id || '-'), true, 700);
    drawMetaRow('Tanggal', w.full, false, 700);
    drawMetaRow('Pelanggan', String(pelanggan || '-').toUpperCase(), false, 800);
    if (cfg.tampilkanMetode) drawMetaRow('Pembayaran', metodeLabel || '-', false, 700);

    y += 10;
    drawLine(padX, y, W - padX, y, '#cbd5e1', 1);
    y += 6;

    for (let i = 0; i < renderItems.length; i++) {
      const it = renderItems[i];
      y += 8;
      const priceText = _rxRp(it.sub);
      ctx.font = '800 12px ' + fontMono;
      const priceW = ctx.measureText(priceText).width;
      const nameMaxW = Math.max(100, innerW - priceW - 14);

      ctx.font = '700 12px ' + fontSans;
      const nameLines = _rxCanvasWrapLines(ctx, it.nama, nameMaxW);
      if (!dryRun) {
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = '#0f172a';
        for (let k = 0; k < nameLines.length; k++) {
          ctx.fillText(nameLines[k], padX, y + k * 16);
        }
        ctx.font = '800 12px ' + fontMono;
        ctx.textAlign = 'right';
        ctx.fillText(priceText, W - padX, y);
      }
      y += nameLines.length * 16;

      if (it.meta) {
        if (!dryRun) {
          ctx.font = '500 11px ' + fontSans;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillStyle = '#64748b';
          ctx.fillText(it.meta, padX, y + 2);
        }
        y += 15;
      }

      y += 8;
      drawLine(padX, y, W - padX, y, '#e2e8f0', 1, [4, 3]);
    }

    y += 12;
    drawTotalRow('Subtotal', _rxRp(subtotal), { lblColor: '#475569', valColor: '#0f172a' });
    if (diskon > 0) {
      drawTotalRow('Diskon', '- ' + _rxRp(diskon), { lblColor: '#be123c', valColor: '#be123c' });
    }

    y += 6;
    drawLine(padX, y, W - padX, y, '#0f172a', 2);
    y += 9;
    drawTotalRow('TOTAL', _rxRp(total), {
      lblSize: 13,
      lblWeight: 900,
      lblColor: '#0f172a',
      valSize: 18,
      valWeight: 900,
      valColor: cfg.accentHex,
      rowH: 28
    });
    y += 5;
    drawTotalRow('Dibayar', _rxRp(dibayar), { lblColor: '#475569', valColor: '#0f172a' });
    if (sisa > 0) {
      drawTotalRow('Sisa Tagihan', _rxRp(sisa), { lblWeight: 800, valWeight: 800, lblColor: '#b45309', valColor: '#b45309' });
    }

    y += 10;
    if (cfg.tampilkanStatus) {
      const badgeText = isLunas ? cfg.labelLunas : cfg.labelBelumLunas;
      ctx.font = '900 10px ' + fontSans;
      const tw = ctx.measureText(badgeText).width;
      const bw = Math.min(innerW, Math.ceil(tw + 28));
      const bh = 22;
      y += 4;
      if (!dryRun) {
        const bx = centerX - bw / 2;
        ctx.save();
        _rxCanvasRoundRect(ctx, bx, y, bw, bh, bh / 2);
        ctx.fillStyle = isLunas ? '#ecfdf5' : '#fffbeb';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = isLunas ? '#059669' : '#d97706';
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = isLunas ? '#047857' : '#b45309';
        ctx.fillText(badgeText, centerX, y + bh / 2 + 0.5);
        ctx.restore();
      }
      y += bh + 14;
    }

    drawLine(padX, y, W - padX, y, '#cbd5e1', 1, [4, 3]);
    y += 13;
    drawCenteredWrapped(cfg.footer || '', '500 10.5px ' + fontSans, '#64748b', 15);
    y += 22;

    return Math.ceil(y);
  }

  const measureCanvas = document.createElement('canvas');
  measureCanvas.width = 1;
  measureCanvas.height = 1;
  const totalH = renderPass(measureCanvas.getContext('2d'), true);

  let scale = Math.min(2, Math.max(1, Number(cfg.scale) || 2));
  if (totalH * scale > 12000) scale = Math.max(1, 12000 / totalH);

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(W * scale);
  canvas.height = Math.round(totalH * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, totalH);
  renderPass(ctx, false);

  return canvas;
}

function _rxCanvasToJpegBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Gagal mengonversi gambar nota ke JPG.'));
      }, 'image/jpeg', quality);
    } catch (err) {
      reject(err);
    }
  });
}

async function shareNotaJPG(trxOrId, options = {}) {
  let loadingShown = false;
  const startLoad = (msg) => {
    if (!loadingShown && typeof showLoading === 'function') {
      showLoading(msg);
      loadingShown = true;
    }
  };
  const stopLoad = () => {
    if (loadingShown && typeof hideLoading === 'function') {
      hideLoading();
      loadingShown = false;
    }
  };

  try {
    const needFetch = !(trxOrId && typeof trxOrId === 'object');
    if (needFetch) startLoad('Menyiapkan nota JPG...');

    const trx = await _rxResolveTransaction(trxOrId);
    if (!trx) {
      _rxToast('error', 'Data transaksi untuk nota tidak ditemukan.');
      return false;
    }
    if (!_rxIsPenjualanTrx(trx)) {
      _rxToast('warning', 'Nota JPG hanya tersedia untuk transaksi Penjualan.');
      return false;
    }

    startLoad('Menyiapkan nota JPG...');
    const shop = _rxResolveShopForTrx(trx);
    const cfg = _rxGetNotaConfig(shop);
    if (options.header) cfg.header = options.header;
    if (options.alamat) cfg.alamat = options.alamat;
    if (options.telepon) cfg.telepon = options.telepon;
    if (options.footer) cfg.footer = options.footer;
    if (options.logoUrl !== undefined) cfg.logoUrl = options.logoUrl;

    const shouldLoadLogo = Boolean(options.allowLogo !== false && cfg.tampilkanLogo && cfg.logoUrl);
    const logoImg = shouldLoadLogo ? await _rxLoadLogoImageCached(cfg.logoUrl, 1200) : null;

    let canvas = _rxDrawNotaCanvas2D(trx, cfg, logoImg);
    let blob;
    try {
      blob = await _rxCanvasToJpegBlob(canvas, cfg.quality);
    } catch (blobErr) {
      if (logoImg && cfg.logoUrl) {
        _rxLogoCache.set(String(cfg.logoUrl).trim(), { ok: false, failAt: Date.now() });
        canvas = _rxDrawNotaCanvas2D(trx, cfg, null);
        blob = await _rxCanvasToJpegBlob(canvas, cfg.quality);
      } else {
        throw blobErr;
      }
    }

    const fileName = 'Nota_' + _rxSafeFilePart(cfg.header, 'Toko') + '_' + _rxSafeFilePart(trx.id || Date.now(), 'TRX') + '.jpg';
    const file = new File([blob], fileName, { type: 'image/jpeg' });
    const forceDownload = options.mode === 'download';

    if (!forceDownload && navigator.canShare && navigator.canShare({ files: [file] })) {
      stopLoad();
      try {
        await navigator.share({
          title: 'Nota ' + cfg.header,
          text: 'Nota penjualan ' + _rxGetPelangganName(trx) + (trx.id ? ' (' + trx.id + ')' : ''),
          files: [file]
        });
        return true;
      } catch (shareErr) {
        if (shareErr && shareErr.name === 'AbortError') return false;
      }
    }

    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);

    _rxToast('success', 'Nota JPG "' + fileName + '" berhasil diunduh.');
    return true;
  } catch (err) {
    console.error('[rekapan-export] shareNotaJPG error:', err);
    _rxToast('error', 'Gagal membuat nota JPG: ' + (err?.message || err), 3500);
    return false;
  } finally {
    stopLoad();
  }
}
window.generateNotaHTML = generateNotaHTML;
window.shareNotaJPG = shareNotaJPG;