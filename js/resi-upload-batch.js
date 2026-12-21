// js/resi-upload-batch.js
// Upload Batch Foto Resi E-Commerce -> Kompresi & Hint QR/Barcode -> Edge Function (Gemini Vision) -> Pending resi_import_log

(function () {
  const EDGE_FN_NAME = 'upload-resi-batch';
  const MAX_CONCURRENCY = 2;
  const MAX_DIM_PX = 1400;
  const JPEG_QUALITY = 0.82;
  const QR_TIMEOUT_MS = 3500;

  const _ubState = {
    items: [],
    running: false,
    autoSave: true,
    seq: 0,
    qrChain: Promise.resolve(),
  };

  function _ubEsc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function _ubAttr(v) {
    return _ubEsc(v).replace(/`/g, '&#96;');
  }

  function _ubToast(type, msg, dur = 3500) {
    if (typeof window.toast === 'function') window.toast(type, msg, dur);
    else console.log('[resi-upload:' + type + ']', msg);
  }

  function _ubIcons(root) {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      try {
        window.lucide.createIcons(root ? { root } : undefined);
      } catch (_) {}
    }
  }

  function _ubFormatSize(bytes) {
    const n = Number(bytes || 0);
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function _ubGetActor() {
    try {
      if (typeof window._getPackedByLabel === 'function') {
        const lbl = window._getPackedByLabel();
        if (lbl) return String(lbl);
      }
      if (typeof currentShop !== 'undefined' && currentShop) {
        return String(currentShop.nama || currentShop.kode || 'Kasir');
      }
    } catch (_) {}
    return 'Kasir';
  }

  function _ubGetShopCode() {
    try {
      if (typeof currentShop !== 'undefined' && currentShop && currentShop.kode) {
        return String(currentShop.kode);
      }
    } catch (_) {}
    return '';
  }

  function _ubEnsureModalMounted() {
    if (document.getElementById('modal-resi-upload-batch')) return;
    const wrap = document.createElement('div');
    wrap.id = 'modal-resi-upload-batch';
    wrap.className = 'hidden fixed inset-0 z-[1050] flex items-center justify-center p-2 sm:p-4';
    wrap.innerHTML = [
      '<div class="absolute inset-0 bg-slate-900/70 backdrop-blur-sm" onclick="closeResiUploadBatchModal()"></div>',
      '<div class="relative w-full max-w-2xl max-h-[92vh] bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden">',
      '  <div class="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-2 shrink-0">',
      '    <div class="min-w-0">',
      '      <h3 class="text-sm sm:text-base font-black text-slate-800 flex items-center gap-2">',
      '        <i data-lucide="images" class="w-4 h-4 text-indigo-600 shrink-0"></i>',
      '        <span class="truncate">Upload Batch Foto Resi</span>',
      '      </h3>',
      '      <p class="text-[11px] text-slate-500 mt-0.5">Baca QR/Barcode, no. resi, pengirim, produk &amp; jumlah otomatis via AI Vision</p>',
      '    </div>',
      '    <button type="button" onclick="closeResiUploadBatchModal()" class="w-8 h-8 rounded-full hover:bg-slate-200 flex items-center justify-center text-slate-500 shrink-0" title="Tutup">',
      '      <i data-lucide="x" class="w-4 h-4"></i>',
      '    </button>',
      '  </div>',

      '  <div class="p-3 sm:p-4 overflow-y-auto custom-scrollbar flex-1 space-y-3 bg-slate-50/50">',
      '    <div id="ub-dropzone" onclick="document.getElementById(\'ub-file-input\').click()" class="border-2 border-dashed border-indigo-300 bg-indigo-50/50 hover:bg-indigo-50 rounded-2xl p-4 text-center cursor-pointer transition-all">',
      '      <input id="ub-file-input" type="file" accept="image/*" multiple class="hidden" onchange="handleResiBatchFiles(this.files); this.value=\'\';">',
      '      <div class="flex flex-col items-center gap-1.5">',
      '        <div class="w-10 h-10 rounded-xl bg-indigo-100 text-indigo-600 flex items-center justify-center">',
      '          <i data-lucide="upload-cloud" class="w-5 h-5"></i>',
      '        </div>',
      '        <p class="text-xs sm:text-sm font-black text-slate-800">Pilih atau tarik banyak foto resi ke sini</p>',
      '        <p class="text-[11px] text-slate-500">Mendukung JPG, PNG, WebP (dikompres otomatis sebelum dikirim)</p>',
      '      </div>',
      '    </div>',

      '    <div class="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-xl px-3 py-2">',
      '      <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer select-none">',
      '        <input type="checkbox" id="ub-auto-save" checked onchange="toggleResiBatchAutoSave(this.checked)" class="w-4 h-4 accent-indigo-600 rounded">',
      '        <span>Langsung masukkan ke daftar Pending</span>',
      '      </label>',
      '      <div id="ub-summary-badges" class="flex flex-wrap items-center gap-1.5 text-[10px] font-black"></div>',
      '    </div>',

      '    <div id="ub-progress-wrap" class="hidden bg-white border border-indigo-200 rounded-xl p-2.5 space-y-1.5">',
      '      <div class="flex items-center justify-between text-[11px] font-bold text-indigo-700">',
      '        <span id="ub-progress-label">Memproses foto...</span>',
      '        <span id="ub-progress-pct">0%</span>',
      '      </div>',
      '      <div class="w-full h-2 bg-indigo-100 rounded-full overflow-hidden">',
      '        <div id="ub-progress-bar" class="h-full bg-indigo-600 transition-all duration-300" style="width:0%"></div>',
      '      </div>',
      '    </div>',

      '    <div id="ub-list" class="space-y-2"></div>',
      '  </div>',

      '  <div class="px-3 sm:px-4 py-3 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 shrink-0">',
      '    <div class="flex items-center gap-2">',
      '      <button type="button" id="ub-btn-clear" onclick="clearResiBatchList()" class="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 text-xs font-bold">Kosongkan</button>',
      '      <button type="button" id="ub-btn-retry" onclick="retryFailedResiBatch()" class="hidden px-3 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold">Coba Lagi Gagal</button>',
      '    </div>',
      '    <div class="flex items-center gap-2">',
      '      <button type="button" id="ub-btn-save-previews" onclick="saveAllResiBatchPreviews()" class="hidden px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm">Simpan Preview ke Pending</button>',
      '      <button type="button" id="ub-btn-start" onclick="startResiBatchProcess()" class="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm disabled:opacity-50 disabled:cursor-not-allowed">Proses Foto</button>',
      '    </div>',
      '  </div>',
      '</div>',
    ].join('');
    document.body.appendChild(wrap);

    // Drag & Drop handlers
    const dz = wrap.querySelector('#ub-dropzone');
    if (dz) {
      dz.addEventListener('dragover', (e) => {
        e.preventDefault();
        dz.classList.add('border-indigo-600', 'bg-indigo-100/70');
      });
      dz.addEventListener('dragleave', () => {
        dz.classList.remove('border-indigo-600', 'bg-indigo-100/70');
      });
      dz.addEventListener('drop', (e) => {
        e.preventDefault();
        dz.classList.remove('border-indigo-600', 'bg-indigo-100/70');
        if (e.dataTransfer && e.dataTransfer.files) {
          handleResiBatchFiles(e.dataTransfer.files);
        }
      });
    }

    _ubIcons(wrap);
  }

  function _ubInjectButtons() {
    // 1. Tombol di header kartu Scan QR / Pending pada form Penjualan
    const pendingBtn = document.querySelector('button[onclick*="openPendingResiListModal"]');
    if (pendingBtn && pendingBtn.parentElement && !document.getElementById('btn-upload-resi-bar')) {
      const btn = document.createElement('button');
      btn.id = 'btn-upload-resi-bar';
      btn.type = 'button';
      btn.setAttribute('onclick', 'openResiUploadBatchModal()');
      btn.className = 'px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[11px] font-bold flex items-center gap-1.5 transition-all';
      btn.title = 'Upload banyak foto resi sekaligus ke daftar pending';
      btn.innerHTML = '<i data-lucide="images" class="w-3.5 h-3.5"></i><span>Upload Foto</span>';
      pendingBtn.parentElement.insertBefore(btn, pendingBtn);
      _ubIcons(btn);
    }

    // 2. Tombol di dalam header modal Daftar Resi Pending
    const modal = document.getElementById('modal-resi-pending-list');
    if (modal) {
      const refreshBtn = modal.querySelector('button[onclick*="refreshResiPendingList"]');
      if (refreshBtn && refreshBtn.parentElement && !document.getElementById('btn-upload-resi-modal')) {
        const btn = document.createElement('button');
        btn.id = 'btn-upload-resi-modal';
        btn.type = 'button';
        btn.setAttribute('onclick', 'openResiUploadBatchModal()');
        btn.className = 'px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black flex items-center gap-1.5 shadow-sm transition-all';
        btn.title = 'Upload banyak foto resi sekaligus';
        btn.innerHTML = '<i data-lucide="upload-cloud" class="w-3.5 h-3.5"></i><span>Upload</span>';
        refreshBtn.parentElement.insertBefore(btn, refreshBtn);
        _ubIcons(btn);
      }
    }
  }

  function _ubIsPendingModalOpen() {
    const modal = document.getElementById('modal-resi-pending-list');
    return Boolean(modal && !modal.classList.contains('hidden'));
  }

  function openResiUploadBatchModal() {
    _ubEnsureModalMounted();
    const modal = document.getElementById('modal-resi-upload-batch');
    if (!modal) return;
    modal.classList.remove('hidden');
    _ubRender();
  }

  function closeResiUploadBatchModal() {
    const modal = document.getElementById('modal-resi-upload-batch');
    if (modal) modal.classList.add('hidden');
  }

  function toggleResiBatchAutoSave(checked) {
    _ubState.autoSave = Boolean(checked);
  }

  function handleResiBatchFiles(fileList) {
    if (!fileList || !fileList.length) return;
    let added = 0;
    Array.from(fileList).forEach((file) => {
      if (!file.type || !file.type.startsWith('image/')) {
        _ubToast('warning', 'Dilewati (bukan gambar): ' + file.name, 2500);
        return;
      }
      _ubState.seq += 1;
      _ubState.items.push({
        id: 'ub-' + Date.now() + '-' + _ubState.seq,
        file,
        name: file.name,
        size: file.size,
        status: 'QUEUED', // QUEUED | PROCESSING | PREVIEW | INSERTED | DUPLICATE | ERROR
        message: 'Siap diproses',
        qrHint: '',
        parsed: null,
        existing: null,
        record: null,
      });
      added += 1;
    });
    if (added > 0) _ubRender();
  }

  function removeResiBatchItem(id) {
    if (_ubState.running) return;
    _ubState.items = _ubState.items.filter((it) => it.id !== id);
    _ubRender();
  }

  function clearResiBatchList() {
    if (_ubState.running) {
      _ubToast('warning', 'Tunggu proses yang sedang berjalan selesai dulu.');
      return;
    }
    _ubState.items = [];
    _ubRender();
  }

  async function _ubComputeSha256(file) {
    try {
      if (!window.crypto || !window.crypto.subtle) return '';
      const buf = await file.arrayBuffer();
      const hash = await window.crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(hash))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch (_) {
      return '';
    }
  }

  function _ubScanQrFromFile(file) {
    // Antrekan agar Html5Qrcode tidak bertabrakan saat 2 foto berjalan paralel
    const run = async () => {
      if (typeof window.Html5Qrcode !== 'function') return '';
      const divId = 'ub-qr-tmp-' + Math.random().toString(36).slice(2);
      const div = document.createElement('div');
      div.id = divId;
      div.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;overflow:hidden;';
      document.body.appendChild(div);

      let scanner = null;
      try {
        const fmts = window.Html5QrcodeSupportedFormats;
        const opts = fmts
          ? {
              formatsToSupport: [
                fmts.QR_CODE,
                fmts.CODE_128,
                fmts.DATA_MATRIX,
                fmts.PDF_417,
                fmts.AZTEC,
              ].filter((v) => v !== undefined),
            }
          : undefined;
        scanner = new window.Html5Qrcode(divId, opts);
        const scanPromise = scanner.scanFile(file, false);
        scanPromise.catch(() => {});
        const timeoutPromise = new Promise((resolve) => setTimeout(() => resolve(''), QR_TIMEOUT_MS));
        const res = await Promise.race([scanPromise, timeoutPromise]);
        return typeof res === 'string' ? res.trim() : '';
      } catch (_) {
        return '';
      } finally {
        try {
          if (scanner && typeof scanner.clear === 'function') scanner.clear();
        } catch (_) {}
        div.remove();
      }
    };

    const next = _ubState.qrChain.then(run, run);
    _ubState.qrChain = next.catch(() => {});
    return next;
  }

  function _ubCompressImage(file) {
    return new Promise((resolve, reject) => {
      const objUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          let w = img.naturalWidth || img.width;
          let h = img.naturalHeight || img.height;
          if (!w || !h) throw new Error('Dimensi gambar tidak terbaca.');
          if (w > MAX_DIM_PX || h > MAX_DIM_PX) {
            if (w >= h) {
              h = Math.round((h * MAX_DIM_PX) / w);
              w = MAX_DIM_PX;
            } else {
              w = Math.round((w * MAX_DIM_PX) / h);
              h = MAX_DIM_PX;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
          const base64 = dataUrl.split(',')[1] || '';
          resolve({ base64, mimeType: 'image/jpeg', width: w, height: h });
        } catch (err) {
          reject(err);
        } finally {
          URL.revokeObjectURL(objUrl);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        reject(new Error('Format gambar tidak didukung browser (mis. HEIC). Simpan sebagai JPG/PNG.'));
      };
      img.src = objUrl;
    });
  }

  async function _ubExtractInvokeError(error) {
    if (!error) return 'Terjadi kesalahan tidak diketahui';
    try {
      if (error.context && typeof error.context.json === 'function') {
        const j = await error.context.json();
        if (j && (j.error || j.message)) return String(j.error || j.message);
      }
    } catch (_) {}
    return String(error.message || error);
  }

  async function _ubProcessSingle(item, mode) {
    if (typeof supabaseClient === 'undefined' || !supabaseClient) {
      item.status = 'ERROR';
      item.message = 'Klien Supabase belum siap.';
      return;
    }

    item.status = 'PROCESSING';
    item.message = mode === 'save_only' ? 'Menyimpan ke Pending...' : 'Membaca QR & mengompres foto...';
    _ubRender();

    try {
      let body;
      if (mode === 'save_only') {
        body = {
          mode: 'save_only',
          dryRun: false,
          fileName: item.name,
          mimeType: 'image/jpeg',
          fileSize: item.size,
          sha256: item.sha256 || '',
          qrHint: item.qrHint || '',
          uploadedBy: _ubGetActor(),
          shopCode: _ubGetShopCode(),
          parsed: item.parsed,
        };
      } else {
        const [sha256, compressed, qrHint] = await Promise.all([
          _ubComputeSha256(item.file),
          _ubCompressImage(item.file),
          _ubScanQrFromFile(item.file),
        ]);
        item.sha256 = sha256;
        item.qrHint = qrHint;
        item.message = qrHint
          ? 'Menganalisis via AI Vision (QR: ' + qrHint + ')...'
          : 'Menganalisis foto via AI Vision...';
        _ubRender();

        body = {
          mode: _ubState.autoSave ? 'extract_and_save' : 'extract_only',
          dryRun: !_ubState.autoSave,
          imageBase64: compressed.base64,
          mimeType: compressed.mimeType,
          fileName: item.name,
          fileSize: item.size,
          sha256,
          qrHint,
          uploadedBy: _ubGetActor(),
          shopCode: _ubGetShopCode(),
        };
      }

      const { data, error } = await supabaseClient.functions.invoke(EDGE_FN_NAME, { body });
      if (error) {
        item.status = 'ERROR';
        item.message = await _ubExtractInvokeError(error);
        return;
      }
      if (!data || !data.ok) {
        item.status = 'ERROR';
        item.message = (data && data.error) ? String(data.error) : 'Respons Edge Function tidak valid.';
        if (data && data.parsed) item.parsed = data.parsed;
        return;
      }

      item.parsed = data.parsed || item.parsed || null;
      item.existing = data.existing || null;
      item.record = data.record || null;

      if (data.status === 'INSERTED') {
        item.status = 'INSERTED';
        item.message = data.message || 'Masuk ke daftar Pending.';
      } else if (data.status === 'PREVIEW') {
        item.status = 'PREVIEW';
        item.message = data.message || 'Siap disimpan ke Pending.';
      } else if (data.status === 'DUPLICATE_FILE' || data.status === 'DUPLICATE_RESI') {
        item.status = 'DUPLICATE';
        item.message = data.message || 'Sudah ada di database.';
      } else {
        item.status = 'ERROR';
        item.message = 'Status respons tidak dikenal: ' + String(data.status || '');
      }
    } catch (err) {
      item.status = 'ERROR';
      item.message = err && err.message ? err.message : String(err);
    }
  }

  async function _ubRunQueue(targets, mode) {
    if (_ubState.running || !targets.length) return;
    _ubState.running = true;

    const total = targets.length;
    let done = 0;
    let insertedCount = 0;
    let dupCount = 0;
    let errCount = 0;
    let cursor = 0;

    const progWrap = document.getElementById('ub-progress-wrap');
    const progLbl = document.getElementById('ub-progress-label');
    const progPct = document.getElementById('ub-progress-pct');
    const progBar = document.getElementById('ub-progress-bar');

    const updateProgress = () => {
      if (!progWrap) return;
      progWrap.classList.remove('hidden');
      const pct = Math.round((done / total) * 100);
      if (progLbl) progLbl.textContent = 'Memproses ' + done + ' / ' + total + ' foto...';
      if (progPct) progPct.textContent = pct + '%';
      if (progBar) progBar.style.width = pct + '%';
    };

    updateProgress();
    _ubRender();

    const worker = async () => {
      while (cursor < targets.length) {
        const idx = cursor++;
        const item = targets[idx];
        await _ubProcessSingle(item, mode);
        done += 1;
        if (item.status === 'INSERTED') insertedCount += 1;
        else if (item.status === 'DUPLICATE') dupCount += 1;
        else if (item.status === 'ERROR') errCount += 1;
        updateProgress();
        _ubRender();
      }
    };

    const workers = [];
    for (let i = 0; i < Math.min(MAX_CONCURRENCY, targets.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    _ubState.running = false;
    if (progLbl) progLbl.textContent = 'Selesai: ' + done + ' / ' + total + ' foto.';
    _ubRender();

    if (insertedCount > 0 && typeof window.refreshResiPendingList === 'function') {
      window.refreshResiPendingList({ renderModal: _ubIsPendingModalOpen() }).catch(() => {});
    }

    const parts = [];
    if (insertedCount) parts.push(insertedCount + ' masuk Pending');
    if (dupCount) parts.push(dupCount + ' duplikat');
    if (errCount) parts.push(errCount + ' gagal');
    if (mode === 'extract_only' && !errCount && !dupCount) {
      _ubToast('info', 'Semua foto selesai dibaca sebagai preview.');
    } else if (parts.length) {
      _ubToast(errCount ? 'warning' : 'success', 'Batch selesai: ' + parts.join(', ') + '.', 4500);
    }
  }

  function startResiBatchProcess() {
    const queued = _ubState.items.filter((it) => it.status === 'QUEUED');
    if (!queued.length) {
      _ubToast('info', 'Pilih minimal satu foto resi baru terlebih dahulu.');
      return;
    }
    _ubRunQueue(queued, 'extract_and_save');
  }

  function retryFailedResiBatch() {
    const failed = _ubState.items.filter((it) => it.status === 'ERROR');
    if (!failed.length) return;
    _ubRunQueue(failed, 'extract_and_save');
  }

  function saveAllResiBatchPreviews() {
    const previews = _ubState.items.filter((it) => it.status === 'PREVIEW' && it.parsed);
    if (!previews.length) return;
    _ubRunQueue(previews, 'save_only');
  }

  function _ubRender() {
    const listEl = document.getElementById('ub-list');
    const badgesEl = document.getElementById('ub-summary-badges');
    const startBtn = document.getElementById('ub-btn-start');
    const retryBtn = document.getElementById('ub-btn-retry');
    const savePrevBtn = document.getElementById('ub-btn-save-previews');
    const clearBtn = document.getElementById('ub-btn-clear');
    const progWrap = document.getElementById('ub-progress-wrap');
    if (!listEl) return;

    const counts = { QUEUED: 0, PROCESSING: 0, PREVIEW: 0, INSERTED: 0, DUPLICATE: 0, ERROR: 0 };
    _ubState.items.forEach((it) => { counts[it.status] = (counts[it.status] || 0) + 1; });

    if (badgesEl) {
      const b = [];
      if (counts.QUEUED) b.push('<span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">' + counts.QUEUED + ' Antre</span>');
      if (counts.INSERTED) b.push('<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">' + counts.INSERTED + ' Masuk</span>');
      if (counts.PREVIEW) b.push('<span class="px-2 py-0.5 rounded-full bg-blue-100 text-blue-800">' + counts.PREVIEW + ' Preview</span>');
      if (counts.DUPLICATE) b.push('<span class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">' + counts.DUPLICATE + ' Duplikat</span>');
      if (counts.ERROR) b.push('<span class="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800">' + counts.ERROR + ' Gagal</span>');
      badgesEl.innerHTML = b.join('');
    }

    if (startBtn) {
      startBtn.disabled = _ubState.running || counts.QUEUED === 0;
      startBtn.textContent = _ubState.running
        ? 'Memproses...'
        : (counts.QUEUED > 0 ? 'Proses ' + counts.QUEUED + ' Foto' : 'Proses Foto');
    }
    if (retryBtn) retryBtn.classList.toggle('hidden', _ubState.running || counts.ERROR === 0);
    if (savePrevBtn) savePrevBtn.classList.toggle('hidden', _ubState.running || counts.PREVIEW === 0);
    if (clearBtn) clearBtn.disabled = _ubState.running;
    if (progWrap && !_ubState.items.length) progWrap.classList.add('hidden');

    if (!_ubState.items.length) {
      listEl.innerHTML = '<div class="py-8 text-center text-xs font-medium text-slate-400 bg-white rounded-xl border border-dashed border-slate-200">Belum ada foto dipilih.</div>';
      return;
    }

    listEl.innerHTML = _ubState.items.map((it) => {
      const styleMap = {
        QUEUED: { cls: 'border-slate-200 bg-white', badge: 'bg-slate-100 text-slate-600', label: 'ANTRE' },
        PROCESSING: { cls: 'border-indigo-300 bg-indigo-50/40', badge: 'bg-indigo-600 text-white', label: 'PROSES' },
        PREVIEW: { cls: 'border-blue-300 bg-blue-50/40', badge: 'bg-blue-600 text-white', label: 'PREVIEW' },
        INSERTED: { cls: 'border-emerald-300 bg-emerald-50/40', badge: 'bg-emerald-600 text-white', label: 'MASUK PENDING' },
        DUPLICATE: { cls: 'border-amber-300 bg-amber-50/40', badge: 'bg-amber-500 text-white', label: 'DUPLIKAT' },
        ERROR: { cls: 'border-rose-300 bg-rose-50/40', badge: 'bg-rose-600 text-white', label: 'GAGAL' },
      };
      const st = styleMap[it.status] || styleMap.QUEUED;
      const p = it.parsed;
      let detailHtml = '';
      if (p) {
        const itemsHtml = Array.isArray(p.items) && p.items.length
          ? '<ul class="mt-1.5 space-y-0.5 text-[11px] text-slate-700">' +
            p.items.map((prod) => {
              const varTxt = prod.variasi ? ' <span class="text-slate-500">(' + _ubEsc(prod.variasi) + ')</span>' : '';
              return '<li class="flex items-start justify-between gap-2 bg-white/80 rounded-lg px-2 py-1 border border-slate-100">' +
                '<span class="min-w-0 break-words">' + _ubEsc(prod.nama_produk) + varTxt + '</span>' +
                '<span class="font-black text-indigo-700 shrink-0">x' + _ubEsc(prod.qty) + '</span>' +
              '</li>';
            }).join('') +
            '</ul>'
          : '<p class="mt-1 text-[10px] text-amber-700 font-semibold">Daftar produk tidak terbaca pada foto ini.</p>';

        detailHtml = [
          '<div class="mt-2 pt-2 border-t border-slate-200/70 space-y-1 text-[11px]">',
          '  <div class="flex flex-wrap gap-x-3 gap-y-0.5">',
          '    <span><b class="text-slate-500">Platform:</b> <b class="text-slate-800">' + _ubEsc(p.platform) + '</b></span>',
          '    <span><b class="text-slate-500">Resi:</b> <span class="font-mono font-bold text-slate-900">' + _ubEsc(p.no_resi || '-') + '</span></span>',
          '    <span><b class="text-slate-500">Order:</b> <span class="font-mono text-slate-700">' + _ubEsc(p.no_pesanan || '-') + '</span></span>',
          '  </div>',
          '  <div class="text-slate-700"><b class="text-slate-500">Pengirim:</b> <span class="font-semibold">' + _ubEsc(p.pengirim_nama || '-') + '</span></div>',
          itemsHtml,
          '</div>',
        ].join('');
      }

      const removeBtn = (!_ubState.running && it.status !== 'PROCESSING')
        ? '<button type="button" onclick="removeResiBatchItem(\'' + _ubAttr(it.id) + '\')" class="text-slate-400 hover:text-rose-600 p-1" title="Hapus"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>'
        : '';

      return [
        '<div class="p-3 rounded-xl border ' + st.cls + ' shadow-sm">',
        '  <div class="flex items-start justify-between gap-2">',
        '    <div class="min-w-0">',
        '      <div class="flex items-center gap-1.5 flex-wrap">',
        '        <span class="px-1.5 py-0.5 rounded-md text-[9px] font-black ' + st.badge + '">' + st.label + '</span>',
        '        <span class="text-xs font-bold text-slate-800 truncate">' + _ubEsc(it.name) + '</span>',
        '        <span class="text-[10px] text-slate-400">' + _ubFormatSize(it.size) + '</span>',
        '      </div>',
        '      <p class="text-[11px] text-slate-600 mt-0.5 break-words">' + _ubEsc(it.message) + '</p>',
        '    </div>',
        removeBtn,
        '  </div>',
        detailHtml,
        '</div>',
      ].join('');
    }).join('');

    _ubIcons(listEl);
  }

  function _ubInstallHooks() {
    if (typeof window.mountResiScanBar === 'function' && !window.mountResiScanBar._ubWrapped) {
      const origMount = window.mountResiScanBar;
      const wrapped = function () {
        const res = origMount.apply(this, arguments);
        _ubInjectButtons();
        return res;
      };
      wrapped._ubWrapped = true;
      window.mountResiScanBar = wrapped;
    }

    if (typeof window.openPendingResiListModal === 'function' && !window.openPendingResiListModal._ubWrapped) {
      const origOpen = window.openPendingResiListModal;
      const wrappedOpen = function () {
        const res = origOpen.apply(this, arguments);
        setTimeout(_ubInjectButtons, 50);
        return res;
      };
      wrappedOpen._ubWrapped = true;
      window.openPendingResiListModal = wrappedOpen;
    }

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const m = document.getElementById('modal-resi-upload-batch');
        if (m && !m.classList.contains('hidden') && !_ubState.running) {
          closeResiUploadBatchModal();
        }
      }
    });

    _ubInjectButtons();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _ubInstallHooks);
  } else {
    _ubInstallHooks();
  }

  // Export global
  window.openResiUploadBatchModal = openResiUploadBatchModal;
  window.closeResiUploadBatchModal = closeResiUploadBatchModal;
  window.toggleResiBatchAutoSave = toggleResiBatchAutoSave;
  window.handleResiBatchFiles = handleResiBatchFiles;
  window.removeResiBatchItem = removeResiBatchItem;
  window.clearResiBatchList = clearResiBatchList;
  window.startResiBatchProcess = startResiBatchProcess;
  window.retryFailedResiBatch = retryFailedResiBatch;
  window.saveAllResiBatchPreviews = saveAllResiBatchPreviews;
})();