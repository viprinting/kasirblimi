// supabase/functions/smart-search-ai/index.ts
const VALID_SHIPPING = ["instant_sameday", "reguler_hemat_kargo", "offline"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const RESI_PREFIX_RE = /^(spxid|nlid|jnt|jp|jn|tk|lx|id)\d{6,}/i;
const TOTAL_TIMEOUT_MS = 10_000;
const CATALOG_TTL_MS = 10 * 60 * 1000;

let _catalogCache: { products: string[]; keywords: string[]; fetchedAt: number } | null = null;

function isOriginAllowed(origin: string): boolean {
  if (!origin) return true;
  const normalized = origin.trim().toLowerCase().replace(/\/+$/, "");
  const extra = (Deno.env.get("AI_HELP_ALLOWED_ORIGINS") || "")
    .split(",")
    .map((s) => s.trim().toLowerCase().replace(/\/+$/, ""))
    .filter(Boolean);
  return (
    normalized === "https://kasirblimi2.vercel.app" ||
    /^https:\/\/kasirblimi[a-z0-9-]*\.vercel\.app$/i.test(normalized) ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized) ||
    extra.includes(normalized)
  );
}

function getCorsHeaders(origin: string, allowed: boolean): Record<string, string> {
  const normalized = origin.trim().toLowerCase().replace(/\/+$/, "");
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
  if (allowed && normalized) {
    headers["Access-Control-Allow-Origin"] = normalized;
  }
  return headers;
}

function jsonResp(body: unknown, status: number, corsHeaders: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

function getModelChain(): string[] {
  const primary = (Deno.env.get("GEMINI_MODEL") || "gemini-3.1-flash-lite").trim();
  const fallbacks = (Deno.env.get("GEMINI_FALLBACK_MODELS") || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return Array.from(new Set([primary, ...fallbacks].filter(Boolean)));
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort("timeout"), Math.max(1000, timeoutMs));
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function loadCatalogTerms(): Promise<{ products: string[]; keywords: string[] }> {
  const now = Date.now();
  if (_catalogCache && now - _catalogCache.fetchedAt < CATALOG_TTL_MS) {
    return { products: _catalogCache.products, keywords: _catalogCache.keywords };
  }
  const supaUrl = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SERVICE_ROLE_KEY") || "";
  if (!supaUrl || !serviceKey) return { products: [], keywords: [] };
  try {
    const res = await fetchWithTimeout(
      `${supaUrl}/rest/v1/rpc/get_smart_search_catalog_terms`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": serviceKey,
          "Authorization": `Bearer ${serviceKey}`,
        },
        body: JSON.stringify({ p_limit: 400 }),
      },
      3000,
    );
    if (!res.ok) return { products: [], keywords: [] };
    const data = await res.json();
    const products = Array.isArray(data?.products) ? data.products.map(String).slice(0, 400) : [];
    const keywords = Array.isArray(data?.keywords) ? data.keywords.map(String).slice(0, 300) : [];
    _catalogCache = { products, keywords, fetchedAt: now };
    return { products, keywords };
  } catch {
    return { products: [], keywords: [] };
  }
}

async function handleSaveCache(payload: Record<string, unknown>, corsHeaders: Record<string, string>): Promise<Response> {
  const supaUrl = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SERVICE_ROLE_KEY") || "";
  if (!supaUrl || !serviceKey) {
    return jsonResp({ success: false, saved: false, error: "SUPABASE_SERVICE_ROLE_KEY tidak tersedia" }, 500, corsHeaders);
  }

  const alias = String(payload.alias_term ?? "").toLowerCase().trim().replace(/\s+/g, " ");
  if (
    alias.length < 3 ||
    alias.length > 60 ||
    /^\d+$/.test(alias) ||
    RESI_PREFIX_RE.test(alias.replace(/\s+/g, "")) ||
    /[<>\r\n]/.test(alias)
  ) {
    return jsonResp({ success: false, saved: false, reason: "invalid_alias" }, 400, corsHeaders);
  }

  const rawTerms = Array.isArray(payload.canonical_terms) ? payload.canonical_terms : [];
  const terms = Array.from(
    new Set(
      rawTerms
        .map((t) => String(t ?? "").toLowerCase().trim().replace(/\s+/g, " "))
        .filter((t) => t.length >= 2 && t.length <= 40 && t !== alias && !/[<>\r\n]/.test(t)),
    ),
  ).slice(0, 12);

  if (terms.length === 0 && payload.empty_confirmed !== true) {
    return jsonResp({ success: false, saved: false, reason: "empty_not_confirmed" }, 400, corsHeaders);
  }

  const note = String(payload.note ?? "Auto-cache Smart Search AI").trim().slice(0, 160);
  const ttl = Math.min(30, Math.max(1, Number(payload.empty_ttl_days) || 7));

  try {
    const res = await fetchWithTimeout(
      `${supaUrl}/rest/v1/rpc/save_smart_search_ai_cache`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": serviceKey,
          "Authorization": `Bearer ${serviceKey}`,
        },
        body: JSON.stringify({
          p_alias_term: alias,
          p_canonical_terms: terms,
          p_note: note,
          p_empty_ttl_days: ttl,
        }),
      },
      4000,
    );
    if (!res.ok) {
      return jsonResp({ success: false, saved: false, error: `RPC HTTP ${res.status}` }, 502, corsHeaders);
    }
    const rpcData = await res.json();
    return jsonResp({ success: true, ...(typeof rpcData === "object" && rpcData ? rpcData : {}) }, 200, corsHeaders);
  } catch (err) {
    return jsonResp({ success: false, saved: false, error: String(err) }, 504, corsHeaders);
  }
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin") || "";
  const allowed = isOriginAllowed(origin);
  const corsHeaders = getCorsHeaders(origin, allowed);

  if (!allowed) {
    return jsonResp({ success: false, error: "Origin tidak diizinkan" }, 403, corsHeaders);
  }
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResp({ success: false, error: "Method not allowed" }, 405, corsHeaders);

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return jsonResp({ success: false, error: "Body JSON tidak valid" }, 400, corsHeaders);
  }

  if (String(payload.action ?? "search").toLowerCase() === "save_cache") {
    return await handleSaveCache(payload, corsHeaders);
  }

  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) return jsonResp({ success: false, error: "GEMINI_API_KEY belum dikonfigurasi" }, 500, corsHeaders);

  const query = String(payload.query ?? "").trim().slice(0, 160);
  if (query.length < 2) return jsonResp({ success: false, error: "Query terlalu pendek" }, 400, corsHeaders);

  const todayWita = String(payload.today_wita ?? new Date().toISOString().slice(0, 10)).slice(0, 10);
  const subjects = Array.isArray(payload.subjects) ? payload.subjects.map(String).slice(0, 80) : [];
  const payloadProducts = Array.isArray(payload.products) ? payload.products.map(String).slice(0, 150) : [];
  const categories = Array.isArray(payload.categories) ? payload.categories.map(String).slice(0, 30) : [];
  const methods = Array.isArray(payload.methods) ? payload.methods.map(String).slice(0, 30) : [];

  const catalog = await loadCatalogTerms();
  const mergedProducts = Array.from(new Set([...payloadProducts, ...catalog.products])).slice(0, 260);
  const mergedKeywords = catalog.keywords.slice(0, 200);

  const prompt = [
    "Anda adalah mesin penerjemah kueri pencarian aplikasi kasir toko (Bahasa Indonesia).",
    "Tugas: perbaiki salah ketik murni atau terjemahkan sinonim makna yang sama ke kata kunci produk relevan di katalog toko atau parameter filter SQL terstruktur. Jangan memaksakan kecocokan bila produk memang tidak ada.",
    "Jangan mengarang data transaksi. Hanya pilih kategori/metode/shipping dari daftar valid di bawah.",
    // KASIR_SMART_AI_PROMPT_STRICT_V1
    "ATURAN KETAT MAKNA: DILARANG mengganti kata benda bahasa Indonesia yang valid dengan kata benda lain yang BERBEDA MAKNA hanya karena mirip ejaan atau ada di katalog (contoh: 'pancing' BUKAN 'panci' atau 'packing', 'kursi' BUKAN 'kunci', 'kopi' BUKAN 'topi', 'sabun' BUKAN 'sambung').",
    "Hanya isi corrected_query jika benar-benar salah ketik/ejaan dari barang YANG SAMA maknanya atau sinonim makna asli di Indonesia (mis. 'buble'->'bubble', 'soltip'->'isolasi', 'tempat minum'->'tumbler').",
    "Jika kueri jelas merujuk ke barang/kategori yang TIDAK tersedia atau tidak relevan dengan katalog, kembalikan corrected_query: null, expanded_keywords: [], suggested_filters dengan semua field null/false (JANGAN mengisi kategori default seperti 'Penjualan'), dan confidence: 0.",
    "Untuk expanded_keywords, kembalikan hingga 6 kata/frasa singkat produk terkait yang cocok dengan katalog tanpa mengulang persis kueri pengguna.",
    `Tanggal hari ini (WITA): ${todayWita}`,
    `Kategori valid: ${JSON.stringify(categories)}`,
    `Metode valid: ${JSON.stringify(methods)}`,
    `Shipping valid: ${JSON.stringify(VALID_SHIPPING)}`,
    `Kata kunci katalog: ${JSON.stringify(mergedKeywords)}`,
    `Kandidat pelanggan/subjek: ${JSON.stringify(subjects)}`,
    `Kandidat produk: ${JSON.stringify(mergedProducts)}`,
    `Kueri pengguna: ${JSON.stringify(query)}`,
    "",
    "Kembalikan HANYA JSON valid dengan struktur:",
    JSON.stringify({
      corrected_query: "string|null",
      expanded_keywords: ["maks 6 kata kunci singkat"],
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

  const models = getModelChain();
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  let lastErr = "";

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const remaining = deadline - Date.now();
    if (remaining < 1500) {
      return jsonResp({ success: false, error: "Timeout memanggil model AI (10s)" }, 504, corsHeaders);
    }
    const attemptTimeout = i < models.length - 1 ? Math.min(remaining, 6000) : remaining;
    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    try {
      const res = await fetchWithTimeout(
        geminiUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 380,
              responseMimeType: "application/json",
            },
          }),
        },
        attemptTimeout,
      );

      if (!res.ok) {
        lastErr = `${model}: HTTP ${res.status}`;
        continue;
      }

      const data = await res.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}";
      const parsed = JSON.parse(rawText);
      const sf = parsed?.suggested_filters ?? {};

      const qLow = query.toLowerCase().replace(/\s+/g, " ");
      const rawCorrected = parsed?.corrected_query ? String(parsed.corrected_query).trim().slice(0, 80) : "";
      const safeCorrected = rawCorrected && rawCorrected.toLowerCase().replace(/\s+/g, " ") !== qLow
        ? rawCorrected
        : null;

      const exclude = new Set([qLow]);
      if (safeCorrected) exclude.add(safeCorrected.toLowerCase().replace(/\s+/g, " "));

      const cleanKeywords: string[] = [];
      const seenKw = new Set<string>();
      if (Array.isArray(parsed?.expanded_keywords)) {
        for (const item of parsed.expanded_keywords) {
          const kw = String(item ?? "").trim().slice(0, 40);
          const low = kw.toLowerCase().replace(/\s+/g, " ");
          if (kw.length < 2 || exclude.has(low) || seenKw.has(low)) continue;
          seenKw.add(low);
          cleanKeywords.push(kw);
          if (cleanKeywords.length >= 6) break;
        }
      }

      const safeKategori = categories.find((c) => c.toLowerCase() === String(sf.kategori ?? "").toLowerCase()) ?? null;
      const safeMetode = methods.find((m) => m.toLowerCase() === String(sf.metode ?? "").toLowerCase()) ?? null;
      const safeShipping = VALID_SHIPPING.find((s) => s === sf.shipping) ?? null;
      const safeStart = DATE_RE.test(String(sf.date_start ?? "")) ? String(sf.date_start) : null;
      const safeEnd = DATE_RE.test(String(sf.date_end ?? "")) ? String(sf.date_end) : null;

      return jsonResp({
        success: true,
        model_used: model,
        corrected_query: safeCorrected,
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
      const msg = String(err ?? "");
      if (msg.includes("AbortError") || msg.includes("timeout")) {
        lastErr = `${model}: timeout`;
        if (deadline - Date.now() < 1500) {
          return jsonResp({ success: false, error: "Timeout memanggil model AI (10s)" }, 504, corsHeaders);
        }
        continue;
      }
      lastErr = `${model}: ${msg}`;
    }
  }

  return jsonResp({ success: false, error: "Semua model AI gagal merespons", detail: lastErr }, 502, corsHeaders);
});