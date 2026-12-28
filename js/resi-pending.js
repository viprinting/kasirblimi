// ============================================================================
// js/resi-pending.js
// Alur Pending Resi E-Commerce -> Scan QR Code / Kode 2D / No. Pesanan -> Konfirmasi
// Daftar Produk -> Muat ke Form Penjualan -> Kunci via confirm_resi_link.
// Memakai helper global dari config.js, utils.js, pelanggan.js, produk-scanner.js.
// ============================================================================

window._activePendingResi = null;

const _resiState = {
  pendingCount: 0,
  pendingRows: [],
  currentLookup: null,
  editableItems: [],
  scanBusy: false,
  rtChannel: null,
  rtTimer: null,
  modalsMounted: false,
  listenersBound: false,
  recentlyConfirmedIds: new Map(),
  listReqSeq: 0,
  stockDropIdx: null,
  stockDropActivePos: -1,
  stockDropMatches: [],
  stockDropBound: false
};

// ============================================================================
// HELPER UMUM & FORMAT
// ============================================================================
function _resiEsc(v) {
  if (typeof escapeHtml === 'function') return escapeHtml(v);
  return String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function _resiAttr(v) {
  if (typeof escapeAttr === 'function') return escapeAttr(v);
  return _resiEsc(v).replace(/`/g, '&#96;');
}

function _resiRp(n) {
  if (typeof formatRupiah === 'function') return formatRupiah(n);
  return 'Rp ' + Math.round(Number(n || 0)).toLocaleString('id-ID');
}

function _resiUnmask(v) {
  if (typeof unmask === 'function') return unmask(v);
  const digits = String(v ?? '').replace(/[^\d]/g, '');
  return digits ? Number(digits) : 0;
}

function _resiMask(v) {
  if (typeof maskNominal === 'function') return maskNominal(v);
  return Math.round(Number(v || 0)).toLocaleString('id-ID');
}

function _resiToast(type, msg, dur = 3000) {
  if (typeof toast === 'function') toast(type, msg, dur);
  else console.log('[resi-pending:' + type + ']', msg);
}

function _resiIcons(root) {
  if (typeof refreshIcons === 'function') refreshIcons(root);
}

function _normalizeResiCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function _formatResiDateTime(iso) {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch (_) {
    return String(iso);
  }
}

function _getPackedByLabel() {
  if (typeof activeShopConfig !== 'undefined' && activeShopConfig) {
    return String(activeShopConfig.label_tampil || activeShopConfig.nama || activeShopConfig.kode || 'KASIR').trim();
  }
  return String((typeof currentShop !== 'undefined' && currentShop) || 'KASIR').trim();
}

function _findPelangganForResi(resi) {
  if (!resi) return null;
  const list = Array.isArray(dataPelangganGlobal) ? dataPelangganGlobal : [];
  const curResi = _resiState.currentLookup && _resiState.currentLookup.resi;
  const isCurrent = Boolean(
    curResi && (curResi === resi || (resi.id !== null && resi.id !== undefined && String(curResi.id) === String(resi.id)))
  );
  if (isCurrent && (Boolean(_resiState.changingPelanggan) || !_isResiPelangganLinked(resi))) {
    const picked = _getSelectedLinkPelanggan();
    if (picked) return picked;
  }
  if (resi.pelanggan_id !== null && resi.pelanggan_id !== undefined) {
    const byId = list.find((p) => String(p.id) === String(resi.pelanggan_id));
    if (byId) return byId;
  }
  if (resi.pelanggan_nama && typeof getPelangganByName === 'function') {
    const byName = getPelangganByName(resi.pelanggan_nama);
    if (byName) return byName;
  }
  if (resi.pelanggan_nama) {
    return {
      id: resi.pelanggan_id ?? null,
      nama: String(resi.pelanggan_nama).trim().toUpperCase(),
      is_toko: Boolean(resi.pelanggan_is_toko),
      kode_toko: resi.pelanggan_kode_toko || null
    };
  }
  return null;
}

// ============================================================================
// PEMASANGAN MODAL OTOMATIS DI document.body
// ============================================================================
function _ensureResiModalsMounted() {
  if (_resiState.modalsMounted || typeof document === 'undefined' || !document.body) return;

  if (!document.getElementById('modal-resi-confirm')) {
    const wrap = document.createElement('div');
    wrap.id = 'modal-resi-confirm';
    wrap.className = 'fixed inset-0 z-[1050] hidden flex items-center justify-center p-3 sm:p-4';
    wrap.innerHTML = [
      '<div class="absolute inset-0 bg-slate-900/70 backdrop-blur-sm" onclick="closeResiConfirmModal()"></div>',
      '<div class="relative bg-white rounded-2xl w-full max-w-5xl shadow-2xl flex flex-col max-h-[85vh] overflow-hidden animate-in zoom-in-95 duration-200">',
      '  <div class="p-4 border-b bg-slate-50 flex items-start justify-between gap-3 shrink-0">',
      '    <div class="min-w-0">',
      '      <h3 class="text-base font-black text-slate-800 flex items-center gap-2">',
      '        <i data-lucide="package-check" class="w-5 h-5 text-blue-600 shrink-0"></i>',
      '        <span class="truncate">Konfirmasi Produk Resi Pending</span>',
      '      </h3>',
      '      <p id="resi-confirm-subtitle" class="text-xs text-slate-500 mt-0.5 truncate">-</p>',
      '    </div>',
      '    <button type="button" onclick="closeResiConfirmModal()" class="w-8 h-8 rounded-full hover:bg-slate-200 flex items-center justify-center text-slate-500 shrink-0">',
      '      <i data-lucide="x" class="w-5 h-5"></i>',
      '    </button>',
      '  </div>',
      '  <div id="resi-confirm-meta" class="px-4 py-3 bg-blue-50/60 border-b border-blue-100 text-xs shrink-0"></div>',
      '  <div id="resi-confirm-items" class="p-4 overflow-y-auto custom-scrollbar flex-1 min-h-[160px] space-y-3"></div>',
      '  <div class="p-4 border-t bg-slate-50 shrink-0 space-y-3">',
      '    <div class="flex flex-wrap items-center justify-between gap-2">',
      '      <span id="resi-confirm-warning" class="text-[11px] font-bold text-amber-700"></span>',
      '      <div class="text-right ml-auto">',
      '        <span class="text-[10px] font-bold uppercase text-slate-400 block">Estimasi Total</span>',
      '        <span id="resi-confirm-total" class="text-lg font-black font-mono text-blue-600">Rp 0</span>',
      '      </div>',
      '    </div>',
      '    <div class="flex flex-wrap gap-2 justify-end">',
      '      <button type="button" onclick="closeResiConfirmModal()" class="px-4 py-2.5 rounded-xl font-bold text-xs text-slate-600 bg-white border border-slate-200 hover:bg-slate-100">Batal</button>',
      '      <button type="button" id="btn-resi-own-pack" onclick="confirmOwnResiPackOnly()" class="hidden px-4 py-2.5 rounded-xl font-bold text-xs text-sky-700 bg-sky-50 border border-sky-200 hover:bg-sky-100">Tandai Packing Saja</button>',
      '      <button type="button" id="btn-resi-apply-to-form" onclick="applyPendingResiToForm()" class="px-4 py-2.5 rounded-xl font-black text-xs text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:shadow-none disabled:cursor-not-allowed shadow-lg shadow-blue-500/20 flex items-center gap-1.5 transition-all">',
      '        <i data-lucide="arrow-down-to-line" class="w-4 h-4"></i>',
      '        <span>Muat ke Form Penjualan</span>',
      '      </button>',
      '    </div>',
      '  </div>',
      '</div>'
    ].join('\n');
    document.body.appendChild(wrap);
  }

  if (!document.getElementById('modal-resi-pending-list')) {
    const wrap = document.createElement('div');
    wrap.id = 'modal-resi-pending-list';
    wrap.className = 'fixed inset-0 z-[1040] hidden flex items-center justify-center p-3 sm:p-4';
    wrap.innerHTML = [
      '<div class="absolute inset-0 bg-slate-900/65 backdrop-blur-sm" onclick="closePendingResiListModal()"></div>',
      '<div class="relative bg-white rounded-2xl w-full max-w-2xl shadow-2xl flex flex-col max-h-[86vh] overflow-hidden animate-in zoom-in-95 duration-200">',
      '  <div class="p-4 border-b bg-slate-50 flex items-center justify-between gap-2 shrink-0">',
      '    <div>',
      '      <h3 class="text-base font-black text-slate-800 flex items-center gap-2">',
      '        <i data-lucide="inbox" class="w-5 h-5 text-indigo-600"></i>',
      '        <span>Daftar Resi Pending</span>',
      '      </h3>',
      '      <p class="text-[11px] text-slate-500 mt-0.5">Klik resi untuk memeriksa produk &amp; memuat ke penjualan</p>',
      '    </div>',
      '    <div class="flex items-center gap-1.5">',
      '      <button type="button" onclick="refreshResiPendingList({ renderModal: true })" class="p-2 rounded-xl bg-white border border-slate-200 text-slate-600 hover:bg-slate-100" title="Segarkan">',
      '        <i data-lucide="refresh-cw" class="w-4 h-4"></i>',
      '      </button>',
      '      <button type="button" onclick="closePendingResiListModal()" class="w-8 h-8 rounded-full hover:bg-slate-200 flex items-center justify-center text-slate-500">',
      '        <i data-lucide="x" class="w-5 h-5"></i>',
      '      </button>',
      '    </div>',
      '  </div>',
      '  <div class="p-3 border-b bg-white shrink-0">',
      '    <input type="text" id="resi-pending-search" oninput="renderPendingResiListRows(this.value)" placeholder="Cari no. pesanan, no. resi, toko, atau pelanggan..." class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm outline-none focus:ring-2 focus:ring-indigo-500">',
      '  </div>',
      '  <div id="resi-pending-list-body" class="p-3 overflow-y-auto custom-scrollbar flex-1 space-y-2 bg-slate-50/50"></div>',
      '</div>'
    ].join('\n');
    document.body.appendChild(wrap);
  }

  _resiState.modalsMounted = true;
}

// ============================================================================
// BADGE & PANEL SCAN DI FORM PENJUALAN
// ============================================================================
function _updateResiPendingBadges(count) {
  const prev = Number(_resiState.pendingCount || 0);
  const n = Math.max(0, Number(count || 0));
  _resiState.pendingCount = n;
  if (prev !== n) {
    console.info('[resi-pending] badge:', prev, '->', n);
  }
  document.querySelectorAll('#resi-pending-badge, [data-resi-pending-badge]').forEach((el) => {
    el.textContent = n > 99 ? '99+' : String(n);
    el.classList.toggle('hidden', n <= 0);
  });
}

function _clearResiScanInput() {
  const scanInput = document.getElementById('resi-scan-input');
  if (scanInput) scanInput.value = '';
}

function mountResiScanBar() {
  _ensureResiModalsMounted();
  const slot = document.getElementById('resi-scan-bar-slot');
  if (!slot) return;

  const active = window._activePendingResi;
  const isManualActive = Boolean(active && active.is_manual);
  const manualDisplayCode = active
    ? (active.no_pesanan && active.no_resi && active.no_pesanan !== active.no_resi
      ? active.no_pesanan + ' (' + active.no_resi + ')'
      : (active.no_resi || active.no_pesanan || '-'))
    : '-';
  const linkedBanner = active
    ? (isManualActive
      ? [
          '<div class="p-3 rounded-xl bg-amber-50 border border-amber-300 flex flex-wrap items-center justify-between gap-2">',
          '  <div class="min-w-0">',
          '    <p class="text-xs font-black text-amber-900 flex items-center gap-1.5">',
          '      <i data-lucide="scan-line" class="w-4 h-4 shrink-0"></i>',
          '      <span class="truncate">Resi Hasil Scan (Belum di Pending): ' + _resiEsc(manualDisplayCode) + '</span>',
          '    </p>',
          '    <p class="text-[11px] text-amber-800 mt-0.5">' + _resiEsc(active.shop_label || active.platform || 'ECOM') + ' \u2022 Belum di daftar pending; akan dicatat ke keterangan &amp; referensi transaksi.</p>',
          '  </div>',
          '  <button type="button" onclick="clearLinkedPendingResi()" class="px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-[11px] font-bold text-amber-900 hover:bg-amber-100 shrink-0">Lepas Resi</button>',
          '</div>'
        ].join('\n')
      : [
          '<div class="p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex flex-wrap items-center justify-between gap-2">',
          '  <div class="min-w-0">',
          '    <p class="text-xs font-black text-emerald-800 flex items-center gap-1.5">',
          '      <i data-lucide="link-2" class="w-4 h-4 shrink-0"></i>',
          '      <span class="truncate">Resi Terhubung: ' + _resiEsc(active.no_pesanan) + (active.no_resi ? ' (' + _resiEsc(active.no_resi) + ')' : '') + '</span>',
          '    </p>',
          '    <p class="text-[11px] text-emerald-700 mt-0.5">' + _resiEsc(active.shop_label || active.platform || '-') + ' \u2022 Akan dikunci otomatis saat tombol Proses &amp; Simpan ditekan.</p>',
          '  </div>',
          '  <button type="button" onclick="clearLinkedPendingResi()" class="px-3 py-1.5 rounded-lg bg-white border border-emerald-300 text-[11px] font-bold text-emerald-800 hover:bg-emerald-100 shrink-0">Lepas Resi</button>',
          '</div>'
        ].join('\n'))
    : '';

  const badgeCls = _resiState.pendingCount > 0 ? '' : 'hidden';

  slot.innerHTML = [
    '<div class="modern-card p-3.5 sm:p-4 space-y-2.5 border-indigo-100">',
    '  <div class="flex flex-wrap items-center justify-between gap-2">',
    '    <div class="text-[10px] font-extrabold uppercase tracking-wider text-indigo-700 flex items-center gap-1.5">',
    '      <i data-lucide="scan-line" class="w-3.5 h-3.5"></i>',
    '      <span>Scan QR / Barcode / Cek Pending E-Commerce</span>',
    '    </div>',
    '    <div class="flex items-center gap-1.5">',
    '      <button type="button" id="btn-rs-bar-open" onclick="window.openRemoteScannerModal && window.openRemoteScannerModal()" class="px-2.5 py-1 rounded-lg bg-cyan-50 hover:bg-cyan-100 text-cyan-800 border border-cyan-200 text-[11px] font-bold flex items-center gap-1.5 transition-all">',
    '        <span id="rs-bar-dot" class="w-2 h-2 rounded-full bg-slate-300 shrink-0"></span>',
    '        <i data-lucide="smartphone" class="w-3.5 h-3.5"></i>',
    '        <span class="hidden sm:inline">2 Perangkat</span>',
    '      </button>',
    '    <button type="button" onclick="openPendingResiListModal()" class="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[11px] font-bold flex items-center gap-1.5 transition-all">',
    '      <i data-lucide="inbox" class="w-3.5 h-3.5"></i>',
    '      <span>Pending</span>',
    '      <span id="resi-pending-badge" class="' + badgeCls + ' px-1.5 py-0.2 rounded-full bg-indigo-600 text-white text-[10px] font-black leading-tight">' + (_resiState.pendingCount > 99 ? '99+' : _resiState.pendingCount) + '</span>',
    '    </button>',
    '    </div>',
    '  </div>',
    '  <input type="hidden" id="resi-scan-input" value="">',
    '  <div class="pt-2.5 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">',
    '    <div class="flex items-center gap-2.5 min-w-0">',
    '      <div class="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">',
    '        <i data-lucide="qr-code" class="w-4 h-4"></i>',
    '      </div>',
    '      <div class="min-w-0">',
    '        <p class="text-xs font-bold text-slate-700 leading-tight">Siap menerima scan resi</p>',
    '        <p class="text-[11px] text-slate-500 leading-snug mt-0.5">Scan lewat kamera, mode 2 Perangkat (HP), atau upload Foto/PDF.</p>',
    '      </div>',
    '    </div>',
    '    <button type="button" onclick="bukaScannerResi()" title="Scan QR Code / Barcode 1D dengan Kamera" class="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-900 active:scale-[0.98] text-white text-xs font-bold flex items-center justify-center gap-2 shrink-0 shadow-sm cursor-pointer transition-all">',
    '      <i data-lucide="camera" class="w-4 h-4"></i>',
    '      <span>Scan Resi (Kamera)</span>',
    '    </button>',
    '  </div>',
    linkedBanner,
    '</div>'
  ].join('\n');

  _resiIcons(slot);
  if (typeof window.syncRemoteScannerBarUI === 'function') window.syncRemoteScannerBarUI();
  if (typeof window._syncPjOrderRefLock === 'function') window._syncPjOrderRefLock();
}

function bukaScannerResi() {
  if (typeof window.bukaScanner !== 'function') {
    _resiToast('error', 'Modul kamera scanner belum tersedia.');
    return;
  }
  window.bukaScanner((decodedText) => {
    lookupAndPromptResi(decodedText);
  }, 'resi-scan-input');
}

function _stripManualResiNoteTag(text, tag) {
  if (!text || !tag) return String(text || '');
  const escaped = String(tag).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return String(text)
    .replace(new RegExp('\\s*\\|\\s*' + escaped, 'g'), '')
    .replace(new RegExp(escaped + '\\s*\\|\\s*', 'g'), '')
    .replace(new RegExp(escaped, 'g'), '')
    .trim();
}

function clearLinkedPendingResi(options = {}) {
  const prev = window._activePendingResi;
  const had = Boolean(prev);
  window._activePendingResi = null;
  if (had && !options.silent) {
    const fallbackTag = prev.note_tag || (prev.no_pesanan
      ? ('[' + (prev.platform || 'ECOM') + '] Pesanan ' + prev.no_pesanan + (prev.no_resi ? ' | Resi ' + prev.no_resi : ''))
      : '');
    const noteEl = document.getElementById('pj-catatan');
    if (noteEl && fallbackTag) {
      noteEl.value = _stripManualResiNoteTag(noteEl.value, fallbackTag);
      if (typeof window._syncPjCatatanDisplay === 'function') window._syncPjCatatanDisplay(noteEl.value);
    }
    const refEl = document.getElementById('pj-metode-ref-input');
    const prevRefs = [prev.no_pesanan, prev.no_resi]
      .map((v) => String(v || '').trim().toUpperCase())
      .filter(Boolean);
    if (refEl && prevRefs.length && prevRefs.includes(String(refEl.value || '').trim().toUpperCase())) {
      refEl.value = '';
    }
  }
  if (had && !options.silent) {
    _resiToast('info', 'Kaitan resi dilepas dari form penjualan.');
  }
  mountResiScanBar();
}

function applyManualResiToForm(input = {}) {
  const platform = String(input.platform || 'SHOPEE').trim().toUpperCase() || 'ECOM';
  const noResi = _normalizeResiCode(input.no_resi || input.code || '');
  const noPesanan = _normalizeResiCode(input.no_pesanan || '');
  if (!noResi && !noPesanan) {
    _resiToast('warning', 'Nomor resi / nomor pesanan tidak valid.');
    return false;
  }

  if (!document.getElementById('kasir-items-container') && typeof window.changeTab === 'function') {
    window.changeTab('penjualan');
  }

  const prev = window._activePendingResi;
  const noteTag = (noPesanan && noResi && noPesanan !== noResi)
    ? '[' + platform + ' MANUAL] Pesanan ' + noPesanan + ' | Resi ' + noResi
    : (noResi
      ? '[' + platform + ' MANUAL] Resi ' + noResi
      : '[' + platform + ' MANUAL] Pesanan ' + noPesanan);

  const noteEl = document.getElementById('pj-catatan');
  if (noteEl) {
    let curNote = String(noteEl.value || '').trim();
    if (prev && prev.is_manual && prev.note_tag) {
      curNote = _stripManualResiNoteTag(curNote, prev.note_tag);
    }
    const checkCode = noResi || noPesanan;
    if (!curNote) {
      noteEl.value = noteTag;
    } else if (!curNote.toUpperCase().includes(checkCode)) {
      noteEl.value = curNote + ' | ' + noteTag;
    } else {
      noteEl.value = curNote;
    }
    if (typeof window._syncPjCatatanDisplay === 'function') window._syncPjCatatanDisplay(noteEl.value);
  }

  const refEl = document.getElementById('pj-metode-ref-input');
  const newRef = noPesanan || noResi;
  if (refEl) {
    const curRef = String(refEl.value || '').trim();
    const prevRef = (prev && prev.is_manual) ? String(prev.no_pesanan || prev.no_resi || '').trim() : '';
    if (!curRef || (prevRef && curRef.toUpperCase() === prevRef.toUpperCase())) {
      refEl.value = newRef;
    }
  }

  window._activePendingResi = {
    id: null,
    is_manual: true,
    no_pesanan: noPesanan || '',
    no_resi: noResi || '',
    platform: platform,
    shop_label: platform + ' (Non-Pending)',
    account_type: 'MANUAL',
    toko_kode: (typeof activeShopConfig !== 'undefined' && activeShopConfig && activeShopConfig.kode) || null,
    note_tag: noteTag
  };

  _clearResiScanInput();
  mountResiScanBar();

  const labelCode = (noPesanan && noResi && noPesanan !== noResi)
    ? noPesanan + ' / ' + noResi
    : (noResi || noPesanan);
  _resiToast('success', 'Resi hasil scan ' + labelCode + ' dipasang. Lengkapi pelanggan & item lalu simpan.', 4000);
  return true;
}

// ============================================================================
// AMBIL & TAMPILKAN DAFTAR PENDING RESI
// ============================================================================
function _isPendingListModalOpen() {
  const modal = document.getElementById('modal-resi-pending-list');
  return Boolean(modal && !modal.classList.contains('hidden'));
}

function _markPendingResiRemovedLocally(resiId) {
  const idStr = String(resiId ?? '').trim();
  if (!idStr) return;
  _resiState.listReqSeq = (_resiState.listReqSeq || 0) + 1;
  const nowTs = Date.now();
  for (const [k, exp] of _resiState.recentlyConfirmedIds.entries()) {
    if (exp <= nowTs) _resiState.recentlyConfirmedIds.delete(k);
  }
  const alreadyMarked = _resiState.recentlyConfirmedIds.has(idStr);
  _resiState.recentlyConfirmedIds.set(idStr, nowTs + 20000);

  const prevRows = _resiState.pendingRows || [];
  const wasInRows = prevRows.some((r) => String(r.id) === idStr);
  _resiState.pendingRows = prevRows.filter((r) => String(r.id) !== idStr);
  const listTruncated = Number(_resiState.pendingCount || 0) > prevRows.length;
  if (!alreadyMarked && (wasInRows || listTruncated)) {
    _updateResiPendingBadges(Math.max(0, Number(_resiState.pendingCount || 0) - 1));
  }
  if (_isPendingListModalOpen()) {
    renderPendingResiListRows(document.getElementById('resi-pending-search')?.value || '');
  }
}

/* RESI_REOPEN_V1 */
const _RESI_ADMIN_HASH_KEY = 'kasirvip_admin_sha256';

function unmarkPendingResiLocally(resiId) {
  const idStr = String(resiId ?? '').trim();
  if (!idStr || !_resiState || !_resiState.recentlyConfirmedIds) return;
  _resiState.recentlyConfirmedIds.delete(idStr);
}
window.unmarkPendingResiLocally = unmarkPendingResiLocally;

function _resiReadAdminHash() {
  try { return String(sessionStorage.getItem(_RESI_ADMIN_HASH_KEY) || '').trim().toLowerCase(); } catch (_) { return ''; }
}

function _resiSaveAdminHash(hash) {
  try {
    if (hash) sessionStorage.setItem(_RESI_ADMIN_HASH_KEY, String(hash).trim().toLowerCase());
    else sessionStorage.removeItem(_RESI_ADMIN_HASH_KEY);
  } catch (_) {}
}

async function _resiSha256(plainText) {
  if (!window.crypto || !window.crypto.subtle) {
    throw new Error('Browser tidak mendukung SHA-256 (gunakan HTTPS atau localhost).');
  }
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(plainText || '')));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function _resiPromptAdminHash(msg) {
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
    hash = String(await _resiSha256(plain)).trim().toLowerCase();
  } catch (err) {
    _resiToast('error', err.message || 'Gagal memproses hash password.', 4500);
    return null;
  }

  const check = await supabaseClient.rpc('verify_admin_password', { p_password_sha256: hash });
  if (check.error) {
    _resiToast('error', check.error.message || 'Gagal verifikasi admin.', 4500);
    return null;
  }
  if (check.data !== true) {
    _resiToast('error', 'Password administrator salah.', 4000);
    return null;
  }
  _resiSaveAdminHash(hash);
  return hash;
}

async function _resiEnsureAdminHash(msg) {
  const cached = _resiReadAdminHash();
  if (cached) return cached;
  return _resiPromptAdminHash(msg);
}

async function refreshResiPendingList(options = {}) {
  if (!supabaseClient) return _resiState.pendingRows;
  const limit = Number(options.limit || 50);
  const reqSeq = (_resiState.listReqSeq || 0) + 1;
  _resiState.listReqSeq = reqSeq;

  try {
    const { data, error } = await supabaseClient.rpc('list_pending_resi', { p_limit: limit });
    if (reqSeq !== _resiState.listReqSeq) return _resiState.pendingRows;
    if (error) {
      console.warn('[resi-pending] list_pending_resi error:', error.message);
      if (options.showError) {
        _resiToast('error', 'Gagal memuat resi pending: ' + error.message, 4000);
      }
      return _resiState.pendingRows;
    }

    const nowTs = Date.now();
    for (const [k, exp] of _resiState.recentlyConfirmedIds.entries()) {
      if (exp <= nowTs) _resiState.recentlyConfirmedIds.delete(k);
    }

    /* RESI_PENDING_CANCEL_DEFER_V1 */
    const _todayWita = _getTodayWitaYmd();
    const rawItems = Array.isArray(data?.items) ? data.items : [];

    // Cek silang 1x query ke public.transaksi agar resi yang sudah diinput otomatis hilang dari Pending
    const _alreadyInTrxIds = new Set();
    try {
      const orFilters = [];
      for (const r of rawItems) {
        const codes = [
          _normalizeResiCode(r?.no_resi),
          _normalizeResiCode(r?.no_pesanan)
        ].filter((k) => k && k.length >= 6);
        for (const c of new Set(codes)) {
          orFilters.push(`keterangan.ilike.%${c}%`);
        }
      }
      if (orFilters.length > 0) {
        const { data: trxHits, error: trxErr } = await supabaseClient
          .from('transaksi')
          .select('keterangan')
          .or(orFilters.join(','))
          .neq('kategori', 'DIHAPUS')
          .limit(200);
        if (!trxErr && Array.isArray(trxHits)) {
          const activeKets = trxHits
            .map((t) => String(t?.keterangan || '').toUpperCase())
            .filter((k) => !/\[DIHAPUS/i.test(k));
          for (const r of rawItems) {
            const cResi = _normalizeResiCode(r?.no_resi);
            const cOrder = _normalizeResiCode(r?.no_pesanan);
            const foundInTrx = activeKets.some((ket) =>
              (cResi && cResi.length >= 6 && ket.includes(cResi)) ||
              (cOrder && cOrder.length >= 6 && ket.includes(cOrder))
            );
            if (foundInTrx) {
              _alreadyInTrxIds.add(String(r?.id ?? ''));
            }
          }
        }
      }
    } catch (syncErr) {
      console.warn('[resi-pending] cross-check transaksi warning:', syncErr);
    }

    const _isHiddenPending = (r) => {
      const idStr = String(r?.id ?? '');
      if (_resiState.recentlyConfirmedIds.has(idStr)) return true;
      if (_alreadyInTrxIds.has(idStr)) return true;
      if (String(r?.status || '').toUpperCase() === 'CANCELLED') return true;
      const pu = _getResiPostponeUntilLocal(r);
      if (pu && pu > _todayWita) return true;
      return false;
    };
    const hiddenCount = rawItems.filter(_isHiddenPending).length;
    const items = rawItems.filter((r) => !_isHiddenPending(r));
    const rawTotal = Number(data?.total_pending ?? rawItems.length);
    const total = Math.max(0, rawTotal - hiddenCount);

    _resiState.pendingRows = items;
    _updateResiPendingBadges(total);

    if (options.renderModal) {
      renderPendingResiListRows(document.getElementById('resi-pending-search')?.value || '');
    }
    return items;
  } catch (err) {
    console.warn('[resi-pending] refresh exception:', err);
    return _resiState.pendingRows;
  }
}

async function openPendingResiListModal() {
  _ensureResiModalsMounted();
  const modal = document.getElementById('modal-resi-pending-list');
  if (!modal) return;
  modal.classList.remove('hidden');
  modal.style.display = 'flex';
  activeModal = 'modal-resi-pending-list';

  const body = document.getElementById('resi-pending-list-body');
  if (body) {
    body.innerHTML = '<div class="py-10 text-center text-xs font-bold text-slate-400">Memuat daftar resi pending...</div>';
  }
  await refreshResiPendingList({ renderModal: true, showError: true });
  _resiIcons(modal);
}

function closePendingResiListModal() {
  const modal = document.getElementById('modal-resi-pending-list');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.style.display = 'none';
  if (activeModal === 'modal-resi-pending-list') activeModal = null;
}

function renderPendingResiListRows(searchText = '') {
  const body = document.getElementById('resi-pending-list-body');
  if (!body) return;

  const q = String(searchText || '').trim().toLowerCase();
  const rows = (_resiState.pendingRows || []).filter((r) => {
    if (!q) return true;
    return [r.no_pesanan, r.no_resi, r.shop_label, r.platform, r.pelanggan_nama]
      .some((v) => String(v || '').toLowerCase().includes(q));
  });

  if (!rows.length) {
    body.innerHTML = '<div class="py-10 text-center text-xs font-medium text-slate-400 bg-white rounded-xl border border-dashed border-slate-200">Tidak ada resi pending yang cocok.</div>';
    return;
  }

  body.innerHTML = rows.map((r) => {
    const typeBadge = String(r.account_type || '').toUpperCase() === 'OWN'
      ? '<span class="px-1.5 py-0.5 rounded bg-sky-100 text-sky-700 text-[9px] font-black uppercase">OWN</span>'
      : '<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 text-[9px] font-black uppercase">PARTNER</span>';
    const unmapped = Number(r.unmapped_count || 0) > 0
      ? '<span class="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[9px] font-black">' + r.unmapped_count + ' belum dipetakan</span>'
      : '<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 text-[9px] font-bold">Semua terpetakan</span>';
    const lookupKey = r.no_resi || r.no_pesanan || '';

    return [
      '<div class="w-full rounded-xl bg-white border border-slate-200 hover:border-indigo-300 transition-all shadow-sm overflow-hidden">',
      '  <button type="button" onclick="closePendingResiListModal(); lookupAndPromptResi(\'' + _resiAttr(lookupKey) + '\')" class="w-full text-left p-3.5 hover:bg-indigo-50/40 transition-all">',
      '    <div class="flex items-start justify-between gap-2">',
      '      <div class="min-w-0 space-y-1">',
      '        <div class="flex flex-wrap items-center gap-1.5">',
      '          ' + typeBadge,
      '          <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[9px] font-bold uppercase">' + _resiEsc(r.platform || '-') + '</span>',
      '          <span class="text-xs font-black text-slate-800 truncate">' + _resiEsc(r.shop_label || '-') + '</span>',
      '        </div>',
      '        <p class="text-xs font-mono font-bold text-indigo-700">Pesanan: ' + _resiEsc(r.no_pesanan) + (r.no_resi ? ' • Resi: ' + _resiEsc(r.no_resi) : '') + '</p>',
      '        <p class="text-[11px] text-slate-500">' + _resiEsc(r.pelanggan_nama || 'Pelanggan belum ditautkan') + ' • ' + _resiEsc(_formatResiDateTime(r.created_at)) + '</p>',
      '        <div class="flex flex-wrap gap-1.5 pt-0.5">' + unmapped + '</div>',
      '      </div>',
      '      <div class="text-right shrink-0">',
      '        <p class="text-xs font-black font-mono text-slate-800">' + _resiRp(r.est_total || 0) + '</p>',
      '        <p class="text-[10px] text-slate-400 mt-0.5">' + Number(r.item_count || 0) + ' item</p>',
      '      </div>',
      '    </div>',
      '  </button>',
      '  <div class="flex items-center justify-end gap-2 px-3.5 py-2 bg-slate-50 border-t border-slate-100">',
      '    <button type="button" onclick="event.stopPropagation(); deferPendingResiToTomorrow(' + Number(r.id) + ', \'' + _resiAttr(r.no_pesanan || '') + '\')" class="px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-800 text-[10px] font-bold transition-colors">Dikirim Besok</button>',
      '    <button type="button" onclick="event.stopPropagation(); cancelPendingResi(' + Number(r.id) + ', \'' + _resiAttr(r.no_pesanan || '') + '\')" class="px-2.5 py-1 rounded-lg bg-rose-100 hover:bg-rose-200 text-rose-700 text-[10px] font-bold transition-colors">Cancel</button>',
      '  </div>',
      '</div>'
    ].join('\n');
  }).join('\n');
}

function _getTodayWitaYmd(offsetDays = 0) {
  const d = new Date(Date.now() + 8 * 3600000 + Number(offsetDays || 0) * 86400000);
  return d.toISOString().slice(0, 10);
}

function _getResiPostponeMapLocal() {
  try {
    const raw = localStorage.getItem('resi_postpone_until_v1');
    return raw ? JSON.parse(raw) : {};
  } catch (_) {
    return {};
  }
}

function _getResiPostponeUntilLocal(r) {
  const dbVal = String(r?.postpone_until || r?.raw_payload?.postpone_until || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(dbVal)) return dbVal;
  const map = _getResiPostponeMapLocal();
  const localVal = String(map[String(r?.id ?? '')] || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(localVal) ? localVal : '';
}

function _setResiPostponeUntilLocal(resiId, ymd) {
  try {
    const map = _getResiPostponeMapLocal();
    if (ymd) map[String(resiId)] = ymd;
    else delete map[String(resiId)];
    localStorage.setItem('resi_postpone_until_v1', JSON.stringify(map));
  } catch (_) {}
}

async function deferPendingResiToTomorrow(resiId, noPesanan) {
  const tomorrowYmd = _getTodayWitaYmd(1);
  const ok = typeof Swal !== 'undefined'
    ? (await Swal.fire({
        icon: 'question',
        title: 'Tunda Dikirim Besok?',
        html: 'Pesanan <b>' + _resiEsc(noPesanan || ('#' + resiId)) + '</b> akan disembunyikan hari ini dan <b>otomatis muncul kembali</b> besok (' + tomorrowYmd + ').',
        showCancelButton: true,
        confirmButtonText: 'Ya, Dikirim Besok',
        cancelButtonText: 'Batal',
        confirmButtonColor: '#d97706'
      })).isConfirmed
    : window.confirm('Tunda pesanan ' + (noPesanan || resiId) + ' ke besok (' + tomorrowYmd + ')?');
  if (!ok) return;

  _setResiPostponeUntilLocal(resiId, tomorrowYmd);
  if (supabaseClient) {
    try {
      const { data: row } = await supabaseClient.from('resi_import_log').select('raw_payload').eq('id', resiId).maybeSingle();
      const mergedPayload = Object.assign({}, (row && row.raw_payload) || {}, {
        postpone_until: tomorrowYmd,
        postponed_at: new Date().toISOString()
      });
      const { error } = await supabaseClient.from('resi_import_log').update({ raw_payload: mergedPayload }).eq('id', resiId);
      if (error) console.warn('[resi-pending] update postpone_until warning:', error.message);
    } catch (e) {
      console.warn('[resi-pending] defer exception:', e);
    }
  }
  _markPendingResiRemovedLocally(resiId);
  _resiToast('success', 'Resi ditunda. Akan muncul kembali besok (' + tomorrowYmd + ').');
}

async function cancelPendingResi(resiId, noPesanan) {
  const ok = typeof Swal !== 'undefined'
    ? (await Swal.fire({
        icon: 'warning',
        title: 'Batalkan (Cancel) Resi?',
        html: 'Pesanan <b>' + _resiEsc(noPesanan || ('#' + resiId)) + '</b> akan diubah ke status <b>CANCELLED</b> dan tidak lagi ditampilkan di Daftar Resi Pending.',
        showCancelButton: true,
        confirmButtonText: 'Ya, Cancel Resi',
        cancelButtonText: 'Batal',
        confirmButtonColor: '#e11d48'
      })).isConfirmed
    : window.confirm('Cancel pesanan ' + (noPesanan || resiId) + '?');
  if (!ok) return;

  if (supabaseClient) {
    const { data: row } = await supabaseClient.from('resi_import_log').select('raw_payload').eq('id', resiId).maybeSingle();
    const mergedPayload = Object.assign({}, (row && row.raw_payload) || {}, {
      cancelled_at: new Date().toISOString(),
      cancelled_from: 'daftar_resi_pending'
    });
    const { error } = await supabaseClient.from('resi_import_log').update({ status: 'CANCELLED', raw_payload: mergedPayload }).eq('id', resiId);
    if (error) {
      _resiToast('error', 'Gagal membatalkan resi: ' + error.message, 4000);
      return;
    }
  }
  _setResiPostponeUntilLocal(resiId, '');
  _markPendingResiRemovedLocally(resiId);
  _resiToast('success', 'Resi ' + (noPesanan || ('#' + resiId)) + ' berhasil di-cancel.');
}

// ============================================================================
// LOOKUP RESI & MODAL KONFIRMASI PRODUK
// ============================================================================
async function _checkResiAlreadyInTransaksi(resiCode, orderCode = '') {
  if (!supabaseClient) return null;
  const normResi = _normalizeResiCode(resiCode);
  const normOrder = _normalizeResiCode(orderCode);
  const keys = [normResi, normOrder].filter((k) => k && k.length >= 6);
  if (!keys.length) return null;

  for (const key of keys) {
    const { data, error } = await supabaseClient
      .from('transaksi')
      .select('id, kategori, keterangan, waktu')
      .ilike('keterangan', '%' + key + '%')
      .neq('kategori', 'DIHAPUS')
      .order('waktu', { ascending: false })
      .limit(5);
    if (!error && Array.isArray(data)) {
      const hit = data.find((r) => !/\[DIHAPUS/i.test(String(r.keterangan || '')));
      if (hit) return hit;
    }
  }
  return null;
}
async function lookupAndPromptResi(rawCode) {
  const cleanCode = _normalizeResiCode(rawCode);
  if (!cleanCode) {
    _resiToast('warning', 'Masukkan atau scan nomor resi / nomor pesanan.');
    return false;
  }
  if (_resiState.scanBusy) return false;
  if (!supabaseClient) {
    _resiToast('error', 'Perangkat sedang offline.');
    return false;
  }

  _ensureResiModalsMounted();
  _resiState.scanBusy = true;
  let loadingOpen = false;
  const closeLookupLoading = () => {
    if (loadingOpen && typeof hideLoading === 'function') {
      loadingOpen = false;
      hideLoading();
    }
  };
  if (typeof showLoading === 'function') {
    loadingOpen = true;
    showLoading('Mencari data resi...');
  }

  try {
    const { data, error } = await supabaseClient.rpc('lookup_pending_resi', { p_code: cleanCode });
    if (error) {
      throw new Error(error.message || 'Gagal memeriksa resi di database.');
    }

    if (!data || !data.found) {
      // Cek duplikat di transaksi sebelum menawarkan input resi manual
      const dupManual = await _checkResiAlreadyInTransaksi(cleanCode, '');
      closeLookupLoading();
      if (dupManual) {
        _clearResiScanInput();
        if (window.Swal) {
          await window.Swal.fire({
            icon: 'warning',
            title: 'Resi Sudah Pernah Diinput',
            html: [
              '<div class="text-left text-xs space-y-1.5">',
              '  <p><b>Kode:</b> <span class="font-mono font-bold">' + _resiEsc(cleanCode) + '</span></p>',
              '  <p><b>ID Transaksi:</b> <span class="font-mono font-bold">' + _resiEsc(dupManual.id) + '</span></p>',
              '  <p class="text-slate-500">' + _resiEsc(dupManual.keterangan || '') + '</p>',
              '</div>'
            ].join(''),
            confirmButtonColor: '#2563eb'
          });
        }
        _resiToast('warning', 'Resi sudah ada di transaksi ' + dupManual.id + '.');
        return false;
      }

      if (window.Swal) {
        const scanChoice = await window.Swal.fire({
          icon: 'info',
          title: 'Resi Belum Ada di Daftar Pending',
          html: [
            '<div class="text-left space-y-2.5 text-xs">',
            '  <p class="text-slate-600">Kode hasil scan <b class="font-mono text-slate-900">' + _resiEsc(cleanCode) + '</b> belum ditemukan di daftar pending. Pilih platform untuk langsung melampirkan hasil scan ini ke form Penjualan.</p>',
            '  <div class="p-3 rounded-xl bg-amber-50 border border-amber-200 space-y-2">',
            '    <div>',
            '      <label for="swal-manual-resi-platform" class="block text-[10px] font-bold uppercase text-amber-800 mb-1">Platform</label>',
            '      <select id="swal-manual-resi-platform" class="w-full px-2.5 py-2 bg-white border border-amber-300 rounded-lg text-xs font-bold text-slate-800 outline-none">',
            '        <option value="SHOPEE" selected>SHOPEE</option>',
            '        <option value="TIKTOK">TIKTOK</option>',
            '        <option value="TOKOPEDIA">TOKOPEDIA</option>',
            '        <option value="LAZADA">LAZADA</option>',
            '        <option value="ECOM">LAINNYA / ECOM</option>',
            '      </select>',
            '    </div>',
            '    <div class="px-2.5 py-2 bg-amber-100/70 border border-amber-200 rounded-lg flex items-center justify-between gap-2">',
            '      <span class="text-[10px] font-bold uppercase text-amber-800">Kode Hasil Scan</span>',
            '      <span class="text-xs font-mono font-black text-slate-900 break-all">' + _resiEsc(cleanCode) + '</span>',
            '    </div>',
            '  </div>',
            '  <p class="text-[10px] text-slate-500">Kode dikunci dari hasil scan (tanpa input manual resi/no. pesanan). Pelanggan &amp; item dipilih di form Penjualan.</p>',
            '</div>'
          ].join('\n'),
          showCancelButton: true,
          confirmButtonText: 'Lampirkan Hasil Scan',
          cancelButtonText: 'Batal',
          confirmButtonColor: '#2563eb',
          cancelButtonColor: '#64748b',
          focusConfirm: true,
          preConfirm: () => {
            const platformEl = document.getElementById('swal-manual-resi-platform');
            return {
              platform: String(platformEl ? platformEl.value : 'SHOPEE').trim().toUpperCase() || 'ECOM',
              no_resi: cleanCode,
              no_pesanan: ''
            };
          }
        });
        if (!scanChoice.isConfirmed || !scanChoice.value) {
          _clearResiScanInput();
          return false;
        }
        return applyManualResiToForm(scanChoice.value);
      }

      if (typeof window.confirm === 'function' && window.confirm('Resi hasil scan ' + cleanCode + ' belum ada di daftar pending. Tetap lampirkan ke form Penjualan?')) {
        return applyManualResiToForm({ platform: 'SHOPEE', no_resi: cleanCode, no_pesanan: '' });
      }
      _resiToast('warning', 'Resi ' + cleanCode + ' tidak ditemukan di daftar pending.');
      return false;
    }

    let lookupData = data;
    let resi = lookupData.resi || {};
    const dupTrx = await _checkResiAlreadyInTransaksi(resi.no_resi || cleanCode, resi.no_pesanan || '');
    if (dupTrx) {
      closeLookupLoading();
      _clearResiScanInput();
      if (window.Swal && typeof window.Swal.fire === 'function') {
        await window.Swal.fire({
          icon: 'warning',
          title: 'Resi Sudah Pernah Diinput',
          html: [
            '<div class="text-left text-xs space-y-1.5">',
            '  <p><b>No. Resi:</b> ' + _resiEsc(resi.no_resi || cleanCode) + '</p>',
            '  <p><b>ID Transaksi:</b> <span class="font-mono font-bold">' + _resiEsc(dupTrx.id) + '</span></p>',
            '  <p class="text-slate-500">' + _resiEsc(dupTrx.keterangan || '') + '</p>',
            '</div>'
          ].join(''),
          confirmButtonColor: '#2563eb'
        });
      }
      _resiToast('warning', 'Resi sudah ada di transaksi ' + dupTrx.id + '.');
      _clearResiScanInput();
      return false;
    }

    if (resi.status === 'CANCELLED') {
      closeLookupLoading();
      const canReopen = (window.Swal && typeof window.Swal.fire === 'function')
        ? (await window.Swal.fire({
            icon: 'warning',
            title: 'Resi Pernah Dibatalkan (CANCELLED)',
            html: [
              '<div class="text-left text-xs space-y-1.5">',
              '  <p>Pesanan <b>' + _resiEsc(resi.no_pesanan || '-') + '</b>' + (resi.no_resi ? ' (Resi: <span class="font-mono font-bold">' + _resiEsc(resi.no_resi) + '</span>)' : '') + ' sebelumnya berstatus <b>CANCELLED</b>.</p>',
              '  <p class="text-slate-600">Aktifkan ulang resi ini ke antrean <b>PENDING_REVIEW</b>? Data resi, pelanggan, dan mapping item tetap tersimpan (tidak dihapus) agar bisa langsung diverifikasi dan diinput ulang.</p>',
              '</div>'
            ].join(''),
            showCancelButton: true,
            confirmButtonText: 'Aktifkan Ulang (Admin)',
            cancelButtonText: 'Batal',
            confirmButtonColor: '#2563eb',
            cancelButtonColor: '#64748b'
          })).isConfirmed
        : window.confirm('Resi ' + (resi.no_pesanan || cleanCode) + ' berstatus CANCELLED. Aktifkan ulang ke PENDING_REVIEW (data tidak dihapus)?');

      if (!canReopen) {
        _clearResiScanInput();
        return false;
      }

      let adminHash = await _resiEnsureAdminHash('Masukkan password administrator untuk mengaktifkan ulang resi CANCELLED.');
      if (!adminHash) {
        _clearResiScanInput();
        return false;
      }

      let reopenData = null;
      let reopenErr = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (typeof showLoading === 'function') {
          loadingOpen = true;
          showLoading('Mengaktifkan ulang resi...');
        }
        const out = await supabaseClient.rpc('reopen_cancelled_resi', {
          p_admin_sha256: adminHash,
          p_resi_log_id: resi.id,
          p_reason: 'Aktifkan ulang dari scan resi kasir'
        });
        closeLookupLoading();
        if (out.error) {
          reopenErr = out.error;
          break;
        }
        reopenData = out.data || {};
        if (reopenData.ok === false && reopenData.reason === 'UNAUTHORIZED' && attempt === 0) {
          _resiSaveAdminHash('');
          adminHash = await _resiPromptAdminHash('Sesi admin perlu verifikasi ulang. Masukkan password administrator.');
          if (!adminHash) {
            _clearResiScanInput();
            return false;
          }
          continue;
        }
        break;
      }

      if (reopenErr) {
        _resiToast('error', 'Gagal mengaktifkan ulang resi: ' + (reopenErr.message || String(reopenErr)), 5000);
        return false;
      }
      if (!reopenData || reopenData.ok === false) {
        const msg = reopenData?.message || reopenData?.reason || 'Resi tidak dapat diaktifkan ulang.';
        if (window.Swal && typeof window.Swal.fire === 'function') {
          await window.Swal.fire({ icon: 'warning', title: 'Tidak Dapat Diaktifkan Ulang', text: msg, confirmButtonColor: '#2563eb' });
        } else {
          _resiToast('error', msg, 5000);
        }
        _clearResiScanInput();
        return false;
      }

      unmarkPendingResiLocally(resi.id);
      refreshResiPendingList({ renderModal: _isPendingListModalOpen() }).catch(() => {});

      const reloadCode = resi.no_resi || resi.no_pesanan || cleanCode;
      if (typeof showLoading === 'function') {
        loadingOpen = true;
        showLoading('Memuat ulang data resi...');
      }
      const { data: reloaded, error: reloadErr } = await supabaseClient.rpc('lookup_pending_resi', { p_code: reloadCode });
      if (reloadErr || !reloaded || !reloaded.found || !reloaded.is_pending) {
        closeLookupLoading();
        _resiToast('warning', 'Resi sudah diaktifkan ke PENDING_REVIEW. Silakan buka Daftar Pending atau scan ulang.', 4500);
        _clearResiScanInput();
        return false;
      }

      lookupData = reloaded;
      resi = lookupData.resi || {};
      _resiToast('success', 'Resi diaktifkan kembali ke PENDING_REVIEW. Memuat mapping item...', 3500);
    }

    if (!lookupData.is_pending || ['SAVED', 'PARTIAL_RETURN', 'RETURNED'].includes(String(resi.status || '').toUpperCase()) || resi.transaksi_id) {
      closeLookupLoading();
      _clearResiScanInput();
      if (window.Swal && typeof window.Swal.fire === 'function') {
        await window.Swal.fire({
          icon: 'warning',
          title: 'Resi Sudah Pernah Diinput',
          html: [
            '<div class="text-left text-xs space-y-1 bg-amber-50 p-3 rounded-xl border border-amber-200">',
            '  <p><b>Pesanan:</b> ' + _resiEsc(resi.no_pesanan) + '</p>',
            '  <p><b>No. Resi:</b> ' + _resiEsc(resi.no_resi || '-') + '</p>',
            '  <p><b>ID Transaksi:</b> <span class="font-mono font-bold">' + _resiEsc(resi.transaksi_id || '(Packing tanpa transaksi)') + '</span></p>',
            '  <p><b>Petugas:</b> ' + _resiEsc(resi.packed_by || '-') + '</p>',
            '  <p><b>Waktu:</b> ' + _resiEsc(_formatResiDateTime(resi.packed_at)) + '</p>',
            '</div>'
          ].join('\n'),
          confirmButtonColor: '#f59e0b'
        });
      } else {
        _resiToast('warning', 'Resi sudah pernah disimpan (' + (resi.transaksi_id || resi.status || 'SAVED') + ').');
      }
      _clearResiScanInput();
      return false;
    }

    // Pastikan cache master stok & pelanggan siap sebelum modal dibuka
    if (!Array.isArray(productMaster) || !productMaster.length) {
      if (typeof fetchMasterStock === 'function') await fetchMasterStock({ silent: true });
    }
    if (!Array.isArray(dataPelangganGlobal) || !dataPelangganGlobal.length) {
      if (typeof fetchPelanggan === 'function') await fetchPelanggan({ silent: true });
    }

    _openResiConfirmModal(lookupData);
    return true;
  } catch (err) {
    console.error('[resi-pending] lookup error:', err);
    _resiToast('error', err.message || 'Gagal mencari resi.', 4000);
    return false;
  } finally {
    _resiState.scanBusy = false;
    closeLookupLoading();
  }
}

function _isResiPelangganLinked(resi) {
  if (!resi) return false;
  const hasAcc =
    resi.partner_account_id !== null &&
    resi.partner_account_id !== undefined &&
    String(resi.partner_account_id).trim() !== '' &&
    Number(resi.partner_account_id) > 0;
  const hasPel =
    resi.pelanggan_id !== null &&
    resi.pelanggan_id !== undefined &&
    String(resi.pelanggan_id).trim() !== '';
  return hasAcc && hasPel;
}

function _getSelectedLinkPelanggan() {
  const list = Array.isArray(dataPelangganGlobal) ? dataPelangganGlobal : [];
  if (_resiState.selectedLinkPelangganId) {
    const byId = list.find((p) => p && String(p.id) === String(_resiState.selectedLinkPelangganId));
    if (byId && byId.id) return byId;
  }
  const inp = document.getElementById('resi-link-pelanggan-input');
  const typed = String(inp ? inp.value : (_resiState.selectedLinkPelangganName || '')).trim().toUpperCase();
  if (!typed) return null;
  return list.find((p) => p && p.id && String(p.nama || '').trim().toUpperCase() === typed) || null;
}

function _getResiLinkStatus(resi) {
  if (!resi) {
    return {
      isLinked: false,
      selectedPel: null,
      typedVal: '',
      changing: false,
      isSwitching: false,
      isInvalidSwitch: false,
      readyAutoLink: false,
      canApply: false
    };
  }
  const isLinked = _isResiPelangganLinked(resi);
  const selectedPel = _getSelectedLinkPelanggan();
  const inp = document.getElementById('resi-link-pelanggan-input');
  const typedVal = String(inp ? inp.value : (_resiState.selectedLinkPelangganName || '')).trim();
  const changing = isLinked && Boolean(_resiState.changingPelanggan);
  const isSwitching = Boolean(changing && selectedPel && String(selectedPel.id) !== String(resi.pelanggan_id));
  const isInvalidSwitch = Boolean(changing && typedVal !== '' && !selectedPel);
  const readyAutoLink = Boolean(!isLinked && selectedPel);
  return {
    isLinked,
    selectedPel,
    typedVal,
    changing,
    isSwitching,
    isInvalidSwitch,
    readyAutoLink,
    canApply: Boolean((isLinked && !isInvalidSwitch) || readyAutoLink)
  };
}

function _resolveHargaUntukResiItem(stockObj, pelObj) {
  if (!stockObj) return { price: 0, isTokoPrice: false, normalPrice: 0 };
  const hasGetHarga = typeof getHargaBerlaku === 'function';
  const normalPrice = hasGetHarga
    ? Math.max(0, Math.round(Number(getHargaBerlaku(stockObj, null) || 0)))
    : Math.max(0, Math.round(Number(stockObj.harga_jual || stockObj.harga || 0)));
  const effPrice = (pelObj && hasGetHarga)
    ? Math.max(0, Math.round(Number(getHargaBerlaku(stockObj, pelObj) || 0)))
    : normalPrice;

  let hasTokoKey = false;
  if (pelObj && pelObj.is_toko && typeof parseHargaTokoMap === 'function' && stockObj.harga_toko !== null && stockObj.harga_toko !== undefined) {
    try {
      const map = parseHargaTokoMap(stockObj.harga_toko);
      const kode = String(pelObj.kode_toko || '').trim().toUpperCase();
      const nama = String(pelObj.nama || '').trim().toUpperCase();
      const pid = String(pelObj.id || '').trim();
      const checkKey = (k) => {
        if (!k || !map) return false;
        const v = map[k] ?? map[k.toLowerCase()] ?? map[k.toUpperCase()];
        return v !== undefined && v !== null && Number(v) > 0;
      };
      if (map && typeof map === 'object') {
        if (typeof Map !== 'undefined' && map instanceof Map) {
          for (const [mk, mv] of map.entries()) {
            const mku = String(mk || '').trim().toUpperCase();
            if ((mku && (mku === kode || mku === nama || String(mk) === pid)) && Number(mv) > 0) {
              hasTokoKey = true;
              break;
            }
          }
        } else {
          hasTokoKey = checkKey(kode) || checkKey(nama) || checkKey(pid);
        }
      }
    } catch (_) {}
  }

  const isTokoPrice = Boolean(pelObj && (hasTokoKey || (effPrice > 0 && normalPrice > 0 && effPrice !== normalPrice)));
  return { price: effPrice > 0 ? effPrice : normalPrice, isTokoPrice, normalPrice };
}

function _repriceResiItemsForPelanggan(pelObj, opts) {
  if (typeof getStockById !== 'function' || !Array.isArray(_resiState.editableItems)) return false;
  const onlyZero = Boolean(opts && opts.onlyZero);
  let changed = false;
  _resiState.editableItems.forEach((it) => {
    if (!it || !it.stok_id) return;
    const st = getStockById(it.stok_id);
    if (!st) return;
    const info = _resolveHargaUntukResiItem(st, pelObj);
    const cur = Math.round(Number(it.unit_price || 0));
    let next = cur;

    if (info.isTokoPrice && info.price > 0) {
      if (!onlyZero || cur <= 0) {
        next = info.price;
        it._price_mode = 'toko';
      }
    } else if (cur <= 0 && info.price > 0) {
      next = info.price;
      it._price_mode = 'master';
    } else if (!onlyZero && it._price_mode === 'toko' && info.price > 0) {
      next = info.price;
      it._price_mode = 'master';
    }

    if (next !== cur) {
      it.unit_price = next;
      changed = true;
    }
  });
  return changed;
}

function _renderResiConfirmMeta(resi) {
  const meta = document.getElementById('resi-confirm-meta');
  if (!meta || !resi) return;

  const custObj = _findPelangganForResi(resi);
  const isOwn = String(resi.account_type || '').toUpperCase() === 'OWN';
  const isLinked = _isResiPelangganLinked(resi);
  const showPicker = !isLinked || Boolean(_resiState.changingPelanggan);
  const senderName = String(resi.sender_name || '').trim();
  const displayShop = String(resi.shop_label || senderName || '-').trim();
  const prefillVal = _resiState.selectedLinkPelangganName || '';

  meta.className = 'relative z-20 px-4 py-2.5 ' + (isLinked ? 'bg-emerald-50/70 border-b border-emerald-200' : 'bg-amber-50/80 border-b border-amber-200') + ' text-xs shrink-0 space-y-1.5';

  const headerLine = [
    '<div class="flex flex-wrap items-center gap-2">',
    '  <span class="px-2 py-0.5 rounded-full text-[10px] font-black uppercase ' + (isOwn ? 'bg-sky-100 text-sky-700' : 'bg-amber-100 text-amber-800') + '">' + _resiEsc(resi.account_type || 'PARTNER') + '</span>',
    '  <span class="font-mono font-bold text-slate-800">Pesanan: ' + _resiEsc(resi.no_pesanan) + '</span>',
    '  <span class="font-mono text-slate-600">Resi: ' + _resiEsc(resi.no_resi || '-') + '</span>',
    (senderName ? '  <span class="text-slate-600">Pengirim: <b class="text-slate-800">' + _resiEsc(senderName) + '</b></span>' : ''),
    '</div>'
  ].join('\n');

  let linkSection = '';
  if (!showPicker) {
    linkSection = [
      '<div class="flex flex-wrap items-center justify-between gap-2 bg-white/80 border border-emerald-200 rounded-xl px-3 py-1.5">',
      '  <div class="flex flex-wrap items-center gap-1.5 min-w-0 text-[11px] text-emerald-900">',
      '    <i data-lucide="link-2" class="w-3.5 h-3.5 text-emerald-600 shrink-0"></i>',
      '    <span>Pelanggan tertaut: <b>' + _resiEsc(custObj ? custObj.nama : (resi.pelanggan_nama || '-')) + '</b></span>',
      '    <span class="text-emerald-700/80">(' + _resiEsc(displayShop) + ' • Akun #' + _resiEsc(resi.partner_account_id) + ')</span>',
      '  </div>',
      '  <button type="button" onclick="toggleChangeResiPelanggan(true)" class="px-2.5 py-1 rounded-lg bg-white hover:bg-emerald-50 border border-emerald-200 text-[10px] font-bold text-emerald-800 shrink-0">Ganti</button>',
      '</div>'
    ].join('\n');
  } else {
    linkSection = [
      '<div class="bg-white border border-amber-300 rounded-xl px-2.5 py-2 space-y-1.5">',
      '  <div class="flex items-center justify-between gap-2">',
      '    <span class="text-[11px] font-black text-amber-800 flex items-center gap-1.5">',
      '      <i data-lucide="user-plus" class="w-3.5 h-3.5 shrink-0"></i>',
      '      <span>' + (isLinked ? 'Ganti Pelanggan Tertaut' : 'Pilih Nama Pelanggan') + '</span>',
      '    </span>',
      (isLinked ? '    <button type="button" onclick="toggleChangeResiPelanggan(false)" class="text-[10px] font-bold text-slate-500 hover:text-slate-700">Batal</button>' : ''),
      '  </div>',
      '  <div class="flex items-stretch gap-2">',
      '    <div class="relative flex-1 min-w-0">',
      '      <input id="resi-link-pelanggan-input" type="text" value="' + _resiEsc(prefillVal) + '" autocomplete="off" placeholder="Ketik / pilih nama pelanggan..." onfocus="filterResiLinkPelanggan()" oninput="filterResiLinkPelanggan()" onblur="setTimeout(hideResiLinkPelangganDropdown, 150)" class="w-full px-3 py-1.5 rounded-lg border border-slate-300 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 text-xs font-bold text-slate-800 outline-none bg-white">',
      '      <div id="resi-link-pelanggan-dropdown" class="hidden absolute left-0 right-0 top-full mt-1 bg-white border border-slate-200 rounded-xl shadow-xl max-h-52 overflow-y-auto z-50 divide-y divide-slate-100"></div>',
      '    </div>',
      '    <button type="button" onclick="refreshPelangganForResiLink()" title="Muat ulang daftar pelanggan" class="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-600 shrink-0">',
      '      <i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i>',
      '    </button>',
      '  </div>',
      '  <p class="text-[10px] text-slate-500">Otomatis ditautkan saat klik <b>Muat ke Form Penjualan</b>. Harga otomatis mengikuti harga toko jika ada.</p>',
      '</div>'
    ].join('\n');
  }

  meta.innerHTML = headerLine + '\n' + linkSection;
  _resiIcons(meta);
}

function toggleChangeResiPelanggan(open) {
  _resiState.changingPelanggan = Boolean(open);
  _resiState.lastAutoPricedPelId = '';
  if (!open) {
    _resiState.selectedLinkPelangganId = '';
    _resiState.selectedLinkPelangganName = '';
  }
  const resi = _resiState.currentLookup?.resi;
  if (resi) {
    if (!open) {
      const custObj = _findPelangganForResi(resi);
      if (_repriceResiItemsForPelanggan(custObj)) {
        _renderResiConfirmItems();
      }
    }
    _renderResiConfirmMeta(resi);
    _renderResiAliasOptBar(resi);
    _updateResiConfirmSummary();
    if (open) {
      setTimeout(() => {
        const inp = document.getElementById('resi-link-pelanggan-input');
        if (inp) {
          inp.focus();
          filterResiLinkPelanggan();
        }
      }, 30);
    }
  }
}

function hideResiLinkPelangganDropdown() {
  const dd = document.getElementById('resi-link-pelanggan-dropdown');
  if (dd) dd.classList.add('hidden');
}

function filterResiLinkPelanggan() {
  const inp = document.getElementById('resi-link-pelanggan-input');
  const dd = document.getElementById('resi-link-pelanggan-dropdown');
  if (!inp || !dd) return;

  const q = String(inp.value || '').trim().toLowerCase();
  if (_resiState.selectedLinkPelangganName && _resiState.selectedLinkPelangganName.trim().toLowerCase() !== q) {
    _resiState.selectedLinkPelangganId = '';
  }
  _resiState.selectedLinkPelangganName = inp.value || '';

  const list = (Array.isArray(dataPelangganGlobal) ? dataPelangganGlobal : [])
    .filter((p) => p && p.id && p.nama)
    .slice()
    .sort((a, b) => String(a.nama || '').localeCompare(String(b.nama || ''), 'id'));

  const filtered = q
    ? list.filter((p) =>
        String(p.nama || '').toLowerCase().includes(q) ||
        String(p.kode_toko || '').toLowerCase().includes(q) ||
        String(p.telepon || '').toLowerCase().includes(q)
      )
    : list;

  if (!filtered.length) {
    dd.innerHTML = '<div class="px-3 py-2.5 text-[11px] text-slate-400 font-semibold">Pelanggan tidak ditemukan. Tambah dulu di menu Pelanggan lalu tekan tombol refresh.</div>';
  } else {
    dd.innerHTML = filtered.slice(0, 40).map((p) => {
      const pid = String(p.id).replace(/'/g, '&#39;').replace(/"/g, '&quot;');
      const tag = p.is_toko && p.kode_toko
        ? '<span class="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 text-[9px] font-black shrink-0">' + _resiEsc(p.kode_toko) + '</span>'
        : '';
      const telp = p.telepon
        ? '<span class="text-[10px] text-slate-400 truncate">' + _resiEsc(p.telepon) + '</span>'
        : '';
      return '<button type="button" onmousedown="event.preventDefault(); selectResiLinkPelanggan(\'' + pid + '\')" class="w-full text-left px-3 py-2 hover:bg-blue-50 flex items-center justify-between gap-2 transition-colors">' +
        '<div class="min-w-0 flex items-center gap-1.5">' +
        '  <span class="text-xs font-bold text-slate-800 truncate">' + _resiEsc(p.nama) + '</span>' +
        tag +
        '</div>' +
        telp +
      '</button>';
    }).join('');
  }
  dd.classList.remove('hidden');

  const resi = _resiState.currentLookup?.resi;
  if (resi) {
    const matchedPel = _getSelectedLinkPelanggan();
    const nextPelId = matchedPel ? String(matchedPel.id) : '';
    if (String(_resiState.lastAutoPricedPelId || '') !== nextPelId) {
      _resiState.lastAutoPricedPelId = nextPelId;
      if (_repriceResiItemsForPelanggan(matchedPel)) {
        _renderResiConfirmItems();
      }
    }
    _renderResiAliasOptBar(resi);
    _updateResiConfirmSummary();
  }
}

function selectResiLinkPelanggan(pelangganId) {
  const list = Array.isArray(dataPelangganGlobal) ? dataPelangganGlobal : [];
  const pel = list.find((p) => String(p.id) === String(pelangganId));
  if (!pel) return;
  _resiState.selectedLinkPelangganId = String(pel.id);
  _resiState.selectedLinkPelangganName = String(pel.nama || '');
  _resiState.lastAutoPricedPelId = String(pel.id);
  const inp = document.getElementById('resi-link-pelanggan-input');
  if (inp) inp.value = String(pel.nama || '');
  hideResiLinkPelangganDropdown();

  const resi = _resiState.currentLookup?.resi;
  if (resi) {
    if (_repriceResiItemsForPelanggan(pel)) {
      _renderResiConfirmItems();
    }
    _renderResiAliasOptBar(resi);
    _updateResiConfirmSummary();
  }
}

async function refreshPelangganForResiLink() {
  if (typeof fetchPelanggan !== 'function') {
    _resiToast('warning', 'Fungsi muat ulang pelanggan tidak tersedia.');
    return;
  }
  try {
    await fetchPelanggan();
    _resiToast('info', 'Daftar pelanggan diperbarui (' + (Array.isArray(dataPelangganGlobal) ? dataPelangganGlobal.length : 0) + ').', 2200);
    filterResiLinkPelanggan();
    const resi = _resiState.currentLookup?.resi;
    if (resi) {
      const pel = _getSelectedLinkPelanggan() || _findPelangganForResi(resi);
      if (pel && _repriceResiItemsForPelanggan(pel)) {
        _renderResiConfirmItems();
      }
      _renderResiAliasOptBar(resi);
      _updateResiConfirmSummary();
    }
  } catch (err) {
    _resiToast('error', 'Gagal memuat pelanggan: ' + (err?.message || err));
  }
}

async function linkSelectedPelangganToResi(opts) {
  const silent = Boolean(opts && opts.silent);
  const resi = _resiState.currentLookup?.resi;
  if (!resi || !supabaseClient || _resiState.linkingPelanggan) return false;

  const pel = _getSelectedLinkPelanggan();
  if (!pel || !pel.id) {
    _resiToast('warning', 'Pilih nama pelanggan dari daftar terlebih dahulu.', 3000);
    const inp = document.getElementById('resi-link-pelanggan-input');
    if (inp) {
      inp.focus();
      filterResiLinkPelanggan();
    }
    return false;
  }

  _resiState.linkingPelanggan = true;
  try {
    const { data, error } = await supabaseClient.rpc('link_resi_pelanggan', {
      p_resi_log_id: Number(resi.id),
      p_pelanggan_id: String(pel.id)
    });
    if (error) throw new Error(error.message);
    if (!data || !data.ok) {
      throw new Error(data?.message || ('Gagal menautkan pelanggan: ' + (data?.reason || 'unknown')));
    }

    resi.partner_account_id = data.partner_account_id;
    resi.shop_label = data.shop_label || resi.shop_label;
    resi.account_type = data.account_type || resi.account_type || 'PARTNER';
    resi.toko_kode = data.toko_kode ?? null;
    resi.pelanggan_id = data.pelanggan_id;
    resi.pelanggan_nama = data.pelanggan_nama;
    resi.pelanggan_is_toko = Boolean(data.pelanggan_is_toko);
    resi.pelanggan_kode_toko = data.pelanggan_kode_toko || null;
    if (data.sender_name) resi.sender_name = data.sender_name;

    _resiState.changingPelanggan = false;
    _resiState.selectedLinkPelangganId = '';
    _resiState.selectedLinkPelangganName = '';
    _resiState.lastAutoPricedPelId = String(data.pelanggan_id || '');

    // Segarkan alias otomatis khusus akun yang baru ditautkan untuk item yang belum terpetakan
    const lookupCode = resi.no_resi || resi.no_pesanan;
    if (lookupCode) {
      try {
        const { data: refreshed } = await supabaseClient.rpc('lookup_pending_resi', { p_code: lookupCode });
        if (refreshed && refreshed.found && Array.isArray(refreshed.items)) {
          const byId = new Map(refreshed.items.map((x) => [String(x.id), x]));
          _resiState.editableItems.forEach((it) => {
            if (it.stok_id) return;
            const rf = byId.get(String(it.resi_item_id));
            if (!rf || (!rf.stock_ref && !rf.stock_name)) return;
            let matchedStock = null;
            if (rf.stock_ref && typeof getStockById === 'function') matchedStock = getStockById(rf.stock_ref);
            if (!matchedStock && rf.stock_name && typeof getStockByName === 'function') matchedStock = getStockByName(rf.stock_name);
            if (!matchedStock && rf.stock_ref && typeof getStockByName === 'function') matchedStock = getStockByName(rf.stock_ref);
            if (matchedStock) {
              const mult = Math.max(0.001, Number(rf.qty_multiplier || 1));
              const billedQty = Math.max(1, Math.round(Number(rf.billed_qty || (Number(rf.raw_qty || 1) * mult))));
              const priceInfo = _resolveHargaUntukResiItem(matchedStock, pel);
              let uPrice = Math.max(0, Number(rf.unit_price || 0));
              let pMode = '';
              if (priceInfo.isTokoPrice && priceInfo.price > 0) {
                uPrice = priceInfo.price;
                pMode = 'toko';
              } else if (uPrice <= 0 && priceInfo.price > 0) {
                uPrice = priceInfo.price;
                pMode = 'master';
              }
              it.stok_id = matchedStock.id;
              it.stock_name = matchedStock.nama_barang;
              it.kategori = matchedStock.kategori;
              it.sisa_stok = matchedStock.sisa_stok;
              it.qty_multiplier = mult;
              it.qty = billedQty;
              it.unit_price = Math.round(uPrice);
              it._price_mode = pMode;
              it.alias_id = rf.alias_id || null;
              it.alias_auto_matched = Boolean(rf.alias_auto_matched);
              it.orig_stok_id = matchedStock.id;
              it.orig_qty_multiplier = Math.max(1, Math.round(mult));
              it.orig_unit_price = Math.round(uPrice);
            }
          });
        }
      } catch (_) {}
    }

    _repriceResiItemsForPelanggan(pel, { onlyZero: true });

    const subtitle = document.getElementById('resi-confirm-subtitle');
    if (subtitle) {
      subtitle.textContent = (resi.platform || 'MARKETPLACE') + ' • ' + (resi.shop_label || '-') + ' • ' + resi.no_pesanan;
    }

    _renderResiConfirmMeta(resi);
    _renderResiAliasOptBar(resi);
    _renderResiConfirmItems();
    _updateResiConfirmSummary();

    if (typeof refreshResiPendingList === 'function') {
      refreshResiPendingList({ renderModal: _isPendingListModalOpen() }).catch(() => {});
    }

    if (!silent) {
      _resiToast('success', 'Pelanggan ' + data.pelanggan_nama + ' ditautkan ke akun ' + (data.shop_label || ('#' + data.partner_account_id)) + '.', 3500);
    }
    return true;
  } catch (err) {
    _resiToast('error', err?.message || String(err), 4500);
    return false;
  } finally {
    _resiState.linkingPelanggan = false;
  }
}

function _openResiConfirmModal(lookupData) {
  _resiState.currentLookup = lookupData;
  _resiState.changingPelanggan = false;
  _resiState.selectedLinkPelangganId = '';
  _resiState.selectedLinkPelangganName = '';
  _resiState.linkingPelanggan = false;
  _resiState.lastAutoPricedPelId = '';

  const resi = lookupData.resi || {};
  const custObj = _findPelangganForResi(resi);
  const rawItems = Array.isArray(lookupData.items) ? lookupData.items : [];

  _resiState.editableItems = rawItems.map((it) => {
    let matchedStock = null;
    if (it.stock_ref && typeof getStockById === 'function') {
      matchedStock = getStockById(it.stock_ref);
    }
    if (!matchedStock && it.stock_name && typeof getStockByName === 'function') {
      matchedStock = getStockByName(it.stock_name);
    }
    if (!matchedStock && it.stock_ref && typeof getStockByName === 'function') {
      matchedStock = getStockByName(it.stock_ref);
    }

    const mult = Math.max(0.001, Number(it.qty_multiplier || 1));
    const billedQty = Math.max(1, Math.round(Number(it.billed_qty || (Number(it.raw_qty || 1) * mult))));
    let unitPrice = Math.max(0, Number(it.unit_price || 0));
    let priceMode = '';
    if (matchedStock) {
      const priceInfo = _resolveHargaUntukResiItem(matchedStock, custObj);
      if (unitPrice <= 0 && priceInfo.price > 0) {
        unitPrice = priceInfo.price;
        priceMode = priceInfo.isTokoPrice ? 'toko' : 'master';
      } else if (!it.alias_id && priceInfo.isTokoPrice && priceInfo.price > 0) {
        unitPrice = priceInfo.price;
        priceMode = 'toko';
      }
    }

    return {
      resi_item_id: it.id,
      raw_product_name: it.raw_product_name || '-',
      raw_variant: it.raw_variant || '',
      raw_qty: Number(it.raw_qty || 1),
      qty_multiplier: mult,
      stok_id: matchedStock ? matchedStock.id : null,
      stock_name: matchedStock ? matchedStock.nama_barang : '',
      kategori: matchedStock ? matchedStock.kategori : '',
      sisa_stok: matchedStock ? matchedStock.sisa_stok : null,
      qty: billedQty,
      unit_price: Math.round(unitPrice),
      _price_mode: priceMode,
      had_decimal_qty: Math.abs(Number(it.billed_qty || 0) - billedQty) > 0.001,
      search_query: '',
      alias_id: it.alias_id || null,
      alias_auto_matched: Boolean(it.alias_auto_matched),
      orig_stok_id: matchedStock ? matchedStock.id : null,
      orig_qty_multiplier: Math.max(1, Math.round(mult)),
      orig_unit_price: Math.round(unitPrice)
    };
  });

  const subtitle = document.getElementById('resi-confirm-subtitle');
  const btnOwnPack = document.getElementById('btn-resi-own-pack');

  if (subtitle) {
    subtitle.textContent = (resi.platform || 'MARKETPLACE') + ' • ' + (resi.shop_label || resi.sender_name || '-') + ' • ' + resi.no_pesanan;
  }

  _renderResiConfirmMeta(resi);
  _renderResiAliasOptBar(resi);

  if (btnOwnPack) {
    btnOwnPack.classList.toggle('hidden', String(resi.account_type || '').toUpperCase() !== 'OWN');
  }

  _renderResiConfirmItems();
  _updateResiConfirmSummary();

  const modal = document.getElementById('modal-resi-confirm');
  if (modal) {
    modal.classList.remove('hidden');
    modal.style.display = 'flex';
    activeModal = 'modal-resi-confirm';
    _resiIcons(modal);
  }

  if ((!Array.isArray(dataPelangganGlobal) || !dataPelangganGlobal.length) && typeof fetchPelanggan === 'function') {
    fetchPelanggan().then(() => {
      if (!_isResiPelangganLinked(resi)) {
        const inp = document.getElementById('resi-link-pelanggan-input');
        if (inp && document.activeElement === inp) filterResiLinkPelanggan();
      }
    }).catch(() => {});
  }
}

function _ensureResiStockDropdown() {
  let dd = document.getElementById('resi-stock-float-dropdown');
  if (!dd) {
    dd = document.createElement('div');
    dd.id = 'resi-stock-float-dropdown';
    dd.className = 'hidden fixed z-[1055] bg-white border border-slate-200 rounded-xl shadow-2xl max-h-56 overflow-y-auto custom-scrollbar divide-y divide-slate-100';
    document.body.appendChild(dd);
  }
  if (!_resiState.stockDropBound) {
    _resiState.stockDropBound = true;
    document.addEventListener('pointerdown', (e) => {
      if (_resiState.stockDropIdx === null) return;
      const box = document.getElementById('resi-stock-float-dropdown');
      const inp = document.getElementById('resi-item-stock-input-' + _resiState.stockDropIdx);
      const clearBtn = document.getElementById('resi-item-stock-clear-' + _resiState.stockDropIdx);
      if (box && box.contains(e.target)) return;
      if (inp && inp.contains(e.target)) return;
      if (clearBtn && clearBtn.contains(e.target)) return;
      hideResiStockDropdown();
    });
    document.addEventListener('scroll', (e) => {
      if (_resiState.stockDropIdx === null) return;
      const box = document.getElementById('resi-stock-float-dropdown');
      if (box && (e.target === box || (e.target && box.contains && box.contains(e.target)))) return;
      _positionResiStockDropdown(_resiState.stockDropIdx);
    }, true);
    window.addEventListener('resize', () => {
      if (_resiState.stockDropIdx !== null) _positionResiStockDropdown(_resiState.stockDropIdx);
    });
  }
  return dd;
}

function hideResiStockDropdown() {
  const dd = document.getElementById('resi-stock-float-dropdown');
  if (dd) dd.classList.add('hidden');
  _resiState.stockDropIdx = null;
  _resiState.stockDropActivePos = -1;
  _resiState.stockDropMatches = [];
}

function _positionResiStockDropdown(idx) {
  const dd = document.getElementById('resi-stock-float-dropdown');
  const inp = document.getElementById('resi-item-stock-input-' + idx);
  if (!dd || !inp) return;
  const rect = inp.getBoundingClientRect();
  const scrollBox = document.getElementById('resi-confirm-items');
  if (scrollBox) {
    const br = scrollBox.getBoundingClientRect();
    if (rect.bottom < br.top || rect.top > br.bottom) {
      hideResiStockDropdown();
      return;
    }
  }
  const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
  const vh = window.innerHeight || document.documentElement.clientHeight || 768;
  const maxDropH = 224;
  const spaceBelow = vh - rect.bottom - 12;
  const spaceAbove = rect.top - 12;
  const openUp = spaceBelow < 160 && spaceAbove > spaceBelow;
  const width = Math.min(Math.max(rect.width, 260), vw - 16);
  const left = Math.max(8, Math.min(rect.left, vw - width - 8));

  dd.style.width = width + 'px';
  dd.style.left = left + 'px';
  if (openUp) {
    dd.style.top = 'auto';
    dd.style.bottom = Math.max(8, vh - rect.top + 4) + 'px';
    dd.style.maxHeight = Math.max(110, Math.min(maxDropH, spaceAbove)) + 'px';
  } else {
    dd.style.bottom = 'auto';
    dd.style.top = Math.max(8, rect.bottom + 4) + 'px';
    dd.style.maxHeight = Math.max(110, Math.min(maxDropH, spaceBelow)) + 'px';
  }
}

function _getMatchingStocks(queryText) {
  const q = String(queryText || '').trim().toLowerCase();
  const list = Array.isArray(productMaster) ? productMaster : [];
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const matched = list.filter((p) => {
    if (!tokens.length) return true;
    const hay = (String(p.nama_barang || '') + ' ' + String(p.kategori || '')).toLowerCase();
    return tokens.every((tk) => hay.includes(tk));
  });
  if (q) {
    matched.sort((a, b) => {
      const an = String(a.nama_barang || '').toLowerCase();
      const bn = String(b.nama_barang || '').toLowerCase();
      const aStarts = an.startsWith(q) ? 0 : 1;
      const bStarts = bn.startsWith(q) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      const aIdx = an.indexOf(q);
      const bIdx = bn.indexOf(q);
      if (aIdx !== bIdx) return (aIdx < 0 ? 9999 : aIdx) - (bIdx < 0 ? 9999 : bIdx);
      return an.localeCompare(bn);
    });
  }
  return matched.slice(0, 50);
}

function _renderResiStockDropdown(idx, queryText) {
  const it = _resiState.editableItems[idx];
  if (!it) return;
  const dd = _ensureResiStockDropdown();
  const matches = _getMatchingStocks(queryText);
  _resiState.stockDropIdx = idx;
  _resiState.stockDropMatches = matches;
  _resiState.stockDropActivePos = matches.length ? 0 : -1;

  if (!matches.length) {
    dd.innerHTML = '<div class="px-3 py-3 text-xs text-slate-400 text-center">Barang stok tidak ditemukan.</div>';
  } else {
    dd.innerHTML = matches.map((p, pos) => {
      const isSelected = it.stok_id !== null && String(p.id) === String(it.stok_id);
      const sisa = Number(p.sisa_stok || 0);
      const stockBadgeCls = sisa > 0 ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700';
      const rowCls = isSelected
        ? 'bg-blue-50/90 hover:bg-blue-100'
        : (pos === _resiState.stockDropActivePos ? 'bg-blue-50 ring-1 ring-inset ring-blue-300 hover:bg-blue-100' : 'bg-white hover:bg-blue-50');
      return [
        '<button type="button" data-resi-stock-pos="' + pos + '" onclick="selectResiConfirmStockByPos(' + idx + ', ' + pos + ')" class="w-full px-3 py-2 text-left transition-colors ' + rowCls + '">',
        '  <div class="flex items-start justify-between gap-2">',
        '    <span class="text-[11px] font-bold text-slate-800 uppercase leading-snug">' + _resiEsc(p.nama_barang) + '</span>',
        '    <span class="px-1.5 py-0.5 rounded text-[9px] font-bold shrink-0 ' + stockBadgeCls + '">Stok: ' + sisa + '</span>',
        '  </div>',
        p.kategori ? '  <span class="block text-[9px] font-medium text-slate-400 mt-0.5 truncate">' + _resiEsc(p.kategori) + '</span>' : '',
        '</button>'
      ].join('\n');
    }).join('\n');
  }

  dd.classList.remove('hidden');
  _positionResiStockDropdown(idx);
}

function _getResiItemInputVal(it) {
  return (it.search_query !== undefined && it.search_query !== '') ? it.search_query : (it.stock_name || '');
}

function _syncResiConfirmCardStatus(idx) {
  const it = _resiState.editableItems[idx];
  if (!it) return;
  const mapped = Boolean(it.stok_id);
  const card = document.getElementById('resi-confirm-card-' + idx);
  if (card) {
    card.classList.toggle('bg-white', mapped);
    card.classList.toggle('border-slate-200', mapped);
    card.classList.toggle('bg-amber-50/60', !mapped);
    card.classList.toggle('border-amber-300', !mapped);
  }
  const statusEl = document.getElementById('resi-item-status-' + idx);
  if (statusEl) {
    const inputVal = _getResiItemInputVal(it);
    const mismatchHint = (mapped && inputVal.trim().toLowerCase() !== String(it.stock_name || '').trim().toLowerCase())
      ? '<span class="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 text-[9px] font-bold">Terpilih: ' + _resiEsc(it.stock_name) + '</span>'
      : '';
    statusEl.innerHTML = mapped
      ? '<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 text-[9px] font-bold">Stok: ' + Number(it.sisa_stok ?? 0) + '</span>' + mismatchHint
      : '<span class="px-1.5 py-0.5 rounded bg-amber-200 text-amber-800 text-[9px] font-black uppercase">Belum Dipetakan</span>';
  }
  const clearBtn = document.getElementById('resi-item-stock-clear-' + idx);
  if (clearBtn) {
    clearBtn.classList.toggle('hidden', !_getResiItemInputVal(it) && !mapped);
  }
}

function _renderResiConfirmItems() {
  const container = document.getElementById('resi-confirm-items');
  if (!container) return;

  if (!_resiState.editableItems.length) {
    container.innerHTML = '<div class="p-6 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-xl">Resi ini tidak memiliki rincian item.</div>';
    _updateResiConfirmSummary();
    return;
  }

  container.innerHTML = _resiState.editableItems.map((it, idx) => {
    const mapped = Boolean(it.stok_id);
    const sub = Math.max(0, Number(it.qty || 0) * Number(it.unit_price || 0));
    const cardCls = mapped ? 'bg-white border-slate-200' : 'bg-amber-50/60 border-amber-300';
    const inputVal = _getResiItemInputVal(it);
    const mismatchHint = (mapped && inputVal.trim().toLowerCase() !== String(it.stock_name || '').trim().toLowerCase())
      ? '<span class="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 text-[9px] font-bold">Terpilih: ' + _resiEsc(it.stock_name) + '</span>'
      : '';
    const statusBadge = mapped
      ? '<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 text-[9px] font-bold">Stok: ' + Number(it.sisa_stok ?? 0) + '</span>' + mismatchHint
      : '<span class="px-1.5 py-0.5 rounded bg-amber-200 text-amber-800 text-[9px] font-black uppercase">Belum Dipetakan</span>';
    const multBadge = it.qty_multiplier !== 1
      ? '<span class="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 text-[9px] font-bold">x' + it.qty_multiplier + '</span>'
      : '';
    const aliasBadge = (it.alias_auto_matched || it.alias_id)
      ? '<span class="px-1.5 py-0.5 rounded bg-violet-100 text-violet-700 text-[9px] font-bold" title="Terhubung ke kamus alias produk">Alias</span>'
      : '';

    return [
      '<div id="resi-confirm-card-' + idx + '" class="p-3 rounded-xl border ' + cardCls + ' space-y-2.5">',
      '  <div class="flex flex-wrap items-start justify-between gap-2">',
      '    <div class="min-w-0 flex-1">',
      '      <p class="text-xs font-bold text-slate-800 leading-snug">' + _resiEsc(it.raw_product_name) + (it.raw_variant ? ' <span class="text-slate-500 font-medium">/ ' + _resiEsc(it.raw_variant) + '</span>' : '') + '</p>',
      '      <div class="flex flex-wrap items-center gap-1 mt-1">',
      '        <span class="text-[10px] text-slate-500">Qty resi: <b>' + it.raw_qty + '</b></span>',
      '        ' + multBadge,
      '        ' + aliasBadge,
      '        <span id="resi-item-status-' + idx + '" class="inline-flex flex-wrap items-center gap-1">' + statusBadge + '</span>',
      it.had_decimal_qty ? '        <span class="text-[10px] text-rose-600 font-bold">Qty dibulatkan</span>' : '',
      '      </div>',
      '    </div>',
      '    <span id="resi-item-sub-' + idx + '" class="text-xs font-black font-mono text-slate-800 shrink-0">' + _resiRp(sub) + '</span>',
      '  </div>',
      '  <div class="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">',
      '    <div class="sm:col-span-6">',
      '      <label for="resi-item-stock-input-' + idx + '" class="block text-[9px] font-bold uppercase text-slate-400 mb-0.5">Barang Stok</label>',
      '      <div class="relative">',
      '        <input type="text" id="resi-item-stock-input-' + idx + '" autocomplete="off" value="' + _resiAttr(inputVal) + '"',
      '          oninput="filterResiConfirmStock(' + idx + ', this.value)"',
      '          onfocus="filterResiConfirmStock(' + idx + ', this.value, true)"',
      '          onkeydown="handleResiStockKeydown(' + idx + ', event)"',
      '          placeholder="Ketik nama barang stok..."',
      '          class="w-full pl-2.5 pr-7 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-bold uppercase text-slate-800 outline-none focus:ring-2 focus:ring-blue-500">',
      '        <button type="button" id="resi-item-stock-clear-' + idx + '" onclick="clearResiConfirmStock(' + idx + ')" title="Hapus pilihan stok" class="' + (inputVal || mapped ? '' : 'hidden ') + 'absolute right-1.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full hover:bg-slate-100 text-slate-400 hover:text-slate-600 flex items-center justify-center text-sm leading-none">&times;</button>',
      '      </div>',
      '    </div>',
      '    <div class="sm:col-span-2">',
      '      <label class="block text-[9px] font-bold uppercase text-slate-400 mb-0.5">Qty Jual</label>',
      '      <input type="number" min="1" value="' + Number(it.qty || 1) + '" oninput="updateResiConfirmField(' + idx + ', \'qty\', this.value)" class="w-full px-2 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-black text-center outline-none">',
      '    </div>',
      '    <div class="sm:col-span-4">',
      '      <label class="block text-[9px] font-bold uppercase text-slate-400 mb-0.5">Harga Satuan</label>',
      '      <input type="text" inputmode="numeric" value="' + (it.unit_price > 0 ? _resiMask(it.unit_price) : '') + '" oninput="maskNominal(this); updateResiConfirmField(' + idx + ', \'price\', this.value)" placeholder="0" class="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-bold text-right font-mono outline-none">',
      '    </div>',
      '  </div>',
      '</div>'
    ].join('\n');
  }).join('\n');

  _updateResiConfirmSummary();
}

function filterResiConfirmStock(idx, queryText, fromFocus = false) {
  const it = _resiState.editableItems[idx];
  if (!it) return;
  const q = String(queryText || '');
  if (!fromFocus) {
    it.search_query = q;
    if (!q.trim() && it.stok_id !== null) {
      it.stok_id = null;
      it.stock_name = '';
      it.sisa_stok = null;
      it.kategori = '';
    }
    _syncResiConfirmCardStatus(idx);
    _updateResiConfirmSummary();
  }
  _renderResiStockDropdown(idx, q);
}

function handleResiStockKeydown(idx, e) {
  if (!e) return;
  const dd = document.getElementById('resi-stock-float-dropdown');
  const isOpen = Boolean(dd && !dd.classList.contains('hidden') && _resiState.stockDropIdx === idx);

  if (e.key === 'Escape') {
    if (isOpen) {
      e.preventDefault();
      e.stopPropagation();
      hideResiStockDropdown();
    }
    return;
  }

  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!isOpen) {
      _renderResiStockDropdown(idx, e.target?.value || '');
      return;
    }
    const list = _resiState.stockDropMatches || [];
    if (!list.length) return;
    const step = e.key === 'ArrowDown' ? 1 : -1;
    let nextPos = Number(_resiState.stockDropActivePos ?? -1) + step;
    if (nextPos < 0) nextPos = list.length - 1;
    if (nextPos >= list.length) nextPos = 0;
    _resiState.stockDropActivePos = nextPos;
    dd.querySelectorAll('[data-resi-stock-pos]').forEach((btn) => {
      const active = Number(btn.getAttribute('data-resi-stock-pos')) === nextPos;
      btn.classList.toggle('bg-blue-50', active);
      btn.classList.toggle('ring-1', active);
      btn.classList.toggle('ring-inset', active);
      btn.classList.toggle('ring-blue-300', active);
      if (active) btn.scrollIntoView({ block: 'nearest' });
    });
    return;
  }

  if (e.key === 'Enter' && isOpen) {
    const list = _resiState.stockDropMatches || [];
    const pos = Number(_resiState.stockDropActivePos ?? 0);
    if (list[pos]) {
      e.preventDefault();
      selectResiConfirmStockByPos(idx, pos);
    }
  }
}

function selectResiConfirmStockByPos(idx, pos) {
  const stock = (_resiState.stockDropMatches || [])[pos];
  if (!stock) return;
  selectResiConfirmStock(idx, stock.id);
}

function clearResiConfirmStock(idx) {
  const it = _resiState.editableItems[idx];
  if (!it) return;
  it.search_query = '';
  it.stok_id = null;
  it.stock_name = '';
  it.sisa_stok = null;
  it.kategori = '';
  _renderResiConfirmItems();
  const inp = document.getElementById('resi-item-stock-input-' + idx);
  if (inp) {
    inp.focus();
    _renderResiStockDropdown(idx, '');
  }
}

function selectResiConfirmStock(idx, stokId) {
  const it = _resiState.editableItems[idx];
  if (!it) return;
  hideResiStockDropdown();
  const stock = (stokId && typeof getStockById === 'function') ? getStockById(stokId) : null;
  if (!stock) {
    it.stok_id = null;
    it.stock_name = '';
    it.sisa_stok = null;
    it.kategori = '';
    it.search_query = '';
  } else {
    it.stok_id = stock.id;
    it.stock_name = stock.nama_barang;
    it.search_query = stock.nama_barang;
    it.sisa_stok = stock.sisa_stok;
    it.kategori = stock.kategori || '';
    if (typeof getHargaBerlaku === 'function') {
      const custObj = _findPelangganForResi(_resiState.currentLookup?.resi);
      const resolvedPrice = Math.round(Number(getHargaBerlaku(stock, custObj) || 0));
      if (resolvedPrice > 0) {
        it.unit_price = resolvedPrice;
      }
    }
  }
  _renderResiConfirmItems();
}

function updateResiConfirmField(idx, field, val) {
  const it = _resiState.editableItems[idx];
  if (!it) return;
  if (field === 'qty') {
    const q = parseInt(val || '1', 10);
    it.qty = Number.isFinite(q) && q > 0 ? q : 1;
  } else if (field === 'price') {
    it.unit_price = Math.max(0, _resiUnmask(val));
  }
  const subEl = document.getElementById('resi-item-sub-' + idx);
  if (subEl) subEl.textContent = _resiRp(it.qty * it.unit_price);
  _updateResiConfirmSummary();
}

function _updateResiConfirmSummary() {
  const total = _resiState.editableItems.reduce((s, it) => s + (Number(it.qty || 0) * Number(it.unit_price || 0)), 0);
  const unmapped = _resiState.editableItems.filter((it) => !it.stok_id).length;
  const zeroPrice = _resiState.editableItems.filter((it) => Number(it.unit_price || 0) <= 0).length;
  const st = _getResiLinkStatus(_resiState.currentLookup?.resi);

  const totEl = document.getElementById('resi-confirm-total');
  const warnEl = document.getElementById('resi-confirm-warning');
  const applyBtn = document.getElementById('btn-resi-apply-to-form');

  if (totEl) totEl.textContent = _resiRp(total);
  if (applyBtn) {
    applyBtn.disabled = !st.canApply;
    if (st.readyAutoLink) {
      applyBtn.title = 'Otomatis menautkan ke ' + st.selectedPel.nama + ', simpan alias akun & muat ke penjualan';
    } else if (st.isSwitching) {
      applyBtn.title = 'Otomatis pindah tautan ke ' + st.selectedPel.nama + ', simpan alias akun & muat ke penjualan';
    } else if (st.isInvalidSwitch) {
      applyBtn.title = 'Pilih nama pelanggan pengganti yang valid dari daftar';
    } else if (st.isLinked) {
      applyBtn.title = 'Muat item & simpan mapping alias otomatis ke akun tertaut';
    } else {
      applyBtn.title = 'Pilih nama pelanggan terlebih dahulu sebelum melanjutkan';
    }
  }
  if (warnEl) {
    const msgs = [];
    if (!st.isLinked && !st.selectedPel) msgs.push('Pilih nama pelanggan terlebih dahulu');
    else if (st.readyAutoLink) msgs.push('Otomatis tautkan ke ' + st.selectedPel.nama);
    else if (st.isSwitching) msgs.push('Otomatis pindah tautan ke ' + st.selectedPel.nama);
    else if (st.isInvalidSwitch) msgs.push('Nama pelanggan pengganti belum valid');
    if (unmapped > 0) msgs.push(unmapped + ' item belum dipetakan ke stok');
    if (zeroPrice > 0) msgs.push(zeroPrice + ' item harga Rp 0');

    if (!st.canApply) {
      warnEl.className = 'text-[11px] font-black text-rose-700';
    } else if (unmapped > 0 || zeroPrice > 0) {
      warnEl.className = 'text-[11px] font-bold text-amber-700';
    } else if (st.readyAutoLink || st.isSwitching) {
      warnEl.className = 'text-[11px] font-bold text-emerald-700';
    } else {
      warnEl.className = 'text-[11px] font-bold text-amber-700';
    }
    warnEl.textContent = msgs.join(' • ');
  }
}

function closeResiConfirmModal() {
  hideResiStockDropdown();
  const modal = document.getElementById('modal-resi-confirm');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.style.display = 'none';
  if (activeModal === 'modal-resi-confirm') activeModal = null;
}

// ============================================================================
// MUAT RESI KE FORM PENJUALAN & PENGUNCIAN TRANSAKSI
// ============================================================================
function _renderResiAliasOptBar(resi) {
  const meta = document.getElementById('resi-confirm-meta');
  if (!meta) return;
  let bar = document.getElementById('resi-alias-opt-bar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'resi-alias-opt-bar';
    meta.insertAdjacentElement('afterend', bar);
  }

  const st = _getResiLinkStatus(resi);
  const shopLabel = String(resi?.shop_label || ('Akun #' + resi?.partner_account_id)).trim();
  const pelLabel = String(resi?.pelanggan_nama || '').trim();

  if (st.readyAutoLink) {
    bar.className = 'mx-4 mt-2 px-3 py-1.5 rounded-xl bg-violet-50 border border-violet-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-violet-900 shrink-0';
    bar.innerHTML = [
      '<div class="flex items-center gap-1.5 font-bold min-w-0">',
      '  <i data-lucide="link-2" class="w-3.5 h-3.5 text-violet-600 shrink-0"></i>',
      '  <span class="truncate">Saat dimuat: otomatis tautkan &amp; simpan alias ke <b>' + _resiEsc(st.selectedPel.nama) + '</b></span>',
      '</div>',
      '<span class="px-2 py-0.5 rounded-full bg-violet-600 text-white text-[9px] font-black uppercase shrink-0">Otomatis • Khusus Akun</span>'
    ].join('\n');
  } else if (st.isSwitching) {
    bar.className = 'mx-4 mt-2 px-3 py-1.5 rounded-xl bg-violet-50 border border-violet-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-violet-900 shrink-0';
    bar.innerHTML = [
      '<div class="flex items-center gap-1.5 font-bold min-w-0">',
      '  <i data-lucide="refresh-cw" class="w-3.5 h-3.5 text-violet-600 shrink-0"></i>',
      '  <span class="truncate">Saat dimuat: pindah tautan &amp; simpan alias ke <b>' + _resiEsc(st.selectedPel.nama) + '</b></span>',
      '</div>',
      '<span class="px-2 py-0.5 rounded-full bg-violet-600 text-white text-[9px] font-black uppercase shrink-0">Otomatis • Ganti Akun</span>'
    ].join('\n');
  } else if (st.isInvalidSwitch) {
    bar.className = 'mx-4 mt-2 px-3 py-1.5 rounded-xl bg-rose-50 border border-rose-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-rose-800 shrink-0';
    bar.innerHTML = [
      '<div class="flex items-center gap-1.5 font-bold min-w-0">',
      '  <i data-lucide="shield-alert" class="w-3.5 h-3.5 text-rose-600 shrink-0"></i>',
      '  <span>Pilih nama pelanggan pengganti dari daftar, atau klik Batal.</span>',
      '</div>',
      '<span class="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[9px] font-black uppercase shrink-0">Belum Valid</span>'
    ].join('\n');
  } else if (st.isLinked) {
    bar.className = 'mx-4 mt-2 px-3 py-1.5 rounded-xl bg-violet-50 border border-violet-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-violet-900 shrink-0';
    bar.innerHTML = [
      '<div class="flex items-center gap-1.5 font-bold min-w-0">',
      '  <i data-lucide="lock" class="w-3.5 h-3.5 text-violet-600 shrink-0"></i>',
      '  <span class="truncate">Alias produk otomatis tersimpan ke akun: <b>' + _resiEsc(shopLabel) + '</b>' + (pelLabel ? ' (' + _resiEsc(pelLabel) + ')' : '') + '</span>',
      '</div>',
      '<span class="px-2 py-0.5 rounded-full bg-violet-600 text-white text-[9px] font-black uppercase shrink-0">Aktif • Khusus Akun</span>'
    ].join('\n');
  } else {
    bar.className = 'mx-4 mt-2 px-3 py-1.5 rounded-xl bg-rose-50 border border-rose-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-rose-800 shrink-0';
    bar.innerHTML = [
      '<div class="flex items-center gap-1.5 font-bold min-w-0">',
      '  <i data-lucide="shield-alert" class="w-3.5 h-3.5 text-rose-600 shrink-0"></i>',
      '  <span>Pilih pelanggan terlebih dahulu agar alias wajib tersimpan khusus ke akun tersebut (bukan global).</span>',
      '</div>',
      '<span class="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[9px] font-black uppercase shrink-0">Wajib Pilih</span>'
    ].join('\n');
  }
  _resiIcons(bar);
}

async function _saveLearnedAliasesForResi(resi, items) {
  const result = { saved: 0, updated: 0, failed: 0 };
  if (!supabaseClient || !resi || !Array.isArray(items) || !items.length) return result;

  if (!_isResiPelangganLinked(resi)) {
    console.warn('[resi-pending] Batal simpan alias: partner_account_id / pelanggan belum tertaut.');
    result.failed = items.filter((it) => it && it.stok_id).length;
    return result;
  }

  const platform = String(resi.platform || 'SHOPEE').trim().toUpperCase() || 'SHOPEE';
  const partnerAccId = Number(resi.partner_account_id);
  if (!Number.isFinite(partnerAccId) || partnerAccId <= 0) {
    console.warn('[resi-pending] Batal simpan alias: partnerAccId tidak valid:', resi.partner_account_id);
    result.failed = items.filter((it) => it && it.stok_id).length;
    return result;
  }

  const jobs = [];
  for (const it of items) {
    const rawName = String(it.raw_product_name || '').trim();
    if (!it.stok_id || !rawName || rawName === '-') continue;

    const rawVariant = String(it.raw_variant || '').trim();
    const rawQty = Math.max(1, Math.round(Number(it.raw_qty || 1)));
    const curQty = Math.max(1, Math.round(Number(it.qty || rawQty)));
    const prevMult = Math.max(1, Math.round(Number(it.orig_qty_multiplier || it.qty_multiplier || 1)));
    const mult = (curQty % rawQty === 0)
      ? Math.max(1, Math.round(curQty / rawQty))
      : prevMult;
    const unitPrice = Math.max(0, Math.round(Number(it.unit_price || 0)));
    const origPrice = Math.max(0, Math.round(Number(it.orig_unit_price || 0)));

    const mappingChanged = String(it.stok_id) !== String(it.orig_stok_id || '') || mult !== prevMult;
    const priceChanged = unitPrice > 0 && unitPrice !== origPrice;
    const needsSave = !it.alias_id || Boolean(it.alias_auto_matched) || mappingChanged || priceChanged;
    if (!needsSave) continue;

    const stockRef = String(it.stock_name || it.stok_id).trim();
    const hargaTagih = unitPrice > 0 ? unitPrice : null;

    jobs.push(
      supabaseClient.rpc('upsert_partner_product_alias', {
        p_platform: platform,
        p_partner_account_id: partnerAccId,
        p_alias_key: rawName,
        p_alias_variant: rawVariant,
        p_stock_ref: stockRef,
        p_qty_multiplier: mult,
        p_harga_tagih: hargaTagih,
        p_resi_item_id: it.resi_item_id ? Number(it.resi_item_id) : null
      }).then(({ data, error }) => {
        if (error || !data || !data.ok) {
          console.warn('[resi-pending] upsert_partner_product_alias gagal:', rawName, error?.message || data?.reason);
          result.failed += 1;
          return;
        }
        result.saved += 1;
        if (data.updated) result.updated += 1;
      }).catch((err) => {
        console.warn('[resi-pending] upsert_partner_product_alias exception:', rawName, err);
        result.failed += 1;
      })
    );
  }

  if (jobs.length) {
    await Promise.all(jobs);
    console.info('[resi-pending] auto-alias akun selesai:', { platform, partnerAccId, ...result });
  }
  return result;
}

async function applyPendingResiToForm() {
  const lookup = _resiState.currentLookup;
  if (!lookup || !lookup.resi) return false;
  const resi = lookup.resi;

  if (!_resiState.editableItems.length) {
    _resiToast('warning', 'Tidak ada item untuk dimuat.');
    return false;
  }

  const linkStatus = _getResiLinkStatus(resi);
  if (linkStatus.isInvalidSwitch) {
    if (window.Swal) {
      await window.Swal.fire({
        icon: 'warning',
        title: 'Pelanggan Pengganti Belum Valid',
        text: 'Pilih nama pelanggan yang tersedia dari daftar, atau klik Batal untuk tetap memakai akun saat ini.',
        confirmButtonColor: '#d97706'
      });
    } else {
      _resiToast('warning', 'Pilih nama pelanggan pengganti dari daftar terlebih dahulu.', 4000);
    }
    setTimeout(() => {
      const inp = document.getElementById('resi-link-pelanggan-input');
      if (inp) {
        inp.focus();
        filterResiLinkPelanggan();
      }
    }, 30);
    return false;
  }

  if (!linkStatus.isLinked && !linkStatus.selectedPel) {
    if (window.Swal) {
      await window.Swal.fire({
        icon: 'warning',
        title: 'Pelanggan Belum Dipilih',
        text: 'Pilih nama pelanggan terlebih dahulu di bagian atas modal agar otomatis tertaut dan alias produk tersimpan khusus ke akun tersebut (bukan global).',
        confirmButtonColor: '#d97706'
      });
    } else {
      _resiToast('warning', 'Pilih nama pelanggan terlebih dahulu sebelum melanjutkan.', 4000);
    }
    _renderResiConfirmMeta(resi);
    setTimeout(() => {
      const inp = document.getElementById('resi-link-pelanggan-input');
      if (inp) {
        inp.focus();
        filterResiLinkPelanggan();
      }
    }, 30);
    return false;
  }

  const applyBtn = document.getElementById('btn-resi-apply-to-form');
  const origBtnHtml = applyBtn ? applyBtn.innerHTML : '';
  let autoLinkedName = '';
  const needsNewLink = linkStatus.readyAutoLink || linkStatus.isSwitching;

  if (needsNewLink) {
    if (applyBtn) {
      applyBtn.disabled = true;
      applyBtn.innerHTML = '<span class="inline-block w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></span><span>Menautkan...</span>';
    }
    let linkedOk = false;
    try {
      linkedOk = await linkSelectedPelangganToResi({ silent: true });
    } finally {
      if (applyBtn && document.body.contains(applyBtn)) {
        applyBtn.innerHTML = origBtnHtml;
        _resiIcons(applyBtn);
      }
      _updateResiConfirmSummary();
    }
    if (!linkedOk || !_isResiPelangganLinked(resi)) return false;
    autoLinkedName = String(resi.pelanggan_nama || linkStatus.selectedPel?.nama || '').trim();
  } else if (linkStatus.changing) {
    _resiState.changingPelanggan = false;
    _resiState.selectedLinkPelangganId = '';
    _resiState.selectedLinkPelangganName = '';
  }

  if (!_isResiPelangganLinked(resi)) return false;

  const unmapped = _resiState.editableItems.filter((it) => !it.stok_id);
  if (unmapped.length > 0 && window.Swal) {
    const ask = await window.Swal.fire({
      icon: 'warning',
      title: unmapped.length + ' Item Belum Dipetakan',
      text: 'Item yang belum dipilih barang stoknya akan masuk sebagai item manual (tidak memotong stok otomatis). Lanjutkan?',
      showCancelButton: true,
      confirmButtonText: 'Ya, Tetap Muat',
      cancelButtonText: 'Pilih Stok Dulu',
      confirmButtonColor: '#2563eb'
    });
    if (!ask.isConfirmed) return false;
  }

  const _resiLearnSnap = { ...resi };
  const _itemsLearnSnap = _resiState.editableItems.map((it) => ({ ...it }));

  closeResiConfirmModal();

  editMode = false;
  activeEditId = null;
  activeEditTrx = null;
  if (!document.getElementById('kasir-items-container') && typeof window.changeTab === 'function') {
    window.changeTab('penjualan');
  }

  cartItems = [];
  const custObj = _findPelangganForResi(resi);
  activePelangganObj = custObj;

  const pelInput = document.getElementById('pelanggan');
  if (pelInput) pelInput.value = custObj ? custObj.nama : '';
  window.dispatchEvent(new CustomEvent('activePelangganChanged', {
    detail: { pelanggan: custObj }
  }));

  cartItems = _resiState.editableItems.map((it) => {
    const stock = (it.stok_id && typeof getStockById === 'function') ? getStockById(it.stok_id) : null;
    const masterPrice = (stock && typeof getHargaBerlaku === 'function')
      ? Number(getHargaBerlaku(stock, custObj) || 0)
      : Number(it.unit_price || 0);
    return {
      stok_id: it.stok_id || null,
      nama_barang: String(it.stock_name || it.raw_product_name || '').trim().toUpperCase(),
      qty: Math.max(1, Number(it.qty || 1)),
      harga: Math.max(0, Number(it.unit_price || 0)),
      harga_master: masterPrice,
      kategori: String(it.kategori || '').trim(),
      is_manual: !it.stok_id,
      max_qty: null,
      special_rule: null
    };
  });

  window._activePendingResi = {
    id: resi.id,
    no_pesanan: resi.no_pesanan,
    no_resi: resi.no_resi,
    platform: resi.platform,
    shop_label: resi.shop_label,
    account_type: resi.account_type,
    toko_kode: resi.toko_kode,
    source_file: resi.source_file || '',
    ekspedisi: resi.ekspedisi || (resi.raw_payload && resi.raw_payload.ekspedisi) || '',
    courier: resi.courier || (resi.raw_payload && resi.raw_payload.courier) || '',
    raw_payload: (resi.raw_payload && typeof resi.raw_payload === 'object') ? resi.raw_payload : null
  };

  if (typeof renderCartRows === 'function') renderCartRows();
  if (typeof calcTotal === 'function') calcTotal();

  const autoNoteTag = '[' + (resi.platform || 'ECOM') + '] Pesanan ' + resi.no_pesanan + (resi.no_resi ? ' | Resi ' + resi.no_resi : '');
  if (window._activePendingResi) {
    window._activePendingResi.note_tag = autoNoteTag;
  }
  const noteEl = document.getElementById('pj-catatan');
  if (noteEl) {
    noteEl.value = autoNoteTag;
    if (typeof window._syncPjCatatanDisplay === 'function') window._syncPjCatatanDisplay(noteEl.value);
  }

  const refEl = document.getElementById('pj-metode-ref-input');
  if (refEl) {
    const isLockedOrderRef = refEl.readOnly || (typeof window._isPjOrderRefMethod === 'function' && window._isPjOrderRefMethod());
    if (!refEl.value || isLockedOrderRef) {
      refEl.value = resi.no_pesanan || resi.no_resi || '';
    }
  }
  if (typeof window._syncPjOrderRefLock === 'function') window._syncPjOrderRefLock();

  const scanInput = document.getElementById('resi-scan-input');
  if (scanInput) scanInput.value = '';

  mountResiScanBar();

  let _aliasInfo = '';
  if (autoLinkedName) _aliasInfo += ' • Ditautkan ke ' + autoLinkedName;
  const _aliasRes = await _saveLearnedAliasesForResi(_resiLearnSnap, _itemsLearnSnap);
  if (_aliasRes.saved > 0) _aliasInfo += ' • ' + _aliasRes.saved + ' alias akun tersimpan';
  if (_aliasRes.failed > 0) _aliasInfo += ' • ' + _aliasRes.failed + ' alias gagal';

  const hasZero = cartItems.some((c) => Number(c.harga || 0) <= 0);
  _resiToast(
    (hasZero || _aliasRes.failed > 0) ? 'warning' : 'success',
    (hasZero
      ? 'Resi ' + resi.no_pesanan + ' dimuat. Lengkapi harga Rp 0 & cek metode bayar sebelum menyimpan.'
      : cartItems.length + ' item dari resi ' + resi.no_pesanan + ' siap diproses.') + _aliasInfo,
    4500
  );
  return true;
}

async function confirmOwnResiPackOnly() {
  const resi = _resiState.currentLookup?.resi;
  if (!resi || !supabaseClient) return false;

  if (window.Swal) {
    const ask = await window.Swal.fire({
      icon: 'question',
      title: 'Tandai Packing Saja?',
      html: 'Resi <b>' + _resiEsc(resi.no_pesanan) + '</b> akan dikunci menjadi <b>SAVED</b> tanpa membuat transaksi kasir dan tanpa memotong stok otomatis.',
      showCancelButton: true,
      confirmButtonText: 'Ya, Tandai Packing',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#0284c7'
    });
    if (!ask.isConfirmed) return false;
  }

  try {
    if (typeof showLoading === 'function') showLoading('Mengunci status resi...');
    const { data, error } = await supabaseClient.rpc('confirm_resi_link', {
      p_resi_log_id: resi.id,
      p_transaksi_id: null,
      p_packed_by: _getPackedByLabel()
    });
    if (error) throw new Error(error.message);
    if (!data || !data.ok) {
      if (data && data.reason === 'ALREADY_CONFIRMED') {
        closeResiConfirmModal();
        _markPendingResiRemovedLocally(resi.id);
        refreshResiPendingList({ renderModal: _isPendingListModalOpen() }).catch(() => {});
      }
      throw new Error(data?.reason === 'ALREADY_CONFIRMED' ? 'Resi sudah dikonfirmasi sebelumnya.' : ('Gagal mengunci resi: ' + (data?.reason || 'unknown')));
    }
    closeResiConfirmModal();
    _markPendingResiRemovedLocally(resi.id);
    refreshResiPendingList({ renderModal: _isPendingListModalOpen() }).catch(() => {});
    _resiToast('success', 'Resi ' + resi.no_pesanan + ' ditandai SAVED (packing).');
    return true;
  } catch (err) {
    _resiToast('error', err.message, 4000);
    return false;
  } finally {
    if (typeof hideLoading === 'function') hideLoading();
  }
}

async function confirmLinkedPendingResi(savedTrxId) {
  const active = window._activePendingResi;
  if (!active || active.is_manual || !active.id || !supabaseClient) {
    if (active && active.is_manual) {
      window._activePendingResi = null;
      mountResiScanBar();
    }
    return true;
  }

  try {
    const { data, error } = await supabaseClient.rpc('confirm_resi_link', {
      p_resi_log_id: active.id,
      p_transaksi_id: String(savedTrxId),
      p_packed_by: _getPackedByLabel()
    });

    if (error || !data || !data.ok) {
      const reason = error?.message || data?.reason || 'UNKNOWN';
      console.warn('[resi-pending] confirm_resi_link gagal:', {
        resi_id: active.id,
        no_pesanan: active.no_pesanan,
        savedTrxId: String(savedTrxId),
        reason,
        error,
        data
      });
      if (data && data.reason === 'ALREADY_CONFIRMED') {
        window._activePendingResi = null;
        _markPendingResiRemovedLocally(active.id);
        mountResiScanBar();
      }
      refreshResiPendingList({ renderModal: _isPendingListModalOpen() }).catch(() => {});
      if (window.Swal) {
        await window.Swal.fire({
          icon: 'warning',
          title: 'Transaksi Tersimpan, Kaitan Resi Perlu Dicek',
          html: 'Transaksi <b>' + _resiEsc(savedTrxId) + '</b> berhasil disimpan, namun resi <b>' + _resiEsc(active.no_pesanan) + '</b> gagal dikunci otomatis.<br><span class="text-xs text-slate-500">Alasan: ' + _resiEsc(reason) + (data?.transaksi_id ? ' (sudah terhubung ke ' + _resiEsc(data.transaksi_id) + ')' : '') + '</span>',
          confirmButtonColor: '#f59e0b'
        });
      } else {
        _resiToast('warning', 'TRX tersimpan, tapi resi gagal dikunci: ' + reason, 5000);
      }
      return false;
    }

    console.info('[resi-pending] confirm_resi_link OK:', {
      resi_id: active.id,
      no_pesanan: active.no_pesanan,
      savedTrxId: String(savedTrxId)
    });
    window._activePendingResi = null;
    _markPendingResiRemovedLocally(active.id);
    mountResiScanBar();
    refreshResiPendingList({ renderModal: _isPendingListModalOpen() }).catch(() => {});
    _resiToast('success', 'Resi ' + active.no_pesanan + ' dikunci ke transaksi ' + savedTrxId + '.', 3500);
    return true;
  } catch (err) {
    console.error('[resi-pending] confirmLinkedPendingResi error:', err);
    refreshResiPendingList({ renderModal: _isPendingListModalOpen() }).catch(() => {});
    _resiToast('warning', 'TRX ' + savedTrxId + ' tersimpan, tapi gagal mengunci resi: ' + err.message, 5000);
    return false;
  }
}

// ============================================================================
// REALTIME KHUSUS resi_import_log & INIT
// ============================================================================
function setupResiPendingRealtime() {
  if (!supabaseClient || typeof supabaseClient.channel !== 'function') return null;
  if (_resiState.rtChannel) {
    try { supabaseClient.removeChannel(_resiState.rtChannel); } catch (_) {}
    _resiState.rtChannel = null;
  }

  let didInitialSub = false;
  const triggerRefresh = (tableName, payload) => {
    console.info('[resi-pending] realtime:', tableName, payload?.eventType || '');
    clearTimeout(_resiState.rtTimer);
    _resiState.rtTimer = setTimeout(() => {
      refreshResiPendingList({ renderModal: _isPendingListModalOpen() }).catch(() => {});
    }, 300);
  };

  const ch = supabaseClient.channel('kasir-resi-pending-realtime');
  ch.on('postgres_changes', { event: '*', schema: 'public', table: 'resi_import_log' }, (payload) => {
    triggerRefresh('resi_import_log', payload);
  });
  ch.on('postgres_changes', { event: '*', schema: 'public', table: 'transaksi' }, (payload) => {
    triggerRefresh('transaksi', payload);
  });
  ch.subscribe((status, err) => {
    _resiState.rtStatus = status;
    if (status === 'SUBSCRIBED') {
      if (didInitialSub) {
        refreshResiPendingList({ renderModal: _isPendingListModalOpen() }).catch(() => {});
      }
      didInitialSub = true;
    } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
      console.warn('[resi-pending] realtime status:', status, err || '');
    }
  });
  _resiState.rtChannel = ch;
  return ch;
}

function _initResiPendingModule() {
  if (_resiState.listenersBound) return;
  _resiState.listenersBound = true;

  _ensureResiModalsMounted();
  mountResiScanBar();
  refreshResiPendingList();
  setupResiPendingRealtime();

  window.addEventListener('online', () => refreshResiPendingList({ renderModal: _isPendingListModalOpen() }));
  window.addEventListener('focus', () => {
    clearTimeout(_resiState.focusTimer);
    _resiState.focusTimer = setTimeout(() => {
      if (document.visibilityState === 'visible') {
        refreshResiPendingList({ renderModal: _isPendingListModalOpen() }).catch(() => {});
      }
    }, 400);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      refreshResiPendingList({ renderModal: _isPendingListModalOpen() }).catch(() => {});
    }
  });
  window.addEventListener('transactionSaved', () => {
    clearTimeout(_resiState.txSyncTimer);
    _resiState.txSyncTimer = setTimeout(() => {
      refreshResiPendingList({ renderModal: _isPendingListModalOpen() }).catch(() => {});
    }, 600);
    clearTimeout(_resiState.txSyncTimer2);
    _resiState.txSyncTimer2 = setTimeout(() => {
      refreshResiPendingList({ renderModal: _isPendingListModalOpen() }).catch(() => {});
    }, 2200);
  });

  if (_resiState.pollTimer) clearInterval(_resiState.pollTimer);
  _resiState.pollTimer = setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    if (navigator.onLine === false) return;
    if (_resiState.scanBusy) return;
    refreshResiPendingList({ renderModal: _isPendingListModalOpen() }).catch(() => {});
  }, 20000);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', _initResiPendingModule);
} else {
  _initResiPendingModule();
}

window.mountResiScanBar = mountResiScanBar;
window.bukaScannerResi = bukaScannerResi;
window.lookupAndPromptResi = lookupAndPromptResi;
window.openPendingResiListModal = openPendingResiListModal;
window.closePendingResiListModal = closePendingResiListModal;
window.renderPendingResiListRows = renderPendingResiListRows;
window.refreshResiPendingList = refreshResiPendingList;
window.closeResiConfirmModal = closeResiConfirmModal;
window.filterResiConfirmStock = filterResiConfirmStock;
window.selectResiConfirmStock = selectResiConfirmStock;
window.updateResiConfirmField = updateResiConfirmField;
window.applyPendingResiToForm = applyPendingResiToForm;
window.confirmOwnResiPackOnly = confirmOwnResiPackOnly;
window.confirmLinkedPendingResi = confirmLinkedPendingResi;
window.clearLinkedPendingResi = clearLinkedPendingResi;
// applyManualResiToForm sengaja tidak diekspor ke window agar tidak bisa dipanggil manual dari Console.
window.filterResiConfirmStock = filterResiConfirmStock;
window.selectResiConfirmStock = selectResiConfirmStock;
window.selectResiConfirmStockByPos = selectResiConfirmStockByPos;
window.clearResiConfirmStock = clearResiConfirmStock;
window.handleResiStockKeydown = handleResiStockKeydown;
window.hideResiStockDropdown = hideResiStockDropdown;