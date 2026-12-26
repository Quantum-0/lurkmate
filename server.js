// Связь с сервисом: версия, подписка и лимиты, журнал событий, синхронизация настроек.
// Это заделка: пока CONFIG.SERVER_BASE пуст, в сеть ничего не уходит, лимитов нет,
// а события и отладочный лог копятся локально (их можно скопировать из popup).
(function (root) {
  'use strict';
  const C = root.BadgeCore;
  const CONFIG = root.CONFIG;
  const QUEUE_MAX = 500;
  const DEBUG_MAX = 300;
  // какие события расходуют лимит
  const USAGE_EVENTS = { streak_extended: 'streaks', badge_earned: 'badges', drop_completed: 'drops' };

  const version = () => chrome.runtime.getManifest().version;
  const enabled = () => !!CONFIG.SERVER_BASE;
  const today = () => new Date().toISOString().slice(0, 10);

  // состояние в storage.local.server; изменения идут по очереди, чтобы не затирать друг друга
  let chain = Promise.resolve();
  const read = async () => (await chrome.storage.local.get('server')).server || {};
  function patch(fn) {
    const next = chain.then(async () => {
      const s = await read();
      fn(s);
      await chrome.storage.local.set({ server: s });
      return s;
    });
    chain = next.catch(() => {});
    return next;
  }

  async function api(path, opts = {}) {
    const s = await read();
    const res = await fetch(CONFIG.SERVER_BASE + path, {
      ...opts,
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'X-Extension-Version': version(),
        ...(s.token ? { Authorization: `Bearer ${s.token}` } : {}), // TODO: получение токена — см. README
        ...(opts.headers || {}),
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.status === 204 ? null : res.json();
  }

  // ---------- Обновления ----------
  async function checkUpdate() {
    if (!enabled()) return;
    const r = await api(CONFIG.API.version); // { latest, minSupported, url, notes }
    await patch(s => {
      s.update = {
        latest: r.latest, url: r.url || '', notes: r.notes || '',
        available: C.cmpVersion(r.latest, version()) > 0,
        required: !!r.minSupported && C.cmpVersion(version(), r.minSupported) < 0,
        checkedAt: Date.now(),
      };
    });
  }

  // ---------- Подписка и лимиты ----------
  async function refreshEntitlements() {
    if (!enabled()) return;
    const r = await api(CONFIG.API.entitlements); // { plan, limits: {streaks,badges,drops} | null, expiresAt }
    await patch(s => { s.entitlements = r; });
  }
  async function currentLimits() {
    if (!enabled()) return null;
    const e = (await read()).entitlements;
    if (e && (!e.expiresAt || Date.parse(e.expiresAt) > Date.now())) return e.limits || null;
    return CONFIG.FREE_LIMITS;
  }
  async function quotaCheck(kind) {
    const limits = await currentLimits();
    if (!limits || limits[kind] == null) return { allowed: true };
    const u = (await read()).usage;
    const used = u && u.day === today() ? u[kind] || 0 : 0;
    return used < limits[kind] ? { allowed: true } : { allowed: false, reason: `лимит ${limits[kind]} в сутки исчерпан` };
  }

  // ---------- Журнал событий ----------
  // event: { type, ts, data }. Типы: streak_extended, streak_attempt, badge_earned, drop_claimed,
  // drop_completed, parse_error, debug
  async function record(event) {
    if (!event || !event.type) return;
    const full = { ...event, v: version() };
    const s = await patch(st => {
      if (full.type === 'debug') {
        st.debugLog = [...(st.debugLog || []), full].slice(-DEBUG_MAX);
        return;
      }
      st.queue = [...(st.queue || []), full].slice(-QUEUE_MAX);
      const kind = USAGE_EVENTS[full.type];
      if (kind) {
        if (!st.usage || st.usage.day !== today()) st.usage = { day: today(), streaks: 0, badges: 0, drops: 0 };
        st.usage[kind] += 1;
      }
    });
    if (enabled() && (s.queue || []).length >= 20) flush().catch(e => console.warn('flush', e));
  }
  let flushing = false;
  async function flush() {
    if (!enabled() || flushing) return;
    flushing = true;
    try {
      const batch = ((await read()).queue || []).slice(0, 100);
      if (!batch.length) return;
      await api(CONFIG.API.events, { method: 'POST', body: JSON.stringify({ events: batch }) });
      const sent = new Set(batch.map(e => `${e.ts}:${e.type}`));
      await patch(s => { s.queue = (s.queue || []).filter(e => !sent.has(`${e.ts}:${e.type}`)); });
    } finally { flushing = false; }
  }

  // ---------- Синхронизация настроек ----------
  async function syncSettings() {
    if (!enabled()) return;
    // TODO: двусторонняя синхронизация: GET, сравнить updatedAt, при необходимости применить C.restoreFrom
    const local = await chrome.storage.local.get(C.BACKUP_KEYS);
    await api(CONFIG.API.settings, { method: 'PUT', body: JSON.stringify(C.buildBackup(local)) });
  }

  // периодическая работа (вызывается по alarm из background)
  async function periodic() {
    if (!enabled()) return;
    const s = await read();
    const jobs = [refreshEntitlements, flush, syncSettings];
    if (!s.update || Date.now() - s.update.checkedAt > 6 * 3600000) jobs.unshift(checkUpdate);
    for (const job of jobs) {
      try { await job(); } catch (e) { console.warn('server', job.name, e); }
    }
  }

  // всё, что пригодится для разбора проблемы (копируется из popup)
  async function diagnostics() {
    const s = await read();
    const d = await chrome.storage.local.get(['rotator', 'badges', 'drops', 'settings']);
    const b = d.badges || {}, dr = d.drops || {};
    return {
      version: version(), at: new Date().toISOString(),
      settings: d.settings || {},
      rotator: d.rotator || {},
      badges: { current: b.current, progress: b.progress, ownedCount: Object.keys(b.owned || {}).length },
      drops: { current: dr.current, progress: dr.progress, campaigns: (dr.catalog || []).map(c => ({ key: c.key, slug: c.slug, remainMin: c.remainMin })) },
      events: (s.queue || []).slice(-100),
      debugLog: s.debugLog || [],
    };
  }

  root.Server = { enabled, checkUpdate, refreshEntitlements, quotaCheck, record, flush, syncSettings, periodic, diagnostics };
})(self);
