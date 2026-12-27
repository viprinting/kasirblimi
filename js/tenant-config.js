// ============================================================================
// js/tenant-config.js
// Pemetaan domain Vercel -> proyek Supabase terpisah (fail-closed).
// Tambah toko baru cukup tambahkan entri di TENANTS di bawah ini.
// ============================================================================
(function () {
  'use strict';

  const TENANTS = {
    // 1. BLIMI (Induk)
    'kasirblimi2.vercel.app': {
      kode: 'BLIMI',
      namaAplikasi: 'Kasir Blimi',
      supabaseUrl: 'https://kpnknwizyzdyefrpwyjh.supabase.co',
      supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imtwbmtud2l6eXpkeWVmcnB3eWpoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc0ODEyNTEsImV4cCI6MjExMzA1NzI1MX0.xKlUop3iDBNZu_wWOZB0elsvarkp9QBSle55NUhKo34',
      themeColor: '#2563eb'
    },

    'kasirvip.vercel.app': {
      kode: 'VIP',
      namaAplikasi: 'Kasir VIP',
      supabaseUrl: 'https://jcfkqmsqstjuemqlagip.supabase.co',
      supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImpjZmtxbXNxc3RqdWVtcWxhZ2lwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTgzMjM4MzksImV4cCI6MjExMzg5OTgzOX0.kK0h4Kh5SoIrwj8GyKegEv1tpPy5TGp-VtBtQVoF48Y',
      themeColor: '#2563eb'
    },

    // 2. Percetakan AIM (ganti domain & tempel anon/publishable key AIM)
    'kasiraim.vercel.app': {
      kode: 'AIM',
      namaAplikasi: 'Kasir Percetakan AIM',
      supabaseUrl: 'https://bnelxbeecuzhqusgncrn.supabase.co',
      supabaseAnonKey: 'TEMPEL_ANON_KEY_AIM',
      themeColor: '#2563eb'
    },

    // 3. Muflih Print (ganti domain & tempel anon/publishable key Muflih)
    'kasirmuflih.vercel.app': {
      kode: 'MUFLIH',
      namaAplikasi: 'Kasir Muflih Print',
      supabaseUrl: 'https://fwedgihsvkbzijeprwxp.supabase.co',
      supabaseAnonKey: 'TEMPEL_ANON_KEY_MUFLIH',
      themeColor: '#2563eb'
    }
  };

  // Alias uji lokal (hanya aktif di localhost / 127.0.0.1 / file://)
  const LOCAL_ALIASES = {
    blimi: 'kasirblimi2.vercel.app',
    aim: 'kasiraim.vercel.app',
    muflih: 'kasirmuflih.vercel.app'
  };

  const host = (window.location.hostname || '').toLowerCase();
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '';

  let resolvedHost = host;
  if (isLocal) {
    const params = new URLSearchParams(window.location.search);
    const paramToko = (params.get('toko') || '').toLowerCase();
    if (paramToko && LOCAL_ALIASES[paramToko]) {
      try { sessionStorage.setItem('dev_tenant_key', paramToko); } catch (_) {}
      resolvedHost = LOCAL_ALIASES[paramToko];
    } else {
      let savedKey = '';
      try { savedKey = sessionStorage.getItem('dev_tenant_key') || ''; } catch (_) {}
      resolvedHost = LOCAL_ALIASES[savedKey] || 'kasirblimi2.vercel.app';
    }
  }

  const config = Object.prototype.hasOwnProperty.call(TENANTS, resolvedHost)
    ? TENANTS[resolvedHost]
    : null;

  const isInvalid = !config ||
    !config.supabaseUrl ||
    !config.supabaseAnonKey ||
    config.supabaseAnonKey.indexOf('TEMPEL_') === 0;

  window.TENANT_HOST = host;
  window.TENANT_RESOLVED_HOST = resolvedHost;

  if (isInvalid) {
    window.TENANT_CONFIG = null;
    window.TENANT_BOOT_ERROR = true;

    const showBlockScreen = function () {
      if (document.getElementById('tenant-boot-error-overlay')) return;
      const overlay = document.createElement('div');
      overlay.id = 'tenant-boot-error-overlay';
      overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#f8fafc;display:flex;align-items:center;justify-content:center;padding:24px;font-family:system-ui,-apple-system,sans-serif;';

      const card = document.createElement('div');
      card.style.cssText = 'max-width:520px;width:100%;padding:24px;border:1px solid #fecaca;background:#fef2f2;border-radius:14px;color:#7f1d1d;box-shadow:0 10px 25px rgba(0,0,0,0.08);';

      const title = document.createElement('h2');
      title.style.cssText = 'margin:0 0 10px;font-size:18px;font-weight:700;';
      title.textContent = 'Konfigurasi Toko Belum Terdaftar';

      const p1 = document.createElement('p');
      p1.style.cssText = 'margin:0 0 8px;font-size:14px;line-height:1.5;';
      p1.textContent = 'Domain "' + (host || '(kosong)') + '" belum dipetakan atau anon key belum diisi di js/tenant-config.js.';

      const p2 = document.createElement('p');
      p2.style.cssText = 'margin:0;font-size:13px;line-height:1.5;color:#991b1b;';
      p2.textContent = 'Aplikasi dihentikan otomatis agar transaksi tidak masuk ke database toko yang salah.';

      card.appendChild(title);
      card.appendChild(p1);
      card.appendChild(p2);
      overlay.appendChild(card);
      (document.body || document.documentElement).appendChild(overlay);
    };

    if (document.body) showBlockScreen();
    else document.addEventListener('DOMContentLoaded', showBlockScreen);
    return;
  }

  window.TENANT_CONFIG = Object.freeze(Object.assign({}, config));
  window.TENANT_BOOT_ERROR = false;

  document.title = config.namaAplikasi + ' \u2014 Kasir & Arus Kas';

  const metaApple = document.querySelector('meta[name="apple-mobile-web-app-title"]');
  if (metaApple) metaApple.setAttribute('content', config.namaAplikasi);

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme && config.themeColor) metaTheme.setAttribute('content', config.themeColor);
})();