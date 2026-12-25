// =========================================================================
// js/ai-assistant.js — Asisten Panduan Hybrid (FAQ Offline + AI Gemini)
// Panggil Edge Function `ai-help` hanya jika pertanyaan bebas / tidak cocok
// kuat dengan FAQ lokal, atau pengguna menekan "Tanya AI lebih lanjut".
// =========================================================================
(function () {
  if (window.__kasirAiAssistantLoaded) return;
  window.__kasirAiAssistantLoaded = true;

  const EDGE_FN_NAME = 'ai-help';
  const STORAGE_KEY = 'kasirblimi_ai_help_v1';
  const MAX_HISTORY_SAVED = 20;
  const MAX_QUESTION_LEN = 500;
  const REQUEST_TIMEOUT_MS = 20000;
  const SEND_COOLDOWN_MS = 1200;

  const LOCAL_FAQS = [
    {
      id: 'penjualan',
      chip: 'Input Penjualan',
      keywords: ['input penjualan', 'cara jual', 'transaksi baru', 'mode pintas', 'estimasi wa', 'simpan penjualan', 'jual'],
      phrases: ['input penjualan', 'cara jual', 'mode pintas', 'estimasi wa', 'harga khusus toko'],
      answer:
        '**Cara Input Penjualan:**\n' +
        '1. Pastikan cabang aktif sudah sesuai, lalu buka menu **Penjualan**.\n' +
        '2. Pilih pelanggan (pencarian inline/modal) agar harga khusus toko otomatis aktif.\n' +
        '3. Tambah barang dari master stok atau input manual, lalu atur qty dan harga.\n' +
        '4. Pilih metode pembayaran (isi kolom referensi bila metode tersebut mewajibkannya).\n' +
        '5. Klik **Estimasi WA** bila perlu mengirim rincian sebelum simpan, lalu simpan transaksi.\n' +
        '6. Jika cabang mengaktifkan **Mode Pintas**, geser switch **Mode Pintas** untuk input cepat satu tangan di HP.'
    },
    {
      id: 'scan_resi',
      chip: 'Scan Resi',
      keywords: ['scan resi', 'barcode', 'qr', 'resi pending', 'non pending', 'alias produk', '1d', '2d', 'kamera', 'scanner'],
      phrases: ['scan resi', 'resi pending', 'non pending', 'alias produk', 'konfirmasi produk'],
      answer:
        '**Cara Scan Resi E-Commerce (Pending & Non-Pending):**\n' +
        '1. Buka form **Penjualan**, lalu tekan tombol **Kamera** atau **2 Perangkat** pada bar **Scan QR / Barcode / Cek Pending E-Commerce** (input ketik manual sudah dinonaktifkan).\n' +
        '2. Kamera bawaan membaca kode **2D** (QR, Data Matrix, PDF417, Aztec) dan bisa dialihkan ke mode **1D** (`CODE_128`, `EAN_13`, `CODE_39`, dll.).\n' +
        '3. Jika resi ditemukan di pending, periksa item di modal **Konfirmasi Produk Resi Pending** (pilih pelanggan & simpan alias produk bila perlu), lalu muat ke form **Penjualan** dan simpan.\n' +
        '4. Jika resi belum ada di daftar pending dan bukan duplikat, pilih **Platform** lalu tekan **Lampirkan Hasil Scan** (kode resi dikunci dari hasil scan tanpa input manual).'
    },
    {
      id: 'upload_batch',
      chip: 'Upload Batch',
      keywords: ['upload batch', 'pdf resi', 'foto resi', 'batch', 'gemini vision', 'ai vision', 'banyak resi'],
      phrases: ['upload batch', 'pdf resi', 'foto resi'],
      answer:
        '**Cara Upload Batch Foto/PDF Resi:**\n' +
        '1. Buka fitur **Upload Batch Resi** dari bar scan di layar **Penjualan**.\n' +
        '2. Pastikan perangkat **terhubung internet** (untuk membaca PDF dan memanggil AI Vision).\n' +
        '3. Pilih beberapa foto atau PDF resi sekaligus — file diproses satu per satu (sekitar 4,5 detik/item agar aman dari rate limit).\n' +
        '4. Setelah masuk daftar pending, review hasilnya seperti biasa. Label `[INSTANT / SAMEDAY]` atau `[REGULER / HEMAT / KARGO]` otomatis terdeteksi saat transaksi disimpan.'
    },
    {
      id: 'remote_scanner',
      chip: 'Remote HP→Laptop',
      keywords: ['remote scanner', 'hp ke laptop', 'pairing', 'kode pairing', 'wake lock', 'dua perangkat', '2 perangkat'],
      phrases: ['remote scanner', 'hp ke laptop', 'kode pairing'],
      answer:
        '**Cara Menghubungkan Remote Scanner (HP → Laptop):**\n' +
        '1. Pada layar **Penjualan** di Laptop, klik tombol **Remote Scanner** di bar scan untuk membuka kode pairing.\n' +
        '2. Pada HP, buka tombol yang sama lalu pilih mode scanner dan masukkan kode pairing Laptop.\n' +
        '3. Arahkan kamera HP ke resi — HP memeriksa duplikat ke database dan mengirim resi langsung ke antrean Laptop secara realtime.\n' +
        '4. Layar HP memakai fitur *Wake Lock* agar tidak mudah mati selama sesi scan.'
    },
    {
      id: 'cicil_piutang',
      chip: 'Cicil Piutang',
      keywords: ['cicil', 'piutang', 'fifo', 'pelunasan', 'nota tertua', 'bayar piutang', 'multi nota'],
      phrases: ['cicil pelanggan', 'cicil piutang', 'bayar piutang', 'piutang fifo'],
      answer:
        '**Cara Melunasi & Cicil Total Piutang Pelanggan (FIFO):**\n' +
        '1. Buka **Menu Lainnya** → **Piutang**.\n' +
        '2. Anda bisa melunasi **per nota**, **multi-nota**, atau klik tombol **Cicil Pelanggan** di bagian atas.\n' +
        '3. Pada modal **Cicil Pelanggan**, pilih nama pelanggan dan masukkan nominal cicilan.\n' +
        '4. Pratinjau otomatis membagi pembayaran dengan metode **FIFO** (melunasi nota tertua lebih dulu).\n' +
        '5. Pilih metode pembayaran (isi referensi bila perlu), lalu simpan.'
    },
    {
      id: 'riwayat_filter',
      chip: 'Filter & Rekapan',
      keywords: ['riwayat', 'filter pengiriman', 'rekapan', 'geser hari', 'barang terjual', 'ekspor', 'excel', 'nota jpg', 'whatsapp', 'instant', 'offline'],
      phrases: ['filter pengiriman', 'rekapan penjualan', 'barang terjual', 'nota jpg', 'salin wa', 'rekapan wa'],
      answer:
        '**Cara Pakai Riwayat, Filter Pengiriman & Rekapan:**\n' +
        '1. Buka menu **Riwayat & Laporan**. Gunakan preset periode atau tombol **`-1 Hari` / `+1 Hari`** untuk geser tanggal cepat.\n' +
        '2. Pilih salah satu dari 6 tampilan: `Normal`, `Ringkasan`, `Omset`, `Rincian Lengkap`, `Rekapan Penjualan` (Nota / Pelanggan, Excel XLSX, salin WA, **Bagikan Nota JPG**), dan `Barang Terjual`.\n' +
        '3. Di filter lanjutan, pilih **Jenis Pengiriman / Transaksi**: `INSTANT / SAMEDAY`, `REGULER / HEMAT / KARGO`, atau `OFFLINE (Tanpa Resi)`.\n' +
        '4. Transaksi tanpa nomor resi otomatis dianggap `OFFLINE`. Tekan tombol **X** pada kotak pencarian untuk mengembalikan seluruh data periode aktif.'
    },
    {
      id: 'kpi_nol',
      chip: null,
      keywords: ['rp 0', 'nol', 'pemasukan nol', 'sisa', 'tidak masuk kas', 'kas 0', 'kpi'],
      phrases: ['rp 0', 'kas nol', 'pemasukan 0', 'kenapa 0', 'kok 0'],
      answer:
        '**Kenapa KPI Pemasukan atau Nominal Kas Bisa Tampil `+Rp 0`?**\n' +
        '1. Kartu KPI `PEMASUKAN` hanya menjumlahkan **arus kas masuk/keluar nyata** (mengecualikan baris `DIHAPUS` dan `TRANSFER`/`PINDAH`).\n' +
        '2. Pada transaksi penjualan yang belum dibayar / masih berstatus **Sisa ...**, uang masuknya masih `0`, sehingga wajar tercatat `+Rp 0`.\n' +
        '3. Begitu pelanggan membayar atau dicicil lewat menu **Piutang**, pemasukan kas akan tercatat pada tanggal pembayaran tersebut.'
    },
    {
      id: 'operasional_refund',
      chip: null,
      keywords: ['operasional', 'biaya', 'beban', 'refund', 'pengembalian dana', 'pembelian', 'stok masuk'],
      phrases: ['input pembelian', 'biaya operasional', 'cara refund'],
      answer:
        '**Cara Mencatat Pembelian, Biaya Operasional & Refund:**\n' +
        '1. **Pembelian**: buka menu **Pembelian** untuk mencatat stok/alat masuk dan kas keluar.\n' +
        '2. **Biaya Operasional**: buka menu **Biaya / Operasional** untuk pengeluaran rutin.\n' +
        '3. **Refund**: tetap di menu **Biaya / Operasional**, lalu alihkan ke mode **Refund** untuk mencatat pengembalian dana ke pelanggan (hanya arus kas keluar, **tidak** otomatis mengembalikan stok; bila barang kembali layak jual, stok disesuaikan manual oleh Administrator di menu **Stok**).'
    },
    {
      id: 'utang_transfer',
      chip: null,
      keywords: ['utang', 'hutang', 'transfer', 'pindah dompet', 'cancel', 'dihapus', 'hapus lunak'],
      phrases: ['transfer dompet', 'antar dompet', 'bayar utang', 'daftar cancel'],
      answer:
        '**Akses Utang, Transfer Antar Dompet & Daftar Cancel:**\n' +
        '1. Buka **Menu Lainnya** (ikon menu di navigasi bawah/sidebar).\n' +
        '2. Pilih **Utang** untuk mencatat atau melunasi utang supplier (satuan maupun multi).\n' +
        '3. Pilih **Transfer** untuk memindahkan saldo antar dompet/metode tanpa dihitung sebagai omset.\n' +
        '4. Pilih **Cancel** untuk melihat transaksi yang telah dihapus lunak (`DIHAPUS`), atau **Pending** untuk pesanan tertunda. Penghapusan dilakukan Administrator lewat tombol **Hapus** di **Riwayat & Laporan** (otomatis menyesuaikan stok, piutang/utang, dan pasangan **TRANSFER SALDO**).'
    },
    {
      id: 'stok_kembali',
      chip: 'Hapus & Stok',
      keywords: ['hapus transaksi', 'stok kembali', 'pengembalian stok', 'retur', 'retur resi', 'kembali stok', 'batalkan transaksi', 'batal jual', 'hapus nota', 'stok balik', 'refund stok', 'restock', 'transfer saldo hapus'],
      phrases: ['stok kembali', 'stok balik', 'hapus transaksi', 'retur resi', 'apakah stok kembali', 'hapus dari riwayat', 'batal transaksi'],
      answer:
        '**Apakah Stok Kembali Otomatis Saat Hapus / Retur / Refund?**\n' +
        '1. **Hapus dari Riwayat & Laporan (eksekusi khusus Administrator)**: tombol **Hapus** memanggil `hapus_transaksi` (minta alasan opsional), mengubah kategori menjadi `DIHAPUS`, menolkan nominal kas, dan **otomatis menyesuaikan stok & piutang/utang** (`Penjualan` mengembalikan stok & menghapus piutang; `Pembelian` membatalkan tambahan stok & menghapus utang; `Penerimaan Piutang`/`Pembayaran Utang` memulihkan sisa; `TRANSFER SALDO` ikut menghapus pasangan `-OUT` & `-IN`).\n' +
        '2. **Transaksi ber-resi**: diblokir dari hapus langsung bila terikat `resi_import_log` / `resi_return_log`; batalkan lewat alur resi/retur lebih dulu.\n' +
        '3. **Retur Resi E-Commerce**: otomatis menambah stok saat status retur `CONFIRMED`, tujuan `WAREHOUSE`, `condition` bukan `LOST`, dan `restocked_qty > 0`. Bila retur dibatalkan (`CANCELLED`), dihapus, dipindah ke `PARTNER_ADDRESS`, atau `restocked_qty` dikurangi, stok otomatis dibalik agar tidak dobel.\n' +
        '4. **Refund (Biaya / Operasional)**: hanya mencatat arus kas `KELUAR` dan **tidak** mengembalikan stok otomatis. Bila barang kembali layak jual, sesuaikan manual di menu **Stok**.'
    },
    {
      id: 'admin_menu',
      chip: null,
      adminOnly: true,
      keywords: ['stok', 'pelanggan', 'pengaturan', 'logo', 'metode pembayaran', 'cascade', 'cabang', 'password admin', 'keyword tersembunyi'],
      phrases: ['kelola stok', 'kelola pelanggan', 'kelola toko', 'ganti logo', 'ganti password', 'metode pembayaran'],
      answer:
        '**Menu Khusus Administrator (Shortcut `Ctrl+M` di Desktop):**\n' +
        '1. **Stok**: tambah barang baru, edit harga multi-toko, dan *Cascade Update* kategori.\n' +
        '2. **Pelanggan**: kelola data pelanggan, status Toko, dan *Cascade Update* nama/warna.\n' +
        '3. **Pengaturan** punya 3 sub-tab:\n' +
        '   • **Kelola Toko / Cabang** (termasuk **Logo URL (opsional)** & Mode Pintas).\n' +
        '   • **Metode Pembayaran & Dompet** (aktif/nonaktif, wajib referensi, dompet saldo).\n' +
        '   • **Pengaturan Global** (URL Logo global, keyword tersembunyi non-admin, ganti password admin).'
    },
    {
      id: 'refresh_update',
      chip: null,
      keywords: ['update', 'refresh', 'cache', 'tidak berubah', 'versi baru', 'lama', 'pwa', 'belum tampil'],
      phrases: ['hard refresh', 'tidak berubah', 'versi terbaru', 'belum muncul'],
      answer:
        '**Cara Memuat Versi Terbaru Aplikasi (Setelah Deploy):**\n' +
        '1. Di **Desktop/Laptop**: tekan **`Ctrl + Shift + R`** (*hard refresh*).\n' +
        '2. Di **HP (PWA)**: tutup aplikasi sepenuhnya dari daftar aplikasi aktif, lalu buka kembali.\n' +
        '3. Pastikan koneksi internet aktif saat membuka ulang agar browser menarik file terbaru melewati cache.'
    }
  ];

  const _state = {
    isOpen: false,
    isSending: false,
    lastSendAt: 0,
    messages: [],
    panelReady: false
  };

  function _aiEsc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function _aiFormatText(raw) {
    let html = _aiEsc(raw || '');
    html = html.replace(/`([^`\n]+)`/g, '<code class="px-1 py-0.5 rounded bg-slate-100 text-slate-800 text-[11px] font-mono">$1</code>');
    html = html.replace(/\*\*([^*\n]+)\*\*/g, '<strong class="font-semibold text-slate-900">$1</strong>');
    html = html.replace(/\n/g, '<br>');
    return html;
  }

  function _aiNormalize(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function _aiGetContext() {
    let shop = null;
    try {
      if (typeof window.currentShop !== 'undefined' && window.currentShop) {
        shop = window.currentShop;
      } else if (typeof currentShop !== 'undefined' && currentShop) {
        shop = currentShop;
      }
    } catch (_) {}

    let isAdmin = false;
    try {
      if (shop && (shop.is_admin === true || String(shop.kode || '').toLowerCase() === 'administrator')) {
        isAdmin = true;
      } else if (typeof window.isAdmin === 'function') {
        isAdmin = Boolean(window.isAdmin());
      } else if (typeof isAdminMode !== 'undefined') {
        isAdmin = Boolean(isAdminMode);
      }
    } catch (_) {}

    let activeTab = '';
    try {
      const candidates = [
        ['piutang', 'section-piutang'],
        ['utang', 'section-utang'],
        ['riwayat', 'section-riwayat'],
        ['penjualan', 'section-penjualan'],
        ['pembelian', 'section-pembelian'],
        ['operasional', 'section-operasional'],
        ['stok', 'section-stok'],
        ['pelanggan', 'section-pelanggan'],
        ['pengaturan', 'section-pengaturan']
      ];
      for (const [label, id] of candidates) {
        const el = document.getElementById(id);
        if (el && el.offsetParent !== null) {
          activeTab = label;
          break;
        }
      }
      if (!activeTab && window._activeTab) activeTab = String(window._activeTab);
    } catch (_) {}

    return {
      role: isAdmin ? 'admin' : 'kasir',
      shop_name: String(shop?.nama || shop?.name || shop?.kode || '').trim().slice(0, 60),
      mode_pintas: Boolean(shop?.pakai_mode_pintas),
      active_tab: activeTab.slice(0, 40)
    };
  }

  function _aiMatchLocalFaq(question) {
    const q = _aiNormalize(question);
    if (!q) return null;
    const words = q.split(' ').filter(Boolean);

    let best = null;
    let bestScore = 0;
    for (const faq of LOCAL_FAQS) {
      let score = 0;
      for (const phrase of (faq.phrases || [])) {
        if (q.includes(phrase)) score += 3;
      }
      for (const kw of (faq.keywords || [])) {
        if (kw.includes(' ')) {
          if (q.includes(kw)) score += 2;
        } else if (words.includes(kw)) {
          score += 1;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        best = faq;
      }
    }
    return best ? { faq: best, score: bestScore } : null;
  }

  function _aiLoadHistory() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
        .slice(-MAX_HISTORY_SAVED);
    } catch (_) {
      return [];
    }
  }

  function _aiSaveHistory() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(_state.messages.slice(-MAX_HISTORY_SAVED)));
    } catch (_) {}
  }

  function _aiBuildHistoryForApi() {
    return _state.messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-6)
      .map((m) => ({ role: m.role, text: String(m.text || '').slice(0, 600) }));
  }

  function _aiInjectStyles() {
    if (document.getElementById('ai-help-style')) return;
    const style = document.createElement('style');
    style.id = 'ai-help-style';
    style.textContent = `
      @keyframes aiHelpPop {
        from { opacity: 0; transform: translateY(12px) scale(0.97); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      .ai-help-anim { animation: aiHelpPop 0.18s ease-out; }
      #ai-help-messages::-webkit-scrollbar { width: 5px; }
      #ai-help-messages::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 999px; }
      .ai-help-dot { display: inline-block; width: 6px; height: 6px; border-radius: 999px; background: #6366f1; animation: aiHelpBounce 1.1s infinite ease-in-out both; }
      .ai-help-dot:nth-child(2) { animation-delay: 0.15s; }
      .ai-help-dot:nth-child(3) { animation-delay: 0.3s; }
      @keyframes aiHelpBounce { 0%, 80%, 100% { transform: scale(0.5); opacity: 0.4; } 40% { transform: scale(1); opacity: 1; } }
      #ai-help-fab {
        box-sizing: border-box;
        height: 44px;
        min-width: 44px;
        padding: 0 8.5px;
        gap: 0;
        background: rgba(79, 70, 229, 0.14);
        border: 1.5px solid rgba(67, 56, 202, 0.45);
        color: #4338ca;
        backdrop-filter: blur(6px);
        -webkit-backdrop-filter: blur(6px);
        box-shadow: 0 4px 14px rgba(67, 56, 202, 0.16);
        opacity: 0.78;
        transition: background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease, padding 0.2s ease, gap 0.2s ease, opacity 0.2s ease, box-shadow 0.2s ease, transform 0.12s ease;
      }
      #ai-help-fab .ai-help-fab-icon {
        width: 24px;
        height: 24px;
        flex-shrink: 0;
        filter: drop-shadow(0 1px 1px rgba(255, 255, 255, 0.65));
      }
      #ai-help-fab .ai-help-fab-label {
        display: inline-block;
        max-width: 0;
        opacity: 0;
        overflow: hidden;
        white-space: nowrap;
        font-size: 12px;
        font-weight: 700;
        line-height: 1;
        transform: translateX(4px);
        transition: max-width 0.22s ease, opacity 0.18s ease, transform 0.2s ease;
      }
      @media (hover: hover) {
        #ai-help-fab:hover {
          background: #4f46e5;
          border-color: #4338ca;
          color: #ffffff;
          opacity: 1;
          padding: 0 16px 0 11px;
          gap: 7px;
          box-shadow: 0 10px 24px rgba(67, 56, 202, 0.34);
        }
        #ai-help-fab:hover .ai-help-fab-icon {
          filter: drop-shadow(0 1px 2px rgba(15, 23, 42, 0.22));
        }
        #ai-help-fab:hover .ai-help-fab-label {
          max-width: 110px;
          opacity: 1;
          transform: translateX(0);
        }
      }
      #ai-help-fab:focus-visible {
        background: #4f46e5;
        border-color: #4338ca;
        color: #ffffff;
        opacity: 1;
        padding: 0 16px 0 11px;
        gap: 7px;
        box-shadow: 0 10px 24px rgba(67, 56, 202, 0.34);
        outline: none;
      }
      #ai-help-fab:focus-visible .ai-help-fab-icon {
        filter: drop-shadow(0 1px 2px rgba(15, 23, 42, 0.22));
      }
      #ai-help-fab:focus-visible .ai-help-fab-label {
        max-width: 110px;
        opacity: 1;
        transform: translateX(0);
      }
      #ai-help-fab:active {
        transform: scale(0.95);
      }
      #ai-help-fab.hidden {
        display: none !important;
      }
    `;
    document.head.appendChild(style);
  }

  function _aiBuildDom() {
    if (_state.panelReady) return;
    _aiInjectStyles();

    const fab = document.createElement('button');
    fab.type = 'button';
    fab.id = 'ai-help-fab';
    fab.setAttribute('aria-label', 'Bantuan Ai');
    fab.className = 'fixed bottom-20 right-4 lg:bottom-5 lg:right-5 z-[990] inline-flex items-center justify-center rounded-full cursor-pointer select-none';
    fab.innerHTML =
      '<svg class="ai-help-fab-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M11 3.5l2.1 5.9 5.9 2.1-5.9 2.1-2.1 5.9-2.1-5.9-5.9-2.1 5.9-2.1L11 3.5z" fill="currentColor" fill-opacity="0.28"/>' +
      '<path d="M19 3.5v3.6M17.2 5.3h3.6" stroke-width="2.1"/>' +
      '</svg>' +
      '<span class="ai-help-fab-label">Bantuan Ai</span>';
    fab.addEventListener('click', () => {
      fab.blur();
      window.toggleAiHelp();
    });

    const backdrop = document.createElement('div');
    backdrop.id = 'ai-help-backdrop';
    backdrop.className = 'hidden fixed inset-0 bg-slate-900/40 backdrop-blur-[1px] z-[998] lg:hidden';
    backdrop.addEventListener('click', () => window.closeAiHelp());

    const panel = document.createElement('div');
    panel.id = 'ai-help-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Asisten Panduan Kasir Blimi');
    panel.className = 'hidden fixed inset-x-0 bottom-0 h-[82dvh] lg:inset-x-auto lg:right-6 lg:bottom-6 lg:w-[390px] lg:h-[580px] z-[999] bg-white lg:rounded-2xl rounded-t-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden ai-help-anim';

    const chipButtonsHtml = LOCAL_FAQS
      .filter((f) => f.chip)
      .map((f) => `<button type="button" data-ai-chip="${_aiEsc(f.id)}" class="shrink-0 px-2.5 py-1 rounded-full bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[11px] font-semibold transition whitespace-nowrap">${_aiEsc(f.chip)}</button>`)
      .join('');

    panel.innerHTML =
      '<div class="flex items-center justify-between px-4 py-3 bg-indigo-600 text-white shrink-0">' +
      '  <div class="min-w-0">' +
      '    <div class="flex items-center gap-2">' +
      '      <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.8L20 10.7l-6.1 1.9L12 18.4l-1.9-5.8L4 10.7l6.1-1.9L12 3z"/></svg>' +
      '      <h3 class="text-sm font-bold truncate">Asisten Kasir Blimi</h3>' +
      '    </div>' +
      '    <p id="ai-help-role-badge" class="text-[11px] text-indigo-100 truncate mt-0.5">Panduan Offline + AI Gemini</p>' +
      '  </div>' +
      '  <div class="flex items-center gap-1 shrink-0">' +
      '    <button type="button" id="ai-help-clear" title="Bersihkan chat" class="p-1.5 rounded-lg hover:bg-white/15 transition" aria-label="Bersihkan riwayat chat">' +
      '      <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>' +
      '    </button>' +
      '    <button type="button" id="ai-help-close" title="Tutup" class="p-1.5 rounded-lg hover:bg-white/15 transition" aria-label="Tutup bantuan">' +
      '      <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
      '    </button>' +
      '  </div>' +
      '</div>' +
      '<div id="ai-help-chips" class="flex items-center gap-1.5 px-3 py-2 bg-slate-50 border-b border-slate-200 overflow-x-auto shrink-0">' +
      chipButtonsHtml +
      '</div>' +
      '<div id="ai-help-messages" class="flex-1 overflow-y-auto px-3.5 py-3 space-y-2.5 bg-slate-50/40 text-xs leading-relaxed"></div>' +
      '<div id="ai-help-status" class="hidden px-3.5 py-1.5 text-[11px] bg-amber-50 text-amber-800 border-t border-amber-200 shrink-0"></div>' +
      '<div class="p-2.5 bg-white border-t border-slate-200 shrink-0">' +
      '  <div class="flex items-end gap-2">' +
      '    <textarea id="ai-help-input" rows="1" maxlength="' + MAX_QUESTION_LEN + '" placeholder="Tanya cara pakai aplikasi..." class="flex-1 resize-none max-h-24 px-3 py-2 rounded-xl border border-slate-300 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 outline-none text-xs text-slate-800 bg-slate-50"></textarea>' +
      '    <button type="button" id="ai-help-send" class="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold transition shrink-0">Kirim</button>' +
      '  </div>' +
      '  <p class="text-[10px] text-slate-400 mt-1 px-0.5">Chip dijawab instan offline • Pertanyaan bebas dijawab AI Gemini.</p>' +
      '</div>';

    document.body.appendChild(fab);
    document.body.appendChild(backdrop);
    document.body.appendChild(panel);

    document.getElementById('ai-help-close').addEventListener('click', () => window.closeAiHelp());
    document.getElementById('ai-help-clear').addEventListener('click', () => {
      _state.messages = [];
      _aiSaveHistory();
      _aiRenderMessages();
      _aiSetStatus('');
    });

    const inputEl = document.getElementById('ai-help-input');
    const sendBtn = document.getElementById('ai-help-send');

    inputEl.addEventListener('input', () => {
      inputEl.style.height = 'auto';
      inputEl.style.height = Math.min(inputEl.scrollHeight, 96) + 'px';
    });
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        _aiHandleSend();
      }
    });
    sendBtn.addEventListener('click', () => _aiHandleSend());

    panel.querySelector('#ai-help-chips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ai-chip]');
      if (!btn) return;
      const id = btn.getAttribute('data-ai-chip');
      const faq = LOCAL_FAQS.find((f) => f.id === id);
      if (faq) _aiAnswerFromFaq(faq.chip, faq, false);
    });

    panel.querySelector('#ai-help-messages').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ai-force]');
      if (!btn || _state.isSending) return;
      const q = btn.getAttribute('data-ai-force') || '';
      if (q) _aiSendQuestion(q, { forceAi: true });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && _state.isOpen) window.closeAiHelp();
    });

    _state.panelReady = true;
  }

  function _aiUpdateRoleBadge() {
    const badge = document.getElementById('ai-help-role-badge');
    if (!badge) return;
    const ctx = _aiGetContext();
    const roleLabel = ctx.role === 'admin' ? 'Administrator' : 'Kasir Cabang';
    const onlineLabel = navigator.onLine ? 'Online' : 'Offline';
    const shopPart = ctx.shop_name ? ` • ${ctx.shop_name}` : '';
    badge.textContent = `${roleLabel}${shopPart} • ${onlineLabel}`;
  }

  function _aiSetStatus(text) {
    const el = document.getElementById('ai-help-status');
    if (!el) return;
    if (!text) {
      el.textContent = '';
      el.classList.add('hidden');
      return;
    }
    el.textContent = text;
    el.classList.remove('hidden');
  }

  function _aiRenderMessages(showTyping = false) {
    const box = document.getElementById('ai-help-messages');
    if (!box) return;

    const parts = [];
    if (_state.messages.length === 0) {
      const ctx = _aiGetContext();
      parts.push(
        '<div class="bg-white border border-slate-200 rounded-2xl rounded-tl-sm p-3 text-slate-700 shadow-sm">' +
        '  <p class="font-bold text-slate-900 mb-1">Halo! Ada yang bisa dibantu?</p>' +
        '  <p>Pilih tombol cepat di atas untuk panduan instan <strong>offline</strong>, atau ketik pertanyaan bebas seputar <strong>Kasir Blimi</strong>' +
        (ctx.role === 'admin' ? ' (termasuk menu Administrator).' : '.') +
        '  </p>' +
        '</div>'
      );
    }

    for (const m of _state.messages) {
      if (m.role === 'user') {
        parts.push(
          '<div class="flex justify-end">' +
          '  <div class="max-w-[85%] px-3 py-2 rounded-2xl rounded-tr-sm bg-indigo-600 text-white shadow-sm">' +
          _aiFormatText(m.text) +
          '  </div>' +
          '</div>'
        );
      } else {
        const srcBadge = m.source === 'ai'
          ? '<span class="inline-block px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">AI Gemini</span>'
          : (m.source === 'fallback'
            ? '<span class="inline-block px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 text-[10px] font-semibold">Fallback Offline</span>'
            : '<span class="inline-block px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-semibold">Panduan Offline</span>');

        const askAiBtn = (m.source !== 'ai' && m.questionRef)
          ? `<button type="button" data-ai-force="${_aiEsc(m.questionRef)}" class="mt-2 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 hover:bg-indigo-50 text-indigo-700 text-[10px] font-semibold transition">Tanya AI lebih lanjut →</button>`
          : '';

        parts.push(
          '<div class="flex justify-start">' +
          '  <div class="max-w-[90%] px-3 py-2.5 rounded-2xl rounded-tl-sm bg-white border border-slate-200 text-slate-700 shadow-sm">' +
          '    <div class="mb-1.5">' + srcBadge + '</div>' +
          '    <div>' + _aiFormatText(m.text) + '</div>' +
          askAiBtn +
          '  </div>' +
          '</div>'
        );
      }
    }

    if (showTyping) {
      parts.push(
        '<div class="flex justify-start">' +
        '  <div class="px-3.5 py-2.5 rounded-2xl rounded-tl-sm bg-white border border-slate-200 shadow-sm inline-flex items-center gap-1">' +
        '    <span class="ai-help-dot"></span><span class="ai-help-dot"></span><span class="ai-help-dot"></span>' +
        '    <span class="text-[11px] text-slate-500 ml-1.5">Menyusun panduan...</span>' +
        '  </div>' +
        '</div>'
      );
    }

    box.innerHTML = parts.join('');
    box.scrollTop = box.scrollHeight;
  }

  function _aiPushMessage(msg) {
    _state.messages.push(msg);
    if (_state.messages.length > MAX_HISTORY_SAVED) {
      _state.messages = _state.messages.slice(-MAX_HISTORY_SAVED);
    }
    _aiSaveHistory();
    _aiRenderMessages(false);
  }

  function _aiFormatFaqAnswerForRole(faq, ctx) {
    if (faq.adminOnly && ctx.role !== 'admin') {
      return 'Catatan akses: pengelolaan menu ini khusus **Administrator** (tidak tampil pada akun Kasir Cabang), namun berikut cara kerjanya:\n\n' + faq.answer;
    }
    return faq.answer;
  }

  function _aiAnswerFromFaq(label, faq, isFallback) {
    const ctx = _aiGetContext();
    _aiPushMessage({ role: 'user', text: label });
    _aiPushMessage({
      role: 'assistant',
      text: _aiFormatFaqAnswerForRole(faq, ctx),
      source: isFallback ? 'fallback' : 'faq',
      questionRef: label
    });
  }

  async function _aiInvokeEdge(question, ctx, history) {
    const sb = window.supabaseClient || (typeof supabaseClient !== 'undefined' ? supabaseClient : null);
    if (!sb || !sb.functions || typeof sb.functions.invoke !== 'function') {
      throw new Error('Klien Supabase belum siap.');
    }

    let timer = null;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Koneksi ke AI melebihi batas waktu.')), REQUEST_TIMEOUT_MS);
    });

    try {
      const result = await Promise.race([
        sb.functions.invoke(EDGE_FN_NAME, {
          body: { question, context: ctx, history }
        }),
        timeoutPromise
      ]);
      clearTimeout(timer);

      const { data, error } = result || {};
      if (error) {
        const msg = (data && data.error) ? String(data.error) : (error.message || 'Gagal memanggil Edge Function ai-help.');
        throw new Error(msg);
      }
      if (!data || !data.ok || !data.reply) {
        throw new Error((data && data.error) ? String(data.error) : 'Jawaban AI kosong.');
      }
      return String(data.reply);
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  }

  async function _aiSendQuestion(rawText, options = {}) {
    const question = String(rawText || '').trim().slice(0, MAX_QUESTION_LEN);
    if (question.length < 2) return;
    if (_state.isSending) return;

    const now = Date.now();
    if (now - _state.lastSendAt < SEND_COOLDOWN_MS) {
      _aiSetStatus('Tunggu sebentar sebelum mengirim pertanyaan berikutnya.');
      return;
    }
    _state.lastSendAt = now;
    _aiSetStatus('');
    _aiUpdateRoleBadge();

    const ctx = _aiGetContext();
    const forceAi = Boolean(options.forceAi);
    const wordCount = _aiNormalize(question).split(' ').filter(Boolean).length;
    const match = _aiMatchLocalFaq(question);

    // 1. Jika tidak dipaksa ke AI dan cocok kuat dengan FAQ lokal (atau sedang offline), jawab instan
    if (!forceAi && match) {
      const isStrong = match.score >= 4 || (wordCount <= 4 && match.score >= 3);
      if (isStrong || !navigator.onLine) {
        _aiAnswerFromFaq(question, match.faq, !navigator.onLine && !isStrong);
        if (!navigator.onLine) _aiSetStatus('Perangkat offline — menampilkan panduan FAQ lokal.');
        return;
      }
    }

    // 2. Perangkat offline tanpa kecocokan FAQ
    if (!navigator.onLine) {
      _aiPushMessage({ role: 'user', text: question });
      _aiPushMessage({
        role: 'assistant',
        text: 'Perangkat sedang **offline** sehingga AI Gemini tidak dapat dihubungi. Silakan pilih salah satu **chip panduan cepat** di atas.',
        source: 'fallback',
        questionRef: question
      });
      _aiSetStatus('Mode offline aktif.');
      return;
    }

    // 3. Kirim ke Supabase Edge Function `ai-help`
    const historyForApi = _aiBuildHistoryForApi();
    if (!forceAi) {
      _aiPushMessage({ role: 'user', text: question });
    } else {
      _aiPushMessage({ role: 'user', text: `Tanya AI lebih detail: ${question}` });
    }

    const sendBtn = document.getElementById('ai-help-send');
    _state.isSending = true;
    if (sendBtn) sendBtn.disabled = true;
    _aiRenderMessages(true);

    try {
      const reply = await _aiInvokeEdge(question, ctx, historyForApi);
      _aiPushMessage({ role: 'assistant', text: reply, source: 'ai' });
    } catch (err) {
      const errMsg = String(err?.message || 'Layanan AI belum tersedia.');
      _aiSetStatus(`AI tidak dapat diakses (${errMsg}). Menggunakan panduan offline bila ada.`);
      if (match && match.score >= 1) {
        _aiPushMessage({
          role: 'assistant',
          text:
            `Maaf, asisten AI belum merespons (${errMsg}). Berikut panduan offline paling relevan:\n\n` +
            _aiFormatFaqAnswerForRole(match.faq, ctx),
          source: 'fallback',
          questionRef: question
        });
      } else {
        _aiPushMessage({
          role: 'assistant',
          text:
            `Maaf, asisten AI belum merespons saat ini (${errMsg}).\n` +
            'Silakan pilih **chip panduan cepat** di bagian atas atau coba lagi sebentar lagi.',
          source: 'fallback',
          questionRef: question
        });
      }
    } finally {
      _state.isSending = false;
      if (sendBtn) sendBtn.disabled = false;
    }
  }

  function _aiHandleSend() {
    const inputEl = document.getElementById('ai-help-input');
    if (!inputEl) return;
    const text = inputEl.value.trim();
    if (!text) return;
    inputEl.value = '';
    inputEl.style.height = 'auto';
    _aiSendQuestion(text, { forceAi: false });
  }

  window.openAiHelp = function (initialQuestion) {
    _aiBuildDom();
    _state.isOpen = true;
    _aiUpdateRoleBadge();
    _aiRenderMessages(false);
    document.getElementById('ai-help-panel').classList.remove('hidden');
    document.getElementById('ai-help-backdrop').classList.remove('hidden');
    document.getElementById('ai-help-fab').classList.add('hidden');
    if (initialQuestion && String(initialQuestion).trim()) {
      _aiSendQuestion(String(initialQuestion).trim(), { forceAi: false });
    } else {
      const inp = document.getElementById('ai-help-input');
      if (inp && window.innerWidth >= 1024) setTimeout(() => inp.focus(), 80);
    }
  };

  window.closeAiHelp = function () {
    if (!_state.panelReady) return;
    _state.isOpen = false;
    document.getElementById('ai-help-panel').classList.add('hidden');
    document.getElementById('ai-help-backdrop').classList.add('hidden');
    document.getElementById('ai-help-fab').classList.remove('hidden');
  };

  window.toggleAiHelp = function () {
    if (_state.isOpen) window.closeAiHelp();
    else window.openAiHelp();
  };

  function _aiInit() {
    _state.messages = _aiLoadHistory();
    _aiBuildDom();
    window.addEventListener('online', _aiUpdateRoleBadge);
    window.addEventListener('offline', _aiUpdateRoleBadge);
    window.addEventListener('appConfigUpdated', _aiUpdateRoleBadge);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _aiInit);
  } else {
    _aiInit();
  }
})();