/* js/smart-search.js - Hybrid Smart Search v1 (Kasir Blimi)
 * Lapis 1: Auto-Fallback ke filter Semua (Kategori/Metode/Cabang/Pengiriman -> Tanggal -> DIHAPUS)
 * Lapis 2: Prediksi Typo (pg_trgm DB + Damerau-Levenshtein kamus + parsial resi + cek Resi Pending)
 * Lapis 3: Pencarian AI On-Demand (Edge Function smart-search-ai -> filter SQL terstruktur)
 */
(function (global) {
  'use strict';

  const FILTER_LABELS = {
    kategori: 'Kategori',
    metode: 'Metode Bayar',
    toko: 'Cabang',
    shipping: 'Pengiriman',
    only_revisi: 'Perlu Revisi',
    tanggal: 'Rentang Tanggal',
    show_deleted: 'Termasuk Dihapus'
  };

  const SHIPPING_LABELS = {
    instant_sameday: 'Instant / Sameday',
    reguler_hemat_kargo: 'Reguler / Hemat / Kargo',
    offline: 'Offline / Ambil Toko'
  };

  const NATURAL_QUERY_RE = /\b(kemarin|hari ini|bulan ini|minggu lalu|januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember|belum lunas|belum bayar|lunas|dihapus|batal|refund|revisi|transfer|cash|tunai|rekening|gojek|gosend|grab|instan|instant|sameday|reguler|hemat|kargo|yang|dari|untuk|nota|pesanan|order|transaksi)\b/i;
  const RESI_CODE_RE = /^([A-Z]{2,6})(\d{6,})([A-Z0-9]{0,3})$/i;

  let _dictCache = null, _dictFetchedAt = 0, _latestSeq = 0;
  let _lastRenderedMeta = null, _lastRpcParams = null, _lastClient = null, _lastState = null;
  let _renderTimers = [];
  const _kwBannerTimers = { piutang: null, utang: null };
  /* KASIR_SMART_SYNAUTO_V1 */
  const AUTO_AI_COOLDOWN_MS = 2500;
  const AUTO_AI_MAX_PER_MIN = 10;
  const AUTO_AI_DEBOUNCE_MS = 350;
  const AUTO_AI_EMPTY_CACHE_MS = 6 * 60 * 60 * 1000;
  const AUTO_AI_SESSION_KEY = 'kasir_ss_ai_empty_v1';
  const RESI_PREFIX_RE = /^(spxid|nlid|jnt|jp|jn|tk|lx|id)\d{6,}/i;
  let _autoAiLastAt = 0;
  const _autoAiTimestamps = [];
  const _saveCacheInflight = Object.create(null);
  let _autoAiEmptyMap = null;

  function _loadEmptyMap() {
    if (_autoAiEmptyMap) return _autoAiEmptyMap;
    _autoAiEmptyMap = Object.create(null);
    try {
      const raw = global.sessionStorage && global.sessionStorage.getItem(AUTO_AI_SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const now = Date.now();
        if (parsed && typeof parsed === 'object') {
          Object.keys(parsed).forEach((k) => {
            if (Number(parsed[k]) > now) _autoAiEmptyMap[k] = Number(parsed[k]);
          });
        }
      }
    } catch (_) {}
    return _autoAiEmptyMap;
  }

  function markSessionEmpty(query) {
    const key = norm(query);
    if (!key) return;
    const map = _loadEmptyMap();
    map[key] = Date.now() + AUTO_AI_EMPTY_CACHE_MS;
    try {
      if (global.sessionStorage) global.sessionStorage.setItem(AUTO_AI_SESSION_KEY, JSON.stringify(map));
    } catch (_) {}
  }

  function isSessionEmpty(query) {
    const key = norm(query);
    if (!key) return false;
    const map = _loadEmptyMap();
    if (!map[key]) return false;
    if (map[key] <= Date.now()) { delete map[key]; return false; }
    return true;
  }

  function isResiOrNumeric(query) {
    const compact = String(query || '').trim().replace(/\s+/g, '');
    if (!compact) return true;
    return /^\d+$/.test(compact) || RESI_CODE_RE.test(compact) || RESI_PREFIX_RE.test(compact);
  }

  function canAutoTriggerAI(query) {
    const q = String(query || '').trim();
    if (q.length < 3 || q.length > 60) return false;
    if (isResiOrNumeric(q)) return false;
    if (!navigator.onLine) return false;
    if (isSessionEmpty(q)) return false;
    const now = Date.now();
    if (now - _autoAiLastAt < AUTO_AI_COOLDOWN_MS) return false;
    while (_autoAiTimestamps.length && now - _autoAiTimestamps[0] > 60000) _autoAiTimestamps.shift();
    return _autoAiTimestamps.length < AUTO_AI_MAX_PER_MIN;
  }

  function markAutoAiCall() {
    const now = Date.now();
    _autoAiLastAt = now;
    _autoAiTimestamps.push(now);
  }

  function sleepMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function parseInvokeError(error, fallbackMsg) {
    let status = 0;
    let detail = '';
    try {
      const ctx = error && error.context;
      if (ctx) {
        status = Number(ctx.status || 0);
        if (typeof ctx.clone === 'function') {
          const j = await ctx.clone().json().catch(() => null);
          if (j && j.error) detail = String(j.error);
        }
      }
    } catch (_) {}
    if (status === 403) return 'Origin belum diizinkan pada AI_HELP_ALLOWED_ORIGINS (pencarian lokal tetap aktif).';
    if (status === 504) return 'Layanan AI timeout (10 detik). Coba lagi sebentar atau persempit kata kunci.';
    if (status === 502) return detail ? ('Model AI gagal merespons: ' + detail) : 'Model AI sementara sibuk/gagal merespons.';
    if (status === 401) return 'Akses smart-search-ai ditolak (cek JWT/verify_jwt).';
    return detail || String((error && error.message) || fallbackMsg || 'Edge function smart-search-ai belum aktif');
  }

  async function saveSynonymCacheSafe(supabaseClient, aliasTerm, canonicalTerms, note, emptyTtlDays) {
    const alias = norm(aliasTerm);
    if (!supabaseClient || !navigator.onLine) return false;
    if (alias.length < 3 || alias.length > 60 || isResiOrNumeric(alias)) return false;
    const cleaned = Array.from(new Set(
      (Array.isArray(canonicalTerms) ? canonicalTerms : [])
        .map((t) => norm(t))
        .filter((t) => t.length >= 2 && t.length <= 40 && t !== alias)
    )).slice(0, 12);
    const cacheKey = alias + '|' + cleaned.join(',');
    if (_saveCacheInflight[cacheKey]) return _saveCacheInflight[cacheKey];
    const body = {
      action: 'save_cache',
      alias_term: alias,
      canonical_terms: cleaned,
      note: String(note || 'Auto-cache Smart Search AI').slice(0, 160),
      empty_ttl_days: Number(emptyTtlDays) || 7,
      empty_confirmed: cleaned.length === 0
    };
    const p = supabaseClient.functions.invoke('smart-search-ai', { body })
      .then((resp) => {
        if (!resp || resp.error || !resp.data) return false;
        const parsed = typeof resp.data === 'string' ? JSON.parse(resp.data) : resp.data;
        return Boolean(parsed && parsed.saved);
      })
      .catch(() => false)
      .finally(() => { setTimeout(() => { delete _saveCacheInflight[cacheKey]; }, 5000); });
    _saveCacheInflight[cacheKey] = p;
    return p;
  }

  function esc(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function norm(val) { return String(val == null ? '' : val).toLowerCase().trim().replace(/\s+/g, ' '); }
  function fmtRp(val) { return 'Rp ' + Math.round(Number(val) || 0).toLocaleString('id-ID'); }
  function fmtDateShort(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
    return d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Makassar' });
  }
  function fmtDateTime(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16);
    return d.toLocaleString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Makassar' });
  }
  function toWitaStartIso(ymd) { return ymd ? (ymd + 'T00:00:00+08:00') : null; }
  function toWitaEndIso(ymd)   { return ymd ? (ymd + 'T23:59:59+08:00') : null; }

  function dlDistance(a, b) {
    const s = norm(a), t = norm(b), m = s.length, n = t.length;
    if (!m) return n;
    if (!n) return m;
    const d = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) d[i][0] = i;
    for (let j = 0; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const cost = s[i - 1] === t[j - 1] ? 0 : 1;
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
        if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) {
          d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
        }
      }
    }
    return d[m][n];
  }
  function dlSimilarity(a, b) {
    const s = norm(a), t = norm(b), maxLen = Math.max(s.length, t.length);
    return maxLen === 0 ? 1 : (maxLen - dlDistance(s, t)) / maxLen;
  }

  /* KASIR_SMART_STRICT_FUZZY_V1 */
  function strictTokenMatchScore(pQ, pTok) {
    const q = String(pQ == null ? '' : pQ).toLowerCase().trim();
    const w = String(pTok == null ? '' : pTok).toLowerCase().trim();
    const lq = q.length, lw = w.length;
    if (lq === 0 || lw === 0) return 0;
    if (q === w) return 1;
    if (lq < 3 || lw < 3) return 0;
    if (Math.abs(lq - lw) > 2) return 0;
    const ml = Math.max(lq, lw);
    if (ml <= 3) return 0;
    const d = dlDistance(q, w);
    let ok = false;
    if (ml <= 5) ok = (d === 1 && Math.abs(lq - lw) <= 1);
    else if (ml <= 8) ok = (d === 1);
    else if (ml <= 11) ok = (d <= 2 && ((ml - d) / ml) >= 0.78);
    else ok = (d <= 3 && ((ml - d) / ml) >= 0.75);
    if (!ok) return 0;
    let score = (ml - d) / ml;
    if (q[0] === w[0]) score += 0.06;
    else if (lw < lq) score -= 0.05;
    if (lq === lw) score += 0.02;
    return Number(Math.min(0.94, Math.max(0, score)).toFixed(3));
  }

  function findLocalSuggestions(query, candidates, limit, minScore, strict) {
    const maxItems = limit || 5, threshold = minScore == null ? 0.58 : minScore;
    const q = norm(query);
    if (q.length < 3 || /^\d+$/.test(q)) return [];
    const seen = new Set(), ranked = [];
    if (strict) {
      const qTokens = q.split(/[^a-z0-9]+/).filter(Boolean).slice(0, 6);
      if (!qTokens.length) return [];
      for (let i = 0; i < (candidates || []).length; i++) {
        const cand = String(candidates[i] == null ? '' : candidates[i]).trim();
        const key = cand.toUpperCase();
        if (!cand || seen.has(key)) continue;
        seen.add(key);
        const candLow = norm(cand);
        const cTokens = candLow.split(/[^a-z0-9]+/).filter(Boolean);
        if (!cTokens.length) continue;
        let tokenSum = 0, fuzzyCount = 0, allOk = true;
        for (let a = 0; a < qTokens.length; a++) {
          const qt = qTokens[a];
          if (qt.length < 3 || /^\d+$/.test(qt)) {
            const hitExact = cTokens.indexOf(qt) >= 0 || (/^\d+$/.test(qt) && candLow.indexOf(qt) >= 0);
            if (!hitExact) { allOk = false; break; }
            tokenSum += 1;
            fuzzyCount++;
          } else {
            let bestTok = 0;
            for (let b = 0; b < cTokens.length; b++) {
              const sc = strictTokenMatchScore(qt, cTokens[b]);
              if (sc > bestTok) bestTok = sc;
            }
            if (bestTok < threshold) { allOk = false; break; }
            tokenSum += bestTok;
            fuzzyCount++;
          }
        }
        if (!allOk || !fuzzyCount) continue;
        const avg = tokenSum / fuzzyCount;
        if (avg >= threshold) ranked.push({ term: cand, score: Number(avg.toFixed(3)) });
      }
      return ranked.sort((a, b) => b.score - a.score || a.term.length - b.term.length).slice(0, maxItems);
    }
    const qTokens = q.split(' ').filter(Boolean);
    for (let i = 0; i < (candidates || []).length; i++) {
      const cand = String(candidates[i] == null ? '' : candidates[i]).trim();
      const key = cand.toUpperCase();
      if (!cand || seen.has(key)) continue;
      seen.add(key);
      let score = dlSimilarity(q, cand);
      const cTokens = norm(cand).split(/[\s\-/|(),.]+/).filter(Boolean);
      if (qTokens.length <= cTokens.length && cTokens.length > 0) {
        let tokenSum = 0;
        for (let a = 0; a < qTokens.length; a++) {
          let bestTok = 0;
          for (let b = 0; b < cTokens.length; b++) {
            const sim = dlSimilarity(qTokens[a], cTokens[b]);
            if (sim > bestTok) bestTok = sim;
          }
          tokenSum += bestTok;
        }
        score = Math.max(score, tokenSum / qTokens.length);
      }
      if (score >= threshold) ranked.push({ term: cand, score: Number(score.toFixed(3)) });
    }
    return ranked.sort((a, b) => b.score - a.score || a.term.length - b.term.length).slice(0, maxItems);
  }

  function buildResiVariants(query) {
    const clean = String(query || '').trim().replace(/\s+/g, '');
    const variants = [], seen = new Set([clean.toUpperCase()]);
    const add = (v) => {
      const s = String(v || '').trim();
      if (s.length >= 6 && !seen.has(s.toUpperCase())) { seen.add(s.toUpperCase()); variants.push(s); }
    };
    const m = clean.match(RESI_CODE_RE);
    if (m) {
      const prefix = m[1], digits = m[2], suffix = m[3] || '';
      if (suffix) add(prefix + digits);
      add(digits);
      if (digits.length >= 10) add(digits.slice(-9));
      if (digits.length >= 8) add(digits.slice(-8));
    } else if (/^\d{10,}$/.test(clean)) {
      add(clean.slice(-9));
      add(clean.slice(-8));
    }
    return variants;
  }

  function looksLikeNaturalQuery(query) {
    const q = norm(query), words = q.split(' ').filter(Boolean);
    return (words.length >= 3 && NATURAL_QUERY_RE.test(q)) || words.length >= 4;
  }

  async function getDictionary(supabaseClient, force) {
    const now = Date.now();
    if (!force && _dictCache && now - _dictFetchedAt < 600000) return _dictCache;
    if (!supabaseClient) return _dictCache || { subjects: [], products: [], categories: [], methods: [] };
    try {
      const { data, error } = await supabaseClient.rpc('get_smart_search_dictionary');
      if (error || !data) return _dictCache || { subjects: [], products: [], categories: [], methods: [] };
      const parsed = typeof data === 'string' ? JSON.parse(data) : data;
      _dictCache = {
        subjects: Array.isArray(parsed.subjects) ? parsed.subjects : [],
        products: Array.isArray(parsed.products) ? parsed.products : [],
        categories: Array.isArray(parsed.categories) ? parsed.categories : [],
        methods: Array.isArray(parsed.methods) ? parsed.methods : []
      };
      _dictFetchedAt = now;
      return _dictCache;
    } catch (_) {
      return _dictCache || { subjects: [], products: [], categories: [], methods: [] };
    }
  }

  async function lookupPendingResiSafe(supabaseClient, query) {
    if (!supabaseClient || !query) return null;
    const compact = String(query || '').trim().replace(/\s+/g, '');
    if (compact.length < 6) return null;
    if (!RESI_CODE_RE.test(compact) && !/^\d{8,}$/.test(compact)) return null;
    try {
      const { data, error } = await supabaseClient.rpc('lookup_pending_resi', { p_code: compact });
      if (error || !data) return null;
      const parsed = typeof data === 'string' ? JSON.parse(data) : data;
      if (!parsed) return null;
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      if (typeof parsed === 'object') {
        if (parsed.found === true || parsed.id || parsed.resi || parsed.tracking_number || parsed.order_sn || parsed.order_id) return parsed;
        if (Array.isArray(parsed.rows) && parsed.rows.length > 0) return parsed.rows;
        if (parsed.item && typeof parsed.item === 'object') return parsed.item;
        if (parsed.data && typeof parsed.data === 'object' && (parsed.data.id || parsed.data.resi || parsed.data.tracking_number || parsed.data.order_sn)) return parsed.data;
      }
      return null;
    } catch (_) { return null; }
  }

  /* KASIR_SMART_AI_GUARD_V1 */
  function _consonantSkeleton(s) {
    return String(s == null ? '' : s)
      .toLowerCase()
      .replace(/[aeiou\s\-/|(),.0-9]+/g, '')
      .replace(/(.)\1+/g, '$1');
  }

  function _isSuspiciousAiSwap(origQuery, candTerm) {
    const q = norm(origQuery);
    const qToks = q.split(/[^a-z0-9]+/).filter(Boolean);
    if (qToks.length !== 1 || qToks[0].length < 5) return false;
    const qt = qToks[0];
    const cToks = norm(candTerm).split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
    if (!cToks.length) return false;
    for (let i = 0; i < cToks.length; i++) {
      const ct = cToks[i];
      if (ct === qt) return false;
      if (typeof strictTokenMatchScore === 'function' && strictTokenMatchScore(qt, ct) > 0) return false;
    }
    const cq = _consonantSkeleton(qt);
    for (let i = 0; i < cToks.length; i++) {
      const ct = cToks[i];
      const d = dlDistance(qt, ct);
      const sim = dlSimilarity(qt, ct);
      if (d <= 2 && sim >= 0.65) {
        const cc = _consonantSkeleton(ct);
        if (dlDistance(cq, cc) >= 2) return true;
      }
    }
    return false;
  }

  async function callSmartSearchAI(supabaseClient, query, dict) {
    if (!supabaseClient || !navigator.onLine) return { _error: 'Sedang offline - pencarian AI memerlukan koneksi internet.' };
    const relS = findLocalSuggestions(query, dict.subjects, 25, 0.65, true).map((x) => x.term);
    const relP = findLocalSuggestions(query, dict.products, 25, 0.65, true).map((x) => x.term);
    const subjectsForAI = Array.from(new Set(relS.concat(dict.subjects || []))).slice(0, 80);
    const productsForAI = Array.from(new Set(relP.concat(dict.products || []))).slice(0, 150);
    const todayWita = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Makassar' });
    try {
      const { data, error } = await supabaseClient.functions.invoke('smart-search-ai', {
        body: {
          action: 'search',
          query: query,
          today_wita: todayWita,
          subjects: subjectsForAI,
          products: productsForAI,
          categories: dict.categories || [],
          methods: dict.methods || []
        }
      });
      if (error) return { _error: await parseInvokeError(error, 'Edge function smart-search-ai belum aktif') };
      if (!data) return { _error: 'Respons AI kosong' };
      const parsed = typeof data === 'string' ? JSON.parse(data) : data;
      if (!parsed.success) return { _error: String(parsed.error || 'AI belum dapat memprediksi') };
      return parsed;
    } catch (err) {
      return { _error: String(err && err.message ? err.message : err) };
    }
  }

  async function runSmartRpc(supabaseClient, payload) {
    const { data, error } = await supabaseClient.rpc('smart_search_riwayat', payload);
    if (error) {
      const msg = String(error.message || ''), code = String(error.code || '').toUpperCase();
      if (code === 'PGRST202' || /could not find the function.*smart_search_riwayat/i.test(msg)) {
        const legacy = {
          p_start: payload.p_start, p_end: payload.p_end, p_kategori: payload.p_kategori, p_metode: payload.p_metode,
          p_search: payload.p_search, p_toko_kode: payload.p_toko_kode, p_show_deleted: payload.p_show_deleted,
          p_only_revisi: payload.p_only_revisi, p_limit: payload.p_limit, p_offset: payload.p_offset, p_shipping: payload.p_shipping
        };
        const rOld = await supabaseClient.rpc('get_riwayat_transaksi', legacy);
        if (rOld.error) throw rOld.error;
        const oldData = typeof rOld.data === 'string' ? JSON.parse(rOld.data) : rOld.data;
        return Object.assign({}, oldData, {
          match_mode: Number((oldData && oldData.total_count) || 0) > 0 ? 'exact_active' : 'no_match',
          fallback_applied: false, suggestions: [], filter_hints: {}, _legacy_rpc: true
        });
      }
      throw error;
    }
    return typeof data === 'string' ? JSON.parse(data) : data;
  }

  /* KASIR_SMART_FALLBACK_SCOPE_V1 */
  function getCurrentMonthRangeWita() {
    let mk = '';
    try {
      mk = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Makassar', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
    } catch (_) {
      const now = new Date();
      mk = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
    }
    const parts = mk.split('-');
    const y = parseInt(parts[0], 10), m = parseInt(parts[1], 10);
    const lastDay = String(new Date(y, m, 0).getDate()).padStart(2, '0');
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agt', 'Sep', 'Okt', 'Nov', 'Des'];
    return {
      monthKey: mk,
      startYmd: mk + '-01',
      endYmd: mk + '-' + lastDay,
      startIso: toWitaStartIso(mk + '-01'),
      endIso: toWitaEndIso(mk + '-' + lastDay),
      label: (monthNames[m - 1] || String(m)) + ' ' + y
    };
  }

  function isNarrowerThanRange(pStart, pEnd, rangeStartIso, rangeEndIso) {
    if (!pStart || !pEnd || !rangeStartIso || !rangeEndIso) return false;
    const ps = Date.parse(pStart), pe = Date.parse(pEnd);
    const rs = Date.parse(rangeStartIso), re = Date.parse(rangeEndIso);
    if (!Number.isFinite(ps) || !Number.isFinite(pe) || !Number.isFinite(rs) || !Number.isFinite(re)) return false;
    return ps >= (rs - 1000) && pe <= (re + 1000) && (ps > (rs + 1000) || pe < (re - 1000));
  }

  function getActivePeriodLabel() {
    try {
      if (typeof global._getPeriodChipLabel === 'function') {
        const lbl = String(global._getPeriodChipLabel() || '').trim();
        if (lbl) return lbl;
      }
    } catch (_) {}
    const el = (typeof document !== 'undefined') ? document.getElementById('rw-period-label') : null;
    return el ? String(el.textContent || '').trim() : '';
  }

  function decorateScopeMeta(obj, activePeriodLabel) {
    const lbl = String(activePeriodLabel || '').trim();
    if (!lbl || !obj || typeof obj !== 'object') return obj;
    return Object.assign({}, obj, { active_period_label: lbl });
  }

  async function searchRiwayatSmart(supabaseClient, rpcParams, options) {
    const opts = options || {}, seq = ++_latestSeq;
    const enableAI = opts.enableAI !== false, forceAI = Boolean(opts.forceAI);
    const q = String((rpcParams && rpcParams.p_search) || '').trim();
    if (q) showSearchLoading(q, forceAI ? 'ai' : 'rpc', { seq: seq, immediateSkeleton: forceAI });

    const basePayload = {
      p_start: rpcParams.p_start == null ? null : rpcParams.p_start,
      p_end: rpcParams.p_end == null ? null : rpcParams.p_end,
      p_kategori: rpcParams.p_kategori == null ? null : rpcParams.p_kategori,
      p_metode: rpcParams.p_metode == null ? null : rpcParams.p_metode,
      p_search: q || null,
      p_toko_kode: rpcParams.p_toko_kode == null ? null : rpcParams.p_toko_kode,
      p_show_deleted: Boolean(rpcParams.p_show_deleted),
      p_only_revisi: Boolean(rpcParams.p_only_revisi),
      p_limit: rpcParams.p_limit || 50,
      p_offset: rpcParams.p_offset || 0,
      p_shipping: rpcParams.p_shipping == null ? null : rpcParams.p_shipping,
      p_auto_fallback: opts.autoFallback !== false,
      p_fuzzy_threshold: opts.fuzzyThreshold == null ? 0.65 : opts.fuzzyThreshold
    };

    const activePeriodLabel = getActivePeriodLabel();
    const curMonth = getCurrentMonthRangeWita();
    const canTryCurrentMonth = Boolean(
      q &&
      opts.autoFallback !== false &&
      isNarrowerThanRange(basePayload.p_start, basePayload.p_end, curMonth.startIso, curMonth.endIso)
    );

    let res = null;
    if (!forceAI) {
      if (canTryCurrentMonth) {
        const activeOnlyRes = await runSmartRpc(supabaseClient, Object.assign({}, basePayload, { p_auto_fallback: false }));
        if (seq !== _latestSeq) return null;
        if (activeOnlyRes && activeOnlyRes.match_mode !== 'no_match' && Number(activeOnlyRes.total_count || 0) > 0) {
          return decorateScopeMeta(Object.assign({}, activeOnlyRes, { original_query: q }), activePeriodLabel);
        }
        const monthRes = await runSmartRpc(supabaseClient, Object.assign({}, basePayload, {
          p_start: curMonth.startIso, p_end: curMonth.endIso, p_offset: 0, p_auto_fallback: false
        }));
        if (seq !== _latestSeq) return null;
        if (monthRes && monthRes.match_mode !== 'no_match' && Number(monthRes.total_count || 0) > 0) {
          return decorateScopeMeta(Object.assign({}, monthRes, {
            original_query: q,
            match_mode: 'fallback_bulan_ini',
            fallback_applied: true,
            fallback_scope: 'bulan_ini',
            fallback_scope_label: curMonth.label,
            fallback_date_start: curMonth.startYmd,
            fallback_date_end: curMonth.endYmd,
            relaxed_filters: ['tanggal']
          }), activePeriodLabel);
        }
      }

      res = await runSmartRpc(supabaseClient, basePayload);
      if (seq !== _latestSeq) return null;
      if (res && res._legacy_rpc && Number(res.total_count || 0) === 0 && q && opts.autoFallback !== false && (basePayload.p_start || basePayload.p_end)) {
        const legacyAllRes = await runSmartRpc(supabaseClient, Object.assign({}, basePayload, {
          p_start: null, p_end: null, p_offset: 0, p_auto_fallback: false
        }));
        if (seq !== _latestSeq) return null;
        if (legacyAllRes && Number(legacyAllRes.total_count || 0) > 0) {
          return decorateScopeMeta(Object.assign({}, legacyAllRes, {
            original_query: q,
            match_mode: 'fallback_all',
            fallback_applied: true,
            relaxed_filters: ['tanggal']
          }), activePeriodLabel);
        }
      }
      if (res && res.match_mode !== 'no_match' && Number(res.total_count || 0) > 0) {
        const fixedMode = (canTryCurrentMonth && res.match_mode === 'exact_active') ? 'fallback_all' : res.match_mode;
        return decorateScopeMeta(Object.assign({}, res, {
          original_query: q,
          match_mode: fixedMode,
          fallback_applied: fixedMode !== 'exact_active' ? true : Boolean(res.fallback_applied),
          relaxed_filters: (fixedMode === 'fallback_all' && (!Array.isArray(res.relaxed_filters) || !res.relaxed_filters.length)) ? ['tanggal'] : res.relaxed_filters
        }), activePeriodLabel);
      }
      if (!q || q.length < 3) return decorateScopeMeta(Object.assign({}, res, { original_query: q, match_mode: 'no_match' }), activePeriodLabel);

      updateSearchLoadingStage(seq, q, 'fallback');
      const resiVariants = buildResiVariants(q);
      for (let i = 0; i < resiVariants.length; i++) {
        const variant = resiVariants[i];
        const vr = await runSmartRpc(supabaseClient, Object.assign({}, basePayload, {
          p_start: null, p_end: null, p_kategori: null, p_metode: null, p_toko_kode: null,
          p_shipping: null, p_only_revisi: false, p_show_deleted: true, p_search: variant, p_offset: 0, p_auto_fallback: false
        }));
        if (seq !== _latestSeq) return null;
        if (vr && Number(vr.total_count || 0) > 0) {
          return Object.assign({}, vr, {
            original_query: q, predicted_term: variant, match_mode: 'partial_resi',
            fallback_applied: true, suggestions: [{ term: variant, score: 0.9 }],
            relaxed_filters: ['kategori', 'metode', 'toko', 'shipping', 'tanggal']
          });
        }
      }

      const dict = await getDictionary(supabaseClient);
      if (seq !== _latestSeq) return null;
      const localSuggs = findLocalSuggestions(q, (dict.subjects || []).concat(dict.products || []), 5, 0.65, true);
      if (localSuggs.length > 0) {
        const best = localSuggs[0];
        const retryRes = await runSmartRpc(supabaseClient, Object.assign({}, basePayload, { p_search: best.term, p_offset: 0, p_auto_fallback: true }));
        if (seq !== _latestSeq) return null;
        if (retryRes && Number(retryRes.total_count || 0) > 0) {
          return Object.assign({}, retryRes, { original_query: q, predicted_term: best.term, suggestions: localSuggs, match_mode: 'fuzzy_local', fallback_applied: true });
        }
      }
    }

    let aiNotice = '';
    const dbAiCachedEmpty = Boolean(res && res.ai_cached_empty);
    let aiAttempted = forceAI;
    const isNatural = looksLikeNaturalQuery(q);
    const shouldTryAutoAI = Boolean(
      !forceAI &&
      !dbAiCachedEmpty &&
      (opts.autoAIOnEmpty || isNatural) &&
      canAutoTriggerAI(q)
    );
    if (enableAI && q.length >= 3 && (forceAI || shouldTryAutoAI)) {
      let runAiNow = forceAI;
      if (!forceAI) {
        await sleepMs(AUTO_AI_DEBOUNCE_MS);
        if (seq !== _latestSeq) return null;
        runAiNow = canAutoTriggerAI(q);
        if (runAiNow) markAutoAiCall();
      }
      if (runAiNow) {
        aiAttempted = true;
        const dict = await getDictionary(supabaseClient);
        if (seq !== _latestSeq) return null;
        updateSearchLoadingStage(seq, q, 'ai');
      const ai = await callSmartSearchAI(supabaseClient, q, dict);
        if (seq !== _latestSeq) return null;
        if (ai && ai._error) {
          aiNotice = ai._error;
        } else if (ai && ai.confidence >= 0.4) {
          const sf = ai.suggested_filters || {};
          const hasStructured = Boolean(sf.kategori || sf.metode || sf.shipping || sf.date_start || sf.date_end || sf.show_deleted);
          const qNorm = norm(q);
          const seenTerms = Object.create(null);
          const terms = [];
          const _badCorrected = Boolean(ai.corrected_query && _isSuspiciousAiSwap(q, ai.corrected_query));
          const _rejAiTerms = [];
          if (_badCorrected) {
            _rejAiTerms.push(String(ai.corrected_query).trim());
          } else {
            [ai.corrected_query].concat(ai.expanded_keywords || []).forEach((raw) => {
              const s = String(raw || '').trim();
              const n = norm(s);
              if (!n || seenTerms[n]) return;
              if (!hasStructured && n === qNorm) return;
              if (_isSuspiciousAiSwap(q, s)) { _rejAiTerms.push(s); return; }
              seenTerms[n] = true;
              terms.push(s);
            });
          }
          if (terms.length > 6) terms.length = 6;
          if (terms.length === 0 && _rejAiTerms.length > 0) {
            aiNotice = 'AI sempat menyarankan "' + _rejAiTerms.join(', ') + '", namun ditolak otomatis karena berbeda kata/makna dari "' + q + '".';
            if (!isNatural && !isResiOrNumeric(q) && typeof markSessionEmpty === 'function') markSessionEmpty(q);
          } else if (terms.length === 0 && hasStructured) terms.push(null);
          else if (terms.length === 0) terms.push(q);

          const matchedTerms = [];
          let firstHitRes = null;
          let firstHitTerm = '';
          for (let t = 0; t < terms.length; t++) {
            const searchTerm = terms[t];
            const aiRes = await runSmartRpc(supabaseClient, {
              p_start: sf.date_start ? toWitaStartIso(sf.date_start) : null,
              p_end: sf.date_end ? toWitaEndIso(sf.date_end) : null,
              p_kategori: sf.kategori || null, p_metode: sf.metode || null, p_search: searchTerm, p_toko_kode: null,
              p_show_deleted: Boolean(sf.show_deleted), p_only_revisi: false, p_limit: basePayload.p_limit,
              p_offset: 0, p_shipping: sf.shipping || null, p_auto_fallback: true, p_fuzzy_threshold: basePayload.p_fuzzy_threshold
            });
            if (seq !== _latestSeq) return null;
            if (aiRes && Number(aiRes.total_count || 0) > 0) {
              if (!firstHitRes) { firstHitRes = aiRes; firstHitTerm = searchTerm || ''; }
              if (searchTerm && norm(searchTerm) !== qNorm) matchedTerms.push(searchTerm);
              if (hasStructured) break;
            }
          }

          if (firstHitRes) {
            const canCacheSyn = !hasStructured && !isNatural && matchedTerms.length > 0 && !isResiOrNumeric(q);
            const cacheNote = 'Auto-cache Smart Search AI' + (ai.model_used ? (' (' + ai.model_used + ')') : '');
            let savedToCache = false;
            if (canCacheSyn) {
              if (matchedTerms.length >= 2) {
                savedToCache = await Promise.race([
                  saveSynonymCacheSafe(supabaseClient, q, matchedTerms, cacheNote, 7),
                  sleepMs(1800).then(() => false)
                ]);
                if (seq !== _latestSeq) return null;
                if (savedToCache) {
                  const combined = await runSmartRpc(supabaseClient, Object.assign({}, basePayload, {
                    p_start: null, p_end: null, p_kategori: null, p_metode: null, p_toko_kode: null,
                    p_shipping: null, p_only_revisi: false, p_show_deleted: basePayload.p_show_deleted,
                    p_search: q, p_offset: 0, p_auto_fallback: true
                  }));
                  if (seq !== _latestSeq) return null;
                  if (combined && Number(combined.total_count || 0) > 0) {
                    return Object.assign({}, combined, {
                      original_query: q,
                      predicted_term: matchedTerms[0] || firstHitTerm,
                      synonym_terms: matchedTerms,
                      ai_meta: ai,
                      saved_to_cache: true,
                      match_mode: 'ai_prediction',
                      fallback_applied: true
                    });
                  }
                }
              } else {
                saveSynonymCacheSafe(supabaseClient, q, matchedTerms, cacheNote, 7);
              }
            }
            return Object.assign({}, firstHitRes, {
              original_query: q,
              predicted_term: firstHitTerm,
              synonym_terms: matchedTerms,
              ai_meta: ai,
              saved_to_cache: savedToCache,
              match_mode: 'ai_prediction',
              fallback_applied: true
            });
          }

          if (!hasStructured && !isNatural && !isResiOrNumeric(q)) {
            markSessionEmpty(q);
            saveSynonymCacheSafe(
              supabaseClient, q, [],
              'AI kosong' + (ai.model_used ? (' (' + ai.model_used + ')') : ''), 7
            );
          }
          const triedLabel = terms.filter(Boolean).join(', ') || 'filter terstruktur';
          if (!aiNotice) {
            aiNotice = ai.reason_id ? ('AI mencoba "' + triedLabel + '" (' + ai.reason_id + '), namun belum ada transaksi yang cocok.') : ('AI mencoba "' + triedLabel + '", namun belum ada transaksi yang cocok.');
          }
        } else if (ai && !isNatural && !isResiOrNumeric(q)) {
          markSessionEmpty(q);
          saveSynonymCacheSafe(
            supabaseClient, q, [],
            'AI confidence rendah' + (ai.model_used ? (' (' + ai.model_used + ')') : ''), 7
          );
        }
      }
    }

    const pendingHit = await lookupPendingResiSafe(supabaseClient, q);
    if (seq !== _latestSeq) return null;
    if (pendingHit) {
      return Object.assign({}, res || { success: true, rows: [], total_count: 0, sum_masuk: 0, sum_keluar: 0 }, {
        original_query: q, match_mode: 'pending_resi', pending_match: pendingHit, fallback_applied: true, needs_ai: false, ai_notice: aiNotice
      });
    }

    return Object.assign({}, res || { success: true, rows: [], total_count: 0, sum_masuk: 0, sum_keluar: 0 }, {
      original_query: q, match_mode: 'no_match', fallback_applied: true, needs_ai: !dbAiCachedEmpty, ai_cached_empty: dbAiCachedEmpty, ai_notice: aiNotice, ai_attempted: aiAttempted
    });
  }

  function _clearRenderTimers() { while (_renderTimers.length) clearTimeout(_renderTimers.pop()); }

  /* KASIR_SMART_LOADING_UX_V1 */
  let _loadingSeq = 0, _loadingActive = false, _loadingTimer = null, _skeletonTimer = null, _slowTimer = null;
  let _loadingQuery = '';

  function _clearLoadingTimers() {
    if (_loadingTimer) { clearTimeout(_loadingTimer); _loadingTimer = null; }
    if (_skeletonTimer) { clearTimeout(_skeletonTimer); _skeletonTimer = null; }
    if (_slowTimer) { clearTimeout(_slowTimer); _slowTimer = null; }
  }

  function _dimEl(el) {
    if (!el) return;
    if (!el.hasAttribute('data-ss-dimmed')) {
      el.dataset.ssOrigOpacity = el.style.opacity || '';
      el.dataset.ssOrigPe = el.style.pointerEvents || '';
      el.dataset.ssOrigTrans = el.style.transition || '';
      el.setAttribute('data-ss-dimmed', '1');
    }
    el.style.transition = 'opacity 150ms ease';
    el.style.opacity = '0.4';
    el.style.pointerEvents = 'none';
  }

  function _undimEl(el) {
    if (!el || !el.hasAttribute('data-ss-dimmed')) return;
    el.style.opacity = el.dataset.ssOrigOpacity || '';
    el.style.pointerEvents = el.dataset.ssOrigPe || '';
    el.style.transition = el.dataset.ssOrigTrans || '';
    delete el.dataset.ssOrigOpacity;
    delete el.dataset.ssOrigPe;
    delete el.dataset.ssOrigTrans;
    el.removeAttribute('data-ss-dimmed');
  }

  function _hideElForSkeleton(el) {
    if (!el) return;
    if (!el.hasAttribute('data-ss-hidden-by-ss')) {
      el.dataset.ssOrigDisplay = el.style.display || '';
      el.setAttribute('data-ss-hidden-by-ss', '1');
    }
    el.style.display = 'none';
  }

  function _unhideElFromSkeleton(el) {
    if (!el || !el.hasAttribute('data-ss-hidden-by-ss')) return;
    el.style.display = el.dataset.ssOrigDisplay || '';
    delete el.dataset.ssOrigDisplay;
    el.removeAttribute('data-ss-hidden-by-ss');
  }

  function _getLoadingCopy(query, stage) {
    const qText = query ? ('\u201C' + esc(query) + '\u201D') : 'transaksi';
    if (stage === 'typing') {
      return {
        title: 'Mencari ' + qText + '...',
        sub: 'Menunggu selesai mengetik sebelum memuat hasil...'
      };
    }
    if (stage === 'fallback') {
      return {
        title: 'Memperluas pencarian untuk ' + qText + '...',
        sub: 'Memeriksa variasi resi, typo, sinonim, dan seluruh filter...'
      };
    }
    if (stage === 'ai') {
      return {
        title: 'Menganalisis ' + qText + ' dengan AI...',
        sub: 'Mencari kata kunci dan filter yang paling relevan...'
      };
    }
    if (stage === 'ai_slow') {
      return {
        title: 'Masih menganalisis ' + qText + ' dengan AI...',
        sub: 'AI sedang mencari kata kunci dan filter yang cocok, mohon tunggu sebentar...'
      };
    }
    if (stage === 'slow') {
      return {
        title: 'Masih mencari ' + qText + '...',
        sub: 'Koneksi atau data agak padat, mohon tunggu sebentar...'
      };
    }
    return {
      title: 'Mencari ' + qText + ' di riwayat transaksi...',
      sub: 'Memeriksa filter aktif dan database transaksi...'
    };
  }

  function _renderLoadingBannerHtml(title, sub, isAI) {
    const iconColor = isAI ? 'text-teal-600' : 'text-indigo-600';
    return (
      '<div class="flex items-center gap-2.5">' +
        '<svg class="h-4 w-4 animate-spin shrink-0 ' + iconColor + '" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" aria-hidden="true">' +
          '<circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>' +
          '<path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>' +
        '</svg>' +
        '<div class="min-w-0 flex-1">' +
          '<div class="text-xs sm:text-sm font-semibold leading-snug break-words" data-ss-load-title>' + title + '</div>' +
          '<div class="text-[11px] opacity-80 leading-snug" data-ss-load-sub>' + sub + '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function _renderSkeletonCards(resultsEl, listEl) {
    if (!resultsEl) return;
    if (resultsEl.getAttribute('data-ss-loading') !== '1') {
      const card =
        '<div class="rounded-xl border border-slate-200 bg-white px-3.5 py-3 shadow-sm animate-pulse">' +
          '<div class="flex items-start justify-between gap-3">' +
            '<div class="flex-1 space-y-2">' +
              '<div class="flex items-center gap-2">' +
                '<div class="h-3.5 w-32 rounded bg-slate-200"></div>' +
                '<div class="h-3.5 w-16 rounded bg-slate-100"></div>' +
              '</div>' +
              '<div class="h-2.5 w-44 rounded bg-slate-100"></div>' +
              '<div class="h-2.5 w-3/4 rounded bg-slate-100"></div>' +
            '</div>' +
            '<div class="space-y-2 flex flex-col items-end shrink-0">' +
              '<div class="h-3.5 w-20 rounded bg-slate-200"></div>' +
              '<div class="h-5 w-24 rounded bg-slate-100"></div>' +
            '</div>' +
          '</div>' +
        '</div>';
      resultsEl.className = 'space-y-2 mb-3';
      resultsEl.innerHTML = card + card + card;
      resultsEl.setAttribute('data-ss-loading', '1');
      resultsEl.classList.remove('hidden');
    }
    _undimEl(resultsEl);
    _hideElForSkeleton(listEl);
  }

  function showSearchLoading(query, stage, opts) {
    const o = opts || {};
    const q = String(query == null ? '' : query).trim();
    if (!q) { hideSearchLoading(); return; }
    const { banner, results, listEl } = ensureContainers();
    if (!banner) return;

    if (o.bumpSeq) _loadingSeq = ++_latestSeq;
    else if (o.seq) _loadingSeq = o.seq;
    const mySeq = _loadingSeq;
    const st = stage || 'rpc';
    const isAI = st === 'ai' || st === 'ai_slow';
    _loadingActive = true;
    _loadingQuery = q;

    const copy = _getLoadingCopy(q, st);
    const boxCls = isAI
      ? 'bg-teal-50 border-teal-200 text-teal-900'
      : 'bg-indigo-50 border-indigo-200 text-indigo-900';

    if (banner.getAttribute('data-ss-loading') === '1') {
      banner.className = 'rounded-xl border px-3.5 py-2.5 mb-3 shadow-sm ' + boxCls;
      const tEl = banner.querySelector('[data-ss-load-title]');
      const sEl = banner.querySelector('[data-ss-load-sub]');
      if (tEl && sEl) {
        tEl.innerHTML = copy.title;
        sEl.innerHTML = copy.sub;
        const svgEl = banner.querySelector('svg');
        if (svgEl) {
          svgEl.setAttribute('class', 'h-4 w-4 animate-spin shrink-0 ' + (isAI ? 'text-teal-600' : 'text-indigo-600'));
        }
      } else {
        banner.innerHTML = _renderLoadingBannerHtml(copy.title, copy.sub, isAI);
      }
    } else {
      banner.setAttribute('role', 'status');
      banner.setAttribute('aria-live', 'polite');
      banner.setAttribute('data-ss-loading', '1');
      banner.className = 'rounded-xl border px-3.5 py-2.5 mb-3 shadow-sm ' + boxCls;
      banner.innerHTML = _renderLoadingBannerHtml(copy.title, copy.sub, isAI);
      banner.onclick = null;
    }
    banner.classList.remove('hidden');

    if (st === 'typing') {
      _dimEl(listEl);
      if (results && !results.classList.contains('hidden') && results.getAttribute('data-ss-loading') !== '1') {
        _dimEl(results);
      }
    } else if (o.immediateSkeleton || isAI) {
      _renderSkeletonCards(results, listEl);
    } else {
      _dimEl(listEl);
      if (results && !results.classList.contains('hidden') && results.getAttribute('data-ss-loading') !== '1') {
        _dimEl(results);
      }
    }

    _clearLoadingTimers();
    if (st === 'rpc' && !o.immediateSkeleton) {
      _skeletonTimer = setTimeout(() => {
        if (_loadingActive && _loadingSeq === mySeq) {
          const c = ensureContainers();
          _renderSkeletonCards(c.results, c.listEl);
        }
      }, 120);
    }
    if (st !== 'typing') {
      _slowTimer = setTimeout(() => {
        if (_loadingActive && _loadingSeq === mySeq) {
          const b = document.getElementById('smart-search-banner');
          if (b && b.getAttribute('data-ss-loading') === '1') {
            const sc = _getLoadingCopy(_loadingQuery, isAI ? 'ai_slow' : 'slow');
            const tEl = b.querySelector('[data-ss-load-title]');
            const sEl = b.querySelector('[data-ss-load-sub]');
            if (tEl) tEl.innerHTML = sc.title;
            if (sEl) sEl.innerHTML = sc.sub;
          }
        }
      }, 2800);
    }
    const maxWait = o.timeoutMs || (st === 'typing' ? 2200 : 15000);
    _loadingTimer = setTimeout(() => {
      if (_loadingSeq === mySeq) hideSearchLoading();
    }, maxWait);
  }

  function updateSearchLoadingStage(seq, query, stage) {
    if (!_loadingActive || seq !== _loadingSeq) return;
    showSearchLoading(query, stage, { seq: seq, immediateSkeleton: stage === 'ai' || stage === 'fallback' });
  }

  function hideSearchLoading() {
    _clearLoadingTimers();
    _loadingActive = false;
    _loadingQuery = '';
    const b = document.getElementById('smart-search-banner');
    if (b && b.getAttribute('data-ss-loading') === '1') {
      b.removeAttribute('data-ss-loading');
      b.removeAttribute('role');
      b.removeAttribute('aria-live');
      b.innerHTML = '';
      b.classList.add('hidden');
    }
    const r = document.getElementById('smart-search-fallback-results');
    if (r) {
      _undimEl(r);
      if (r.getAttribute('data-ss-loading') === '1') {
        r.removeAttribute('data-ss-loading');
        r.innerHTML = '';
        r.classList.add('hidden');
      }
    }
    const listEl = document.getElementById('riwayat-list-container');
    if (listEl) {
      _undimEl(listEl);
      _unhideElFromSkeleton(listEl);
    }
  }

  function isRiwayatSearchInput(el) {
    if (!el || el.tagName !== 'INPUT' || el.disabled || el.readOnly) return false;
    const type = String(el.type || 'text').toLowerCase();
    if (type !== 'text' && type !== 'search') return false;
    const listEl = document.getElementById('riwayat-list-container');
    if (!listEl || listEl.offsetParent === null) return false;
    if (listEl.contains(el)) return false;
    if (el.closest('[role="dialog"], .modal, #modal-container')) return false;
    const id = String(el.id || '').toLowerCase();
    if (/^(rw|riwayat)[-_]?search/.test(id)) return true;
    const hint = [
      id,
      String(el.name || '').toLowerCase(),
      String(el.placeholder || '').toLowerCase(),
      String(el.getAttribute('aria-label') || '').toLowerCase()
    ].join(' ');
    if (!/(search|cari|resi|subjek|keterangan|produk|transaksi|nota|keyword)/.test(hint)) return false;
    const menuHost = document.getElementById('menu-container');
    if (menuHost && menuHost.contains(listEl) && !menuHost.contains(el)) return false;
    return true;
  }

  function bindSearchLoadingListeners() {
    if (global.__KASIR_SS_LOADING_BOUND__ || typeof document === 'undefined') return;
    global.__KASIR_SS_LOADING_BOUND__ = true;
    const onTyping = function (e) {
      const target = e && e.target;
      if (!isRiwayatSearchInput(target)) return;
      const val = String(target.value || '').trim();
      if (!val) {
        clearBanner();
        return;
      }
      showSearchLoading(val, 'typing', { bumpSeq: true, timeoutMs: 2200 });
    };
    document.addEventListener('input', onTyping);
    document.addEventListener('search', onTyping);
  }
  bindSearchLoadingListeners();

  function clearBanner() {
    _latestSeq++;
    _clearRenderTimers();
    hideSearchLoading();
    _lastRenderedMeta = null;
    if (_lastState) { _lastState._smartSearchActive = false; _lastState._smartSearchMeta = null; }
    const b = document.getElementById('smart-search-banner');
    if (b) { b.innerHTML = ''; b.classList.add('hidden'); }
    const r = document.getElementById('smart-search-fallback-results');
    if (r) { r.innerHTML = ''; r.classList.add('hidden'); }
  }

  function ensureContainers() {
    const listEl = document.getElementById('riwayat-list-container');
    if (!listEl || !listEl.parentNode) return { banner: null, results: null, listEl: null };
    let banner = document.getElementById('smart-search-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'smart-search-banner';
      banner.className = 'hidden';
      listEl.parentNode.insertBefore(banner, listEl);
    }
    let results = document.getElementById('smart-search-fallback-results');
    if (!results) {
      results = document.createElement('div');
      results.id = 'smart-search-fallback-results';
      results.className = 'hidden';
      banner.parentNode.insertBefore(results, banner.nextSibling);
    }
    return { banner, results, listEl };
  }

  function renderFallbackRows(containerEl, rows, totalCount) {
    if (!containerEl) return;
    const list = Array.isArray(rows) ? rows : [];
    if (list.length === 0) { containerEl.innerHTML = ''; containerEl.classList.add('hidden'); return; }
    const maxShow = 40, slice = list.slice(0, maxShow);
    const cards = slice.map((r) => {
      const id = String(r.id || ''), kat = String(r.kategori || '-'), isDel = kat.toUpperCase() === 'DIHAPUS';
      const masuk = Number(r.masuk || 0), keluar = Number(r.keluar || 0);
      const nomText = masuk > 0 ? ('+' + fmtRp(masuk)) : (keluar > 0 ? ('-' + fmtRp(keluar)) : 'Rp 0');
      const nomCls = isDel ? 'text-slate-400 line-through' : (masuk > 0 ? 'text-emerald-600' : (keluar > 0 ? 'text-rose-600' : 'text-slate-500'));
      const piut = r._piutang && Number(r._piutang.sisa_piutang || 0) > 0
        ? '<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-medium">Sisa ' + esc(fmtRp(r._piutang.sisa_piutang)) + '</span>' : '';
      const scoreBadge = r._match_score != null
        ? '<span class="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 text-[10px]">Kemiripan ' + Math.round(Number(r._match_score) * 100) + '%</span>' : '';
      const katBadgeCls = isDel ? 'bg-red-100 text-red-700' : 'bg-slate-100 text-slate-700';
      const ket = String(r.keterangan || '').replace(/\s+/g, ' ').trim();
      const ketShort = ket.length > 150 ? ket.slice(0, 150) + '...' : ket;
      return (
        '<div class="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 shadow-sm hover:border-indigo-300 transition">' +
          '<div class="flex flex-wrap items-start justify-between gap-2">' +
            '<div class="min-w-0 flex-1">' +
              '<div class="flex flex-wrap items-center gap-1.5">' +
                '<span class="font-semibold text-slate-800 text-xs sm:text-sm">' + esc(r.subjek || '(Tanpa Subjek)') + '</span>' +
                '<span class="px-1.5 py-0.5 rounded text-[10px] font-medium ' + katBadgeCls + '">' + esc(kat) + '</span>' +
                (r.metode ? '<span class="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 text-[10px]">' + esc(r.metode) + '</span>' : '') +
                piut + scoreBadge +
              '</div>' +
              '<div class="text-[11px] text-slate-500 mt-0.5">' + esc(fmtDateTime(r.waktu)) + ' &middot; <span class="font-mono">' + esc(id) + '</span></div>' +
              (ketShort ? '<div class="text-xs text-slate-600 mt-1 break-words">' + esc(ketShort) + '</div>' : '') +
            '</div>' +
            '<div class="text-right shrink-0">' +
              '<div class="font-semibold text-xs sm:text-sm ' + nomCls + '">' + esc(nomText) + '</div>' +
              '<div class="mt-1.5 flex items-center justify-end gap-1">' +
                '<button type="button" data-ss-use-id="' + esc(id) + '" class="px-2 py-0.5 rounded border border-indigo-200 bg-indigo-50 text-indigo-700 text-[10px] font-medium hover:bg-indigo-100">Buka di Daftar</button>' +
                '<button type="button" data-ss-copy-id="' + esc(id) + '" class="px-2 py-0.5 rounded border border-slate-200 bg-white text-slate-600 text-[10px] hover:bg-slate-50">Salin ID</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }).join('');
    const moreNote = Number(totalCount || list.length) > slice.length
      ? '<div class="text-[11px] text-slate-500 text-center py-1">Menampilkan ' + slice.length + ' dari ' + Number(totalCount || list.length) + ' hasil. Gunakan filter di atas untuk melihat halaman berikutnya.</div>' : '';
    containerEl.className = 'space-y-2 mb-3';
    containerEl.innerHTML = cards + moreNote;
    containerEl.classList.remove('hidden');
    containerEl.onclick = function (e) {
      const copyBtn = e.target.closest('[data-ss-copy-id]');
      if (copyBtn) {
        const trxId = copyBtn.getAttribute('data-ss-copy-id');
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(trxId).catch(() => {});
        if (typeof global.toast === 'function') global.toast('success', 'ID disalin: ' + trxId);
        return;
      }
      const useBtn = e.target.closest('[data-ss-use-id]');
      if (useBtn && global._rwSmartBridge && typeof global._rwSmartBridge.resetToAll === 'function') {
        global._rwSmartBridge.resetToAll({ search: useBtn.getAttribute('data-ss-use-id'), clearDate: true, showDeleted: true });
      }
    };
  }

  function renderSmartSearchBanner(containerEl, result, handlers) {
    if (!containerEl) return;
    const h = handlers || {};
    if (!result || result.match_mode === 'exact_active') {
      containerEl.innerHTML = ''; containerEl.classList.add('hidden'); return;
    }
    const hints = result.filter_hints || {};
    const topKat = (hints.top_kategori || []).map((x) => esc(x.nilai) + ' (' + Number(x.jumlah) + ')').join(', ');
    const topMet = (hints.top_metode || []).map((x) => esc(x.nilai) + ' (' + Number(x.jumlah) + ')').join(', ');
    const topShip = (hints.top_shipping || []).map((x) => esc(SHIPPING_LABELS[x.nilai] || x.nilai) + ' (' + Number(x.jumlah) + ')').join(', ');
    const activePeriodLbl = String(result.active_period_label || getActivePeriodLabel() || '').trim();
    const hasSpecificPeriod = Boolean(activePeriodLbl && activePeriodLbl.toLowerCase() !== 'semua');
    const relaxedText = (result.relaxed_filters || []).map((f) => {
      if (f === 'tanggal' && hasSpecificPeriod) return activePeriodLbl;
      return FILTER_LABELS[f] || f;
    }).join(', ');
    const activeScopeText = relaxedText || (hasSpecificPeriod ? activePeriodLbl : '');
    const minStr = fmtDateShort(hints.min_waktu), maxStr = fmtDateShort(hints.max_waktu);
    const rangeText = minStr ? (minStr + (maxStr && maxStr !== minStr ? ' - ' + maxStr : '')) : '';
    const detailLine = [
      topKat ? ('Kategori: <b>' + topKat + '</b>') : '',
      topMet ? ('Metode: <b>' + topMet + '</b>') : '',
      topShip ? ('Pengiriman: <b>' + topShip + '</b>') : '',
      rangeText ? ('Tanggal: <b>' + esc(rangeText) + '</b>') : ''
    ].filter(Boolean).join(' &middot; ');

    let boxClass = 'bg-amber-50 border-amber-300 text-amber-900', html = '';
    if (result.match_mode === 'fallback_bulan_ini') {
      const monthLabel = String(result.fallback_scope_label || getCurrentMonthRangeWita().label || 'Bulan Ini');
      const delNote = Number(hints.deleted_count || 0) > 0
        ? ' <span class="font-semibold text-red-700">(termasuk ' + Number(hints.deleted_count) + ' transaksi DIHAPUS)</span>' : '';
      html =
        '<div class="text-xs sm:text-sm leading-relaxed">' +
          'Tidak ditemukan untuk <b>&ldquo;' + esc(result.original_query) + '&rdquo;</b> pada filter aktif' + (activeScopeText ? ' (<b>' + esc(activeScopeText) + '</b>)' : '') + '. ' +
          'Otomatis ditemukan <b>' + Number(result.total_count) + ' transaksi</b> pada filter <b>Bulan Ini (' + esc(monthLabel) + ')</b>' + delNote + '.' +
          (detailLine ? '<div class="mt-1 text-xs opacity-90">' + detailLine + '</div>' : '') +
          '<div class="mt-2 flex flex-wrap gap-2">' +
            '<button type="button" data-ss-action="apply-bulan-ini" class="px-2.5 py-1 rounded-lg bg-amber-600 text-white text-xs font-medium hover:bg-amber-700">Pindahkan Filter ke Bulan Ini</button>' +
            '<button type="button" data-ss-action="apply-all" class="px-2.5 py-1 rounded-lg border border-amber-400 bg-white text-amber-900 text-xs hover:bg-amber-100">Lihat Semua Tanggal</button>' +
          '</div></div>';
    } else if (result.match_mode === 'fallback_all') {
      const delNote = Number(hints.deleted_count || 0) > 0
        ? ' <span class="font-semibold text-red-700">(termasuk ' + Number(hints.deleted_count) + ' transaksi DIHAPUS)</span>' : '';
      html =
        '<div class="text-xs sm:text-sm leading-relaxed">' +
          'Tidak ditemukan untuk <b>&ldquo;' + esc(result.original_query) + '&rdquo;</b> pada filter aktif' + (activeScopeText ? ' (<b>' + esc(activeScopeText) + '</b>)' : '') + '. ' +
          'Otomatis ditemukan <b>' + Number(result.total_count) + ' transaksi</b> pada filter <b>Semua</b>' + delNote + '.' +
          '<div class="mt-1 text-xs opacity-90">' +
            (topKat ? 'Kategori: <b>' + topKat + '</b>' : '') +
            (topMet ? ' &middot; Metode: <b>' + topMet + '</b>' : '') +
            (topShip ? ' &middot; Pengiriman: <b>' + topShip + '</b>' : '') +
            (rangeText ? ' &middot; Tanggal: <b>' + esc(rangeText) + '</b>' : '') +
          '</div>' +
          '</div>';
      /* KASIR_HIDE_FALLBACK_BTNS_V1 */
    } else if (result.match_mode === 'partial_resi') {
      boxClass = 'bg-sky-50 border-sky-300 text-sky-900';
      html =
        '<div class="text-xs sm:text-sm leading-relaxed">' +
          'Nomor resi <b>&ldquo;' + esc(result.original_query) + '&rdquo;</b> tidak cocok persis. Ditemukan <b>' + Number(result.total_count) + ' transaksi</b> lewat pencocokan parsial <b>&ldquo;' + esc(result.predicted_term) + '&rdquo;</b>.' +
          '<div class="mt-2"><button type="button" data-ss-term="' + esc(result.predicted_term) + '" class="px-2.5 py-1 rounded-lg bg-sky-600 text-white text-xs font-medium hover:bg-sky-700">Gunakan &ldquo;' + esc(result.predicted_term) + '&rdquo;</button></div></div>';
    } else if (result.match_mode === 'pending_resi') {
      boxClass = 'bg-violet-50 border-violet-300 text-violet-900';
      const p = Array.isArray(result.pending_match) ? result.pending_match[0] : result.pending_match;
      const info = p ? [p.resi || p.tracking_number, p.order_sn || p.order_id, p.status].filter(Boolean).join(' - ') : '';
      html =
        '<div class="text-xs sm:text-sm leading-relaxed">' +
          'Resi <b>&ldquo;' + esc(result.original_query) + '&rdquo;</b> belum tercatat di Riwayat Transaksi, tetapi ditemukan di daftar <b>Resi Pending</b>.' +
          (info ? '<div class="mt-1 text-xs opacity-90">' + esc(info) + '</div>' : '') +
          '<div class="mt-1 text-xs opacity-80">Buka menu <b>Penjualan &rarr; Scan / Cek Pending E-Commerce</b> untuk memproses resi ini.</div></div>';
    } else if (result.match_mode === 'synonym_match') {
      boxClass = 'bg-emerald-50 border-emerald-300 text-emerald-900';
      const synList = Array.isArray(result.synonym_terms) ? result.synonym_terms : [];
      const synChips = synList.slice(0, 8).map((t) =>
        '<button type="button" data-ss-term="' + esc(t) + '" class="px-2.5 py-0.5 rounded-full border border-emerald-300 bg-white text-emerald-800 text-xs hover:bg-emerald-100">' +
        esc(t) + '</button>'
      ).join(' ');
      html =
        '<div class="text-xs sm:text-sm leading-relaxed">' +
          'Tidak ada hasil persis untuk <b>&ldquo;' + esc(result.original_query) + '&rdquo;</b>. Menampilkan <b>' + Number(result.total_count) + ' transaksi</b> produk terkait.' +
          (topKat ? '<div class="mt-1 text-xs opacity-90">Ditemukan di: <b>' + topKat + '</b>' + (rangeText ? ' &middot; ' + esc(rangeText) : '') + '</div>' : '') +
          '<div class="mt-2 flex flex-wrap items-center justify-between gap-2">' +
            '<div class="flex flex-wrap items-center gap-1.5">' + (synChips ? '<span class="text-xs opacity-75">Kata terkait:</span>' + synChips : '') + '</div>' +
            '<button type="button" data-ss-action="ask-ai" class="px-2.5 py-1 rounded-lg bg-emerald-700 text-white text-xs font-medium hover:bg-emerald-800 shrink-0">Bukan ini? Cari dengan AI</button>' +
          '</div>' +
          (result.ai_notice ? '<div class="text-[11px] text-amber-700 mt-1">' + esc(result.ai_notice) + '</div>' : '') +
        '</div>';
    } else if (result.match_mode === 'fuzzy_prediction' || result.match_mode === 'fuzzy_local') {
      boxClass = 'bg-indigo-50 border-indigo-300 text-indigo-900';
      const chips = (result.suggestions || []).map((s) =>
        '<button type="button" data-ss-term="' + esc(s.term) + '" class="px-2.5 py-0.5 rounded-full border border-indigo-300 bg-white text-indigo-800 text-xs hover:bg-indigo-100">' +
        esc(s.term) + ' <span class="opacity-60">(' + Math.round(Number(s.score || 0) * 100) + '%)</span></button>'
      ).join(' ');
      html =
        '<div class="text-xs sm:text-sm leading-relaxed">' +
          'Tidak ada hasil persis untuk <b>&ldquo;' + esc(result.original_query) + '&rdquo;</b>. Menampilkan prediksi untuk <b>&ldquo;' + esc(result.predicted_term) + '&rdquo;</b> (<b>' + Number(result.total_count) + ' transaksi</b>).' +
          (topKat ? '<div class="mt-1 text-xs opacity-90">Ditemukan di: <b>' + topKat + '</b>' + (rangeText ? ' &middot; ' + esc(rangeText) : '') + '</div>' : '') +
          '<div class="mt-2 flex flex-wrap items-center justify-between gap-2">' +
            '<div class="flex flex-wrap items-center gap-1.5">' + (chips ? '<span class="text-xs opacity-75">Mungkin maksud Anda:</span>' + chips : '') + '</div>' +
            '<button type="button" data-ss-action="ask-ai" class="px-2.5 py-1 rounded-lg bg-indigo-700 text-white text-xs font-medium hover:bg-indigo-800 shrink-0">Bukan ini? Cari dengan AI</button>' +
          '</div>' +
          (result.ai_notice ? '<div class="text-[11px] text-amber-700 mt-1">' + esc(result.ai_notice) + '</div>' : '') +
        '</div>';
    } else if (result.match_mode === 'ai_prediction') {
      boxClass = 'bg-teal-50 border-teal-300 text-teal-900';
      const ai = result.ai_meta || {}, sf = ai.suggested_filters || {};
      const aiSyns = Array.isArray(result.synonym_terms) ? result.synonym_terms : [];
      const aiChips = aiSyns.length > 1
        ? ('<div class="mt-1.5 flex flex-wrap items-center gap-1.5"><span class="text-xs opacity-75">Kata terkait:</span>' +
            aiSyns.slice(0, 8).map((t) => '<button type="button" data-ss-term="' + esc(t) + '" class="px-2 py-0.5 rounded-full border border-teal-300 bg-white text-teal-800 text-xs hover:bg-teal-100">' + esc(t) + '</button>').join('') +
          '</div>')
        : '';
      const metaBadges = [
        ai.model_used ? ('<span class="px-1.5 py-0.5 rounded bg-teal-100 text-teal-800 text-[10px]">' + esc(ai.model_used) + '</span>') : '',
        result.saved_to_cache ? '<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px]">Disimpan ke sinonim</span>' : ''
      ].filter(Boolean).join(' ');
      const parts = [
        result.predicted_term ? ('Kata kunci: <b>' + esc(result.predicted_term) + '</b>') : '',
        sf.kategori ? ('Kategori: <b>' + esc(sf.kategori) + '</b>') : '',
        sf.metode ? ('Metode: <b>' + esc(sf.metode) + '</b>') : '',
        sf.shipping ? ('Kirim: <b>' + esc(SHIPPING_LABELS[sf.shipping] || sf.shipping) + '</b>') : '',
        (sf.date_start || sf.date_end) ? ('Tgl: <b>' + esc(sf.date_start || '...') + ' s/d ' + esc(sf.date_end || '...') + '</b>') : ''
      ].filter(Boolean).join(' &middot; ');
      html =
        '<div class="text-xs sm:text-sm leading-relaxed">' +
          '<div class="flex flex-wrap items-center gap-1.5"><span><b>Pencarian Cerdas AI</b> menemukan <b>' + Number(result.total_count) + ' transaksi</b> untuk <b>&ldquo;' + esc(result.original_query) + '&rdquo;</b>.</span>' + metaBadges + '</div>' +
          (parts ? '<div class="mt-1 text-xs">' + parts + '</div>' : '') +
          aiChips +
          (ai.reason_id ? '<div class="mt-0.5 text-xs italic opacity-80">' + esc(ai.reason_id) + '</div>' : '') +
          '<div class="mt-2"><button type="button" data-ss-action="apply-ai-filter" class="px-2.5 py-1 rounded-lg bg-teal-600 text-white text-xs font-medium hover:bg-teal-700">Terapkan Filter AI</button></div></div>';
    } else {
      boxClass = 'bg-slate-50 border-slate-300 text-slate-700';
      html =
        '<div class="text-xs sm:text-sm flex flex-wrap items-center justify-between gap-2">' +
          '<div><span>Tidak ditemukan hasil untuk <b>&ldquo;' + esc(result.original_query) + '&rdquo;</b> di seluruh filter (termasuk sinonim produk, pencarian typo &amp; transaksi terhapus).</span>' +
          (result.ai_notice ? '<div class="text-[11px] text-amber-700 mt-1">' + esc(result.ai_notice) + '</div>' : '') + (result.ai_cached_empty && !result.ai_notice ? '<div class="text-[11px] text-slate-500 mt-1">Padanan AI sebelumnya kosong (cache 7 hari). Klik &ldquo;Cari dengan AI&rdquo; untuk cek ulang.</div>' : '') + '</div>' +
          '<button type="button" data-ss-action="ask-ai" class="px-3 py-1.5 rounded-lg bg-slate-800 text-white text-xs font-medium hover:bg-slate-900 shrink-0">Cari dengan AI</button></div>';
    }

    containerEl.className = 'rounded-xl border px-3.5 py-2.5 mb-3 shadow-sm ' + boxClass;
    containerEl.innerHTML = html;
    containerEl.classList.remove('hidden');

    containerEl.onclick = function (e) {
      const termBtn = e.target.closest('[data-ss-term]');
      if (termBtn && typeof h.onSearchTerm === 'function') { h.onSearchTerm(termBtn.getAttribute('data-ss-term')); return; }
      const actBtn = e.target.closest('[data-ss-action]');
      if (!actBtn) return;
      const act = actBtn.getAttribute('data-ss-action');
      if (act === 'apply-bulan-ini') {
        if (typeof global.applyQuickDatePreset === 'function') global.applyQuickDatePreset('bulan_ini');
      } else if (act === 'apply-all' && typeof h.onApplyFilter === 'function') {
        h.onApplyFilter({ kategori: 'Semua', metode: 'Semua', shipping: 'Semua', clearDate: (result.relaxed_filters || []).indexOf('tanggal') >= 0, showDeleted: (result.relaxed_filters || []).indexOf('show_deleted') >= 0 });
      } else if (act === 'apply-top-kat' && typeof h.onApplyFilter === 'function') {
        h.onApplyFilter({ kategori: result.filter_hints.top_kategori[0].nilai, metode: 'Semua', shipping: 'Semua', clearDate: (result.relaxed_filters || []).indexOf('tanggal') >= 0, showDeleted: (result.relaxed_filters || []).indexOf('show_deleted') >= 0 });
      } else if (act === 'apply-ai-filter' && typeof h.onApplyFilter === 'function') {
        const sf = (result.ai_meta && result.ai_meta.suggested_filters) || {};
        h.onApplyFilter({ search: result.predicted_term || result.original_query, kategori: sf.kategori || 'Semua', metode: sf.metode || 'Semua', shipping: sf.shipping || 'Semua', dateStart: sf.date_start || '', dateEnd: sf.date_end || '', showDeleted: Boolean(sf.show_deleted) });
      } else if (act === 'ask-ai' && typeof h.onAskAI === 'function') {
        actBtn.disabled = true; actBtn.textContent = 'Menganalisis AI...'; h.onAskAI();
      }
    };
  }

  function afterRiwayatRender(res) {
    hideSearchLoading();
    if (!res || res.match_mode === 'exact_active') {
      const b = document.getElementById('smart-search-banner');
      if (b) { b.innerHTML = ''; b.classList.add('hidden'); }
      const r = document.getElementById('smart-search-fallback-results');
      if (r) { r.innerHTML = ''; r.classList.add('hidden'); }
      return;
    }
    const { banner, results, listEl } = ensureContainers();
    if (!banner) return;
    renderSmartSearchBanner(banner, res, {
      onApplyFilter: (patch) => { if (global._rwSmartBridge && typeof global._rwSmartBridge.resetToAll === 'function') global._rwSmartBridge.resetToAll(patch); },
      onSearchTerm: (term) => { if (global._rwSmartBridge && typeof global._rwSmartBridge.setSearch === 'function') global._rwSmartBridge.setSearch(term); },
      onAskAI: async () => {
        if (!_lastClient || !_lastRpcParams) return;
        try {
          const aiRes = await searchRiwayatSmart(_lastClient, _lastRpcParams, { enableAI: true, forceAI: true });
          if (!aiRes) return;
          _lastRenderedMeta = aiRes;
          if (_lastState) { _lastState._smartSearchMeta = aiRes; _lastState._smartSearchActive = aiRes.match_mode !== 'exact_active'; }
          afterRiwayatRender(aiRes);
        } catch (err) {
          afterRiwayatRender(Object.assign({}, res, { ai_notice: 'Gagal memanggil AI: ' + String(err && err.message ? err.message : err) }));
        }
      }
    });
    const rows = Array.isArray(res.rows) ? res.rows : [];
    if (rows.length > 0 && results) {
      const listTxt = listEl ? String(listEl.textContent || '') : '';
      const listLooksEmpty = !listEl || /belum ada transaksi|tidak ditemukan data|tidak ada transaksi yang cocok|tidak ditemukan hasil/i.test(listTxt) || listEl.children.length === 0;
      const firstId = String((rows[0] && rows[0].id) || '');
      const alreadyShown = Boolean(firstId && listEl && listTxt.includes(firstId));
      /* KASIR_CLEAN_SEARCH_EMPTY_V1 */
      if (listLooksEmpty || !alreadyShown) {
        renderFallbackRows(results, rows, res.total_count);
        if (listEl && listLooksEmpty) {
          listEl.innerHTML = '';
          const _ssPagEl = document.getElementById('riwayat-pagination-container');
          if (_ssPagEl) _ssPagEl.innerHTML = '';
        }
      }
      else { results.innerHTML = ''; results.classList.add('hidden'); }
    } else if (results) {
      results.innerHTML = ''; results.classList.add('hidden');
    }
  }

  async function searchRiwayatForHook(supabaseClient, rpcParams, stateObj) {
    _lastClient = supabaseClient;
    _lastRpcParams = Object.assign({}, rpcParams);
    _lastState = stateObj || null;
    const q = String((rpcParams && rpcParams.p_search) || '').trim();
    if (!q) { clearBanner(); return supabaseClient.rpc('get_riwayat_transaksi', rpcParams); }
    const _beforeSeq = _latestSeq;
    let data = null;
    try {
      data = await searchRiwayatSmart(supabaseClient, rpcParams, { enableAI: true, autoAIOnEmpty: true });
    } catch (err) {
      if (_loadingSeq === _beforeSeq + 1 || _loadingSeq === _latestSeq) hideSearchLoading();
      return { data: null, error: err };
    }
    if (!data) return { data: null, error: null, _stale: true };
    _lastRenderedMeta = data;
    if (stateObj) { stateObj._smartSearchMeta = data; stateObj._smartSearchActive = data.match_mode !== 'exact_active'; }
    const _doneSeq = _latestSeq;
    _clearRenderTimers();
    _renderTimers.push(setTimeout(() => { if (_doneSeq === _latestSeq) afterRiwayatRender(_lastRenderedMeta); }, 0));
    _renderTimers.push(setTimeout(() => { if (_doneSeq === _latestSeq) afterRiwayatRender(_lastRenderedMeta); }, 200));
    return { data: data.match_mode !== 'exact_active' ? Object.assign({}, data, { has_more: false }) : data, error: null };
  }

  function smartFilterLocal(items, query, opts) {
    const list = Array.isArray(items) ? items : [], q = norm(query);
    const getFields = (opts && typeof opts.getFields === 'function') ? opts.getFields : (() => []);
    const activeFilter = (opts && typeof opts.activeFilter === 'function') ? opts.activeFilter : null;
    if (!q) return { items: activeFilter ? list.filter(activeFilter) : list, match_mode: 'exact_active' };
    const matchText = (row, term) => { const needle = norm(term); return getFields(row).some((f) => norm(f).includes(needle)); };
    const activeItems = activeFilter ? list.filter(activeFilter) : list;
    const exactActive = activeItems.filter((r) => matchText(r, q));
    if (exactActive.length > 0) return { items: exactActive, match_mode: 'exact_active', original_query: query, total_count: exactActive.length };
    const exactAll = list.filter((r) => matchText(r, q));
    if (exactAll.length > 0) return { items: exactAll, match_mode: 'fallback_all', fallback_applied: true, original_query: query, total_count: exactAll.length };
    if (q.length >= 3 && !/^\d+$/.test(q)) {
      const vocab = [];
      for (let i = 0; i < list.length; i++) {
        const fs = getFields(list[i]);
        for (let j = 0; j < fs.length; j++) if (fs[j]) vocab.push(fs[j]);
      }
      const suggs = findLocalSuggestions(q, vocab, 5, 0.65, true);
      if (suggs.length > 0) {
        const fuzzyRows = list.filter((r) => matchText(r, suggs[0].term));
        if (fuzzyRows.length > 0) return { items: fuzzyRows, match_mode: 'fuzzy_local', fallback_applied: true, original_query: query, predicted_term: suggs[0].term, suggestions: suggs, total_count: fuzzyRows.length };
      }
    }
    return { items: [], match_mode: 'no_match', original_query: query, total_count: 0 };
  }

  function clearKeuanganBanner(kind) {
    if (_kwBannerTimers[kind]) { clearTimeout(_kwBannerTimers[kind]); _kwBannerTimers[kind] = null; }
    const el = document.getElementById('smart-search-kw-banner-' + kind);
    if (el) el.remove();
  }

  function renderKeuanganBanner(kind, result, stateObj) {
    if (_kwBannerTimers[kind]) clearTimeout(_kwBannerTimers[kind]);
    _kwBannerTimers[kind] = setTimeout(() => {
      const host = document.getElementById('menu-container');
      if (!host) return;
      const old = document.getElementById('smart-search-kw-banner-' + kind);
      if (old) old.remove();
      if (!result || result.match_mode === 'exact_active') return;
      const label = kind === 'piutang' ? 'Piutang' : 'Utang';
      const box = document.createElement('div');
      box.id = 'smart-search-kw-banner-' + kind;
      let cls = 'bg-amber-50 border-amber-300 text-amber-900', html = '';
      if (result.match_mode === 'fallback_all') {
        html = '<div class="text-xs leading-relaxed">Tidak ditemukan <b>&ldquo;' + esc(result.original_query) + '&rdquo;</b> pada filter ' + label + ' aktif. Otomatis menampilkan <b>' + Number(result.total_count) + ' nota</b> dari <b>semua status &amp; tanggal</b>. <button type="button" data-kw-ss="all" class="ml-1 underline font-semibold">Reset filter ke Semua</button></div>';
      } else if (result.match_mode === 'fuzzy_local') {
        cls = 'bg-indigo-50 border-indigo-300 text-indigo-900';
        const chips = (result.suggestions || []).map((s) => '<button type="button" data-kw-term="' + esc(s.term) + '" class="px-2 py-0.5 rounded-full border border-indigo-300 bg-white text-indigo-800 text-[11px] hover:bg-indigo-100">' + esc(s.term) + ' (' + Math.round(Number(s.score || 0) * 100) + '%)</button>').join(' ');
        html = '<div class="text-xs leading-relaxed">Prediksi typo untuk <b>&ldquo;' + esc(result.original_query) + '&rdquo;</b>: menampilkan <b>' + Number(result.total_count) + ' nota</b> cocok dengan <b>&ldquo;' + esc(result.predicted_term) + '&rdquo;</b>.' + (chips ? '<div class="mt-1.5 flex flex-wrap gap-1">' + chips + '</div>' : '') + '</div>';
      } else {
        cls = 'bg-slate-50 border-slate-300 text-slate-700';
        html = '<div class="text-xs">Tidak ditemukan <b>&ldquo;' + esc(result.original_query) + '&rdquo;</b> di seluruh data ' + label + '.</div>';
      }
      box.className = 'rounded-xl border px-3 py-2 mb-3 ' + cls;
      box.innerHTML = html;
      host.insertBefore(box, host.firstChild);
      box.onclick = function (e) {
        const tBtn = e.target.closest('[data-kw-term]');
        if (tBtn) {
          const term = tBtn.getAttribute('data-kw-term');
          if (global._kwSmartBridge && typeof global._kwSmartBridge.applySearch === 'function') global._kwSmartBridge.applySearch(kind, term);
          else if (stateObj) { if (kind === 'piutang') stateObj.piutangSearch = term; else stateObj.utangSearch = term; }
          return;
        }
        if (e.target.closest('[data-kw-ss="all"]') && global._kwSmartBridge && typeof global._kwSmartBridge.resetAll === 'function') {
          global._kwSmartBridge.resetAll(kind);
        }
      };
    }, 25);
  }

  global.KasirSmartSearch = {
    version: '20261226-aiguard1',
    searchRiwayatSmart, searchRiwayatForHook, afterRiwayatRender, clearBanner,
    smartFilterLocal, renderKeuanganBanner, clearKeuanganBanner,
    findLocalSuggestions, dlDistance, dlSimilarity, getDictionary
  };
})(window);