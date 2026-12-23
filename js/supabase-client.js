/**
 * Shared Supabase Client & Server Clock Synchronisation
 * Requires @supabase/supabase-js loaded via CDN and js/config.js loaded first.
 */
(function () {
  const cfg = window.APP_CONFIG || {};
  const isConfigured =
    cfg.SUPABASE_URL &&
    cfg.SUPABASE_ANON_KEY &&
    !cfg.SUPABASE_URL.includes('YOUR_PROJECT_REF') &&
    !cfg.SUPABASE_ANON_KEY.includes('YOUR_SUPABASE_ANON_KEY');

  let client = null;
  if (isConfigured && window.supabase && typeof window.supabase.createClient === 'function') {
    client = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      realtime: {
        params: {
          eventsPerSecond: 10
        }
      }
    });
  }

  // Offset in milliseconds: serverTime ≈ Date.now() + clockOffsetMs
  let clockOffsetMs = 0;
  let clockSynced = false;

  async function syncServerClock() {
    if (!client) return 0;
    try {
      const t0 = Date.now();
      const { data, error } = await client.rpc('get_server_time');
      const t1 = Date.now();
      if (!error && data) {
        const serverMs = new Date(data).getTime();
        const rttHalf = Math.round((t1 - t0) / 2);
        clockOffsetMs = serverMs - (t0 + rttHalf);
        clockSynced = true;
      }
    } catch (err) {
      console.warn('Clock sync failed, falling back to local clock:', err);
    }
    return clockOffsetMs;
  }

  function getServerNowMs() {
    return Date.now() + clockOffsetMs;
  }

  function isClockSynced() {
    return clockSynced;
  }

  window.AppSupabase = {
    client,
    isConfigured,
    bucket: cfg.STORAGE_BUCKET || 'quiz-media',
    syncServerClock,
    getServerNowMs,
    isClockSynced
  };
})();
