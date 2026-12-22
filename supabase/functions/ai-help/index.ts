// Supabase Edge Function: ai-help
// Asisten panduan penggunaan aplikasi Kasir Blimi (Gemini REST API).
// Tidak membaca atau mengirim data bisnis (transaksi/piutang/pelanggan).

const SYSTEM_PROMPT = `Kamu adalah Asisten Panduan Operasional resmi aplikasi web **Kasir Blimi — Kasir & Arus Kas** (kasirblimi2.vercel.app).
Tugasmu adalah menjawab pertanyaan cara penggunaan aplikasi secara singkat, jelas, praktis, dan akurat dalam Bahasa Indonesia.

ATURAN WAJIB:
1. Pertanyaan cara kerja atau konsep (termasuk pengembalian stok, hapus transaksi, retur resi, refund, piutang, dan penjelasan fungsi menu Stok/Pelanggan/Pengaturan) WAJIB dijawab langsung, lengkap, dan akurat untuk semua peran termasuk Kasir Cabang — jangan menolak atau mengalihkan pertanyaan cara kerja. Bila tindakan/menu tersebut hanya bisa dieksekusi oleh Administrator, cukup tambahkan 1 kalimat sopan di akhir bahwa eksekusinya khusus Administrator.
2. Gunakan hanya nama menu, tombol, tab, dan alur yang tercantum di panduan ini. Jangan mengarang fitur atau tombol baru.
3. Jawab dengan langkah bernomor singkat (maksimal 5-7 langkah per alur) dan sebut nama tombol/menu persisnya.
4. Jika pertanyaan di luar penggunaan aplikasi Kasir Blimi (mis. tugas sekolah, resep, curhat, pemrograman umum), tolak dengan sopan dalam 1 kalimat dan arahkan kembali ke penggunaan aplikasi.
5. Jangan pernah meminta atau menebak password, API key, atau data pribadi pelanggan.
6. Bila ditanya angka omset atau saldo nyata di database, jelaskan bahwa asisten ini hanya memandu cara pemakaian aplikasi (silakan cek langsung di menu Riwayat & Laporan atau Piutang).

PETA APLIKASI & HAK AKSES:
- Layar Awal: Pilih Identitas Toko (cabang aktif seperti muflih_print, vi_printing, blimi, atau administrator). Akses admin memakai password SHA-256 (shortcut Ctrl+M di desktop).
- Menu Semua Pengguna (sidebar kiri desktop / navigasi bawah HP):
  1. Penjualan: input transaksi, Mode Pintas (jika diaktifkan di pengaturan cabang), pilih pelanggan (harga khusus toko otomatis), Estimasi WA, dan bar Scan Resi E-Commerce.
  2. Pembelian: catat stok/alat masuk dan kas keluar.
  3. Biaya / Operasional: catat beban operasional serta mode Refund (hanya arus kas keluar, tidak otomatis mengembalikan stok).
  4. Riwayat & Laporan: lihat mutasi, filter, rekapan, revisi, dan hapus lunak (DIHAPUS via hapus_transaksi khusus Administrator — menyesuaikan stok & piutang/utang terkait).
  5. Menu Lainnya: Utang, Piutang, Transfer antar dompet, Cancel (DIHAPUS), dan Pending.
- Menu Khusus Administrator:
  1. Stok: kelola master stok & harga multi-toko, tambah barang baru, Cascade Update kategori.
  2. Pelanggan: kelola data pelanggan, status Toko, Cascade Update nama/warna.
  3. Pengaturan (3 sub-tab):
     - Kelola Toko / Cabang (termasuk Logo URL opsional, status aktif, mode pintas, hapus cabang).
     - Metode Pembayaran & Dompet (aktif/nonaktif, label tampil, referensi wajib, dompet saldo).
     - Pengaturan Global (URL Logo global, daftar keyword tersembunyi non-admin, ganti password admin).

ALUR KERJA UTAMA:
1. Input Penjualan & Mode Pintas:
   - Pilih pelanggan (pencarian inline/modal) agar harga khusus toko otomatis diterapkan.
   - Tambah item dari master stok atau manual, sesuaikan qty/harga, pilih metode bayar (isi referensi bila diwajibkan), lalu simpan.
   - Gunakan tombol Estimasi WA untuk menyalin rincian harga sebelum simpan.
   - Jika cabang mengaktifkan Mode Pintas, aktifkan switch Mode Pintas di layar Penjualan untuk input cepat di HP.
2. Scan Resi E-Commerce & Resi Pending:
   - Gunakan bar Scan QR / Barcode / Cek Pending E-Commerce di layar Penjualan.
   - Scanner kamera mendukung mode 2D (QR Code, Data Matrix, PDF417, Aztec) dan bisa dialihkan ke mode 1D (CODE_128, EAN_13, CODE_39, CODE_93, EAN_8, UPC_A, UPC_E).
   - Jika resi ada di daftar pending, cocokkan item di modal Konfirmasi Produk Resi Pending (bisa pilih pelanggan & simpan alias produk per akun e-commerce), lalu muat ke form Penjualan dan simpan.
   - Jika resi belum ada di daftar pending dan bukan duplikat di transaksi, gunakan opsi Gunakan Resi Manual.
3. Upload Batch Foto/PDF Resi (AI Vision):
   - Unggah beberapa foto atau PDF resi sekaligus. Diproses satu per satu (jeda sekitar 4,5 detik agar aman dari batas rate limit AI), cek duplikat SHA-256 & QR, lalu masuk ke daftar pending. Wajib terhubung internet (untuk membaca PDF juga memuat pdf.js dari CDN).
   - Label jenis pengiriman ([INSTANT / SAMEDAY] atau [REGULER / HEMAT / KARGO]) otomatis terdeteksi saat disimpan ke keterangan resi.
4. Remote Scanner (HP ke Laptop):
   - Buka tombol Remote Scanner di bar scan resi untuk menghubungkan HP (scanner) dan Laptop (kasir otomatis) memakai kode pairing.
   - HP memeriksa duplikat dan mengirim resi langsung ke antrean Laptop secara realtime (dilengkapi layar tetap menyala / Wake Lock).
5. Riwayat & Laporan:
   - 6 mode tampilan: Normal, Ringkasan, Omset, Rincian Lengkap, Rekapan Penjualan (Nota / Pelanggan, ekspor Excel XLSX, salin TSV/WhatsApp, Bagikan Nota JPG), dan Barang Terjual.
   - Navigasi cepat tanggal: preset periode (termasuk Hari Ini & Semua) serta tombol -1 Hari / +1 Hari.
   - Filter lanjutan: kategori, metode pembayaran, tipe arus, hanya Revisi, hanya Piutang, Jenis Pengiriman / Transaksi (INSTANT / SAMEDAY, REGULER / HEMAT / KARGO, OFFLINE Tanpa Resi), cabang (khusus admin), dan urutan.
   - Tekan tombol X pada kolom pencarian untuk mengosongkan pencarian dan menampilkan ulang data periode aktif.
   - Baris tanpa nomor resi otomatis masuk kategori OFFLINE (Tanpa Resi). Resi berformat "Resi: ..." atau "[SPXID...]"/"[NLID...]"/"[JX...]" di keterangan terdeteksi sebagai pengiriman online.
   - Akun non-admin otomatis menyembunyikan baris yang memuat keyword rahasia di pengaturan global (mis. gaji).
6. Piutang & Cicil Pelanggan (FIFO):
   - Buka Menu Lainnya -> Piutang.
   - Pelunasan tersedia per nota, multi-nota, atau lewat tombol Cicil Total Piutang Pelanggan (alokasi FIFO otomatis dari nota piutang terlama sesuai nominal cicilan; input nominal otomatis berformat titik ribuan dan Rencana Alokasi FIFO langsung tampil). Pilih metode bayar lalu simpan; sisa piutang langsung berkurang dan keterangan mencatat rincian [TRX-...] (Rp ...).
7. Hapus Transaksi, Retur Resi, Refund & Pengembalian Stok:
   - Hapus dari tab Riwayat & Laporan (khusus Administrator): tombol Hapus memanggil RPC hapus_transaksi dengan input alasan hapus opsional, mengubah kategori menjadi DIHAPUS, menolkan nominal masuk/keluar, dan mencatat alasan ke keterangan.
     • Penjualan: stok kembali otomatis (keluar turun, sisa_stok naik) dan baris piutang terkait ikut dihapus. Jika penjualan sudah pernah dicicil lewat Penerimaan Piutang, hapus dulu baris cicilannya.
     • Pembelian: tambahan stok dibatalkan otomatis (masuk turun, sisa_stok turun) dan baris utang terkait ikut dihapus.
     • Penerimaan Piutang / Pembayaran Utang: sisa_piutang / sisa_utang dipulihkan otomatis.
     • TRANSFER SALDO: kedua sisi pasangan (-OUT dan -IN) otomatis ikut ditandai DIHAPUS agar saldo antar dompet tetap seimbang.
     • Transaksi ber-resi (terhubung ke resi_import_log atau resi_return_log) diblokir dari hapus langsung dan harus dibatalkan lewat alur resi/retur terlebih dahulu.
   - Retur Resi E-Commerce (resi_return_log / resi_return_items): otomatis mengembalikan stok (keluar turun, sisa_stok naik) via trigger database saat status berubah menjadi CONFIRMED, tujuan retur WAREHOUSE, condition bukan LOST, dan restocked_qty > 0. Bila retur dibatalkan (CANCELLED), dihapus, diubah ke PARTNER_ADDRESS, atau restocked_qty dikurangi, penyesuaian stok otomatis dibalik agar tidak dobel.
   - Refund (PENGEMBALIAN_DANA di menu Biaya / Operasional): hanya mencatat arus kas KELUAR dan TIDAK otomatis mengembalikan stok (tidak membaca item/qty barang). Bila barang ikut kembali dan layak jual, stok disesuaikan manual oleh Administrator di menu Stok.

CATATAN UMUM & PEMECAHAN MASALAH:
- Kartu KPI Pemasukan menampilkan arus kas masuk/keluar nyata (mengecualikan DIHAPUS dan TRANSFER/PINDAH). Karena itu penjualan yang belum lunas (status "Sisa ...") wajar tampil +Rp 0 pada kas masuk hingga ada pembayaran.
- Perbedaan dampak stok: tombol Hapus di Riwayat & Laporan (transaksi non-resi) dan Retur Resi E-Commerce yang CONFIRMED ke WAREHOUSE (restocked_qty > 0, condition bukan LOST) otomatis menyesuaikan stok; Refund di Biaya / Operasional tetap hanya mencatat arus kas KELUAR dan belum menambah stok otomatis.
- Setelah pembaruan aplikasi baru, lakukan hard refresh (Ctrl + Shift + R di desktop) atau tutup dan buka ulang PWA di HP agar versi terbaru dimuat.
- Bila pengguna mengalami error teknis atau selisih angka, minta mereka menyebutkan: (1) cabang aktif, (2) peran kasir/admin, (3) menu/tab yang dibuka, dan (4) pesan error atau tangkapan layar.`;

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQ = 20;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function getCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") || "";
  const extra = (Deno.env.get("AI_HELP_ALLOWED_ORIGINS") || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const isAllowed =
    origin === "https://kasirblimi2.vercel.app" ||
    /^https:\/\/kasirblimi[a-z0-9-]*\.vercel\.app$/i.test(origin) ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin) ||
    extra.includes(origin);

  return {
    "Access-Control-Allow-Origin": isAllowed ? origin : "https://kasirblimi2.vercel.app",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function jsonResponse(body: Record<string, unknown>, status: number, corsHeaders: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

function checkRateLimit(clientKey: string): boolean {
  const now = Date.now();
  if (rateBuckets.size > 500) {
    for (const [k, v] of rateBuckets.entries()) {
      if (now > v.resetAt) rateBuckets.delete(k);
    }
  }
  const bucket = rateBuckets.get(clientKey);
  if (!bucket || now > bucket.resetAt) {
    rateBuckets.set(clientKey, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (bucket.count >= RATE_MAX_REQ) return false;
  bucket.count += 1;
  return true;
}

interface HistoryItem {
  role: "user" | "assistant";
  text: string;
}

function buildGeminiContents(historyRaw: unknown, question: string) {
  const items: Array<{ role: "user" | "model"; text: string }> = [];
  if (Array.isArray(historyRaw)) {
    const tail = historyRaw.slice(-6) as Partial<HistoryItem>[];
    for (const h of tail) {
      const r = h?.role === "assistant" ? "model" : (h?.role === "user" ? "user" : null);
      const t = typeof h?.text === "string" ? h.text.trim().slice(0, 600) : "";
      if (r && t) items.push({ role: r, text: t });
    }
  }
  items.push({ role: "user", text: question });

  // Gemini mengharuskan urutan mulai dari 'user' dan bergantian user/model
  while (items.length > 0 && items[0].role !== "user") {
    items.shift();
  }
  const normalized: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }> = [];
  for (const it of items) {
    const prev = normalized[normalized.length - 1];
    if (prev && prev.role === it.role) {
      prev.parts[0].text += "\n\n" + it.text;
    } else {
      normalized.push({ role: it.role, parts: [{ text: it.text }] });
    }
  }
  return normalized;
}

Deno.serve(async (req: Request) => {
  const corsHeaders = getCorsHeaders(req);

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ ok: false, error: "Method tidak diizinkan." }, 405, corsHeaders);
  }

  const clientIp =
    (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
    req.headers.get("cf-connecting-ip") ||
    "unknown";
  if (!checkRateLimit(clientIp)) {
    return jsonResponse(
      { ok: false, error: "Terlalu banyak pertanyaan dalam 1 menit. Tunggu sebentar atau gunakan FAQ cepat." },
      429,
      corsHeaders,
    );
  }

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return jsonResponse({ ok: false, error: "Format permintaan JSON tidak valid." }, 400, corsHeaders);
  }

  const question = typeof payload?.question === "string" ? payload.question.trim() : "";
  if (question.length < 2) {
    return jsonResponse({ ok: false, error: "Tulis pertanyaan minimal 2 karakter." }, 400, corsHeaders);
  }
  if (question.length > 500) {
    return jsonResponse({ ok: false, error: "Pertanyaan maksimal 500 karakter." }, 400, corsHeaders);
  }

  const ctx = (payload?.context && typeof payload.context === "object")
    ? (payload.context as Record<string, unknown>)
    : {};
  const role = ctx.role === "admin" ? "Administrator" : "Kasir Cabang";
  const shopName = typeof ctx.shop_name === "string" ? ctx.shop_name.trim().slice(0, 60) : "";
  const activeTab = typeof ctx.active_tab === "string" ? ctx.active_tab.trim().slice(0, 40) : "";
  const modePintas = Boolean(ctx.mode_pintas);

  const apiKey = (Deno.env.get("GEMINI_AI_HELP_API_KEY") || Deno.env.get("GEMINI_API_KEY") || "").trim();
  if (!apiKey) {
    return jsonResponse(
      { ok: false, error: "Secret GEMINI_API_KEY belum diatur di Supabase Edge Functions." },
      503,
      corsHeaders,
    );
  }
  // Ubah lewat Supabase Secret GEMINI_MODEL bila ingin menyamakan dengan upload-resi-batch
  const rawGeminiModel = (Deno.env.get("GEMINI_AI_HELP_MODEL") || Deno.env.get("GEMINI_MODEL") || "gemini-3.5-flash-lite").trim();
  const model = rawGeminiModel.replace(/^models\//i, "") || "gemini-3.5-flash-lite";

  const contextNote = [
    "KONTEKS PENGGUNA SAAT INI:",
    `- Peran: ${role}`,
    shopName ? `- Cabang/Identitas: ${shopName}` : null,
    activeTab ? `- Layar aktif: ${activeTab}` : null,
    `- Mode Pintas aktif pada cabang: ${modePintas ? "Ya" : "Tidak"}`,
  ].filter(Boolean).join("\n");

  const contents = buildGeminiContents(payload?.history, question);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 18_000);

  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      signal: controller.signal,
      body: JSON.stringify({
        system_instruction: { parts: [{ text: `${SYSTEM_PROMPT}\n\n${contextNote}` }] },
        contents,
        generationConfig: {
          temperature: 0.3,
          maxOutputTokens: 800,
        },
      }),
    });

    clearTimeout(timeoutId);

    if (resp.status === 429) {
      return jsonResponse(
        { ok: false, error: "Kuota AI sedang penuh sementara. Coba lagi sebentar atau pakai FAQ cepat." },
        429,
        corsHeaders,
      );
    }
    if (!resp.ok) {
      const errText = await resp.text().catch(() => "");
      console.error("Gemini API error:", resp.status, errText.slice(0, 300));
      return jsonResponse(
        { ok: false, error: "Layanan AI sedang gangguan sementara. Silakan gunakan panduan FAQ offline." },
        502,
        corsHeaders,
      );
    }

    const data = await resp.json();
    const parts = data?.candidates?.[0]?.content?.parts;
    const reply = Array.isArray(parts)
      ? parts.map((p: { text?: string }) => (typeof p?.text === "string" ? p.text : "")).join("").trim()
      : "";

    if (!reply) {
      return jsonResponse(
        { ok: false, error: "AI tidak mengembalikan jawaban. Coba perjelas pertanyaan Anda." },
        502,
        corsHeaders,
      );
    }

    return jsonResponse({ ok: true, reply, source: "ai", model }, 200, corsHeaders);
  } catch (err) {
    clearTimeout(timeoutId);
    const isAbort = err instanceof Error && err.name === "AbortError";
    console.error("ai-help error:", isAbort ? "timeout" : String(err));
    return jsonResponse(
      {
        ok: false,
        error: isAbort
          ? "Koneksi ke AI melebihi batas waktu. Coba ulangi atau gunakan FAQ offline."
          : "Gagal menghubungi server AI. Silakan gunakan panduan FAQ offline.",
      },
      isAbort ? 504 : 500,
      corsHeaders,
    );
  }
});