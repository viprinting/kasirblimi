// ============================================================================
// js/utils.js
// Utilitas format rupiah/tanggal, nominal mask, toast, clipboard, modal,
// waktu klien lokal, & generatePaymentMethodHTML dinamis berbasis database.
// ============================================================================

// ============================================================================
// SANITASI TEKS & ID (mencegah XSS saat merender nilai dari database)
// ============================================================================
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, '&#96;');
}

function sanitizeDomId(value) {
  return String(value ?? 'item')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'item';
}

// ============================================================================
// FORMAT ANGKA, RUPIAH, & NOMINAL INPUT
// ============================================================================
function unmask(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value) : 0;
  }
  const str = String(value ?? '').trim();
  if (!str) return 0;
  const isNegative = str.startsWith('-');
  const digits = str.replace(/[^\d]/g, '');
  if (!digits) return 0;
  const num = parseInt(digits, 10);
  if (!Number.isFinite(num)) return 0;
  return isNegative ? -num : num;
}

function formatRupiah(angka, withPrefix = true) {
  const num = typeof angka === 'number'
    ? (Number.isFinite(angka) ? Math.round(angka) : 0)
    : unmask(angka);
  const absFormatted = Math.abs(num).toLocaleString('id-ID');
  if (!withPrefix) {
    return num < 0 ? `-${absFormatted}` : absFormatted;
  }
  return num < 0 ? `-Rp ${absFormatted}` : `Rp ${absFormatted}`;
}

function maskNominal(inputOrValue) {
  // Jika dipanggil dengan elemen <input> langsung (oninput="maskNominal(this)")
  if (inputOrValue && typeof inputOrValue === 'object' && 'value' in inputOrValue) {
    const el = inputOrValue;
    const raw = String(el.value || '');
    const digitsOnly = raw.replace(/[^\d]/g, '');
    if (!digitsOnly) {
      el.value = '';
      return '';
    }
    const num = parseInt(digitsOnly, 10);
    const formatted = Number.isFinite(num) ? num.toLocaleString('id-ID') : '';
    const prevLen = raw.length;
    const prevPos = typeof el.selectionStart === 'number' ? el.selectionStart : prevLen;
    el.value = formatted;
    if (typeof el.setSelectionRange === 'function') {
      const nextPos = Math.max(0, formatted.length - (prevLen - prevPos));
      try { el.setSelectionRange(nextPos, nextPos); } catch (_) {}
    }
    return formatted;
  }

  // Jika dipanggil dengan angka atau string
  const str = String(inputOrValue ?? '').trim();
  if (!str) return '';
  const isNeg = str.startsWith('-');
  const digits = str.replace(/[^\d]/g, '');
  if (!digits) return '';
  const num = parseInt(digits, 10);
  if (!Number.isFinite(num)) return '';
  return isNeg ? `-${num.toLocaleString('id-ID')}` : num.toLocaleString('id-ID');
}

// ============================================================================
// TANGGAL & WAKTU LOKAL
// ============================================================================
function _parseDateSafe(input) {
  if (!input) return null;
  if (input instanceof Date) {
    return Number.isNaN(input.getTime()) ? null : input;
  }
  if (typeof input === 'number') {
    const d = new Date(input);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  let str = String(input).trim();
  if (!str) return null;

  // Format YYYY-MM-DD (perlakukan sebagai tanggal lokal agar tidak geser hari)
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const [y, m, day] = str.split('-').map(Number);
    const d = new Date(y, m - 1, day, 0, 0, 0);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  // Format PostgreSQL "YYYY-MM-DD HH:mm:ss" -> ubah spasi menjadi 'T'
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(str)) {
    str = str.replace(' ', 'T');
  }

  const parsed = new Date(str);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function getLocalTimestampParts(dateObj = null) {
  const d = _parseDateSafe(dateObj) || new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const year = d.getFullYear();
  const month = pad(d.getMonth() + 1);
  const day = pad(d.getDate());
  const hour = pad(d.getHours());
  const minute = pad(d.getMinutes());
  const second = pad(d.getSeconds());

  const tzOffsetMin = -d.getTimezoneOffset();
  const sign = tzOffsetMin >= 0 ? '+' : '-';
  const absOff = Math.abs(tzOffsetMin);
  const offH = pad(Math.floor(absOff / 60));
  const offM = pad(absOff % 60);

  return {
    date: `${year}-${month}-${day}`,
    time: `${hour}:${minute}:${second}`,
    offset: `${sign}${offH}:${offM}`,
    isoLocal: `${year}-${month}-${day}T${hour}:${minute}:${second}${sign}${offH}:${offM}`,
    display: `${day}/${month}/${year} ${hour}:${minute}`
  };
}

function getWaktuKlien(dateObj = null) {
  return getLocalTimestampParts(dateObj).isoLocal;
}

function getTodayDateInput(dateObj = null) {
  return getLocalTimestampParts(dateObj).date;
}

function formatWaktuLokal(dateInput, includeTime = true) {
  const d = _parseDateSafe(dateInput);
  if (!d) return '-';

  const datePart = d.toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });

  if (!includeTime) return datePart;

  const timePart = d.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).replace('.', ':');

  return `${datePart}, ${timePart}`;
}

function formatDateText(dateInput, style = 'short') {
  const d = _parseDateSafe(dateInput);
  if (!d) return '-';

  if (style === 'long') {
    return d.toLocaleDateString('id-ID', {
      day: '2-digit',
      month: 'long',
      year: 'numeric'
    });
  }
  if (style === 'weekday') {
    return d.toLocaleDateString('id-ID', {
      weekday: 'long',
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });
  }
  return d.toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

// ============================================================================
// TOAST, CLIPBOARD, IKON LUCIDE & LOADING OVERLAY
// ============================================================================
const _SWAL_ICON_SET = new Set(['success', 'error', 'warning', 'info', 'question']);

function toast(arg1, arg2 = null, timerOverride = null) {
  let icon = 'info';
  let title = '';

  if (_SWAL_ICON_SET.has(String(arg1 || '').toLowerCase()) && arg2 !== null) {
    icon = String(arg1).toLowerCase();
    title = String(arg2);
  } else if (_SWAL_ICON_SET.has(String(arg2 || '').toLowerCase())) {
    title = String(arg1 ?? '');
    icon = String(arg2).toLowerCase();
  } else {
    title = String(arg1 ?? '');
    icon = arg2 && _SWAL_ICON_SET.has(String(arg2).toLowerCase()) ? String(arg2).toLowerCase() : 'success';
  }

  const defaultMs = (typeof getSetting === 'function')
    ? Number(getSetting('ui_config.toast_duration_ms', 2000))
    : 2000;
  const duration = Number(timerOverride || defaultMs || 2000);

  if (typeof window !== 'undefined' && window.Swal && typeof window.Swal.mixin === 'function') {
    const Toast = window.Swal.mixin({
      toast: true,
      position: 'top',
      showConfirmButton: false,
      timer: duration,
      timerProgressBar: true,
      customClass: {
        popup: 'rounded-2xl shadow-xl text-sm font-bold'
      }
    });
    Toast.fire({ icon, title });
    return;
  }

  // Fallback toast ringan DOM bila CDN SweetAlert2 offline
  let el = document.getElementById('fallback-toast-banner');
  if (!el) {
    el = document.createElement('div');
    el.id = 'fallback-toast-banner';
    el.className = 'fixed top-4 left-1/2 -translate-x-1/2 z-[11000] px-4 py-2.5 rounded-2xl shadow-xl text-xs font-bold text-white max-w-[90vw] text-center transition-all';
    document.body.appendChild(el);
  }
  const bgMap = {
    success: 'bg-emerald-600',
    error: 'bg-red-600',
    warning: 'bg-amber-500',
    info: 'bg-blue-600',
    question: 'bg-slate-700'
  };
  el.className = [
    'fixed top-4 left-1/2 -translate-x-1/2 z-[11000] px-4 py-2.5 rounded-2xl shadow-xl text-xs font-bold text-white max-w-[90vw] text-center transition-all',
    bgMap[icon] || 'bg-slate-800'
  ].join(' ');
  el.textContent = title;
  el.style.display = 'block';

  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.style.display = 'none';
  }, duration);
}

async function clipboard(text, successMsg = 'Disalin ke clipboard!') {
  const str = String(text ?? '');
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function' && window.isSecureContext) {
      await navigator.clipboard.writeText(str);
      if (successMsg) toast('success', successMsg);
      return true;
    }
  } catch (_) {
    // Lanjut ke fallback textarea untuk iOS Safari / HTTP lokal
  }

  try {
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (ok && successMsg) toast('success', successMsg);
    return ok;
  } catch (err) {
    toast('error', 'Gagal menyalin teks.');
    return false;
  }
}

const copyToClipboard = clipboard;

function refreshIcons(root = null) {
  try {
    if (typeof window !== 'undefined' && window.lucide && typeof window.lucide.createIcons === 'function') {
      if (root && root instanceof HTMLElement) {
        window.lucide.createIcons({ nameAttr: 'data-lucide' });
      } else {
        window.lucide.createIcons();
      }
    }
  } catch (_) {
    // Aman diabaikan bila ikon CDN belum termuat
  }
}

function loading(show = true, text = 'Memproses') {
  const overlay = document.getElementById('loading-overlay');
  const label = document.getElementById('loading-overlay-text');
  if (!overlay) return;

  if (show) {
    loadingCount = Math.max(0, loadingCount) + 1;
    if (label && text) label.textContent = text;
    overlay.style.display = 'flex';
  } else {
    loadingCount = Math.max(0, loadingCount - 1);
    if (loadingCount === 0) {
      overlay.style.display = 'none';
    }
  }
}

function showLoading(text = 'Memproses') {
  loading(true, text);
}

function hideLoading(force = false) {
  if (force) loadingCount = 1;
  loading(false);
}

// ============================================================================
// HELPER MODAL & INDIKATOR SCROLL
// ============================================================================
function _syncBodyScrollLock() {
  const anyVisible = Array.from(document.querySelectorAll('#general-modal, #modalPelanggan, #product-modal, #modal-konfirmasi, #scanner-modal, #modal-tambah-barang'))
    .some((el) => {
      if (!el) return false;
      const computed = window.getComputedStyle(el);
      return !el.classList.contains('hidden') && computed.display !== 'none';
    });
  document.body.style.overflow = anyVisible ? 'hidden' : '';
}

function updateModalScrollIndicator() {
  const content = document.getElementById('modalContent');
  const indicator = document.getElementById('scroll-indicator');
  if (!content || !indicator) return;

  const canScroll = content.scrollHeight > content.clientHeight + 24;
  const nearBottom = content.scrollTop + content.clientHeight >= content.scrollHeight - 28;

  if (canScroll && !nearBottom) {
    indicator.classList.remove('opacity-0', 'scale-75');
    indicator.classList.add('opacity-100', 'scale-100');
  } else {
    indicator.classList.add('opacity-0', 'scale-75');
    indicator.classList.remove('opacity-100', 'scale-100');
  }
}

function handleModalScroll() {
  updateModalScrollIndicator();
}

function openGeneralModal(htmlContent, options = {}) {
  const modal = document.getElementById('general-modal');
  const content = document.getElementById('modalContent');
  if (!modal || !content) return;

  content.innerHTML = htmlContent;
  content.scrollTop = 0;

  modal.classList.remove('hidden');
  modal.style.display = 'flex';
  activeModal = 'general-modal';

  if (options.closeOnBackdrop !== false) {
    modal.onclick = (e) => {
      if (e.target === modal) closeGeneralModal();
    };
  } else {
    modal.onclick = null;
  }

  refreshIcons(content);
  _syncBodyScrollLock();
  requestAnimationFrame(() => updateModalScrollIndicator());
}

function closeGeneralModal() {
  const modal = document.getElementById('general-modal');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.style.display = 'none';
  if (activeModal === 'general-modal') activeModal = null;
  _syncBodyScrollLock();
}

function openModal(modalIdOrHtml, options = {}) {
  if (!modalIdOrHtml) return;
  const el = typeof modalIdOrHtml === 'string' ? document.getElementById(modalIdOrHtml) : null;
  if (el) {
    el.classList.remove('hidden');
    el.style.display = 'flex';
    activeModal = el.id;
    refreshIcons(el);
    _syncBodyScrollLock();
    return;
  }
  openGeneralModal(String(modalIdOrHtml), options);
}

function closeModal(modalId = null) {
  if (!modalId) {
    closeGeneralModal();
    return;
  }
  const el = document.getElementById(modalId);
  if (!el) return;
  el.classList.add('hidden');
  el.style.display = 'none';
  if (activeModal === modalId) activeModal = null;
  _syncBodyScrollLock();
}

// ============================================================================
// GENERATOR METODE PEMBAYARAN DINAMIS (100% DARI TABEL metode_pembayaran)
// ============================================================================
function _buildPaymentGroupOptions(options = {}) {
  const includeBendahara = Boolean(options.includeBendahara);
  const includeMarketplace = options.includeShopee !== false && options.includeMarketplace !== false;
  const excludeTypes = new Set((options.excludeTypes || []).map((t) => String(t).toLowerCase()));

  let methods = [];
  if (typeof getPaymentMethods === 'function') {
    methods = getPaymentMethods({
      formOnly: true,
      includeBendahara,
      keys: Array.isArray(options.allowedKeys) && options.allowedKeys.length > 0 ? options.allowedKeys : undefined
    });
  }

  const groups = new Map();

  methods.forEach((m) => {
    const tipe = String(m.tipe || '').toLowerCase();
    if (!includeMarketplace && tipe === 'marketplace') return;
    if (excludeTypes.has(tipe)) return;

    const value = String(m.form_group_key || m.nama_db || '').trim();
    if (!value) return;

    const key = value.toLowerCase();
    if (!groups.has(key)) {
      groups.set(key, {
        value,
        label: m.form_group_key ? m.form_group_key : (m.label_tampil || m.nama_db),
        tipe,
        warna: m.warna || 'blue',
        ikon_lucide: m.ikon_lucide || 'wallet',
        butuh_referensi: Boolean(m.butuh_referensi),
        label_referensi: m.label_referensi || `No. Referensi ${value}`,
        urutan: Number(m.urutan ?? 10)
      });
    } else {
      const existing = groups.get(key);
      if (Number(m.urutan ?? 10) < existing.urutan) {
        existing.urutan = Number(m.urutan ?? 10);
      }
      if (m.butuh_referensi) {
        existing.butuh_referensi = true;
        existing.label_referensi = m.label_referensi || existing.label_referensi;
      }
    }
  });

  return Array.from(groups.values()).sort((a, b) => a.urutan - b.urutan);
}

function generatePaymentMethodHTML(options = {}) {
  const opts = typeof options === 'string' ? { name: options } : (options || {});
  const radioName = String(opts.name || opts.radioName || 'metode_bayar').trim();
  const idPrefix = sanitizeDomId(opts.idPrefix || radioName);
  const compact = Boolean(opts.compact);
  const showRefInput = opts.showRefInput !== false;
  const refWrapperId = opts.refWrapperId || `${idPrefix}-ref-wrapper`;
  const refLabelId = opts.refLabelId || `${idPrefix}-ref-label`;
  const refInputId = opts.refInputId || `${idPrefix}-ref-input`;
  const refValue = escapeAttr(opts.refValue || '');
  const customOnChange = opts.onChange ? String(opts.onChange).trim() : '';

  const groups = _buildPaymentGroupOptions(opts);

  if (!groups.length) {
    return [
      '<div class="p-3 rounded-xl border border-amber-200 bg-amber-50 text-amber-800 text-xs font-semibold flex items-center justify-between gap-2">',
      '  <span>Metode pembayaran belum tersedia dari database.</span>',
      '  <button type="button" onclick="refreshAppSettings({ force: true })" class="px-2.5 py-1 rounded-lg bg-amber-600 text-white text-[11px] font-bold hover:bg-amber-700 shrink-0">Muat Ulang</button>',
      '</div>'
    ].join('\n');
  }

  // Tentukan nilai terpilih secara fleksibel (cocokkan grup maupun nama_db cabang)
  let selectedValue = String(opts.selected || '').trim();
  if (selectedValue) {
    const exactMatch = groups.find((g) => g.value.toLowerCase() === selectedValue.toLowerCase());
    if (exactMatch) {
      selectedValue = exactMatch.value;
    } else if (typeof getPaymentMethods === 'function') {
      const dbMatch = getPaymentMethods({ includeInactive: true }).find(
        (m) => m.nama_db.toLowerCase() === selectedValue.toLowerCase()
      );
      if (dbMatch && dbMatch.form_group_key) {
        selectedValue = dbMatch.form_group_key;
      }
    }
  }
  if (!selectedValue || !groups.some((g) => g.value.toLowerCase() === selectedValue.toLowerCase())) {
    selectedValue = groups[0].value;
  }

  // Penentuan jumlah kolom grid responsif
  let gridClass = 'grid-cols-2 sm:grid-cols-3';
  if (opts.gridCols) {
    gridClass = String(opts.gridCols);
  } else if (groups.length === 1) {
    gridClass = 'grid-cols-1';
  } else if (groups.length === 2) {
    gridClass = 'grid-cols-2';
  } else if (groups.length === 3) {
    gridClass = 'grid-cols-3';
  } else if (groups.length === 4) {
    gridClass = 'grid-cols-2 sm:grid-cols-4';
  }

  const labelPadClass = compact ? 'px-2.5 py-2 text-[11px]' : 'px-3 py-2.5 text-xs';
  const refCapable = groups.some((g) => g.butuh_referensi);

  const itemsHtml = groups.map((g) => {
    const inputId = `${idPrefix}-${sanitizeDomId(g.value)}`;
    const isChecked = g.value.toLowerCase() === selectedValue.toLowerCase();
    const color = (typeof getThemeColorClasses === 'function')
      ? getThemeColorClasses(g.warna)
      : { peerChecked: 'peer-checked:bg-blue-600 peer-checked:text-white peer-checked:border-blue-600', text: 'text-blue-600' };

    const changeParts = [];
    if (showRefInput && refCapable) {
      changeParts.push(
        `handlePaymentMethodChange('${escapeAttr(radioName)}','${escapeAttr(refWrapperId)}','${escapeAttr(refLabelId)}','${escapeAttr(refInputId)}')`
      );
    }
    if (customOnChange) {
      changeParts.push(customOnChange);
    }
    const onChangeAttr = changeParts.length
      ? ` onchange="${escapeAttr(changeParts.join('; '))}"`
      : '';

    const labelClasses = [
      'flex', 'items-center', 'justify-center', 'gap-1.5',
      'w-full', 'rounded-xl', 'border', 'border-slate-200',
      'bg-slate-50', 'text-slate-600', 'font-bold',
      'cursor-pointer', 'select-none', 'transition-all',
      'hover:bg-slate-100', 'active:scale-95',
      labelPadClass,
      color.peerChecked
    ].filter(Boolean).join(' ');

    return [
      '<label class="relative block">',
      `  <input type="radio" id="${escapeAttr(inputId)}" name="${escapeAttr(radioName)}" value="${escapeAttr(g.value)}"`,
      `    data-butuh-ref="${g.butuh_referensi ? '1' : '0'}"`,
      `    data-label-ref="${escapeAttr(g.label_referensi)}"`,
      `    class="peer sr-only"${isChecked ? ' checked' : ''}${onChangeAttr}>`,
      `  <span class="${labelClasses}">`,
      `    <i data-lucide="${escapeAttr(g.ikon_lucide)}" class="w-3.5 h-3.5 shrink-0"></i>`,
      `    <span class="truncate">${escapeHtml(g.label)}</span>`,
      '  </span>',
      '</label>'
    ].join('\n');
  }).join('\n');

  let refBlockHtml = '';
  if (showRefInput && refCapable) {
    const activeGroup = groups.find((g) => g.value.toLowerCase() === selectedValue.toLowerCase());
    const showNow = Boolean(activeGroup && activeGroup.butuh_referensi);
    const activeRefLabel = activeGroup && activeGroup.butuh_referensi ? activeGroup.label_referensi : 'No. Referensi';
    const wrapperClasses = [
      'mt-2.5', 'p-3', 'rounded-xl', 'border', 'border-orange-200', 'bg-orange-50/70',
      showNow ? '' : 'hidden'
    ].filter(Boolean).join(' ');

    refBlockHtml = [
      `<div id="${escapeAttr(refWrapperId)}" class="${wrapperClasses}">`,
      `  <label id="${escapeAttr(refLabelId)}" for="${escapeAttr(refInputId)}" class="block text-[10px] font-extrabold uppercase tracking-wide text-orange-700 mb-1">${escapeHtml(activeRefLabel)}</label>`,
      `  <input type="text" id="${escapeAttr(refInputId)}" value="${refValue}"`,
      `    placeholder="Masukkan ${escapeAttr(activeRefLabel)}..."`,
      '    class="w-full px-3 py-2 bg-white border border-orange-200 rounded-lg text-sm font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-orange-400">',
      '</div>'
    ].join('\n');
  }

  return [
    `<div class="payment-method-group" data-radio-name="${escapeAttr(radioName)}">`,
    `  <div class="grid ${gridClass} gap-2">`,
    itemsHtml,
    '  </div>',
    refBlockHtml,
    '</div>'
  ].join('\n');
}

function handlePaymentMethodChange(radioGroupName, refWrapperId, refLabelId, refInputId) {
  const checked = document.querySelector(`input[name="${CSS.escape ? CSS.escape(radioGroupName) : radioGroupName}"]:checked`);
  const wrapper = refWrapperId ? document.getElementById(refWrapperId) : null;
  if (!wrapper || !checked) return;

  const butuhRef = checked.getAttribute('data-butuh-ref') === '1';
  const labelRef = checked.getAttribute('data-label-ref') || 'No. Referensi';
  const labelEl = refLabelId ? document.getElementById(refLabelId) : null;
  const inputEl = refInputId ? document.getElementById(refInputId) : null;

  if (butuhRef) {
    wrapper.classList.remove('hidden');
    if (labelEl) labelEl.textContent = labelRef;
    if (inputEl) inputEl.placeholder = `Masukkan ${labelRef}...`;
  } else {
    wrapper.classList.add('hidden');
  }
}

function getSelectedPaymentMethod(radioGroupName, resolveCash = true) {
  const checked = document.querySelector(`input[name="${CSS.escape ? CSS.escape(radioGroupName) : radioGroupName}"]:checked`);
  if (!checked) return '';
  const val = String(checked.value || '').trim();
  if (resolveCash && val.toLowerCase() === 'cash' && typeof getActualCashMethod === 'function') {
    const shopObj = (typeof activeShopConfig !== 'undefined' && activeShopConfig) ? activeShopConfig : null;
    return getActualCashMethod(shopObj) || val;
  }
  return val;
}

/* kasirvip-no-wheel-number-start */
(function () {
  if (typeof document === 'undefined' || window._kasirvipNoWheelNumberBound) return;
  window._kasirvipNoWheelNumberBound = true;

  document.addEventListener('wheel', function (e) {
    const el = e.target;
    if (!el || el.tagName !== 'INPUT' || String(el.type || '').toLowerCase() !== 'number') return;
    if (document.activeElement === el) {
      el.blur();
    }
  }, { capture: true, passive: false });
})();
/* kasirvip-no-wheel-number-end */
