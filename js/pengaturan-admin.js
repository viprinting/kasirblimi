// ============================================================================
// js/pengaturan-admin.js
// UI Khusus Administrator dengan 3 sub-tab CRUD langsung ke Supabase:
//   1. Kelola Toko / Cabang (tabel toko)
//   2. Kelola Metode Pembayaran & Dompet (tabel metode_pembayaran)
//   3. Pengaturan Global (tabel app_settings) + ganti password SHA-256
// ============================================================================

const _cfgState = {
  activeSubTab: 'toko', // 'toko' | 'metode' | 'global'
  tokoRows: [],
  metodeRows: [],
  settingsMap: {},
  isSaving: false
};

function _cfgEsc(v) {
  if (typeof escapeHtml === 'function') return escapeHtml(v);
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function _cfgAttr(v) {
  if (typeof escapeAttr === 'function') return escapeAttr(v);
  return _cfgEsc(v).replace(/`/g, '&#96;');
}
function _cfgToast(type, msg, dur = 2800) {
  if (typeof toast === 'function') toast(type, msg, dur);
  else console.log(`[pengaturan:${type}] ${msg}`);
}
function _cfgIsAdmin() {
  if (typeof isAdminMode !== 'undefined' && isAdminMode) return true;
  const shop = (typeof activeShopConfig !== 'undefined') ? activeShopConfig : null;
  return Boolean(shop && shop.is_admin);
}

async function _cfgSha256(plainText) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(plainText || '')));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function _cfgRefreshAppConfig() {
  if (typeof window.loadAppSettings === 'function') {
    await window.loadAppSettings({ force: true });
  }
  window.dispatchEvent(new CustomEvent('appConfigUpdated'));
}

async function showPengaturanAdmin(targetId = 'menu-container', subTab = null) {
  const container = document.getElementById(targetId || 'menu-container');
  if (!container) return;

  if (!_cfgIsAdmin()) {
    container.innerHTML = [
      '<div class="modern-card p-8 text-center space-y-2">',
      '  <div class="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto"><i data-lucide="shield-alert" class="w-6 h-6"></i></div>',
      '  <h2 class="text-base font-black text-slate-800">Akses Khusus Administrator</h2>',
      '  <p class="text-xs text-slate-500">Halaman pengaturan toko, dompet, dan konfigurasi global hanya dapat dibuka dalam mode Administrator.</p>',
      '</div>'
    ].join('\n');
    if (typeof refreshIcons === 'function') refreshIcons(container);
    return;
  }

  if (subTab) _cfgState.activeSubTab = subTab;
  await _cfgLoadAll();
  _renderPengaturanAdmin(container);
}

async function _cfgLoadAll() {
  if (!supabaseClient) return;
  try {
    const [tokoRes, metRes, setRes] = await Promise.all([
      supabaseClient.from('toko').select('*').order('urutan', { ascending: true }),
      supabaseClient.from('metode_pembayaran').select('*').order('urutan', { ascending: true }),
      supabaseClient.from('app_settings').select('*')
    ]);
    if (!tokoRes.error && Array.isArray(tokoRes.data)) _cfgState.tokoRows = tokoRes.data;
    if (!metRes.error && Array.isArray(metRes.data)) _cfgState.metodeRows = metRes.data;
    if (!setRes.error && Array.isArray(setRes.data)) {
      const map = {};
      setRes.data.forEach((r) => { if (r && r.key) map[r.key] = (r.value_json !== undefined ? r.value_json : r.value); });
      _cfgState.settingsMap = map;
    }
  } catch (err) {
    _cfgToast('error', err.message || 'Gagal memuat pengaturan.', 3500);
  }
}

function _renderPengaturanAdmin(container) {
  const tab = _cfgState.activeSubTab;
  const tabBtn = (id, label, icon) => {
    const active = tab === id;
    return `<button type="button" onclick="showPengaturanAdmin('menu-container', '${id}')" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-black transition-all ${active ? 'bg-slate-900 text-white shadow-sm' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'}"><i data-lucide="${icon}" class="w-3.5 h-3.5"></i><span>${label}</span></button>`;
  };

  let bodyHtml = '';
  if (tab === 'toko') bodyHtml = _cfgRenderTokoTab();
  else if (tab === 'metode') bodyHtml = _cfgRenderMetodeTab();
  else bodyHtml = _cfgRenderGlobalTab();

  container.innerHTML = [
    '<div id="section-pengaturan-admin" class="space-y-4">',
    '  <div class="modern-card p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">',
    '    <div>',
    '      <h2 class="text-base sm:text-lg font-black text-slate-800 flex items-center gap-2"><i data-lucide="settings-2" class="w-5 h-5 text-indigo-600"></i><span>Pengaturan Administrator</span></h2>',
    '      <p class="text-xs text-slate-500 mt-0.5">Seluruh perubahan disimpan langsung ke Supabase &amp; menyinkronkan perangkat lain</p>',
    '    </div>',
    '    <button type="button" onclick="paksaUpdateSemuaPerangkat()" class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-bold"><i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i><span>Paksa Update Perangkat</span></button>',
    '  </div>',
    `  <div class="flex flex-wrap gap-2">${tabBtn('toko', 'Kelola Toko / Cabang', 'store')}${tabBtn('metode', 'Metode Pembayaran & Dompet', 'wallet')}${tabBtn('global', 'Pengaturan Global', 'sliders')}</div>`,
    bodyHtml,
    '</div>'
  ].join('\n');

  if (typeof refreshIcons === 'function') refreshIcons(container);
}

// ============================================================================
// SUB-TAB 1: KELOLA TOKO / CABANG (VIA RPC BERVERIFIKASI SHA-256)
// ============================================================================
const _CFG_ADMIN_HASH_KEY = 'kasirvip_admin_sha256';

function _cfgReadAdminHash() {
  try { return String(sessionStorage.getItem(_CFG_ADMIN_HASH_KEY) || '').trim().toLowerCase(); } catch (_) { return ''; }
}

function _cfgSaveAdminHash(hash) {
  try {
    if (hash) sessionStorage.setItem(_CFG_ADMIN_HASH_KEY, String(hash).trim().toLowerCase());
    else sessionStorage.removeItem(_CFG_ADMIN_HASH_KEY);
  } catch (_) {}
}

async function _cfgPromptAdminHash(msg) {
  let plain = '';
  if (window.Swal) {
    const res = await window.Swal.fire({
      title: 'Konfirmasi Password Admin',
      text: msg || 'Masukkan password administrator untuk menyimpan perubahan.',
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

  const hash = String(await _cfgSha256(plain)).trim().toLowerCase();
  const check = await supabaseClient.rpc('verify_admin_password', { p_password_sha256: hash });
  if (check.error) {
    _cfgToast('error', check.error.message || 'Gagal verifikasi admin.');
    return null;
  }
  if (check.data !== true) {
    _cfgToast('error', 'Password administrator salah.');
    return null;
  }
  _cfgSaveAdminHash(hash);
  return hash;
}

async function _cfgCallAdminRpc(rpcName, buildParams) {
  if (!supabaseClient) return null;
  let hash = _cfgReadAdminHash();
  if (!hash) {
    hash = await _cfgPromptAdminHash('Masukkan password administrator untuk menjalankan perubahan ini.');
    if (!hash) return null;
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await supabaseClient.rpc(rpcName, buildParams(hash));
    if (res.error) {
      _cfgToast('error', res.error.message || ('RPC ' + rpcName + ' gagal.'), 4500);
      return null;
    }
    const data = res.data || {};
    if (data.ok === false && data.reason === 'UNAUTHORIZED' && attempt === 0) {
      _cfgSaveAdminHash('');
      hash = await _cfgPromptAdminHash('Sesi admin perlu verifikasi ulang. Masukkan password administrator.');
      if (!hash) return null;
      continue;
    }
    if (data.ok === false) {
      _cfgToast('error', data.message || data.reason || 'Operasi ditolak server.', 4500);
      return null;
    }
    return data;
  }
  return null;
}

function _cfgArrToCsv(val) {
  if (Array.isArray(val)) return val.join(', ');
  if (val === null || val === undefined) return '';
  return String(val);
}

function _cfgCsvToArr(raw) {
  const t = String(raw || '').trim();
  if (!t) return [];
  if (t.startsWith('[')) {
    try {
      const parsed = JSON.parse(t);
      if (Array.isArray(parsed)) return parsed.map((x) => String(x || '').trim()).filter(Boolean);
    } catch (_) {}
  }
  return t.split(',').map((s) => s.trim()).filter(Boolean);
}

function _cfgRenderTokoTab() {
  const rows = _cfgState.tokoRows.map((t) => {
    const aktif = t.is_aktif !== false;
    const isAdminRow = Boolean(t.is_admin);
    const subParts = [t.alamat || '-'];
    if (t.nama && t.nama !== t.label_tampil) subParts.push('nama: ' + t.nama);
    const logoUrl = String(t.logo_url || '').trim();
    const isWebpLogo = /^data:image\/webp/i.test(logoUrl);
    if (logoUrl) subParts.push(isWebpLogo ? 'logo WebP' : 'logo kustom');
    const safeCardLogo = /^(data:image\/|https?:\/\/|[^:]+$)/i.test(logoUrl) ? logoUrl : '';
    const thumbHtml = safeCardLogo
      ? '<div class="w-10 h-10 rounded-xl bg-slate-100 border border-slate-200 overflow-hidden shrink-0 flex items-center justify-center p-0.5"><img src="' + _cfgAttr(safeCardLogo) + '" alt="Logo" class="w-full h-full object-contain" onerror="this.style.display=\'none\'"></div>'
      : '<div class="w-10 h-10 rounded-xl bg-slate-100 border border-slate-200 shrink-0 flex items-center justify-center text-slate-400"><i data-lucide="store" class="w-4 h-4"></i></div>';

    return [
      '<div class="modern-card p-4 space-y-2">',
      '  <div class="flex items-start justify-between gap-2">',
      '    <div class="flex items-start gap-2.5 min-w-0">',
      '      ' + thumbHtml,
      '      <div class="min-w-0">',
      '        <p class="text-sm font-black text-slate-800">' + _cfgEsc(t.label_tampil || t.nama || t.kode) + ' <span class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">' + _cfgEsc(t.kode) + '</span>' + (isAdminRow ? ' <span class="text-[9px] font-black px-1.5 py-0.5 rounded bg-slate-800 text-white uppercase">Admin</span>' : '') + '</p>',
      '        <p class="text-[11px] text-slate-500 mt-0.5 break-words">' + _cfgEsc(subParts.join(' | ')) + '</p>',
      '      </div>',
      '    </div>',
      '    <span class="px-2 py-0.5 rounded-full text-[10px] font-black shrink-0 ' + (aktif ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-500') + '">' + (aktif ? 'AKTIF' : 'NONAKTIF') + '</span>',
      '  </div>',
      '  <div class="flex flex-wrap gap-1 text-[10px] font-bold">',
      '    <span class="px-2 py-0.5 rounded bg-slate-100 text-slate-600">Urutan: ' + (t.urutan ?? 0) + '</span>',
      '    <span class="px-2 py-0.5 rounded bg-blue-50 text-blue-700">Cash: ' + _cfgEsc(t.default_cash_metode || '-') + '</span>',
      t.pakai_mode_pintas ? '    <span class="px-2 py-0.5 rounded bg-amber-50 text-amber-700">Mode Pintas</span>' : '',
      (t.tampilkan_jenis_orderan !== false) ? '    <span class="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700">Jenis Orderan: On</span>' : '    <span class="px-2 py-0.5 rounded bg-slate-100 text-slate-500">Jenis Orderan: Off</span>',
      t.tampilkan_bendahara ? '    <span class="px-2 py-0.5 rounded bg-purple-50 text-purple-700">Bendahara</span>' : '',
      '  </div>',
      '  <div class="flex flex-wrap justify-end gap-1.5 pt-1">',
      (!isAdminRow ? '    <button type="button" onclick="_cfgDeleteToko(\'' + _cfgAttr(t.kode) + '\')" class="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-bold">Hapus</button>' : ''),
      (!isAdminRow ? '    <button type="button" onclick="_cfgToggleTokoAktif(\'' + _cfgAttr(t.kode) + '\', ' + (!aktif) + ')" class="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold">' + (aktif ? 'Nonaktifkan' : 'Aktifkan') + '</button>' : ''),
      '    <button type="button" onclick="_cfgEditTokoForm(\'' + _cfgAttr(t.kode) + '\')" class="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-700 text-white text-[11px] font-bold">Edit</button>',
      '  </div>',
      '</div>'
    ].join('\n');
  }).join('\n');

  return [
    '<div class="space-y-3">',
    '  <div class="flex justify-end"><button type="button" onclick="_cfgEditTokoForm(null)" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black"><i data-lucide="plus" class="w-4 h-4"></i><span>Tambah Cabang</span></button></div>',
    '  <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">' + (rows || '<div class="modern-card p-6 text-center text-xs text-slate-400">Belum ada data cabang.</div>') + '</div>',
    '</div>'
  ].join('\n');
}

async function _cfgToggleTokoAktif(kode, nextVal) {
  const res = await _cfgCallAdminRpc('admin_toggle_toko_aktif', (hash) => ({
    p_admin_sha256: hash,
    p_kode: kode,
    p_is_aktif: Boolean(nextVal)
  }));
  if (!res) return;
  _cfgToast('success', 'Cabang ' + kode + ' ' + (nextVal ? 'diaktifkan' : 'dinonaktifkan') + '.');
  await _cfgRefreshAppConfig();
  showPengaturanAdmin('menu-container', 'toko');
}

async function _cfgDeleteToko(kode) {
  const row = _cfgState.tokoRows.find((r) => String(r.kode) === String(kode));
  const label = row ? (row.label_tampil || row.nama || row.kode) : kode;

  if (window.Swal) {
    const ask = await window.Swal.fire({
      icon: 'warning',
      title: 'Hapus Permanen Cabang?',
      html: 'Cabang <b>' + _cfgEsc(label) + '</b> (<code>' + _cfgEsc(kode) + '</code>) akan dihapus dari tabel <code>toko</code>.<br><span class="text-xs text-slate-500">Jika cabang sudah pernah dipakai di riwayat transaksi, lebih aman gunakan <b>Nonaktifkan</b>.</span>',
      showCancelButton: true,
      confirmButtonText: 'Ya, Hapus',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#e11d48'
    });
    if (!ask.isConfirmed) return;
  } else if (!window.confirm('Hapus permanen cabang ' + label + ' (' + kode + ')?')) {
    return;
  }

  const res = await _cfgCallAdminRpc('admin_delete_toko', (hash) => ({
    p_admin_sha256: hash,
    p_kode: kode
  }));
  if (!res) return;
  _cfgToast('success', 'Cabang ' + kode + ' dihapus.');
  await _cfgRefreshAppConfig();
  showPengaturanAdmin('menu-container', 'toko');
}

function _cfgFormatBytes(bytes) {
  const b = Math.max(0, Number(bytes || 0));
  if (b < 1024) return b + ' B';
  return (b / 1024).toFixed(b < 10240 ? 1 : 0) + ' KB';
}

function _cfgSafeLogoSrc(raw) {
  const s = String(raw || '').trim();
  return /^(data:image\/|https?:\/\/|[^:]+$)/i.test(s) ? s : '';
}

function _cfgUpdateTokoLogoPreview(rawUrl, infoText = '', tone = 'slate') {
  const box = document.getElementById('tk-logo-preview');
  const info = document.getElementById('tk-logo-info');
  const btnClear = document.getElementById('tk-logo-clear-btn');
  const safeSrc = _cfgSafeLogoSrc(rawUrl);

  if (box) {
    if (safeSrc) {
      box.innerHTML = '';
      const img = document.createElement('img');
      img.src = safeSrc;
      img.alt = 'Preview logo';
      img.className = 'w-full h-full object-contain';
      img.onerror = () => {
        box.innerHTML = '<i data-lucide="image-off" class="w-5 h-5 text-rose-400"></i>';
        if (typeof refreshIcons === 'function') refreshIcons(box);
      };
      box.appendChild(img);
    } else {
      box.innerHTML = '<i data-lucide="image" class="w-5 h-5 text-slate-400"></i>';
      if (typeof refreshIcons === 'function') refreshIcons(box);
    }
  }
  if (btnClear) btnClear.classList.toggle('hidden', !String(rawUrl || '').trim());
  if (info) {
    const toneCls = tone === 'emerald'
      ? 'text-emerald-700'
      : (tone === 'amber' ? 'text-amber-700' : (tone === 'rose' ? 'text-rose-600' : 'text-slate-500'));
    info.className = 'text-[10px] font-medium mt-1 ' + toneCls;
    info.textContent = infoText || '';
  }
}

function _cfgCanvasToBlob(canvas, mime, quality) {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob((blob) => resolve(blob || null), mime, quality);
    } else {
      try {
        const dUrl = canvas.toDataURL(mime, quality);
        const parts = dUrl.split(',');
        const bin = atob(parts[1] || '');
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        const matched = (parts[0].match(/:(.*?);/) || [])[1] || mime;
        resolve(new Blob([arr], { type: matched }));
      } catch (_) {
        resolve(null);
      }
    }
  });
}

function _cfgBlobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Gagal membaca hasil konversi gambar.'));
    reader.readAsDataURL(blob);
  });
}

async function _cfgConvertImageToWebp(file, maxSide = 256) {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('File gambar tidak dapat dibaca. Gunakan PNG, JPG, atau WebP.'));
      el.src = objectUrl;
    });

    const natW = img.naturalWidth || img.width || 0;
    const natH = img.naturalHeight || img.height || 0;
    if (!natW || !natH) throw new Error('Dimensi gambar tidak valid.');

    const limit = Math.max(64, Math.min(512, Number(maxSide) || 256));
    const scale = Math.min(limit / natW, limit / natH, 1);
    const targetW = Math.max(1, Math.round(natW * scale));
    const targetH = Math.max(1, Math.round(natH * scale));

    // Step-down resize agar tepi logo tetap tajam saat gambar sumber sangat besar
    let srcCanvas = img;
    let curW = natW;
    let curH = natH;
    while (curW * 0.5 > targetW && curH * 0.5 > targetH) {
      curW = Math.max(targetW, Math.round(curW * 0.5));
      curH = Math.max(targetH, Math.round(curH * 0.5));
      const tmp = document.createElement('canvas');
      tmp.width = curW;
      tmp.height = curH;
      const tCtx = tmp.getContext('2d');
      tCtx.imageSmoothingEnabled = true;
      tCtx.imageSmoothingQuality = 'high';
      tCtx.drawImage(srcCanvas, 0, 0, curW, curH);
      srcCanvas = tmp;
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(srcCanvas, 0, 0, targetW, targetH);

    const qualities = [0.85, 0.76, 0.68, 0.58, 0.48];
    const targetMaxBytes = 28 * 1024;
    let bestBlob = null;
    let usedQuality = qualities[0];
    for (const q of qualities) {
      const blob = await _cfgCanvasToBlob(canvas, 'image/webp', q);
      if (!blob) throw new Error('Konversi gambar di browser gagal.');
      bestBlob = blob;
      usedQuality = q;
      if (blob.type !== 'image/webp' || blob.size <= targetMaxBytes) break;
    }

    const dataUrl = await _cfgBlobToDataUrl(bestBlob);
    return {
      dataUrl,
      width: targetW,
      height: targetH,
      bytes: bestBlob.size,
      origBytes: file.size,
      mime: bestBlob.type,
      quality: usedQuality
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function _cfgOnTokoLogoFileChange(inputEl) {
  const file = inputEl?.files?.[0];
  if (!file) return;
  if (!String(file.type || '').startsWith('image/')) {
    _cfgToast('warning', 'Pilih file gambar (PNG, JPG, WebP, dll.).');
    inputEl.value = '';
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    _cfgToast('warning', 'Ukuran file terlalu besar (maks. 10 MB).');
    inputEl.value = '';
    return;
  }

  const maxSide = parseInt(document.getElementById('tk-logo-size')?.value || '256', 10) || 256;
  const saveBtn = document.querySelector('#adm-modal-footer button:last-child');
  if (saveBtn) saveBtn.disabled = true;
  _cfgUpdateTokoLogoPreview(document.getElementById('tk-logo')?.value || '', 'Mengonversi gambar ke WebP...', 'slate');

  try {
    const res = await _cfgConvertImageToWebp(file, maxSide);
    const isWebp = res.mime === 'image/webp' && /^data:image\/webp/i.test(res.dataUrl);

    if (res.bytes > 120 * 1024) {
      _cfgToast('warning', 'Hasil kompresi masih besar (' + _cfgFormatBytes(res.bytes) + '). Coba pilih resolusi 128 atau 192 px.', 4500);
    }

    const hiddenEl = document.getElementById('tk-logo');
    const manualEl = document.getElementById('tk-logo-url-manual');
    if (hiddenEl) hiddenEl.value = res.dataUrl;
    if (manualEl) manualEl.value = '';

    const savedPct = res.origBytes > 0 ? Math.max(0, Math.round((1 - res.bytes / res.origBytes) * 100)) : 0;
    const msg = (isWebp ? 'WebP siap disimpan: ' : 'Fallback PNG (browser tidak mendukung WebP): ')
      + res.width + 'x' + res.height + ' px | '
      + _cfgFormatBytes(res.origBytes) + ' -> ' + _cfgFormatBytes(res.bytes)
      + (savedPct > 0 ? ' (-' + savedPct + '%)' : '')
      + '. Klik Simpan Cabang.';

    _cfgUpdateTokoLogoPreview(res.dataUrl, msg, isWebp ? 'emerald' : 'amber');
    _cfgToast(isWebp ? 'success' : 'warning', isWebp ? 'Logo dikonversi ke WebP (' + _cfgFormatBytes(res.bytes) + '). Klik Simpan Cabang.' : 'Browser fallback ke PNG (' + _cfgFormatBytes(res.bytes) + '). Klik Simpan Cabang.', 3500);
  } catch (err) {
    _cfgUpdateTokoLogoPreview(document.getElementById('tk-logo')?.value || '', err.message || 'Gagal mengonversi logo.', 'rose');
    _cfgToast('error', err.message || 'Gagal mengonversi logo.', 4000);
  } finally {
    if (saveBtn) saveBtn.disabled = false;
    inputEl.value = '';
  }
}

function _cfgOnTokoLogoManualInput(val) {
  const clean = String(val || '').trim();
  const hiddenEl = document.getElementById('tk-logo');
  if (hiddenEl) hiddenEl.value = clean;
  _cfgUpdateTokoLogoPreview(
    clean,
    clean ? 'Menggunakan URL/path manual. Klik Simpan Cabang untuk menerapkan.' : 'Logo dikosongkan. Nota akan memakai inisial cabang.',
    'slate'
  );
}

function _cfgClearTokoLogo() {
  const hiddenEl = document.getElementById('tk-logo');
  const manualEl = document.getElementById('tk-logo-url-manual');
  const fileEl = document.getElementById('tk-logo-file');
  if (hiddenEl) hiddenEl.value = '';
  if (manualEl) manualEl.value = '';
  if (fileEl) fileEl.value = '';
  _cfgUpdateTokoLogoPreview('', 'Logo akan dihapus saat Anda menekan Simpan Cabang.', 'amber');
}

function _cfgBuildTokoCashOptionsHtml(selectedVal) {
  const cur = String(selectedVal || '').trim();
  const curLow = cur.toLowerCase();
  const cashRows = (_cfgState.metodeRows || []).filter((m) => (
    m && String(m.nama_db || '').trim() && String(m.tipe || '').trim().toLowerCase() === 'cash'
  ));

  const opts = [];
  let matched = false;

  cashRows.forEach((m) => {
    const db = String(m.nama_db || '').trim();
    const lbl = String(m.label_tampil || db).trim();
    const isAktif = m.is_aktif !== false;
    const isSel = Boolean(curLow && db.toLowerCase() === curLow);
    if (!isAktif && !isSel) return;
    if (isSel) matched = true;
    const disp = (lbl && lbl.toLowerCase() !== db.toLowerCase()) ? (lbl + ' (' + db + ')') : db;
    const suffix = isAktif ? '' : ' (nonaktif)';
    opts.push('<option value="' + _cfgAttr(db) + '"' + (isSel ? ' selected' : '') + '>' + _cfgEsc(disp + suffix) + '</option>');
  });

  if (cur && !matched) {
    opts.push('<option value="' + _cfgAttr(cur) + '" selected>' + _cfgEsc(cur + ' (di luar daftar cash aktif)') + '</option>');
  }

  return opts.join('');
}

function _cfgBuildSaldoKeysCheckboxHtml(currentKeys) {
  const normKeys = Array.isArray(currentKeys)
    ? currentKeys.map((k) => String(k || '').trim()).filter(Boolean)
    : _cfgCsvToArr(currentKeys);
  const selectedLow = new Set(normKeys.map((k) => k.toLowerCase()));
  const matchedLow = new Set();
  const renderedKeys = new Set();
  const items = [];

  (_cfgState.metodeRows || []).forEach((m) => {
    if (!m || !m.punya_dompet_saldo) return;
    const db = String(m.nama_db || '').trim();
    const fKey = String(m.saldo_field_key || '').trim();
    const keyVal = fKey || db;
    if (!keyVal) return;

    const kLow = keyVal.toLowerCase();
    if (renderedKeys.has(kLow)) return;
    renderedKeys.add(kLow);

    const fLow = fKey.toLowerCase();
    const dLow = db.toLowerCase();
    const isChecked = Boolean((fLow && selectedLow.has(fLow)) || (dLow && selectedLow.has(dLow)));
    if (isChecked) {
      if (fLow) matchedLow.add(fLow);
      if (dLow) matchedLow.add(dLow);
    }

    const title = String(m.label_tampil || db || keyVal).trim();
    const isAktif = m.is_aktif !== false;
    const badges = [];
    if (m.is_bendahara) badges.push('<span class="px-1.5 py-0.5 rounded bg-purple-100 text-purple-700 text-[9px] font-bold">Bendahara</span>');
    if (!isAktif) badges.push('<span class="px-1.5 py-0.5 rounded bg-slate-200 text-slate-600 text-[9px] font-bold">Nonaktif</span>');

    items.push(
      '<label class="flex items-start gap-2 p-2 rounded-lg border border-slate-200 bg-white hover:border-indigo-300 cursor-pointer transition-colors">' +
        '<input type="checkbox" class="tk-saldo-key-cb mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" value="' + _cfgAttr(keyVal) + '"' + (isChecked ? ' checked' : '') + '>' +
        '<span class="min-w-0 leading-tight">' +
          '<span class="block text-[11px] font-bold text-slate-700 break-words">' + _cfgEsc(title) + '</span>' +
          '<span class="flex flex-wrap items-center gap-1 mt-0.5">' +
            '<code class="text-[9px] font-mono text-slate-500">' + _cfgEsc(keyVal) + '</code>' +
            badges.join('') +
          '</span>' +
        '</span>' +
      '</label>'
    );
  });

  normKeys.forEach((k) => {
    const kLow = k.toLowerCase();
    if (matchedLow.has(kLow) || renderedKeys.has(kLow)) return;
    renderedKeys.add(kLow);
    items.push(
      '<label class="flex items-start gap-2 p-2 rounded-lg border border-amber-200 bg-amber-50/70 cursor-pointer">' +
        '<input type="checkbox" class="tk-saldo-key-cb mt-0.5 rounded border-amber-400 text-amber-600 focus:ring-amber-500" value="' + _cfgAttr(k) + '" checked>' +
        '<span class="min-w-0 leading-tight">' +
          '<span class="block text-[11px] font-bold text-amber-900 break-words">' + _cfgEsc(k) + '</span>' +
          '<span class="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[9px] font-bold">Kustom / di luar daftar dompet</span>' +
        '</span>' +
      '</label>'
    );
  });

  if (!items.length) {
    return '<p class="text-[11px] text-slate-400 italic col-span-full py-1">Belum ada dompet saldo terdaftar di Metode Pembayaran &amp; Dompet.</p>';
  }
  return items.join('');
}

function _cfgToggleAllSaldoKeys(checked) {
  document.querySelectorAll('#tk-saldo-keys-wrap .tk-saldo-key-cb').forEach((el) => {
    el.checked = Boolean(checked);
  });
}

function _cfgReadSelectedSaldoKeys() {
  const out = [];
  const seen = new Set();
  document.querySelectorAll('#tk-saldo-keys-wrap .tk-saldo-key-cb:checked').forEach((el) => {
    const v = String(el.value || '').trim();
    const lk = v.toLowerCase();
    if (v && !seen.has(lk)) {
      seen.add(lk);
      out.push(v);
    }
  });
  return out;
}

function _cfgEditTokoForm(kode) {
  const t = kode ? _cfgState.tokoRows.find((r) => String(r.kode) === String(kode)) : null;
  const curLogo = String(t?.logo_url || '').trim();
  const curIsData = /^data:image\//i.test(curLogo);
  const curSafeLogo = _cfgSafeLogoSrc(curLogo);
  const curEstBytes = curIsData ? Math.round(((curLogo.split(',')[1] || '').length * 3) / 4) : 0;
  const curInfo = curIsData
    ? 'Logo WebP/gambar tersimpan di Supabase (~' + _cfgFormatBytes(curEstBytes) + ').'
    : (curLogo ? 'Path/URL aktif: ' + curLogo : 'Belum ada logo kustom.');
  if (typeof _ensureAdminModalHost === 'function') _ensureAdminModalHost();
  document.getElementById('adm-modal-title').innerHTML = t ? ('Edit Cabang (' + _cfgEsc(t.kode) + ')') : 'Tambah Cabang Baru';
  document.getElementById('adm-modal-body').innerHTML = [
    '<div class="grid grid-cols-2 gap-2.5">',
    '  <div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Kode *</label><input id="tk-kode" value="' + _cfgAttr(t?.kode || '') + '" ' + (t ? 'readonly' : '') + ' class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold uppercase"></div>',
    '  <div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Inisial</label><input id="tk-inisial" value="' + _cfgAttr(t?.inisial || '') + '" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold uppercase"></div>',
    '</div>',
    '<div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">',
    '  <div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Label Tampil *</label><input id="tk-label" value="' + _cfgAttr(t?.label_tampil || '') + '" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold"></div>',
    '  <div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Nama Internal (sesi/riwayat)</label><input id="tk-nama" value="' + _cfgAttr(t?.nama || t?.label_tampil || '') + '" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"></div>',
    '</div>',
    '<div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Alamat</label><input id="tk-alamat" value="' + _cfgAttr(t?.alamat || '') + '" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"></div>',
    '<div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Tagline Nota</label><input id="tk-tagline" value="' + _cfgAttr(t?.tagline_nota || 'Digital Printing & Advertising') + '" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"></div>',
    '<div class="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">',
    '  <div class="flex items-start gap-3">',
    '    <div id="tk-logo-preview" class="w-14 h-14 rounded-xl bg-white border border-slate-200 flex items-center justify-center overflow-hidden shrink-0 p-1">' + (curSafeLogo ? '<img src="' + _cfgAttr(curSafeLogo) + '" alt="Preview logo" class="w-full h-full object-contain">' : '<i data-lucide="image" class="w-5 h-5 text-slate-400"></i>') + '</div>',
    '    <div class="flex-1 min-w-0">',
    '      <label class="block text-[10px] font-bold uppercase text-slate-600 mb-1.5">Logo Toko / Nota (Auto WebP)</label>',
    '      <div class="flex flex-wrap items-center gap-1.5">',
    '        <label class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold cursor-pointer"><i data-lucide="upload" class="w-3.5 h-3.5"></i><span>Upload Logo</span><input type="file" id="tk-logo-file" accept="image/*" class="hidden" onchange="_cfgOnTokoLogoFileChange(this)"></label>',
    '        <select id="tk-logo-size" class="px-2 py-1.5 rounded-lg bg-white border border-slate-200 text-[11px] font-bold text-slate-700 outline-none" title="Resolusi maksimal saat unggah"><option value="128">128 px</option><option value="192">192 px</option><option value="256" selected>256 px</option></select>',
    '        <button type="button" id="tk-logo-clear-btn" onclick="_cfgClearTokoLogo()" class="' + (curLogo ? '' : 'hidden ') + 'px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 text-[11px] font-bold">Hapus</button>',
    '      </div>',
    '      <p id="tk-logo-info" class="text-[10px] font-medium mt-1 text-slate-500">' + _cfgEsc(curInfo) + '</p>',
    '    </div>',
    '  </div>',
    '  <input type="hidden" id="tk-logo" value="' + _cfgAttr(curLogo) + '">',
    '  <div><label class="block text-[9px] font-bold uppercase text-slate-400 mb-1">Atau URL / Path Logo Manual (opsional)</label><input id="tk-logo-url-manual" value="' + _cfgAttr(curIsData ? '' : curLogo) + '" oninput="_cfgOnTokoLogoManualInput(this.value)" placeholder="https://... atau icon-512x512.png" class="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-[11px] font-mono outline-none focus:ring-2 focus:ring-indigo-400"></div>',
    '</div>',
    '<div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Ikon Lucide (jika tanpa inisial)</label><input id="tk-ikon" value="' + _cfgAttr(t?.ikon_lucide || '') + '" placeholder="store / lock" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"></div>',
    '<div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Metode Cash Default</label><select id="tk-cash" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold outline-none focus:ring-2 focus:ring-indigo-500">' + _cfgBuildTokoCashOptionsHtml(t?.default_cash_metode || '') + '</select></div>',
    '<div class="grid grid-cols-2 gap-2.5">',
    '  <div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Warna</label><input id="tk-warna" value="' + _cfgAttr(t?.warna || 'blue') + '" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"></div>',
    '  <div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Urutan</label><input type="number" id="tk-urutan" value="' + Number(t?.urutan ?? 10) + '" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"></div>',
    '</div>',
    '<div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Filter Kategori Keys (pisah koma)</label><input id="tk-kat-filter" value="' + _cfgAttr(_cfgArrToCsv(t?.filter_kategori_keys)) + '" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"></div>',
    '<div class="space-y-1.5"><div class="flex flex-wrap items-center justify-between gap-2"><label class="block text-[10px] font-bold uppercase text-slate-500">Saldo Tampil di Header</label><div class="flex items-center gap-2 text-[10px] font-bold"><button type="button" onclick="_cfgToggleAllSaldoKeys(true)" class="text-indigo-600 hover:underline">Pilih semua</button><span class="text-slate-300">|</span><button type="button" onclick="_cfgToggleAllSaldoKeys(false)" class="text-slate-500 hover:underline">Kosongkan</button></div></div><div id="tk-saldo-keys-wrap" class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 p-2 rounded-xl bg-slate-50 border border-slate-200">' + _cfgBuildSaldoKeysCheckboxHtml(t?.saldo_tampil_keys) + '</div><p class="text-[10px] text-slate-400">Kosongkan semua centang untuk menampilkan semua dompet aktif. Dompet bendahara juga mengikuti centang Bendahara di bawah.</p></div>',
    '<div class="flex flex-wrap gap-3 pt-1 text-xs font-bold text-slate-700">',
    '  <label class="flex items-center gap-1.5"><input type="checkbox" id="tk-transaksi" ' + ((t ? t.bisa_transaksi !== false : true) ? 'checked' : '') + '><span>Bisa Transaksi</span></label>',
    '  <label class="flex items-center gap-1.5"><input type="checkbox" id="tk-pintas" ' + (t?.pakai_mode_pintas ? 'checked' : '') + '><span>Pakai Mode Pintas</span></label>',
    '  <label class="flex items-center gap-1.5"><input type="checkbox" id="tk-def-pintas" ' + (t?.default_mode_pintas ? 'checked' : '') + '><span>Default Mode Pintas</span></label>',
    '  <label class="flex items-center gap-1.5" title="Jika tidak dicentang, input Jenis Orderan disembunyikan di form penjualan dan modal konfirmasi."><input type="checkbox" id="tk-jenis" ' + ((t ? t.tampilkan_jenis_orderan !== false : true) ? 'checked' : '') + '><span>Tampilkan Jenis Orderan</span></label>',
    '  <label class="flex items-center gap-1.5"><input type="checkbox" id="tk-inisial-pel" ' + ((t ? t.pakai_inisial_pelanggan !== false : true) ? 'checked' : '') + '><span>Inisial Pelanggan</span></label>',
    '  <label class="flex items-center gap-1.5"><input type="checkbox" id="tk-bend" ' + ((t ? t.tampilkan_bendahara !== false : true) ? 'checked' : '') + '><span>Bendahara</span></label>',
    '  <label class="flex items-center gap-1.5"><input type="checkbox" id="tk-resi" ' + (t?.format_judul_resi ? 'checked' : '') + '><span>Judul Resi</span></label>',
    '  <label class="flex items-center gap-1.5"><input type="checkbox" id="tk-hidden" ' + (t?.lihat_kata_tersembunyi ? 'checked' : '') + '><span>Lihat Tersembunyi</span></label>',
    '</div>'
  ].join('\n');
  document.getElementById('adm-modal-footer').innerHTML = [
    '<button type="button" onclick="_admCloseModal()" class="px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold">Batal</button>',
    '<button type="button" onclick="_cfgSaveToko()" class="flex-1 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-black">Simpan Cabang</button>'
  ].join('\n');
  if (typeof _admOpenModal === 'function') _admOpenModal();
}

async function _cfgSaveToko() {
  const kode = String(document.getElementById('tk-kode')?.value || '').trim().toUpperCase();
  const label = String(document.getElementById('tk-label')?.value || '').trim();
  const nama = String(document.getElementById('tk-nama')?.value || label).trim();
  if (!kode || !label) { _cfgToast('warning', 'Kode dan Label Tampil wajib diisi.'); return; }
  const defaultCashMetode = String(document.getElementById('tk-cash')?.value || '').trim();
  if (!defaultCashMetode) { _cfgToast('warning', 'Metode Cash Default wajib dipilih. Pastikan minimal ada satu metode pembayaran aktif.'); return; }
  const _prevToko = (Array.isArray(_cfgState?.tokoRows) ? _cfgState.tokoRows : []).find((x) => String(x?.kode || '').trim().toUpperCase() === kode);
  const preservedLabelCashSaldo = String(_prevToko?.label_cash_saldo || 'M:').trim() || 'M:';

  const payload = {
    kode: kode,
    label_tampil: label,
    nama: nama || label,
    alamat: String(document.getElementById('tk-alamat')?.value || '').trim(),
    tagline_nota: String(document.getElementById('tk-tagline')?.value || 'Digital Printing & Advertising').trim(),
    logo_url: String(document.getElementById('tk-logo')?.value || '').trim() || null,
    inisial: String(document.getElementById('tk-inisial')?.value || '').trim().toUpperCase() || null,
    ikon_lucide: String(document.getElementById('tk-ikon')?.value || '').trim() || null,
    default_cash_metode: defaultCashMetode,
    label_cash_saldo: preservedLabelCashSaldo,
    warna: String(document.getElementById('tk-warna')?.value || 'blue').trim(),
    urutan: parseInt(document.getElementById('tk-urutan')?.value || '10', 10) || 10,
    filter_kategori_keys: _cfgCsvToArr(document.getElementById('tk-kat-filter')?.value),
    saldo_tampil_keys: _cfgReadSelectedSaldoKeys(),
    bisa_transaksi: Boolean(document.getElementById('tk-transaksi')?.checked),
    pakai_mode_pintas: Boolean(document.getElementById('tk-pintas')?.checked),
    default_mode_pintas: Boolean(document.getElementById('tk-def-pintas')?.checked),
    tampilkan_jenis_orderan: Boolean(document.getElementById('tk-jenis')?.checked),
    pakai_inisial_pelanggan: Boolean(document.getElementById('tk-inisial-pel')?.checked),
    tampilkan_bendahara: Boolean(document.getElementById('tk-bend')?.checked),
    format_judul_resi: Boolean(document.getElementById('tk-resi')?.checked),
    lihat_kata_tersembunyi: Boolean(document.getElementById('tk-hidden')?.checked)
  };

  const res = await _cfgCallAdminRpc('admin_upsert_toko', (hash) => ({
    p_admin_sha256: hash,
    p_payload: payload
  }));
  if (!res) return;
  if (typeof _admCloseModal === 'function') _admCloseModal();
  _cfgToast('success', 'Cabang ' + label + ' tersimpan.');
  await _cfgRefreshAppConfig();
  showPengaturanAdmin('menu-container', 'toko');
}

// ============================================================================
// SUB-TAB 2: KELOLA METODE PEMBAYARAN & DOMPET
// ============================================================================
const _CFG_MIN_METODE_COUNT = 4;

function _cfgIsProtectedMetode(m) {
  if (!m) return true;
  const lockedNames = new Set(['kas bendahara', 'shopee', 'rekening']);
  const lockedSaldoKeys = new Set(['bendahara', 'bank']);
  const db = String(m.nama_db || '').trim().toLowerCase();
  const lbl = String(m.label_tampil || '').trim().toLowerCase();
  const sk = String(m.saldo_field_key || '').trim().toLowerCase();
  return lockedNames.has(db) || lockedNames.has(lbl) || lockedSaldoKeys.has(sk);
}

function _cfgRenderMetodeTab() {
  const totalMetode = Array.isArray(_cfgState.metodeRows) ? _cfgState.metodeRows.length : 0;
  const canDeleteAny = totalMetode > _CFG_MIN_METODE_COUNT;
  const rows = _cfgState.metodeRows.map((m) => {
    const aktif = m.is_aktif !== false;
    const isProtected = _cfgIsProtectedMetode(m);
    const deleteActionHtml = isProtected
      ? '    <span class="px-2.5 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-400 text-[11px] font-bold select-none" title="Kas Bendahara, Shopee, dan Rekening tidak dapat dihapus.">Terkunci</span>'
      : (canDeleteAny
          ? '    <button type="button" onclick="_cfgDeleteMetode(\'' + _cfgAttr(m.nama_db) + '\')" class="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-bold">Hapus</button>'
          : '    <button type="button" disabled class="px-3 py-1.5 rounded-xl bg-slate-100 text-slate-400 text-[11px] font-bold cursor-not-allowed" title="Penghapusan dikunci karena hanya tersisa ' + totalMetode + ' dompet (minimal ' + _CFG_MIN_METODE_COUNT + ').">Hapus</button>');
    return [
      '<div class="modern-card p-4 space-y-2">',
      '  <div class="flex items-start justify-between gap-2">',
      '    <div>',
      '      <p class="text-sm font-black text-slate-800">' + _cfgEsc(m.label_tampil || m.nama_db) + ' <span class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">' + _cfgEsc(m.nama_db) + '</span></p>',
      '      <p class="text-[11px] font-mono text-slate-500 mt-0.5">saldo_field_key: <b>' + _cfgEsc(m.saldo_field_key || '-') + '</b> | Tipe: ' + _cfgEsc(m.tipe || '-') + '</p>',
      '    </div>',
      '    <span class="px-2 py-0.5 rounded-full text-[10px] font-black ' + (aktif ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-500') + '">' + (aktif ? 'AKTIF' : 'NONAKTIF') + '</span>',
      '  </div>',
      '  <div class="flex flex-wrap gap-1 text-[10px] font-bold">',
      m.butuh_referensi ? '    <span class="px-2 py-0.5 rounded bg-amber-100 text-amber-800">Butuh Referensi</span>' : '',
      m.is_bendahara ? '    <span class="px-2 py-0.5 rounded bg-purple-100 text-purple-800">Bendahara</span>' : '',
      '    <span class="px-2 py-0.5 rounded bg-slate-100 text-slate-600">Urutan: ' + (m.urutan ?? 0) + '</span>',
      '  </div>',
      '  <div class="flex flex-wrap justify-end items-center gap-1.5 pt-1">',
      deleteActionHtml,
      '    <button type="button" onclick="_cfgToggleMetodeAktif(\'' + _cfgAttr(m.nama_db) + '\', ' + (!aktif) + ')" class="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold">' + (aktif ? 'Nonaktifkan' : 'Aktifkan') + '</button>',
      '    <button type="button" onclick="_cfgEditMetodeForm(\'' + _cfgAttr(m.nama_db) + '\')" class="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-700 text-white text-[11px] font-bold">Edit</button>',
      '  </div>',
      '</div>'
    ].join('\n');
  }).join('\n');

  return [
    '<div class="space-y-3">',
    '  <div class="flex flex-wrap items-center justify-between gap-2">',
    '    <p class="text-[11px] font-medium ' + (canDeleteAny ? 'text-slate-500' : 'text-amber-700') + '">Tersisa <b>' + totalMetode + '</b> dompet (min. ' + _CFG_MIN_METODE_COUNT + '). Dompet <b>Kas Bendahara</b>, <b>Shopee</b>, dan <b>Rekening</b> terkunci permanen.' + (!canDeleteAny ? ' Penghapusan sementara dikunci.' : '') + '</p>',
    '    <button type="button" onclick="_cfgEditMetodeForm(null)" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black"><i data-lucide="plus" class="w-4 h-4"></i><span>Tambah Dompet</span></button>',
    '  </div>',
    '  <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">' + (rows || '<div class="modern-card p-6 text-center text-xs text-slate-400">Belum ada metode pembayaran.</div>') + '</div>',
    '</div>'
  ].join('\n');
}

async function _cfgToggleMetodeAktif(namaDb, nextVal) {
  const res = await _cfgCallAdminRpc('admin_toggle_metode_aktif', (hash) => ({
    p_admin_sha256: hash,
    p_nama_db: namaDb,
    p_is_aktif: Boolean(nextVal)
  }));
  if (!res) return;
  _cfgToast('success', 'Metode ' + namaDb + ' ' + (nextVal ? 'diaktifkan' : 'dinonaktifkan') + '.');
  await _cfgRefreshAppConfig();
  showPengaturanAdmin('menu-container', 'metode');
}

async function _cfgInvokeDeleteMetodeRpc(namaDb, allowWithTrx) {
  if (!supabaseClient) return null;
  let hash = _cfgReadAdminHash();
  if (!hash) {
    hash = await _cfgPromptAdminHash('Masukkan password administrator untuk menghapus dompet.');
    if (!hash) return null;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await supabaseClient.rpc('admin_delete_metode', {
      p_admin_sha256: hash,
      p_nama_db: namaDb,
      p_allow_with_trx: Boolean(allowWithTrx)
    });
    if (res.error) {
      _cfgToast('error', res.error.message || 'RPC admin_delete_metode gagal.', 4500);
      return null;
    }
    const data = res.data || {};
    if (data.ok === false && data.reason === 'UNAUTHORIZED' && attempt === 0) {
      _cfgSaveAdminHash('');
      hash = await _cfgPromptAdminHash('Sesi admin perlu verifikasi ulang. Masukkan password administrator.');
      if (!hash) return null;
      continue;
    }
    return data;
  }
  return null;
}

async function _cfgDeleteMetode(namaDb) {
  const row = _cfgState.metodeRows.find((r) => String(r.nama_db) === String(namaDb));
  if (!row) { _cfgToast('warning', 'Dompet tidak ditemukan.'); return; }

  const label = row.label_tampil || row.nama_db;
  if (_cfgIsProtectedMetode(row)) {
    _cfgToast('warning', 'Dompet ' + label + ' dilindungi sistem dan tidak dapat dihapus.');
    return;
  }

  const totalMetode = Array.isArray(_cfgState.metodeRows) ? _cfgState.metodeRows.length : 0;
  if (totalMetode <= _CFG_MIN_METODE_COUNT) {
    _cfgToast('warning', 'Tidak dapat menghapus dompet. Minimal harus tersisa ' + _CFG_MIN_METODE_COUNT + ' dompet.');
    return;
  }

  const sisaSetelah = totalMetode - 1;
  if (window.Swal) {
    const ask = await window.Swal.fire({
      icon: 'warning',
      title: 'Hapus Permanen Dompet?',
      html: 'Dompet <b>' + _cfgEsc(label) + '</b> (<code>' + _cfgEsc(row.nama_db) + '</code>) akan dihapus dari tabel <code>metode_pembayaran</code>.<br><span class="text-xs text-slate-500">Setelah dihapus akan tersisa <b>' + sisaSetelah + '</b> dompet. Baris riwayat di <code>transaksi</code> tidak ikut terhapus.</span>',
      showCancelButton: true,
      confirmButtonText: 'Ya, Hapus',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#e11d48'
    });
    if (!ask.isConfirmed) return;
  } else if (!window.confirm('Hapus permanen dompet ' + label + ' (' + row.nama_db + ')? Tersisa ' + sisaSetelah + ' dompet setelah dihapus.')) {
    return;
  }

  let data = await _cfgInvokeDeleteMetodeRpc(row.nama_db, false);
  if (!data) return;

  if (data.ok === false && data.reason === 'HAS_TRANSACTIONS') {
    const trxCount = Number(data.trx_count || 0);
    const saldoFmt = 'Rp ' + new Intl.NumberFormat('id-ID').format(Math.round(Number(data.saldo_bersih || 0)));
    const isAktifNow = data.is_aktif !== false;

    if (window.Swal) {
      const warn = await window.Swal.fire({
        icon: 'warning',
        title: 'Dompet Masih Memiliki Transaksi',
        html: 'Dompet <b>' + _cfgEsc(label) + '</b> tercatat pada <b>' + trxCount + ' transaksi</b> (saldo aktif: <b>' + _cfgEsc(saldoFmt) + '</b>).<br><span class="text-xs text-slate-500">Jika tetap dihapus, riwayat transaksi tetap ada di database, tetapi saldonya tidak lagi dihitung di header kasir.</span>',
        showConfirmButton: isAktifNow,
        confirmButtonText: 'Nonaktifkan Saja',
        confirmButtonColor: '#334155',
        showDenyButton: true,
        denyButtonText: 'Tetap Hapus Permanen',
        denyButtonColor: '#e11d48',
        showCancelButton: true,
        cancelButtonText: 'Batal'
      });
      if (warn.isConfirmed && isAktifNow) {
        await _cfgToggleMetodeAktif(row.nama_db, false);
        return;
      }
      if (!warn.isDenied) return;
    } else if (!window.confirm('Dompet ' + label + ' masih dipakai di ' + trxCount + ' transaksi (saldo aktif: ' + saldoFmt + '). Saldonya tidak akan lagi muncul di header. Tetap hapus permanen?')) {
      return;
    }

    data = await _cfgInvokeDeleteMetodeRpc(row.nama_db, true);
    if (!data) return;
  }

  if (data.ok === false) {
    _cfgToast('error', data.message || data.reason || 'Penghapusan dompet ditolak server.', 5000);
    return;
  }

  _cfgToast('success', 'Dompet ' + label + ' dihapus (tersisa ' + (data.sisa_dompet ?? sisaSetelah) + ' dompet).');
  await _cfgRefreshAppConfig();
  showPengaturanAdmin('menu-container', 'metode');
}

function _cfgEditMetodeForm(namaDb) {
  const m = namaDb ? _cfgState.metodeRows.find((r) => String(r.nama_db) === String(namaDb)) : null;
  if (typeof _ensureAdminModalHost === 'function') _ensureAdminModalHost();
  const curTipe = String(m?.tipe || 'bank').toLowerCase();
  const opt = (v, l) => '<option value="' + v + '"' + (curTipe === v ? ' selected' : '') + '>' + l + '</option>';

  document.getElementById('adm-modal-title').innerHTML = m ? ('Edit Dompet (' + _cfgEsc(m.nama_db) + ')') : 'Tambah Metode / Dompet';
  document.getElementById('adm-modal-body').innerHTML = [
    '<div class="grid grid-cols-2 gap-2.5">',
    '  <div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">nama_db *</label><input id="mt-db" value="' + _cfgAttr(m?.nama_db || '') + '" ' + (m ? 'readonly' : '') + ' class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold"></div>',
    '  <div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">saldo_field_key</label><input id="mt-saldo-key" value="' + _cfgAttr(m?.saldo_field_key || '') + '" placeholder="cth: bank" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"></div>',
    '</div>',
    '<div class="grid grid-cols-2 gap-2.5">',
    '  <div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Label Tampil *</label><input id="mt-label" value="' + _cfgAttr(m?.label_tampil || '') + '" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold"></div>',
    '  <div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Label Filter</label><input id="mt-filter" value="' + _cfgAttr(m?.label_filter || m?.label_tampil || '') + '" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"></div>',
    '</div>',
    '<div class="grid grid-cols-2 gap-2.5">',
    '  <div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Label Singkat</label><input id="mt-singkat" value="' + _cfgAttr(m?.label_singkat || '') + '" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"></div>',
    '  <div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Tipe *</label><select id="mt-tipe" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold">' + opt('cash', 'cash') + opt('bank', 'bank') + opt('bendahara', 'bendahara') + opt('marketplace', 'marketplace') + '</select></div>',
    '</div>',
    '<div class="grid grid-cols-2 gap-2.5">',
    '  <div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Label Transfer</label><input id="mt-transfer" value="' + _cfgAttr(m?.label_transfer || '') + '" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"></div>',
    '  <div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Form Group Key</label><input id="mt-group" value="' + _cfgAttr(m?.form_group_key || '') + '" placeholder="Cash / Rekening / Shopee" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"></div>',
    '</div>',
    '<div class="grid grid-cols-3 gap-2">',
    '  <div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Ikon Lucide</label><input id="mt-ikon" value="' + _cfgAttr(m?.ikon_lucide || 'wallet') + '" class="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"></div>',
    '  <div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Warna</label><input id="mt-warna" value="' + _cfgAttr(m?.warna || 'blue') + '" class="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"></div>',
    '  <div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Urutan</label><input type="number" id="mt-urutan" value="' + Number(m?.urutan ?? 10) + '" class="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"></div>',
    '</div>',
    '<div><label class="block text-[10px] font-bold uppercase text-slate-500 mb-1">Label Referensi (jika wajib)</label><input id="mt-label-ref" value="' + _cfgAttr(m?.label_referensi || '') + '" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"></div>',
    '<div class="flex flex-wrap gap-3 pt-1 text-xs font-bold text-slate-700">',
    '  <label class="flex items-center gap-1.5"><input type="checkbox" id="mt-dompet" ' + ((m ? m.punya_dompet_saldo !== false : true) ? 'checked' : '') + '><span>Dompet Saldo</span></label>',
    '  <label class="flex items-center gap-1.5"><input type="checkbox" id="mt-total" ' + ((m ? m.masuk_total_kasir !== false : true) ? 'checked' : '') + '><span>Masuk Total Kasir</span></label>',
    '  <label class="flex items-center gap-1.5"><input type="checkbox" id="mt-ref" ' + (m?.butuh_referensi ? 'checked' : '') + '><span>Butuh Referensi</span></label>',
    '  <label class="flex items-center gap-1.5"><input type="checkbox" id="mt-bend" ' + (m?.is_bendahara ? 'checked' : '') + '><span>Bendahara</span></label>',
    '  <label class="flex items-center gap-1.5"><input type="checkbox" id="mt-form" ' + ((m ? m.tampil_di_form_bayar !== false : true) ? 'checked' : '') + '><span>Di Form Bayar</span></label>',
    '  <label class="flex items-center gap-1.5"><input type="checkbox" id="mt-fil-riw" ' + ((m ? m.tampil_di_filter_riwayat !== false : true) ? 'checked' : '') + '><span>Di Filter</span></label>',
    '  <label class="flex items-center gap-1.5"><input type="checkbox" id="mt-tampil-trf" ' + ((m ? m.tampil_di_transfer !== false : true) ? 'checked' : '') + '><span>Di Transfer</span></label>',
    '</div>'
  ].join('\n');
  document.getElementById('adm-modal-footer').innerHTML = [
    '<button type="button" onclick="_admCloseModal()" class="px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-bold">Batal</button>',
    '<button type="button" onclick="_cfgSaveMetode()" class="flex-1 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-black">Simpan Dompet</button>'
  ].join('\n');
  if (typeof _admOpenModal === 'function') _admOpenModal();
}

async function _cfgSaveMetode() {
  const namaDb = String(document.getElementById('mt-db')?.value || '').trim();
  const label = String(document.getElementById('mt-label')?.value || '').trim();
  if (!namaDb || !label) { _cfgToast('warning', 'nama_db dan Label Tampil wajib diisi.'); return; }

  const payload = {
    nama_db: namaDb,
    label_tampil: label,
    label_filter: String(document.getElementById('mt-filter')?.value || label).trim() || label,
    label_singkat: String(document.getElementById('mt-singkat')?.value || '').trim() || null,
    label_transfer: String(document.getElementById('mt-transfer')?.value || '').trim() || null,
    form_group_key: String(document.getElementById('mt-group')?.value || '').trim() || null,
    tipe: String(document.getElementById('mt-tipe')?.value || 'bank').trim().toLowerCase(),
    saldo_field_key: String(document.getElementById('mt-saldo-key')?.value || '').trim() || null,
    ikon_lucide: String(document.getElementById('mt-ikon')?.value || 'wallet').trim(),
    warna: String(document.getElementById('mt-warna')?.value || 'blue').trim(),
    urutan: parseInt(document.getElementById('mt-urutan')?.value || '10', 10) || 10,
    label_referensi: String(document.getElementById('mt-label-ref')?.value || '').trim() || null,
    punya_dompet_saldo: Boolean(document.getElementById('mt-dompet')?.checked),
    masuk_total_kasir: Boolean(document.getElementById('mt-total')?.checked),
    butuh_referensi: Boolean(document.getElementById('mt-ref')?.checked),
    is_bendahara: Boolean(document.getElementById('mt-bend')?.checked),
    tampil_di_form_bayar: Boolean(document.getElementById('mt-form')?.checked),
    tampil_di_filter_riwayat: Boolean(document.getElementById('mt-fil-riw')?.checked),
    tampil_di_transfer: Boolean(document.getElementById('mt-tampil-trf')?.checked)
  };

  const res = await _cfgCallAdminRpc('admin_upsert_metode', (hash) => ({
    p_admin_sha256: hash,
    p_payload: payload
  }));
  if (!res) return;
  if (typeof _admCloseModal === 'function') _admCloseModal();
  _cfgToast('success', 'Metode ' + label + ' tersimpan.');
  await _cfgRefreshAppConfig();
  showPengaturanAdmin('menu-container', 'metode');
}

// ============================================================================
// SUB-TAB 3: PENGATURAN GLOBAL + GANTI PASSWORD ADMIN SHA-256
// ============================================================================
function _cfgVal(key, fallback = '') {
  const v = _cfgState.settingsMap[key];
  if (v === undefined || v === null) return fallback;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function _cfgValList(key) {
  const v = _cfgState.settingsMap[key];
  if (Array.isArray(v)) return v.join(', ');
  return _cfgVal(key, '');
}

function _cfgRenderGlobalTab() {
  const inp = (id, label, val, placeholder = '') =>
    '<div><label for="' + id + '" class="block text-[10px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">' + label + '</label><input id="' + id + '" value="' + _cfgAttr(val) + '" placeholder="' + _cfgAttr(placeholder) + '" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold outline-none focus:ring-2 focus:ring-indigo-500"></div>';

  const shortcutOn = _cfgVal('enable_admin_shortcut', 'true') !== 'false';

  return [
    '<div class="grid grid-cols-1 lg:grid-cols-12 gap-4">',
    '  <div class="lg:col-span-8 modern-card p-4 sm:p-5 space-y-3">',
    '    <h3 class="text-xs font-extrabold uppercase tracking-wider text-slate-500">Konfigurasi Aplikasi Global</h3>',
    '    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">',
    inp('sg-title', 'Judul Aplikasi', _cfgVal('app_title', '')),
    inp('sg-version', 'Versi Aplikasi', _cfgVal('app_version', '1.0.0')),
    inp('sg-logo', 'URL Logo', _cfgVal('logo_url', '')),
    inp('sg-panduan', 'URL Panduan PDF', _cfgVal('panduan_pdf_url', '')),
    inp('sg-creator', 'Creator Label', _cfgVal('creator_label', '')),
    inp('sg-apps-script', 'Apps Script Webhook URL', (() => { const _p = (r) => { if (r && typeof r === 'object' && !Array.isArray(r)) return r; let t = String(r || '').trim(); if (!t) return {}; if (t.includes('&quot;') || t.includes('&#34;')) t = t.replace(/&quot;|&#34;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'); try { const o = JSON.parse(t); return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {}; } catch (_) { return {}; } }; const u1 = String(_p(_cfgVal('rekap_spreadsheet_config', '')).script_url || '').trim(); const u2 = (typeof getSetting === 'function') ? String(_p(getSetting('rekap_spreadsheet_config', {})).script_url || '').trim() : ''; return u1 || u2 || _cfgVal('apps_script_url', ''); })()),
    inp('sg-max-toko', 'Batas Maksimal Toko', _cfgVal('max_shops', '10')),
    inp('sg-fallback-kode', 'Fallback Kode Toko', _cfgVal('fallback_shop_kode', '')),
    '    </div>',
    inp('sg-hidden-kw', 'Hidden Keywords Non-Admin (pisah koma)', _cfgValList('hidden_keywords_non_admin')),
    inp('sg-special-items', 'Special Single Items (pisah koma)', _cfgValList('special_single_items')),
    inp('sg-nota-cfg', 'Konfigurasi Nota (JSON)', _cfgVal('nota_config', '{}')),
    inp('sg-excel-cfg', 'Konfigurasi Excel (JSON)', _cfgVal('excel_config', '{}')),
    '    <label class="flex items-center gap-2 text-xs font-bold text-slate-700 pt-1 cursor-pointer"><input type="checkbox" id="sg-shortcut" class="w-4 h-4 accent-indigo-600" ' + (shortcutOn ? 'checked' : '') + '><span>Aktifkan shortcut keyboard Ctrl+M</span></label>',
    '    <div class="pt-2"><button type="button" onclick="_cfgSaveGlobal()" class="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm">Simpan Pengaturan Global</button></div>',
    '  </div>',
    '  <div class="lg:col-span-4 modern-card p-4 sm:p-5 space-y-3">',
    '    <h3 class="text-xs font-extrabold uppercase tracking-wider text-rose-600">Ganti Password Admin (SHA-256)</h3>',
    '    <p class="text-[11px] text-slate-500">Menyimpan hash SHA-256 ke key <code>admin_auth_secret</code> melalui RPC aman.</p>',
    '    <input type="password" id="sg-pw-lama" placeholder="Password saat ini (opsional jika baru login)" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none">',
    '    <input type="password" id="sg-pw-baru" placeholder="Password admin baru" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none">',
    '    <input type="password" id="sg-pw-konf" placeholder="Ulangi password baru" class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none">',
    '    <button type="button" onclick="_cfgSaveAdminPassword()" class="w-full py-2.5 rounded-xl bg-slate-900 hover:bg-slate-700 text-white text-xs font-black">Perbarui Hash Password</button>',
    '  </div>',
    '</div>'
  ].join('\n');
}

async function _cfgSaveGlobal() {
  if (_cfgState.isSaving || !supabaseClient) return;
  const parseMaybeJson = (raw, fallback) => {
    const t = String(raw || '').trim();
    if (!t) return fallback;
    try { return JSON.parse(t); } catch (_) { return fallback; }
  };
  const _parseRekapObj = (raw) => {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return { ...raw };
    let t = String(raw || '').trim();
    if (!t) return {};
    if (t.includes('&quot;') || t.includes('&#34;')) {
      t = t.replace(/&quot;|&#34;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    }
    try {
      const o = JSON.parse(t);
      return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {};
    } catch (_) {
      return {};
    }
  };
  const appsScriptUrl = String(document.getElementById('sg-apps-script')?.value || '').trim();
  let rekapCfg = _parseRekapObj(_cfgVal('rekap_spreadsheet_config', ''));
  if (!Object.keys(rekapCfg).length && typeof getSetting === 'function') {
    rekapCfg = _parseRekapObj(getSetting('rekap_spreadsheet_config', {}));
  }
  if (!Object.keys(rekapCfg).length) {
    try {
      const { data: liveRow, error: liveErr } = await supabaseClient
        .from('app_settings')
        .select('value_json')
        .eq('key', 'rekap_spreadsheet_config')
        .maybeSingle();
      if (liveErr) {
        _cfgToast('warning', 'Gagal membaca konfigurasi rekapan saat ini. Coba ulangi.');
        return;
      }
      rekapCfg = (liveRow && liveRow.value_json)
        ? _parseRekapObj(liveRow.value_json)
        : { action: 'simpan_rekapan_harian_v2', ket_belum_bayar: 'Belum Bayar', is_locked_on_send: true };
    } catch (_) {
      _cfgToast('warning', 'Gagal membaca konfigurasi rekapan saat ini. Coba ulangi.');
      return;
    }
  }
  const entries = [
    { key: 'app_title', value_json: String(document.getElementById('sg-title')?.value || '').trim() },
    { key: 'app_version', value_json: String(document.getElementById('sg-version')?.value || '1.0.0').trim() },
    { key: 'logo_url', value_json: String(document.getElementById('sg-logo')?.value || '').trim() },
    { key: 'panduan_pdf_url', value_json: String(document.getElementById('sg-panduan')?.value || '').trim() },
    { key: 'creator_label', value_json: String(document.getElementById('sg-creator')?.value || '').trim() },
    { key: 'apps_script_url', value_json: appsScriptUrl },
    { key: 'rekap_spreadsheet_config', value_json: { ...rekapCfg, script_url: appsScriptUrl } },
    { key: 'max_shops', value_json: parseInt(document.getElementById('sg-max-toko')?.value || '10', 10) || 10 },
    { key: 'fallback_shop_kode', value_json: String(document.getElementById('sg-fallback-kode')?.value || '').trim().toUpperCase() },
    { key: 'hidden_keywords_non_admin', value_json: _cfgCsvToArr(document.getElementById('sg-hidden-kw')?.value) },
    { key: 'special_single_items', value_json: _cfgCsvToArr(document.getElementById('sg-special-items')?.value) },
    { key: 'nota_config', value_json: parseMaybeJson(document.getElementById('sg-nota-cfg')?.value, {}) },
    { key: 'excel_config', value_json: parseMaybeJson(document.getElementById('sg-excel-cfg')?.value, {}) },
    { key: 'enable_admin_shortcut', value_json: Boolean(document.getElementById('sg-shortcut')?.checked) }
  ];

  _cfgState.isSaving = true;
  if (typeof showLoading === 'function') showLoading('Menyimpan pengaturan global...');
  try {
    const res = await _cfgCallAdminRpc('admin_upsert_app_settings', (hash) => ({
      p_admin_sha256: hash,
      p_entries: entries
    }));
    if (!res) return;
    _cfgToast('success', 'Pengaturan global berhasil disimpan.');
    await _cfgRefreshAppConfig();
    showPengaturanAdmin('menu-container', 'global');
  } finally {
    _cfgState.isSaving = false;
    if (typeof hideLoading === 'function') hideLoading();
  }
}

async function _cfgSaveAdminPassword() {
  if (!supabaseClient) return;
  const oldPlain = String(document.getElementById('sg-pw-lama')?.value || '');
  const p1 = String(document.getElementById('sg-pw-baru')?.value || '');
  const p2 = String(document.getElementById('sg-pw-konf')?.value || '');
  if (p1.length < 6) { _cfgToast('warning', 'Password minimal 6 karakter.'); return; }
  if (p1 !== p2) { _cfgToast('warning', 'Konfirmasi password tidak cocok.'); return; }

  let curHash = oldPlain ? String(await _cfgSha256(oldPlain)).trim().toLowerCase() : _cfgReadAdminHash();
  if (!curHash) {
    curHash = await _cfgPromptAdminHash('Masukkan password admin saat ini untuk verifikasi.');
    if (!curHash) return;
  }

  const newHash = String(await _cfgSha256(p1)).trim().toLowerCase();
  const { data, error } = await supabaseClient.rpc('admin_update_password', {
    p_current_sha256: curHash,
    p_new_sha256: newHash
  });

  if (error) { _cfgToast('error', error.message, 4500); return; }
  if (!data || data.ok === false) {
    _cfgToast('error', (data && data.message) || 'Password admin saat ini salah.', 4500);
    return;
  }

  _cfgSaveAdminHash(newHash);
  if (document.getElementById('sg-pw-lama')) document.getElementById('sg-pw-lama').value = '';
  document.getElementById('sg-pw-baru').value = '';
  document.getElementById('sg-pw-konf').value = '';
  _cfgToast('success', 'Password Admin (admin_auth_secret) berhasil diperbarui.');
  await _cfgRefreshAppConfig();
}

window.showPengaturanAdmin = showPengaturanAdmin;
window._cfgToggleTokoAktif = _cfgToggleTokoAktif;
window._cfgEditTokoForm = _cfgEditTokoForm;
window._cfgSaveToko = _cfgSaveToko;
window._cfgToggleAllSaldoKeys = _cfgToggleAllSaldoKeys;
window._cfgDeleteToko = _cfgDeleteToko;
window._cfgToggleMetodeAktif = _cfgToggleMetodeAktif;
window._cfgDeleteMetode = _cfgDeleteMetode;
window._cfgEditMetodeForm = _cfgEditMetodeForm;
window._cfgSaveMetode = _cfgSaveMetode;
window._cfgSaveGlobal = _cfgSaveGlobal;
window._cfgSaveAdminPassword = _cfgSaveAdminPassword;