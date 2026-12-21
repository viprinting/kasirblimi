import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const VALID_PLATFORMS = new Set(["SHOPEE", "TIKTOK", "TOKOPEDIA", "LAZADA", "OTHER"]);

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
  required: ["platform", "no_pesanan", "no_resi", "pengirim_nama", "items"],
};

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
    .filter(Boolean) as Array<{
    nama_produk: string;
    name: string;
    variasi: string;
    variant: string;
    sku: string;
    qty: number;
    quantity: number;
  }>;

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

async function callGeminiVision(params: {
  apiKey: string;
  model: string;
  imageBase64: string;
  mimeType: string;
  qrHint: string;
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
    "3. no_resi: ambil nomor resi/tracking/AWB tanpa spasi.",
    "4. pengirim_nama: ambil nama pengirim / nama toko pengirim.",
    "5. items: baca SEMUA baris daftar produk pada resi, gabungkan nama produk yang terpotong ke baris berikutnya, isi variasi & sku jika ada, dan qty sebagai integer >= 1.",
    "6. Jika teks tidak terbaca atau buram, isi string kosong daripada mengarang.",
  ].join("\n");

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent`;
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": params.apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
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
        responseSchema: RESI_SCHEMA,
      },
    }),
  });

  const payload = await resp.json().catch(() => null);
  if (!resp.ok) {
    const msg = payload?.error?.message || `Gemini API HTTP ${resp.status}`;
    throw new Error(msg);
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

async function findExistingResi(
  supabase: ReturnType<typeof createClient>,
  opts: { sha256?: string; platform?: string; noPesanan?: string; noResi?: string | null },
) {
  if (opts.sha256) {
    const { data } = await supabase
      .from("resi_import_log")
      .select("id, platform, no_pesanan, no_resi, status, transaksi_id, created_at")
      .eq("storage_sha256", opts.sha256)
      .limit(1)
      .maybeSingle();
    if (data) return { reason: "DUPLICATE_FILE", existing: data };
  }

  if (opts.noResi) {
    const { data } = await supabase
      .from("resi_import_log")
      .select("id, platform, no_pesanan, no_resi, status, transaksi_id, created_at")
      .eq("no_resi", opts.noResi)
      .limit(1)
      .maybeSingle();
    if (data) return { reason: "DUPLICATE_RESI", existing: data };
  }

  if (opts.platform && opts.noPesanan) {
    const { data } = await supabase
      .from("resi_import_log")
      .select("id, platform, no_pesanan, no_resi, status, transaksi_id, created_at")
      .eq("platform", opts.platform)
      .eq("no_pesanan", opts.noPesanan)
      .limit(1)
      .maybeSingle();
    if (data) return { reason: "DUPLICATE_RESI", existing: data };
  }

  return null;
}

async function matchPartnerAccountId(
  supabase: ReturnType<typeof createClient>,
  senderName: string,
): Promise<number | null> {
  const target = senderName.trim().toLowerCase();
  if (target.length < 3) return null;

  try {
    const { data, error } = await supabase
      .from("partner_ecommerce_accounts")
      .select("*")
      .limit(200);
    if (error || !Array.isArray(data) || !data.length) return null;

    const getLabels = (row: Record<string, unknown>) =>
      [row.nama_akun, row.account_name, row.shop_name, row.nama_toko, row.sender_name, row.name, row.label]
        .map((v) => String(v ?? "").trim().toLowerCase())
        .filter((v) => v.length >= 3);

    const exact = data.filter((row) =>
      getLabels(row as Record<string, unknown>).some((lbl) => lbl === target)
    );
    if (exact.length === 1 && exact[0]?.id != null) return Number(exact[0].id) || null;

    const partial = data.filter((row) =>
      getLabels(row as Record<string, unknown>).some((lbl) => target.includes(lbl) || lbl.includes(target))
    );
    if (partial.length === 1 && partial[0]?.id != null) return Number(partial[0].id) || null;
  } catch {
    // Opsional: abaikan jika tabel partner_ecommerce_accounts belum ada / berbeda skema
  }
  return null;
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
    const geminiModel = Deno.env.get("GEMINI_MODEL") || "gemini-2.5-flash";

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

    const supabase = createClient(supabaseUrl, serviceRoleKey);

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

      // Cek duplikat file sebelum memanggil AI Vision agar hemat token
      if (sha256) {
        const dupFile = await findExistingResi(supabase, { sha256 });
        if (dupFile) {
          return jsonRes({
            ok: true,
            status: dupFile.reason,
            message: `Foto yang sama sudah ada (${dupFile.existing.no_resi || dupFile.existing.no_pesanan}, status: ${dupFile.existing.status}).`,
            existing: dupFile.existing,
          });
        }
      }

      const rawAi = await callGeminiVision({
        apiKey: geminiApiKey,
        model: geminiModel,
        imageBase64,
        mimeType,
        qrHint,
      });
      parsed = sanitizeParsed(rawAi, qrHint, sha256);
    }

    // Cek duplikat nomor resi / nomor pesanan
    const dupResi = await findExistingResi(supabase, {
      platform: parsed.platform,
      noPesanan: parsed.no_pesanan,
      noResi: parsed.no_resi,
    });
    if (dupResi) {
      return jsonRes({
        ok: true,
        status: dupResi.reason,
        message: `Resi sudah ada di database (status: ${dupResi.existing.status}).`,
        existing: dupResi.existing,
        parsed,
      });
    }

    const partnerAccountId = await matchPartnerAccountId(supabase, parsed.pengirim_nama);

    if (dryRun) {
      return jsonRes({
        ok: true,
        status: "PREVIEW",
        message: "Berhasil dibaca (belum disimpan ke Pending).",
        partner_account_id: partnerAccountId,
        parsed,
      });
    }

    const rawPayload = {
      source: "kasir_batch_upload",
      platform: parsed.platform,
      no_pesanan: parsed.no_pesanan,
      no_resi: parsed.no_resi,
      ekspedisi: parsed.ekspedisi,
      pengirim: parsed.pengirim_nama,
      sender_name: parsed.pengirim_nama,
      sender_phone: parsed.pengirim_telp,
      penerima: parsed.penerima_nama,
      buyer_name: parsed.penerima_nama,
      buyer_phone: parsed.penerima_telp,
      catatan: parsed.catatan,
      items: parsed.items,
      qr_hint: qrHint || null,
      uploaded_by: uploadedBy,
      shop_code: shopCode || null,
      uploaded_at: new Date().toISOString(),
    };

    const insertRow: Record<string, unknown> = {
      platform: parsed.platform,
      no_pesanan: parsed.no_pesanan,
      no_resi: parsed.no_resi,
      partner_account_id: partnerAccountId,
      transaksi_id: null,
      status: "PENDING",
      source_file: `upload_kasir:${fileName}`,
      raw_payload: rawPayload,
      storage_mime_type: mimeType,
      storage_file_name: fileName,
      storage_file_size: fileSize,
      storage_sha256: sha256 || null,
    };

    const { data: inserted, error: insertErr } = await supabase
      .from("resi_import_log")
      .insert(insertRow)
      .select("id, platform, no_pesanan, no_resi, partner_account_id, status, created_at")
      .single();

    if (insertErr) {
      return jsonRes(
        {
          ok: false,
          error: `Gagal menyimpan ke resi_import_log: ${insertErr.message}`,
          details: insertErr.details || null,
          hint: insertErr.hint || null,
          parsed,
        },
        500,
      );
    }

    return jsonRes({
      ok: true,
      status: "INSERTED",
      message: "Masuk ke daftar resi pending.",
      record: inserted,
      parsed,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return jsonRes({ ok: false, error: msg }, 500);
  }
});