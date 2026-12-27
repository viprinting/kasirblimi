// ============================================================================
// js/keuangan.js
// Bagian 1/2: State, helper metode pembayaran & toggleShopeeInput dinamis
//             (berbasis butuh_referensi di metode_pembayaran), fetchUtangList,
//             bayarUtang, eksekusiPelunasanUtang, showMultiUtangModal,
//             copyMultiUtangRincian, eksekusiMultiUtang, fetchPiutangList,
//             bayarPiutang, saveBayarPiutang, showMultiPiutangModal,
//             calcMultiPiutangTotal, dan eksekusiMultiPiutang.
// ============================================================================

const _keuanganState = {
  utangRows: [],
  piutangRows: [],
  cancelRows: [],
  pendingRows: [],
  utangFilterStatus: 'belum_lunas',    // 'belum_lunas' | 'lunas' | 'semua'
  utangSearch: '',
  utangSort: 'terlama',                // 'terlama' | 'terbaru' | 'sisa_desc'
  piutangFilterStatus: 'belum_lunas',  // 'belum_lunas' | 'lunas' | 'semua'
  piutangSearch: '',
  piutangSort: 'terlama',
  piutangDateStart: '',                // '' | 'YYYY-MM-DD'
  piutangDateEnd: '',                  // '' | 'YYYY-MM-DD'
  piutangPage: 1,
  piutangPageSize: 30,
  selectedUtangIds: new Set(),
  selectedPiutangIds: new Set(),
  activeSingleUtang: null,
  activeSinglePiutang: null,
  activeMultiUtangItems: [],
  activeMultiPiutangItems: [],
  isSubmitting: false,
  utangSearchTimer: null,
  piutangSearchTimer: null
};

// ============================================================================
// HELPER UMUM & KONFIGURASI DINAMIS DARI DATABASE
// ============================================================================
function _kwEsc(value) {
  if (typeof escapeHtml === 'function') return escapeHtml(value);
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function _kwAttr(value) {
  if (typeof escapeAttr === 'function') return escapeAttr(value);
  return _kwEsc(value).replace(/`/g, '&#96;');
}

function _kwJsArg(value) {
  return _kwAttr(String(value ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
}

function _kwRp(value, withPrefix = true) {
  if (typeof formatRupiah === 'function') return formatRupiah(value, withPrefix);
  const num = Math.round(Number(value || 0));
  const sign = num < 0 ? '-' : '';
  const abs = Math.abs(num).toLocaleString('id-ID');
  return withPrefix ? `${sign}Rp ${abs}` : `${sign}${abs}`;
}

function _kwUnmask(value) {
  if (typeof unmask === 'function') return unmask(value);
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value) : 0;
  const cleaned = String(value ?? '').replace(/[^0-9-]/g, '');
  const parsed = parseInt(cleaned, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function _kwMask(valueOrEl) {
  if (typeof maskNominal === 'function') return maskNominal(valueOrEl);
  if (valueOrEl && typeof valueOrEl === 'object' && 'value' in valueOrEl) {
    const n = _kwUnmask(valueOrEl.value);
    valueOrEl.value = n > 0 ? n.toLocaleString('id-ID') : '';
    return valueOrEl.value;
  }
  const n = _kwUnmask(valueOrEl);
  return n > 0 ? n.toLocaleString('id-ID') : '';
}

function _kwToast(type, message, duration = 2800) {
  if (typeof toast === 'function') {
    toast(type, message, duration);
  } else {
    console.log(`[keuangan:${type}] ${message}`);
  }
}

function _kwWaktuKlien() {
  if (typeof getWaktuKlien === 'function') return getWaktuKlien();
  return new Date().toISOString();
}

function _kwGetShop() {
  if (typeof activeShopConfig !== 'undefined' && activeShopConfig) return activeShopConfig;
  return (typeof getShopConfig === 'function') ? getShopConfig() : null;
}

function _kwIsAdmin() {
  if (typeof isAdminMode !== 'undefined' && isAdminMode) return true;
  const shop = _kwGetShop();
  return Boolean(shop && shop.is_admin);
}

function _kwGetTzOffsetMinutes() {
  const raw = (typeof getSetting === 'function') ? getSetting('timezone_offset_minutes', null) : null;
  if (raw === null || raw === undefined || typeof raw === 'boolean' || String(raw).trim() === '') {
    return 480; // Default WITA (UTC+8)
  }
  const num = Number(raw);
  if (Number.isFinite(num) && num >= -720 && num <= 840) return Math.trunc(num);
  return 480; // Default WITA (UTC+8)
}

function _kwFormatWaktu(isoStr) {
  if (!isoStr) return { tgl: '-', jam: '', full: '-' };
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return { tgl: String(isoStr), jam: '', full: String(isoStr) };
  const shifted = new Date(d.getTime() + (_kwGetTzOffsetMinutes() * 60000));
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = shifted.getUTCFullYear();
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mi = String(shifted.getUTCMinutes()).padStart(2, '0');
  return { tgl: `${dd}/${mm}/${yyyy}`, jam: `${hh}:${mi}`, full: `${dd}/${mm}/${yyyy} ${hh}:${mi}` };
}

function _kwDaysElapsed(isoStr) {
  if (!isoStr) return 0;
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return 0;
  const diffMs = Date.now() - d.getTime();
  return Math.max(0, Math.floor(diffMs / 86400000));
}

function _kwGetKategoriSistem() {
  const raw = (typeof getSetting === 'function') ? getSetting('kategori_sistem', {}) : {};
  const obj = (raw && typeof raw === 'object') ? raw : {};
  return {
    penjualan: String(obj.penjualan || 'PENJUALAN').toUpperCase(),
    pembelian: String(obj.pembelian || 'PEMBELIAN').toUpperCase(),
    bayar_utang: String(obj.bayar_utang || 'BAYAR_UTANG').toUpperCase(),
    bayar_utang_multi: String(obj.bayar_utang_multi || 'BAYAR_UTANG_MULTI').toUpperCase(),
    bayar_piutang: String(obj.bayar_piutang || 'BAYAR_PIUTANG').toUpperCase(),
    bayar_piutang_multi: String(obj.bayar_piutang_multi || 'BAYAR_PIUTANG_MULTI').toUpperCase(),
    transfer: String(obj.transfer || 'TRANSFER').toUpperCase(),
    dihapus: String(obj.dihapus || 'DIHAPUS').toUpperCase()
  };
}

function _kwGetHiddenKeywords() {
  if (_kwIsAdmin() || typeof getSetting !== 'function') return [];
  const raw = getSetting('hidden_keywords_non_admin', []);
  let list = [];
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === 'string') list = raw.split(',');
  else if (raw && typeof raw === 'object' && Array.isArray(raw.keywords)) list = raw.keywords;
  return list.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean);
}

function _kwIsHiddenForNonAdmin(row, kwCache = null) {
  const keywords = Array.isArray(kwCache) ? kwCache : _kwGetHiddenKeywords();
  if (!keywords.length || !row) return false;
  const hay = [
    row.id,
    row.id_pembelian,
    row.id_penjualan,
    row.supplier,
    row.pelanggan,
    row.nama_pelanggan,
    row.subjek,
    row.keterangan,
    row.catatan,
    row.metode
  ].join(' ').toLowerCase();
  return keywords.some((kw) => hay.includes(kw));
}

async function _kwRunRpc(payload) {
  if (typeof runScript === 'function') {
    return runScript(payload);
  }
  if (!supabaseClient) {
    throw new Error('Koneksi Supabase tidak tersedia (perangkat sedang offline).');
  }
  let res = await supabaseClient.rpc('process_transaction', { payload });
  if (
    res.error &&
    (String(res.error.code || '').toUpperCase() === 'PGRST202' ||
      /could not find the function.*process_transaction/i.test(String(res.error.message || '')))
  ) {
    res = await supabaseClient.rpc('process_transaction', { p_payload: payload });
  }
  if (res.error) throw new Error(res.error.message || 'Gagal memproses transaksi.');
  const data = res.data;
  if (data && typeof data === 'object' && data.success === false) {
    throw new Error(data.message || data.error || 'Transaksi ditolak oleh server.');
  }
  window.dispatchEvent(new CustomEvent('transactionSaved', { detail: { payload, response: data } }));
  if (typeof window.fetchBalances === 'function') {
    window.fetchBalances({ silent: true }).catch(() => {});
  }
  return data;
}

async function _kwCopyText(text, successMsg) {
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
    _kwToast('success', successMsg);
    return true;
  } catch (err) {
    _kwToast('error', 'Gagal menyalin ke clipboard.');
    return false;
  }
}

function _kwFormatWaPhone(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D+/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) return '62' + digits.slice(1);
  if (digits.startsWith('8')) return '62' + digits;
  return digits;
}

function _kwLookupCustomer(nama) {
  const raw = String(nama || '').trim();
  if (!raw || raw === '-') return null;
  const stripped = raw.replace(/\s*\([A-Z0-9]{1,3}\)\s*$/i, '').trim();
  if (typeof getPelangganByName === 'function') {
    return getPelangganByName(raw) || getPelangganByName(stripped) || null;
  }
  const pool = (typeof dataPelangganGlobal !== 'undefined' && Array.isArray(dataPelangganGlobal))
    ? dataPelangganGlobal
    : [];
  return pool.find((p) => {
    const pName = String(p?.nama || '').trim().toUpperCase();
    return pName === raw.toUpperCase() || pName === stripped.toUpperCase();
  }) || null;
}

async function _kwFetchTableChunked(tableName, orderCol = 'waktu', ascending = true) {
  if (!supabaseClient) {
    throw new Error('Koneksi Supabase tidak tersedia (perangkat sedang offline).');
  }
  const chunkLimit = Math.max(100, Math.min(1000, Number((typeof getSetting === 'function') ? getSetting('ui_config.chunk_fetch_limit', 1000) : 1000) || 1000));
  let activeOrder = orderCol;
  let collected = [];
  let from = 0;

  while (true) {
    let query = supabaseClient.from(tableName).select('*');
    if (activeOrder) {
      query = query.order(activeOrder, { ascending });
    }
    query = query.range(from, from + chunkLimit - 1);

    const { data, error } = await query;
    if (error) {
      // Fallback bila kolom pengurutan tidak tersedia di skema tabel
      if (String(error.code || '') === '42703' && activeOrder === 'waktu') {
        activeOrder = 'created_at';
        collected = [];
        from = 0;
        continue;
      }
      if (String(error.code || '') === '42703' && activeOrder) {
        activeOrder = null;
        collected = [];
        from = 0;
        continue;
      }
      throw new Error(error.message || `Gagal memuat tabel ${tableName}.`);
    }

    if (!Array.isArray(data) || data.length === 0) break;
    collected = collected.concat(data);
    if (data.length < chunkLimit) break;
    from += chunkLimit;
  }

  return collected;
}

// ============================================================================
// METODE PEMBAYARAN DINAMIS & toggleShopeeInput (berbasis butuh_referensi)
// ============================================================================
function _kwGetPaymentMethods(options = {}) {
  const isAdm = _kwIsAdmin();
  const includeInactive = Boolean(options.includeInactive);
  const includeBendahara = options.includeBendahara !== undefined ? Boolean(options.includeBendahara) : isAdm;
  const includeShopee = options.includeShopee !== false;

  const raw = (typeof getPaymentMethods === 'function')
    ? getPaymentMethods({ includeInactive, includeBendahara })
    : [];

  if (!Array.isArray(raw)) return [];

  return raw.map((m) => {
    if (typeof m === 'string') {
      const clean = m.trim();
      return {
        nama_db: clean,
        label_tampil: clean,
        label_singkat: clean,
        warna: 'blue',
        ikon: 'wallet',
        is_aktif: true,
        is_bendahara: false,
        butuh_referensi: false,
        label_referensi: 'No. Referensi',
        placeholder_referensi: 'Masukkan nomor referensi...'
      };
    }
    if (!m || typeof m !== 'object') return null;
    const namaDb = String(m.nama_db ?? m.kode ?? m.nama ?? '').trim();
    if (!namaDb) return null;
    const butuhRef = m.butuh_referensi === true || String(m.butuh_referensi || '').toLowerCase() === 'true' || Number(m.butuh_referensi) === 1;
    return {
      ...m,
      nama_db: namaDb,
      label_tampil: String(m.label_tampil ?? m.label ?? namaDb).trim(),
      label_singkat: String(m.label_singkat ?? m.label_tampil ?? namaDb).trim(),
      warna: String(m.warna || 'blue').trim().toLowerCase(),
      ikon: String(m.ikon || 'wallet').trim(),
      is_aktif: m.is_aktif !== false,
      is_bendahara: Boolean(m.is_bendahara),
      butuh_referensi: butuhRef,
      label_referensi: String(m.label_referensi || m.ref_label || 'No. Referensi / Kode Pesanan').trim(),
      placeholder_referensi: String(m.placeholder_referensi || m.ref_placeholder || 'Masukkan nomor referensi...').trim()
    };
  }).filter((m) => {
    if (!m) return false;
    if (!includeInactive && !m.is_aktif) return false;
    if (!includeBendahara && m.is_bendahara) return false;
    if (!includeShopee && (String(m.tipe || '').toLowerCase() === 'marketplace' || /shopee/i.test(m.nama_db))) return false;
    return true;
  });
}

function _kwFindMethodMeta(namaDb) {
  const clean = String(namaDb || '').trim().toLowerCase();
  const all = _kwGetPaymentMethods({ includeInactive: true, includeBendahara: true, includeShopee: true });
  if (!clean) return all[0] || null;
  const exact = all.find((m) => m.nama_db.toLowerCase() === clean);
  if (exact) return exact;
  return {
    nama_db: String(namaDb).trim(),
    label_tampil: String(namaDb).trim(),
    label_singkat: String(namaDb).trim(),
    butuh_referensi: false,
    label_referensi: 'No. Referensi',
    placeholder_referensi: 'Masukkan nomor referensi...'
  };
}

function _kwGetDisplayMethodLabel(namaDb) {
  const raw = String(namaDb || '').trim();
  if (!raw) return '-';
  const shop = _kwGetShop();
  if (
    shop &&
    shop.default_cash_metode &&
    shop.label_cash_saldo &&
    raw.toLowerCase() === String(shop.default_cash_metode).trim().toLowerCase()
  ) {
    return String(shop.label_cash_saldo);
  }
  const found = _kwFindMethodMeta(raw);
  return found ? (found.label_tampil || found.nama_db) : raw;
}

function _kwGetAccentClasses(warna) {
  const map = {
    blue: 'has-[:checked]:bg-blue-600 has-[:checked]:border-blue-600 has-[:checked]:text-white',
    emerald: 'has-[:checked]:bg-emerald-600 has-[:checked]:border-emerald-600 has-[:checked]:text-white',
    green: 'has-[:checked]:bg-green-600 has-[:checked]:border-green-600 has-[:checked]:text-white',
    amber: 'has-[:checked]:bg-amber-500 has-[:checked]:border-amber-500 has-[:checked]:text-white',
    orange: 'has-[:checked]:bg-orange-500 has-[:checked]:border-orange-500 has-[:checked]:text-white',
    rose: 'has-[:checked]:bg-rose-600 has-[:checked]:border-rose-600 has-[:checked]:text-white',
    red: 'has-[:checked]:bg-red-600 has-[:checked]:border-red-600 has-[:checked]:text-white',
    indigo: 'has-[:checked]:bg-indigo-600 has-[:checked]:border-indigo-600 has-[:checked]:text-white',
    purple: 'has-[:checked]:bg-purple-600 has-[:checked]:border-purple-600 has-[:checked]:text-white',
    teal: 'has-[:checked]:bg-teal-600 has-[:checked]:border-teal-600 has-[:checked]:text-white',
    slate: 'has-[:checked]:bg-slate-800 has-[:checked]:border-slate-800 has-[:checked]:text-white'
  };
  return map[String(warna || '').toLowerCase()] || map.blue;
}

function _kwBuildPaymentCardsHTML(config = {}) {
  const name = String(config.name || 'kw-metode');
  const idPrefix = String(config.idPrefix || name);
  const refWrapperId = String(config.refWrapperId || `${idPrefix}-ref-wrapper`);
  const refLabelId = String(config.refLabelId || `${idPrefix}-ref-label`);
  const refInputId = String(config.refInputId || `${idPrefix}-ref-input`);
  const shop = _kwGetShop();
  const methods = _kwGetPaymentMethods({
    includeBendahara: config.includeBendahara !== undefined ? config.includeBendahara : _kwIsAdmin(),
    includeShopee: config.includeShopee !== false
  });

  if (!methods.length) {
    return '<div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-semibold">Metode pembayaran belum dikonfigurasi pada tabel <code>metode_pembayaran</code>.</div>';
  }

  let selectedVal = String(config.selected || shop?.default_cash_metode || '').trim().toLowerCase();
  if (!methods.some((m) => m.nama_db.toLowerCase() === selectedVal)) {
    selectedVal = methods[0].nama_db.toLowerCase();
  }
  const activeMethod = methods.find((m) => m.nama_db.toLowerCase() === selectedVal) || methods[0];

  const _isCashMethod = (item) => {
    const itemTipe = String(item?.tipe || '').trim().toLowerCase();
    const itemName = String(item?.nama_db || '').trim().toLowerCase();
    const defaultCash = String(shop?.default_cash_metode || '').trim().toLowerCase();
    return itemTipe === 'cash' || (Boolean(defaultCash) && itemName === defaultCash);
  };
  const cashMethodCount = methods.filter(_isCashMethod).length;

  const cards = methods.map((m, idx) => {
    const isChecked = m.nama_db.toLowerCase() === selectedVal;
    const accent = _kwGetAccentClasses(m.warna);
    const labelText = _isCashMethod(m)
      ? (cashMethodCount === 1
        ? (String(m.form_group_key || '').trim() || 'Cash')
        : String(m.label_tampil || m.nama_db || 'Cash').trim())
      : _kwGetDisplayMethodLabel(m.nama_db);
    return [
      `<label for="${_kwAttr(idPrefix + '-' + idx)}" class="relative flex items-center gap-2 px-3 py-2.5 rounded-xl border border-slate-200 bg-white text-slate-700 cursor-pointer select-none transition-all hover:border-slate-300 shadow-sm ${accent}">`,
      `  <input type="radio" id="${_kwAttr(idPrefix + '-' + idx)}" name="${_kwAttr(name)}" value="${_kwAttr(m.nama_db)}"`,
      `    data-butuh-referensi="${m.butuh_referensi ? '1' : '0'}"`,
      `    data-label-referensi="${_kwAttr(m.label_referensi)}"`,
      `    data-placeholder-referensi="${_kwAttr(m.placeholder_referensi)}"`,
      `    class="sr-only" ${isChecked ? 'checked' : ''}`,
      `    onchange="toggleShopeeInput(this, '${_kwJsArg(refWrapperId)}', '${_kwJsArg(refLabelId)}', '${_kwJsArg(refInputId)}')">`,
      `  <i data-lucide="${_kwAttr(m.ikon || 'wallet')}" class="w-3.5 h-3.5 shrink-0 opacity-85"></i>`,
      `  <span class="text-[11px] font-extrabold leading-tight truncate">${_kwEsc(labelText)}</span>`,
      m.butuh_referensi ? '  <span class="ml-auto px-1 py-0.5 rounded bg-black/10 text-[8px] font-black uppercase shrink-0">REF</span>' : '',
      '</label>'
    ].join('\n');
  }).join('\n');

  const refHidden = !activeMethod.butuh_referensi;
  return [
    `<div class="grid grid-cols-2 sm:grid-cols-3 gap-2">${cards}</div>`,
    `<div id="${_kwAttr(refWrapperId)}" class="${refHidden ? 'hidden' : ''} mt-2.5 p-3 rounded-xl bg-amber-50/80 border border-amber-200 space-y-1">`,
    `  <label id="${_kwAttr(refLabelId)}" for="${_kwAttr(refInputId)}" class="block text-[10px] font-extrabold uppercase tracking-wider text-amber-800">${_kwEsc(activeMethod.label_referensi)} <span class="text-rose-600">*</span></label>`,
    `  <input type="text" id="${_kwAttr(refInputId)}" value="${_kwAttr(config.refValue || '')}" placeholder="${_kwAttr(activeMethod.placeholder_referensi)}" ${refHidden ? '' : 'required'} class="w-full px-3 py-2 bg-white border border-amber-300 rounded-xl text-xs font-bold font-mono outline-none focus:ring-2 focus:ring-amber-400">`,
    '</div>'
  ].join('\n');
}

// toggleShopeeInput & field referensi dinamis berbasis butuh_referensi di metode_pembayaran
function toggleShopeeInput(triggerEl = null, wrapperId = 'shopee-ref-wrapper', labelId = 'shopee-ref-label', inputId = 'shopee-ref-input') {
  let el = triggerEl;
  if (typeof triggerEl === 'string') {
    const byId = document.getElementById(triggerEl);
    el = byId || document.querySelector(`input[name="${triggerEl}"]:checked`);
  }
  if (!el) {
    el = document.querySelector('input[name="metode"]:checked') || document.getElementById('metode');
  }

  const wrap = document.getElementById(wrapperId) ||
    document.getElementById('shopee-input-container') ||
    document.getElementById('pj-metode-ref-wrapper');
  const lbl = document.getElementById(labelId) ||
    document.getElementById('shopee-ref-label') ||
    document.getElementById('pj-metode-ref-label');
  const inp = document.getElementById(inputId) ||
    document.getElementById('no-pesanan-shopee') ||
    document.getElementById('pj-metode-ref-input');

  if (!wrap) return false;

  const selectedValue = String(el?.value || '').trim();
  const meta = _kwFindMethodMeta(selectedValue);

  let butuhRef = false;
  let refLabel = 'No. Referensi / Kode Pesanan';
  let refPlaceholder = 'Masukkan nomor referensi...';

  if (el && el.dataset && el.dataset.butuhReferensi !== undefined) {
    butuhRef = el.dataset.butuhReferensi === '1' || el.dataset.butuhReferensi === 'true';
    refLabel = el.dataset.labelReferensi || meta?.label_referensi || refLabel;
    refPlaceholder = el.dataset.placeholderReferensi || meta?.placeholder_referensi || refPlaceholder;
  } else if (meta) {
    butuhRef = Boolean(meta.butuh_referensi);
    refLabel = meta.label_referensi || refLabel;
    refPlaceholder = meta.placeholder_referensi || refPlaceholder;
  }

  if (butuhRef) {
    wrap.classList.remove('hidden');
    if (lbl) lbl.innerHTML = `${_kwEsc(refLabel)} <span class="text-rose-600">*</span>`;
    if (inp) {
      inp.placeholder = refPlaceholder;
      inp.required = true;
    }
  } else {
    wrap.classList.add('hidden');
    if (inp) {
      inp.required = false;
    }
  }
  return butuhRef;
}

function _kwReadSelectedPayment(radioName, refInputId) {
  const checked = document.querySelector(`input[name="${radioName}"]:checked`);
  const val = String(checked?.value || '').trim();
  const meta = _kwFindMethodMeta(val);
  if (!meta) {
    return { ok: false, error: 'Pilih metode pembayaran terlebih dahulu.' };
  }
  const refInput = document.getElementById(refInputId);
  const refValue = String(refInput?.value || '').trim();
  const butuhRef = checked?.dataset?.butuhReferensi !== undefined
    ? (checked.dataset.butuhReferensi === '1' || checked.dataset.butuhReferensi === 'true')
    : Boolean(meta.butuh_referensi);

  if (butuhRef && !refValue) {
    return {
      ok: false,
      meta,
      refInput,
      error: `${meta.label_referensi || 'No. Referensi'} wajib diisi untuk metode ${meta.label_tampil}.`
    };
  }
  return { ok: true, meta, refValue: butuhRef ? refValue : '', butuhRef };
}

// ============================================================================
// MODAL HOST DINAMIS KEUANGAN (RESPONSIF BOTTOM-SHEET HP / CARD LAPTOP)
// ============================================================================
function _ensureKeuanganModalsExist() {
  if (!document.getElementById('modal-keuangan-single')) {
    const m = document.createElement('div');
    m.id = 'modal-keuangan-single';
    m.className = 'hidden fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm items-end sm:items-center justify-center p-0 sm:p-4';
    m.onclick = (e) => { if (e.target === m) _kwCloseModal('modal-keuangan-single'); };
    m.innerHTML = [
      '<div class="w-full sm:max-w-lg max-h-[92vh] bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden">',
      '  <div class="flex items-center justify-between px-5 py-4 border-b border-slate-100 shrink-0">',
      '    <h3 id="kw-single-title" class="text-sm font-black text-slate-800 flex items-center gap-2">Pembayaran</h3>',
      '    <button type="button" onclick="_kwCloseModal(\'modal-keuangan-single\')" class="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700"><i data-lucide="x" class="w-4 h-4"></i></button>',
      '  </div>',
      '  <div id="kw-single-body" class="p-5 overflow-y-auto custom-scrollbar space-y-4 flex-1"></div>',
      '  <div id="kw-single-footer" class="px-5 py-3.5 border-t border-slate-100 bg-slate-50 flex gap-2 shrink-0"></div>',
      '</div>'
    ].join('\n');
    document.body.appendChild(m);
  }

  if (!document.getElementById('modal-keuangan-multi')) {
    const m = document.createElement('div');
    m.id = 'modal-keuangan-multi';
    m.className = 'hidden fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm items-end sm:items-center justify-center p-0 sm:p-4';
    m.onclick = (e) => { if (e.target === m) _kwCloseModal('modal-keuangan-multi'); };
    m.innerHTML = [
      '<div class="w-full sm:max-w-2xl max-h-[92vh] bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden">',
      '  <div class="flex items-center justify-between px-5 py-4 border-b border-slate-100 shrink-0">',
      '    <h3 id="kw-multi-title" class="text-sm font-black text-slate-800 flex items-center gap-2">Pelunasan Sekaligus</h3>',
      '    <button type="button" onclick="_kwCloseModal(\'modal-keuangan-multi\')" class="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700"><i data-lucide="x" class="w-4 h-4"></i></button>',
      '  </div>',
      '  <div id="kw-multi-body" class="p-5 overflow-y-auto custom-scrollbar space-y-4 flex-1"></div>',
      '  <div id="kw-multi-footer" class="px-5 py-3.5 border-t border-slate-100 bg-slate-50 flex flex-wrap gap-2 shrink-0"></div>',
      '</div>'
    ].join('\n');
    document.body.appendChild(m);
  }
}

function _kwOpenModal(modalId) {
  _ensureKeuanganModalsExist();
  const modal = document.getElementById(modalId);
  if (!modal) return;
  modal.classList.remove('hidden');
  modal.style.display = 'flex';
  if (typeof activeModal !== 'undefined') activeModal = modalId;
  if (typeof refreshIcons === 'function') refreshIcons(modal);
}

function _kwCloseModal(modalId) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  modal.classList.add('hidden');
  modal.style.display = 'none';
  if (typeof activeModal !== 'undefined' && activeModal === modalId) activeModal = null;
}

// ============================================================================
// NORMALISASI BARIS TABEL UTANG & PIUTANG
// ============================================================================
function _kwNormalizeUtangRow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id ?? raw.id_pembelian ?? raw.id_utang ?? '').trim();
  if (!id) return null;
  const idPembelian = String(raw.id_pembelian ?? raw.trx_id ?? raw.id_transaksi ?? id).trim();
  const supplier = String(raw.supplier ?? raw.nama_supplier ?? raw.subjek ?? 'SUPPLIER').trim().toUpperCase();
  const total = Math.max(0, Number(raw.total_tagihan ?? raw.total ?? raw.nominal ?? 0));
  const dp = Math.max(0, Number(raw.dp ?? raw.dibayar ?? raw.terbayar ?? 0));
  const sisaRaw = (raw.sisa !== undefined && raw.sisa !== null) ? Number(raw.sisa) : (total - dp);
  const sisa = Math.max(0, Number.isFinite(sisaRaw) ? sisaRaw : 0);
  const status = String(raw.status || (sisa <= 0 ? 'LUNAS' : 'BELUM LUNAS')).trim().toUpperCase();
  const waktu = raw.waktu ?? raw.tanggal ?? raw.created_at ?? '';
  const keterangan = String(raw.keterangan ?? raw.catatan ?? '').trim();
  const isLunas = sisa <= 0 || status === 'LUNAS';
  return { raw, id, id_pembelian: idPembelian, supplier, total, dp, sisa, status, isLunas, waktu, keterangan };
}

function _kwNormalizePiutangRow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id ?? raw.id_penjualan ?? raw.id_piutang ?? '').trim();
  if (!id) return null;
  const idPenjualan = String(raw.id_penjualan ?? raw.trx_id ?? raw.id_transaksi ?? id).trim();
  const pelanggan = String(raw.nama_pelanggan ?? raw.pelanggan ?? raw.subjek ?? 'PELANGGAN').trim().toUpperCase();
  const total = Math.max(0, Number(raw.total_tagihan ?? raw.total ?? raw.nominal ?? 0));
  const dp = Math.max(0, Number(raw.dp ?? raw.dibayar ?? raw.terbayar ?? 0));
  const sisaRaw = (raw.sisa !== undefined && raw.sisa !== null) ? Number(raw.sisa) : (total - dp);
  const sisa = Math.max(0, Number.isFinite(sisaRaw) ? sisaRaw : 0);
  const status = String(raw.status || (sisa <= 0 ? 'LUNAS' : 'BELUM LUNAS')).trim().toUpperCase();
  const waktu = raw.waktu ?? raw.tanggal ?? raw.created_at ?? '';
  const keterangan = String(raw.keterangan ?? raw.catatan ?? '').trim();
  const cust = _kwLookupCustomer(pelanggan);
  const noWa = String(raw.no_wa ?? raw.telepon ?? cust?.no_wa ?? cust?.telepon ?? '').trim();
  const isLunas = sisa <= 0 || status === 'LUNAS';
  return {
    raw, id, id_penjualan: idPenjualan, pelanggan,
    isToko: Boolean(cust && cust.is_toko),
    noWa, total, dp, sisa, status, isLunas, waktu, keterangan
  };
}

function _kwGetFilteredUtangRows() {
  const q = String(_keuanganState.utangSearch || '').trim().toLowerCase();
  const rows = _keuanganState.utangRows.filter((r) => {
    if (_keuanganState.utangFilterStatus === 'belum_lunas' && r.isLunas) return false;
    if (_keuanganState.utangFilterStatus === 'lunas' && !r.isLunas) return false;
    if (q) {
      const hay = `${r.id} ${r.id_pembelian} ${r.supplier} ${r.keterangan} ${r.status}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  rows.sort((a, b) => {
    if (_keuanganState.utangSort === 'sisa_desc') return b.sisa - a.sisa;
    const ta = new Date(a.waktu || 0).getTime();
    const tb = new Date(b.waktu || 0).getTime();
    return _keuanganState.utangSort === 'terbaru' ? (tb - ta) : (ta - tb);
  });
  return rows;
}

function _kwGetFilteredPiutangRows() {
  const q = String(_keuanganState.piutangSearch || '').trim().toLowerCase();
  const rows = _keuanganState.piutangRows.filter((r) => {
    if (_keuanganState.piutangFilterStatus === 'belum_lunas' && r.isLunas) return false;
    if (_keuanganState.piutangFilterStatus === 'lunas' && !r.isLunas) return false;
    if (_keuanganState.piutangDateStart || _keuanganState.piutangDateEnd) {
      const _ymd = _kwRowYmd(r.waktu);
      if (!_ymd) return false;
      if (_keuanganState.piutangDateStart && _ymd < _keuanganState.piutangDateStart) return false;
      if (_keuanganState.piutangDateEnd && _ymd > _keuanganState.piutangDateEnd) return false;
    }
    if (q) {
      const hay = `${r.id} ${r.id_penjualan} ${r.pelanggan} ${r.keterangan} ${r.status}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  rows.sort((a, b) => {
    if (_keuanganState.piutangSort === 'sisa_desc') return b.sisa - a.sisa;
    const ta = new Date(a.waktu || 0).getTime();
    const tb = new Date(b.waktu || 0).getTime();
    return _keuanganState.piutangSort === 'terbaru' ? (tb - ta) : (ta - tb);
  });
  return rows;
}

// ============================================================================
// UTANG: FETCH, RENDER, CHECKBOX MULTI, SINGLE BAYAR & MULTI BAYAR
// ============================================================================
async function fetchUtangList(options = {}) {
  const shouldRender = options.render !== false;
  const showLoader = options.showLoading !== undefined ? options.showLoading : (shouldRender && !_keuanganState.utangRows.length);

  if (showLoader && typeof showLoading === 'function') showLoading('Memuat daftar utang...');
  try {
    const rawRows = await _kwFetchTableChunked('utang', 'waktu', true);
    const hiddenKw = _kwGetHiddenKeywords();
    _keuanganState.utangRows = rawRows
      .map(_kwNormalizeUtangRow)
      .filter((r) => r && (_kwIsAdmin() || !_kwIsHiddenForNonAdmin(r.raw, hiddenKw)));

    // Bersihkan pilihan yang sudah lunas atau hilang
    const validUnpaid = new Set(_keuanganState.utangRows.filter((r) => !r.isLunas).map((r) => r.id));
    Array.from(_keuanganState.selectedUtangIds).forEach((id) => {
      if (!validUnpaid.has(id)) _keuanganState.selectedUtangIds.delete(id);
    });

    window.utangListGlobal = _keuanganState.utangRows;
    if (shouldRender) _renderUtangView(options.targetId);
    return _keuanganState.utangRows;
  } catch (err) {
    console.error('[keuangan] fetchUtangList error:', err);
    if (!options.silent) _kwToast('error', err.message, 4000);
    if (shouldRender) _renderUtangView(options.targetId, err.message);
    return _keuanganState.utangRows;
  } finally {
    if (showLoader && typeof hideLoading === 'function') hideLoading();
  }
}

function _renderUtangView(targetId = 'menu-container', errorMsg = '') {
  const container = document.getElementById(targetId || 'menu-container');
  if (!container) return;

  const unpaidAll = _keuanganState.utangRows.filter((r) => !r.isLunas);
  const totalSisaAll = unpaidAll.reduce((s, r) => s + r.sisa, 0);
  const supplierSet = new Set(unpaidAll.map((r) => r.supplier));
  const filtered = _kwGetFilteredUtangRows();
  const filteredSisa = filtered.reduce((s, r) => s + r.sisa, 0);
  const piutPageSize = Math.max(10, Number(_keuanganState.piutangPageSize || 30));
  const piutTotalPages = Math.max(1, Math.ceil(filtered.length / piutPageSize));
  const piutCurPage = Math.min(Math.max(1, Number(_keuanganState.piutangPage || 1)), piutTotalPages);
  _keuanganState.piutangPage = piutCurPage;
  const piutStartIdx = (piutCurPage - 1) * piutPageSize;
  const piutEndIdx = Math.min(filtered.length, piutStartIdx + piutPageSize);
  const pagedRows = filtered.slice(piutStartIdx, piutEndIdx);
  const selCount = _keuanganState.selectedUtangIds.size;
  const selTotal = unpaidAll.filter((r) => _keuanganState.selectedUtangIds.has(r.id)).reduce((s, r) => s + r.sisa, 0);

  // Rekap singkat supplier teratas
  const bySupplier = new Map();
  unpaidAll.forEach((r) => {
    bySupplier.set(r.supplier, (bySupplier.get(r.supplier) || 0) + r.sisa);
  });
  const topSuppliers = Array.from(bySupplier.entries()).sort((a, b) => b[1] - a[1]).slice(0, 6);

  const supplierChipsHtml = topSuppliers.length
    ? topSuppliers.map(([name, sum]) =>
        `<button type="button" onclick="_kwSetUtangSearch('${_kwJsArg(name)}')" class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-rose-50 text-slate-700 hover:text-rose-700 border border-slate-200 text-[11px] font-bold whitespace-nowrap transition-colors"><span>${_kwEsc(name)}</span><span class="font-mono text-rose-600">${_kwEsc(_kwRp(sum, false))}</span></button>`
      ).join('\n')
    : '';

  const rowsHtml = errorMsg
    ? `<div class="modern-card p-6 text-center text-xs font-semibold text-rose-600">Gagal memuat data utang: ${_kwEsc(errorMsg)}</div>`
    : (filtered.length
        ? `<div class="grid grid-cols-1 lg:grid-cols-2 gap-3">${pagedRows.map((r) => {
            const w = _kwFormatWaktu(r.waktu);
            const age = _kwDaysElapsed(r.waktu);
            const checked = _keuanganState.selectedUtangIds.has(r.id);
            const ageBadge = !r.isLunas && age >= 14
              ? `<span class="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[9px] font-black">${age} hr</span>`
              : (!r.isLunas && age >= 7
                  ? `<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-[9px] font-black">${age} hr</span>`
                  : '');
            return [
              `<div class="modern-card p-4 transition-all ${checked ? 'ring-2 ring-rose-500 bg-rose-50/30' : ''}">`,
              '  <div class="flex items-start gap-3">',
              r.isLunas
                ? '    <div class="w-5 h-5 rounded-md bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0 mt-0.5"><i data-lucide="check" class="w-3.5 h-3.5"></i></div>'
                : `    <input type="checkbox" class="kw-utang-chk w-4 h-4 accent-rose-600 rounded mt-1 shrink-0 cursor-pointer" data-id="${_kwAttr(r.id)}" ${checked ? 'checked' : ''} onchange="_kwToggleUtangCheck(this)">`,
              '    <div class="flex-1 min-w-0 space-y-2">',
              '      <div class="flex items-start justify-between gap-2">',
              '        <div class="min-w-0">',
              `          <p class="text-sm font-black text-slate-800 uppercase truncate">${_kwEsc(r.supplier)}</p>`,
              `          <p class="text-[11px] font-mono text-slate-400 flex flex-wrap items-center gap-1.5 mt-0.5"><span>${_kwEsc(r.id_pembelian)}</span><span>•</span><span>${_kwEsc(w.tgl)}</span>${ageBadge}</p>`,
              '        </div>',
              r.isLunas
                ? '        <span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 text-[10px] font-black shrink-0">LUNAS</span>'
                : '        <span class="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-black shrink-0">BELUM</span>',
              '      </div>',
              r.keterangan ? `      <p class="text-[11px] text-slate-500 bg-slate-50 px-2.5 py-1.5 rounded-lg border border-slate-100 leading-snug">${_kwEsc(r.keterangan)}</p>` : '',
              '      <div class="grid grid-cols-3 gap-2 pt-1 text-[11px]">',
              `        <div><p class="text-[9px] font-bold uppercase text-slate-400">Tagihan</p><p class="font-mono font-bold text-slate-700">${_kwEsc(_kwRp(r.total, false))}</p></div>`,
              `        <div><p class="text-[9px] font-bold uppercase text-slate-400">Dibayar</p><p class="font-mono font-bold text-emerald-600">${_kwEsc(_kwRp(r.dp, false))}</p></div>`,
              `        <div class="text-right"><p class="text-[9px] font-bold uppercase text-slate-400">Sisa</p><p class="font-mono font-black ${r.isLunas ? 'text-slate-400' : 'text-rose-600'}">${_kwEsc(_kwRp(r.sisa))}</p></div>`,
              '      </div>',
              !r.isLunas
                ? `      <div class="flex justify-end pt-1"><button type="button" onclick="bayarUtang('${_kwJsArg(r.id)}')" class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black shadow-sm active:scale-95 transition-all"><i data-lucide="banknote" class="w-3.5 h-3.5"></i><span>Bayar</span></button></div>`
                : '',
              '    </div>',
              '  </div>',
              '</div>'
            ].join('\n');
          }).join('\n')}</div>`
        : '<div class="modern-card p-10 text-center text-xs font-medium text-slate-400">Tidak ada data utang sesuai filter.</div>');

  container.innerHTML = [
    '<div id="section-utang" class="space-y-4">',
    '  <div class="modern-card p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">',
    '    <div>',
    '      <h2 class="text-base sm:text-lg font-black text-slate-800 flex items-center gap-2"><i data-lucide="credit-card" class="w-5 h-5 text-rose-600"></i><span>Daftar Utang Supplier</span></h2>',
    '      <p class="text-xs text-slate-500 mt-0.5">Kelola tagihan pembelian, bayar satuan, atau lunasi sekaligus</p>',
    '    </div>',
    '    <div class="flex items-center gap-2">',
    `      <button type="button" id="btn-multi-utang" onclick="showMultiUtangModal()" ${selCount > 0 ? '' : 'disabled'} class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-black shadow-sm transition-all active:scale-95"><i data-lucide="layers" class="w-3.5 h-3.5"></i><span id="kw-utang-multi-lbl">Bayar Sekaligus (${selCount})</span></button>`,
    '      <button type="button" onclick="fetchUtangList({ showLoading: true })" class="p-2 rounded-xl bg-slate-100 hover:bg-rose-50 text-slate-600 hover:text-rose-700 border border-slate-200" title="Segarkan"><i data-lucide="refresh-cw" class="w-4 h-4"></i></button>',
    '    </div>',
    '  </div>',
    '',
    '  <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5">',
    `    <div class="modern-card p-3.5"><p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total Sisa Utang</p><p class="text-lg font-black font-mono text-rose-600 mt-0.5">${_kwEsc(_kwRp(totalSisaAll))}</p></div>`,
    `    <div class="modern-card p-3.5"><p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Nota Belum Lunas</p><p class="text-lg font-black font-mono text-slate-800 mt-0.5">${unpaidAll.length}</p></div>`,
    `    <div class="modern-card p-3.5"><p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Supplier Aktif</p><p class="text-lg font-black font-mono text-indigo-600 mt-0.5">${supplierSet.size}</p></div>`,
    `    <div class="modern-card p-3.5"><p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Dipilih Multi-Pay</p><p id="kw-utang-sel-total" class="text-lg font-black font-mono text-amber-600 mt-0.5">${_kwEsc(_kwRp(selTotal))}</p></div>`,
    '  </div>',
    '',
    '  <div class="modern-card p-3 sm:p-4 space-y-3">',
    '    <div class="flex flex-col sm:flex-row gap-2">',
    '      <div class="relative flex-1 min-w-0">',
    '        <i data-lucide="search" class="absolute left-3 top-2.5 w-4 h-4 text-slate-400"></i>',
    `        <input type="text" id="kw-utang-search" value="${_kwAttr(_keuanganState.utangSearch)}" oninput="_kwOnUtangSearch(this.value)" placeholder="Cari supplier, ID pembelian, atau keterangan..." class="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm outline-none focus:ring-2 focus:ring-rose-400">`,
    '      </div>',
    '      <select onchange="_keuanganState.utangFilterStatus = this.value; _renderUtangView()" class="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none">',
    `        <option value="belum_lunas" ${_keuanganState.utangFilterStatus === 'belum_lunas' ? 'selected' : ''}>Belum Lunas</option>`,
    `        <option value="lunas" ${_keuanganState.utangFilterStatus === 'lunas' ? 'selected' : ''}>Lunas</option>`,
    `        <option value="semua" ${_keuanganState.utangFilterStatus === 'semua' ? 'selected' : ''}>Semua</option>`,
    '      </select>',
    '      <select onchange="_keuanganState.utangSort = this.value; _renderUtangView()" class="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none">',
    `        <option value="terlama" ${_keuanganState.utangSort === 'terlama' ? 'selected' : ''}>Terlama</option>`,
    `        <option value="terbaru" ${_keuanganState.utangSort === 'terbaru' ? 'selected' : ''}>Terbaru</option>`,
    `        <option value="sisa_desc" ${_keuanganState.utangSort === 'sisa_desc' ? 'selected' : ''}>Sisa Terbesar</option>`,
    '      </select>',
    '      <button type="button" onclick="_kwSelectAllVisibleUtang()" class="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold whitespace-nowrap">Pilih Semua</button>',
    '    </div>',
    supplierChipsHtml ? `    <div class="flex items-center gap-1.5 overflow-x-auto custom-scrollbar pb-0.5">${supplierChipsHtml}</div>` : '',
    `    <div class="flex justify-between text-[11px] text-slate-500 font-semibold"><span>Menampilkan ${filtered.length} nota</span><span>Subtotal Sisa: <b class="font-mono text-rose-600">${_kwEsc(_kwRp(filteredSisa))}</b></span></div>`,
    '  </div>',
    '',
    rowsHtml,
    _kwBuildPiutangPaginationHtml(filtered.length, piutCurPage, piutTotalPages, piutPageSize, piutStartIdx, piutEndIdx),
    '</div>'
  ].join('\n');

  if (typeof refreshIcons === 'function') refreshIcons(container);
}

function _kwOnUtangSearch(val) {
  _keuanganState.utangSearch = String(val || '');
  clearTimeout(_keuanganState.utangSearchTimer);
  _keuanganState.utangSearchTimer = setTimeout(() => {
    _renderUtangView();
    const el = document.getElementById('kw-utang-search');
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }, 180);
}

function _kwSetUtangSearch(name) {
  _keuanganState.utangSearch = _keuanganState.utangSearch.toUpperCase() === String(name).toUpperCase() ? '' : String(name);
  _renderUtangView();
}

function _kwSyncUtangSelectionBar() {
  const selCount = _keuanganState.selectedUtangIds.size;
  const selTotal = _keuanganState.utangRows
    .filter((r) => !r.isLunas && _keuanganState.selectedUtangIds.has(r.id))
    .reduce((s, r) => s + r.sisa, 0);
  const btn = document.getElementById('btn-multi-utang');
  const lbl = document.getElementById('kw-utang-multi-lbl');
  const tot = document.getElementById('kw-utang-sel-total');
  if (btn) btn.disabled = selCount === 0;
  if (lbl) lbl.textContent = `Bayar Sekaligus (${selCount})`;
  if (tot) tot.textContent = _kwRp(selTotal);
}

function _kwToggleUtangCheck(chk) {
  const id = chk?.getAttribute('data-id');
  if (!id) return;
  if (chk.checked) _keuanganState.selectedUtangIds.add(id);
  else _keuanganState.selectedUtangIds.delete(id);
  const card = chk.closest('.modern-card');
  if (card) card.classList.toggle('ring-2', chk.checked);
  if (card) card.classList.toggle('ring-rose-500', chk.checked);
  if (card) card.classList.toggle('bg-rose-50/30', chk.checked);
  _kwSyncUtangSelectionBar();
}

function _kwSelectAllVisibleUtang() {
  const visibleUnpaid = _kwGetFilteredUtangRows().filter((r) => !r.isLunas);
  if (!visibleUnpaid.length) return;
  const allSelected = visibleUnpaid.every((r) => _keuanganState.selectedUtangIds.has(r.id));
  visibleUnpaid.forEach((r) => {
    if (allSelected) _keuanganState.selectedUtangIds.delete(r.id);
    else _keuanganState.selectedUtangIds.add(r.id);
  });
  _renderUtangView();
}

async function bayarUtang(utangOrId) {
  let rec = (utangOrId && typeof utangOrId === 'object') ? _kwNormalizeUtangRow(utangOrId) : null;
  if (!rec) {
    const id = String(utangOrId || '').trim();
    rec = _keuanganState.utangRows.find((r) => r.id === id || r.id_pembelian === id) || null;
  }
  if (!rec) {
    _kwToast('error', 'Data utang tidak ditemukan.');
    return false;
  }
  if (rec.isLunas) {
    _kwToast('info', 'Utang ini sudah berstatus LUNAS.');
    return false;
  }

  _keuanganState.activeSingleUtang = rec;
  _ensureKeuanganModalsExist();

  const titleEl = document.getElementById('kw-single-title');
  const bodyEl = document.getElementById('kw-single-body');
  const footEl = document.getElementById('kw-single-footer');
  const halfAmt = Math.ceil(rec.sisa / 2);

  if (titleEl) titleEl.innerHTML = '<i data-lucide="banknote" class="w-4 h-4 text-rose-600"></i> Bayar Utang Supplier';
  if (bodyEl) {
    bodyEl.innerHTML = [
      '<div class="p-3.5 rounded-2xl bg-rose-50/70 border border-rose-200 space-y-1.5 text-xs">',
      `  <div class="flex justify-between gap-2"><span class="text-slate-500">Supplier</span><span class="font-black text-slate-800 uppercase">${_kwEsc(rec.supplier)}</span></div>`,
      `  <div class="flex justify-between gap-2"><span class="text-slate-500">ID Pembelian</span><span class="font-mono font-bold text-slate-700">${_kwEsc(rec.id_pembelian)}</span></div>`,
      `  <div class="flex justify-between gap-2"><span class="text-slate-500">Total / Terbayar</span><span class="font-mono text-slate-700">${_kwEsc(_kwRp(rec.total))} / ${_kwEsc(_kwRp(rec.dp))}</span></div>`,
      `  <div class="flex justify-between gap-2 pt-1.5 border-t border-rose-200"><span class="font-bold text-rose-700">Sisa Utang</span><span class="font-mono font-black text-base text-rose-600">${_kwEsc(_kwRp(rec.sisa))}</span></div>`,
      '</div>',
      '<div class="space-y-1.5">',
      '  <label for="kw-utang-nominal" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Nominal Pembayaran (Rp) <span class="text-rose-600">*</span></label>',
      `  <input type="text" inputmode="numeric" id="kw-utang-nominal" value="${_kwAttr(_kwMask(rec.sisa))}" oninput="_kwMask(this)" class="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-base font-black font-mono text-right outline-none focus:ring-2 focus:ring-rose-500">`,
      '  <div class="flex flex-wrap gap-1.5">',
      `    <button type="button" onclick="document.getElementById('kw-utang-nominal').value = _kwMask(${rec.sisa})" class="px-2.5 py-1 rounded-lg bg-rose-100 text-rose-700 text-[10px] font-black">LUNAS (${_kwEsc(_kwRp(rec.sisa, false))})</button>`,
      `    <button type="button" onclick="document.getElementById('kw-utang-nominal').value = _kwMask(${halfAmt})" class="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-[10px] font-bold">50% (${_kwEsc(_kwRp(halfAmt, false))})</button>`,
      '  </div>',
      '</div>',
      '<div class="space-y-1.5">',
      '  <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Sumber Dana Pembayaran</label>',
      _kwBuildPaymentCardsHTML({
        name: 'kw-utang-metode',
        idPrefix: 'kw-utang-met',
        refWrapperId: 'kw-utang-ref-wrapper',
        refLabelId: 'kw-utang-ref-label',
        refInputId: 'kw-utang-ref-input',
        includeShopee: false
      }),
      '</div>',
      '<div>',
      '  <label for="kw-utang-ket" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">Catatan (Opsional)</label>',
      '  <input type="text" id="kw-utang-ket" placeholder="Contoh: transfer tahap 2 / pelunasan nota" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-rose-400">',
      '</div>'
    ].join('\n');
  }
  if (footEl) {
    footEl.innerHTML = [
      '<button type="button" onclick="_kwCloseModal(\'modal-keuangan-single\')" class="px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold">Batal</button>',
      '<button type="button" onclick="eksekusiPelunasanUtang()" class="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black shadow-lg shadow-rose-500/20 active:scale-95 transition-all">Simpan Pembayaran Utang</button>'
    ].join('\n');
  }
  _kwOpenModal('modal-keuangan-single');
  return true;
}

async function eksekusiPelunasanUtang() {
  if (_keuanganState.isSubmitting) return false;
  const rec = _keuanganState.activeSingleUtang;
  if (!rec) return false;

  const nominal = Math.max(0, _kwUnmask(document.getElementById('kw-utang-nominal')?.value || 0));
  if (nominal <= 0) {
    _kwToast('warning', 'Masukkan nominal pembayaran lebih dari Rp 0.');
    return false;
  }
  if (nominal > rec.sisa) {
    _kwToast('warning', `Nominal tidak boleh melebihi sisa utang (${_kwRp(rec.sisa)}).`);
    return false;
  }

  const payCheck = _kwReadSelectedPayment('kw-utang-metode', 'kw-utang-ref-input');
  if (!payCheck.ok) {
    _kwToast('warning', payCheck.error);
    if (payCheck.refInput) payCheck.refInput.focus();
    return false;
  }

  const note = String(document.getElementById('kw-utang-ket')?.value || '').trim();
  const kat = _kwGetKategoriSistem();
  const shop = _kwGetShop();
  const refPart = payCheck.refValue ? ` [${payCheck.refValue}]` : '';
  const sisaSesudah = Math.max(0, rec.sisa - nominal);

  const payload = {
    type: kat.bayar_utang,
    waktu_klien: _kwWaktuKlien(),
    id_utang: rec.id,
    id_pembelian: rec.id_pembelian,
    supplier: rec.supplier,
    subjek: rec.supplier,
    kategori: kat.bayar_utang,
    metode: payCheck.meta.nama_db,
    referensi: payCheck.refValue || null,
    nominal,
    total: nominal,
    keluar: nominal,
    sisa_sebelum: rec.sisa,
    sisa_sesudah: sisaSesudah,
    keterangan: `BAYAR UTANG ${rec.supplier} (${rec.id_pembelian})${refPart}${note ? ' - ' + note : ''}`,
    toko_kode: shop?.kode || null,
    toko_nama: shop?.label_tampil || shop?.nama || null
  };

  _keuanganState.isSubmitting = true;
  if (typeof showLoading === 'function') showLoading('Memproses pembayaran utang...');
  try {
    await _kwRunRpc(payload);
    _kwCloseModal('modal-keuangan-single');
    _keuanganState.selectedUtangIds.delete(rec.id);
    _keuanganState.activeSingleUtang = null;
    _kwToast('success', sisaSesudah <= 0 ? `Utang ${rec.supplier} berhasil dilunasi!` : `Pembayaran ${_kwRp(nominal)} ke ${rec.supplier} tersimpan.`);
    await fetchUtangList({ showLoading: false });
    return true;
  } catch (err) {
    console.error('[keuangan] eksekusiPelunasanUtang error:', err);
    _kwToast('error', err.message, 4000);
    return false;
  } finally {
    _keuanganState.isSubmitting = false;
    if (typeof hideLoading === 'function') hideLoading();
  }
}

function showMultiUtangModal() {
  const chosen = _keuanganState.utangRows.filter((r) => !r.isLunas && _keuanganState.selectedUtangIds.has(r.id));
  if (!chosen.length) {
    _kwToast('warning', 'Centang minimal 1 nota utang yang akan dibayar.');
    return false;
  }

  _keuanganState.activeMultiUtangItems = chosen.map((r) => ({ ...r, bayar: r.sisa }));
  _ensureKeuanganModalsExist();

  const titleEl = document.getElementById('kw-multi-title');
  const bodyEl = document.getElementById('kw-multi-body');
  const footEl = document.getElementById('kw-multi-footer');
  const supplierNames = Array.from(new Set(chosen.map((r) => r.supplier)));

  if (titleEl) {
    titleEl.innerHTML = `<i data-lucide="layers" class="w-4 h-4 text-rose-600"></i> Pelunasan Multi-Utang (${chosen.length} Nota)`;
  }

  const rowsHtml = _keuanganState.activeMultiUtangItems.map((it, idx) => [
    '<div class="flex flex-col sm:flex-row sm:items-center gap-2 p-3 rounded-xl bg-slate-50 border border-slate-200">',
    '  <div class="flex-1 min-w-0">',
    `    <p class="text-xs font-black text-slate-800 uppercase truncate">${_kwEsc(it.supplier)}</p>`,
    `    <p class="text-[10px] font-mono text-slate-500">${_kwEsc(it.id_pembelian)} • Sisa: ${_kwEsc(_kwRp(it.sisa))}</p>`,
    '  </div>',
    '  <div class="flex items-center gap-2 shrink-0">',
    `    <input type="text" inputmode="numeric" value="${_kwAttr(_kwMask(it.bayar))}" data-mu-idx="${idx}" oninput="_kwMask(this); _kwRecalcMultiUtang()" class="kw-mu-input w-32 px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-black font-mono text-right outline-none focus:ring-2 focus:ring-rose-500">`,
    `    <button type="button" onclick="_kwRemoveMultiUtangItem('${_kwJsArg(it.id)}')" class="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg"><i data-lucide="x" class="w-3.5 h-3.5"></i></button>`,
    '  </div>',
    '</div>'
  ].join('\n')).join('\n');

  if (bodyEl) {
    bodyEl.innerHTML = [
      supplierNames.length > 1
        ? `<div class="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold">Mencakup ${supplierNames.length} supplier berbeda: ${_kwEsc(supplierNames.join(', '))}</div>`
        : `<div class="text-xs font-bold text-slate-600">Supplier: <span class="text-slate-900 font-black">${_kwEsc(supplierNames[0])}</span></div>`,
      `<div id="kw-mu-list" class="space-y-2 max-h-64 overflow-y-auto custom-scrollbar pr-0.5">${rowsHtml}</div>`,
      '<div class="p-3.5 rounded-2xl bg-slate-900 text-white flex items-baseline justify-between">',
      '  <div><p class="text-[10px] font-bold uppercase text-slate-300">Total Dibayar</p><p id="kw-mu-status" class="text-[10px] text-emerald-300 mt-0.5">-</p></div>',
      '  <span id="kw-mu-total" class="text-2xl font-black font-mono text-rose-300">Rp 0</span>',
      '</div>',
      '<div class="space-y-1.5">',
      '  <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Sumber Dana</label>',
      _kwBuildPaymentCardsHTML({
        name: 'kw-mu-metode',
        idPrefix: 'kw-mu-met',
        refWrapperId: 'kw-mu-ref-wrapper',
        refLabelId: 'kw-mu-ref-label',
        refInputId: 'kw-mu-ref-input',
        includeShopee: false
      }),
      '</div>',
      '<div>',
      '  <label for="kw-mu-ket" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">Catatan Tambahan (Opsional)</label>',
      '  <input type="text" id="kw-mu-ket" placeholder="Contoh: transfer gabung rek BCA" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-rose-400">',
      '</div>'
    ].join('\n');
  }
  if (footEl) {
    footEl.innerHTML = [
      '<button type="button" onclick="copyMultiUtangRincian()" class="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 text-xs font-bold"><i data-lucide="copy" class="w-3.5 h-3.5"></i><span>Salin Rincian</span></button>',
      '<button type="button" onclick="_kwCloseModal(\'modal-keuangan-multi\')" class="px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold">Batal</button>',
      '<button type="button" onclick="eksekusiMultiUtang()" class="flex-1 min-w-[160px] py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black shadow-lg shadow-rose-500/20 active:scale-95 transition-all">Eksekusi Bayar Multi-Utang</button>'
    ].join('\n');
  }

  _kwRecalcMultiUtang();
  _kwOpenModal('modal-keuangan-multi');
  return true;
}

function _kwRecalcMultiUtang() {
  let total = 0;
  let lunasCnt = 0;
  let parsialCnt = 0;
  document.querySelectorAll('.kw-mu-input').forEach((inp) => {
    const idx = parseInt(inp.getAttribute('data-mu-idx') || '-1', 10);
    const item = _keuanganState.activeMultiUtangItems[idx];
    if (!item) return;
    let val = Math.max(0, _kwUnmask(inp.value));
    if (val > item.sisa) {
      val = item.sisa;
      inp.value = _kwMask(val);
    }
    item.bayar = val;
    total += val;
    if (val >= item.sisa && item.sisa > 0) lunasCnt += 1;
    else if (val > 0) parsialCnt += 1;
  });
  const totEl = document.getElementById('kw-mu-total');
  const stEl = document.getElementById('kw-mu-status');
  if (totEl) totEl.textContent = _kwRp(total);
  if (stEl) stEl.textContent = `${lunasCnt} lunas penuh • ${parsialCnt} cicil sebagian`;
  return total;
}

function _kwRemoveMultiUtangItem(id) {
  _keuanganState.selectedUtangIds.delete(String(id));
  if (_keuanganState.selectedUtangIds.size === 0) {
    _kwCloseModal('modal-keuangan-multi');
    _renderUtangView();
    return;
  }
  showMultiUtangModal();
  _kwSyncUtangSelectionBar();
}

async function copyMultiUtangRincian() {
  const items = (_keuanganState.activeMultiUtangItems || []).filter((it) => Number(it.bayar || 0) > 0);
  if (!items.length) {
    _kwToast('warning', 'Tidak ada rincian utang untuk disalin.');
    return false;
  }
  const shop = _kwGetShop();
  const total = items.reduce((s, it) => s + Number(it.bayar || 0), 0);
  const lines = [
    `*RINCIAN PEMBAYARAN UTANG${shop?.label_tampil ? ' - ' + shop.label_tampil.toUpperCase() : ''}*`,
    `Tanggal: ${_kwFormatWaktu(new Date().toISOString()).tgl}`,
    ''
  ];
  items.forEach((it, idx) => {
    const tgl = _kwFormatWaktu(it.waktu).tgl;
    const statusTxt = it.bayar >= it.sisa ? 'LUNAS' : `CICIL (Sisa ${_kwRp(it.sisa - it.bayar)})`;
    lines.push(`${idx + 1}. ${it.supplier} | ${it.id_pembelian} (${tgl}) : *${_kwRp(it.bayar)}* [${statusTxt}]`);
  });
  lines.push('');
  lines.push(`*TOTAL DIBAYAR: ${_kwRp(total)}*`);
  const text = lines.join('\n');
  await _kwCopyText(text, 'Rincian pembayaran utang disalin!');
  return text;
}

async function eksekusiMultiUtang() {
  if (_keuanganState.isSubmitting) return false;
  _kwRecalcMultiUtang();
  const activeItems = (_keuanganState.activeMultiUtangItems || []).filter((it) => Number(it.bayar || 0) > 0);
  if (!activeItems.length) {
    _kwToast('warning', 'Minimal 1 nota harus memiliki nominal bayar > Rp 0.');
    return false;
  }

  const payCheck = _kwReadSelectedPayment('kw-mu-metode', 'kw-mu-ref-input');
  if (!payCheck.ok) {
    _kwToast('warning', payCheck.error);
    if (payCheck.refInput) payCheck.refInput.focus();
    return false;
  }

  const note = String(document.getElementById('kw-mu-ket')?.value || '').trim();
  const kat = _kwGetKategoriSistem();
  const shop = _kwGetShop();
  const totalBayar = activeItems.reduce((s, it) => s + Number(it.bayar || 0), 0);
  const suppliers = Array.from(new Set(activeItems.map((it) => it.supplier)));
  const supplierLabel = suppliers.length === 1 ? suppliers[0] : `${suppliers.length} SUPPLIER`;
  const refPart = payCheck.refValue ? ` [${payCheck.refValue}]` : '';

  const payload = {
    type: kat.bayar_utang_multi,
    waktu_klien: _kwWaktuKlien(),
    supplier: supplierLabel,
    subjek: supplierLabel,
    kategori: kat.bayar_utang,
    metode: payCheck.meta.nama_db,
    referensi: payCheck.refValue || null,
    nominal: totalBayar,
    total: totalBayar,
    keluar: totalBayar,
    keterangan: `BAYAR MULTI UTANG (${activeItems.length} nota) ${supplierLabel}${refPart}${note ? ' - ' + note : ''}`,
    toko_kode: shop?.kode || null,
    toko_nama: shop?.label_tampil || shop?.nama || null,
    items: activeItems.map((it) => ({
      id: it.id,
      id_utang: it.id,
      id_pembelian: it.id_pembelian,
      supplier: it.supplier,
      nominal: Number(it.bayar),
      sisa_sebelum: it.sisa,
      sisa_sesudah: Math.max(0, it.sisa - Number(it.bayar))
    }))
  };

  _keuanganState.isSubmitting = true;
  if (typeof showLoading === 'function') showLoading(`Memproses ${activeItems.length} nota utang...`);
  try {
    await _kwRunRpc(payload);
    _kwCloseModal('modal-keuangan-multi');
    activeItems.forEach((it) => _keuanganState.selectedUtangIds.delete(it.id));
    _keuanganState.activeMultiUtangItems = [];
    _kwToast('success', `Pembayaran ${activeItems.length} nota utang (${_kwRp(totalBayar)}) berhasil!`);
    await fetchUtangList({ showLoading: false });
    return true;
  } catch (err) {
    console.error('[keuangan] eksekusiMultiUtang error:', err);
    _kwToast('error', err.message, 4000);
    return false;
  } finally {
    _keuanganState.isSubmitting = false;
    if (typeof hideLoading === 'function') hideLoading();
  }
}

// ============================================================================
// PIUTANG: FETCH, RENDER, SINGLE BAYAR, MULTI BAYAR & WA REMINDER
// ============================================================================
async function fetchPiutangList(options = {}) {
  const shouldRender = options.render !== false;
  const showLoader = options.showLoading !== undefined ? options.showLoading : (shouldRender && !_keuanganState.piutangRows.length);

  if (showLoader && typeof showLoading === 'function') showLoading('Memuat daftar piutang...');
  try {
    const rawRows = await _kwFetchTableChunked('piutang', 'waktu', true);
    const hiddenKw = _kwGetHiddenKeywords();
    _keuanganState.piutangRows = rawRows
      .map(_kwNormalizePiutangRow)
      .filter((r) => r && (_kwIsAdmin() || !_kwIsHiddenForNonAdmin(r.raw, hiddenKw)));

    const validUnpaid = new Set(_keuanganState.piutangRows.filter((r) => !r.isLunas).map((r) => r.id));
    Array.from(_keuanganState.selectedPiutangIds).forEach((id) => {
      if (!validUnpaid.has(id)) _keuanganState.selectedPiutangIds.delete(id);
    });

    window.piutangListGlobal = _keuanganState.piutangRows;
    if (shouldRender) _renderPiutangView(options.targetId);
    return _keuanganState.piutangRows;
  } catch (err) {
    console.error('[keuangan] fetchPiutangList error:', err);
    if (!options.silent) _kwToast('error', err.message, 4000);
    if (shouldRender) _renderPiutangView(options.targetId, err.message);
    return _keuanganState.piutangRows;
  } finally {
    if (showLoader && typeof hideLoading === 'function') hideLoading();
  }
}

function _renderPiutangView(targetId = 'menu-container', errorMsg = '') {
  const container = document.getElementById(targetId || 'menu-container');
  if (!container) return;

  const unpaidAll = _keuanganState.piutangRows.filter((r) => !r.isLunas);
  const totalSisaAll = unpaidAll.reduce((s, r) => s + r.sisa, 0);
  const custSet = new Set(unpaidAll.map((r) => r.pelanggan));
  const filtered = _kwGetFilteredPiutangRows();
  const filteredSisa = filtered.reduce((s, r) => s + r.sisa, 0);
  const piutPageSize = Math.max(10, Number(_keuanganState.piutangPageSize || 30));
  const piutTotalPages = Math.max(1, Math.ceil(filtered.length / piutPageSize));
  const piutCurPage = Math.min(Math.max(1, Number(_keuanganState.piutangPage || 1)), piutTotalPages);
  _keuanganState.piutangPage = piutCurPage;
  const piutStartIdx = (piutCurPage - 1) * piutPageSize;
  const piutEndIdx = Math.min(filtered.length, piutStartIdx + piutPageSize);
  const pagedRows = filtered.slice(piutStartIdx, piutEndIdx);
  const selCount = _keuanganState.selectedPiutangIds.size;
  const selTotal = unpaidAll.filter((r) => _keuanganState.selectedPiutangIds.has(r.id)).reduce((s, r) => s + r.sisa, 0);

  const byCust = new Map();
  unpaidAll.forEach((r) => byCust.set(r.pelanggan, (byCust.get(r.pelanggan) || 0) + r.sisa));
  const topCusts = Array.from(byCust.entries()).sort((a, b) => b[1] - a[1]).slice(0, 6);

  const custChipsHtml = topCusts.length
    ? topCusts.map(([name, sum]) =>
        `<button type="button" onclick="_kwSetPiutangSearch('${_kwJsArg(name)}')" class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-amber-50 text-slate-700 hover:text-amber-700 border border-slate-200 text-[11px] font-bold whitespace-nowrap transition-colors"><span>${_kwEsc(name)}</span><span class="font-mono text-amber-600">${_kwEsc(_kwRp(sum, false))}</span></button>`
      ).join('\n')
    : '';

  const rowsHtml = errorMsg
    ? `<div class="modern-card p-6 text-center text-xs font-semibold text-rose-600">Gagal memuat data piutang: ${_kwEsc(errorMsg)}</div>`
    : (filtered.length
        ? `<div class="grid grid-cols-1 lg:grid-cols-2 gap-3">${pagedRows.map((r) => {
            const w = _kwFormatWaktu(r.waktu);
            const age = _kwDaysElapsed(r.waktu);
            const checked = _keuanganState.selectedPiutangIds.has(r.id);
            const tokoBadge = r.isToko ? '<span class="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-[9px] font-black uppercase">TOKO</span>' : '';
            const ageBadge = !r.isLunas && age >= 14
              ? `<span class="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[9px] font-black">${age} hr</span>`
              : (!r.isLunas && age >= 7
                  ? `<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-[9px] font-black">${age} hr</span>`
                  : '');
            return [
              `<div class="modern-card p-4 transition-all ${checked ? 'ring-2 ring-amber-500 bg-amber-50/30' : ''}">`,
              '  <div class="flex items-start gap-3">',
              r.isLunas
                ? '    <div class="w-5 h-5 rounded-md bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0 mt-0.5"><i data-lucide="check" class="w-3.5 h-3.5"></i></div>'
                : `    <input type="checkbox" class="kw-piutang-chk w-4 h-4 accent-amber-500 rounded mt-1 shrink-0 cursor-pointer" data-id="${_kwAttr(r.id)}" ${checked ? 'checked' : ''} onchange="_kwTogglePiutangCheck(this)">`,
              '    <div class="flex-1 min-w-0 space-y-2">',
              '      <div class="flex items-start justify-between gap-2">',
              '        <div class="min-w-0">',
              `          <p class="text-sm font-black text-slate-800 uppercase truncate">${_kwEsc(r.pelanggan)}${tokoBadge}</p>`,
              `          <p class="text-[11px] font-mono text-slate-400 flex flex-wrap items-center gap-1.5 mt-0.5"><span>${_kwEsc(r.id_penjualan)}</span><span>•</span><span>${_kwEsc(w.tgl)}</span>${ageBadge}</p>`,
              '        </div>',
              r.isLunas
                ? '        <span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 text-[10px] font-black shrink-0">LUNAS</span>'
                : '        <span class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 text-[10px] font-black shrink-0">BELUM</span>',
              '      </div>',
              r.keterangan ? `      <p class="text-[11px] text-slate-500 bg-slate-50 px-2.5 py-1.5 rounded-lg border border-slate-100 leading-snug">${_kwEsc(r.keterangan)}</p>` : '',
              '      <div class="grid grid-cols-3 gap-2 pt-1 text-[11px]">',
              `        <div><p class="text-[9px] font-bold uppercase text-slate-400">Tagihan</p><p class="font-mono font-bold text-slate-700">${_kwEsc(_kwRp(r.total, false))}</p></div>`,
              `        <div><p class="text-[9px] font-bold uppercase text-slate-400">DP / Bayar</p><p class="font-mono font-bold text-emerald-600">${_kwEsc(_kwRp(r.dp, false))}</p></div>`,
              `        <div class="text-right"><p class="text-[9px] font-bold uppercase text-slate-400">Sisa</p><p class="font-mono font-black ${r.isLunas ? 'text-slate-400' : 'text-amber-600'}">${_kwEsc(_kwRp(r.sisa))}</p></div>`,
              '      </div>',
              '      <div class="flex flex-wrap justify-end gap-1.5 pt-1">',
              `        <button type="button" onclick="if (typeof shareNotaJPG === 'function') shareNotaJPG('${_kwJsArg(r.id_penjualan)}')" class="p-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200" title="Nota JPG"><i data-lucide="image" class="w-3.5 h-3.5"></i></button>`,
              !r.isLunas ? `        <button type="button" onclick="_kwSendWaPiutang('${_kwJsArg(r.id)}')" class="p-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200" title="Tagih via WA"><i data-lucide="message-circle" class="w-3.5 h-3.5"></i></button>` : '',
              !r.isLunas ? `        <button type="button" onclick="bayarPiutang('${_kwJsArg(r.id)}')" class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm active:scale-95 transition-all"><i data-lucide="wallet" class="w-3.5 h-3.5"></i><span>Terima Bayar</span></button>` : '',
              '      </div>',
              '    </div>',
              '  </div>',
              '</div>'
            ].join('\n');
          }).join('\n')}</div>`
        : '<div class="modern-card p-10 text-center text-xs font-medium text-slate-400">Tidak ada data piutang sesuai filter.</div>');

  container.innerHTML = [
    '<div id="section-piutang" class="space-y-4">',
    '  <div class="modern-card p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">',
    '    <div>',
    '      <h2 class="text-base sm:text-lg font-black text-slate-800 flex items-center gap-2"><i data-lucide="hand-coins" class="w-5 h-5 text-amber-500"></i><span>Daftar Piutang Pelanggan</span></h2>',
    '      <p class="text-xs text-slate-500 mt-0.5">Pantau tagihan DP / belum lunas, terima pelunasan satuan atau sekaligus</p>',
    '    </div>',
    '    <div class="flex items-center gap-2">',
    `      <button type="button" onclick="showCicilPelangganModal()" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm transition-all active:scale-95"><i data-lucide="coins" class="w-3.5 h-3.5"></i><span>Cicil Pelanggan</span></button>`,
    `      <button type="button" id="btn-multi-piutang" onclick="showMultiPiutangModal()" ${selCount > 0 ? '' : 'disabled'} class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-black shadow-sm transition-all active:scale-95"><i data-lucide="layers" class="w-3.5 h-3.5"></i><span id="kw-piutang-multi-lbl">Lunasi Sekaligus (${selCount})</span></button>`,
    '      <button type="button" onclick="fetchPiutangList({ showLoading: true })" class="p-2 rounded-xl bg-slate-100 hover:bg-amber-50 text-slate-600 hover:text-amber-700 border border-slate-200" title="Segarkan"><i data-lucide="refresh-cw" class="w-4 h-4"></i></button>',
    '    </div>',
    '  </div>',
    '',
    '  <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5">',
    `    <div class="modern-card p-3.5"><p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total Sisa Piutang</p><p class="text-lg font-black font-mono text-amber-600 mt-0.5">${_kwEsc(_kwRp(totalSisaAll))}</p></div>`,
    `    <div class="modern-card p-3.5"><p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Nota Belum Lunas</p><p class="text-lg font-black font-mono text-slate-800 mt-0.5">${unpaidAll.length}</p></div>`,
    `    <div class="modern-card p-3.5"><p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Pelanggan Aktif</p><p class="text-lg font-black font-mono text-blue-600 mt-0.5">${custSet.size}</p></div>`,
    `    <div class="modern-card p-3.5"><p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Dipilih Multi-Pay</p><p id="kw-piutang-sel-total" class="text-lg font-black font-mono text-emerald-600 mt-0.5">${_kwEsc(_kwRp(selTotal))}</p></div>`,
    '  </div>',
    '',
    '  <div class="modern-card p-3 sm:p-4 space-y-3">',
    '    <div class="flex flex-col sm:flex-row gap-2">',
    '      <div class="relative flex-1 min-w-0">',
    '        <i data-lucide="search" class="absolute left-3 top-2.5 w-4 h-4 text-slate-400"></i>',
    `        <input type="text" id="kw-piutang-search" value="${_kwAttr(_keuanganState.piutangSearch)}" oninput="_kwOnPiutangSearch(this.value)" placeholder="Cari nama pelanggan, ID nota, atau keterangan..." class="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm outline-none focus:ring-2 focus:ring-amber-400">`,
    '      </div>',
    '      <select onchange="_keuanganState.piutangFilterStatus = this.value; _keuanganState.piutangPage = 1; _renderPiutangView()" class="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none">',
    `        <option value="belum_lunas" ${_keuanganState.piutangFilterStatus === 'belum_lunas' ? 'selected' : ''}>Belum Lunas</option>`,
    `        <option value="lunas" ${_keuanganState.piutangFilterStatus === 'lunas' ? 'selected' : ''}>Lunas</option>`,
    `        <option value="semua" ${_keuanganState.piutangFilterStatus === 'semua' ? 'selected' : ''}>Semua</option>`,
    '      </select>',
    '      <select onchange="_keuanganState.piutangSort = this.value; _keuanganState.piutangPage = 1; _renderPiutangView()" class="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none">',
    `        <option value="terlama" ${_keuanganState.piutangSort === 'terlama' ? 'selected' : ''}>Terlama</option>`,
    `        <option value="terbaru" ${_keuanganState.piutangSort === 'terbaru' ? 'selected' : ''}>Terbaru</option>`,
    `        <option value="sisa_desc" ${_keuanganState.piutangSort === 'sisa_desc' ? 'selected' : ''}>Sisa Terbesar</option>`,
    '      </select>',
    '      <button type="button" onclick="_kwSelectAllVisiblePiutang()" class="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold whitespace-nowrap">Pilih Semua</button>',
    '    </div>',
    '    <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">',
    '      <div class="inline-flex flex-wrap items-center gap-1 bg-slate-50 p-1 rounded-xl border border-slate-200">',
    '        <button type="button" onclick="_kwShiftPiutangRange(-1)" title="Geser 1 hari mundur" class="px-2 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-bold whitespace-nowrap transition-all">-1 Hari</button>',
    '        <button type="button" onclick="_kwShiftPiutangRange(1)" title="Geser 1 hari maju" class="px-2 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-bold whitespace-nowrap transition-all">+1 Hari</button>',
    `        <input type="date" id="kw-piutang-start" value="${_kwAttr(_keuanganState.piutangDateStart || '')}" onchange="_kwSetPiutangDateRange(this.value, _keuanganState.piutangDateEnd)" title="Dari Tanggal" class="px-2 py-1 bg-white border border-slate-200 rounded-lg text-[11px] font-bold text-slate-700 outline-none focus:ring-2 focus:ring-amber-400">`,
    '        <span class="text-[11px] font-bold text-slate-400 px-0.5">s/d</span>',
    `        <input type="date" id="kw-piutang-end" value="${_kwAttr(_keuanganState.piutangDateEnd || '')}" onchange="_kwSetPiutangDateRange(_keuanganState.piutangDateStart, this.value)" title="Sampai Tanggal" class="px-2 py-1 bg-white border border-slate-200 rounded-lg text-[11px] font-bold text-slate-700 outline-none focus:ring-2 focus:ring-amber-400">`,
    `        <button type="button" onclick="_kwSetPiutangPreset('today')" class="px-2.5 py-1.5 rounded-lg ${(_keuanganState.piutangDateStart === _kwTodayYmd(0) && _keuanganState.piutangDateEnd === _kwTodayYmd(0)) ? 'bg-amber-500 text-white' : 'bg-white hover:bg-amber-50 text-amber-700 border border-amber-200'} text-[11px] font-bold whitespace-nowrap transition-all">Hari Ini</button>`,
    `        <button type="button" onclick="_kwSetPiutangPreset('month')" class="px-2.5 py-1.5 rounded-lg ${(_keuanganState.piutangDateStart === _kwMonthRangeYmd().start && _keuanganState.piutangDateEnd === _kwMonthRangeYmd().end) ? 'bg-amber-500 text-white' : 'bg-white hover:bg-amber-50 text-amber-700 border border-amber-200'} text-[11px] font-bold whitespace-nowrap transition-all">Bulan Ini</button>`,
    `        <button type="button" onclick="_kwSetPiutangPreset('all')" class="px-2.5 py-1.5 rounded-lg ${(!_keuanganState.piutangDateStart && !_keuanganState.piutangDateEnd) ? 'bg-slate-800 text-white' : 'bg-white hover:bg-slate-100 text-slate-600 border border-slate-200'} text-[11px] font-bold whitespace-nowrap transition-all">Semua</button>`,
    '      </div>',
    `      <span class="text-[11px] font-bold text-slate-500">Periode: <b class="text-slate-700">${_kwEsc(_kwFormatRangeLabel(_keuanganState.piutangDateStart, _keuanganState.piutangDateEnd))}</b></span>`,
    '    </div>',
    custChipsHtml ? `    <div class="flex items-center gap-1.5 overflow-x-auto custom-scrollbar pb-0.5">${custChipsHtml}</div>` : '',
    `    <div class="flex justify-between text-[11px] text-slate-500 font-semibold"><span>Menampilkan ${filtered.length} nota</span><span>Subtotal Sisa: <b class="font-mono text-amber-600">${_kwEsc(_kwRp(filteredSisa))}</b></span></div>`,
    '  </div>',
    '',
    rowsHtml,
    _kwBuildPiutangPaginationHtml(filtered.length, piutCurPage, piutTotalPages, piutPageSize, piutStartIdx, piutEndIdx),
    '</div>'
  ].join('\n');

  if (typeof refreshIcons === 'function') refreshIcons(container);
}

function _kwOnPiutangSearch(val) {
  _keuanganState.piutangSearch = String(val || ''); _keuanganState.piutangPage = 1;
  clearTimeout(_keuanganState.piutangSearchTimer);
  _keuanganState.piutangSearchTimer = setTimeout(() => {
    _renderPiutangView();
    const el = document.getElementById('kw-piutang-search');
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }, 180);
}

function _kwSetPiutangSearch(name) {
  _keuanganState.piutangSearch = _keuanganState.piutangSearch.toUpperCase() === String(name).toUpperCase() ? '' : String(name); _keuanganState.piutangPage = 1;
  _renderPiutangView();
}

function _kwSyncPiutangSelectionBar() {
  const selCount = _keuanganState.selectedPiutangIds.size;
  const selTotal = _keuanganState.piutangRows
    .filter((r) => !r.isLunas && _keuanganState.selectedPiutangIds.has(r.id))
    .reduce((s, r) => s + r.sisa, 0);
  const btn = document.getElementById('btn-multi-piutang');
  const lbl = document.getElementById('kw-piutang-multi-lbl');
  const tot = document.getElementById('kw-piutang-sel-total');
  if (btn) btn.disabled = selCount === 0;
  if (lbl) lbl.textContent = `Lunasi Sekaligus (${selCount})`;
  if (tot) tot.textContent = _kwRp(selTotal);
}

function _kwTogglePiutangCheck(chk) {
  const id = chk?.getAttribute('data-id');
  if (!id) return;
  if (chk.checked) _keuanganState.selectedPiutangIds.add(id);
  else _keuanganState.selectedPiutangIds.delete(id);
  const card = chk.closest('.modern-card');
  if (card) card.classList.toggle('ring-2', chk.checked);
  if (card) card.classList.toggle('ring-amber-500', chk.checked);
  if (card) card.classList.toggle('bg-amber-50/30', chk.checked);
  _kwSyncPiutangSelectionBar();
}

function _kwSelectAllVisiblePiutang() {
  const visibleUnpaid = _kwGetFilteredPiutangRows().filter((r) => !r.isLunas);
  if (!visibleUnpaid.length) return;
  const allSelected = visibleUnpaid.every((r) => _keuanganState.selectedPiutangIds.has(r.id));
  visibleUnpaid.forEach((r) => {
    if (allSelected) _keuanganState.selectedPiutangIds.delete(r.id);
    else _keuanganState.selectedPiutangIds.add(r.id);
  });
  _renderPiutangView();
}

function _kwSendWaPiutang(id) {
  const rec = _keuanganState.piutangRows.find((r) => r.id === String(id));
  if (!rec) return;
  const shop = _kwGetShop();
  const shopName = shop?.label_tampil || shop?.nama || 'Kami';
  const tgl = _kwFormatWaktu(rec.waktu).tgl;
  const msg = [
    `Halo Kak *${rec.pelanggan}*,`,
    `Mengingatkan tagihan pesanan *${rec.id_penjualan}* (${tgl}) di *${shopName}*:`,
    `• Total Tagihan: ${_kwRp(rec.total)}`,
    `• Sudah Dibayar: ${_kwRp(rec.dp)}`,
    `• *Sisa Tagihan: ${_kwRp(rec.sisa)}*`,
    '',
    'Terima kasih!'
  ].join('\n');

  const phone = _kwFormatWaPhone(rec.noWa);
  if (phone) {
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
  } else {
    _kwCopyText(msg, 'Nomor WA belum tersimpan. Pesan pengingat disalin ke clipboard!');
  }
}

function _kwGetCustomerPiutangGroups() {
  const groups = new Map();
  (_keuanganState.piutangRows || []).forEach((r) => {
    if (!r || r.isLunas || Number(r.sisa || 0) <= 0) return;
    const name = String(r.pelanggan || r.subjek || 'PELANGGAN').trim() || 'PELANGGAN';
    const key = name.toUpperCase();
    const cur = groups.get(key) || { key, name, totalSisa: 0, items: [] };
    cur.totalSisa += Number(r.sisa || 0);
    cur.items.push(r);
    groups.set(key, cur);
  });
  groups.forEach((g) => {
    g.items.sort((a, b) => new Date(a.waktu || 0).getTime() - new Date(b.waktu || 0).getTime());
  });
  return Array.from(groups.values()).sort((a, b) => b.totalSisa - a.totalSisa);
}

function _kwAllocateCicilanFifo(items, nominal) {
  let remaining = Math.max(0, Number(nominal || 0));
  const allocations = [];
  for (const r of (items || [])) {
    if (remaining <= 0) break;
    const sisa = Math.max(0, Number(r.sisa || 0));
    if (sisa <= 0) continue;
    const bayar = Math.min(sisa, remaining);
    allocations.push({
      id: r.id,
      id_piutang: r.id,
      id_penjualan: r.id_penjualan,
      waktu: r.waktu,
      sisaSebelum: sisa,
      bayar,
      sisaSesudah: Math.max(0, sisa - bayar)
    });
    remaining -= bayar;
  }
  return { allocations, unallocated: remaining };
}

function _kwUpdateCicilPreview() {
  const groups = _kwGetCustomerPiutangGroups();
  const selKey = String(document.getElementById('kw-cicil-cust')?.value || '');
  const grp = groups.find((g) => g.key === selKey) || groups[0] || null;
  const nominal = Math.max(0, _kwUnmask(document.getElementById('kw-cicil-nominal')?.value || 0));

  const infoEl = document.getElementById('kw-cicil-info');
  const prevEl = document.getElementById('kw-cicil-preview');
  if (!grp) {
    if (infoEl) infoEl.textContent = 'Tidak ada pelanggan dengan piutang aktif.';
    if (prevEl) prevEl.innerHTML = '';
    return;
  }

  const plan = _kwAllocateCicilanFifo(grp.items, nominal);
  if (infoEl) {
    infoEl.innerHTML = `Total Piutang Aktif: <strong class="text-amber-700">${_kwRp(grp.totalSisa)}</strong> (${grp.items.length} nota • FIFO terlama dulu)`;
  }
  if (prevEl) {
    if (!nominal) {
      prevEl.innerHTML = '<p class="text-[11px] text-slate-400">Masukkan nominal cicilan untuk melihat alokasi nota otomatis.</p>';
    } else {
      const rowsHtml = plan.allocations.slice(0, 8).map((a) =>
        `<div class="flex items-center justify-between text-[11px] py-1 border-b border-slate-100 last:border-0"><span class="font-mono text-slate-600">${_kwEsc(a.id_penjualan || a.id)}</span><span class="font-mono font-bold text-emerald-700">-${_kwRp(a.bayar)} <span class="text-slate-400 font-normal">(sisa ${_kwRp(a.sisaSesudah)})</span></span></div>`
      ).join('');
      const moreNote = plan.allocations.length > 8
        ? `<p class="text-[10px] text-slate-400 mt-1">+${plan.allocations.length - 8} nota lainnya</p>`
        : '';
      const warnNote = plan.unallocated > 0
        ? `<p class="text-[10px] font-bold text-rose-600 mt-1">Nominal melebihi total piutang (${_kwRp(plan.unallocated)} tidak teralokasi).</p>`
        : '';
      prevEl.innerHTML = rowsHtml + moreNote + warnNote;
    }
  }
}
function _kwMaskInput(val) {
  const digits = String(val == null ? '' : val).replace(/\D+/g, '').replace(/^0+(?=\d)/, '');
  return digits ? digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.') : '';
}
window._kwMaskInput = _kwMaskInput;
window._kwUpdateCicilPreview = _kwUpdateCicilPreview;

function _kwFallbackMethodOptionsHtml() {
  let list = [];
  if (typeof _kwGetPaymentMethods === 'function') {
    try {
      const res = _kwGetPaymentMethods({ includeInactive: false, includeBendahara: true, includeShopee: true });
      if (Array.isArray(res) && res.length) list = res;
    } catch (_) {}
  }
  if (!list.length && typeof getPaymentMethods === 'function') {
    try {
      const res = getPaymentMethods({ includeInactive: false, includeBendahara: true });
      if (Array.isArray(res) && res.length) list = res;
    } catch (_) {}
  }
  if (!list.length) {
    list = Array.isArray(_keuanganState?.paymentMethods) ? _keuanganState.paymentMethods
      : (Array.isArray(window.paymentMethods) ? window.paymentMethods : []);
  }
  if (list.length) {
    return list.map((m) => {
      const val = String(m?.nama_db || m?.kode || m?.nama || m || '').trim();
      const lbl = (typeof _kwGetDisplayMethodLabel === 'function' && val)
        ? _kwGetDisplayMethodLabel(val, false)
        : String(m?.label_tampil || m?.nama || val).trim();
      return `<option value="${_kwAttr(val)}">${_kwEsc(lbl)}</option>`;
    }).filter((opt) => !opt.includes('value=""')).join('');
  }
  return '<option value="CASH">CASH</option><option value="TRANSFER">TRANSFER</option>';
}

function _kwEnsureSingleModalVisible(titleText, bodyHtml, footHtml) {
  let modal = document.getElementById('modal-keuangan-single');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'modal-keuangan-single';
    modal.className = 'fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4';
    modal.innerHTML = [
      '<div class="w-full max-w-lg bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden">',
      '  <div class="flex items-center justify-between px-5 py-3.5 border-b border-slate-100">',
      '    <h3 id="modal-keuangan-single-title" class="text-sm font-black text-slate-800"></h3>',
      '    <button type="button" onclick="_kwCloseModal(\'modal-keuangan-single\')" class="text-slate-400 hover:text-slate-700 font-bold">✕</button>',
      '  </div>',
      '  <div id="modal-keuangan-single-body" class="p-5 max-h-[70vh] overflow-y-auto"></div>',
      '  <div id="modal-keuangan-single-footer" class="px-5 py-3.5 border-t border-slate-100 bg-slate-50 flex gap-2"></div>',
      '</div>'
    ].join('\n');
    document.body.appendChild(modal);
  }

  const titleEl = document.getElementById('modal-keuangan-single-title');
  const bodyEl = document.getElementById('modal-keuangan-single-body');
  const footEl = document.getElementById('modal-keuangan-single-footer');
  if (titleEl) titleEl.textContent = titleText;
  if (bodyEl) bodyEl.innerHTML = bodyHtml;
  if (footEl) footEl.innerHTML = footHtml;

  if (typeof _kwOpenModal === 'function') {
    _kwOpenModal('modal-keuangan-single');
  }
  modal.classList.remove('hidden');
  modal.style.display = 'flex';
}

function showCicilPelangganModal(prefillCustomer = '') {
  try {
    const groups = _kwGetCustomerPiutangGroups();
    if (!groups.length) {
      _kwToast('info', 'Tidak ada piutang pelanggan yang belum lunas.', 3000);
      return;
    }

    let initialKey = '';
    if (prefillCustomer) {
      initialKey = String(prefillCustomer).trim().toUpperCase();
    } else if (_keuanganState.selectedPiutangIds?.size > 0) {
      const firstSel = _keuanganState.piutangRows.find((r) => _keuanganState.selectedPiutangIds.has(r.id));
      if (firstSel) initialKey = String(firstSel.pelanggan || firstSel.subjek || '').trim().toUpperCase();
    } else if (_keuanganState.piutangSearch) {
      const q = String(_keuanganState.piutangSearch).trim().toUpperCase();
      const match = groups.find((g) => g.name.toUpperCase().includes(q));
      if (match) initialKey = match.key;
    }
    if (!groups.some((g) => g.key === initialKey)) initialKey = groups[0].key;

    const optionsHtml = groups.map((g) =>
      `<option value="${_kwAttr(g.key)}" ${g.key === initialKey ? 'selected' : ''}>${_kwEsc(g.name)} (${_kwRp(g.totalSisa)} • ${g.items.length} nota)</option>`
    ).join('');

    const methodOpts = _kwFallbackMethodOptionsHtml();

    const bodyHtml = [
      '<div class="space-y-3">',
      '  <div>',
      '    <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1">Pilih Pelanggan</label>',
      `    <select id="kw-cicil-cust" onchange="_kwUpdateCicilPreview()" class="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none">${optionsHtml}</select>`,
      '  </div>',
      '  <div id="kw-cicil-info" class="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-xs text-slate-700"></div>',
      '  <div>',
      '    <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1">Nominal Cicilan (Rp)</label>',
      '    <input id="kw-cicil-nominal" type="text" inputmode="numeric" oninput="this.value=_kwMaskInput(this.value);_kwUpdateCicilPreview()" placeholder="0" class="w-full px-3 py-2.5 bg-white border border-slate-200 rounded-xl text-sm font-black font-mono outline-none focus:ring-2 focus:ring-indigo-500">',
      '  </div>',
      '  <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">',
      '    <div>',
      '      <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1">Metode Pembayaran</label>',
      `      <select id="kw-cicil-metode" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none">${methodOpts}</select>`,
      '    </div>',
      '    <div>',
      '      <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1">Referensi / Catatan</label>',
      '      <input id="kw-cicil-ref" type="text" placeholder="Opsional..." class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none">',
      '    </div>',
      '  </div>',
      '  <div class="rounded-xl border border-slate-200 bg-slate-50/70 p-3">',
      '    <p class="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1.5">Rencana Alokasi FIFO</p>',
      '    <div id="kw-cicil-preview"></div>',
      '  </div>',
      '</div>'
    ].join('\n');

    const footHtml = [
      '<button type="button" onclick="_kwCloseModal(\'modal-keuangan-single\')" class="px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold">Batal</button>',
      '<button type="button" onclick="eksekusiCicilPelanggan()" class="flex-1 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-lg shadow-indigo-500/20 active:scale-95 transition-all">Simpan Cicilan Pelanggan</button>'
    ].join('\n');

    _kwEnsureSingleModalVisible('Cicil Total Piutang Pelanggan', bodyHtml, footHtml);
    _kwUpdateCicilPreview();
  } catch (err) {
    console.error('[keuangan] showCicilPelangganModal error:', err);
    if (typeof _kwToast === 'function') _kwToast('error', err.message || 'Gagal membuka modal cicil pelanggan.', 4000);
  }
}
window.showCicilPelangganModal = showCicilPelangganModal;
async function eksekusiCicilPelanggan() {
  if (_keuanganState.isSubmitting) return false;
  const groups = _kwGetCustomerPiutangGroups();
  const selKey = String(document.getElementById('kw-cicil-cust')?.value || '');
  const grp = groups.find((g) => g.key === selKey);
  if (!grp) {
    _kwToast('warning', 'Pilih pelanggan yang memiliki piutang aktif.', 3000);
    return false;
  }

  const nominal = Math.max(0, _kwUnmask(document.getElementById('kw-cicil-nominal')?.value || 0));
  if (nominal <= 0) {
    _kwToast('warning', 'Nominal cicilan harus lebih dari 0.', 3000);
    return false;
  }
  if (nominal > grp.totalSisa) {
    _kwToast('warning', `Nominal melebihi total piutang ${grp.name} (${_kwRp(grp.totalSisa)}).`, 3500);
    return false;
  }

  const metodeVal = document.getElementById('kw-cicil-metode')?.value || '';
  const refVal = String(document.getElementById('kw-cicil-ref')?.value || '').trim();
  const payCheck = (typeof _kwValidatePaymentSelection === 'function')
    ? _kwValidatePaymentSelection(metodeVal, refVal)
    : (() => { const d = (typeof getActualCashMethod === 'function') ? getActualCashMethod() : ''; const name = String(metodeVal || (typeof d === 'string' ? d : d?.nama_db) || '').trim(); return { ok: Boolean(name), meta: { nama_db: name }, refValue: refVal, message: 'Pilih metode pembayaran terlebih dahulu.' }; })();
  if (!payCheck.ok) {
    _kwToast('warning', payCheck.message || 'Pilih metode pembayaran.', 3000);
    return false;
  }

  const plan = _kwAllocateCicilanFifo(grp.items, nominal);
  if (!plan.allocations.length) {
    _kwToast('warning', 'Tidak ada nota piutang yang dapat dialokasikan.', 3000);
    return false;
  }

  const kat = _kwGetKategoriSistem();
  const payload = {
    type: kat.bayar_piutang_multi,
    waktu_klien: _kwWaktuKlien(),
    pelanggan: grp.name,
    subjek: grp.name,
    kategori: kat.bayar_piutang,
    metode: payCheck.meta.nama_db,
    referensi: payCheck.refValue || null,
    nominal,
    total: nominal,
    masuk: nominal,
    keterangan: `Cicilan piutang ${grp.name} (${plan.allocations.length} nota FIFO)${payCheck.refValue ? ' • Ref: ' + payCheck.refValue : ''}`,
    items: plan.allocations.map((a) => ({
      id_piutang: a.id_piutang,
      id_penjualan: a.id_penjualan,
      idPiutang: a.id_penjualan || a.id_piutang,
      pelanggan: grp.name,
      namaPelanggan: grp.name,
      nominal: Number(a.bayar),
      bayar: Number(a.bayar)
    }))
  };

  _keuanganState.isSubmitting = true;
  if (typeof showLoading === 'function') showLoading('Menyimpan cicilan piutang pelanggan...');
  try {
    await _kwRunRpc(payload);
    _kwCloseModal('modal-keuangan-single');
    _kwToast('success', `Cicilan ${_kwRp(nominal)} untuk ${grp.name} berhasil dicatat.`, 3500);
    await fetchPiutangList({ showLoading: false });
    if (typeof window.fetchBalances === 'function') {
      window.fetchBalances({ silent: true }).catch(() => {});
    }
    return true;
  } catch (err) {
    console.error('[keuangan] eksekusiCicilPelanggan error:', err);
    _kwToast('error', err.message || 'Gagal menyimpan cicilan piutang.', 4000);
    return false;
  } finally {
    _keuanganState.isSubmitting = false;
    if (typeof hideLoading === 'function') hideLoading();
  }
}
window.eksekusiCicilPelanggan = eksekusiCicilPelanggan;
async function bayarPiutang(piutangOrId) {
  let rec = (piutangOrId && typeof piutangOrId === 'object') ? _kwNormalizePiutangRow(piutangOrId) : null;
  if (!rec) {
    const id = String(piutangOrId || '').trim();
    rec = _keuanganState.piutangRows.find((r) => r.id === id || r.id_penjualan === id) || null;
  }
  if (!rec) {
    _kwToast('error', 'Data piutang tidak ditemukan.');
    return false;
  }
  if (rec.isLunas) {
    _kwToast('info', 'Piutang ini sudah berstatus LUNAS.');
    return false;
  }

  _keuanganState.activeSinglePiutang = rec;
  _ensureKeuanganModalsExist();

  const titleEl = document.getElementById('kw-single-title');
  const bodyEl = document.getElementById('kw-single-body');
  const footEl = document.getElementById('kw-single-footer');
  const halfAmt = Math.ceil(rec.sisa / 2);

  if (titleEl) titleEl.innerHTML = '<i data-lucide="wallet" class="w-4 h-4 text-emerald-600"></i> Pelunasan Piutang Pelanggan';
  if (bodyEl) {
    bodyEl.innerHTML = [
      '<div class="p-3.5 rounded-2xl bg-amber-50/70 border border-amber-200 space-y-1.5 text-xs">',
      `  <div class="flex justify-between gap-2"><span class="text-slate-500">Pelanggan</span><span class="font-black text-slate-800 uppercase">${_kwEsc(rec.pelanggan)}</span></div>`,
      `  <div class="flex justify-between gap-2"><span class="text-slate-500">ID Nota</span><span class="font-mono font-bold text-slate-700">${_kwEsc(rec.id_penjualan)}</span></div>`,
      `  <div class="flex justify-between gap-2"><span class="text-slate-500">Total / DP</span><span class="font-mono text-slate-700">${_kwEsc(_kwRp(rec.total))} / ${_kwEsc(_kwRp(rec.dp))}</span></div>`,
      `  <div class="flex justify-between gap-2 pt-1.5 border-t border-amber-200"><span class="font-bold text-amber-800">Sisa Piutang</span><span class="font-mono font-black text-base text-amber-600">${_kwEsc(_kwRp(rec.sisa))}</span></div>`,
      '</div>',
      '<div class="space-y-1.5">',
      '  <label for="kw-piutang-nominal" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Nominal Diterima (Rp) <span class="text-rose-600">*</span></label>',
      `  <input type="text" inputmode="numeric" id="kw-piutang-nominal" value="${_kwAttr(_kwMask(rec.sisa))}" oninput="_kwMask(this)" class="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-base font-black font-mono text-right outline-none focus:ring-2 focus:ring-emerald-500">`,
      '  <div class="flex flex-wrap gap-1.5">',
      `    <button type="button" onclick="document.getElementById('kw-piutang-nominal').value = _kwMask(${rec.sisa})" class="px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-700 text-[10px] font-black">LUNAS (${_kwEsc(_kwRp(rec.sisa, false))})</button>`,
      `    <button type="button" onclick="document.getElementById('kw-piutang-nominal').value = _kwMask(${halfAmt})" class="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-[10px] font-bold">50% (${_kwEsc(_kwRp(halfAmt, false))})</button>`,
      '  </div>',
      '</div>',
      '<div class="space-y-1.5">',
      '  <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Metode Pembayaran Masuk</label>',
      _kwBuildPaymentCardsHTML({
        name: 'kw-piutang-metode',
        idPrefix: 'kw-piutang-met',
        refWrapperId: 'kw-piutang-ref-wrapper',
        refLabelId: 'kw-piutang-ref-label',
        refInputId: 'kw-piutang-ref-input',
        includeShopee: true
      }),
      '</div>',
      '<div>',
      '  <label for="kw-piutang-ket" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">Catatan (Opsional)</label>',
      '  <input type="text" id="kw-piutang-ket" placeholder="Contoh: pelunasan saat ambil barang" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-emerald-400">',
      '</div>'
    ].join('\n');
  }
  if (footEl) {
    footEl.innerHTML = [
      '<button type="button" onclick="_kwCloseModal(\'modal-keuangan-single\')" class="px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold">Batal</button>',
      '<button type="button" onclick="saveBayarPiutang()" class="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-lg shadow-emerald-500/20 active:scale-95 transition-all">Simpan Pembayaran Piutang</button>'
    ].join('\n');
  }
  _kwOpenModal('modal-keuangan-single');
  return true;
}

async function saveBayarPiutang() {
  if (_keuanganState.isSubmitting) return false;
  const rec = _keuanganState.activeSinglePiutang;
  if (!rec) return false;

  const nominal = Math.max(0, _kwUnmask(document.getElementById('kw-piutang-nominal')?.value || 0));
  if (nominal <= 0) {
    _kwToast('warning', 'Masukkan nominal pembayaran lebih dari Rp 0.');
    return false;
  }
  if (nominal > rec.sisa) {
    _kwToast('warning', `Nominal tidak boleh melebihi sisa piutang (${_kwRp(rec.sisa)}).`);
    return false;
  }

  const payCheck = _kwReadSelectedPayment('kw-piutang-metode', 'kw-piutang-ref-input');
  if (!payCheck.ok) {
    _kwToast('warning', payCheck.error);
    if (payCheck.refInput) payCheck.refInput.focus();
    return false;
  }

  const note = String(document.getElementById('kw-piutang-ket')?.value || '').trim();
  const kat = _kwGetKategoriSistem();
  const shop = _kwGetShop();
  const refPart = payCheck.refValue ? ` [${payCheck.refValue}]` : '';
  const sisaSesudah = Math.max(0, rec.sisa - nominal);

  const payload = {
    type: kat.bayar_piutang,
    waktu_klien: _kwWaktuKlien(),
    id_piutang: rec.id,
    id_penjualan: rec.id_penjualan,
    pelanggan: rec.pelanggan,
    subjek: rec.pelanggan,
    kategori: kat.bayar_piutang,
    metode: payCheck.meta.nama_db,
    referensi: payCheck.refValue || null,
    nominal,
    total: nominal,
    masuk: nominal,
    sisa_sebelum: rec.sisa,
    sisa_sesudah: sisaSesudah,
    keterangan: `BAYAR PIUTANG ${rec.pelanggan} (${rec.id_penjualan})${refPart}${note ? ' - ' + note : ''}`,
    toko_kode: shop?.kode || null,
    toko_nama: shop?.label_tampil || shop?.nama || null
  };

  _keuanganState.isSubmitting = true;
  if (typeof showLoading === 'function') showLoading('Menyimpan pelunasan piutang...');
  try {
    await _kwRunRpc(payload);
    _kwCloseModal('modal-keuangan-single');
    _keuanganState.selectedPiutangIds.delete(rec.id);
    _keuanganState.activeSinglePiutang = null;
    _kwToast('success', sisaSesudah <= 0 ? `Piutang ${rec.pelanggan} LUNAS!` : `Cicilan ${_kwRp(nominal)} dari ${rec.pelanggan} tercatat.`);
    await fetchPiutangList({ showLoading: false });
    return true;
  } catch (err) {
    console.error('[keuangan] saveBayarPiutang error:', err);
    _kwToast('error', err.message, 4000);
    return false;
  } finally {
    _keuanganState.isSubmitting = false;
    if (typeof hideLoading === 'function') hideLoading();
  }
}

function showMultiPiutangModal() {
  const chosen = _keuanganState.piutangRows.filter((r) => !r.isLunas && _keuanganState.selectedPiutangIds.has(r.id));
  if (!chosen.length) {
    _kwToast('warning', 'Centang minimal 1 nota piutang yang akan dilunasi.');
    return false;
  }

  _keuanganState.activeMultiPiutangItems = chosen.map((r) => ({ ...r, bayar: r.sisa }));
  _ensureKeuanganModalsExist();

  const titleEl = document.getElementById('kw-multi-title');
  const bodyEl = document.getElementById('kw-multi-body');
  const footEl = document.getElementById('kw-multi-footer');
  const custNames = Array.from(new Set(chosen.map((r) => r.pelanggan)));

  if (titleEl) {
    titleEl.innerHTML = `<i data-lucide="layers" class="w-4 h-4 text-amber-500"></i> Pelunasan Multi-Piutang (${chosen.length} Nota)`;
  }

  const rowsHtml = _keuanganState.activeMultiPiutangItems.map((it, idx) => [
    '<div class="flex flex-col sm:flex-row sm:items-center gap-2 p-3 rounded-xl bg-slate-50 border border-slate-200">',
    '  <div class="flex-1 min-w-0">',
    `    <p class="text-xs font-black text-slate-800 uppercase truncate">${_kwEsc(it.pelanggan)}</p>`,
    `    <p class="text-[10px] font-mono text-slate-500">${_kwEsc(it.id_penjualan)} • Sisa: ${_kwEsc(_kwRp(it.sisa))}</p>`,
    '  </div>',
    '  <div class="flex items-center gap-2 shrink-0">',
    `    <input type="text" inputmode="numeric" value="${_kwAttr(_kwMask(it.bayar))}" data-mp-idx="${idx}" oninput="_kwMask(this); calcMultiPiutangTotal()" class="kw-mp-input w-32 px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-black font-mono text-right outline-none focus:ring-2 focus:ring-amber-500">`,
    `    <button type="button" onclick="_kwRemoveMultiPiutangItem('${_kwJsArg(it.id)}')" class="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg"><i data-lucide="x" class="w-3.5 h-3.5"></i></button>`,
    '  </div>',
    '</div>'
  ].join('\n')).join('\n');

  if (bodyEl) {
    bodyEl.innerHTML = [
      custNames.length > 1
        ? `<div class="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold">Mencakup ${custNames.length} pelanggan berbeda: ${_kwEsc(custNames.join(', '))}</div>`
        : `<div class="text-xs font-bold text-slate-600">Pelanggan: <span class="text-slate-900 font-black">${_kwEsc(custNames[0])}</span></div>`,
      `<div id="kw-mp-list" class="space-y-2 max-h-64 overflow-y-auto custom-scrollbar pr-0.5">${rowsHtml}</div>`,
      '<div class="p-3.5 rounded-2xl bg-slate-900 text-white flex items-baseline justify-between">',
      '  <div><p class="text-[10px] font-bold uppercase text-slate-300">Total Diterima</p><p id="kw-mp-status" class="text-[10px] text-emerald-300 mt-0.5">-</p></div>',
      '  <span id="kw-mp-total" class="text-2xl font-black font-mono text-amber-300">Rp 0</span>',
      '</div>',
      '<div class="space-y-1.5">',
      '  <label class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Metode Pembayaran Masuk</label>',
      _kwBuildPaymentCardsHTML({
        name: 'kw-mp-metode',
        idPrefix: 'kw-mp-met',
        refWrapperId: 'kw-mp-ref-wrapper',
        refLabelId: 'kw-mp-ref-label',
        refInputId: 'kw-mp-ref-input',
        includeShopee: true
      }),
      '</div>',
      '<div>',
      '  <label for="kw-mp-ket" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">Catatan Tambahan (Opsional)</label>',
      '  <input type="text" id="kw-mp-ket" placeholder="Contoh: transfer pelunasan beberapa nota" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-amber-400">',
      '</div>'
    ].join('\n');
  }
  if (footEl) {
    footEl.innerHTML = [
      '<button type="button" onclick="_kwCopyMultiPiutangRincian()" class="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 text-xs font-bold"><i data-lucide="copy" class="w-3.5 h-3.5"></i><span>Salin Rincian</span></button>',
      '<button type="button" onclick="_kwCloseModal(\'modal-keuangan-multi\')" class="px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold">Batal</button>',
      '<button type="button" onclick="eksekusiMultiPiutang()" class="flex-1 min-w-[160px] py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-lg shadow-emerald-500/20 active:scale-95 transition-all">Eksekusi Multi-Piutang</button>'
    ].join('\n');
  }

  calcMultiPiutangTotal();
  _kwOpenModal('modal-keuangan-multi');
  return true;
}

function calcMultiPiutangTotal() {
  let total = 0;
  let lunasCnt = 0;
  let parsialCnt = 0;
  document.querySelectorAll('.kw-mp-input').forEach((inp) => {
    const idx = parseInt(inp.getAttribute('data-mp-idx') || '-1', 10);
    const item = _keuanganState.activeMultiPiutangItems[idx];
    if (!item) return;
    let val = Math.max(0, _kwUnmask(inp.value));
    if (val > item.sisa) {
      val = item.sisa;
      inp.value = _kwMask(val);
    }
    item.bayar = val;
    total += val;
    if (val >= item.sisa && item.sisa > 0) lunasCnt += 1;
    else if (val > 0) parsialCnt += 1;
  });
  const totEl = document.getElementById('kw-mp-total');
  const stEl = document.getElementById('kw-mp-status');
  if (totEl) totEl.textContent = _kwRp(total);
  if (stEl) stEl.textContent = `${lunasCnt} lunas penuh • ${parsialCnt} cicil sebagian`;
  return total;
}

function _kwRemoveMultiPiutangItem(id) {
  _keuanganState.selectedPiutangIds.delete(String(id));
  if (_keuanganState.selectedPiutangIds.size === 0) {
    _kwCloseModal('modal-keuangan-multi');
    _renderPiutangView();
    return;
  }
  showMultiPiutangModal();
  _kwSyncPiutangSelectionBar();
}

async function _kwCopyMultiPiutangRincian() {
  const items = (_keuanganState.activeMultiPiutangItems || []).filter((it) => Number(it.bayar || 0) > 0);
  if (!items.length) {
    _kwToast('warning', 'Tidak ada rincian piutang untuk disalin.');
    return false;
  }
  const shop = _kwGetShop();
  const total = items.reduce((s, it) => s + Number(it.bayar || 0), 0);
  const lines = [
    `*RINCIAN PELUNASAN PIUTANG${shop?.label_tampil ? ' - ' + shop.label_tampil.toUpperCase() : ''}*`,
    `Tanggal: ${_kwFormatWaktu(new Date().toISOString()).tgl}`,
    ''
  ];
  items.forEach((it, idx) => {
    const tgl = _kwFormatWaktu(it.waktu).tgl;
    const statusTxt = it.bayar >= it.sisa ? 'LUNAS' : `CICIL (Sisa ${_kwRp(it.sisa - it.bayar)})`;
    lines.push(`${idx + 1}. ${it.pelanggan} | ${it.id_penjualan} (${tgl}) : *${_kwRp(it.bayar)}* [${statusTxt}]`);
  });
  lines.push('');
  lines.push(`*TOTAL: ${_kwRp(total)}*`);
  const text = lines.join('\n');
  await _kwCopyText(text, 'Rincian pelunasan piutang disalin!');
  return text;
}

async function eksekusiMultiPiutang() {
  if (_keuanganState.isSubmitting) return false;
  calcMultiPiutangTotal();
  const activeItems = (_keuanganState.activeMultiPiutangItems || []).filter((it) => Number(it.bayar || 0) > 0);
  if (!activeItems.length) {
    _kwToast('warning', 'Minimal 1 nota harus memiliki nominal bayar > Rp 0.');
    return false;
  }

  const payCheck = _kwReadSelectedPayment('kw-mp-metode', 'kw-mp-ref-input');
  if (!payCheck.ok) {
    _kwToast('warning', payCheck.error);
    if (payCheck.refInput) payCheck.refInput.focus();
    return false;
  }

  const note = String(document.getElementById('kw-mp-ket')?.value || '').trim();
  const kat = _kwGetKategoriSistem();
  const shop = _kwGetShop();
  const totalBayar = activeItems.reduce((s, it) => s + Number(it.bayar || 0), 0);
  const custs = Array.from(new Set(activeItems.map((it) => it.pelanggan)));
  const custLabel = custs.length === 1 ? custs[0] : `${custs.length} PELANGGAN`;
  const refPart = payCheck.refValue ? ` [${payCheck.refValue}]` : '';

  const payload = {
    type: kat.bayar_piutang_multi,
    waktu_klien: _kwWaktuKlien(),
    pelanggan: custLabel,
    subjek: custLabel,
    kategori: kat.bayar_piutang,
    metode: payCheck.meta.nama_db,
    referensi: payCheck.refValue || null,
    nominal: totalBayar,
    total: totalBayar,
    masuk: totalBayar,
    keterangan: `BAYAR MULTI PIUTANG (${activeItems.length} nota) ${custLabel}${refPart}${note ? ' - ' + note : ''}`,
    toko_kode: shop?.kode || null,
    toko_nama: shop?.label_tampil || shop?.nama || null,
    items: activeItems.map((it) => ({
      id: it.id,
      id_piutang: it.id,
      id_penjualan: it.id_penjualan,
      idPiutang: it.id_penjualan || it.id,
      pelanggan: it.pelanggan,
      namaPelanggan: it.pelanggan,
      nominal: Number(it.bayar),
      sisa_sebelum: it.sisa,
      sisa_sesudah: Math.max(0, it.sisa - Number(it.bayar))
    }))
  };

  _keuanganState.isSubmitting = true;
  if (typeof showLoading === 'function') showLoading(`Memproses ${activeItems.length} nota piutang...`);
  try {
    await _kwRunRpc(payload);
    _kwCloseModal('modal-keuangan-multi');
    activeItems.forEach((it) => _keuanganState.selectedPiutangIds.delete(it.id));
    _keuanganState.activeMultiPiutangItems = [];
    _kwToast('success', `Pelunasan ${activeItems.length} nota piutang (${_kwRp(totalBayar)}) berhasil!`);
    await fetchPiutangList({ showLoading: false });
    return true;
  } catch (err) {
    console.error('[keuangan] eksekusiMultiPiutang error:', err);
    _kwToast('error', err.message, 4000);
    return false;
  } finally {
    _keuanganState.isSubmitting = false;
    if (typeof hideLoading === 'function') hideLoading();
  }
}

// === [END_PART_7A] ===

// === [START_PART_7B] ===
// ============================================================================
// Bagian 2/2: showTransferForm (dropdown dompet dari metode_pembayaran),
//             eksekusiTransfer / saveTransfer, fetchCancelList,
//             fetchPendingOrders, selesaikanPendingOrder, listener sinkronisasi,
//             dan global exports.
// ============================================================================

let _kwCancelSearch = '';
let _kwCancelSearchTimer = null;
let _kwPendingSearch = '';
let _kwPendingFilter = 'semua'; // 'semua' | 'dp' | 'proses' | 'belum_lunas'
let _kwPendingSearchTimer = null;
let _kwPendingSourceMode = 'piutang'; // 'table' | 'piutang'
let _kwPendingSourceTable = '';
let _kwRecentTransfers = [];
let _kwListenersBound = false;

// ============================================================================
// HELPER PARSING DETAIL & CHUNKED QUERY TERFILTER
// ============================================================================
function _kwParseDetailJson(row) {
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

function _kwExtractDetailItems(row) {
  const detail = _kwParseDetailJson(row);
  if (Array.isArray(detail)) return detail;
  if (Array.isArray(detail.items)) return detail.items;
  if (Array.isArray(detail.barang)) return detail.barang;
  return [];
}

function _kwGetCachedBalanceMap() {
  const candidates = [
    window.lastBalances,
    window.currentBalances,
    window.balancesData,
    typeof balances !== 'undefined' ? balances : null
  ];
  for (const src of candidates) {
    if (src && typeof src === 'object' && !Array.isArray(src)) return src;
  }
  return null;
}

function _kwLookupBalanceValue(methodMeta) {
  if (!methodMeta) return null;
  const map = _kwGetCachedBalanceMap();
  if (!map) return null;
  const keysToTry = [
    methodMeta.saldo_key,
    methodMeta.key_saldo,
    methodMeta.kode,
    methodMeta.nama_db,
    String(methodMeta.nama_db || '').toLowerCase(),
    String(methodMeta.nama_db || '').toUpperCase()
  ].filter(Boolean);

  for (const k of keysToTry) {
    if (Object.prototype.hasOwnProperty.call(map, k) && map[k] !== null && map[k] !== undefined && Number.isFinite(Number(map[k]))) {
      return Number(map[k]);
    }
  }
  const lowerDb = String(methodMeta.nama_db || '').toLowerCase();
  for (const [mk, mv] of Object.entries(map)) {
    if (mk.toLowerCase() === lowerDb && Number.isFinite(Number(mv))) {
      return Number(mv);
    }
  }
  return null;
}

async function _kwFetchTransaksiByKategori(kategoriValue, limitMax = 2000) {
  if (!supabaseClient) {
    throw new Error('Koneksi Supabase tidak tersedia (perangkat sedang offline).');
  }
  const chunkLimit = Math.max(100, Math.min(1000, Number((typeof getSetting === 'function') ? getSetting('ui_config.chunk_fetch_limit', 1000) : 1000) || 1000));
  let collected = [];
  let from = 0;

  while (collected.length < limitMax) {
    const batchEnd = Math.min(from + chunkLimit - 1, limitMax - 1);
    const { data, error } = await supabaseClient
      .from('transaksi')
      .select('*')
      .eq('kategori', kategoriValue)
      .order('waktu', { ascending: false })
      .range(from, batchEnd);

    if (error) {
      throw new Error(error.message || `Gagal memuat transaksi ${kategoriValue}.`);
    }
    if (!Array.isArray(data) || data.length === 0) break;
    collected = collected.concat(data);
    if (data.length < (batchEnd - from + 1)) break;
    from += chunkLimit;
  }
  return collected;
}

// ============================================================================
// TRANSFER ANTAR DOMPET / METODE PEMBAYARAN
// ============================================================================
async function _kwLoadRecentTransfers() {
  if (!supabaseClient) return _kwRecentTransfers;
  try {
    const kat = _kwGetKategoriSistem();
    const { data, error } = await supabaseClient
      .from('transaksi')
      .select('*')
      .eq('kategori', kat.transfer)
      .order('waktu', { ascending: false })
      .limit(20);
    if (!error && Array.isArray(data)) {
      const hiddenKw = _kwGetHiddenKeywords();
      _kwRecentTransfers = data.filter((r) => _kwIsAdmin() || !_kwIsHiddenForNonAdmin(r, hiddenKw));
    }
  } catch (err) {
    console.warn('[keuangan] gagal memuat riwayat transfer terbaru:', err);
  }
  return _kwRecentTransfers;
}

function _kwBuildWalletOptionList(methods, selectedValue) {
  return methods.map((m) => {
    const label = _kwGetDisplayMethodLabel(m.nama_db);
    const bal = _kwLookupBalanceValue(m);
    const balSuffix = bal !== null ? `  (${_kwRp(bal)})` : '';
    const isSel = String(m.nama_db).toLowerCase() === String(selectedValue || '').toLowerCase();
    return `<option value="${_kwAttr(m.nama_db)}" ${isSel ? 'selected' : ''}>${_kwEsc(label + balSuffix)}</option>`;
  }).join('\n');
}

function _kwRenderRecentTransfersBlock() {
  const host = document.getElementById('kw-tf-recent-list');
  if (!host) return;
  if (!_kwRecentTransfers.length) {
    host.innerHTML = '<div class="p-6 text-center text-xs font-medium text-slate-400">Belum ada riwayat transfer dana terbaru.</div>';
    return;
  }

  host.innerHTML = _kwRecentTransfers.map((r) => {
    const w = _kwFormatWaktu(r.waktu);
    const nominal = Math.max(Number(r.keluar || 0), Number(r.masuk || 0));
    const isOut = Number(r.keluar || 0) > 0;
    const metodeLbl = _kwGetDisplayMethodLabel(r.metode);
    return [
      '<div class="flex items-start justify-between gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200/80">',
      '  <div class="min-w-0">',
      `    <p class="text-xs font-bold text-slate-800 leading-snug">${_kwEsc(r.keterangan || r.subjek || 'Transfer Dana')}</p>`,
      `    <p class="text-[10px] font-mono text-slate-400 mt-0.5">${_kwEsc(w.full)} • ${_kwEsc(metodeLbl)}${r.id ? ' • ' + _kwEsc(r.id) : ''}</p>`,
      '  </div>',
      `  <span class="text-xs font-black font-mono shrink-0 ${isOut ? 'text-rose-600' : 'text-emerald-600'}">${isOut ? '-' : '+'}${_kwEsc(_kwRp(nominal, false))}</span>`,
      '</div>'
    ].join('\n');
  }).join('\n');
}

function showTransferForm(targetId = 'menu-container') {
  const container = document.getElementById(targetId || 'menu-container');
  if (!container) return;

  const shop = _kwGetShop();
  const methods = _kwGetPaymentMethods({
    includeBendahara: _kwIsAdmin(),
    includeShopee: true
  });

  if (methods.length < 2) {
    container.innerHTML = [
      '<div id="section-transfer" class="modern-card p-6 sm:p-8 text-center space-y-2">',
      '  <div class="w-12 h-12 rounded-2xl bg-amber-100 text-amber-600 flex items-center justify-center mx-auto"><i data-lucide="arrow-left-right" class="w-6 h-6"></i></div>',
      '  <h2 class="text-base font-black text-slate-800">Transfer Antar Dompet</h2>',
      '  <p class="text-xs text-slate-500 max-w-md mx-auto">Minimal dibutuhkan 2 metode pembayaran aktif pada tabel <code>metode_pembayaran</code> di Supabase untuk melakukan transfer saldo.</p>',
      '</div>'
    ].join('\n');
    if (typeof refreshIcons === 'function') refreshIcons(container);
    return;
  }

  let defaultFrom = String(shop?.default_cash_metode || methods[0].nama_db);
  if (!methods.some((m) => m.nama_db.toLowerCase() === defaultFrom.toLowerCase())) {
    defaultFrom = methods[0].nama_db;
  }
  const secondMethod = methods.find((m) => m.nama_db.toLowerCase() !== defaultFrom.toLowerCase()) || methods[1];
  const defaultTo = secondMethod.nama_db;

  const fromOpts = _kwBuildWalletOptionList(methods, defaultFrom);
  const toOpts = _kwBuildWalletOptionList(methods, defaultTo);

  container.innerHTML = [
    '<div id="section-transfer" class="space-y-4">',
    '  <div class="modern-card p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">',
    '    <div>',
    '      <h2 class="text-base sm:text-lg font-black text-slate-800 flex items-center gap-2"><i data-lucide="arrow-left-right" class="w-5 h-5 text-indigo-600"></i><span>Transfer / Pindah Buku Saldo</span></h2>',
    '      <p class="text-xs text-slate-500 mt-0.5">Pindahkan dana antar kas laci, bank, e-wallet, atau bendahara secara atomik</p>',
    '    </div>',
    '    <button type="button" onclick="_kwLoadRecentTransfers().then(_kwRenderRecentTransfersBlock)" class="p-2 rounded-xl bg-slate-100 hover:bg-indigo-50 text-slate-600 hover:text-indigo-700 border border-slate-200" title="Segarkan Riwayat"><i data-lucide="refresh-cw" class="w-4 h-4"></i></button>',
    '  </div>',
    '',
    '  <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">',
    '    <div class="lg:col-span-7 modern-card p-4 sm:p-5 space-y-4">',
    '      <div class="grid grid-cols-1 sm:grid-cols-11 gap-3 items-end">',
    '        <div class="sm:col-span-5 space-y-1">',
    '          <label for="tf-dari" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Dari Dompet (Sumber)</label>',
    `          <select id="tf-dari" onchange="_kwUpdateTransferPreview()" class="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm font-bold outline-none focus:ring-2 focus:ring-indigo-500">${fromOpts}</select>`,
    '        </div>',
    '        <div class="sm:col-span-1 flex justify-center">',
    '          <button type="button" onclick="_kwSwapTransferWallets()" title="Tukar Dompet" class="p-2.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 active:scale-95 transition-all"><i data-lucide="arrow-left-right" class="w-4 h-4"></i></button>',
    '        </div>',
    '        <div class="sm:col-span-5 space-y-1">',
    '          <label for="tf-ke" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Ke Dompet (Tujuan)</label>',
    `          <select id="tf-ke" onchange="_kwUpdateTransferPreview()" class="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm font-bold outline-none focus:ring-2 focus:ring-emerald-500">${toOpts}</select>`,
    '        </div>',
    '      </div>',
    '',
    '      <div id="tf-same-warning" class="hidden p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold flex items-center gap-2">',
    '        <i data-lucide="alert-circle" class="w-4 h-4 shrink-0"></i>',
    '        <span>Dompet sumber dan tujuan tidak boleh sama.</span>',
    '      </div>',
    '',
    '      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">',
    '        <div class="space-y-1">',
    '          <label for="tf-nominal" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Nominal Transfer (Rp) <span class="text-rose-600">*</span></label>',
    '          <input type="text" inputmode="numeric" id="tf-nominal" oninput="_kwMask(this); _kwUpdateTransferPreview()" placeholder="0" class="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-lg font-black font-mono text-right outline-none focus:ring-2 focus:ring-indigo-500">',
    '        </div>',
    '        <div class="space-y-1">',
    '          <label for="tf-biaya" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Biaya Admin (Opsional)</label>',
    '          <input type="text" inputmode="numeric" id="tf-biaya" oninput="_kwMask(this); _kwUpdateTransferPreview()" placeholder="0" class="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold font-mono text-right outline-none focus:ring-2 focus:ring-amber-400">',
    '        </div>',
    '      </div>',
    '',
    '      <div class="space-y-1">',
    '        <label for="tf-keterangan" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500">Keterangan / Catatan (Opsional)</label>',
    '        <input type="text" id="tf-keterangan" placeholder="Mis. setor kas harian ke bank / tarik tunai" class="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm outline-none focus:ring-2 focus:ring-indigo-500">',
    '      </div>',
    '',
    '      <div class="rounded-2xl bg-slate-900 text-white p-4 space-y-2">',
    '        <div class="flex items-center justify-between text-xs text-slate-300">',
    '          <span id="tf-preview-route" class="font-bold truncate">-</span>',
    '          <span class="px-2 py-0.5 rounded-full bg-white/10 text-[10px] font-bold shrink-0">PREVIEW</span>',
    '        </div>',
    '        <div class="flex items-baseline justify-between gap-2">',
    '          <span class="text-xs font-bold uppercase text-slate-300">Nominal Masuk Tujuan</span>',
    '          <span id="tf-preview-nominal" class="text-2xl font-black font-mono text-indigo-300">Rp 0</span>',
    '        </div>',
    '        <div id="tf-preview-fee-row" class="hidden flex items-center justify-between text-[11px] text-amber-300 pt-1 border-t border-white/10">',
    '          <span>Total Keluar dari Sumber (+ Admin)</span>',
    '          <span id="tf-preview-total-out" class="font-mono font-bold">Rp 0</span>',
    '        </div>',
    '      </div>',
    '',
    '      <button type="button" id="btn-submit-transfer" onclick="eksekusiTransfer()" class="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-black shadow-lg shadow-indigo-500/25 flex items-center justify-center gap-2 active:scale-95 transition-all">',
    '        <i data-lucide="send" class="w-4 h-4"></i>',
    '        <span>Proses Transfer Saldo</span>',
    '      </button>',
    '    </div>',
    '',
    '    <div class="lg:col-span-5 modern-card p-4 sm:p-5 space-y-3">',
    '      <div class="flex items-center justify-between">',
    '        <h3 class="text-xs font-extrabold uppercase tracking-wider text-slate-500">Transfer Terbaru</h3>',
    '        <span class="text-[10px] font-semibold text-slate-400">20 mutasi terakhir</span>',
    '      </div>',
    '      <div id="kw-tf-recent-list" class="space-y-2 max-h-[430px] overflow-y-auto custom-scrollbar pr-0.5">',
    '        <div class="p-6 text-center text-xs text-slate-400">Memuat riwayat transfer...</div>',
    '      </div>',
    '    </div>',
    '  </div>',
    '</div>'
  ].join('\n');

  _kwUpdateTransferPreview();
  if (typeof refreshIcons === 'function') refreshIcons(container);
  _kwLoadRecentTransfers().then(_kwRenderRecentTransfersBlock);
}

function _kwSwapTransferWallets() {
  const fromEl = document.getElementById('tf-dari');
  const toEl = document.getElementById('tf-ke');
  if (!fromEl || !toEl) return;
  const tmp = fromEl.value;
  fromEl.value = toEl.value;
  toEl.value = tmp;
  _kwUpdateTransferPreview();
}

function _kwUpdateTransferPreview() {
  const fromVal = String(document.getElementById('tf-dari')?.value || '').trim();
  const toVal = String(document.getElementById('tf-ke')?.value || '').trim();
  const nominal = Math.max(0, _kwUnmask(document.getElementById('tf-nominal')?.value || 0));
  const biaya = Math.max(0, _kwUnmask(document.getElementById('tf-biaya')?.value || 0));
  const same = Boolean(fromVal && toVal && fromVal.toLowerCase() === toVal.toLowerCase());

  const warnEl = document.getElementById('tf-same-warning');
  const btnEl = document.getElementById('btn-submit-transfer');
  const routeEl = document.getElementById('tf-preview-route');
  const nomEl = document.getElementById('tf-preview-nominal');
  const feeRow = document.getElementById('tf-preview-fee-row');
  const outEl = document.getElementById('tf-preview-total-out');

  if (warnEl) warnEl.classList.toggle('hidden', !same);
  if (btnEl) btnEl.disabled = same;
  if (routeEl) {
    routeEl.textContent = `${_kwGetDisplayMethodLabel(fromVal)}  ->  ${_kwGetDisplayMethodLabel(toVal)}`;
  }
  if (nomEl) nomEl.textContent = _kwRp(nominal);
  if (feeRow && outEl) {
    feeRow.classList.toggle('hidden', biaya <= 0);
    outEl.textContent = _kwRp(nominal + biaya);
  }
}

async function eksekusiTransfer() {
  if (_keuanganState.isSubmitting) return false;

  const fromVal = String(document.getElementById('tf-dari')?.value || '').trim();
  const toVal = String(document.getElementById('tf-ke')?.value || '').trim();
  const nominal = Math.max(0, _kwUnmask(document.getElementById('tf-nominal')?.value || 0));
  const biaya = Math.max(0, _kwUnmask(document.getElementById('tf-biaya')?.value || 0));
  const note = String(document.getElementById('tf-keterangan')?.value || '').trim();

  if (!fromVal || !toVal) {
    _kwToast('warning', 'Pilih dompet sumber dan tujuan.');
    return false;
  }
  if (fromVal.toLowerCase() === toVal.toLowerCase()) {
    _kwToast('warning', 'Dompet sumber dan tujuan tidak boleh sama.');
    return false;
  }
  if (nominal <= 0) {
    _kwToast('warning', 'Nominal transfer harus lebih dari Rp 0.');
    return false;
  }

  const fromLabel = _kwGetDisplayMethodLabel(fromVal);
  const toLabel = _kwGetDisplayMethodLabel(toVal);

  if (window.Swal && typeof window.Swal.fire === 'function') {
    const confirmRes = await window.Swal.fire({
      title: 'Konfirmasi Transfer Saldo?',
      html: [
        '<div class="text-left text-xs space-y-1.5 bg-slate-50 p-3.5 rounded-xl border border-slate-200 mt-2">',
        `  <p>Dari: <b>${_kwEsc(fromLabel)}</b></p>`,
        `  <p>Ke: <b>${_kwEsc(toLabel)}</b></p>`,
        `  <p>Nominal: <b class="text-indigo-700 font-mono">${_kwEsc(_kwRp(nominal))}</b></p>`,
        biaya > 0 ? `  <p>Biaya Admin: <b class="text-amber-700 font-mono">${_kwEsc(_kwRp(biaya))}</b></p>` : '',
        note ? `  <p>Catatan: ${_kwEsc(note)}</p>` : '',
        '</div>'
      ].join('\n'),
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Ya, Transfer Sekarang',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#4f46e5',
      customClass: { popup: 'rounded-3xl' }
    });
    if (!confirmRes.isConfirmed) return false;
  }

  const kat = _kwGetKategoriSistem();
  const shop = _kwGetShop();
  const payload = {
    type: kat.transfer,
    waktu_klien: _kwWaktuKlien(),
    kategori: kat.transfer,
    dari: fromVal,
    ke: toVal,
    metode: fromVal,
    metode_asal: fromVal,
    metode_tujuan: toVal,
    nominal,
    total: nominal,
    biaya_admin: biaya,
    subjek: `${fromLabel} -> ${toLabel}`,
    keterangan: `TRANSFER ${fromLabel} -> ${toLabel}${biaya > 0 ? ' (Admin ' + _kwRp(biaya, false) + ')' : ''}${note ? ' - ' + note : ''}`,
    toko_kode: shop?.kode || null,
    toko_nama: shop?.label_tampil || shop?.nama || null
  };

  _keuanganState.isSubmitting = true;
  if (typeof showLoading === 'function') showLoading('Memproses transfer saldo...');
  try {
    await _kwRunRpc(payload);
    _kwToast('success', `Transfer ${_kwRp(nominal)} dari ${fromLabel} ke ${toLabel} berhasil!`);
    const nomInp = document.getElementById('tf-nominal');
    const feeInp = document.getElementById('tf-biaya');
    const ketInp = document.getElementById('tf-keterangan');
    if (nomInp) nomInp.value = '';
    if (feeInp) feeInp.value = '';
    if (ketInp) ketInp.value = '';
    _kwUpdateTransferPreview();
    await _kwLoadRecentTransfers();
    _kwRenderRecentTransfersBlock();
    return true;
  } catch (err) {
    console.error('[keuangan] eksekusiTransfer error:', err);
    _kwToast('error', err.message, 4000);
    return false;
  } finally {
    _keuanganState.isSubmitting = false;
    if (typeof hideLoading === 'function') hideLoading();
  }
}

// ============================================================================
// DAFTAR TRANSAKSI DIBATALKAN (CANCEL / kategori = DIHAPUS)
// ============================================================================
async function fetchCancelList(options = {}) {
  const shouldRender = options.render !== false;
  const showLoader = options.showLoading !== undefined ? options.showLoading : (shouldRender && !_keuanganState.cancelRows.length);

  if (showLoader && typeof showLoading === 'function') showLoading('Memuat daftar pembatalan...');
  try {
    const kat = _kwGetKategoriSistem();
    const rawRows = await _kwFetchTransaksiByKategori(kat.dihapus, 2000);
    const hiddenKw = _kwGetHiddenKeywords();
    _keuanganState.cancelRows = rawRows.filter((r) => r && (_kwIsAdmin() || !_kwIsHiddenForNonAdmin(r, hiddenKw)));
    window.cancelListGlobal = _keuanganState.cancelRows;
    if (shouldRender) _renderCancelView(options.targetId);
    return _keuanganState.cancelRows;
  } catch (err) {
    console.error('[keuangan] fetchCancelList error:', err);
    if (!options.silent) _kwToast('error', err.message, 4000);
    if (shouldRender) _renderCancelView(options.targetId, err.message);
    return _keuanganState.cancelRows;
  } finally {
    if (showLoader && typeof hideLoading === 'function') hideLoading();
  }
}

function _renderCancelView(targetId = 'menu-container', errorMsg = '') {
  const container = document.getElementById(targetId || 'menu-container');
  if (!container) return;

  const q = String(_kwCancelSearch || '').trim().toLowerCase();
  const filtered = (_keuanganState.cancelRows || []).filter((r) => {
    if (!q) return true;
    const hay = [
      r.id,
      r.subjek,
      r.nama_pelanggan,
      r.metode,
      r.keterangan,
      r.catatan_revisi,
      r.keterangan_selesai
    ].join(' ').toLowerCase();
    return hay.includes(q);
  });

  const totalMasukBatal = filtered.reduce((s, r) => s + Number(r.masuk || 0), 0);
  const totalKeluarBatal = filtered.reduce((s, r) => s + Number(r.keluar || 0), 0);

  const cardsHtml = errorMsg
    ? `<div class="modern-card p-6 text-center text-xs font-semibold text-rose-600">Gagal memuat daftar cancel: ${_kwEsc(errorMsg)}</div>`
    : (filtered.length
        ? `<div class="grid grid-cols-1 lg:grid-cols-2 gap-3">${filtered.map((r) => {
            const w = _kwFormatWaktu(r.waktu);
            const masuk = Number(r.masuk || 0);
            const keluar = Number(r.keluar || 0);
            const subjek = String(r.subjek ?? r.nama_pelanggan ?? '-').trim();
            const metodeLbl = _kwGetDisplayMethodLabel(r.metode);
            return [
              '<div class="modern-card p-4 border-rose-200/70 space-y-2">',
              '  <div class="flex items-start justify-between gap-2">',
              '    <div class="min-w-0">',
              `      <p class="text-sm font-black text-slate-800 uppercase truncate">${_kwEsc(subjek)}</p>`,
              `      <p class="text-[11px] font-mono text-slate-400 mt-0.5">${_kwEsc(r.id || '-')} • ${_kwEsc(w.full)}</p>`,
              '    </div>',
              '    <span class="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-black shrink-0">DIHAPUS</span>',
              '  </div>',
              r.keterangan ? `  <p class="text-[11px] text-slate-600 bg-slate-50 px-2.5 py-2 rounded-lg border border-slate-100 leading-snug">${_kwEsc(r.keterangan)}</p>` : '',
              '  <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">',
              `    <span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-bold">${_kwEsc(metodeLbl)}</span>`,
              '    <div class="flex items-center gap-3">',
              masuk > 0 ? `      <span class="font-mono font-black text-emerald-600 line-through">${_kwEsc(_kwRp(masuk))}</span>` : '',
              keluar > 0 ? `      <span class="font-mono font-black text-rose-600 line-through">-${_kwEsc(_kwRp(keluar))}</span>` : '',
              `      <button type="button" onclick="_kwOpenCancelDetail('${_kwJsArg(r.id)}')" class="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-700 text-white text-[10px] font-bold">Rincian</button>`,
              '    </div>',
              '  </div>',
              '</div>'
            ].join('\n');
          }).join('\n')}</div>`
        : '<div class="modern-card p-10 text-center text-xs font-medium text-slate-400">Tidak ada transaksi yang dibatalkan / dihapus.</div>');

  container.innerHTML = [
    '<div id="section-cancel" class="space-y-4">',
    '  <div class="modern-card p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">',
    '    <div>',
    '      <h2 class="text-base sm:text-lg font-black text-slate-800 flex items-center gap-2"><i data-lucide="ban" class="w-5 h-5 text-rose-600"></i><span>Riwayat Pembatalan (Cancel)</span></h2>',
    '      <p class="text-xs text-slate-500 mt-0.5">Arsip audit transaksi berstatus DIHAPUS beserta detail item sebelumnya</p>',
    '    </div>',
    '    <button type="button" onclick="fetchCancelList({ showLoading: true })" class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-rose-50 text-slate-700 hover:text-rose-700 border border-slate-200 text-xs font-bold"><i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i><span>Segarkan</span></button>',
    '  </div>',
    '',
    '  <div class="grid grid-cols-3 gap-2.5">',
    `    <div class="modern-card p-3.5"><p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Jumlah Cancel</p><p class="text-lg font-black font-mono text-slate-800 mt-0.5">${filtered.length}</p></div>`,
    `    <div class="modern-card p-3.5"><p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Masuk Batal</p><p class="text-base sm:text-lg font-black font-mono text-emerald-600 mt-0.5">${_kwEsc(_kwRp(totalMasukBatal))}</p></div>`,
    `    <div class="modern-card p-3.5"><p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Keluar Batal</p><p class="text-base sm:text-lg font-black font-mono text-rose-600 mt-0.5">${_kwEsc(_kwRp(totalKeluarBatal))}</p></div>`,
    '  </div>',
    '',
    '  <div class="modern-card p-3">',
    '    <div class="relative">',
    '      <i data-lucide="search" class="absolute left-3 top-2.5 w-4 h-4 text-slate-400"></i>',
    `      <input type="text" id="kw-cancel-search" value="${_kwAttr(_kwCancelSearch)}" oninput="_kwOnCancelSearch(this.value)" placeholder="Cari ID transaksi, subjek, metode, atau alasan pembatalan..." class="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm outline-none focus:ring-2 focus:ring-rose-400">`,
    '    </div>',
    '  </div>',
    '',
    cardsHtml,
    '</div>'
  ].join('\n');

  if (typeof refreshIcons === 'function') refreshIcons(container);
}

function _kwOnCancelSearch(val) {
  _kwCancelSearch = String(val || '');
  clearTimeout(_kwCancelSearchTimer);
  _kwCancelSearchTimer = setTimeout(() => {
    _renderCancelView();
    const el = document.getElementById('kw-cancel-search');
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }, 180);
}

function _kwOpenCancelDetail(trxId) {
  const row = (_keuanganState.cancelRows || []).find((r) => String(r.id) === String(trxId));
  if (!row) return;
  if (typeof window.showDetail === 'function') {
    window.showDetail(row);
    return;
  }

  _ensureKeuanganModalsExist();
  const titleEl = document.getElementById('kw-single-title');
  const bodyEl = document.getElementById('kw-single-body');
  const footEl = document.getElementById('kw-single-footer');
  const w = _kwFormatWaktu(row.waktu);
  const items = _kwExtractDetailItems(row);

  const itemsHtml = items.length
    ? items.map((it) => {
        const nama = String(it.nama_barang ?? it.nama ?? '-').trim();
        const qty = Number(it.qty ?? it.jumlah ?? 1);
        const harga = Number(it.harga ?? it.harga_satuan ?? 0);
        const sub = Number(it.subtotal ?? (qty * harga));
        return `<div class="flex justify-between gap-2 py-2 border-b border-dashed border-slate-200 text-xs"><div><p class="font-bold text-slate-800 uppercase">${_kwEsc(nama)}</p><p class="text-[10px] text-slate-500">${qty} x ${_kwEsc(_kwRp(harga))}</p></div><span class="font-mono font-bold text-slate-800 shrink-0">${_kwEsc(_kwRp(sub))}</span></div>`;
      }).join('\n')
    : '<p class="text-xs text-slate-400">Tidak ada rincian item tersimpan pada detail_json.</p>';

  if (titleEl) titleEl.innerHTML = '<i data-lucide="ban" class="w-4 h-4 text-rose-600"></i> Rincian Transaksi Dibatalkan';
  if (bodyEl) {
    bodyEl.innerHTML = [
      '<div class="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-xs space-y-1">',
      `  <div class="flex justify-between gap-2"><span class="text-slate-500">ID</span><span class="font-mono font-bold">${_kwEsc(row.id || '-')}</span></div>`,
      `  <div class="flex justify-between gap-2"><span class="text-slate-500">Waktu</span><span class="font-bold">${_kwEsc(w.full)}</span></div>`,
      `  <div class="flex justify-between gap-2"><span class="text-slate-500">Subjek</span><span class="font-black uppercase">${_kwEsc(row.subjek ?? row.nama_pelanggan ?? '-')}</span></div>`,
      `  <div class="flex justify-between gap-2"><span class="text-slate-500">Metode</span><span class="font-bold">${_kwEsc(_kwGetDisplayMethodLabel(row.metode))}</span></div>`,
      `  <div class="flex justify-between gap-2"><span class="text-slate-500">Nominal Masuk / Keluar</span><span class="font-mono font-bold">${_kwEsc(_kwRp(row.masuk || 0))} / ${_kwEsc(_kwRp(row.keluar || 0))}</span></div>`,
      '</div>',
      row.keterangan ? `<div class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700"><b>Keterangan:</b> ${_kwEsc(row.keterangan)}</div>` : '',
      `<div class="space-y-1"><p class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Rincian Item</p>${itemsHtml}</div>`
    ].join('\n');
  }
  if (footEl) {
    footEl.innerHTML = '<button type="button" onclick="_kwCloseModal(\'modal-keuangan-single\')" class="w-full py-2.5 rounded-xl bg-slate-900 text-white text-xs font-black">Tutup</button>';
  }
  _kwOpenModal('modal-keuangan-single');
}

// ============================================================================
// DAFTAR PESANAN PENDING (TABEL KONFIGURASI / FALLBACK PIUTANG & TRANSAKSI)
// ============================================================================
function _kwNormalizePendingRow(raw, sourceMode = 'piutang') {
  if (!raw || typeof raw !== 'object') return null;
  const detail = _kwParseDetailJson(raw);
  const id = String(raw.id ?? raw.id_penjualan ?? raw.order_id ?? '').trim();
  if (!id) return null;

  const refTrxId = String(raw.id_penjualan ?? raw.trx_id ?? raw.id_transaksi ?? id).trim();
  const pelanggan = String(raw.nama_pelanggan ?? raw.pelanggan ?? raw.subjek ?? 'PELANGGAN').trim().toUpperCase();
  const cust = _kwLookupCustomer(pelanggan);
  const noWa = String(raw.no_wa ?? raw.telepon ?? cust?.no_wa ?? cust?.telepon ?? '').trim();
  const total = Math.max(0, Number(raw.total_tagihan ?? raw.total ?? detail?.total ?? raw.masuk ?? 0));
  const dp = Math.max(0, Number(raw.dp ?? raw.dibayar ?? detail?.dp ?? raw.masuk ?? 0));
  const sisaRaw = raw.sisa !== undefined && raw.sisa !== null ? Number(raw.sisa) : (detail?.sisa !== undefined ? Number(detail.sisa) : Math.max(0, total - dp));
  const sisa = Math.max(0, Number.isFinite(sisaRaw) ? sisaRaw : 0);
  const statusRaw = String(raw.status_order ?? raw.status ?? detail?.status_order ?? (sisa > 0 ? 'BELUM LUNAS' : 'PENDING')).trim().toUpperCase();
  const waktu = raw.waktu ?? raw.tanggal ?? raw.created_at ?? '';
  const deadline = raw.deadline ?? raw.estimasi ?? detail?.deadline ?? detail?.estimasi ?? '';
  const keterangan = String(raw.keterangan ?? raw.catatan ?? detail?.catatan ?? '').trim();
  const jenisOrder = String(raw.jenis_orderan ?? detail?.jenis_orderan ?? '').trim().toUpperCase();

  return {
    raw,
    sourceMode,
    id,
    refTrxId,
    pelanggan,
    isToko: Boolean(cust && cust.is_toko),
    noWa,
    total,
    dp,
    sisa,
    status: statusRaw,
    waktu,
    deadline,
    keterangan,
    jenisOrder
  };
}

async function fetchPendingOrders(options = {}) {
  const shouldRender = options.render !== false;
  const showLoader = options.showLoading !== undefined ? options.showLoading : (shouldRender && !_keuanganState.pendingRows.length);

  if (showLoader && typeof showLoading === 'function') showLoading('Memuat pesanan pending...');
  try {
    const configuredTable = String((typeof getSetting === 'function' ? getSetting('pending_orders_table', '') : '') || '').trim();
    const hiddenKw = _kwGetHiddenKeywords();
    let normalized = [];
    let resolvedViaTable = false;

    // 1. Coba tabel khusus bila diset di app_settings.pending_orders_table
    if (configuredTable && supabaseClient) {
      try {
        const tableRows = await _kwFetchTableChunked(configuredTable, 'waktu', false);
        normalized = tableRows
          .filter((r) => _kwIsAdmin() || !_kwIsHiddenForNonAdmin(r, hiddenKw))
          .map((r) => _kwNormalizePendingRow(r, 'table'))
          .filter((r) => r && !['SELESAI', 'BATAL', 'CANCEL', 'DIHAPUS'].includes(r.status));
        _kwPendingSourceMode = 'table';
        _kwPendingSourceTable = configuredTable;
        resolvedViaTable = true;
      } catch (tblErr) {
        console.warn(`[keuangan] Tabel pending "${configuredTable}" tidak bisa dibaca, beralih ke piutang:`, tblErr.message);
      }
    }

    // 2. Fallback aman: gabungkan piutang belum lunas (sudah termasuk pesanan DP/belum selesai)
    if (!resolvedViaTable) {
      const piutangRaw = await _kwFetchTableChunked('piutang', 'waktu', true);
      normalized = piutangRaw
        .filter((r) => _kwIsAdmin() || !_kwIsHiddenForNonAdmin(r, hiddenKw))
        .map((r) => _kwNormalizePendingRow(r, 'piutang'))
        .filter((r) => r && (r.sisa > 0 || ['PENDING', 'PROSES', 'DRAFT', 'BELUM SELESAI', 'BELUM LUNAS'].includes(r.status)));
      _kwPendingSourceMode = 'piutang';
      _kwPendingSourceTable = 'piutang';
    }

    _keuanganState.pendingRows = normalized;
    window.pendingOrdersGlobal = normalized;
    if (shouldRender) _renderPendingView(options.targetId);
    return normalized;
  } catch (err) {
    console.error('[keuangan] fetchPendingOrders error:', err);
    if (!options.silent) _kwToast('error', err.message, 4000);
    if (shouldRender) _renderPendingView(options.targetId, err.message);
    return _keuanganState.pendingRows;
  } finally {
    if (showLoader && typeof hideLoading === 'function') hideLoading();
  }
}

function _renderPendingView(targetId = 'menu-container', errorMsg = '') {
  const container = document.getElementById(targetId || 'menu-container');
  if (!container) return;

  const q = String(_kwPendingSearch || '').trim().toLowerCase();
  const filtered = (_keuanganState.pendingRows || []).filter((r) => {
    if (_kwPendingFilter === 'dp' && !(r.dp > 0 && r.sisa > 0)) return false;
    if (_kwPendingFilter === 'belum_lunas' && r.sisa <= 0) return false;
    if (_kwPendingFilter === 'proses' && !['PENDING', 'PROSES', 'DRAFT', 'BELUM SELESAI'].includes(r.status)) return false;
    if (q) {
      const hay = `${r.id} ${r.refTrxId} ${r.pelanggan} ${r.status} ${r.jenisOrder} ${r.keterangan}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const totalTagihan = filtered.reduce((s, r) => s + r.total, 0);
  const totalSisa = filtered.reduce((s, r) => s + r.sisa, 0);
  const badgeSource = _kwPendingSourceMode === 'table'
    ? `Sumber: ${_kwPendingSourceTable}`
    : 'Sumber: piutang aktif / DP';

  const cardsHtml = errorMsg
    ? `<div class="modern-card p-6 text-center text-xs font-semibold text-rose-600">Gagal memuat pesanan pending: ${_kwEsc(errorMsg)}</div>`
    : (filtered.length
        ? `<div class="grid grid-cols-1 lg:grid-cols-2 gap-3">${filtered.map((r) => {
            const w = _kwFormatWaktu(r.waktu);
            const age = _kwDaysElapsed(r.waktu);
            const isPaid = r.sisa <= 0;
            const statusColor = isPaid
              ? 'bg-emerald-100 text-emerald-700'
              : (r.dp > 0 ? 'bg-blue-100 text-blue-700' : 'bg-amber-100 text-amber-700');
            return [
              '<div class="modern-card p-4 space-y-2.5">',
              '  <div class="flex items-start justify-between gap-2">',
              '    <div class="min-w-0">',
              `      <p class="text-sm font-black text-slate-800 uppercase truncate">${_kwEsc(r.pelanggan)}${r.isToko ? '<span class="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-[9px] font-black">TOKO</span>' : ''}</p>`,
              `      <p class="text-[11px] font-mono text-slate-400 mt-0.5">${_kwEsc(r.refTrxId)} • ${_kwEsc(w.tgl)}${age > 0 ? ` • ${age} hr` : ''}${r.jenisOrder ? ` • ${_kwEsc(r.jenisOrder)}` : ''}</p>`,
              '    </div>',
              `    <span class="px-2 py-0.5 rounded-full text-[10px] font-black shrink-0 ${statusColor}">${_kwEsc(r.status)}</span>`,
              '  </div>',
              r.keterangan ? `  <p class="text-[11px] text-slate-600 bg-slate-50 px-2.5 py-1.5 rounded-lg border border-slate-100 leading-snug">${_kwEsc(r.keterangan)}</p>` : '',
              r.deadline ? `  <p class="text-[10px] font-bold text-indigo-600 flex items-center gap-1"><i data-lucide="clock" class="w-3 h-3"></i><span>Estimasi / Deadline: ${_kwEsc(r.deadline)}</span></p>` : '',
              '  <div class="grid grid-cols-3 gap-2 pt-0.5 text-[11px]">',
              `    <div><p class="text-[9px] font-bold uppercase text-slate-400">Total</p><p class="font-mono font-bold text-slate-700">${_kwEsc(_kwRp(r.total, false))}</p></div>`,
              `    <div><p class="text-[9px] font-bold uppercase text-slate-400">DP / Masuk</p><p class="font-mono font-bold text-emerald-600">${_kwEsc(_kwRp(r.dp, false))}</p></div>`,
              `    <div class="text-right"><p class="text-[9px] font-bold uppercase text-slate-400">Sisa</p><p class="font-mono font-black ${isPaid ? 'text-emerald-600' : 'text-amber-600'}">${_kwEsc(_kwRp(r.sisa))}</p></div>`,
              '  </div>',
              '  <div class="flex flex-wrap justify-end gap-1.5 pt-1">',
              `    <button type="button" onclick="if (typeof shareNotaJPG === 'function') shareNotaJPG('${_kwJsArg(r.refTrxId)}')" class="p-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200" title="Nota JPG"><i data-lucide="image" class="w-3.5 h-3.5"></i></button>`,
              `    <button type="button" onclick="_kwSendWaPending('${_kwJsArg(r.id)}')" class="p-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200" title="Kabar via WA"><i data-lucide="message-circle" class="w-3.5 h-3.5"></i></button>`,
              !isPaid && r.sourceMode === 'piutang'
                ? `    <button type="button" onclick="bayarPiutang('${_kwJsArg(r.id)}')" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black shadow-sm active:scale-95 transition-all"><i data-lucide="wallet" class="w-3.5 h-3.5"></i><span>Lunasi</span></button>`
                : '',
              r.sourceMode === 'table'
                ? `    <button type="button" onclick="selesaikanPendingOrder('${_kwJsArg(r.id)}')" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-black shadow-sm active:scale-95 transition-all"><i data-lucide="check-circle-2" class="w-3.5 h-3.5"></i><span>Selesai</span></button>`
                : '',
              '  </div>',
              '</div>'
            ].join('\n');
          }).join('\n')}</div>`
        : '<div class="modern-card p-10 text-center text-xs font-medium text-slate-400">Tidak ada pesanan pending saat ini.</div>');

  container.innerHTML = [
    '<div id="section-pending" class="space-y-4">',
    '  <div class="modern-card p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">',
    '    <div>',
    '      <h2 class="text-base sm:text-lg font-black text-slate-800 flex items-center gap-2"><i data-lucide="clock" class="w-5 h-5 text-indigo-600"></i><span>Pesanan Pending &amp; Dalam Proses</span></h2>',
    `      <p class="text-xs text-slate-500 mt-0.5">Pantau antrean pesanan aktif / DP • <span class="font-semibold">${_kwEsc(badgeSource)}</span></p>`,
    '    </div>',
    '    <button type="button" onclick="fetchPendingOrders({ showLoading: true })" class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 border border-slate-200 text-xs font-bold"><i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i><span>Segarkan</span></button>',
    '  </div>',
    '',
    '  <div class="grid grid-cols-3 gap-2.5">',
    `    <div class="modern-card p-3.5"><p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Jumlah Order</p><p class="text-lg font-black font-mono text-slate-800 mt-0.5">${filtered.length}</p></div>`,
    `    <div class="modern-card p-3.5"><p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Nilai Tagihan</p><p class="text-base sm:text-lg font-black font-mono text-indigo-600 mt-0.5">${_kwEsc(_kwRp(totalTagihan))}</p></div>`,
    `    <div class="modern-card p-3.5"><p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Sisa Belum Lunas</p><p class="text-base sm:text-lg font-black font-mono text-amber-600 mt-0.5">${_kwEsc(_kwRp(totalSisa))}</p></div>`,
    '  </div>',
    '',
    '  <div class="modern-card p-3 flex flex-col sm:flex-row gap-2">',
    '    <div class="relative flex-1 min-w-0">',
    '      <i data-lucide="search" class="absolute left-3 top-2.5 w-4 h-4 text-slate-400"></i>',
    `      <input type="text" id="kw-pending-search" value="${_kwAttr(_kwPendingSearch)}" oninput="_kwOnPendingSearch(this.value)" placeholder="Cari nama pelanggan, ID order, atau keterangan..." class="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm outline-none focus:ring-2 focus:ring-indigo-400">`,
    '    </div>',
    '    <select onchange="_kwPendingFilter = this.value; _renderPendingView()" class="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none">',
    `      <option value="semua" ${_kwPendingFilter === 'semua' ? 'selected' : ''}>Semua Status</option>`,
    `      <option value="dp" ${_kwPendingFilter === 'dp' ? 'selected' : ''}>Sudah DP</option>`,
    `      <option value="belum_lunas" ${_kwPendingFilter === 'belum_lunas' ? 'selected' : ''}>Belum Lunas</option>`,
    `      <option value="proses" ${_kwPendingFilter === 'proses' ? 'selected' : ''}>Proses / Pending</option>`,
    '    </select>',
    '  </div>',
    '',
    cardsHtml,
    '</div>'
  ].join('\n');

  if (typeof refreshIcons === 'function') refreshIcons(container);
}

function _kwOnPendingSearch(val) {
  _kwPendingSearch = String(val || '');
  clearTimeout(_kwPendingSearchTimer);
  _kwPendingSearchTimer = setTimeout(() => {
    _renderPendingView();
    const el = document.getElementById('kw-pending-search');
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }, 180);
}

function _kwSendWaPending(id) {
  const rec = (_keuanganState.pendingRows || []).find((r) => r.id === String(id));
  if (!rec) return;
  const shop = _kwGetShop();
  const shopName = shop?.label_tampil || shop?.nama || 'Kami';
  const msg = [
    `Halo Kak *${rec.pelanggan}*,`,
    `Update pesanan *${rec.refTrxId}* di *${shopName}* (Status: *${rec.status}*).`,
    rec.sisa > 0 ? `Sisa pembayaran: *${_kwRp(rec.sisa)}*.` : 'Pembayaran sudah lunas.',
    rec.keterangan ? `Catatan: ${rec.keterangan}` : '',
    '',
    'Terima kasih!'
  ].filter(Boolean).join('\n');

  const phone = _kwFormatWaPhone(rec.noWa);
  if (phone) {
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
  } else {
    _kwCopyText(msg, 'Nomor WA belum tersimpan. Pesan update pesanan disalin!');
  }
}

async function selesaikanPendingOrder(orderId) {
  if (_keuanganState.isSubmitting || !supabaseClient) return false;
  if (_kwPendingSourceMode !== 'table' || !_kwPendingSourceTable) {
    _kwToast('info', 'Untuk sumber piutang, gunakan tombol Lunasi untuk menyelesaikan tagihan.');
    return false;
  }

  if (window.Swal && typeof window.Swal.fire === 'function') {
    const res = await window.Swal.fire({
      title: 'Tandai Order Selesai?',
      text: `Order ${orderId} akan ditandai SELESAI.`,
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Ya, Selesai',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#4f46e5',
      customClass: { popup: 'rounded-3xl' }
    });
    if (!res.isConfirmed) return false;
  }

  _keuanganState.isSubmitting = true;
  if (typeof showLoading === 'function') showLoading('Memperbarui status order...');
  try {
    const { error } = await supabaseClient
      .from(_kwPendingSourceTable)
      .update({ status: 'SELESAI' })
      .eq('id', orderId);
    if (error) throw error;
    _kwToast('success', `Order ${orderId} ditandai selesai!`);
    await fetchPendingOrders({ showLoading: false });
    return true;
  } catch (err) {
    console.error('[keuangan] selesaikanPendingOrder error:', err);
    _kwToast('error', err.message, 3500);
    return false;
  } finally {
    _keuanganState.isSubmitting = false;
    if (typeof hideLoading === 'function') hideLoading();
  }
}

// ============================================================================
// LISTENER SINKRONISASI REALTIME / EVENT GLOBAL
// ============================================================================
function _bindKeuanganListeners() {
  if (_kwListenersBound) return;
  _kwListenersBound = true;

  window.addEventListener('appConfigUpdated', () => {
    if (document.getElementById('section-transfer')) {
      showTransferForm();
    }
  });

  window.addEventListener('transactionSaved', () => {
    if (document.getElementById('section-utang')) {
      fetchUtangList({ showLoading: false, silent: true });
    } else if (document.getElementById('section-piutang')) {
      fetchPiutangList({ showLoading: false, silent: true });
    } else if (document.getElementById('section-cancel')) {
      fetchCancelList({ showLoading: false, silent: true });
    } else if (document.getElementById('section-pending')) {
      fetchPendingOrders({ showLoading: false, silent: true });
    }
  });
}

_bindKeuanganListeners();

// ============================================================================
// GLOBAL EXPORTS
// ============================================================================
window.toggleShopeeInput = toggleShopeeInput;
window.fetchUtangList = fetchUtangList;
window.bayarUtang = bayarUtang;
window.eksekusiPelunasanUtang = eksekusiPelunasanUtang;
window.showMultiUtangModal = showMultiUtangModal;
window.copyMultiUtangRincian = copyMultiUtangRincian;
window.eksekusiMultiUtang = eksekusiMultiUtang;
window.fetchPiutangList = fetchPiutangList;
window.bayarPiutang = bayarPiutang;
window.saveBayarPiutang = saveBayarPiutang;
window.showMultiPiutangModal = showMultiPiutangModal;
window.calcMultiPiutangTotal = calcMultiPiutangTotal;
window.eksekusiMultiPiutang = eksekusiMultiPiutang;
window.showTransferForm = showTransferForm;
window.eksekusiTransfer = eksekusiTransfer;
window.saveTransfer = eksekusiTransfer;
window.fetchCancelList = fetchCancelList;
window.fetchPendingOrders = fetchPendingOrders;
window.selesaikanPendingOrder = selesaikanPendingOrder;

// ============================================================================
// FILTER TANGGAL PIUTANG (GAYA RIWAYAT: -1 HARI / +1 HARI / HARI INI / SEMUA)
// ============================================================================
function _kwTodayYmd(offsetDays = 0) {
  const tzOff = _kwGetTzOffsetMinutes();
  const d = new Date(Date.now() + tzOff * 60000 + Number(offsetDays || 0) * 86400000);
  return d.toISOString().slice(0, 10);
}

function _kwRowYmd(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return '';
  const tzOff = _kwGetTzOffsetMinutes();
  return new Date(d.getTime() + tzOff * 60000).toISOString().slice(0, 10);
}

function _kwFormatYmdLabel(ymd) {
  if (!ymd) return 'Semua Tanggal';
  const today = _kwTodayYmd(0);
  const yesterday = _kwTodayYmd(-1);
  if (ymd === today) return 'Hari Ini';
  if (ymd === yesterday) return 'Kemarin';
  const parts = String(ymd).split('-');
  if (parts.length !== 3) return ymd;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function _kwSetPiutangDate(ymd) {
  _keuanganState.piutangDateFilter = String(ymd || '').trim();
  _renderPiutangView();
}

function _kwShiftPiutangDay(delta) {
  const base = _keuanganState.piutangDateFilter || _kwTodayYmd(0);
  const parts = base.split('-').map(Number);
  if (parts.length !== 3) {
    _keuanganState.piutangDateFilter = _kwTodayYmd(delta);
  } else {
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + Number(delta || 0)));
    _keuanganState.piutangDateFilter = dt.toISOString().slice(0, 10);
  }
  _renderPiutangView();
}


// ============================================================================
// RENTANG TANGGAL & PAGINATION PIUTANG (GAYA RIWAYAT)
// ============================================================================
function _kwMonthRangeYmd() {
  const today = _kwTodayYmd(0);
  const ym = today.slice(0, 7);
  const parts = ym.split('-').map(Number);
  const lastDay = new Date(Date.UTC(parts[0], parts[1], 0)).getUTCDate();
  return {
    start: `${ym}-01`,
    end: `${ym}-${String(lastDay).padStart(2, '0')}`
  };
}

function _kwFormatRangeLabel(startYmd, endYmd) {
  if (!startYmd && !endYmd) return 'Semua Tanggal';
  if (startYmd && endYmd) {
    if (startYmd === endYmd) return _kwFormatYmdLabel(startYmd);
    return `${_kwFormatYmdLabel(startYmd)} – ${_kwFormatYmdLabel(endYmd)}`;
  }
  if (startYmd) return `Mulai ${_kwFormatYmdLabel(startYmd)}`;
  return `s/d ${_kwFormatYmdLabel(endYmd)}`;
}

function _kwAddDaysYmd(ymd, delta) {
  const base = ymd || _kwTodayYmd(0);
  const parts = String(base).split('-').map(Number);
  if (parts.length !== 3) return _kwTodayYmd(delta);
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + Number(delta || 0)));
  return dt.toISOString().slice(0, 10);
}

function _kwSetPiutangDateRange(startYmd, endYmd) {
  let s = String(startYmd || '').trim();
  let e = String(endYmd || '').trim();
  if (s && e && s > e) {
    const tmp = s; s = e; e = tmp;
  }
  _keuanganState.piutangDateStart = s;
  _keuanganState.piutangDateEnd = e;
  _keuanganState.piutangPage = 1;
  _renderPiutangView();
}

function _kwShiftPiutangRange(delta) {
  const s = _keuanganState.piutangDateStart;
  const e = _keuanganState.piutangDateEnd;
  if (!s && !e) {
    const target = _kwTodayYmd(delta);
    _keuanganState.piutangDateStart = target;
    _keuanganState.piutangDateEnd = target;
  } else {
    _keuanganState.piutangDateStart = _kwAddDaysYmd(s || e, delta);
    _keuanganState.piutangDateEnd = _kwAddDaysYmd(e || s, delta);
  }
  _keuanganState.piutangPage = 1;
  _renderPiutangView();
}

function _kwSetPiutangPreset(preset) {
  if (preset === 'today') {
    const t = _kwTodayYmd(0);
    _keuanganState.piutangDateStart = t;
    _keuanganState.piutangDateEnd = t;
  } else if (preset === 'month') {
    const mr = _kwMonthRangeYmd();
    _keuanganState.piutangDateStart = mr.start;
    _keuanganState.piutangDateEnd = mr.end;
  } else {
    _keuanganState.piutangDateStart = '';
    _keuanganState.piutangDateEnd = '';
  }
  _keuanganState.piutangPage = 1;
  _renderPiutangView();
}

function setPiutangPage(page) {
  const p = Math.max(1, Number(page || 1));
  _keuanganState.piutangPage = p;
  _renderPiutangView();
  const el = document.getElementById('section-piutang');
  if (el && typeof el.scrollIntoView === 'function') {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function setPiutangPageSize(size) {
  _keuanganState.piutangPageSize = Math.max(10, Number(size || 30));
  _keuanganState.piutangPage = 1;
  _renderPiutangView();
}

function _kwBuildPiutangPaginationHtml(totalRows, curPage, totalPages, pageSize, startIdx, endIdx) {
  if (totalRows <= 0) return '';
  const startLabel = (startIdx + 1).toLocaleString('id-ID');
  const endLabel = endIdx.toLocaleString('id-ID');
  const totalLabel = totalRows.toLocaleString('id-ID');
  const sizeOpts = [30, 50, 100, 250, 500, 1000]
    .map((n) => `<option value="${n}" ${Number(pageSize) === n ? 'selected' : ''}>${n} / hal</option>`)
    .join('');

  const navButtons = totalPages > 1
    ? [
        `<button type="button" onclick="setPiutangPage(1)" ${curPage <= 1 ? 'disabled' : ''} class="px-2 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold disabled:opacity-40" title="Halaman Pertama">&laquo;</button>`,
        `<button type="button" onclick="setPiutangPage(${curPage - 1})" ${curPage <= 1 ? 'disabled' : ''} class="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold disabled:opacity-40">Sebelumnya</button>`,
        `<div class="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 px-1"><span>Hal</span><input type="number" min="1" max="${totalPages}" value="${curPage}" onchange="setPiutangPage(Number(this.value))" class="w-14 px-1.5 py-1 rounded-lg border border-slate-200 bg-white text-center text-xs font-black text-slate-800 outline-none focus:ring-2 focus:ring-amber-400"><span>/ ${totalPages.toLocaleString('id-ID')}</span></div>`,
        `<button type="button" onclick="setPiutangPage(${curPage + 1})" ${curPage >= totalPages ? 'disabled' : ''} class="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold disabled:opacity-40">Berikutnya</button>`,
        `<button type="button" onclick="setPiutangPage(${totalPages})" ${curPage >= totalPages ? 'disabled' : ''} class="px-2 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold disabled:opacity-40" title="Halaman Terakhir">&raquo;</button>`
      ].join('\n')
    : `<span class="text-xs font-bold text-slate-400">Hal 1 / 1</span>`;

  return [
    '<div class="modern-card p-3 sm:p-4 flex flex-col sm:flex-row items-center justify-between gap-3">',
    `  <span class="text-xs font-semibold text-slate-500">Menampilkan <b class="text-slate-800">${startLabel}–${endLabel}</b> dari <b class="text-slate-800">${totalLabel}</b> nota</span>`,
    `  <div class="flex flex-wrap items-center justify-center gap-1.5">${navButtons}</div>`,
    `  <select onchange="setPiutangPageSize(this.value)" class="px-2.5 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 outline-none">${sizeOpts}</select>`,
    '</div>'
  ].join('\n');
}


/* KASIR_SMART_SEARCH_KEUANGAN_V1 */
(function () {
  if (window.__kwSmartPatchedV1) return;
  window.__kwSmartPatchedV1 = true;

  function _kwTriggerView(kind) {
    if (kind === 'utang' && typeof _renderUtangView === 'function') return _renderUtangView();
    if (kind === 'piutang' && typeof _renderPiutangView === 'function') return _renderPiutangView();
    if (typeof _renderKeuanganMenu === 'function') return _renderKeuanganMenu();
    if (typeof renderKeuangan === 'function') return renderKeuangan();
  }

  window._kwSmartBridge = {
    applySearch: function (kind, term) {
      const val = String(term || '');
      if (kind === 'utang') {
        if (typeof _kwSetUtangSearch === 'function') _kwSetUtangSearch(val);
        else { _keuanganState.utangSearch = val; _kwTriggerView('utang'); }
      } else {
        if (typeof _kwSetPiutangSearch === 'function') _kwSetPiutangSearch(val);
        else { _keuanganState.piutangSearch = val; _kwTriggerView('piutang'); }
      }
      const inp = document.querySelector('#menu-container input[type="search"], #menu-container input[placeholder*="Cari" i]');
      if (inp) inp.value = val;
    },
    resetAll: function (kind) {
      if (kind === 'piutang') {
        _keuanganState.piutangFilterStatus = 'semua';
        _keuanganState.piutangDateStart = '';
        _keuanganState.piutangDateEnd = '';
        if ('piutangPage' in _keuanganState) _keuanganState.piutangPage = 1;
        _kwTriggerView('piutang');
      } else {
        _keuanganState.utangFilterStatus = 'semua';
        if ('utangPage' in _keuanganState) _keuanganState.utangPage = 1;
        _kwTriggerView('utang');
      }
    }
  };

  if (typeof _kwGetFilteredPiutangRows === 'function') {
    const _origPiutang = _kwGetFilteredPiutangRows;
    _kwGetFilteredPiutangRows = function () {
      const res = _origPiutang.apply(this, arguments);
      const q = String((_keuanganState && _keuanganState.piutangSearch) || '').trim();
      if (!q || !window.KasirSmartSearch) {
        if (window.KasirSmartSearch) window.KasirSmartSearch.clearKeuanganBanner('piutang');
        return res;
      }
      if (Array.isArray(res) && res.length > 0) {
        window.KasirSmartSearch.clearKeuanganBanner('piutang');
        return res;
      }
      const smart = window.KasirSmartSearch.smartFilterLocal(_keuanganState.piutangRows || [], q, {
        getFields: function (r) { return [r.id, r.id_penjualan, r.pelanggan, r.keterangan, r.status]; },
        activeFilter: function (r) {
          if (_keuanganState.piutangFilterStatus === 'belum_lunas' && r.isLunas) return false;
          if (_keuanganState.piutangFilterStatus === 'lunas' && !r.isLunas) return false;
          if (_keuanganState.piutangDateStart || _keuanganState.piutangDateEnd) {
            const ymd = typeof _kwRowYmd === 'function' ? _kwRowYmd(r.waktu) : '';
            if (!ymd) return false;
            if (_keuanganState.piutangDateStart && ymd < _keuanganState.piutangDateStart) return false;
            if (_keuanganState.piutangDateEnd && ymd > _keuanganState.piutangDateEnd) return false;
          }
          return true;
        }
      });
      window.KasirSmartSearch.renderKeuanganBanner('piutang', smart, _keuanganState);
      return smart.items || [];
    };
  }

  if (typeof _kwGetFilteredUtangRows === 'function') {
    const _origUtang = _kwGetFilteredUtangRows;
    _kwGetFilteredUtangRows = function () {
      const res = _origUtang.apply(this, arguments);
      const q = String((_keuanganState && _keuanganState.utangSearch) || '').trim();
      if (!q || !window.KasirSmartSearch) {
        if (window.KasirSmartSearch) window.KasirSmartSearch.clearKeuanganBanner('utang');
        return res;
      }
      if (Array.isArray(res) && res.length > 0) {
        window.KasirSmartSearch.clearKeuanganBanner('utang');
        return res;
      }
      const smart = window.KasirSmartSearch.smartFilterLocal(_keuanganState.utangRows || [], q, {
        getFields: function (r) { return [r.id, r.id_pembelian, r.supplier, r.keterangan, r.status]; },
        activeFilter: function (r) {
          if (_keuanganState.utangFilterStatus === 'belum_lunas' && r.isLunas) return false;
          if (_keuanganState.utangFilterStatus === 'lunas' && !r.isLunas) return false;
          return true;
        }
      });
      window.KasirSmartSearch.renderKeuanganBanner('utang', smart, _keuanganState);
      return smart.items || [];
    };
  }
})();
