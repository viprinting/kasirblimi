// supabase/functions/smart-search-ai/index.ts
const VALID_SHIPPING = ["instant_sameday", "reguler_hemat_kargo", "offline"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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

function jsonResp(body: unknown, status: number, corsHeaders: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResp({ error: "Method not allowed" }, 405, corsHeaders);

  const apiKey = Deno.env.get("GEMINI_API_KEY");
  const model = Deno.env.get("GEMINI_MODEL") || "gemini-2.5-flash";
  if (!apiKey) return jsonResp({ error: "GEMINI_API_KEY belum dikonfigurasi" }, 500, corsHeaders);

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return jsonResp({ error: "Body JSON tidak valid" }, 400, corsHeaders);
  }

  const query = String(payload.query ?? "").trim().slice(0, 160);
  if (query.length < 2) return jsonResp({ error: "Query terlalu pendek" }, 400, corsHeaders);

  const todayWita = String(payload.today_wita ?? new Date().toISOString().slice(0, 10)).slice(0, 10);
  const subjects = Array.isArray(payload.subjects) ? payload.subjects.map(String).slice(0, 60) : [];
  const products = Array.isArray(payload.products) ? payload.products.map(String).slice(0, 60) : [];
  const categories = Array.isArray(payload.categories) ? payload.categories.map(String).slice(0, 20) : [];
  const methods = Array.isArray(payload.methods) ? payload.methods.map(String).slice(0, 20) : [];

  const prompt = [
    "Anda adalah mesin penerjemah kueri pencarian aplikasi kasir toko (Bahasa Indonesia).",
    "Tugas: perbaiki salah ketik dan terjemahkan maksud pengguna menjadi parameter filter SQL yang terstruktur.",
    "Jangan mengarang data transaksi. Hanya pilih kategori/metode/shipping dari daftar valid di bawah.",
    `Tanggal hari ini (WITA): ${todayWita}`,
    `Kategori valid: ${JSON.stringify(categories)}`,
    `Metode valid: ${JSON.stringify(methods)}`,
    `Shipping valid: ${JSON.stringify(VALID_SHIPPING)}`,
    `Kandidat pelanggan/subjek: ${JSON.stringify(subjects)}`,
    `Kandidat produk: ${JSON.stringify(products)}`,
    `Kueri pengguna: ${JSON.stringify(query)}`,
    "",
    "Kembalikan HANYA JSON valid dengan struktur:",
    JSON.stringify({
      corrected_query: "string|null",
      expanded_keywords: ["maks 3 kata kunci singkat"],
      suggested_filters: {
        kategori: "salah satu kategori valid atau null",
        metode: "salah satu metode valid atau null",
        shipping: "salah satu shipping valid atau null",
        date_start: "YYYY-MM-DD atau null",
        date_end: "YYYY-MM-DD atau null",
        show_deleted: false,
      },
      reason_id: "1 kalimat penjelasan singkat bahasa Indonesia",
      confidence: 0.0,
    }),
  ].join("\n");

  const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  try {
    const res = await fetch(geminiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 320,
          responseMimeType: "application/json",
        },
      }),
    });

    if (!res.ok) {
      return jsonResp({ error: "Gemini API gagal merespons", status: res.status }, 502, corsHeaders);
    }

    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}";
    const parsed = JSON.parse(rawText);
    const sf = parsed?.suggested_filters ?? {};

    const safeKategori = categories.find((c) => c.toLowerCase() === String(sf.kategori ?? "").toLowerCase()) ?? null;
    const safeMetode = methods.find((m) => m.toLowerCase() === String(sf.metode ?? "").toLowerCase()) ?? null;
    const safeShipping = VALID_SHIPPING.find((s) => s === sf.shipping) ?? null;
    const safeStart = DATE_RE.test(String(sf.date_start ?? "")) ? String(sf.date_start) : null;
    const safeEnd = DATE_RE.test(String(sf.date_end ?? "")) ? String(sf.date_end) : null;

    const cleanKeywords = Array.isArray(parsed?.expanded_keywords)
      ? parsed.expanded_keywords.map((k: unknown) => String(k).trim().slice(0, 50)).filter(Boolean).slice(0, 3)
      : [];

    return jsonResp({
      success: true,
      corrected_query: parsed?.corrected_query ? String(parsed.corrected_query).trim().slice(0, 80) : null,
      expanded_keywords: cleanKeywords,
      suggested_filters: {
        kategori: safeKategori,
        metode: safeMetode,
        shipping: safeShipping,
        date_start: safeStart,
        date_end: safeEnd,
        show_deleted: Boolean(sf.show_deleted),
      },
      reason_id: String(parsed?.reason_id ?? "").slice(0, 220),
      confidence: Math.min(1, Math.max(0, Number(parsed?.confidence ?? 0) || 0)),
    }, 200, corsHeaders);
  } catch (err) {
    return jsonResp({ error: "Gagal memproses hasil AI", detail: String(err) }, 500, corsHeaders);
  }
});
