// ============================================================================
// js/config.js
// Kredensial klien Supabase dan deklarasi terpusat seluruh state global.
// Semua identitas toko, versi, warna, dan URL integrasi dibaca dari database.
// ============================================================================

const SUPABASE_URL = 'https://kpnknwizyzdyefrpwyjh.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imtwbmtud2l6eXpkeWVmcnB3eWpoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc0ODEyNTEsImV4cCI6MjExMzA1NzI1MX0.xKlUop3iDBNZu_wWOZB0elsvarkp9QBSle55NUhKo34';

// Inisialisasi klien Supabase (aman bila CDN gagal dimuat saat offline)
const supabaseClient = (
  typeof window !== 'undefined' &&
  window.supabase &&
  typeof window.supabase.createClient === 'function' &&
  SUPABASE_URL &&
  SUPABASE_KEY
)
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY)
  : null;

window.supabaseClient = supabaseClient;

// Kunci localStorage generik (tanpa hardcode nama cabang/brand)
const STORAGE_KEYS = Object.freeze({
  SHOP_NAME: 'shopName',
  SHOP_CODE: 'shopCode',
  APP_CONFIG_CACHE: 'kasir_app_config_cache_v1',
  MODE_PINTAS: 'kasir_mode_pintas_active',
  TOOLTIP_DISMISSED_AT: 'pending_tooltip_dismissed_at',
  LAST_APP_VERSION: 'kasir_last_app_version',
  ADMIN_SESSION: 'kasir_admin_session'
});

// ============================================================================
// STATE KONFIGURASI DINAMIS (diisi oleh js/app-settings.js dari Supabase)
// ============================================================================
let CURRENT_APP_VERSION = '';

let appConfig = {
  loaded: false,
  fromCache: false,
  offline: false,
  lastSyncedAt: null,
  lastError: null,
  tableErrors: {},
  toko: [],
  metodePembayaran: [],
  settings: {}
};
window.appConfig = appConfig;

// ============================================================================
// STATE IDENTITAS, NAVIGASI & SESI
// ============================================================================
let currentShop = '';
let activeShopConfig = null;
let isAdminMode = false;
let currentTab = 'penjualan';
let currentView = 'penjualan';
let lastHistoryTab = 'penjualan';
let appReady = false;
let isSupabaseConnected = Boolean(supabaseClient);
let isRefreshingConfig = false;
let pendingUpdateVersion = '';

// ============================================================================
// STATE DATA MASTER (disinkronkan dari Supabase)
// ============================================================================
let tokoList = [];
let metodePembayaranList = [];
let productMaster = [];
let allProducts = [];
let dataPelangganGlobal = [];
let pelangganList = [];
let allCustomers = [];
let activePelangganObj = null;

// ============================================================================
// STATE KERANJANG, FORM KASIR & MODE EDIT
// ============================================================================
let cartItems = [];
let currentOrderType = '';
let activeEditId = null;
let activeEditTrx = null;
let editMode = false;
let isModePintas = false;
let activeRowIndex = -1;
let activeProductInputIndex = -1;
let selectedPaymentMethod = '';
let selectedCashMethod = '';
let lastSavedCustomer = '';
let lastSavedTrxId = null;
let currentTrxItems = [];
let isSubmitting = false;
let kasirActionLocked = false;
let draftTransaksi = null;

// ============================================================================
// STATE RIWAYAT, FILTER & PAGINATION
// ============================================================================
let allTransactions = [];
let currentTransactions = [];
let filteredTransactions = [];
let localUpdatedTransactions = [];
let riwayatData = [];
let currentFilter = 'SEMUA';
let currentCategory = 'SEMUA';
let currentMethodFilter = 'Semua';
let currentSearchQuery = '';
let currentDateFilter = '';
let currentStartDate = '';
let currentEndDate = '';
let currentPage = 1;
let itemsPerPage = 20;
let hasMoreTransactions = false;
let riwayatLastCursor = null;
let isFetchingRiwayat = false;
let searchDebounceTimer = null;

// ============================================================================
// STATE SALDO, PIUTANG, UTANG & PESANAN ONLINE
// ============================================================================
let currentBalances = [];
let saldoMap = {};
let saldoTotals = {
  total_kasir: 0,
  total_bendahara: 0,
  total_semua: 0
};
let pendingOrders = [];
let pendingOrdersCount = 0;
let piutangList = [];
let utangList = [];
let selectedMultiUtangIds = [];
let selectedMultiUtangItems = [];
let selectedMultiPiutangIds = [];

// ============================================================================
// STATE UI, MODAL, SCANNER, PWA & REALTIME (mencegah implicit global)
// ============================================================================
let html5QrcodeScanner = null;
let activeModal = null;
let modalStack = [];
let toastTimer = null;
let loadingCount = 0;
let isKeyboardOpen = false;
let realtimeChannel = null;
let realtimeDebounceTimer = null;
let syncBroadcastChannel = null;
let isHandlingPopState = false;
let tooltipCheckTimer = null;
let deferredPwaPrompt = null;
let cachedAdminLoginOk = false;
let lastRenderedReceiptId = null;