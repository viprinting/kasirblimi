import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const VALID_PLATFORMS = new Set(["SHOPEE", "TIKTOK", "TOKOPEDIA", "LAZADA", "OTHER"]);
const PENDING_STATUS = "PENDING_REVIEW";

const RESI_SCHEMA = {
  type: "OBJECT",
  properties: {
    platform: {
      type: "STRING",
      enum: ["SHOPEE", "TIKTOK", "TOKOPEDIA", "LAZADA", "OTHER"],
    },
    no_pesanan: { type: "STRING" },
    no_resi: { type: "STRING" },
    ekspedisi: { type: "STRING" },
    pengirim_nama: { type: "STRING" },
    pengirim_telp: { type: "STRING" },
    penerima_nama: { type: "STRING" },
    penerima_telp: { type: "STRING" },
    catatan: { type: "STRING" },
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          nama_produk: { type: "STRING" },
          variasi: { type: "STRING" },
          sku: { type: "STRING" },
          qty: { type: "INTEGER" },
        },
        required: ["nama_produk", "qty"],
      },
    },
  },
  required: ["platform", "no_pesanan", "pengirim_nama", "items"],
};

const GRID_RESI_SCHEMA: Record<string, unknown> = {
  type: "OBJECT",
  properties: {
    results: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          slot: { type: "INTEGER" },
          ...RESI_SCHEMA.properties,
        },
        required: ["slot", ...RESI_SCHEMA.required],
      },
    },
  },
  required: ["results"],
};

class GeminiRateLimitError extends Error {
  retryAfterSec: number;
  isDailyQuota: boolean;
  model: string;
  constructor(message: string, retryAfterSec = 15, isDailyQuota = false, model = "") {
    super(message);
    this.name = "GeminiRateLimitError";
    this.retryAfterSec = retryAfterSec;
    this.isDailyQuota = isDailyQuota;
    this.model = model;
  }
}

class GeminiTransientError extends Error {
  status: number;
  model: string;
  constructor(message: string, status = 503, model = "") {
    super(message);
    this.name = "GeminiTransientError";
    this.status = status;
    this.model = model;
  }
}

interface ParsedItem {
  nama_produk: string;
  name: string;
  variasi: string;
  variant: string;
  sku: string;
  qty: number;
  quantity: number;
}

function jsonRes(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function normCode(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[\r\n\t]+/g, "")
    .replace(/\s+/g, "")
    .trim()
    .toUpperCase();
}

function normText(raw: unknown): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim();
}

function normKey(raw: unknown): string {
  return normText(raw).toLowerCase();
}

function normCompact(raw: unknown): string {
  return String(raw ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function normPlatform(raw: unknown): string {
  const s = String(raw ?? "").toUpperCase();
  if (s.includes("SHOPEE") || s.includes("SPX")) return "SHOPEE";
  if (s.includes("TIKTOK")) return "TIKTOK";
  if (s.includes("TOKOPEDIA")) return "TOKOPEDIA";
  if (s.includes("LAZADA")) return "LAZADA";
  const cleaned = s.trim();
  return VALID_PLATFORMS.has(cleaned) ? cleaned : "OTHER";
}

function sanitizeParsed(raw: Record<string, unknown>, qrHint: string, sha256: string) {
  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const items = rawItems
    .map((it) => {
      const obj = (it && typeof it === "object" ? it : {}) as Record<string, unknown>;
      const nama = normText(obj.nama_produk ?? obj.name);
      if (!nama) return null;
      const variasi = normText(obj.variasi ?? obj.variant);
      const sku = normText(obj.sku);
      const qtyNum = Number(obj.qty ?? obj.quantity ?? 1);
      const qty = Number.isFinite(qtyNum) && qtyNum >= 1 ? Math.round(qtyNum) : 1;
      return {
        nama_produk: nama,
        name: nama,
        variasi,
        variant: variasi,
        sku,
        qty,
        quantity: qty,
      };
    })
    .filter(Boolean) as ParsedItem[];

  const platform = normPlatform(raw.platform);
  const noResi = normCode(raw.no_resi) || normCode(qrHint);
  const noPesanan =
    normCode(raw.no_pesanan) ||
    noResi ||
    ("IMG-" + (sha256 ? sha256.slice(0, 12).toUpperCase() : Date.now().toString(36).toUpperCase()));

  return {
    platform,
    no_pesanan: noPesanan,
    no_resi: noResi || null,
    ekspedisi: normText(raw.ekspedisi),
    pengirim_nama: normText(raw.pengirim_nama ?? raw.pengirim ?? raw.sender_name),
    pengirim_telp: normText(raw.pengirim_telp ?? raw.sender_phone),
    penerima_nama: normText(raw.penerima_nama ?? raw.penerima ?? raw.buyer_name),
    penerima_telp: normText(raw.penerima_telp ?? raw.buyer_phone),
    catatan: normText(raw.catatan),
    items,
  };
}

function parseRetryAfterSec(resp: Response, msg: string, payload: unknown): number {
  const hdr = resp.headers.get("retry-after");
  if (hdr) {
    const n = Number(hdr);
    if (Number.isFinite(n) && n > 0) return Math.min(65, Math.max(5, Math.ceil(n)));
  }
  const mMsg = msg.match(/retry\s+in\s+([\d.]+)\s*s/i);
  if (mMsg) {
    const n = Number(mMsg[1]);
    if (Number.isFinite(n) && n > 0) return Math.min(65, Math.max(5, Math.ceil(n)));
  }
  try {
    const rawStr = JSON.stringify(payload ?? {});
    const mDelay = rawStr.match(/"retryDelay"\s*:\s*"([\d.]+)s"/i);
    if (mDelay) {
      const n = Number(mDelay[1]);
      if (Number.isFinite(n) && n > 0) return Math.min(65, Math.max(5, Math.ceil(n)));
    }
  } catch {
    // abaikan
  }
  return 15;
}

async function callGeminiVision(params: {
  apiKey: string;
  model: string;
  imageBase64: string;
  mimeType: string;
  qrHint: string;
  promptOverride?: string;
  schemaOverride?: Record<string, unknown>;
  timeoutMs?: number;
}) {
  const hintLine = params.qrHint
    ? `Hint hasil baca QR/Barcode dari foto: "${params.qrHint}". Gunakan untuk cross-check no_resi/no_pesanan jika cocok dengan label.`
    : "Tidak ada hint QR/Barcode dari browser; baca seluruh kode dari foto.";

  const prompt = [
    "Anda adalah pembaca label resi pengiriman e-commerce Indonesia (Shopee/SPX, TikTok Shop, Tokopedia, Lazada, J&T, JNE, SiCepat, AnterAja, ID Express).",
    "Ekstrak data dari foto resi ini dengan teliti ke format JSON sesuai schema.",
    hintLine,
    "Aturan:",
    "1. platform: pilih SHOPEE, TIKTOK, TOKOPEDIA, LAZADA, atau OTHER.",
    "2. no_pesanan: ambil nomor pesanan marketplace tanpa spasi. Kosongkan jika benar-benar tidak tertulis.",
    "3. no_resi: ambil nomor resi/tracking/AWB tanpa spasi. Kosongkan jika pengiriman Instant/Sameday memang tidak mencantumkan nomor resi.",
    "4. ekspedisi: tulis nama kurir dan jenis layanan pengiriman persis dari label (contoh: 'SPX Instant', 'SPX Sameday', 'GoSend', 'GrabExpress', 'SPX Hemat', 'SPX Standard', 'J&T Cargo'). Jika tidak tertulis, kosongkan.",
    "5. pengirim_nama: ambil nama pengirim / nama toko pengirim.",
    "6. items: baca SEMUA baris daftar produk pada resi, gabungkan nama produk yang terpotong ke baris berikutnya, isi variasi & sku jika ada, dan qty sebagai integer >= 1.",
    "7. Jika teks tidak terbaca atau buram, isi string kosong daripada mengarang.",
  ].join("\n");

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent`;
  const timeoutMs = Number(params.timeoutMs) > 0 ? Number(params.timeoutMs) : 25_000;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  let resp: Response;
  try {
    resp = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": params.apiKey,
      },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: params.promptOverride || prompt },
              {
                inline_data: {
                  mime_type: params.mimeType,
                  data: params.imageBase64,
                },
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
          responseSchema: params.schemaOverride || RESI_SCHEMA,
        },
      }),
    });
  } catch (fetchErr) {
    const isAbort = fetchErr instanceof Error && fetchErr.name === "AbortError";
    if (isAbort) {
      throw new GeminiTransientError(`Timeout AI Vision (>${Math.round(timeoutMs / 1000)} dtk) pada model ${params.model}`, 504, params.model);
    }
    throw new GeminiTransientError(fetchErr instanceof Error ? fetchErr.message : String(fetchErr), 503, params.model);
  } finally {
    clearTimeout(timeoutId);
  }

  const payload = await resp.json().catch(() => null);
  if (!resp.ok) {
    const msg = payload?.error?.message || `Gemini API HTTP ${resp.status}`;
    if (resp.status === 429) {
      const retrySec = parseRetryAfterSec(resp, msg, payload);
      const isDaily = /per\s*day|daily|limit:\s*0\b/i.test(msg);
      throw new GeminiRateLimitError(msg, retrySec, isDaily, params.model);
    }
    if ([408, 500, 502, 503, 504].includes(resp.status)) {
      throw new GeminiTransientError(msg, resp.status, params.model);
    }
    throw new Error(`${msg} [model: ${params.model}]`);
  }

  const text =
    payload?.candidates?.[0]?.content?.parts
      ?.map((p: { text?: string }) => p.text || "")
      .join("")
      .trim() || "";

  if (!text) {
    throw new Error("Respons AI Vision kosong (foto mungkin terlalu buram atau ditolak filter).");
  }

  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  return JSON.parse(cleaned) as Record<string, unknown>;
}

function isRealTrackingCode(raw: unknown): string {
  const code = normCode(raw);
  if (!code || code.length < 8 || code.length > 48) return "";
  if (/^IMG-[A-Z0-9]{6,}$/i.test(code)) return "";
  if (/:\/\//.test(code)) return "";
  if (!/\d/.test(code)) return "";
  return code;
}

function hasTransaksiCodeMatch(rawKet: string, code: string): boolean {
  const upperKet = String(rawKet || "").toUpperCase();
  const upperCode = normCode(code);
  if (!upperKet || !upperCode) return false;
  if (/^\d+$/.test(upperCode)) {
    const escaped = upperCode.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![0-9])${escaped}(?![0-9])`).test(upperKet);
  }
  if (upperKet.includes(upperCode)) return true;
  const compactKet = upperKet.replace(/[^A-Z0-9]/g, "");
  const compactCode = upperCode.replace(/[^A-Z0-9]/g, "");
  return compactCode.length >= 10 && compactKet.includes(compactCode);
}

const SKIP_TRX_DUP_KATEGORI = new Set([
  "DIHAPUS",
  "PENERIMAAN PIUTANG",
  "TRANSFER SALDO",
  "BAYAR UTANG",
]);

async function findExistingResiInTransaksi(
  supabase: ReturnType<typeof createClient>,
  opts: { platform?: string; noPesanan?: string; noResi?: string | null },
): Promise<{ reason: string; source: "transaksi"; existing: Record<string, unknown> } | null> {
  const candidates = Array.from(
    new Set([isRealTrackingCode(opts.noResi), isRealTrackingCode(opts.noPesanan)].filter(Boolean)),
  );
  if (!candidates.length) return null;

  const orFilters: string[] = [];
  for (const code of candidates) {
    const cleanLike = code.replace(/[,()*%_\\]/g, "");
    if (cleanLike.length >= 8) {
      orFilters.push(`keterangan.ilike.%${cleanLike}%`);
    }
    const noDash = cleanLike.replace(/-/g, "");
    if (noDash.length >= 8 && noDash !== cleanLike) {
      orFilters.push(`keterangan.ilike.%${noDash}%`);
    }
    const prefixSplit = noDash.match(/^([A-Z]{2,8})(\d{8,}[A-Z0-9]*)$/);
    if (prefixSplit && prefixSplit[2].length >= 8) {
      orFilters.push(`keterangan.ilike.%${prefixSplit[2]}%`);
    } else if (/^\d{6}[A-Z0-9]{6,}$/.test(noDash)) {
      orFilters.push(`keterangan.ilike.%${noDash.slice(6)}%`);
    }
  }
  const uniqueFilters = Array.from(new Set(orFilters));
  if (!uniqueFilters.length) return null;

  try {
    const { data, error } = await supabase
      .from("transaksi")
      .select("id, kategori, keterangan, waktu")
      .or(uniqueFilters.join(","))
      .neq("kategori", "DIHAPUS")
      .order("waktu", { ascending: false })
      .limit(50);

    if (error || !Array.isArray(data) || !data.length) {
      if (error) console.warn("[upload-resi-batch] cek transaksi error:", error.message);
      return null;
    }

    for (const row of data as Array<Record<string, unknown>>) {
      const kat = String(row.kategori || "").trim().toUpperCase();
      if (SKIP_TRX_DUP_KATEGORI.has(kat)) continue;
      const ket = String(row.keterangan || "");
      if (/\[DIHAPUS/i.test(ket)) continue;

      const matchedCode = candidates.find((c) => hasTransaksiCodeMatch(ket, c));
      if (matchedCode) {
        return {
          reason: "DUPLICATE_RESI",
          source: "transaksi",
          existing: {
            id: row.id ?? null,
            platform: opts.platform || null,
            no_pesanan: opts.noPesanan || null,
            no_resi: opts.noResi || null,
            status: "TERINPUT_TRANSAKSI",
            transaksi_id: row.id ?? null,
            kategori: row.kategori ?? null,
            matched_code: matchedCode,
            created_at: row.waktu ?? null,
          },
        };
      }
    }
  } catch (err) {
    console.warn("[upload-resi-batch] cek transaksi exception:", err);
  }
  return null;
}

async function findExistingResi(
  supabase: ReturnType<typeof createClient>,
  opts: { sha256?: string; platform?: string; noPesanan?: string; noResi?: string | null },
): Promise<{ reason: string; source: "resi_import_log" | "transaksi"; existing: Record<string, unknown> } | null> {
  if (opts.sha256) {
    const { data } = await supabase
      .from("resi_import_log")
      .select("id, platform, no_pesanan, no_resi, status, transaksi_id, created_at")
      .eq("storage_sha256", opts.sha256)
      .limit(1)
      .maybeSingle();
    if (data) {
      if (String((data as Record<string, unknown>).status || "").toUpperCase() === "CANCELLED") {
        // Hapus otomatis baris CANCELLED lama beserta item anaknya agar tidak bentrok UNIQUE saat insert
        const cancelId = (data as Record<string, unknown>).id;
        if (cancelId !== undefined && cancelId !== null) {
          try { await supabase.from("resi_import_items").delete().eq("resi_log_id", cancelId); } catch (_) {}
          try { await supabase.from("resi_import_log").delete().eq("id", cancelId); } catch (_) {}
        }
      } else {
        return { reason: "DUPLICATE_FILE", source: "resi_import_log", existing: data };
      }
    }
  }

  if (opts.noResi) {
    const { data } = await supabase
      .from("resi_import_log")
      .select("id, platform, no_pesanan, no_resi, status, transaksi_id, created_at")
      .eq("no_resi", opts.noResi)
      .limit(1)
      .maybeSingle();
    if (data) {
      if (String((data as Record<string, unknown>).status || "").toUpperCase() === "CANCELLED") {
        // Hapus otomatis baris CANCELLED lama beserta item anaknya agar tidak bentrok UNIQUE saat insert
        const cancelId = (data as Record<string, unknown>).id;
        if (cancelId !== undefined && cancelId !== null) {
          try { await supabase.from("resi_import_items").delete().eq("resi_log_id", cancelId); } catch (_) {}
          try { await supabase.from("resi_import_log").delete().eq("id", cancelId); } catch (_) {}
        }
      } else {
        return { reason: "DUPLICATE_RESI", source: "resi_import_log", existing: data };
      }
    }
  }

  if (opts.platform && opts.noPesanan) {
    const { data } = await supabase
      .from("resi_import_log")
      .select("id, platform, no_pesanan, no_resi, status, transaksi_id, created_at")
      .eq("platform", opts.platform)
      .eq("no_pesanan", opts.noPesanan)
      .limit(1)
      .maybeSingle();
    if (data) {
      if (String((data as Record<string, unknown>).status || "").toUpperCase() === "CANCELLED") {
        // Hapus otomatis baris CANCELLED lama beserta item anaknya agar tidak bentrok UNIQUE saat insert
        const cancelId = (data as Record<string, unknown>).id;
        if (cancelId !== undefined && cancelId !== null) {
          try { await supabase.from("resi_import_items").delete().eq("resi_log_id", cancelId); } catch (_) {}
          try { await supabase.from("resi_import_log").delete().eq("id", cancelId); } catch (_) {}
        }
      } else {
        return { reason: "DUPLICATE_RESI", source: "resi_import_log", existing: data };
      }
    }
  }

  const dupTrx = await findExistingResiInTransaksi(supabase, {
    platform: opts.platform,
    noPesanan: opts.noPesanan,
    noResi: opts.noResi,
  });
  if (dupTrx) return dupTrx;

  return null;
}

async function matchPartnerAccountId(
  supabase: ReturnType<typeof createClient>,
  platform: string,
  senderName: string,
): Promise<number | null> {
  const targetKey = normKey(senderName);
  const targetCompact = normCompact(senderName);
  if (targetCompact.length < 2) return null;

  try {
    const { data, error } = await supabase
      .from("partner_ecommerce_accounts")
      .select("id, platform, sender_name_key, shop_label, is_active")
      .eq("is_active", true)
      .limit(200);
    if (error || !Array.isArray(data) || !data.length) return null;

    const pickFrom = (rows: typeof data) => {
      const getLabels = (row: (typeof data)[number]) =>
        [row.sender_name_key, row.shop_label]
          .map((v) => ({ key: normKey(v), compact: normCompact(v) }))
          .filter((x) => x.compact.length >= 2);

      const exact = rows.filter((row) =>
        getLabels(row).some((lbl) => lbl.key === targetKey || lbl.compact === targetCompact)
      );
      if (exact.length === 1 && exact[0]?.id != null) return Number(exact[0].id) || null;

      if (targetCompact.length >= 4) {
        const partial = rows.filter((row) =>
          getLabels(row).some((lbl) =>
            lbl.compact.length >= 4 &&
            (targetCompact.includes(lbl.compact) || lbl.compact.includes(targetCompact))
          )
        );
        if (partial.length === 1 && partial[0]?.id != null) return Number(partial[0].id) || null;
      }
      return null;
    };

    const samePlatform = data.filter(
      (r) => String(r.platform ?? "").toUpperCase() === platform.toUpperCase()
    );
    const matchedSame = samePlatform.length ? pickFrom(samePlatform) : null;
    if (matchedSame) return matchedSame;

    return pickFrom(data);
  } catch {
    return null;
  }
}

async function buildResiItemRows(
  supabase: ReturnType<typeof createClient>,
  resiLogId: number,
  platform: string,
  partnerAccountId: number | null,
  items: ParsedItem[],
) {
  if (!items.length) return { rows: [] as Array<Record<string, unknown>>, matchedAliasCount: 0 };

  const uniqueKeys = [...new Set(items.map((it) => normKey(it.nama_produk)).filter(Boolean))];
  let aliasRows: Array<Record<string, unknown>> = [];
  if (uniqueKeys.length) {
    try {
      const { data } = await supabase
        .from("partner_product_aliases")
        .select("id, platform, partner_account_id, alias_key, alias_variant, stock_ref, qty_multiplier, harga_tagih, is_active")
        .eq("is_active", true)
        .ilike("platform", platform)
        .in("alias_key", uniqueKeys);
      if (Array.isArray(data)) aliasRows = data as Array<Record<string, unknown>>;
    } catch {
      aliasRows = [];
    }
  }

  const pickBestAlias = (it: ParsedItem) => {
    const itemKey = normKey(it.nama_produk);
    const itemVar = normKey(it.variasi);
    const candidates = aliasRows.filter((al) => {
      if (normKey(al.alias_key) !== itemKey) return false;
      const alAcc = al.partner_account_id == null ? null : Number(al.partner_account_id);
      if (alAcc !== null && (partnerAccountId === null || alAcc !== partnerAccountId)) return false;
      const alVar = normKey(al.alias_variant);
      return alVar === itemVar || alVar === "";
    });
    if (!candidates.length) return null;

    candidates.sort((a, b) => {
      const score = (al: Record<string, unknown>) => {
        const alAcc = al.partner_account_id == null ? null : Number(al.partner_account_id);
        const alVar = normKey(al.alias_variant);
        let sc = 0;
        if (partnerAccountId !== null && alAcc === partnerAccountId) sc += 2;
        if (itemVar !== "" && alVar === itemVar) sc += 1;
        return sc;
      };
      const diff = score(b) - score(a);
      if (diff !== 0) return diff;
      return Number(b.id || 0) - Number(a.id || 0);
    });
    return candidates[0];
  };

  const matched = items.map((it) => ({ it, alias: pickBestAlias(it) }));
  const uniqueRefs = [
    ...new Set(
      matched
        .map((m) => normText(m.alias?.stock_ref ?? ""))
        .filter(Boolean)
    ),
  ];

  const stockByName = new Map<string, Record<string, unknown>>();
  const stockById = new Map<string, Record<string, unknown>>();

  if (uniqueRefs.length) {
    try {
      const { data: byName } = await supabase
        .from("stok")
        .select("*")
        .in("nama_barang", uniqueRefs);
      if (Array.isArray(byName)) {
        for (const st of byName as Array<Record<string, unknown>>) {
          stockByName.set(normText(st.nama_barang).toUpperCase(), st);
          if (st.id != null) stockById.set(String(st.id), st);
        }
      }
    } catch {
      // abaikan jika lookup nama gagal
    }

    const numRefs = uniqueRefs.filter((r) => /^\d+$/.test(r)).map((r) => Number(r));
    if (numRefs.length) {
      try {
        const { data: byId } = await supabase
          .from("stok")
          .select("*")
          .in("id", numRefs);
        if (Array.isArray(byId)) {
          for (const st of byId as Array<Record<string, unknown>>) {
            stockByName.set(normText(st.nama_barang).toUpperCase(), st);
            if (st.id != null) stockById.set(String(st.id), st);
          }
        }
      } catch {
        // abaikan jika lookup id gagal
      }
    }
  }

  let matchedAliasCount = 0;
  const rows = matched.map(({ it, alias }) => {
    const rawQty = Math.max(1, Math.round(Number(it.qty) || 1));
    if (!alias) {
      return {
        resi_log_id: resiLogId,
        raw_product_name: it.nama_produk,
        raw_variant: it.variasi || "",
        raw_qty: rawQty,
        stock_ref: null,
        stock_name_snapshot: null,
        qty_multiplier: 1,
        billed_qty: 0,
        unit_price: 0,
        unit_hpp_snapshot: 0,
        subtotal: 0,
        alias_id: null,
      };
    }

    matchedAliasCount += 1;
    const stockRef = normText(alias.stock_ref) || null;
    const stockRow = stockRef
      ? (stockByName.get(stockRef.toUpperCase()) || stockById.get(stockRef) || null)
      : null;
    const multNum = Number(alias.qty_multiplier);
    const qtyMultiplier = Number.isFinite(multNum) && multNum > 0 ? Math.round(multNum) : 1;
    const billedQty = stockRef ? rawQty * qtyMultiplier : 0;
    const priceNum = Number(alias.harga_tagih);
    const unitPrice = Number.isFinite(priceNum) && priceNum >= 0 ? priceNum : 0;
    const hppRaw = Number(stockRow?.hpp ?? stockRow?.harga_beli ?? stockRow?.harga_modal ?? 0);
    const unitHpp = Number.isFinite(hppRaw) && hppRaw >= 0 ? hppRaw : 0;
    const subtotal = billedQty * unitPrice;

    return {
      resi_log_id: resiLogId,
      raw_product_name: it.nama_produk,
      raw_variant: it.variasi || "",
      raw_qty: rawQty,
      stock_ref: stockRef,
      stock_name_snapshot: stockRow ? (normText(stockRow.nama_barang) || null) : null,
      qty_multiplier: qtyMultiplier,
      billed_qty: billedQty,
      unit_price: unitPrice,
      unit_hpp_snapshot: unitHpp,
      subtotal,
      alias_id: alias.id != null ? Number(alias.id) : null,
    };
  });

  return { rows, matchedAliasCount };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonRes({ ok: false, error: "Gunakan metode POST." }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const geminiApiKey = Deno.env.get("GEMINI_API_KEY");
    const rawGeminiModel = (Deno.env.get("GEMINI_MODEL") || "gemini-3.5-flash-lite").trim();
    const geminiModel = rawGeminiModel.replace(/^models\//i, "") || "gemini-3.5-flash-lite";
    const fallbackModels = (Deno.env.get("GEMINI_FALLBACK_MODELS") || "")
      .split(",")
      .map((m) => m.trim().replace(/^models\//i, ""))
      .filter((m) => m && m !== geminiModel);
    const geminiModels = [geminiModel, ...Array.from(new Set(fallbackModels))];

    if (!supabaseUrl || !serviceRoleKey) {
      return jsonRes({ ok: false, error: "SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY belum tersedia." }, 500);
    }

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) {
      return jsonRes({ ok: false, error: "Body JSON tidak valid." }, 400);
    }

    const mode = String(body.mode || "extract_and_save");
    const dryRun = Boolean(body.dryRun) || mode === "extract_only";
    const fileName = normText(body.fileName || "resi-upload.jpg").slice(0, 180);
    const mimeType = String(body.mimeType || "image/jpeg");
    const fileSize = Number.isFinite(Number(body.fileSize)) ? Math.round(Number(body.fileSize)) : null;
    const sha256 = String(body.sha256 || "").trim().toLowerCase();
    const qrHint = normCode(body.qrHint || "");
    const uploadedBy = normText(body.uploadedBy || "Kasir");
    const shopCode = normText(body.shopCode || "");
    const parseSource = normText(body.parseSource || (mode === "save_only" ? "pdf_text" : (mode === "extract_grid" ? "ai_grid" : "ai_single"))).slice(0, 32);

    const supabase = createClient(supabaseUrl, serviceRoleKey);

    const callWithFallback = async (callOpts: {
      imageBase64: string;
      mimeType: string;
      qrHint: string;
      promptOverride?: string;
      schemaOverride?: Record<string, unknown>;
      timeoutMs?: number;
    }): Promise<{ rawAi: Record<string, unknown>; model: string }> => {
      let lastAiErr: unknown = null;
      for (const candidateModel of geminiModels) {
        try {
          const rawAi = await callGeminiVision({
            apiKey: geminiApiKey || "",
            model: candidateModel,
            imageBase64: callOpts.imageBase64,
            mimeType: callOpts.mimeType,
            qrHint: callOpts.qrHint,
            promptOverride: callOpts.promptOverride,
            schemaOverride: callOpts.schemaOverride,
            timeoutMs: callOpts.timeoutMs,
          });
          console.log(`[upload-resi-batch] AI OK model=${candidateModel} mode=${mode}`);
          return { rawAi, model: candidateModel };
        } catch (aiErr) {
          lastAiErr = aiErr;
          const canFallback =
            aiErr instanceof GeminiRateLimitError ||
            aiErr instanceof GeminiTransientError;
          if (!canFallback || candidateModel === geminiModels[geminiModels.length - 1]) {
            throw aiErr;
          }
          console.warn(`[upload-resi-batch] Fallback dari ${candidateModel}:`, aiErr instanceof Error ? aiErr.message : String(aiErr));
        }
      }
      throw lastAiErr || new Error("AI Vision gagal merespons.");
    };

    const persistOneResi = async (opts: {
      parsed: ReturnType<typeof sanitizeParsed>;
      fileName: string;
      mimeType: string;
      fileSize: number | null;
      sha256: string;
      qrHint: string;
      checkSha: boolean;
      parseSource: string;
    }): Promise<{ statusCode: number; payload: Record<string, unknown> }> => {
      const dupResi = await findExistingResi(supabase, {
        sha256: opts.checkSha ? opts.sha256 : undefined,
        platform: opts.parsed.platform,
        noPesanan: opts.parsed.no_pesanan,
        noResi: opts.parsed.no_resi,
      });
      if (dupResi) {
        return {
          statusCode: 200,
          payload: {
            ok: true,
            status: dupResi.reason,
            message: dupResi.source === "transaksi"
              ? `Sudah terinput di transaksi ${String(dupResi.existing.transaksi_id || "-")} (${String(dupResi.existing.matched_code || dupResi.existing.no_resi || dupResi.existing.no_pesanan || "-")}, kategori: ${String(dupResi.existing.kategori || "TRANSAKSI")}).`
              : `Resi sudah ada di database (status: ${dupResi.existing.status}).`,
            existing: dupResi.existing,
            parsed: opts.parsed,
            parse_source: opts.parseSource,
          },
        };
      }

      const partnerAccountId = await matchPartnerAccountId(supabase, opts.parsed.platform, opts.parsed.pengirim_nama);

      if (dryRun) {
        return {
          statusCode: 200,
          payload: {
            ok: true,
            status: "PREVIEW",
            message: partnerAccountId
              ? "Berhasil dibaca & cocok akun partner (belum disimpan ke Pending)."
              : "Berhasil dibaca (belum disimpan ke Pending).",
            partner_account_id: partnerAccountId,
            parsed: opts.parsed,
            parse_source: opts.parseSource,
          },
        };
      }

      const rawPayload = {
        source: "kasir_batch_upload",
        parse_source: opts.parseSource,
        platform: opts.parsed.platform,
        no_pesanan: opts.parsed.no_pesanan,
        no_resi: opts.parsed.no_resi,
        ekspedisi: opts.parsed.ekspedisi,
        pengirim: opts.parsed.pengirim_nama,
        sender_name: opts.parsed.pengirim_nama,
        sender_phone: opts.parsed.pengirim_telp,
        penerima: opts.parsed.penerima_nama,
        buyer_name: opts.parsed.penerima_nama,
        buyer_phone: opts.parsed.penerima_telp,
        catatan: opts.parsed.catatan,
        items: opts.parsed.items,
        qr_hint: opts.qrHint || null,
        uploaded_by: uploadedBy,
        shop_code: shopCode || null,
        uploaded_at: new Date().toISOString(),
      };

      const insertRow: Record<string, unknown> = {
        platform: opts.parsed.platform,
        no_pesanan: opts.parsed.no_pesanan,
        no_resi: opts.parsed.no_resi,
        partner_account_id: partnerAccountId,
        transaksi_id: null,
        status: PENDING_STATUS,
        source_file: `upload_kasir:${opts.fileName}`,
        raw_payload: rawPayload,
        storage_mime_type: opts.mimeType,
        storage_file_name: opts.fileName,
        storage_file_size: opts.fileSize,
        storage_sha256: opts.sha256 || null,
      };

      const { data: inserted, error: insertErr } = await supabase
        .from("resi_import_log")
        .insert(insertRow)
        .select("id, platform, no_pesanan, no_resi, partner_account_id, status, created_at")
        .single();

      if (insertErr) {
        if (insertErr.code === "23505") {
          return {
            statusCode: 200,
            payload: {
              ok: true,
              status: "DUPLICATE_RESI",
              message: "Resi / No. Pesanan sudah ada di database.",
              parsed: opts.parsed,
              parse_source: opts.parseSource,
            },
          };
        }
        return {
          statusCode: 500,
          payload: {
            ok: false,
            error: `Gagal menyimpan ke resi_import_log: ${insertErr.message}`,
            details: insertErr.details || null,
            hint: insertErr.hint || null,
            parsed: opts.parsed,
            parse_source: opts.parseSource,
          },
        };
      }

      let insertedItemsCount = 0;
      let matchedAliasCount = 0;
      if (opts.parsed.items.length > 0 && inserted?.id != null) {
        const built = await buildResiItemRows(
          supabase,
          Number(inserted.id),
          opts.parsed.platform,
          partnerAccountId,
          opts.parsed.items,
        );
        if (built.rows.length > 0) {
          const { error: itemErr } = await supabase
            .from("resi_import_items")
            .insert(built.rows);
          if (itemErr) {
            await supabase.from("resi_import_log").delete().eq("id", inserted.id);
            return {
              statusCode: 500,
              payload: {
                ok: false,
                error: `Gagal menyimpan daftar produk ke resi_import_items: ${itemErr.message}`,
                details: itemErr.details || null,
                parsed: opts.parsed,
                parse_source: opts.parseSource,
              },
            };
          }
          insertedItemsCount = built.rows.length;
          matchedAliasCount = built.matchedAliasCount;
        }
      }

      const msgParts = [`${insertedItemsCount} produk`];
      if (matchedAliasCount > 0) msgParts.push(`${matchedAliasCount} cocok alias`);
      if (partnerAccountId === null && opts.parsed.pengirim_nama) msgParts.push("partner belum terdaftar");

      return {
        statusCode: 200,
        payload: {
          ok: true,
          status: "INSERTED",
          message: insertedItemsCount > 0
            ? `Masuk daftar Pending (${msgParts.join(", ")}).`
            : "Masuk daftar Pending (0 produk terbaca — cek manual).",
          record: inserted,
          partner_account_id: partnerAccountId,
          inserted_items_count: insertedItemsCount,
          matched_alias_count: matchedAliasCount,
          parsed: opts.parsed,
          parse_source: opts.parseSource,
        },
      };
    };

    // MODE GRID 2x2 (maksimal 4 resi dalam 1 request AI Vision)
    if (mode === "extract_text_only") {
      if (!geminiApiKey) {
        return jsonRes({ ok: false, error: "Secret GEMINI_API_KEY belum diset di Supabase Edge Functions." }, 500);
      }
      const rawText = String(body.rawText || "").trim();
      if (rawText.length < 40) {
        return jsonRes({ ok: false, error: "rawText terlalu pendek." }, 400);
      }
      const textOnlyPrompt = [
        "Anda adalah parser klasifikasi teks resi pengiriman e-commerce.",
        "Tugas Anda HANYA memetakan/memprediksi bagian teks mana yang merupakan platform, no_resi, no_pesanan, ekspedisi, pengirim_nama, penerima_nama, dan items (nama_produk, variasi, sku, qty).",
        "ATURAN KETAT: Salin nilai PERSIS karakter demi karakter (VERBATIM) dari TEKS MENTAH di bawah. DILARANG mengubah ejaan, memperbaiki typo, menerjemahkan, meringkas, atau mengarang teks yang tidak ada di dalam TEKS MENTAH.",
        "Jika sebuah field tidak ada di teks mentah, isi string kosong \"\".",
        "",
        "TEKS MENTAH PDF:",
        rawText.slice(0, 12000),
      ].join("\n");

      let lastErr: unknown = null;
      for (const candidateModel of geminiModels) {
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${candidateModel}:generateContent?key=${encodeURIComponent(geminiApiKey)}`;
          const resp = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [{ text: textOnlyPrompt }] }],
              generationConfig: {
                temperature: 0,
                responseMimeType: "application/json",
                responseSchema: RESI_SCHEMA,
              },
            }),
          });
          const data = await resp.json().catch(() => null);
          if (!resp.ok) {
            throw new GeminiTransientError(data?.error?.message || `Gemini HTTP ${resp.status}`, resp.status, candidateModel);
          }
          const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
          const rawAi = JSON.parse(txt);
          const parsed = sanitizeParsed(rawAi, "", String(body.sha256 || ""));
          return jsonRes({ ok: true, mode: "extract_text_only", model: candidateModel, parsed });
        } catch (err) {
          lastErr = err;
          if (candidateModel === geminiModels[geminiModels.length - 1]) break;
        }
      }
      return jsonRes({ ok: false, error: lastErr instanceof Error ? lastErr.message : String(lastErr) }, 502);
    }

    if (mode === "extract_grid") {
      const imageBase64 = String(body.imageBase64 || "").replace(/^data:[^;]+;base64,/, "").trim();
      if (!imageBase64) return jsonRes({ ok: false, error: "imageBase64 grid wajib diisi." }, 400);
      if (imageBase64.length > 8_500_000) {
        return jsonRes({ ok: false, error: "Ukuran gambar grid terlalu besar (> ~6 MB)." }, 400);
      }
      if (!geminiApiKey) {
        return jsonRes({ ok: false, error: "Secret GEMINI_API_KEY belum diset di Supabase Edge Functions." }, 500);
      }
      const rawSlots = Array.isArray(body.slots) ? body.slots.slice(0, 4) : [];
      if (!rawSlots.length) {
        return jsonRes({ ok: false, error: "Daftar slots grid kosong." }, 400);
      }

      const normSlots = rawSlots.map((s, idx) => {
        const obj = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
        return {
          slot: Math.max(1, Math.min(4, Math.round(Number(obj.slot || idx + 1)))),
          fileName: normText(obj.fileName || `grid-slot-${idx + 1}.jpg`).slice(0, 180),
          fileSize: Number.isFinite(Number(obj.fileSize)) ? Math.round(Number(obj.fileSize)) : null,
          sha256: String(obj.sha256 || "").trim().toLowerCase(),
          qrHint: normCode(obj.qrHint || ""),
        };
      });

      const dupMap = new Map<number, { reason: string; source: "resi_import_log" | "transaksi"; existing: Record<string, unknown> }>();
      for (const s of normSlots) {
        const hintCode = isRealTrackingCode(s.qrHint);
        if (s.sha256 || hintCode) {
          const dupFile = await findExistingResi(supabase, {
            sha256: s.sha256 || undefined,
            noResi: hintCode || undefined,
            noPesanan: hintCode || undefined,
          });
          if (dupFile) dupMap.set(s.slot, dupFile);
        }
      }

      const activeSlots = normSlots.filter((s) => !dupMap.has(s.slot));
      if (!activeSlots.length) {
        const dupResults = normSlots.map((s) => {
          const d = dupMap.get(s.slot)!;
          return {
            slot: s.slot,
            ok: true,
            status: d.reason,
            message: d.source === "transaksi"
              ? `Sudah terinput di transaksi ${String(d.existing.transaksi_id || "-")} (${String(d.existing.matched_code || d.existing.no_resi || d.existing.no_pesanan || "-")}).`
              : `Foto/halaman yang sama sudah ada (${d.existing.no_resi || d.existing.no_pesanan}, status: ${d.existing.status}).`,
            existing: d.existing,
            parse_source: "ai_grid",
          };
        });
        return jsonRes({ ok: true, mode: "extract_grid", skipped_ai: true, results: dupResults });
      }

      const slotHints = normSlots.map((s) => {
        if (dupMap.has(s.slot)) return `- [SLOT ${s.slot}]: abaikan (file duplikat).`;
        return s.qrHint
          ? `- [SLOT ${s.slot}]: hint QR/Barcode = "${s.qrHint}" (cocokkan HANYA untuk kotak berlabel [SLOT ${s.slot}]).`
          : `- [SLOT ${s.slot}]: tidak ada hint QR/Barcode; baca seluruh teks dari kotak berlabel [SLOT ${s.slot}].`;
      });

      const gridPrompt = [
        "Anda adalah pembaca label resi pengiriman e-commerce Indonesia (Shopee/SPX, TikTok Shop, Tokopedia, Lazada, J&T, JNE, SiCepat, AnterAja, ID Express).",
        "Gambar ini berisi BEBERAPA label resi berbeda yang disusun dalam kotak terpisah dengan label header [SLOT 1], [SLOT 2], dst.",
        "Ekstrak MASING-MASING label ke array JSON `results` sesuai schema. JANGAN mencampur data antar slot!",
        "Daftar slot & hint QR:",
        ...slotHints,
        "Aturan per slot:",
        "1. slot: integer nomor kotak sesuai label [SLOT X] pada gambar.",
        "2. platform: pilih SHOPEE, TIKTOK, TOKOPEDIA, LAZADA, atau OTHER.",
        "3. no_pesanan: nomor pesanan marketplace tanpa spasi. Kosongkan jika tidak tertulis.",
        "4. no_resi: nomor resi/tracking/AWB tanpa spasi.",
        "5. pengirim_nama: nama pengirim / nama toko pengirim.",
        "6. items: baca SEMUA baris daftar produk pada kotak slot itu saja, isi variasi & sku jika ada, qty integer >= 1.",
        "7. Jika sebuah kotak tidak terbaca atau kosong, jangan mengarang.",
      ].join("\n");

      const aiRes = await callWithFallback({
        imageBase64,
        mimeType,
        qrHint: "",
        promptOverride: gridPrompt,
        schemaOverride: GRID_RESI_SCHEMA,
        timeoutMs: 35_000,
      });

      const aiArr = Array.isArray(aiRes.rawAi?.results) ? aiRes.rawAi.results : [];
      const validSet = new Set(activeSlots.map((s) => s.slot));
      const slotMap = new Map<number, Record<string, unknown>>();
      for (const entry of aiArr) {
        if (entry && typeof entry === "object") {
          const rec = entry as Record<string, unknown>;
          const sl = Math.round(Number(rec.slot || 0));
          if (validSet.has(sl) && !slotMap.has(sl)) slotMap.set(sl, rec);
        }
      }

      const results: Array<Record<string, unknown>> = [];
      for (const s of normSlots) {
        if (dupMap.has(s.slot)) {
          const d = dupMap.get(s.slot)!;
          results.push({
            slot: s.slot,
            ok: true,
            status: d.reason,
            message: d.source === "transaksi"
              ? `Sudah terinput di transaksi ${String(d.existing.transaksi_id || "-")} (${String(d.existing.matched_code || d.existing.no_resi || d.existing.no_pesanan || "-")}).`
              : `Foto/halaman yang sama sudah ada (${d.existing.no_resi || d.existing.no_pesanan}, status: ${d.existing.status}).`,
            existing: d.existing,
            parse_source: "ai_grid",
          });
          continue;
        }
        const rawSlot = slotMap.get(s.slot);
        if (!rawSlot) {
          results.push({
            slot: s.slot,
            ok: false,
            status: "MISSING_SLOT",
            message: "Slot tidak ditemukan pada respons grid — akan dicoba ulang 1x1.",
          });
          continue;
        }
        const rawNoResi = normCode(rawSlot.no_resi);
        const rawNoPesanan = normCode(rawSlot.no_pesanan);
        const rawItemsLen = Array.isArray(rawSlot.items) ? rawSlot.items.length : 0;
        if (!rawNoResi && !rawNoPesanan && !s.qrHint && rawItemsLen === 0) {
          results.push({
            slot: s.slot,
            ok: false,
            status: "MISSING_SLOT",
            message: "Data slot kosong pada respons grid — akan dicoba ulang 1x1.",
          });
          continue;
        }
        const slotParsed = sanitizeParsed(rawSlot, s.qrHint, s.sha256);
        const saved = await persistOneResi({
          parsed: slotParsed,
          fileName: s.fileName,
          mimeType: "image/jpeg",
          fileSize: s.fileSize,
          sha256: s.sha256,
          qrHint: s.qrHint,
          checkSha: false,
          parseSource: "ai_grid",
        });
        results.push({ slot: s.slot, ...saved.payload });
      }

      return jsonRes({
        ok: true,
        mode: "extract_grid",
        model: aiRes.model,
        results,
      });
    }

    let parsed: ReturnType<typeof sanitizeParsed>;

    if (mode === "save_only") {
      if (!body.parsed || typeof body.parsed !== "object") {
        return jsonRes({ ok: false, error: "Data preview resi kosong." }, 400);
      }
      parsed = sanitizeParsed(body.parsed as Record<string, unknown>, qrHint, sha256);
    } else {
      const imageBase64 = String(body.imageBase64 || "").replace(/^data:[^;]+;base64,/, "").trim();
      if (!imageBase64) {
        return jsonRes({ ok: false, error: "imageBase64 wajib diisi." }, 400);
      }
      if (imageBase64.length > 8_500_000) {
        return jsonRes({ ok: false, error: "Ukuran foto setelah kompresi terlalu besar (> ~6 MB)." }, 400);
      }
      if (!geminiApiKey) {
        return jsonRes(
          { ok: false, error: "Secret GEMINI_API_KEY belum diset di Supabase Edge Functions." },
          500,
        );
      }

      const singleHintCode = isRealTrackingCode(qrHint);
      if (sha256 || singleHintCode) {
        const dupFile = await findExistingResi(supabase, {
          sha256: sha256 || undefined,
          noResi: singleHintCode || undefined,
          noPesanan: singleHintCode || undefined,
        });
        if (dupFile) {
          return jsonRes({
            ok: true,
            status: dupFile.reason,
            message: dupFile.source === "transaksi"
              ? `Sudah terinput di transaksi ${String(dupFile.existing.transaksi_id || "-")} (${String(dupFile.existing.matched_code || dupFile.existing.no_resi || dupFile.existing.no_pesanan || "-")}).`
              : `Foto/halaman yang sama sudah ada (${dupFile.existing.no_resi || dupFile.existing.no_pesanan}, status: ${dupFile.existing.status}).`,
            existing: dupFile.existing,
          });
        }
      }

      const aiRes = await callWithFallback({ imageBase64, mimeType, qrHint, timeoutMs: 25_000 });
      parsed = sanitizeParsed(aiRes.rawAi, qrHint, sha256);
    }

    const saved = await persistOneResi({
      parsed,
      fileName,
      mimeType,
      fileSize,
      sha256,
      qrHint,
      checkSha: mode === "save_only",
      parseSource,
    });
    return jsonRes(saved.payload, saved.statusCode);
  } catch (err) {
    if (err instanceof GeminiRateLimitError) {
      const mTag = err.model ? ` [model: ${err.model}]` : "";
      return jsonRes(
        {
          ok: false,
          code: err.isDailyQuota ? "DAILY_QUOTA" : "RATE_LIMIT",
          model: err.model || "",
          retry_after_sec: err.retryAfterSec,
          error: `${err.message}${mTag}`,
        },
        429,
      );
    }
    if (err instanceof GeminiTransientError) {
      const mTag = err.model ? ` [model: ${err.model}]` : "";
      return jsonRes(
        {
          ok: false,
          code: err.status === 504 ? "TIMEOUT" : "TRANSIENT",
          model: err.model || "",
          error: `${err.message}${mTag}`,
        },
        err.status || 503,
      );
    }
    const msg = err instanceof Error ? err.message : String(err);
    return jsonRes({ ok: false, error: msg }, 500);
  }
});
// ignoreCancelledResi: patched 20261224-141912
