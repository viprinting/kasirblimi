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
  const MAX_PDF_PAGES = 300;
  const PDF_SAVE_CONCURRENCY = 3;
  const GRID_MAX_SLOTS = 4;
  const GRID_CELL_W = 1040;
  const GRID_CELL_H = 1400;
  const GRID_GAP = 24;
  const GRID_HEADER_H = 44;
  const GRID_JPEG_QUALITY = 0.82;
  const QR_TIMEOUT_MS = 3500;
  const PDFJS_CDN_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
  const PDFJS_WORKER_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

  const _ubState = {
    items: [],
    running: false,
    autoSave: true,
    usePdfText: true,
    useGrid: true,
    loadingPdf: 0,
    lastAiCallAt: 0,
    seq: 0,
    qrChain: Promise.resolve(),
    pdfRenderChain: Promise.resolve(),
    pdfDocs: {},
    pdfJsPromise: null,
    observer: null,
    injectTimer: null,
    renderTimer: null,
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
      '      <p class="text-[11px] text-slate-500 mt-0.5">Hybrid: teks PDF langsung (0 AI) + Grid 2x2 (hemat 4x kuota AI) + cadangan multi-model</p>',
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
      '      <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5">',
      '        <label class="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 cursor-pointer select-none">',
      '          <input type="checkbox" id="ub-auto-save" checked onchange="toggleResiBatchAutoSave(this.checked)" class="w-4 h-4 accent-indigo-600 rounded">',
      '          <span>Langsung ke Pending</span>',
      '        </label>',
      '        <label class="inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-700 cursor-pointer select-none" title="Ekstrak teks asli PDF Seller Centre tanpa memakai kuota AI">',
      '          <input type="checkbox" id="ub-use-pdf-text" checked onchange="toggleResiBatchPdfText(this.checked)" class="w-3.5 h-3.5 accent-emerald-600 rounded">',
      '          <span>Teks PDF (0 AI)</span>',
      '        </label>',
      '        <label class="inline-flex items-center gap-1.5 text-[11px] font-bold text-violet-700 cursor-pointer select-none" title="Gabung hingga 4 resi dalam 1 panggilan AI Vision">',
      '          <input type="checkbox" id="ub-use-grid" checked onchange="toggleResiBatchGrid(this.checked)" class="w-3.5 h-3.5 accent-violet-600 rounded">',
      '          <span>Grid 2x2 (4x hemat)</span>',
      '        </label>',
      '      </div>',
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

  function toggleResiBatchPdfText(checked) {
    _ubState.usePdfText = Boolean(checked);
  }

  function toggleResiBatchGrid(checked) {
    _ubState.useGrid = Boolean(checked);
  }

  function _ubScheduleRender() {
    if (_ubState.renderTimer) return;
    _ubState.renderTimer = setTimeout(() => {
      _ubState.renderTimer = null;
      _ubRender();
    }, 220);
  }

  function _ubNormHomoglyphs(str) {
    const map = {
      '\u0391': 'A', '\u0392': 'B', '\u0395': 'E', '\u0397': 'H', '\u0399': 'I',
      '\u039A': 'K', '\u039C': 'M', '\u039D': 'N', '\u039F': 'O', '\u03A1': 'P',
      '\u03A4': 'T', '\u03A5': 'Y', '\u03A7': 'X', '\u0396': 'Z',
      '\u0410': 'A', '\u0412': 'B', '\u0415': 'E', '\u041A': 'K', '\u041C': 'M',
      '\u041D': 'H', '\u041E': 'O', '\u0420': 'P', '\u0421': 'C', '\u0422': 'T',
      '\u0425': 'X',
    };
    return String(str || '').replace(/[\u0391-\u03A7\u0410-\u0425]/g, (ch) => map[ch] || ch);
  }

  function _ubJoinRowTokens(tokens) {
    if (!tokens || !tokens.length) return '';
    let out = '';
    let prev = null;
    for (let i = 0; i < tokens.length; i++) {
      const cur = tokens[i];
      const s = String(cur.str || '').replace(/\s+/g, ' ');
      if (!s) continue;
      if (prev) {
        const gap = cur.x - (prev.x + prev.w);
        if (gap > 1.2 && !/\s$/.test(out) && !/^\s/.test(s)) out += ' ';
      }
      out += s;
      prev = cur;
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  function _ubGroupTokensByRow(tokens, yTol) {
    if (!tokens.length) return [];
    const sorted = tokens.slice().sort((a, b) => (a.y - b.y) || (a.x - b.x));
    const rows = [];
    for (let i = 0; i < sorted.length; i++) {
      const tok = sorted[i];
      let target = null;
      for (let r = rows.length - 1; r >= 0 && r >= rows.length - 3; r--) {
        const tol = yTol || Math.max(3, Math.min(tok.h || 8, rows[r].h || 8) * 0.45);
        if (Math.abs(tok.y - rows[r].y) <= tol) {
          target = rows[r];
          break;
        }
      }
      if (!target) {
        target = { y: tok.y, h: tok.h || 8, tokens: [tok] };
        rows.push(target);
      } else {
        target.tokens.push(tok);
        target.y = (target.y * (target.tokens.length - 1) + tok.y) / target.tokens.length;
        target.h = Math.max(target.h, tok.h || 8);
      }
    }
    rows.sort((a, b) => a.y - b.y);
    rows.forEach((r) => {
      r.tokens.sort((a, b) => a.x - b.x);
      r.text = _ubJoinRowTokens(r.tokens);
    });
    return rows;
  }

  function _ubExtractPdfPageTextParsed(item) {
    const run = async () => {
      const entry = _ubState.pdfDocs[item.pdfDocKey];
      if (!entry || !entry.doc) return { ok: false, reason: 'Dokumen PDF tidak tersedia.' };
      const pdfjsLib = await _ubEnsurePdfJs();
      const page = await entry.doc.getPage(item.pageNumber);
      try {
        const vp1 = page.getViewport({ scale: 1 });
        const tc = await page.getTextContent({ includeMarkedContent: false });
        const rawItems = Array.isArray(tc && tc.items) ? tc.items : [];
        if (!rawItems.length) return { ok: false, reason: 'Halaman PDF tanpa lapisan teks (scan/gambar).' };

        const tokens = [];
        for (let i = 0; i < rawItems.length; i++) {
          const it = rawItems[i];
          const str = String(it && it.str || '').replace(/[\r\n\t]+/g, ' ').trim();
          if (!str) continue;
          const tr = Array.isArray(it.transform) ? it.transform : [1, 0, 0, 1, 0, 0];
          const t = (pdfjsLib.Util && typeof pdfjsLib.Util.transform === 'function')
            ? pdfjsLib.Util.transform(vp1.transform, tr)
            : [tr[0], tr[1], tr[2], tr[3], tr[4], vp1.height - tr[5]];
          const horizMag = Math.abs(t[0] || 0);
          const rotMag = Math.abs(t[1] || 0);
          if (rotMag > Math.max(0.5, horizMag * 0.5)) continue;
          const h = Math.max(4, Math.hypot(t[2] || 0, t[3] || 0) || Math.abs(Number(it.height || 0)) || 8);
          const w = Math.max(0, Number(it.width || 0));
          tokens.push({ str, norm: _ubNormHomoglyphs(str), x: Number(t[4] || 0), y: Number(t[5] || 0), w, h });
        }

        if (!tokens.length) return { ok: false, reason: 'Halaman PDF tidak memuat teks horizontal.' };
        const rows = _ubGroupTokensByRow(tokens);
        const fullText = rows.map((r) => _ubNormHomoglyphs(r.text)).join('\n');
        const compactLen = fullText.replace(/\s+/g, '').length;
        if (compactLen < 60) return { ok: false, reason: 'Teks PDF terlalu sedikit (kemungkinan gambar scan).' };

        // Cek multi-resi dalam 1 halaman (mis. kertas A4 berisi 2-4 label)
        const resiSet = new Set();
        const orderSet = new Set();
        const reResiAll = /(?:No\.?\s*Resi|Tracking\s*(?:No|ID|Number)?|AWB)\s*:?\s*([A-Z0-9][A-Z0-9\-]{7,30})/gi;
        const reOrdAll = /(?:No\.?\s*Pesanan|Order\s*(?:ID|No|Number)?(?:\s*\(\d+\))?)\s*:?\s*([A-Z0-9][A-Z0-9\-]{7,30})/gi;
        let mAll;
        while ((mAll = reResiAll.exec(fullText)) !== null) {
          const val = String(mAll[1] || '').toUpperCase().replace(/[^A-Z0-9\-]/g, '');
          if (val.length >= 8 && /\d/.test(val)) resiSet.add(val);
        }
        while ((mAll = reOrdAll.exec(fullText)) !== null) {
          const val = String(mAll[1] || '').toUpperCase().replace(/[^A-Z0-9\-]/g, '');
          if (val.length >= 8 && /\d/.test(val)) orderSet.add(val);
        }
        if (resiSet.size > 1 || orderSet.size > 1) {
          return { ok: false, forceSingleAi: true, reason: 'Terdeteksi >1 resi dalam 1 halaman PDF — diproses 1x1 via AI.' };
        }

        // 1. Platform
        let platform = 'OTHER';
        if (/\b(SPXID|SHOPEE|SPX\s*EXPRESS|SPX\s*HEMAT|SPX\s*INSTANT|SPX\s*STANDARD|SHOPEE\s*EXPRESS)\b/i.test(fullText) || /\bSPX\b/i.test(fullText)) {
          platform = 'SHOPEE';
        } else if (/\bTIKTOK\s*SHOP\b|\bTOKOPEDIA\s*&\s*TIKTOK\b|\bTIKTOK\b/i.test(fullText)) {
          platform = 'TIKTOK';
        } else if (/\bTOKOPEDIA\b/i.test(fullText)) {
          platform = 'TOKOPEDIA';
        } else if (/\bLAZADA\b|\bLEX\s*ID\b/i.test(fullText)) {
          platform = 'LAZADA';
        }
        if (platform === 'OTHER') {
          return { ok: false, fullText, reason: 'Platform belum dikenali dari teks PDF.' };
        }

        // 2. No. Resi & No. Pesanan
        let noResi = Array.from(resiSet)[0] || '';
        if (!noResi) {
          const mSpx = fullText.match(/\b(SPXID[0-9A-Z]{8,22})\b/i);
          if (mSpx) noResi = String(mSpx[1]).toUpperCase();
        }
        let noPesanan = Array.from(orderSet)[0] || '';
        if (!noPesanan) {
          const mPesan = fullText.match(/Pesan\s*:\s*\(([A-Z0-9]{10,24})\)/i);
          if (mPesan && /\d/.test(mPesan[1])) noPesanan = String(mPesan[1]).toUpperCase();
        }
        if (!noResi && !noPesanan) {
          return { ok: false, fullText, reason: 'No. Resi / No. Pesanan tidak terbaca dari teks PDF.' };
        }

        // 3. Ekspedisi / Layanan Pengiriman
        let courier = '';
        if (/\b(SPX|SHOPEE\s*EXPRESS)\b/i.test(fullText)) courier = 'SPX';
        else if (/\bJ&T\b|\bJNT\b/i.test(fullText)) courier = 'J&T';
        else if (/\bJNE\b/i.test(fullText)) courier = 'JNE';
        else if (/\bSICEPAT\b/i.test(fullText)) courier = 'SiCepat';
        else if (/\bANTERAJA\b/i.test(fullText)) courier = 'AnterAja';
        else if (/\bID\s*EXPRESS\b/i.test(fullText)) courier = 'ID Express';
        else if (/\bNINJA\b/i.test(fullText)) courier = 'Ninja';
        else if (/\bLEX\b/i.test(fullText)) courier = 'LEX';
        else if (/\b(GOSEND|GO[-_\s]*SEND|GOJEK|GO[-_\s]*JEK)\b/i.test(fullText)) courier = 'GoSend';
        else if (/\b(GRABEXPRESS|GRAB[-_\s]*EXPRESS|GRAB\s*INSTANT|GRAB\s*SEND|GRABSEND)\b/i.test(fullText)) courier = 'GrabExpress';
        else if (/\bLALAMOVE\b/i.test(fullText)) courier = 'Lalamove';
        else if (/\bMAXIM\b/i.test(fullText)) courier = 'Maxim';
        else if (/\bBORZO\b/i.test(fullText)) courier = 'Borzo';

        let svc = '';
        const _pdfSrcName = (typeof item !== 'undefined' && (item?.file?.name || item?.name || item?.fileName)) || '';
        if (/\b(INSTANT|INSTAN|SAMEDAY|SAME[-_\s]*DAY|GOSEND|GO[-_\s]*SEND|GOJEK|GO[-_\s]*JEK|GRABEXPRESS|GRAB[-_\s]*EXPRESS|GRAB\s*INSTANT|GRAB\s*SEND|GRABSEND|LALAMOVE|MAXIM|BORZO)\b/i.test(fullText)) svc = 'Instant / Sameday';
        else if (!noResi && /(?:^|[^a-z])(instan|instant|sameday|same[-_\s]*day|gosend|go[-_\s]*send|grabexpress|grab[-_\s]*express)(?:[^a-z]|$)/i.test(String(_pdfSrcName))) svc = 'Instant / Sameday';
        else if (/\b(KARGO|CARGO|JTR|GOKIL)\b/i.test(fullText)) svc = 'Kargo';
        else if (/\b(HEMAT|ECO|ECONOMY|EKONOMI)\b/i.test(fullText)) svc = 'Hemat';
        else if (/\b(STD|STANDARD|REG|REGULER|REGULAR|EZ)\b/i.test(fullText)) svc = 'Standard (Reguler)';
        const ekspedisi = [courier, svc].filter(Boolean).join(' ').trim();

        // 4. Cari header tabel produk terlebih dahulu (sebagai batas bawah blok Pengirim)
        let headerRowIdx = -1;
        let colNameTok = null;
        let colSkuTok = null;
        let colVarTok = null;
        let colQtyTok = null;

        for (let r = 0; r < rows.length; r++) {
          const rt = _ubNormHomoglyphs(rows[r].text);
          if (!/(Nama\s*Produk|Product\s*Name|Nama\s*Barang|Item\s*Name|\bProduk\b)/i.test(rt)) continue;
          if (!/\b(Qty|Jumlah|Quantity|Jml)\b/i.test(rt)) continue;
          headerRowIdx = r;
          for (let k = 0; k < rows[r].tokens.length; k++) {
            const tk = rows[r].tokens[k];
            const tn = tk.norm;
            if (!colNameTok && /(Nama\s*Produk|Product\s*Name|Nama\s*Barang|Item\s*Name|^Nama$|^Produk$)/i.test(tn)) {
              colNameTok = tk;
            }
            if (!colSkuTok && /\bSKU\b/i.test(tn)) colSkuTok = tk;
            if (!colVarTok && /\b(Variasi|Variant|Varian)\b/i.test(tn)) colVarTok = tk;
            if (!colQtyTok && /\b(Qty|Jumlah|Quantity|Jml)\b/i.test(tn)) colQtyTok = tk;
          }
          break;
        }
        if (headerRowIdx < 0 || !colNameTok || !colQtyTok) {
          return { ok: false, fullText, reason: 'Header tabel produk PDF tidak dikenali.' };
        }
        const tableHeaderY = rows[headerRowIdx].y;

        // 5. Ekstraksi Pengirim & Penerima berbasis kolom X/Y
        let recAnchor = null;
        let sndAnchor = null;
        for (let i = 0; i < tokens.length; i++) {
          const tk = tokens[i];
          if (tk.y >= tableHeaderY - 2) continue;
          if (!recAnchor && /(?:^|\s)(?:Penerima|Recipient|Kepada|To)\s*:/i.test(tk.norm)) recAnchor = tk;
          if (!sndAnchor && /(?:^|\s|[a-z0-9])(?:Pengirim|Rengirim|Sender|From|Penjual|Seller)\s*:/i.test(tk.norm)) sndAnchor = tk;
        }
        if (!sndAnchor) {
          return { ok: false, fullText, reason: 'Label Pengirim tidak ditemukan di teks PDF.' };
        }

        const addrStopRe = /^(?:(?:\+?62|08)\d{5,}|\d{9,15}\b|(?:KOTA|KAB\.?|KABUPATEN|PROV\.?|PROVINSI|KEC\.?|KECAMATAN|KEL\.?|KELURAHAN|JL\.?|JALAN|GG\.?|GANG|BLOK|RT\b|RW\b|BERAT|BATAS\s*KIRIM|NO\.?\s*PESANAN|NO\.?\s*RESI|NO\.?\s*TELP|TELP\.?|HP\b|WA\b|COD\b|OFFICE\b|HOME\b|RUMAH\b|KANTOR\b|GEDUNG\b|RUKO\b|KOMP\.?|KOMPLEK|PERUM\.?|PERUMAHAN|DESA\b|DUSUN\b|KP\.?|KAMPUNG)\b)/i;
        const phoneRe = /(?:\+?62|08)\d{6,13}/;

        let sndTokens = [];
        let recTokens = [];
        if (recAnchor && Math.abs(sndAnchor.y - recAnchor.y) <= 50 && Math.abs(sndAnchor.x - recAnchor.x) > 30) {
          if (sndAnchor.x > recAnchor.x) {
            const splitX = sndAnchor.x - 5;
            sndTokens = tokens.filter((tk) => tk.x >= splitX && tk.y >= sndAnchor.y - 4 && tk.y < tableHeaderY - 4);
            recTokens = tokens.filter((tk) => tk.x < splitX && tk.y >= recAnchor.y - 4 && tk.y < tableHeaderY - 4);
          } else {
            const splitX = recAnchor.x - 5;
            sndTokens = tokens.filter((tk) => tk.x < splitX && tk.y >= sndAnchor.y - 4 && tk.y < tableHeaderY - 4);
            recTokens = tokens.filter((tk) => tk.x >= splitX && tk.y >= recAnchor.y - 4 && tk.y < tableHeaderY - 4);
          }
        } else {
          const endY = (recAnchor && recAnchor.y > sndAnchor.y) ? recAnchor.y - 2 : tableHeaderY - 4;
          sndTokens = tokens.filter((tk) => tk.y >= sndAnchor.y - 4 && tk.y < endY && tk.x >= sndAnchor.x - 8);
          if (recAnchor) {
            const rEndY = (sndAnchor.y > recAnchor.y) ? sndAnchor.y - 2 : tableHeaderY - 4;
            recTokens = tokens.filter((tk) => tk.y >= recAnchor.y - 4 && tk.y < rEndY && tk.x >= recAnchor.x - 8);
          }
        }

        const sndRows = _ubGroupTokensByRow(sndTokens);
        let pengirimNama = '';
        let pengirimTelp = '';
        let prevSndY = null;
        for (let i = 0; i < sndRows.length; i++) {
          const rawLine = sndRows[i].text;
          const normLine = _ubNormHomoglyphs(rawLine);
          if (!pengirimTelp) {
            const pm = normLine.match(phoneRe);
            if (pm) pengirimTelp = pm[0];
          }
          if (i === 0) {
            pengirimNama = rawLine.replace(/^.*?(?:Pengirim|Rengirim|Sender|From|Penjual|Seller)\s*:?\s*/i, '')
              .replace(/\s+(?:OFFICE|HOME|RUMAH|KANTOR)$/i, '')
              .replace(/\s+/g, ' ').trim();
            prevSndY = sndRows[i].y;
            continue;
          }
          if (i > 2) continue;
          if (prevSndY !== null && (sndRows[i].y - prevSndY) > Math.max(18, (sndAnchor.h || 8) * 2.2)) continue;
          if (addrStopRe.test(normLine)) {
            prevSndY = -999;
            continue;
          }
          if (prevSndY > -1 && normLine.length >= 2 && normLine.length <= 42 && !/\d{5,}/.test(normLine) && !/,/.test(normLine)) {
            if (!pengirimNama) pengirimNama = rawLine.trim();
            else pengirimNama = (pengirimNama + ' ' + rawLine.trim()).replace(/\s+/g, ' ').trim();
            prevSndY = sndRows[i].y;
          }
        }

        const recRows = _ubGroupTokensByRow(recTokens);
        let penerimaNama = '';
        let penerimaTelp = '';
        if (recRows.length) {
          penerimaNama = recRows[0].text.replace(/^.*?(?:Penerima|Recipient|Kepada|To)\s*:?\s*/i, '')
            .replace(/\s+(?:OFFICE|HOME|RUMAH|KANTOR)$/i, '')
            .replace(/\s+/g, ' ').trim();
          for (let i = 0; i < recRows.length; i++) {
            const pm = _ubNormHomoglyphs(recRows[i].text).match(phoneRe);
            if (pm) { penerimaTelp = pm[0]; break; }
          }
        }

        if (!pengirimNama || pengirimNama.length < 2 || /^(INDONESIA|SHOPEE|SPX|TIKTOK|TOKOPEDIA|LAZADA)$/i.test(pengirimNama)) {
          return { ok: false, fullText, reason: 'Nama pengirim tidak terbaca yakin dari teks PDF.' };
        }

        // 6. Ekstraksi baris tabel produk berdasarkan posisi kolom X
        let nameColX = colNameTok.x;
        if (/^#\s+/.test(colNameTok.norm)) nameColX = colNameTok.x + 10;
        const colDefs = [{ key: 'name', x: nameColX }];
        if (colSkuTok && colSkuTok.x > nameColX + 10) colDefs.push({ key: 'sku', x: colSkuTok.x });
        if (colVarTok && colVarTok.x > nameColX + 10) colDefs.push({ key: 'variasi', x: colVarTok.x });
        colDefs.push({ key: 'qty', x: colQtyTok.x });
        colDefs.sort((a, b) => a.x - b.x);

        const colOf = (tk) => {
          if (tk.x < nameColX - 4 && /^\d{1,3}\.?$/.test(tk.norm)) return 'num';
          for (let c = colDefs.length - 1; c >= 0; c--) {
            const tol = colDefs[c].key === 'qty' ? 24 : 10;
            if (tk.x >= colDefs[c].x - tol) return colDefs[c].key;
          }
          return 'name';
        };

        const tableEndRe = /^(?:Pesan|Catatan|Note|Notes|Qty\s*Total|Total\s*Qty|Total\s*Item|Total\s*Barang|Total\s*:|Subtotal|Pembayaran|COD\b|Order\s*ID|No\.?\s*Pesanan|No\.?\s*Resi|tokopedia\b)/i;
        const parsedItems = [];
        let curItem = null;
        let catatan = '';

        const headerBottomY = rows[headerRowIdx].y + Math.max(4, rows[headerRowIdx].h * 0.55);
        for (let r = headerRowIdx + 1; r < rows.length; r++) {
          const row = rows[r];
          if (row.y <= headerBottomY) continue;
          const rNorm = _ubNormHomoglyphs(row.text);
          if (!rNorm) continue;
          if (noResi && rNorm.replace(/\s+/g, '').toUpperCase() === noResi) continue;
          if (tableEndRe.test(rNorm)) {
            if (/^(?:Pesan|Catatan|Note|Notes)\s*:/i.test(rNorm)) {
              catatan = rNorm.replace(/^(?:Pesan|Catatan|Note|Notes)\s*:\s*/i, '').trim();
            }
            break;
          }

          const buckets = { num: [], name: [], sku: [], variasi: [], qty: [] };
          for (let k = 0; k < row.tokens.length; k++) {
            const tk = row.tokens[k];
            const key = colOf(tk);
            buckets[key].push(tk);
          }

          let numStr = _ubJoinRowTokens(buckets.num);
          let nameStr = _ubJoinRowTokens(buckets.name);
          const skuStr = _ubJoinRowTokens(buckets.sku);
          const varStr = _ubJoinRowTokens(buckets.variasi);
          const qtyStr = _ubJoinRowTokens(buckets.qty);

          // Jika "# Nama Produk" tergabung dalam 1 string seperti "1 HARIO Insulated..."
          if (!numStr && nameStr) {
            const mComb = nameStr.match(/^(\d{1,3})\.?\s+(.+)$/);
            if (mComb && (Number(mComb[1]) === parsedItems.length + 1 || (parsedItems.length === 0 && Number(mComb[1]) === 1))) {
              numStr = mComb[1];
              nameStr = mComb[2].trim();
            }
          }

          const isNewIdx = /^\d{1,3}\.?$/.test(numStr) && (Number(numStr.replace('.', '')) === parsedItems.length + 1 || parsedItems.length === 0);
          const qtyMatch = qtyStr.match(/^\d{1,4}$/);
          const qtyVal = qtyMatch ? Number(qtyMatch[0]) : 0;

          if (isNewIdx || (!curItem && (nameStr || skuStr || varStr || qtyVal > 0))) {
            curItem = {
              nama_produk: nameStr,
              name: nameStr,
              variasi: varStr,
              variant: varStr,
              sku: skuStr,
              qty: qtyVal > 0 ? qtyVal : 0,
              quantity: qtyVal > 0 ? qtyVal : 0,
              hasQty: qtyVal > 0,
            };
            parsedItems.push(curItem);
          } else if (curItem) {
            if (nameStr) {
              curItem.nama_produk = (curItem.nama_produk + ' ' + nameStr).replace(/\s+/g, ' ').trim();
              curItem.name = curItem.nama_produk;
            }
            if (skuStr) curItem.sku = (curItem.sku + ' ' + skuStr).replace(/\s+/g, ' ').trim();
            if (varStr) {
              curItem.variasi = (curItem.variasi + ' ' + varStr).replace(/\s+/g, ' ').trim();
              curItem.variant = curItem.variasi;
            }
            if (qtyVal > 0 && !curItem.hasQty) {
              curItem.qty = qtyVal;
              curItem.quantity = qtyVal;
              curItem.hasQty = true;
            }
          }
        }

        if (!parsedItems.length) {
          return { ok: false, fullText, reason: 'Baris produk tidak terbaca dari teks PDF.' };
        }
        const invalidItem = parsedItems.find((x) => !x.nama_produk || x.nama_produk.length < 3 || !x.hasQty || x.qty < 1 || x.qty > 9999);
        if (invalidItem) {
          return { ok: false, fullText, reason: 'Nama produk/qty pada teks PDF belum lengkap — dialihkan ke AI.' };
        }

        const cleanItems = parsedItems.map((x) => ({
          nama_produk: x.nama_produk,
          name: x.nama_produk,
          variasi: x.variasi,
          variant: x.variasi,
          sku: x.sku,
          qty: x.qty,
          quantity: x.qty,
        }));

        const hashSeed = [
          'pdf-text-v1',
          platform,
          noPesanan,
          noResi,
          pengirimNama,
          cleanItems.map((x) => x.nama_produk + ':' + x.variasi + ':' + x.qty).join('|'),
        ].join('||');
        const sha256 = await _ubComputeSha256Bytes(new TextEncoder().encode(hashSeed).buffer);

        return {
          ok: true,
          sha256,
          qrHint: noResi || '',
          parsed: {
            platform,
            no_pesanan: noPesanan || noResi,
            no_resi: noResi || null,
            ekspedisi,
            pengirim_nama: pengirimNama,
            pengirim_telp: pengirimTelp,
            penerima_nama: penerimaNama,
            penerima_telp: penerimaTelp,
            catatan,
            items: cleanItems,
          },
        };
      } finally {
        try {
          if (typeof page.cleanup === 'function') page.cleanup();
        } catch (_) {}
      }
    };

    const next = _ubState.pdfRenderChain.then(run, run);
    _ubState.pdfRenderChain = next.catch(() => {});
    return next;
  }

  function _ubNormMatch(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  async function _ubTryAiTextMapping(it, fullText) {
    const raw = String(fullText || '').trim();
    if (!raw || raw.replace(/\s+/g, '').length < 60) return { ok: false, reason: 'Teks terlalu pendek.' };
    if (typeof supabaseClient === 'undefined' || !supabaseClient) return { ok: false, reason: 'Supabase client belum siap.' };

    const { data, error } = await supabaseClient.functions.invoke(EDGE_FN_NAME, {
      body: { mode: 'extract_text_only', rawText: raw, sha256: it.sha256 || '' },
    });
    if (error || !data || !data.ok || !data.parsed) {
      return { ok: false, reason: (data && data.error) || (error && error.message) || 'AI Text gagal.' };
    }

    const p = data.parsed;
    const rawNorm = _ubNormMatch(raw);

    const mustExist = [p.no_resi, p.no_pesanan, p.pengirim_nama].filter((v) => String(v || '').trim().length >= 3);
    for (const v of mustExist) {
      if (!rawNorm.includes(_ubNormMatch(v))) {
        return { ok: false, reason: 'Hasil AI Text tidak persis cocok dengan teks asli PDF - dialihkan ke AI Vision.' };
      }
    }
    const items = Array.isArray(p.items) ? p.items : [];
    if (!items.length) return { ok: false, reason: 'Item kosong dari AI Text.' };
    for (const x of items) {
      const nm = String(x.nama_produk || x.name || '').trim();
      if (nm.length < 3) return { ok: false, reason: 'Nama produk AI Text terlalu pendek.' };
      const probe = _ubNormMatch(nm).slice(0, 18);
      if (probe.length >= 6 && !rawNorm.includes(probe)) {
        return { ok: false, reason: 'Nama produk AI Text berubah dari teks asli PDF - dialihkan ke AI Vision.' };
      }
    }

    const hashSeed = [
      'pdf-text-ai-v1',
      p.platform || '',
      p.no_pesanan || '',
      p.no_resi || '',
      p.pengirim_nama || '',
      items.map((x) => (x.nama_produk || '') + ':' + (x.variasi || '') + ':' + (x.qty || 1)).join('|'),
    ].join('||');
    const sha256 = await _ubComputeSha256Bytes(new TextEncoder().encode(hashSeed).buffer);
    return { ok: true, sha256, qrHint: p.no_resi || '', parsed: p };
  }

  async function _ubPrepareItemMedia(item) {
    if (item.sourceType === 'pdf_page') {
      return await _ubRenderPdfPageQueued(item);
    }
    const [imgSha, compressed, imgQr] = await Promise.all([
      _ubComputeSha256(item.file),
      _ubCompressImage(item.file),
      _ubScanQrFromFile(item.file),
    ]);
    return {
      base64: compressed.base64,
      mimeType: compressed.mimeType,
      fileSize: item.size,
      sha256: imgSha,
      qrHint: imgQr,
    };
  }

  async function _ubPrecheckDuplicateShas(shas) {
    const map = new Map();
    const clean = Array.from(new Set(shas.filter((s) => s && s.length >= 32).map((s) => String(s).toLowerCase())));
    if (!clean.length || typeof supabaseClient === 'undefined' || !supabaseClient) return map;
    try {
      const { data, error } = await supabaseClient
        .from('resi_import_log')
        .select('id, platform, no_pesanan, no_resi, status, transaksi_id, storage_sha256')
        .in('storage_sha256', clean)
        .neq('status', 'CANCELLED');
      if (!error && Array.isArray(data)) {
        data.forEach((row) => {
          if (row && row.storage_sha256) map.set(String(row.storage_sha256).toLowerCase(), row);
        });
      }
    } catch (_) {}
    return map;
  }

  function _ubBuildGridImage(group) {
    return new Promise((resolve, reject) => {
      const cols = 2;
      const rows = group.length <= 2 ? 1 : 2;
      const cw = GRID_CELL_W;
      const ch = GRID_CELL_H;
      const gap = GRID_GAP;
      const hdr = GRID_HEADER_H;
      const totalW = cols * cw + (cols + 1) * gap;
      const totalH = rows * (ch + hdr) + (rows + 1) * gap;
      const canvas = document.createElement('canvas');
      canvas.width = totalW;
      canvas.height = totalH;
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(0, 0, totalW, totalH);

      const loadImg = (p) => new Promise((res, rej) => {
        const img = new Image();
        img.onload = () => res(img);
        img.onerror = () => rej(new Error('Gagal memuat gambar ke grid.'));
        img.src = 'data:' + (p.mimeType || 'image/jpeg') + ';base64,' + p.base64;
      });

      Promise.all(group.map((g) => loadImg(g.prepared))).then((imgs) => {
        try {
          imgs.forEach((img, i) => {
            const c = i % cols;
            const r = Math.floor(i / cols);
            const x0 = gap + c * (cw + gap);
            const y0 = gap + r * (ch + hdr + gap);

            ctx.fillStyle = '#0f172a';
            ctx.fillRect(x0, y0, cw, hdr);
            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 26px system-ui, -apple-system, sans-serif';
            ctx.textBaseline = 'middle';
            ctx.fillText('[SLOT ' + (i + 1) + ']', x0 + 18, y0 + hdr / 2 + 1);

            ctx.fillStyle = '#ffffff';
            ctx.fillRect(x0, y0 + hdr, cw, ch);
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = 4;
            ctx.strokeRect(x0, y0, cw, ch + hdr);

            const pad = 10;
            const availW = cw - pad * 2;
            const availH = ch - pad * 2;
            const iw = img.naturalWidth || img.width || 1;
            const ih = img.naturalHeight || img.height || 1;
            const scale = Math.min(availW / iw, availH / ih);
            const dw = Math.round(iw * scale);
            const dh = Math.round(ih * scale);
            const dx = x0 + pad + Math.round((availW - dw) / 2);
            const dy = y0 + hdr + pad + Math.round((availH - dh) / 2);
            ctx.drawImage(img, dx, dy, dw, dh);
          });

          let dataUrl = canvas.toDataURL('image/jpeg', GRID_JPEG_QUALITY);
          let base64 = dataUrl.split(',')[1] || '';
          if (base64.length > 7_400_000) {
            dataUrl = canvas.toDataURL('image/jpeg', 0.65);
            base64 = dataUrl.split(',')[1] || '';
          }
          if (!base64) throw new Error('Gagal membuat gambar grid.');
          resolve({ base64, mimeType: 'image/jpeg' });
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }
      }).catch((err) => {
        canvas.width = 0;
        canvas.height = 0;
        reject(err);
      });
    });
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
          mimeType: item.saveMimeType || 'image/jpeg',
          parseSource: item.parseSource || 'ai_single',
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

  async function _ubInvokeWithRetry(body, isAiCall, onStatus) {
    const maxAttempts = isAiCall ? (1 + MAX_429_RETRIES) : 2;
    let lastErrInfo = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (isAiCall) {
        if (_ubState.lastAiCallAt > 0) {
          const waitMs = AI_MIN_INTERVAL_MS - (Date.now() - _ubState.lastAiCallAt);
          if (waitMs > 100) {
            if (onStatus) onStatus('Menunggu jeda aman kuota AI (' + (waitMs / 1000).toFixed(1) + ' dtk)...');
            await _ubSleep(waitMs);
          }
        }
        if (onStatus) onStatus(attempt > 1 ? ('Memanggil AI Vision [ulang ' + attempt + ']...') : 'Memanggil AI Vision...');
        _ubState.lastAiCallAt = Date.now();
      }
      const res = await supabaseClient.functions.invoke(EDGE_FN_NAME, { body });
      if (!res.error) {
        if (isAiCall) _ubState.lastAiCallAt = Date.now();
        return { data: res.data, errInfo: null, isDaily: false };
      }
      lastErrInfo = await _ubExtractInvokePayload(res.error);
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
          if (onStatus) onStatus('Limit per menit tercapai, tunggu ' + s + ' dtk lalu lanjut otomatis...', s === waitSec || s <= 3 || s % 5 === 0);
          await _ubSleep(1000);
        }
        _ubState.lastAiCallAt = 0;
        continue;
      }
      if (isTransient && !isDaily && attempt < maxAttempts) {
        const waitSec = isAiCall ? (4 * attempt) : 2;
        for (let s = waitSec; s > 0; s--) {
          if (onStatus) onStatus('Koneksi/server sibuk sementara, coba ulang ' + (attempt + 1) + ' dalam ' + s + ' dtk...', s === waitSec || s <= 2 || s % 4 === 0);
          await _ubSleep(1000);
        }
        if (isAiCall) _ubState.lastAiCallAt = 0;
        continue;
      }
      if (isAiCall) _ubState.lastAiCallAt = Date.now();
      return { data: null, errInfo: lastErrInfo, isDaily: isAiCall && isDaily };
    }
    return { data: null, errInfo: lastErrInfo, isDaily: false };
  }

  function _ubApplyServerItemResult(item, r, sourceTag) {
    if (r.parsed) item.parsed = r.parsed;
    if (r.existing) item.existing = r.existing;
    if (r.record) item.record = r.record;
    if (sourceTag) item.parseSource = sourceTag;
    if (!r.ok) {
      item.status = 'ERROR';
      item.message = String(r.error || r.message || 'Gagal diproses.');
      return 'ERROR';
    }
    if (r.status === 'INSERTED') {
      item.status = 'INSERTED';
      item.message = String(r.message || 'Masuk ke daftar Pending.');
      return 'INSERTED';
    }
    if (r.status === 'PREVIEW') {
      item.status = 'PREVIEW';
      item.message = String(r.message || 'Siap disimpan ke Pending.');
      return 'PREVIEW';
    }
    if (r.status === 'DUPLICATE_FILE' || r.status === 'DUPLICATE_RESI') {
      item.status = 'DUPLICATE';
      item.message = String(r.message || 'Sudah ada di database.');
      return 'DUPLICATE';
    }
    item.status = 'ERROR';
    item.message = 'Status respons tidak dikenal: ' + String(r.status || '');
    return 'ERROR';
  }

  async function _ubRunSmartBatch(targets) {
    if (_ubState.running || !targets.length) return;
    if (typeof supabaseClient === 'undefined' || !supabaseClient) {
      _ubToast('error', 'Klien Supabase belum siap.');
      return;
    }

    _ubState.running = true;
    const total = targets.length;
    let done = 0;
    let insertedCount = 0;
    let previewCount = 0;
    let dupCount = 0;
    let errCount = 0;
    let pdfZeroAiCount = 0;
    let aiCallCount = 0;
    let quotaExhausted = false;

    const progWrap = document.getElementById('ub-progress-wrap');
    const progLbl = document.getElementById('ub-progress-label');
    const progPct = document.getElementById('ub-progress-pct');
    const progBar = document.getElementById('ub-progress-bar');

    const updateProgress = (phase) => {
      if (!progWrap) return;
      progWrap.classList.remove('hidden');
      const pct = Math.round((done / total) * 100);
      if (progLbl) progLbl.textContent = (phase || 'Memproses') + ' ' + done + ' / ' + total + ' item (0-AI PDF: ' + pdfZeroAiCount + ', call AI: ' + aiCallCount + ')';
      if (progPct) progPct.textContent = pct + '%';
      if (progBar) progBar.style.width = pct + '%';
    };

    const tally = (st) => {
      done += 1;
      if (st === 'INSERTED') insertedCount += 1;
      else if (st === 'PREVIEW') previewCount += 1;
      else if (st === 'DUPLICATE') dupCount += 1;
      else if (st === 'ERROR') errCount += 1;
    };

    try {
      updateProgress('Menyiapkan');
      _ubRender();

      // 0. Item yang sudah punya parsed sebelumnya -> save_only / preview (0 AI)
      const saveOnlyTargets = targets.filter((it) => Boolean(it.parsed));
      const freshTargets = targets.filter((it) => !it.parsed);

      const runSaveOnlyList = async (list, phaseLabel) => {
        if (!list.length) return;
        let idx = 0;
        const worker = async () => {
          while (idx < list.length) {
            const it = list[idx++];
            it.errorCode = '';
            if (!_ubState.autoSave) {
              it.status = 'PREVIEW';
              it.message = it.parseSource === 'pdf_text'
                ? 'Dibaca dari teks PDF (0 AI) — siap disimpan.'
                : 'Hasil baca sebelumnya siap disimpan.';
              if (it.parseSource === 'pdf_text') pdfZeroAiCount += 1;
              tally('PREVIEW');
              updateProgress(phaseLabel);
              _ubScheduleRender();
              continue;
            }
            it.status = 'PROCESSING';
            it.message = it.parseSource === 'pdf_text'
              ? 'Menyimpan hasil teks PDF ke Pending (0 AI)...'
              : 'Menyimpan ulang ke Pending (tanpa AI)...';
            _ubScheduleRender();
            const body = {
              mode: 'save_only',
              dryRun: false,
              fileName: it.name,
              mimeType: it.saveMimeType || 'image/jpeg',
              parseSource: it.parseSource || 'ai_single',
              fileSize: it.uploadedSize || it.size,
              sha256: it.sha256 || '',
              qrHint: it.qrHint || '',
              uploadedBy: _ubGetActor(),
              shopCode: _ubGetShopCode(),
              parsed: it.parsed,
            };
            const inv = await _ubInvokeWithRetry(body, false, (msg) => {
              it.message = msg;
              _ubScheduleRender();
            });
            if (inv.errInfo || !inv.data) {
              it.status = 'ERROR';
              it.message = inv.errInfo ? inv.errInfo.message : 'Respons server tidak valid.';
              tally('ERROR');
            } else {
              const st = _ubApplyServerItemResult(it, inv.data, it.parseSource || 'pdf_text');
              if (it.parseSource === 'pdf_text' && (st === 'INSERTED' || st === 'DUPLICATE')) pdfZeroAiCount += 1;
              tally(st);
            }
            updateProgress(phaseLabel);
            _ubScheduleRender();
          }
        };
        const workers = [];
        for (let w = 0; w < Math.min(PDF_SAVE_CONCURRENCY, list.length); w++) workers.push(worker());
        await Promise.all(workers);
      };

      await runSaveOnlyList(saveOnlyTargets, 'Menyimpan ulang');

      // 1. TAHAP 1: Hybrid PDF Text Parser (0 panggilan AI)
      const pdfParsedOk = [];
      const aiCandidates = [];

      for (let i = 0; i < freshTargets.length; i++) {
        const it = freshTargets[i];
        it.errorCode = '';
        if (_ubState.usePdfText && it.sourceType === 'pdf_page' && !it.pdfTextFailed) {
          it.status = 'PROCESSING';
          it.message = 'Membaca teks PDF langsung (0 AI)...';
          _ubScheduleRender();
          try {
            const pRes = await _ubExtractPdfPageTextParsed(it);
            if (pRes && pRes.ok && pRes.parsed) {
              it.parsed = pRes.parsed;
              it.sha256 = pRes.sha256 || '';
              it.qrHint = pRes.qrHint || '';
              it.saveMimeType = 'application/pdf';
              it.parseSource = 'pdf_text';
              pdfParsedOk.push(it);
              continue;
            }
            if (pRes && pRes.fullText && !pRes.forceSingleAi) {
              it.message = 'Memetakan teks PDF via AI Text (tanpa ubah teks)...';
              _ubScheduleRender();
              const tRes = await _ubTryAiTextMapping(it, pRes.fullText);
              if (tRes && tRes.ok && tRes.parsed) {
                it.parsed = tRes.parsed;
                it.sha256 = tRes.sha256 || '';
                it.qrHint = tRes.qrHint || '';
                it.saveMimeType = 'application/pdf';
                it.parseSource = 'pdf_text';
                pdfParsedOk.push(it);
                continue;
              }
            }
            it.pdfTextFailed = true;
            if (pRes && pRes.forceSingleAi) it.forceSingleAi = true;
            it.pdfFallbackNote = (pRes && pRes.reason) ? pRes.reason : 'Dialihkan ke AI Vision.';
            it.status = 'QUEUED';
            it.message = it.pdfFallbackNote;
          } catch (err) {
            it.pdfTextFailed = true;
            it.pdfFallbackNote = 'Gagal baca teks PDF: ' + (err && err.message ? err.message : String(err));
            it.status = 'QUEUED';
            it.message = it.pdfFallbackNote;
          }
        }
        aiCandidates.push(it);
      }

      if (pdfParsedOk.length) {
        updateProgress('Tahap 1 • PDF teks');
        _ubRender();
        await runSaveOnlyList(pdfParsedOk, 'Tahap 1 • PDF teks');
        _ubRender();
      }

      // 2. TAHAP 2: Pre-dedup SHA + Grid 2x2 (4 resi / 1 AI) + Auto Fallback 1x1
      const sendSinglePrepared = async (it, prepared) => {
        if (quotaExhausted) return;
        it.status = 'PROCESSING';
        it.message = 'Menganalisis 1x1 via AI Vision...';
        _ubRender();
        aiCallCount += 1;
        const body = {
          mode: _ubState.autoSave ? 'extract_and_save' : 'extract_only',
          dryRun: !_ubState.autoSave,
          parseSource: 'ai_single',
          imageBase64: prepared.base64,
          mimeType: prepared.mimeType,
          fileName: it.name,
          fileSize: prepared.fileSize,
          sha256: prepared.sha256,
          qrHint: prepared.qrHint,
          uploadedBy: _ubGetActor(),
          shopCode: _ubGetShopCode(),
        };
        const inv = await _ubInvokeWithRetry(body, true, (msg, forceRender) => {
          it.message = msg;
          if (forceRender) _ubRender();
          else _ubScheduleRender();
        });
        if (inv.errInfo || !inv.data) {
          it.status = 'ERROR';
          it.errorCode = inv.isDaily ? 'DAILY_QUOTA' : '';
          it.message = inv.isDaily
            ? 'Kuota harian AI Vision habis (' + inv.errInfo.message + '). Cek GEMINI_MODEL / GEMINI_FALLBACK_MODELS.'
            : (inv.errInfo ? inv.errInfo.message : 'Respons Edge Function tidak valid.');
          if (inv.isDaily) quotaExhausted = true;
          tally('ERROR');
        } else {
          const st = _ubApplyServerItemResult(it, inv.data, 'ai_single');
          tally(st);
        }
        prepared.base64 = '';
        updateProgress('Tahap 2 • AI 1x1');
        _ubRender();
      };

      const sendGridGroup = async (group) => {
        if (quotaExhausted || !group.length) return;
        if (group.length === 1 || !_ubState.useGrid) {
          for (let g = 0; g < group.length && !quotaExhausted; g++) {
            await sendSinglePrepared(group[g].item, group[g].prepared);
          }
          return;
        }

        group.forEach((g, idx) => {
          g.item.status = 'PROCESSING';
          g.item.message = 'Menggabungkan ke Grid 2x2 [SLOT ' + (idx + 1) + '/' + group.length + ']...';
        });
        _ubRender();

        let gridImg;
        try {
          gridImg = await _ubBuildGridImage(group);
        } catch (err) {
          for (let g = 0; g < group.length && !quotaExhausted; g++) {
            await sendSinglePrepared(group[g].item, group[g].prepared);
          }
          return;
        }

        const slotsPayload = group.map((g, idx) => ({
          slot: idx + 1,
          fileName: g.item.name,
          fileSize: g.prepared.fileSize,
          sha256: g.prepared.sha256,
          qrHint: g.prepared.qrHint,
        }));

        group.forEach((g, idx) => {
          g.item.message = 'Menganalisis Grid [SLOT ' + (idx + 1) + '/' + group.length + '] via AI Vision...';
        });
        _ubRender();
        aiCallCount += 1;

        const body = {
          mode: 'extract_grid',
          dryRun: !_ubState.autoSave,
          imageBase64: gridImg.base64,
          mimeType: gridImg.mimeType,
          slots: slotsPayload,
          uploadedBy: _ubGetActor(),
          shopCode: _ubGetShopCode(),
        };

        const inv = await _ubInvokeWithRetry(body, true, (msg, forceRender) => {
          group.forEach((g, idx) => { g.item.message = '[Grid ' + (idx + 1) + '/' + group.length + '] ' + msg; });
          if (forceRender) _ubRender();
          else _ubScheduleRender();
        });
        gridImg.base64 = '';

        if (inv.errInfo || !inv.data || !inv.data.ok || !Array.isArray(inv.data.results)) {
          const msg = inv.isDaily
            ? 'Kuota harian AI Vision habis (' + (inv.errInfo ? inv.errInfo.message : '') + '). Cek GEMINI_MODEL / GEMINI_FALLBACK_MODELS.'
            : (inv.errInfo ? inv.errInfo.message : ((inv.data && inv.data.error) ? String(inv.data.error) : 'Respons grid tidak valid.'));
          group.forEach((g) => {
            g.item.status = 'ERROR';
            g.item.errorCode = inv.isDaily ? 'DAILY_QUOTA' : '';
            g.item.message = msg;
            g.prepared.base64 = '';
            tally('ERROR');
          });
          if (inv.isDaily) quotaExhausted = true;
          updateProgress('Tahap 2 • Grid 2x2');
          _ubRender();
          return;
        }

        if (inv.data.skipped_ai) {
          aiCallCount = Math.max(0, aiCallCount - 1);
        }

        const singleFallbacks = [];
        for (let idx = 0; idx < group.length; idx++) {
          const g = group[idx];
          const resSlot = inv.data.results.find((x) => Number(x && x.slot) === idx + 1);
          if (!resSlot || resSlot.status === 'MISSING_SLOT') {
            if (!g.item.gridFallbackTried) {
              g.item.gridFallbackTried = true;
              g.item.message = 'Slot grid belum terbaca — mencoba ulang 1x1...';
              singleFallbacks.push(g);
              continue;
            }
            g.item.status = 'ERROR';
            g.item.message = (resSlot && resSlot.message) ? String(resSlot.message) : 'Slot gagal terbaca dari grid.';
            g.prepared.base64 = '';
            tally('ERROR');
          } else {
            const srcTag = resSlot.parse_source || 'ai_grid';
            const st = _ubApplyServerItemResult(g.item, resSlot, srcTag);
            g.prepared.base64 = '';
            tally(st);
          }
        }
        updateProgress('Tahap 2 • Grid 2x2');
        _ubRender();

        for (let f = 0; f < singleFallbacks.length && !quotaExhausted; f++) {
          await sendSinglePrepared(singleFallbacks[f].item, singleFallbacks[f].prepared);
        }
      };

      const aiCursorMax = aiCandidates.length;
      let aiCursor = 0;
      const pendingGrid = [];

      while ((aiCursor < aiCursorMax || pendingGrid.length > 0) && !quotaExhausted) {
        if (!_ubState.useGrid) {
          if (aiCursor >= aiCursorMax) break;
          const it = aiCandidates[aiCursor++];
          it.status = 'PROCESSING';
          it.message = it.sourceType === 'pdf_page' ? 'Merender halaman PDF & membaca QR...' : 'Membaca QR & mengompres foto...';
          _ubScheduleRender();
          let prep;
          try {
            prep = await _ubPrepareItemMedia(it);
            it.uploadedSize = prep.fileSize;
            it.sha256 = prep.sha256;
            it.qrHint = prep.qrHint;
          } catch (err) {
            it.status = 'ERROR';
            it.message = err && err.message ? err.message : String(err);
            tally('ERROR');
            updateProgress('Tahap 2 • AI 1x1');
            _ubRender();
            continue;
          }
          const dupMap = await _ubPrecheckDuplicateShas([prep.sha256]);
          const hit = prep.sha256 ? dupMap.get(String(prep.sha256).toLowerCase()) : null;
          if (hit) {
            it.status = 'DUPLICATE';
            it.existing = hit;
            it.message = 'Foto/halaman yang sama sudah ada (' + (hit.no_resi || hit.no_pesanan || '-') + ', status: ' + hit.status + ').';
            prep.base64 = '';
            tally('DUPLICATE');
            updateProgress('Tahap 2 • AI 1x1');
            _ubScheduleRender();
            continue;
          }
          await sendSinglePrepared(it, prep);
          continue;
        }

        while (pendingGrid.length < GRID_MAX_SLOTS && aiCursor < aiCursorMax && !quotaExhausted) {
          const it = aiCandidates[aiCursor++];
          it.status = 'PROCESSING';
          it.message = it.sourceType === 'pdf_page' ? 'Menyiapkan halaman PDF untuk AI...' : 'Menyiapkan foto & membaca QR...';
          _ubScheduleRender();
          let prep;
          try {
            prep = await _ubPrepareItemMedia(it);
            it.uploadedSize = prep.fileSize;
            it.sha256 = prep.sha256;
            it.qrHint = prep.qrHint;
          } catch (err) {
            it.status = 'ERROR';
            it.message = err && err.message ? err.message : String(err);
            tally('ERROR');
            updateProgress('Tahap 2 • Persiapan');
            _ubScheduleRender();
            continue;
          }

          const dupMap = await _ubPrecheckDuplicateShas([prep.sha256]);
          const hit = prep.sha256 ? dupMap.get(String(prep.sha256).toLowerCase()) : null;
          if (hit) {
            it.status = 'DUPLICATE';
            it.existing = hit;
            it.message = 'Foto/halaman yang sama sudah ada (' + (hit.no_resi || hit.no_pesanan || '-') + ', status: ' + hit.status + ').';
            prep.base64 = '';
            tally('DUPLICATE');
            updateProgress('Tahap 2 • Filter duplikat');
            _ubScheduleRender();
            continue;
          }

          if (it.forceSingleAi) {
            await sendSinglePrepared(it, prep);
          } else {
            it.message = 'Menunggu slot Grid 2x2 (' + (pendingGrid.length + 1) + '/' + GRID_MAX_SLOTS + ')...';
            pendingGrid.push({ item: it, prepared: prep });
            _ubScheduleRender();
          }
        }

        if (pendingGrid.length > 0 && !quotaExhausted) {
          const batchGroup = pendingGrid.splice(0, GRID_MAX_SLOTS);
          await sendGridGroup(batchGroup);
        }
      }

      if (quotaExhausted) {
        pendingGrid.forEach((g) => {
          g.item.status = 'QUEUED';
          g.item.message = 'Menunggu kuota harian AI reset (tetap Antre).';
          g.prepared.base64 = '';
        });
      }
    } finally {
      if (_ubState.renderTimer) {
        clearTimeout(_ubState.renderTimer);
        _ubState.renderTimer = null;
      }
      _ubState.running = false;
      const remainingCount = Math.max(0, total - done);
      if (progLbl) {
        progLbl.textContent = quotaExhausted
          ? 'Dijeda (kuota harian AI habis): ' + done + '/' + total + ' (' + remainingCount + ' masih Antre, 0-AI PDF: ' + pdfZeroAiCount + ', call AI: ' + aiCallCount + ').'
          : 'Selesai: ' + done + '/' + total + ' item (0-AI PDF: ' + pdfZeroAiCount + ', total call AI: ' + aiCallCount + ').';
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
      if (pdfZeroAiCount) parts.push(pdfZeroAiCount + ' PDF 0-AI');
      if (aiCallCount) parts.push(aiCallCount + ' call AI');
      if (quotaExhausted && remainingCount > 0) parts.push(remainingCount + ' tetap Antre');
      if (parts.length) {
        _ubToast(
          (errCount || quotaExhausted) ? 'warning' : 'success',
          (quotaExhausted ? 'Batch dijeda (kuota harian AI habis): ' : 'Batch selesai: ') + parts.join(', ') + '.',
          7000
        );
      }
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
    _ubRunSmartBatch(queued);
  }

  function retryFailedResiBatch() {
    const failed = _ubState.items.filter((it) => it.status === 'ERROR');
    if (!failed.length) return;
    _ubRunSmartBatch(failed);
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
    const pdfTxtChk = document.getElementById('ub-use-pdf-text');
    if (pdfTxtChk) pdfTxtChk.checked = _ubState.usePdfText;
    const gridChk = document.getElementById('ub-use-grid');
    if (gridChk) gridChk.checked = _ubState.useGrid;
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
      const srcBadge = it.parseSource === 'pdf_text'
        ? ' <span class="px-1.5 py-0.5 rounded-md text-[9px] font-black bg-emerald-100 text-emerald-700">TEKS 0-AI</span>'
        : (it.parseSource === 'ai_grid'
            ? ' <span class="px-1.5 py-0.5 rounded-md text-[9px] font-black bg-violet-100 text-violet-700">GRID 2x2</span>'
            : (it.parseSource === 'ai_single'
                ? ' <span class="px-1.5 py-0.5 rounded-md text-[9px] font-black bg-indigo-100 text-indigo-700">AI 1x1</span>'
                : ''));
      const typeBadge = (it.sourceType === 'pdf_page'
        ? '<span class="px-1.5 py-0.5 rounded-md text-[9px] font-black bg-rose-100 text-rose-700">PDF</span>'
        : '<span class="px-1.5 py-0.5 rounded-md text-[9px] font-black bg-sky-100 text-sky-700">IMG</span>') + srcBadge;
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
  window.toggleResiBatchPdfText = toggleResiBatchPdfText;
  window.toggleResiBatchGrid = toggleResiBatchGrid;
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
    obj?.courier,
    obj?.raw_text,
    obj?.ocr_text,
    obj?.keterangan
  ].filter(Boolean).join(' ').toUpperCase();

  if (/\b(INSTANT|SAMEDAY|SAME[-_\s]*DAY|GOSEND|GO[-_\s]*SEND|GOJEK|GO[-_\s]*JEK|GRABEXPRESS|GRAB[-_\s]*EXPRESS|GRAB\s*INSTANT|GRAB\s*SEND|GRABSEND|SHOPEE\s*INSTANT|SPX\s*INSTANT|LALAMOVE|MAXIM|BORZO|INSTAN)\b/.test(blob)) {
    return 'INSTANT / SAMEDAY';
  }
  const noResiVal = String(obj?.no_resi || '').trim();
  const srcFile = String(obj?.source_file || '').toUpperCase();
  if (!noResiVal && srcFile && /(?:^|[^A-Z])(INSTAN|INSTANT|SAMEDAY|SAME[-_\s]*DAY|GOSEND|GO[-_\s]*SEND|GOJEK|GRABEXPRESS|GRAB[-_\s]*EXPRESS)(?:[^A-Z]|$)/.test(srcFile) && !/\b(REGULER|REGULAR|HEMAT|ECONOMY|EKONOMI|KARGO|CARGO|JTR|STANDARD)\b/.test(blob)) {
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