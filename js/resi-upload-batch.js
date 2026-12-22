// js/resi-upload-batch.js
// Upload Batch Foto & PDF Resi E-Commerce -> Kompresi / Render per Halaman PDF & Hint QR/Barcode -> Edge Function (Gemini Vision) -> PENDING_REVIEW + resi_import_items

(function () {
  const EDGE_FN_NAME = 'upload-resi-batch';
  const MAX_CONCURRENCY = 1;       // 1 per waktu agar aman di bawah limit 15 RPM Free Tier Gemini
  const AI_MIN_INTERVAL_MS = 4500; // Jeda minimal antar panggilan AI Vision (~13 request/menit)
  const MAX_429_RETRIES = 2;       // Ulang otomatis bila terkena HTTP 429 sementara
  const MAX_DIM_PX = 1400;
  const JPEG_QUALITY = 0.82;
  const PDF_MAX_DIM_PX = 1600;
  const PDF_JPEG_QUALITY = 0.85;
  const MAX_PDF_PAGES = 100;
  const QR_TIMEOUT_MS = 3500;
  const PDFJS_CDN_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
  const PDFJS_WORKER_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

  const _ubState = {
    items: [],
    running: false,
    autoSave: true,
    loadingPdf: 0,
    lastAiCallAt: 0,
    seq: 0,
    qrChain: Promise.resolve(),
    pdfRenderChain: Promise.resolve(),
    pdfDocs: {},
    pdfJsPromise: null,
    observer: null,
    injectTimer: null,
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

  function _ubSleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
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

  function _ubIsPdfFile(file) {
    if (!file) return false;
    return file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
  }

  function _ubIsImageFile(file) {
    if (!file) return false;
    return (file.type && file.type.startsWith('image/')) || /\.(jpe?g|png|webp|gif|bmp)$/i.test(file.name || '');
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

  function _ubEnsurePdfJs() {
    if (window.pdfjsLib && typeof window.pdfjsLib.getDocument === 'function') {
      try {
        if (!window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
        }
      } catch (_) {}
      return Promise.resolve(window.pdfjsLib);
    }
    if (_ubState.pdfJsPromise) return _ubState.pdfJsPromise;
    _ubState.pdfJsPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = PDFJS_CDN_URL;
      script.async = true;
      script.onload = () => {
        if (window.pdfjsLib && typeof window.pdfjsLib.getDocument === 'function') {
          try {
            window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
          } catch (_) {}
          resolve(window.pdfjsLib);
        } else {
          _ubState.pdfJsPromise = null;
          reject(new Error('Pustaka PDF.js gagal diinisialisasi.'));
        }
      };
      script.onerror = () => {
        _ubState.pdfJsPromise = null;
        script.remove();
        reject(new Error('Gagal memuat pembaca PDF (cek koneksi internet).'));
      };
      document.head.appendChild(script);
    });
    return _ubState.pdfJsPromise;
  }

  function _ubCleanupUnusedPdfDocs() {
    const used = new Set();
    _ubState.items.forEach((it) => {
      if (it.pdfDocKey) used.add(it.pdfDocKey);
    });
    Object.keys(_ubState.pdfDocs).forEach((key) => {
      if (!used.has(key)) {
        const entry = _ubState.pdfDocs[key];
        delete _ubState.pdfDocs[key];
        try {
          if (entry && entry.doc && typeof entry.doc.destroy === 'function') {
            entry.doc.destroy();
          }
        } catch (_) {}
      }
    });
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
      '        <i data-lucide="file-up" class="w-4 h-4 text-emerald-600 shrink-0"></i>',
      '        <span class="truncate">Upload Batch Foto &amp; PDF Resi</span>',
      '      </h3>',
      '      <p class="text-[11px] text-slate-500 mt-0.5">Baca QR/Barcode, no. resi, pengirim, produk &amp; jumlah otomatis via AI Vision (jeda aman 4,5 dtk/item)</p>',
      '    </div>',
      '    <button type="button" onclick="closeResiUploadBatchModal()" class="w-8 h-8 rounded-full hover:bg-slate-200 flex items-center justify-center text-slate-500 shrink-0" title="Tutup">',
      '      <i data-lucide="x" class="w-4 h-4"></i>',
      '    </button>',
      '  </div>',

      '  <div class="p-3 sm:p-4 overflow-y-auto custom-scrollbar flex-1 space-y-3 bg-slate-50/50">',
      '    <div id="ub-dropzone" onclick="document.getElementById(\'ub-file-input\').click()" class="border-2 border-dashed border-emerald-300 bg-emerald-50/40 hover:bg-emerald-50 rounded-2xl p-4 text-center cursor-pointer transition-all">',
      '      <input id="ub-file-input" type="file" accept="image/*,application/pdf,.pdf" multiple class="hidden" onchange="handleResiBatchFiles(this.files); this.value=\'\';">',
      '      <div class="flex flex-col items-center gap-1.5">',
      '        <div class="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center">',
      '          <i data-lucide="upload-cloud" class="w-5 h-5"></i>',
      '        </div>',
      '        <p class="text-xs sm:text-sm font-black text-slate-800">Pilih atau tarik banyak foto / file PDF resi ke sini</p>',
      '        <p class="text-[11px] text-slate-500">Mendukung JPG, PNG, WebP, dan PDF (1 PDF banyak halaman otomatis dipecah per halaman)</p>',
      '      </div>',
      '    </div>',

      '    <div id="ub-pdf-loading" class="hidden bg-blue-50 border border-blue-200 text-blue-800 rounded-xl px-3 py-2 text-xs font-bold flex items-center gap-2">',
      '      <span class="inline-block w-3.5 h-3.5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin shrink-0"></span>',
      '      <span id="ub-pdf-loading-text">Membaca halaman PDF...</span>',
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
      '        <span id="ub-progress-label">Memproses file...</span>',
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
      '      <button type="button" id="ub-btn-start" onclick="startResiBatchProcess()" class="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm disabled:opacity-50 disabled:cursor-not-allowed">Proses File</button>',
      '    </div>',
      '  </div>',
      '</div>',
    ].join('');
    document.body.appendChild(wrap);

    const dz = wrap.querySelector('#ub-dropzone');
    if (dz) {
      dz.addEventListener('dragover', (e) => {
        e.preventDefault();
        dz.classList.add('border-emerald-600', 'bg-emerald-100/70');
      });
      dz.addEventListener('dragleave', () => {
        dz.classList.remove('border-emerald-600', 'bg-emerald-100/70');
      });
      dz.addEventListener('drop', (e) => {
        e.preventDefault();
        dz.classList.remove('border-emerald-600', 'bg-emerald-100/70');
        if (e.dataTransfer && e.dataTransfer.files) {
          handleResiBatchFiles(e.dataTransfer.files);
        }
      });
    }

    _ubIcons(wrap);
  }

  function _ubInjectButtons() {
    const pendingBtn = document.querySelector('button[onclick*="openPendingResiListModal"]');
    if (pendingBtn && pendingBtn.parentElement && !document.getElementById('btn-upload-resi-bar')) {
      pendingBtn.parentElement.classList.add('flex-wrap');
      const btn = document.createElement('button');
      btn.id = 'btn-upload-resi-bar';
      btn.type = 'button';
      btn.setAttribute('onclick', 'openResiUploadBatchModal()');
      btn.className = 'px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[11px] font-bold flex items-center gap-1.5 transition-all shrink-0 whitespace-nowrap';
      btn.title = 'Upload banyak foto atau file PDF resi sekaligus ke daftar pending';
      btn.innerHTML = '<i data-lucide="file-up" class="w-3.5 h-3.5 shrink-0"></i><span>Foto/PDF</span>';
      pendingBtn.parentElement.insertBefore(btn, pendingBtn);
      _ubIcons(btn);
    }

    const modal = document.getElementById('modal-resi-pending-list');
    if (modal) {
      const refreshBtn = modal.querySelector('button[onclick*="refreshResiPendingList"]');
      if (refreshBtn && refreshBtn.parentElement && !document.getElementById('btn-upload-resi-modal')) {
        const btn = document.createElement('button');
        btn.id = 'btn-upload-resi-modal';
        btn.type = 'button';
        btn.setAttribute('onclick', 'openResiUploadBatchModal()');
        btn.className = 'px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black flex items-center gap-1.5 shadow-sm transition-all shrink-0 whitespace-nowrap';
        btn.title = 'Upload banyak foto atau file PDF resi sekaligus';
        btn.innerHTML = '<i data-lucide="upload-cloud" class="w-3.5 h-3.5 shrink-0"></i><span>Upload</span>';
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

  async function _ubEnqueuePdf(file) {
    _ubState.loadingPdf += 1;
    const loadWrap = document.getElementById('ub-pdf-loading');
    const loadText = document.getElementById('ub-pdf-loading-text');
    if (loadWrap) loadWrap.classList.remove('hidden');
    if (loadText) loadText.textContent = 'Memuat PDF: ' + file.name + '...';
    _ubRender();

    try {
      const pdfjsLib = await _ubEnsurePdfJs();
      const buf = await file.arrayBuffer();
      const doc = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
      const total = Number(doc.numPages || 0);
      if (total < 1) {
        try { await doc.destroy(); } catch (_) {}
        _ubToast('warning', 'File PDF kosong: ' + file.name);
        return 0;
      }

      const pagesToQueue = Math.min(total, MAX_PDF_PAGES);
      if (total > MAX_PDF_PAGES) {
        _ubToast('warning', file.name + ' berisi ' + total + ' halaman. Dibatasi ' + MAX_PDF_PAGES + ' halaman pertama agar perangkat tetap ringan.', 5000);
      }

      _ubState.seq += 1;
      const docKey = 'pdf-' + Date.now() + '-' + _ubState.seq;
      _ubState.pdfDocs[docKey] = { doc, name: file.name, total };

      for (let p = 1; p <= pagesToQueue; p++) {
        _ubState.seq += 1;
        _ubState.items.push({
          id: 'ub-' + Date.now() + '-' + _ubState.seq,
          sourceType: 'pdf_page',
          pdfDocKey: docKey,
          pageNumber: p,
          totalPages: total,
          file: null,
          name: file.name + ' (Hal. ' + p + '/' + total + ')',
          size: file.size,
          uploadedSize: 0,
          status: 'QUEUED',
          message: 'Siap dirender & dianalisis (halaman ' + p + ' dari ' + total + ')',
          qrHint: '',
          parsed: null,
          existing: null,
          record: null,
        });
      }
      _ubToast('info', file.name + ': ' + pagesToQueue + ' halaman PDF ditambahkan ke antrean.', 3000);
      return pagesToQueue;
    } catch (err) {
      const errName = err && err.name ? String(err.name) : '';
      const errMsg = errName === 'PasswordException'
        ? 'PDF terkunci password. Hapus password dulu: ' + file.name
        : ('Gagal membaca PDF ' + file.name + ': ' + (err && err.message ? err.message : String(err)));
      _ubToast('error', errMsg, 5000);
      return 0;
    } finally {
      _ubState.loadingPdf = Math.max(0, _ubState.loadingPdf - 1);
      if (_ubState.loadingPdf === 0 && loadWrap) loadWrap.classList.add('hidden');
      _ubRender();
    }
  }

  async function handleResiBatchFiles(fileList) {
    if (!fileList || !fileList.length) return;
    if (_ubState.running) {
      _ubToast('warning', 'Tunggu proses yang sedang berjalan selesai dulu.');
      return;
    }
    const files = Array.from(fileList);
    let addedImg = 0;
    const pdfFiles = [];

    files.forEach((file) => {
      if (_ubIsPdfFile(file)) {
        pdfFiles.push(file);
        return;
      }
      if (!_ubIsImageFile(file)) {
        _ubToast('warning', 'Dilewati (bukan gambar/PDF): ' + file.name, 2500);
        return;
      }
      _ubState.seq += 1;
      _ubState.items.push({
        id: 'ub-' + Date.now() + '-' + _ubState.seq,
        sourceType: 'image',
        pdfDocKey: '',
        pageNumber: 0,
        totalPages: 0,
        file,
        name: file.name,
        size: file.size,
        uploadedSize: file.size,
        status: 'QUEUED',
        message: 'Siap diproses',
        qrHint: '',
        parsed: null,
        existing: null,
        record: null,
      });
      addedImg += 1;
    });

    if (addedImg > 0) _ubRender();

    for (const pf of pdfFiles) {
      await _ubEnqueuePdf(pf);
    }
  }

  function removeResiBatchItem(id) {
    if (_ubState.running) return;
    _ubState.items = _ubState.items.filter((it) => it.id !== id);
    _ubCleanupUnusedPdfDocs();
    _ubRender();
  }

  function clearResiBatchList() {
    if (_ubState.running) {
      _ubToast('warning', 'Tunggu proses yang sedang berjalan selesai dulu.');
      return;
    }
    _ubState.items = [];
    _ubCleanupUnusedPdfDocs();
    _ubRender();
  }

  async function _ubComputeSha256Bytes(buf) {
    try {
      if (!window.crypto || !window.crypto.subtle) return '';
      const hash = await window.crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(hash))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch (_) {
      return '';
    }
  }

  async function _ubComputeSha256(file) {
    try {
      const buf = await file.arrayBuffer();
      return await _ubComputeSha256Bytes(buf);
    } catch (_) {
      return '';
    }
  }

  function _ubBase64ToBytes(base64) {
    const bin = atob(base64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }

  function _ubScanQrFromFile(file) {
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

  function _ubRenderPdfPageQueued(item) {
    const run = async () => {
      const entry = _ubState.pdfDocs[item.pdfDocKey];
      if (!entry || !entry.doc) {
        throw new Error('Dokumen PDF sudah ditutup. Silakan pilih ulang file PDF.');
      }
      const page = await entry.doc.getPage(item.pageNumber);
      let canvas = null;
      try {
        const vp1 = page.getViewport({ scale: 1 });
        const maxSide = Math.max(vp1.width, vp1.height) || 1;
        const scale = Math.min(3.0, Math.max(1.0, PDF_MAX_DIM_PX / maxSide));
        const viewport = page.getViewport({ scale });

        canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext('2d', { alpha: false });
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const renderTask = page.render({ canvasContext: ctx, viewport });
        await renderTask.promise;

        const dataUrl = canvas.toDataURL('image/jpeg', PDF_JPEG_QUALITY);
        const base64 = dataUrl.split(',')[1] || '';
        if (!base64) throw new Error('Gagal merender halaman PDF ke gambar.');

        const bytes = _ubBase64ToBytes(base64);
        const sha256 = await _ubComputeSha256Bytes(bytes.buffer);
        const safeName = item.name.replace(/[^\w.\-() ]+/g, '_') + '.jpg';
        const pageFile = new File([new Blob([bytes], { type: 'image/jpeg' })], safeName, {
          type: 'image/jpeg',
        });
        const qrHint = await _ubScanQrFromFile(pageFile);

        return {
          base64,
          mimeType: 'image/jpeg',
          fileSize: bytes.byteLength,
          sha256,
          qrHint,
        };
      } finally {
        try {
          if (typeof page.cleanup === 'function') page.cleanup();
        } catch (_) {}
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
        }
      }
    };

    const next = _ubState.pdfRenderChain.then(run, run);
    _ubState.pdfRenderChain = next.catch(() => {});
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
          const ctx = canvas.getContext('2d', { alpha: false });
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
          const base64 = dataUrl.split(',')[1] || '';
          canvas.width = 0;
          canvas.height = 0;
          resolve({ base64, mimeType: 'image/jpeg', width: w, height: h });
        } catch (err) {
          reject(err);
        } finally {
          URL.revokeObjectURL(objUrl);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        reject(new Error('Format gambar tidak didukung browser (mis. HEIC). Simpan sebagai JPG/PNG/PDF.'));
      };
      img.src = objUrl;
    });
  }

  async function _ubExtractInvokePayload(error) {
    const out = { message: 'Terjadi kesalahan tidak diketahui', code: '', retryAfterSec: 0, status: 0 };
    if (!error) return out;
    out.message = String(error.message || error);
    try {
      if (error.context) {
        out.status = Number(error.context.status || 0);
        if (typeof error.context.json === 'function') {
          const j = await error.context.json();
          if (j) {
            if (j.error || j.message) out.message = String(j.error || j.message);
            if (j.code) out.code = String(j.code);
            if (j.retry_after_sec) out.retryAfterSec = Number(j.retry_after_sec) || 0;
          }
        }
      }
    } catch (_) {}
    if (!out.retryAfterSec) {
      const m = out.message.match(/retry\s+in\s+([\d.]+)\s*s/i);
      if (m) out.retryAfterSec = Math.ceil(Number(m[1]) || 0);
    }
    return out;
  }

  async function _ubWaitAiSlot(item) {
    if (_ubState.lastAiCallAt <= 0) return;
    const elapsed = Date.now() - _ubState.lastAiCallAt;
    const waitMs = AI_MIN_INTERVAL_MS - elapsed;
    if (waitMs <= 100) return;
    item.message = 'Menunggu jeda aman kuota AI (' + (waitMs / 1000).toFixed(1) + ' dtk)...';
    _ubRender();
    await _ubSleep(waitMs);
  }

  async function _ubProcessSingle(item, mode) {
    if (typeof supabaseClient === 'undefined' || !supabaseClient) {
      item.status = 'ERROR';
      item.message = 'Klien Supabase belum siap.';
      return;
    }

    const effectiveMode = (mode === 'smart_retry' && item.parsed)
      ? (_ubState.autoSave ? 'save_only' : 'local_preview')
      : mode;

    if (effectiveMode === 'local_preview') {
      item.status = 'PREVIEW';
      item.message = 'Hasil baca AI sebelumnya siap disimpan ke Pending.';
      return;
    }

    item.status = 'PROCESSING';
    item.message = effectiveMode === 'save_only'
      ? 'Menyimpan hasil baca sebelumnya ke Pending (tanpa panggil AI)...'
      : (item.sourceType === 'pdf_page' ? 'Merender halaman PDF & membaca QR...' : 'Membaca QR & mengompres foto...');
    _ubRender();

    try {
      let body;
      let isAiCall = false;

      if (effectiveMode === 'save_only') {
        body = {
          mode: 'save_only',
          dryRun: false,
          fileName: item.name,
          mimeType: 'image/jpeg',
          fileSize: item.uploadedSize || item.size,
          sha256: item.sha256 || '',
          qrHint: item.qrHint || '',
          uploadedBy: _ubGetActor(),
          shopCode: _ubGetShopCode(),
          parsed: item.parsed,
        };
      } else {
        isAiCall = true;
        let base64, mimeType, fileSize, sha256, qrHint;
        if (item.sourceType === 'pdf_page') {
          const rendered = await _ubRenderPdfPageQueued(item);
          base64 = rendered.base64;
          mimeType = rendered.mimeType;
          fileSize = rendered.fileSize;
          sha256 = rendered.sha256;
          qrHint = rendered.qrHint;
        } else {
          const [imgSha, compressed, imgQr] = await Promise.all([
            _ubComputeSha256(item.file),
            _ubCompressImage(item.file),
            _ubScanQrFromFile(item.file),
          ]);
          base64 = compressed.base64;
          mimeType = compressed.mimeType;
          fileSize = item.size;
          sha256 = imgSha;
          qrHint = imgQr;
        }

        item.uploadedSize = fileSize;
        item.sha256 = sha256;
        item.qrHint = qrHint;

        body = {
          mode: _ubState.autoSave ? 'extract_and_save' : 'extract_only',
          dryRun: !_ubState.autoSave,
          imageBase64: base64,
          mimeType,
          fileName: item.name,
          fileSize,
          sha256,
          qrHint,
          uploadedBy: _ubGetActor(),
          shopCode: _ubGetShopCode(),
        };
      }

      let data = null;
      let lastErrInfo = null;
      const maxAttempts = isAiCall ? (1 + MAX_429_RETRIES) : 1;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (isAiCall) {
          await _ubWaitAiSlot(item);
          const shortQr = item.qrHint && item.qrHint.length > 32 ? item.qrHint.slice(0, 32) + '...' : item.qrHint;
          item.message = shortQr
            ? 'Menganalisis via AI Vision (QR: ' + shortQr + ')' + (attempt > 1 ? ' [ulang ' + attempt + ']' : '') + '...'
            : 'Menganalisis via AI Vision' + (attempt > 1 ? ' [ulang ' + attempt + ']' : '') + '...';
          _ubRender();
          _ubState.lastAiCallAt = Date.now();
        }

        const res = await supabaseClient.functions.invoke(EDGE_FN_NAME, { body });
        if (!res.error) {
          data = res.data;
          lastErrInfo = null;
          break;
        }

        lastErrInfo = await _ubExtractInvokePayload(res.error);
        item.errorCode = '';
        const errMsg = String(lastErrInfo.message || '');
        const isRateLimit = (
          lastErrInfo.code === 'RATE_LIMIT' ||
          lastErrInfo.status === 429 ||
          /exceeded your current quota|rate.?limit/i.test(errMsg)
        );
        const isDaily = (
          lastErrInfo.code === 'DAILY_QUOTA' ||
          /per\s*day|daily|limit:\s*0\b/i.test(errMsg)
        );
        const isConfigOrDbErr = /resi_import_log|resi_import_items|GEMINI_API_KEY|SUPABASE_URL|Body JSON|imageBase64|belum diset|tidak valid|\b404\b|not found/i.test(errMsg);
        const isTransient = !isConfigOrDbErr && (
          lastErrInfo.code === 'TRANSIENT' ||
          lastErrInfo.code === 'TIMEOUT' ||
          [408, 502, 503, 504].includes(Number(lastErrInfo.status)) ||
          /failed to fetch|fetch failed|network|timeout|timed.?out|aborted|overload|unavailable|high demand|try again|bad gateway|gateway|relay/i.test(errMsg)
        );

        if (isAiCall && isRateLimit && !isDaily && attempt < maxAttempts) {
          const waitSec = Math.min(65, Math.max(6, (lastErrInfo.retryAfterSec || 15) + 2));
          for (let s = waitSec; s > 0; s--) {
            item.message = 'Limit per menit tercapai, tunggu ' + s + ' dtk lalu lanjut otomatis...';
            if (s === waitSec || s <= 3 || s % 5 === 0) _ubRender();
            await _ubSleep(1000);
          }
          _ubState.lastAiCallAt = 0;
          continue;
        }
        if (isAiCall && isTransient && !isDaily && attempt < maxAttempts) {
          const waitSec = 4 * attempt;
          for (let s = waitSec; s > 0; s--) {
            item.message = 'Koneksi/server sibuk sementara, coba ulang ' + (attempt + 1) + ' dalam ' + s + ' dtk...';
            if (s === waitSec || s <= 2 || s % 4 === 0) _ubRender();
            await _ubSleep(1000);
          }
          _ubState.lastAiCallAt = 0;
          continue;
        }
        if (isAiCall && isDaily) {
          item.errorCode = 'DAILY_QUOTA';
        }
        break;
      }

      if (lastErrInfo) {
        if (isAiCall) _ubState.lastAiCallAt = Date.now();
        item.status = 'ERROR';
        item.message = item.errorCode === 'DAILY_QUOTA'
          ? 'Kuota harian AI Vision habis (' + lastErrInfo.message + '). Cek GEMINI_MODEL / GEMINI_FALLBACK_MODELS atau tunggu reset kuota.'
          : lastErrInfo.message;
        return;
      }

      if (!data || !data.ok) {
        item.status = 'ERROR';
        item.message = (data && data.error) ? String(data.error) : 'Respons Edge Function tidak valid.';
        if (data && data.parsed) item.parsed = data.parsed;
        return;
      }

      if (isAiCall) _ubState.lastAiCallAt = Date.now();
      item.errorCode = '';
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
    let previewCount = 0;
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
      if (progLbl) progLbl.textContent = 'Memproses ' + done + ' / ' + total + ' item...';
      if (progPct) progPct.textContent = pct + '%';
      if (progBar) progBar.style.width = pct + '%';
    };

    updateProgress();
    _ubRender();

    let quotaExhausted = false;

    const worker = async () => {
      while (cursor < targets.length && !quotaExhausted) {
        const idx = cursor++;
        const item = targets[idx];
        await _ubProcessSingle(item, mode);
        done += 1;
        if (item.status === 'INSERTED') insertedCount += 1;
        else if (item.status === 'PREVIEW') previewCount += 1;
        else if (item.status === 'DUPLICATE') dupCount += 1;
        else if (item.status === 'ERROR') {
          errCount += 1;
          if (item.errorCode === 'DAILY_QUOTA') quotaExhausted = true;
        }
        updateProgress();
        _ubRender();
        if (quotaExhausted) break;
      }
    };

    const workers = [];
    for (let i = 0; i < Math.min(MAX_CONCURRENCY, targets.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    _ubState.running = false;
    const remainingCount = Math.max(0, total - done);
    if (progLbl) {
      progLbl.textContent = quotaExhausted
        ? 'Dijeda (kuota harian AI habis): ' + done + ' / ' + total + ' item (' + remainingCount + ' masih Antre).'
        : 'Selesai: ' + done + ' / ' + total + ' item.';
    }
    _ubRender();

    if (insertedCount > 0 && typeof window.refreshResiPendingList === 'function') {
      window.refreshResiPendingList({ renderModal: _ubIsPendingModalOpen() }).catch(() => {});
    }

    const parts = [];
    if (insertedCount) parts.push(insertedCount + ' masuk Pending');
    if (previewCount) parts.push(previewCount + ' preview');
    if (dupCount) parts.push(dupCount + ' duplikat');
    if (errCount) parts.push(errCount + ' gagal');
    if (quotaExhausted && remainingCount > 0) parts.push(remainingCount + ' tetap Antre');
    if (parts.length) {
      _ubToast(
        (errCount || quotaExhausted) ? 'warning' : 'success',
        (quotaExhausted ? 'Batch dijeda (kuota harian AI habis): ' : 'Batch selesai: ') + parts.join(', ') + '.',
        quotaExhausted ? 7000 : 4500
      );
    }
  }

  function startResiBatchProcess() {
    if (_ubState.loadingPdf > 0) {
      _ubToast('info', 'Tunggu pembacaan halaman PDF selesai terlebih dahulu.');
      return;
    }
    const queued = _ubState.items.filter((it) => it.status === 'QUEUED');
    if (!queued.length) {
      _ubToast('info', 'Pilih minimal satu foto atau PDF resi terlebih dahulu.');
      return;
    }
    _ubRunQueue(queued, 'extract_and_save');
  }

  function retryFailedResiBatch() {
    const failed = _ubState.items.filter((it) => it.status === 'ERROR');
    if (!failed.length) return;
    _ubRunQueue(failed, 'smart_retry');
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
    const autoSaveChk = document.getElementById('ub-auto-save');
    if (autoSaveChk) autoSaveChk.checked = _ubState.autoSave;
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
      startBtn.disabled = _ubState.running || _ubState.loadingPdf > 0 || counts.QUEUED === 0;
      startBtn.textContent = _ubState.running
        ? 'Memproses...'
        : (_ubState.loadingPdf > 0
            ? 'Membaca PDF...'
            : (counts.QUEUED > 0 ? 'Proses ' + counts.QUEUED + ' Item' : 'Proses File'));
    }
    if (retryBtn) {
      const savedParsedCount = _ubState.items.filter((it) => it.status === 'ERROR' && it.parsed).length;
      retryBtn.classList.toggle('hidden', _ubState.running || counts.ERROR === 0);
      retryBtn.textContent = savedParsedCount > 0 && savedParsedCount === counts.ERROR
        ? 'Simpan Ulang (' + counts.ERROR + ')'
        : 'Coba Lagi Gagal';
    }
    if (savePrevBtn) savePrevBtn.classList.toggle('hidden', _ubState.running || counts.PREVIEW === 0);
    if (clearBtn) clearBtn.disabled = _ubState.running || _ubState.loadingPdf > 0;
    if (progWrap && !_ubState.items.length) progWrap.classList.add('hidden');

    if (!_ubState.items.length) {
      listEl.innerHTML = '<div class="py-8 text-center text-xs font-medium text-slate-400 bg-white rounded-xl border border-dashed border-slate-200">Belum ada foto atau PDF dipilih.</div>';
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
      const typeBadge = it.sourceType === 'pdf_page'
        ? '<span class="px-1.5 py-0.5 rounded-md text-[9px] font-black bg-rose-100 text-rose-700">PDF</span>'
        : '<span class="px-1.5 py-0.5 rounded-md text-[9px] font-black bg-sky-100 text-sky-700">IMG</span>';
      const sizeLabel = it.sourceType === 'pdf_page'
        ? (it.uploadedSize ? _ubFormatSize(it.uploadedSize) + ' JPEG' : '')
        : _ubFormatSize(it.size);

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
          : '<p class="mt-1 text-[10px] text-amber-700 font-semibold">Daftar produk tidak terbaca pada halaman/foto ini.</p>';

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
        '        ' + typeBadge,
        '        <span class="text-xs font-bold text-slate-800 truncate">' + _ubEsc(it.name) + '</span>',
        (sizeLabel ? '        <span class="text-[10px] text-slate-400">' + sizeLabel + '</span>' : ''),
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

  function _ubScheduleInject() {
    if (_ubState.injectTimer) return;
    _ubState.injectTimer = setTimeout(() => {
      _ubState.injectTimer = null;
      const missingBar = Boolean(
        document.querySelector('button[onclick*="openPendingResiListModal"]') &&
        !document.getElementById('btn-upload-resi-bar')
      );
      const missingModal = Boolean(
        document.querySelector('#modal-resi-pending-list button[onclick*="refreshResiPendingList"]') &&
        !document.getElementById('btn-upload-resi-modal')
      );
      if (missingBar || missingModal) {
        _ubInjectButtons();
      }
    }, 120);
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

    if (!_ubState.observer && typeof MutationObserver === 'function' && document.body) {
      _ubState.observer = new MutationObserver(_ubScheduleInject);
      _ubState.observer.observe(document.body, { childList: true, subtree: true });
    }

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const m = document.getElementById('modal-resi-upload-batch');
        if (m && !m.classList.contains('hidden') && !_ubState.running && _ubState.loadingPdf === 0) {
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
// --- Helper Jenis Pengiriman (2 kategori: INSTANT / SAMEDAY & REGULER / HEMAT / KARGO) ---
function _ubDetectShippingType(obj) {
  const blob = [
    obj?.jenis_pengiriman,
    obj?.layanan_pengiriman,
    obj?.pengiriman,
    obj?.shipping_type,
    obj?.ekspedisi,
    obj?.kurir,
    obj?.raw_text,
    obj?.ocr_text,
    obj?.keterangan
  ].filter(Boolean).join(' ').toUpperCase();

  if (/\b(INSTANT|SAMEDAY|SAME\s*DAY|GOSEND|GRABEXPRESS|GRAB\s*INSTANT|SHOPEE\s*INSTANT|SPX\s*INSTANT|INSTAN)\b/.test(blob)) {
    return 'INSTANT / SAMEDAY';
  }
  if (/\b(REGULER|REGULAR|HEMAT|ECONOMY|EKONOMI|KARGO|CARGO|JTR|SICEPAT\s*GOKIL|SPX\s*HEMAT|SPX\s*STANDARD|JNT\s*CARGO|ANTERAJA)\b/.test(blob)) {
    return 'REGULER / HEMAT / KARGO';
  }
  return '';
}

function _ubPrependShippingToKeterangan(keterangan, shippingType) {
  const ship = String(shippingType || '').trim().toUpperCase();
  let ket = String(keterangan || '').trim();
  if (!ship) return ket;

  ket = ket.replace(/\[(INSTANT\s*\/\s*SAMEDAY|REGULER\s*\/\s*HEMAT\s*\/\s*KARGO)\]\s*/gi, '');
  if (/\bResi\s*:/i.test(ket)) {
    return ket.replace(/\b(Resi\s*:)/i, `[${ship}] $1`);
  }
  return ket ? `[${ship}] ${ket}` : `[${ship}]`;
}

window._ubDetectShippingType = _ubDetectShippingType;
window._ubPrependShippingToKeterangan = _ubPrependShippingToKeterangan;