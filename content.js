(() => {
  'use strict';
  if (window.__streakRotatorLoaded) return;
  window.__streakRotatorLoaded = true;

  const C = window.BadgeCore;
  const TAG = '[Rotator]';

  // ---------- Тексты (при необходимости правьте здесь) ----------
  const SAVE_RE = [/сохран\S*\s+(вашу\s+)?серию/i, /save\s+(your\s+)?(watch\s+)?streak/i];
  const STREAK_RE = [/серия\s+просмотров/i, /watch\s+streak/i];
  // «Ваша серия просмотров: 52» в панели баллов канала
  const PANEL_STREAK_RE = [/ваша\s+серия\s+просмотров[:\s]*(\d+)/i, /your\s+watch\s+streak[:\s]*(\d+)/i];
  // Тост: «Ваша серия из 4 трансляций с vonshia сохранена!» / «серия продлена»
  const EXTENDED_RE =
    /сери[яию]\s[^.!]{0,80}?(продлен\S*|сохранен\S*)|streak[^.!]{0,80}(extended|continued|saved|kept)/i;
  // «Ваша серия из 18 трансляций на канале wafelko_chan прервалась!»
  const noteRe = () => /сери[яи]\s+из\s+(\d+)\s+трансляци\S*\s+на\s+канале\s+([^\s!]+)\s+прервалась/gi;
  const SHOW_MORE_RE = /показать ещ[её]|show more/i;
  // События у баллов канала: «Вы достигли серии из 25 трансляций», плашка «Достигнута серия трансляций: 25!»
  const STATUS_RE = /сери[ия]\s+из\s+(\d+)\s+трансляци|streak\s+of\s+(\d+)/i;
  const CALLOUT_RE = /серия\s+трансляций:\s*(\d+)|stream\s+streak[:\s]+(\d+)/i;
  const AUTHOR = 'quantum075';       // канал автора расширения (низший приоритет, раз в день, только в эфире)
  const NO_GAIN_RELOAD_MS = 3 * 60000; // бейдж: нет прироста минут — обновить страницу

  const CHAT_SEL =
    '.chat-room, [data-test-selector="chat-room-component-layout"], .chat-scrollable-area__message-container, [role="log"]';
  const CLICKABLE = 'a, button, [role="button"]';
  const BADGE_BTN = '[data-a-target="chat-badge-carousel-badge-icon"]';
  const BADGE_MENU = '.chat-identity-menu';
  const VIEWERS = '[data-a-target="animated-channel-viewers-count"]';

  const RESERVED = new Set([
    'directory', 'videos', 'settings', 'inventory', 'drops', 'wallet', 'subscriptions',
    'friends', 'messages', 'downloads', 'jobs', 'turbo', 'store', 'prime', 'search', 'u',
    'p', 'popout', 'moderator', 'dashboard', 'broadcast', 'team', 'event', 'clip',
    'following', 'login', 'signup', 'payments', 'privacy', 'legal', 'embed',
  ]);
  // вторые сегменты адреса, которые всё ещё «страница канала»: /vonshia/home и т.п.
  const CH_SUB = new Set(['home', 'about', 'schedule', 'videos', 'clips', 'chat', 'collections', 'past-broadcasts', 'squad', 'store', 'shop', 'support']);

  const ACTS = ['streaks', 'badges', 'drops'];
  const DROPS_SCAN_EVERY = 6 * 3600000;
  // Признаки эфира (по живой разметке): «Не в сети» на странице офлайн-канала и «В ЭФИРЕ» у аватара
  const OFFLINE_SEL = '.channel-status-info--offline';
  const LIVE_IND_SEL = '.tw-channel-status-text-indicator';
  const VOD_SEL = '[data-a-target="player-seekbar"], [data-a-target="player-seekbar-current-time"], .seekbar-interaction-area';
  const DEFAULTS = {
    watchMinutes: 7, checkMinutes: 5, cooldownMinutes: 60,
    autoClaim: true, useNotifications: true, returnHome: true,
    orderMode: 'save-first', supportAuthor: true, debug: false,
    activities: { streaks: true, badges: false, drops: false }, // что делать в этой вкладке
    priority: ['streaks', 'badges', 'drops'],                    // выше — важнее
  };
  function loadSettings(raw) {
    const s = { ...DEFAULTS, ...(raw || {}) };
    s.activities = { ...DEFAULTS.activities, ...((raw && raw.activities) || {}) };
    const pr = (Array.isArray(s.priority) ? s.priority : []).filter((a, i, arr) => ACTS.includes(a) && arr.indexOf(a) === i);
    s.priority = [...pr, ...ACTS.filter(a => !pr.includes(a))];
    return s;
  }
  const NOTE_CHECK_MS = 20 * 60000;
  const emptyState = () => ({
    tabId: null, phase: 'idle', channel: null, key: null, label: '',
    watchStart: 0, startPage: '', page: null,
    src: '', kind: '', baseline: null, tries: 0, lastCheck: 0, sbSeen: null, sbMiss: 0, sbCheck: 0, sigBase: null, offSince: 0,
    authorAt: 0, authorPrevAt: 0, nextAuthorCheck: 0,
    nextSearchAt: 0, nextNoteCheck: 0,
    done: {}, noteDone: {}, log: [],
  });

  const store = chrome.storage.local;
  const pageLoadAt = Date.now();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  let myTabId = null;
  let settings = { ...DEFAULTS };
  let state = emptyState();
  let bs = C.emptyBadges();
  let ds = C.emptyDrops();        // дропсы: каталог кампаний, выбор, прогресс
  let lastActivity = null;        // чем занят движок прямо сейчас (для виджета)
  let home = null;
  let streaks = {};                   // { login: { login, avatar, streak, ext, lastAt } }
  let prefs = { order: [], excluded: {} }; // порядок стримеров и исключения
  let liveSig = null;
  let extendedSeen = null;
  let navigating = false;
  let busy = false;
  let lastExpandAt = 0;
  let lastSyncCall = 0;

  const isActive = () => myTabId !== null && state.tabId === myTabId;
  const save = () => store.set({ rotator: state });
  const who = () => state.channel || state.label || '?';

  function pushLog(msg) {
    const t = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    state.log = [...(state.log || []).slice(-14), `${t} ${msg}`];
    console.log(TAG, msg);
  }

  async function waitFor(fn, timeout, step = 300) {
    const t0 = Date.now();
    for (;;) {
      let v = null;
      try { v = fn(); } catch {}
      if (v) return v;
      if (Date.now() - t0 >= timeout) return null;
      await sleep(step);
    }
  }
  // ---------- События для сервера, отладка, лимиты тарифа (см. server.js) ----------
  function emit(type, data) {
    try {
      const p = chrome.runtime.sendMessage({ type: 'event', event: { type, ts: Date.now(), data: data || {} } });
      if (p && p.catch) p.catch(() => {});
    } catch {}
  }
  // подробные логи — только при включённой настройке
  function dbg(tag, data) {
    if (!settings.debug) return;
    console.log(TAG, 'DBG', tag, data);
    emit('debug', { tag, path: location.pathname, ...data });
  }
  // не нашли что-то на странице: всегда, но не чаще раза в 10 минут на каждую причину
  const errAt = {};
  function parseError(what, data) {
    const t = Date.now();
    if (t - (errAt[what] || 0) < 600000) return;
    errAt[what] = t;
    console.warn(TAG, 'parse', what, data);
    emit('parse_error', { what, path: location.pathname, ...data });
  }
  const quotaCache = {};
  async function quota(kind) {
    const c = quotaCache[kind];
    if (c && Date.now() - c.at < 60000) return c.ok;
    let ok = true, reason = '';
    try {
      const r = await chrome.runtime.sendMessage({ type: 'quota-check', kind });
      if (r && r.allowed === false) { ok = false; reason = r.reason || ''; }
    } catch {}
    if (!ok && (!c || c.ok)) { pushLog(`Лимит тарифа (${kind}): ${reason}`); await save(); }
    quotaCache[kind] = { ok, at: Date.now() };
    return ok;
  }

  function go(url) {
    dbg('nav', { to: url, act: lastActivity });
    navigating = true;
    setTimeout(() => { navigating = false; }, 15000);
    location.assign(new URL(url, location.origin).href);
  }
  function pressEscape() {
    const t = document.activeElement || document.body;
    for (const type of ['keydown', 'keyup']) {
      t.dispatchEvent(new KeyboardEvent(type, { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
    }
  }

  // ---------- Адреса ----------
  function channelFromPath(path) {
    const s = String(path || '').split('/').filter(Boolean);
    if (!s.length) return null;
    const l = s[0];
    if (!/^[A-Za-z0-9_]{3,25}$/.test(l) || RESERVED.has(l.toLowerCase())) return null;
    if (s.length === 1 || (s.length === 2 && CH_SUB.has(s[1].toLowerCase()))) return l.toLowerCase();
    return null;
  }
  const pageId = path => channelFromPath(path) || String(path || '');
  const currentChannel = () => channelFromPath(location.pathname);
  function loginFromHref(href) {
    try { return channelFromPath(new URL(href || '', location.origin).pathname); } catch { return null; }
  }

  // ---------- Эфир ----------
  const isOfflinePage = () => !!document.querySelector(OFFLINE_SEL);
  // Прямой эфир: страница канала, нет «Не в сети» и перемотки (VOD), и есть «В ЭФИРЕ» у этого канала,
  // счётчик зрителей или просто играющее видео. Само по себе видео на офлайн-странице (VOD) не считается.
  function isLiveStream() {
    const login = currentChannel();
    if (!login || isOfflinePage() || document.querySelector(VOD_SEL)) return false;
    for (const ind of document.querySelectorAll(LIVE_IND_SEL)) {
      const a = ind.closest('a[href]');
      if (a && loginFromHref(a.getAttribute('href')) === login) return true;
    }
    if (document.querySelector(VIEWERS)) return true;
    const v = document.querySelector('video');
    return !!(v && !v.paused && v.readyState >= 2);
  }

  // ---------- Старт / стоп / «домой» ----------
  async function ensureHome() {
    if (home && home.tabId === myTabId && isActive()) return;
    home = { tabId: myTabId, url: location.href };
    await store.set({ home });
  }
  async function startRotation() {
    if (myTabId === null) return;
    await ensureHome();
    state = { ...state, tabId: myTabId, phase: 'idle', channel: null, key: null, label: '',
              nextSearchAt: Date.now(), nextNoteCheck: 0 };
    pushLog('Запущено');
    await save();
  }
  async function stopRotation() {
    state.tabId = null;
    state.phase = 'idle';
    state.channel = null;
    pushLog('Остановлено');
    await save();
  }
  // возвращаемся на канал, с которого начали
  async function goHome() {
    if (!settings.returnHome || !home || home.tabId !== myTabId) return false;
    let t;
    try { t = new URL(home.url); } catch { return false; }
    if (pageId(t.pathname) === pageId(location.pathname)) return false;
    pushLog(`Возврат на исходную страницу: ${t.pathname}`);
    await save();
    go(home.url);
    return true;
  }

  // ---------- Боковая панель ----------
  function kindOf(text) {
    if (SAVE_RE.some(r => r.test(text))) return 'save';
    if (STREAK_RE.some(r => r.test(text))) return 'streak';
    return null;
  }
  function visibleLeft(el, maxLeft = 380) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.left < maxLeft;
  }
  const CARD_SEL = 'a[data-test-selector="followed-channel"], a.side-nav-card__link';
  const sidebarLinks = () => [...document.querySelectorAll(CARD_SEL)];

  // раскрываем все «Показать ещё» (и в «Для вас», и в отслеживаемых)
  async function expandSidebar() {
    for (let round = 0; round < 6; round++) {
      const btns = [...document.querySelectorAll('button')].filter(b => {
        const t = (b.textContent || '').trim();
        return t.length < 30 && SHOW_MORE_RE.test(t) && !b.closest('main') && visibleLeft(b);
      });
      if (!btns.length) break;
      btns.forEach(b => b.click());
      await sleep(900);
    }
  }

  // Всё слева, что похоже на «серию»: карточки каналов и верхний блок «Сохраните вашу серию…»
  function scanSidebar(ignoreOnly = false) {
    const found = new Map();
    let n = 0, idx = 0;
    for (const el of document.querySelectorAll(CLICKABLE)) {
      if (el.closest('main')) continue;
      const text = el.textContent || '';
      if (!text || text.length > 300) continue;
      const kind = kindOf(text);
      if (!kind || !visibleLeft(el)) continue;
      if ([...el.querySelectorAll(CLICKABLE)].some(c => kindOf(c.textContent || ''))) continue; // самый вложенный

      const a = el.tagName === 'A' ? el : el.closest('a');
      const href = a ? a.getAttribute('href') : null;
      const login = href ? loginFromHref(href) : null;
      let path = null;
      try { path = href ? new URL(href, location.origin).pathname : null; } catch {}
      const key = login || (path ? `href:${path}` : `el:${n++}`);
      const isCard = !!(a && a.matches(CARD_SEL));

      // аватар, зрители, номер серии (если он написан на карточке)
      const img = el.querySelector('img');
      const avatar = img ? (img.currentSrc || img.src || '') : '';
      const clean = text.replace(/(?:сохран\S*\s+)?(?:вашу\s+)?серию?\s+просмотров(?::\s*\d+)?/ig, ''); // число — только после двоеточия
      const ls = el.querySelector('[data-a-target="side-nav-live-status"]');
      const viewers = C.parseViewers(ls ? ls.textContent : clean);
      const sm = text.match(/серия\s+просмотров:\s*(\d+)/i);
      const streakN = sm ? parseInt(sm[1], 10) : null;

      const prev = found.get(key);
      if (prev && !(prev.kind !== 'save' && kind === 'save')) continue;
      found.set(key, { key, login, href, el, kind, isCard, src: 'sidebar', index: prev ? prev.index : idx++, avatar, viewers, streakN });
    }
    const out = [...found.values()];
    out.sort((x, y) => (x.kind === 'save' ? 0 : 1) - (y.kind === 'save' ? 0 : 1) || x.index - y.index);
    return out;
  }

  // «Скорее всего продлена»: пропал значок у карточки или пропал канал в верхнем блоке
  function sidebarSignal() {
    if (!state.key || /^(el|note):/.test(state.key)) return false;
    const hit = scanSidebar(true).find(i => i.key === state.key);
    if (hit) { state.sbSeen = hit.isCard ? 'card' : 'promo'; return false; }
    if (!state.sbSeen) return false;
    if (state.sbSeen === 'promo') return sidebarLinks().length > 0;
    const card = sidebarLinks().find(a => loginFromHref(a.getAttribute('href')) === state.channel);
    return !!card && !kindOf(card.textContent || '');
  }

  // ---------- Уведомления (прерванные серии) ----------
  function notifButton() {
    const btns = [...document.querySelectorAll('button, [role="button"]')];
    const label = b => (b.getAttribute('aria-label') || '').trim();
    let b = btns.find(x => /^(открыть уведомления|закрыть уведомления|уведомления|open notifications|notifications)$/i.test(label(x)));
    if (!b) b = btns.find(x => /уведомлен|notification/i.test(label(x)) && !/настрой|setting|прочит|read/i.test(label(x)));
    if (!b) {
      const t = document.querySelector('[data-a-target="notifications-toggle"], [data-test-selector="onsite-notifications-toggle-button"]');
      b = t ? (t.closest('button') || t) : null;
    }
    return b || null;
  }
  function parseNotifications() {
    const text = document.body.innerText || '';
    const out = [];
    const seen = new Set();
    for (const m of text.matchAll(noteRe())) {
      const name = m[2];
      if (!/^[A-Za-z0-9_]{3,25}$/.test(name)) continue;
      const login = name.toLowerCase();
      if (seen.has(login)) continue;
      const tail = text.slice(m.index + m[0].length, m.index + m[0].length + 300);
      const a = tail.match(/(\d+)\s*(секунд|мин|час|ч\b|дн|день|нед|мес)\S*\s+назад/i);
      let ageMs = null;
      if (a) {
        const v = parseInt(a[1], 10);
        const u = a[2].toLowerCase();
        if (u.startsWith('сек')) ageMs = v * 1000;
        else if (u.startsWith('мин')) ageMs = v * 60000;
        else if (u.startsWith('ч')) { if (v >= 24) continue; ageMs = v * 3600000; }
        else continue; // дни и больше — окно в 24 часа закрыто
      }
      seen.add(login);
      out.push({ login, ageMs });
    }
    return out;
  }
  async function readNotifications() {
    const btn = notifButton();
    if (!btn) { pushLog('Кнопка уведомлений не найдена'); parseError('notifications-button'); return []; }
    const wasOpen = btn.getAttribute('aria-expanded') === 'true';
    if (!wasOpen) btn.click();
    let list = [];
    for (let i = 0; i < 10; i++) {
      await sleep(400);
      list = parseNotifications();
      if (list.length && i >= 2) break;
    }
    if (!wasOpen) { btn.click(); await sleep(300); }
    return list;
  }
  function noteCandidates(list) {
    const now = Date.now();
    const out = [];
    for (const n of list) {
      const h = state.noteDone[n.login];
      if (h) {
        if (n.ageMs == null) continue;
        if (now - n.ageMs <= h + 3600000) continue; // уже отрабатывали это уведомление
      }
      if (state.done[n.login]) continue;
      out.push({ key: `note:${n.login}`, login: n.login, href: null, el: null, kind: 'note', src: 'note' });
    }
    return out;
  }

  // ---------- Счётчик серии ----------
  // События серии у баллов канала (разметка проверена по живому HTML):
  //  • [role=status] внутри community-points-summary: «Вы достигли серии из 25 трансляций»
  //  • значок 🔥 (.ws-background / .watch-streak-tilt-shake) на время подсвечивается и показывает новое число
  //  • плашка в чате «Достигнута серия трансляций: 25!»
  function readStreakSignal() {
    const root = document.querySelector('[data-test-selector="community-points-summary"]');
    if (root) {
      const st = root.querySelector('[role="status"]');
      const m = st && (st.textContent || '').match(STATUS_RE);
      if (m) return { n: +(m[1] || m[2]), kind: 'status' };
      const v = root.querySelector('.ws-background [data-test-selector="copo-balance-string"]');
      if (v) {
        const n = parseInt((v.textContent || '').replace(/\D/g, ''), 10);
        return { n: isNaN(n) ? null : n, kind: 'pill' };
      }
      if (root.querySelector('.watch-streak-tilt-shake')) return { n: null, kind: 'pill' };
    }
    const co = document.querySelector('[data-test-selector="chat-private-callout__hover-container"]');
    if (co) {
      const m = (co.textContent || '').match(CALLOUT_RE);
      if (m) return { n: +(m[1] || m[2]), kind: 'callout' };
    }
    return null;
  }
  const sigKey = s => (s ? `${s.kind}:${s.n}` : null);

  // Панель баллов: «Ваша серия просмотров: N»
  function parseStreak() {
    const t = document.body.innerText || '';
    for (const re of PANEL_STREAK_RE) {
      const m = t.match(re);
      if (m) return parseInt(m[1], 10);
    }
    return null;
  }
  function pointsButtons() {
    const root = document.querySelector('[data-test-selector="community-points-summary"]');
    let btns = root ? [...root.querySelectorAll('button')] : [];
    btns = btns.filter(b => !b.matches('.claimable-bonus__icon') && !b.querySelector('.claimable-bonus__icon'));
    if (!btns.length) {
      btns = [...document.querySelectorAll('button[aria-label*="Баллы" i], button[aria-label*="баллов" i], button[aria-label*="Channel Points" i]')];
    }
    return btns;
  }
  async function readStreak() {
    let n = parseStreak();
    if (n !== null) return n; // панель уже открыта
    for (const btn of pointsButtons()) {
      btn.click();
      for (let i = 0; i < 5 && n === null; i++) { await sleep(300); n = parseStreak(); }
      if (n !== null) {
        btn.click(); // закрываем
        await sleep(250);
        if (parseStreak() !== null) pressEscape();
        return n;
      }
      if (btn.getAttribute('aria-expanded') === 'true') btn.click(); else pressEscape();
      await sleep(200);
    }
    return null;
  }

  // ---------- Баллы канала и воспроизведение ----------
  function claimBonus() {
    const icon = document.querySelector('.claimable-bonus__icon');
    if (icon) { (icon.closest('button') || icon).click(); return; }
    const b = document.querySelector('button[aria-label="Claim Bonus"], button[aria-label="Получить бонус"]');
    if (b) b.click();
  }
  function ensurePlaying() {
    const gate = document.querySelector(
      '[data-a-target="player-overlay-mature-accept"], [data-a-target="content-classification-gate-overlay-start-watching-button"]'
    );
    if (gate) gate.click();
    const v = document.querySelector('video');
    if (v && v.paused && !v.ended && v.readyState > 0) {
      const p = v.play();
      if (p && p.catch) p.catch(() => { v.muted = true; v.play().catch(() => {}); });
    }
  }

  // ======================= СЕРИИ =======================
  // ---------- Список стримеров и их серии ----------
  let stChain = Promise.resolve();
  function stPatch(fn) {
    stChain = stChain.then(async () => {
      const d = await store.get('streaks');
      const cur = d.streaks || {};
      fn(cur);
      const keys = Object.keys(cur);
      if (keys.length > 200) keys.sort((a, b) => (cur[b].lastAt || 0) - (cur[a].lastAt || 0)).slice(200).forEach(k => delete cur[k]);
      streaks = cur;
      await store.set({ streaks: cur });
    }).catch(e => console.warn(TAG, e));
    return stChain;
  }
  // info: { avatar, streak, extInc } — extInc: серию продлило расширение
  function recordStreak(login, info) {
    if (!login) return Promise.resolve();
    return stPatch(x => {
      const e = x[login] || (x[login] = { login, avatar: '', streak: 0, ext: 0, lastAt: 0 });
      if (info.avatar) e.avatar = info.avatar;
      if (info.streak != null && info.streak > 0) e.streak = info.streak;
      if (info.extInc) { e.ext = (e.ext || 0) + 1; e.lastExtAt = Date.now(); }
      e.lastAt = Date.now();
    });
  }
  // запоминаем аватары и номера серий, которые видим в панели
  function noteSightings(items) {
    const need = items.filter(i => i.login && (i.avatar || i.streakN) && (() => {
      const e = streaks[i.login];
      return !e || (i.avatar && e.avatar !== i.avatar) || (i.streakN && e.streak !== i.streakN);
    })());
    if (!need.length) return;
    void stPatch(x => {
      for (const i of need) {
        const e = x[i.login] || (x[i.login] = { login: i.login, avatar: '', streak: 0, ext: 0, lastAt: 0 });
        if (i.avatar) e.avatar = i.avatar;
        if (i.streakN) e.streak = i.streakN;
        e.lastAt = Date.now();
      }
    });
  }

  // info: { n, ext } — известное число серии и факт продления (попадёт в список стримеров)
  async function finish(reason, info) {
    const now = Date.now();
    if (state.key) state.done[state.key] = now;
    if (state.channel) state.done[state.channel] = now;
    pushLog(`${who()}: ${reason}`);
    if (info && state.channel) await recordStreak(state.channel, { streak: info.n, extInc: info.ext });
    emit(info && info.ext ? 'streak_extended' : 'streak_attempt', { channel: state.channel, reason, streak: info ? info.n : null });
    state.phase = 'idle';
    state.channel = null;
    state.key = null;
    state.nextSearchAt = now + 3000;
    await save();
  }

  async function beginWatch(c) {
    const now = Date.now();
    // серия прерывает бейдж: он продолжится после, шаг сбрасываем на возврат к каналу
    if (bs.current && bs.current.step !== 'goto') await bsPatch(x => { if (x.current) x.current.step = 'goto'; });

    state.phase = 'watching';
    state.key = c.key;
    state.src = c.src || '';
    state.kind = c.kind || '';
    state.channel = c.login || null;
    state.label = c.login || 'верхний блок «Сохраните серию»';
    state.watchStart = now;
    state.baseline = null; state.tries = 0; state.lastCheck = 0; state.offSince = 0;
    state.sbSeen = null; state.sbMiss = 0; state.sbCheck = 0;
    state.startPage = pageId(location.pathname);
    extendedSeen = null;
    liveSig = null;

    let url = null;
    if (c.href) url = new URL(c.href, location.origin).href;
    else if (c.login) url = `https://www.twitch.tv/${c.login}`;
    state.page = url && pageId(new URL(url).pathname) === state.startPage ? state.startPage : null;
    // при SPA-переходе сигнал, уже висящий на странице, не считаем новым
    state.sigBase = url && state.page === null ? null : sigKey(readStreakSignal());

    if (c.src === 'note') state.noteDone[c.login] = now;
    if (c.src === 'author') { state.authorPrevAt = state.authorAt || 0; state.authorAt = now; } // попытка «на сегодня» засчитана
    if (!url) state.done['el-block'] = now; // нажатие на элемент без ссылки: не повторять сразу

    const why = c.kind === 'save' ? 'сохранить серию' : c.kind === 'note' ? 'серия прервалась (уведомление)'
      : c.kind === 'author' ? 'канал автора расширения' : 'серия просмотров';
    pushLog(`→ ${state.label} (${why})`);
    await save();
    if (c.login) await recordStreak(c.login, { avatar: c.avatar, streak: c.streakN });

    if (url) { if (state.page === null) go(url); }
    else if (c.el) c.el.click(); // SPA-переход: смену адреса заметит watchStep
  }

  async function watchStep(now) {
    const pid = pageId(location.pathname);

    // ждём, пока переход состоится
    if (state.page === null) {
      if (pid !== state.startPage) {
        state.page = pid;
        state.channel = state.channel || currentChannel();
        state.watchStart = now;
        state.sbSeen = null; state.sbMiss = 0;
        await save();
      } else if (now - state.watchStart > 20000) {
        await finish('не удалось перейти');
      }
      return;
    }
    if (pid !== state.page) {
      // пользователь (или рейд) увёл вкладку — обратно не тянем: этот канал в паузу
      pushLog(`Вкладка ушла с ${who()} — не возвращаю, ищу дальше`);
      if (state.key) state.done[state.key] = now;
      if (state.channel) state.done[state.channel] = now;
      dbg('series-left', { channel: state.channel });
      state.phase = 'idle'; state.channel = null; state.key = null; state.nextSearchAt = now + 30000;
      await save();
      return;
    }

    ensurePlaying();
    const watched = now - state.watchStart;

    // 1) события «серия продлена»: тост, статус у баллов, значок 🔥, плашка «Достигнута серия»
    if (extendedSeen) {
      const e = extendedSeen; extendedSeen = null;
      await finish('серия сохранена (тост) ✔', { n: e.n, ext: true });
      return;
    }
    const sig = liveSig || readStreakSignal();
    liveSig = null;
    if (sig && sigKey(sig) !== state.sigBase) {
      await finish(`серия продлена ✔ (${sig.kind}${sig.n ? ': ' + sig.n : ''})`, { n: sig.n, ext: true });
      return;
    }

    // 2) офлайн. VOD засчитывается только для восстановления серии («Сохраните», уведомление)
    const vodOk = state.kind === 'save' || state.kind === 'note';
    const refundAuthor = () => {
      if (state.src === 'author') { state.authorAt = state.authorPrevAt || 0; state.nextAuthorCheck = now + 30 * 60000; }
    };
    if (!vodOk && watched > 8000 && isOfflinePage()) {
      refundAuthor();
      await finish('стрим не в сети');
      return;
    }
    const v = document.querySelector('video');
    const playing = !!(v && !v.paused && v.readyState >= 2);
    if (!isLive() && !(vodOk && playing)) {
      if (!state.offSince) state.offSince = now;
      else if (now - state.offSince > 45000) {
        refundAuthor();
        await finish('на странице нет стрима и видео');
        return;
      }
    } else state.offSince = 0;

    // 3) число в панели баллов «Ваша серия просмотров: N» (запасной способ и данные для списка)
    const interval = state.baseline == null ? 20000 : 60000;
    let n = null;
    if (watched >= 15000 && now - (state.lastCheck || 0) >= interval && !(state.baseline == null && state.tries >= 4)) {
      state.lastCheck = now;
      if (state.baseline == null) state.tries++;
      n = await readStreak();
      if (n === null && state.baseline == null && state.tries >= 4) {
        pushLog(`${who()}: число серии в панели не найдено (кнопок баллов: ${pointsButtons().length}), жду сигнал/таймер`);
        parseError('points-panel', { buttons: pointsButtons().length });
        await save();
      }
    }
    if (n !== null) {
      if (state.baseline == null) {
        state.baseline = n;
        pushLog(`${who()}: серия сейчас ${n}`);
        await save();
        await recordStreak(state.channel, { streak: n });
      } else if (n > state.baseline && n - state.baseline <= 3) {
        await finish(`серия ${state.baseline} → ${n} ✔ (панель)`, { n, ext: true });
        return;
      }
    }

    // 4) «скорее всего»: значок пропал в боковой панели (два замера подряд)
    if (watched >= 60000 && now - (state.sbCheck || 0) >= 30000) {
      state.sbCheck = now;
      if (sidebarSignal()) {
        state.sbMiss = (state.sbMiss || 0) + 1;
        if (state.sbMiss >= 2) { await finish('значок серии пропал в боковой панели — скорее всего продлена', { n: null, ext: true }); return; }
      } else state.sbMiss = 0;
      await save();
    }

    if (watched / 60000 >= settings.watchMinutes) await finish('вышел таймер');
  }

  function prune() {
    const t = Date.now();
    const cutoff = t - settings.cooldownMinutes * 60000;
    for (const k of Object.keys(state.done)) if (state.done[k] < cutoff) delete state.done[k];
    for (const k of Object.keys(state.noteDone)) if (state.noteDone[k] < t - 3 * 86400000) delete state.noteDone[k];
  }

  // Канал автора: только если он сейчас в эфире и сегодня мы туда ещё не заходили
  async function authorCandidates() {
    const now = Date.now();
    if (now < (state.nextAuthorCheck || 0) || C.sameLocalDay(state.authorAt, now) || state.done[AUTHOR]) return [];
    state.nextAuthorCheck = now + 15 * 60000;
    let live = false;
    try { const r = await chrome.runtime.sendMessage({ type: 'live-check', login: AUTHOR }); live = !!(r && r.ok && r.live); } catch {}
    return live ? [{ key: AUTHOR, login: AUTHOR, href: null, el: null, kind: 'author', src: 'author' }] : [];
  }

  // Общий отбор кандидата: панель (в выбранном порядке), затем уведомления, затем канал автора.
  // Без раскрытия панели и перезагрузок.
  async function findSeriesCandidates() {
    prune();
    const t0 = Date.now();
    const blocked = !!state.done['el-block'];
    const ex = prefs.excluded || {};
    const all = scanSidebar();
    noteSightings(all);
    let cands = all.filter(c => !state.done[c.key] && !(c.login && state.done[c.login]) &&
      !(c.login && ex[c.login]) && !(c.key.startsWith('el:') && blocked));
    cands = C.orderSeries(cands, settings.orderMode, { order: prefs.order, streaks });
    if (!cands.length && settings.useNotifications && t0 >= (state.nextNoteCheck || 0)) {
      state.nextNoteCheck = t0 + NOTE_CHECK_MS;
      cands = noteCandidates(await readNotifications()).filter(c => !ex[c.login]);
    }
    if (!cands.length && settings.supportAuthor && !ex[AUTHOR]) cands = await authorCandidates();
    return cands;
  }

  // Поиск серий. allowReload: можно обновлять страницу (никто другой не занят — иначе без перезагрузки)
  // Возвращает true, если тик занят (начат просмотр, идёт перезагрузка или ждём прогрузки панели).
  async function seriesSearch(now, allowReload) {
    const age = now - pageLoadAt;
    if (allowReload) {
      if (age > 45000) { navigating = true; location.reload(); return true; } // свежий список
      if (age < 8000) return true;
      if (!sidebarLinks().length && age < 25000) return true;
      await expandSidebar();
    } else {
      // панель ещё грузится — ждём, а не отдаём ход менее важным занятиям
      if (age < 8000) return true;
      if (!sidebarLinks().length) return age < 25000;
      if (now - lastExpandAt > 10 * 60000) { await expandSidebar(); lastExpandAt = Date.now(); }
    }
    const cands = await findSeriesCandidates();
    if (!cands.length) {
      // пока занято менее важное занятие, проверяем чаще: у серий приоритет
      state.nextSearchAt = Date.now() + (allowReload ? settings.checkMinutes * 60000 : 60000);
      if (allowReload) pushLog(`Серий нет (каналов в панели: ${sidebarLinks().length}). Проверка через ${settings.checkMinutes} мин`);
      await save();
      return false;
    }
    if (cands[0].src !== 'author' && !(await quota('streaks'))) {
      state.nextSearchAt = Date.now() + 10 * 60000;
      await save();
      return false;
    }
    dbg('series-pick', { picked: cands[0].key, kind: cands[0].kind, all: cands.slice(0, 10).map(x => x.key) });
    await beginWatch(cands[0]);
    return true;
  }

  // ======================= БЕЙДЖИ =======================
  let bsChain = Promise.resolve();
  function bsPatch(fn) {
    bsChain = bsChain.then(async () => {
      const d = await store.get('badges');
      const cur = { ...C.emptyBadges(), ...(d.badges || {}) };
      fn(cur);
      bs = cur;
      await store.set({ badges: cur });
    }).catch(e => console.warn(TAG, e));
    return bsChain;
  }
  const prog = (x, key) => x.progress[key] || (x.progress[key] = {
    status: 'pending', days: {}, sessions: 0, extraMin: 0, nextAt: 0, lastAt: 0, lastLogin: null, fails: 0,
  });
  const setCur = patch => bsPatch(x => { if (x.current) x.current = { ...x.current, ...patch }; });

  // каталог с пересчётом условий по текущим owned
  let cvCat = null, cvOwned = null, cv = [];
  function catalogView() {
    if (cvCat !== bs.catalog || cvOwned !== bs.owned) {
      cvCat = bs.catalog; cvOwned = bs.owned;
      cv = (bs.catalog || []).map(b => C.refresh(b, bs.owned));
    }
    return cv;
  }
  const findBadge = key => catalogView().find(b => b.key === key);
  const queue = now => C.sortQueue(catalogView().filter(b =>
    C.eligible(b, { owned: bs.owned, skip: bs.skip, progress: bs.progress, now })), bs.order);
  const hasBadgeWork = now => !!bs.current || queue(now).length > 0;
  const isLive = () => isLiveStream();

  function maybeSync(now) {
    if (now - lastSyncCall < 10 * 60000) return;
    lastSyncCall = now;
    try { chrome.runtime.sendMessage({ type: 'badges-sync' }).catch(() => {}); } catch {}
  }

  let lastMenu = []; // id из последнего чтения меню (для диагностики)
  // 6.3: читаем меню бейджей. Читать только на странице канала.
  async function readOwnedMenu() {
    const btn = await waitFor(() => document.querySelector(BADGE_BTN), 20000);
    if (!btn) return { ok: false, reason: 'no-menu' };
    if (!document.querySelector(BADGE_MENU)) btn.click();
    await waitFor(() => document.querySelector('[data-badge-id]'), 12000);
    const menuShown = !!document.querySelector(BADGE_MENU);
    let nodes = [...document.querySelectorAll(`${BADGE_MENU} [data-badge-id]`)];
    if (!nodes.length) nodes = [...document.querySelectorAll('[data-badge-id]')];
    const items = nodes.map(n => {
      const img = n.querySelector('img');
      const alt = img ? img.alt || '' : '';
      return { id: n.getAttribute('data-badge-id'), title: n.getAttribute('data-badge-title') || alt,
               locked: /\(locked\)|заблокирован/i.test(alt) || /Unearned/.test((img && img.className) || '') };
    }).filter(x => x.id && !x.locked);
    const ids = [...new Set(items.map(x => x.id))];
    const titles = [...new Set(items.map(x => x.title).filter(Boolean))];
    lastMenu = ids;

    if (document.querySelector(BADGE_MENU)) { // закрываем
      (document.querySelector(BADGE_BTN) || btn).click();
      if (!(await waitFor(() => !document.querySelector(BADGE_MENU), 2000))) {
        pressEscape();
        if (!(await waitFor(() => !document.querySelector(BADGE_MENU), 2000))) { pushLog('Меню бейджей не закрылось'); await save(); }
      }
    }
    return { ok: menuShown || ids.length > 0, ids, titles };
  }

  async function mergeOwned(ids, titles = []) {
    const earned = [];
    await bsPatch(x => {
      for (const id of ids) { x.owned[id] = true; x.owned['~' + C.norm(id)] = true; }
      for (const t of titles) if (C.norm(t)) x.owned['~' + C.norm(t)] = true;
      x.ownedAt = Date.now();
      for (const b of x.catalog) {
        if (!C.ownedHas(x.owned, b.setId, b.title)) continue;
        const p = prog(x, b.key);
        const farmed = (x.current && x.current.key === b.key) || C.totalMin(p) > 0; // добыт при нас
        if (p.status !== 'earned') { p.status = 'earned'; earned.push({ b, farmed }); }
        if (x.current && x.current.key === b.key) x.current = null;
      }
    });
    for (const { b, farmed } of earned) {
      pushLog(`✔ ${b.title}: получен`);
      if (farmed) emit('badge_earned', { setId: b.setId, title: b.title });
    }
    if (earned.length) await save();
  }

  // ----- минуты: копим в памяти, пишем в storage каждые 30 с и при смене шага -----
  const newWt = (key, kind, now) => ({ key, kind, lastTick: now, lastGain: now, deadSince: 0, flushAt: now, pend: {}, sinceReload: 0, panelAt: 0 });
  let wt = newWt(null, '', 0);
  const pendSum = () => Object.values(wt.pend).reduce((s, v) => s + v, 0);
  async function flushMin() {
    const key = wt.key, kind = wt.kind, pend = wt.pend, days = Object.keys(pend);
    wt.flushAt = Date.now();
    if (!key || !days.length) return;
    wt.pend = {};
    if (kind === 'drops') {
      const sum = days.reduce((s, d) => s + pend[d], 0);
      await dsPatch(x => { if (x.current) x.current.watched = Math.round(((x.current.watched || 0) + sum) * 100) / 100; });
      return;
    }
    await bsPatch(x => {
      const p = prog(x, key);
      for (const d of days) p.days[d] = Math.round(((p.days[d] || 0) + pend[d]) * 100) / 100;
      p.lastAt = Date.now();
    });
  }
  const resetWt = () => { wt = newWt(null, '', 0); };

  // Учёт одного тика просмотра: считаем минуты, следим за эфиром
  function accountTick(now) {
    const dt = Math.min(now - wt.lastTick, 120000);
    wt.lastTick = now;
    const v = document.querySelector('video');
    const live = isLive();
    const counting = live && !(v && v.paused); // VOD на офлайн-странице минуты не даёт
    if (counting && dt > 0) {
      const d = C.utcDay(now);
      wt.pend[d] = (wt.pend[d] || 0) + dt / 60000;
      wt.lastGain = now;
    }
    if (!live) { if (!wt.deadSince) wt.deadSince = now; } else wt.deadSince = 0;
    return { counting, dt };
  }
  // выбрать другой стрим; текущий (офлайн/без прогресса) больше не предлагаем
  const reselect = c => ({
    step: 'goto', login: null, cardIndex: 0, hops: 0, reloaded: false,
    skip: [...new Set([...(c.skip || []), c.login].filter(Boolean))].slice(-30),
  });
  // 'dead' — эфир пропал больше 90 с; 'reload' / 'stalled' — нет прироста минут (обновить страницу / сменить стрим)
  function stallState(now, c) {
    if (isOfflinePage() || (wt.deadSince && now - wt.deadSince > 90000)) return 'dead';
    if (now - wt.lastGain > NO_GAIN_RELOAD_MS) return c.reloaded ? 'stalled' : 'reload';
    return null;
  }

  async function giveUp(b, msg, ms = 30 * 60000) {
    await flushMin();
    await bsPatch(x => { const p = prog(x, b.key); p.status = 'pending'; p.nextAt = Date.now() + ms; x.current = null; });
    resetWt();
    pushLog(`${b.title}: ${msg}`);
    await save();
  }
  async function markEarned(b) {
    await flushMin();
    let first = false;
    await bsPatch(x => {
      const p = prog(x, b.key);
      first = p.status !== 'earned';
      p.status = 'earned'; x.owned[b.setId] = true;
      if (x.current && x.current.key === b.key) x.current = null;
    });
    resetWt();
    if (!first) return;
    pushLog(`✔ ${b.title}: получен`);
    emit('badge_earned', { setId: b.setId, title: b.title });
    await save();
  }
  async function markUnverified(b) {
    await flushMin();
    await bsPatch(x => {
      const p = prog(x, b.key);
      p.fails = (p.fails || 0) + 1;
      p.status = p.fails >= 2 ? 'error' : 'unverified';
      p.nextAt = Date.now() + 12 * 3600000;
      x.current = null;
    });
    resetWt();
    pushLog(`${b.title}: выдача не подтверждена`);
    await save();
  }

  // ----- шаги конечного автомата -----
  async function gotoStep(b, c, now) {
    const f = b.farm;
    if (!c.login && f.channels.length) { c = { ...c, login: f.channels[0] }; await setCur({ login: c.login }); }

    if (c.login) {
      if (channelFromPath(location.pathname) === c.login) { await setCur({ step: 'check', since: now }); return; }
      await setCur({ step: 'check', since: now });
      go(`/${c.login}`);
      return;
    }

    // выбор стрима в директории категории
    const cats = f.categories;
    if (c.catIndex >= Math.max(cats.length, 1)) { parseError('directory-cards', { badge: b.setId }); await giveUp(b, 'нет живых стримов'); return; }
    const dirPath = cats.length ? `/directory/category/${cats[c.catIndex].slug}` : '/directory/all';
    if (!location.pathname.startsWith(dirPath)) {
      await setCur({ dirSince: now });
      go(dirPath);
      return;
    }
    const logins = [];
    for (const a of document.querySelectorAll('a[data-a-target="preview-card-image-link"]')) {
      const l = loginFromHref(a.getAttribute('href'));
      if (l && !logins.includes(l) && !(c.skip || []).includes(l)) logins.push(l);
    }
    if (logins.length > c.cardIndex) {
      const login = logins[c.cardIndex];
      await setCur({ login, step: 'check', since: now });
      go(`/${login}`);
      return;
    }
    if (!c.dirSince) { await setCur({ dirSince: now }); return; }
    if (now - c.dirSince > 25000) await setCur({ catIndex: c.catIndex + 1, cardIndex: 0, dirSince: 0 });
  }

  async function checkStep(b, c, now) {
    if (channelFromPath(location.pathname) !== c.login) {
      const hops = (c.hops || 0) + 1;
      if (hops > 4) { await giveUp(b, 'канал недоступен'); return; }
      await setCur(b.farm.channels.length ? { step: 'goto', hops } : { ...reselect(c), hops });
      return;
    }
    // owned свежее 5 минут — повторно меню не читаем (после прерывания серией)
    if (Date.now() - (bs.ownedAt || 0) > 5 * 60000) {
      const r = await readOwnedMenu();
      if (r.ok) await mergeOwned(r.ids, r.titles);
      else if (!c.noMenu) {
        pushLog('Войдите на Twitch или разверните чат (нет меню бейджей)');
        parseError('badge-menu', { reason: r.reason || 'no-items' });
        await save();
        await setCur({ noMenu: true });
      }
    }
    if (C.ownedHas(bs.owned, b.setId, b.title)) { await markEarned(b); return; }

    // эфир обязателен — и на канале из условий, и на выбранном в категории
    await waitFor(() => { ensurePlaying(); return isLive() || isOfflinePage(); }, Math.max(0, 15000 - (Date.now() - pageLoadAt)));
    if (!isLive()) {
      dbg('badge-offline', { login: c.login, offlineMarker: isOfflinePage() });
      if (b.farm.channels.length) { await giveUp(b, `${c.login} не в эфире`); return; }
      pushLog(`${c.login}: не в эфире, выбираю другой стрим`);
      await save();
      await setCur(reselect(c));
      return;
    }
    resetWt();
    await setCur({ step: 'watch', since: Date.now(), reloaded: false, hops: 0, extraDone: false, panelDone: false });
  }

  // ----- панель «Drops и прочее»: пишет «День завершён», когда дневная норма выполнена -----
  function dropsPanelText() {
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n, hit = null;
    while ((n = w.nextNode())) {
      if (/получайте награды|смотреть drops|watch drops|earn rewards/i.test(n.nodeValue || '')) { hit = n; break; }
    }
    if (!hit) return null;
    let best = '', el = hit.parentElement;
    for (let i = 0; i < 8 && el; i++, el = el.parentElement) {
      const t = el.innerText || el.textContent || '';
      if (t.length > 2500) break;
      best = t;
    }
    return best;
  }
  async function readDropsPanel() {
    const btn = document.querySelector('[data-a-target="drops-button"]');
    if (!btn) return null;
    const wasOpen = btn.getAttribute('aria-expanded') === 'true';
    if (!wasOpen) btn.click();
    let text = null;
    for (let i = 0; i < 8 && text === null; i++) { await sleep(300); text = dropsPanelText(); }
    if (!wasOpen) { btn.click(); await sleep(250); }
    if (text === null) return null;
    return { text, dayDone: /день\s+завершён|day\s+complete/i.test(text) };
  }

  async function watchBadgeStep(b, c, now) {
    const f = b.farm;
    if (wt.key !== b.key) { wt = newWt(b.key, 'badges', now); return; }

    if (channelFromPath(location.pathname) !== c.login) {
      await flushMin();
      const hops = (c.hops || 0) + 1;
      if (hops > 6) { await giveUp(b, 'не удаётся удержаться на канале'); return; }
      await setCur(hops > 3 && !f.channels.length ? { ...reselect(c), hops } : { step: 'goto', hops });
      resetWt();
      return;
    }

    ensurePlaying();
    const { counting, dt } = accountTick(now);
    if (counting && c.reloaded) {
      wt.sinceReload += dt;
      if (wt.sinceReload > 120000) { wt.sinceReload = 0; await setCur({ reloaded: false }); }
    }

    const st = stallState(now, c);
    if (st === 'dead') { // эфир пропал больше 90 с
      await flushMin();
      if (f.channels.length) await giveUp(b, `${c.login} не в эфире`);
      else {
        pushLog(`${c.login}: эфир закончился, выбираю другой стрим`);
        await save();
        await setCur(reselect(c));
        resetWt();
      }
      return;
    }
    if (st) { // нет прироста минут: обновляем страницу, при повторе — меняем стрим
      await flushMin();
      if (st === 'reload') {
        pushLog(`${b.title}: нет прироста минут ${NO_GAIN_RELOAD_MS / 60000} мин — обновляю страницу`);
        await save();
        await setCur({ reloaded: true });
        navigating = true;
        location.reload();
      } else {
        pushLog(`${b.title}: после обновления прироста нет — меняю стрим`);
        await save();
        await setCur(f.channels.length ? { step: 'goto', reloaded: false } : reselect(c));
        resetWt();
      }
      return;
    }

    if (now - wt.flushAt >= 30000) await flushMin();

    const p = bs.progress[b.key] || { days: {} };
    const need = f.minutes + C.BUFFER;
    const today = C.utcDay(now);
    const todayMin = (p.days[today] || 0) + (wt.pend[today] || 0);

    // Twitch пишет «День завершён» — на сегодня хватит (проверяем, когда подходим к норме)
    if (!c.panelDone && todayMin >= f.minutes - 1 && now - wt.panelAt >= 60000) {
      wt.panelAt = now;
      const dp = await readDropsPanel();
      const pslug = dp ? C.deriveSlug(dp.text) : '';
      if (dp && dp.dayDone && (!f.categories.length || f.categories.some(x => (x.slug && pslug.includes(x.slug)) || dp.text.toLowerCase().includes(x.name.toLowerCase())))) {
        await flushMin();
        await bsPatch(x => { const q = prog(x, b.key); q.days[today] = Math.max(q.days[today] || 0, need); q.multi = true; });
        pushLog(`${b.title}: Twitch пишет «день завершён» — на сегодня достаточно`);
        await save();
        await setCur({ panelDone: true });
        return;
      }
    }

    // Бейдж часто выдают раньше запаса: начиная с нормы проверяем меню раз в 2 минуты
    if (todayMin >= f.minutes && !c.noMenu && now - (wt.menuAt || 0) >= 120000) {
      wt.menuAt = now;
      const r = await readOwnedMenu();
      if (r.ok) {
        await flushMin();
        await mergeOwned(r.ids, r.titles);
        if (C.ownedHas(bs.owned, b.setId, b.title)) { resetWt(); return; }
      }
    }

    // норма на сегодня (минуты сегодняшнего дня; для повторных заходов тоже)
    const target = Math.max(need, c.blockEnd || 0);
    if (todayMin >= target) {
      await flushMin();
      const done = C.daysDone(bs.progress[b.key], need);
      if (f.days > 1 && done < f.days) {
        await bsPatch(x => {
          const q = prog(x, b.key);
          q.status = 'wait_day';
          q.nextAt = C.nextUtcDayStart(Date.now()) + 5 * 60000;
          x.current = null;
        });
        resetWt();
        pushLog(`${b.title}: день ${done}/${f.days} готов, жду следующий`);
        await save();
        return;
      }
      await setCur({ step: 'verify' });
      resetWt();
    }
  }

  async function verifyStep(b, c, now) {
    if (channelFromPath(location.pathname) !== c.login) { await setCur({ step: 'goto' }); return; } // без переходов
    const r = await readOwnedMenu();
    if (r.ok) {
      await mergeOwned(r.ids, r.titles);
      if (C.ownedHas(bs.owned, b.setId, b.title)) { await markEarned(b); return; }
    }
    await verifyFailed(b, c, r.ok);
  }

  // Бейдж не выдан. Однодневный: ещё 5 минут (выдача бывает с задержкой), дальше — как многодневный:
  // «день закрыт», вернёмся завтра. Цель на экране больше не «убегает».
  async function verifyFailed(b, c, menuOk) {
    const f = b.farm;
    const p = bs.progress[b.key] || { days: {} };
    const multi = f.days > 1 || !!p.multi || !!c.panelDone;
    if (menuOk) parseError('badge-not-in-menu', { setId: b.setId, title: b.title, menu: lastMenu.slice(0, 60) });
    if (!multi && !c.extraDone) {
      const today = C.utcDay(Date.now());
      pushLog(`${b.title}: бейджа в меню нет, смотрю ещё 5 мин`);
      await save();
      await setCur({ step: 'watch', blockEnd: Math.ceil((p.days[today] || 0)) + 5, extraDone: true });
      resetWt();
      return;
    }
    const sessions = (p.sessions || 0) + 1;
    if (sessions >= Math.max(f.days, 2) + 4) {
      await bsPatch(x => { prog(x, b.key).sessions = sessions; });
      await markUnverified(b);
      return;
    }
    await bsPatch(x => {
      const q = prog(x, b.key);
      q.sessions = sessions;
      q.status = 'wait_day';
      q.nextAt = C.nextUtcDayStart(Date.now()) + 5 * 60000;
      x.current = null;
    });
    resetWt();
    pushLog(`${b.title}: не выдан${menuOk ? '' : ' (меню недоступно)'} — вернусь завтра`);
    await save();
  }

  async function badgeStep(now) {
    let c = bs.current;
    if (!c) {
      const q = queue(now);
      if (!q.length) return;
      const b = q[0];
      await bsPatch(x => {
        x.current = {
          key: b.key, step: 'goto', login: null, catIndex: 0, cardIndex: 0, dirSince: 0,
          since: now, hops: 0, noMenu: false, blockEnd: 0, reloaded: false, extraDone: false, panelDone: false,
        };
        const p = prog(x, b.key);
        p.status = 'watching';
        p.lastAt = now;
      });
      pushLog(`🏆 ${b.title}: ${C.farmText(b)}`);
      await save();
      return;
    }
    const b = findBadge(c.key);
    if (!b || !b.farm) { await bsPatch(x => { x.current = null; }); resetWt(); return; }
    if (bs.skip[c.key]) { await giveUp(b, 'пропущен пользователем', 0); return; }
    if (C.ownedHas(bs.owned, b.setId, b.title)) { await markEarned(b); return; }

    try {
      if (c.step === 'goto') await gotoStep(b, c, now);
      else if (c.step === 'check') await checkStep(b, c, now);
      else if (c.step === 'watch') await watchBadgeStep(b, c, now);
      else if (c.step === 'verify') await verifyStep(b, c, now);
      else await setCur({ step: 'goto' });
    } catch (e) {
      console.warn(TAG, e);
      pushLog(`${b.title}: ошибка шага (${e && e.message}), пропускаю`);
      await save();
      await giveUp(b, 'пропущен до следующей попытки');
    }
  }

  // ======================= ДРОПСЫ =======================
  let dsChain = Promise.resolve();
  function dsPatch(fn) {
    dsChain = dsChain.then(async () => {
      const d = await store.get('drops');
      const cur = { ...C.emptyDrops(), ...(d.drops || {}) };
      fn(cur);
      ds = cur;
      await store.set({ drops: cur });
    }).catch(e => console.warn(TAG, e));
    return dsChain;
  }
  const dprog = (x, key) => x.progress[key] || (x.progress[key] = { status: 'pending', nextAt: 0 });
  const dsetCur = patch => dsPatch(x => { if (x.current) x.current = { ...x.current, ...patch }; });
  const dropsQueue = now => C.sortDrops(ds.catalog.filter(c =>
    C.dropEligible(c, { selected: ds.selected, progress: ds.progress, now })), ds.order);
  const anyDropSelected = () => Object.values(ds.selected).some(Boolean);
  const needDropsScan = now => !ds.scannedAt || (anyDropSelected() && now - ds.scannedAt > DROPS_SCAN_EVERY);
  const hasDropsWork = now => !!ds.current || needDropsScan(now) || dropsQueue(now).length > 0;

  // ----- разбор страницы /drops/inventory (по тексту «N% от M часов», не по классам) -----
  // Элемент-подпись прогресса: сам разбирается как «N% от …» / «a/b мин», а дочерние по отдельности — нет
  // (число часто лежит в отдельном <span>, поэтому «листья» не годятся)
  const PROG_LEAF = e => {
    const t = e.textContent || '';
    return t.length < 80 && C.parseDropProgress(t) !== null && ![...e.children].some(ch => C.parseDropProgress(ch.textContent || '') !== null);
  };
  const END_RE = /дата окончания|ends\b|expires/i;
  function leafLines(el) {
    const out = [];
    const nodes = el.children.length ? el.querySelectorAll('*') : [el];
    for (const e of nodes) {
      if (e.children.length) continue;
      const t = (e.textContent || '').replace(/\s+/g, ' ').trim();
      if (t && out[out.length - 1] !== t) out.push(t);
    }
    return out;
  }
  function scanDropsInventory() {
    const scope = document.querySelector('main') || document.body;
    const camps = new Map();
    const order = [];
    for (const leaf of [...scope.querySelectorAll('*')].filter(PROG_LEAF)) {
      const pr = C.parseDropProgress(leaf.textContent);
      // карточка награды: поднимаемся, пока внутри ровно одна подпись прогресса
      let card = leaf;
      for (let up = 0; up < 4 && card.parentElement; up++) {
        const par = card.parentElement;
        if ([...par.querySelectorAll('*')].filter(PROG_LEAF).length > 1) break;
        card = par;
      }
      // имя награды: строка перед подписью прогресса (служебные строки — «недоступна», «Подключить», числа — не в счёт)
      const noise = /недоступн|no longer|expired|^(подключить|connect)$|^\d+$/i;
      const cl = leafLines(card).filter(l => !noise.test(l));
      const pi = cl.findIndex(l => C.parseDropProgress(l));
      const name = (pi > 0 ? cl[pi - 1] : cl[cl.length - 1]) || '?';
      const gone = /недоступн|no longer|expired/i.test(card.textContent || '');

      let pct = pr.pct, totalMin = pr.totalMin, daily = null;
      if (pr.daily) { // многодневный: общий прогресс — по полосе, дней — по отметкам на ней
        const days = card.querySelectorAll('[class*="dayMarkerDot"]').length + 1;
        const bar = card.querySelector('[role="progressbar"]');
        const v = bar ? parseFloat(bar.getAttribute('aria-valuenow')) : NaN;
        pct = isFinite(v) ? Math.min(100, Math.round(v * 100) / 100) : Math.round(((pr.day - 1) + pr.watched / pr.totalMin) / days * 10000) / 100;
        totalMin = pr.totalMin * days;
        daily = { dayMin: pr.totalMin, todayDone: pr.watched >= pr.totalMin, day: pr.day, days };
      }

      // кампания: ближайший предок (или сама карточка), где есть «Дата окончания»
      let blk = card, camp = null;
      for (let up = 0; up < 14 && blk; up++, blk = blk.parentElement) {
        if (END_RE.test(blk.textContent || '')) { camp = blk; break; }
      }
      if (!camp) continue;
      let c = camps.get(camp);
      if (!c) {
        const bl = leafLines(camp);
        const di = bl.findIndex(l => END_RE.test(l));
        const title = (di > 0 ? bl[di - 1] : bl[0]) || '?';
        const flat = (camp.textContent || '').replace(/\s+/g, ' ');
        const em = flat.match(/(?:дата окончания|ends|expires)[:\s]*(.{0,60})/i);
        // игра — из ссылки «перейдите на канал участника»: /directory/category/<slug>?filter=drops
        let slug = null, dirHref = null;
        const la = camp.querySelector('a[href*="/directory/category/"]');
        if (la) {
          const m = (la.getAttribute('href') || '').match(/\/directory\/category\/([^/?#]+)/);
          if (m) { slug = decodeURIComponent(m[1]); dirHref = `/directory/category/${m[1]}?filter=drops`; }
        }
        const game = slug ? slug.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') : null;
        c = { key: C.deriveSlug(title) || title.toLowerCase(), name: title, game, slug, dirHref,
              endAt: em ? C.parseDropEnd(em[1], Date.now()) : null,
              connect: !!camp.querySelector('[data-test-selector*="connect-button"]') || /подключить/i.test(flat),
              rewards: [] };
        camps.set(camp, c);
        order.push(c);
      }
      c.rewards.push({ name, pct, totalMin, gone, daily }); // одинаковые имена бывают при разном прогрессе
    }
    const now = Date.now();
    for (const c of order) {
      c.remainMin = C.dropRemain(c.rewards);
      const open = c.rewards.filter(r => !r.gone && r.pct < 100);
      // все незавершённые награды — многодневные, и норма на сегодня выполнена: ждём завтра
      if (open.length && open.every(r => r.daily && r.daily.todayDone)) c.waitUntil = C.nextUtcDayStart(now) + 5 * 60000;
    }
    return order;
  }

  // забрать готовые награды на странице инвентаря
  function claimDropsOnPage() {
    let n = 0;
    for (const b of document.querySelectorAll('[data-test-selector="DropsCampaignInProgressRewardPresentation-claim-button"]')) { b.click(); n++; }
    if (!n) {
      for (const b of document.querySelectorAll('main button')) {
        if (/^(получить|claim)(\s+(сейчас|now))?$/i.test((b.textContent || '').trim())) { b.click(); n++; }
      }
    }
    return n;
  }

  const rewardsRendered = () => [...document.querySelectorAll('main *')].some(PROG_LEAF);
  // Сканирование без участия движка: пользователь сам открыл инвентарь
  async function passiveDropsScan() {
    if (!location.pathname.startsWith('/drops/inventory')) return;
    await sleep(3000);
    await waitFor(rewardsRendered, 25000);
    if (ds.current && ds.current.step === 'scan') return; // этим займётся движок
    const list = scanDropsInventory();
    await dsPatch(x => { x.catalog = list; x.scannedAt = Date.now(); });
    pushLog(`Дропсы: на странице найдено кампаний — ${list.length}`);
    await save();
  }

  // Результат сканирования; c — текущий шаг движка (проверка прогресса), если он есть
  async function applyScan(list, c) {
    const now = Date.now();
    let msg = `Дропсы: инвентарь просканирован, кампаний — ${list.length}`;
    await dsPatch(x => {
      x.catalog = list;
      x.scannedAt = now;
      if (!c) return;
      if (!c.key) { x.current = null; return; }
      const nc = list.find(k => k.key === c.key);
      const p = dprog(x, c.key);
      if (!nc || !(nc.remainMin > 0)) { p.status = 'done'; x.current = null; msg = `🎁 ${nc ? nc.name : c.key}: все награды получены`; }
      else if ((nc.waitUntil || 0) > now) {
        p.status = 'wait_day'; p.nextAt = nc.waitUntil; x.current = null;
        msg = `🎁 ${nc.name}: норма на сегодня выполнена, вернусь завтра`;
      }
      else if (c.startRemain != null && nc.remainMin < c.startRemain - 0.5) {
        x.current = { ...c, step: 'goto', startRemain: nc.remainMin, watched: 0, since: now, hops: 0 };
        msg = `🎁 ${nc.name}: прогресс идёт, осталось ${C.remainText(nc.remainMin)}`;
      } else { p.status = 'stalled'; p.nextAt = now + 6 * 3600000; x.current = null; msg = `🎁 ${nc.name}: прогресса нет — отложено на 6 часов`; }
    });
    pushLog(msg);
    const done = c && c.key && ds.progress[c.key] && ds.progress[c.key].status === 'done';
    if (done) emit('drop_completed', { key: c.key });
    if (!list.length && /%/.test((document.querySelector('main') || document.body).textContent || '')) parseError('drops-inventory', {});
    await save();
    resetWt();
  }

  async function dropsScanStep(c, now) {
    if (!location.pathname.startsWith('/drops/inventory')) {
      await dsetCur({ since: now });
      go('/drops/inventory');
      return;
    }
    await waitFor(rewardsRendered, 25000);
    if (claimDropsOnPage()) { emit('drop_claimed', {}); pushLog('Дропсы: забираю награду'); await save(); await sleep(2000); }
    await applyScan(scanDropsInventory(), c);
  }

  async function dropsGiveUp(camp, msg, ms = 3600000) {
    await flushMin();
    await dsPatch(x => { const p = dprog(x, camp.key); p.status = 'pending'; p.nextAt = Date.now() + ms; x.current = null; });
    resetWt();
    pushLog(`🎁 ${camp.name}: ${msg}`);
    await save();
  }

  async function dropsGoto(camp, c, now) {
    if (c.login) {
      if (channelFromPath(location.pathname) === c.login) { await dsetCur({ step: 'check', since: now }); return; }
      await dsetCur({ step: 'check', since: now });
      go(`/${c.login}`);
      return;
    }
    const path = `/directory/category/${camp.slug}`;
    if (!location.pathname.startsWith(path)) {
      await dsetCur({ dirSince: now });
      go(camp.dirHref || `${path}?filter=drops`); // только стримы с включёнными Drops
      return;
    }
    const logins = [];
    for (const a of document.querySelectorAll('a[data-a-target="preview-card-image-link"]')) {
      const l = loginFromHref(a.getAttribute('href'));
      if (l && !logins.includes(l) && !(c.skip || []).includes(l)) logins.push(l);
    }
    if (logins.length > c.cardIndex) {
      const login = logins[c.cardIndex];
      await dsetCur({ login, step: 'check', since: now });
      go(`/${login}`);
      return;
    }
    if (!c.dirSince) { await dsetCur({ dirSince: now }); return; }
    if (now - c.dirSince > 25000) await dropsGiveUp(camp, 'нет живых стримов с Drops', 60 * 60000);
  }

  async function dropsCheck(camp, c, now) {
    if (channelFromPath(location.pathname) !== c.login) {
      const hops = (c.hops || 0) + 1;
      if (hops > 4) { await dropsGiveUp(camp, 'канал недоступен'); return; }
      await dsetCur({ ...reselect(c), hops });
      return;
    }
    await waitFor(() => { ensurePlaying(); return isLive() || isOfflinePage(); }, Math.max(0, 20000 - (Date.now() - pageLoadAt)));
    if (!isLive()) {
      dbg('drops-offline', { login: c.login, offlineMarker: isOfflinePage() });
      await dsetCur({ ...reselect(c), hops: (c.hops || 0) + 1 });
      return;
    }
    resetWt();
    await dsetCur({ step: 'watch', since: Date.now(), reloaded: false, hops: 0 });
  }

  const dropsVerifyAfter = c => Math.min(30, Math.max(5, Math.ceil(c.startRemain || 10) + 1)); // минут до сверки с инвентарём

  async function dropsWatch(camp, c, now) {
    const wkey = 'drop:' + camp.key;
    if (wt.key !== wkey) { wt = newWt(wkey, 'drops', now); return; }
    if (channelFromPath(location.pathname) !== c.login) {
      await flushMin();
      const hops = (c.hops || 0) + 1;
      if (hops > 6) { await dropsGiveUp(camp, 'не удаётся удержаться на канале'); return; }
      await dsetCur({ step: 'goto', hops });
      resetWt();
      return;
    }
    ensurePlaying();
    const { counting, dt } = accountTick(now);
    if (counting && c.reloaded) {
      wt.sinceReload += dt;
      if (wt.sinceReload > 120000) { wt.sinceReload = 0; await dsetCur({ reloaded: false }); }
    }
    const st = stallState(now, c);
    if (st === 'dead' || st === 'stalled') {
      await flushMin();
      pushLog(`${c.login}: ${st === 'dead' ? 'эфир пропал' : 'прироста нет'}, выбираю другой стрим`);
      await save();
      await dsetCur(reselect(c));
      resetWt();
      return;
    }
    if (st === 'reload') {
      await flushMin();
      pushLog(`🎁 ${camp.name}: нет прироста минут — обновляю страницу`);
      await save();
      await dsetCur({ reloaded: true });
      navigating = true;
      location.reload();
      return;
    }
    if (now - wt.flushAt >= 30000) await flushMin();

    const watched = ((ds.current && ds.current.watched) || 0) + pendSum();

    // «День завершён» (многодневные дропсы): на сегодня достаточно
    if (watched >= 2 && now - wt.panelAt >= 60000) {
      wt.panelAt = now;
      const dp = await readDropsPanel();
      if (dp && dp.dayDone && (!camp.slug || C.deriveSlug(dp.text).includes(camp.slug))) {
        await flushMin();
        await dsPatch(x => {
          const p = dprog(x, camp.key);
          p.status = 'wait_day';
          p.nextAt = C.nextUtcDayStart(Date.now()) + 5 * 60000;
          x.current = null;
        });
        resetWt();
        pushLog(`🎁 ${camp.name}: «день завершён», вернусь завтра`);
        await save();
        return;
      }
    }
    if (watched >= dropsVerifyAfter(c)) { // сверяем прогресс с инвентарём
      await flushMin();
      await dsetCur({ step: 'scan' });
      resetWt();
    }
  }

  async function dropsStep(now) {
    const c = ds.current;
    if (!c) {
      if (needDropsScan(now)) {
        await dsPatch(x => { x.current = { key: null, step: 'scan', since: now }; });
        return;
      }
      const q = dropsQueue(now);
      if (!q.length) return;
      const camp = q[0];
      await dsPatch(x => {
        x.current = { key: camp.key, step: 'goto', login: null, cardIndex: 0, dirSince: 0, since: now, hops: 0,
                      reloaded: false, watched: 0, startRemain: camp.remainMin };
        dprog(x, camp.key).status = 'watching';
      });
      pushLog(`🎁 ${camp.name}${camp.game ? ` (${camp.game})` : ''}: осталось ${C.remainText(camp.remainMin)}`);
      await save();
      return;
    }
    try {
      if (c.step === 'scan') { await dropsScanStep(c, now); return; }
      const camp = ds.catalog.find(x => x.key === c.key);
      if (!camp || !ds.selected[c.key]) { await dsPatch(x => { x.current = null; }); resetWt(); return; }
      if (c.step === 'goto') await dropsGoto(camp, c, now);
      else if (c.step === 'check') await dropsCheck(camp, c, now);
      else if (c.step === 'watch') await dropsWatch(camp, c, now);
      else await dsetCur({ step: 'goto' });
    } catch (e) {
      console.warn(TAG, e);
      pushLog(`Дропсы: ошибка шага (${e && e.message}), пропускаю`);
      await dsPatch(x => { x.current = null; x.scannedAt = Date.now(); });
      resetWt();
      await save();
    }
  }

  // ======================= ЦИКЛ =======================
  // Три занятия (серии, бейджи, дропсы) с приоритетом: идём по списку сверху вниз и берём первое,
  // у которого есть работа. Более важное прерывает менее важное; когда работы нет — следующее.
  const sessionOther = () => !!(bs.current || ds.current);
  async function streaksTurn(now) {
    if (state.phase === 'watching') { await watchStep(now); return true; }
    if (now < state.nextSearchAt) return false;
    return seriesSearch(now, !sessionOther());
  }
  async function badgesTurn(now) {
    if (!hasBadgeWork(now)) return false;
    if (!bs.current && !(await quota('badges'))) return false;
    await badgeStep(now);
    return true;
  }
  async function dropsTurn(now) {
    if (!hasDropsWork(now)) return false;
    if (!ds.current && dropsQueue(now).length && !(await quota('drops'))) return false;
    await dropsStep(now);
    return true;
  }
  const TURNS = { streaks: streaksTurn, badges: badgesTurn, drops: dropsTurn };

  async function dispatch(now) {
    const order = settings.priority.filter(a => settings.activities[a]);
    for (const a of order) {
      if (!(await TURNS[a](now))) continue;
      if (lastActivity !== a) dbg('turn', { act: a, seriesPhase: state.phase, nextSearchInSec: Math.round((state.nextSearchAt - now) / 1000) });
      lastActivity = a;
      // серию, уступившую место более важному занятию, откладываем (вернёмся к ней, когда освободится)
      if (a !== 'streaks' && state.phase === 'watching') {
        pushLog(`Серия ${who()} отложена: есть более важная задача`);
        state.phase = 'idle'; state.channel = null; state.key = null; state.nextSearchAt = now;
        await save();
      }
      return;
    }
    lastActivity = null;
    // работы нет нигде — возвращаемся на исходный канал (если серии вот-вот не проверяются)
    if (!settings.activities.streaks || state.nextSearchAt - now > 30000) await goHome();
  }

  // Держим вкладку «живой»: Web Lock не даёт Chrome заморозить страницу в фоне
  let lockRelease = null, lockPending = false;
  function syncKeepalive() {
    const want = isActive();
    if (want && !lockRelease && !lockPending && navigator.locks) {
      lockPending = true;
      navigator.locks.request('streak-rotator-keepalive', () => new Promise(res => { lockRelease = res; lockPending = false; }))
        .catch(() => { lockPending = false; });
    } else if (!want && lockRelease) { lockRelease(); lockRelease = null; }
  }

  async function tick() {
    if (settings.autoClaim) claimBonus();
    syncKeepalive();
    if (busy) return;
    busy = true;
    try {
      if (!isActive()) { lastActivity = null; renderWidget(); return; }
      if (navigating) return;
      const now = Date.now();
      if (settings.activities.badges) maybeSync(now);
      await dispatch(now);
      renderWidget();
    } catch (e) { console.warn(TAG, e); }
    finally { busy = false; }
  }

  // ---------- Тост «серия сохранена/продлена» и сигналы у баллов ----------
  let sigTimer = null;
  new MutationObserver(muts => {
    if (!isActive() || state.phase !== 'watching') return;
    // сигналы живут несколько секунд — проверяем сразу после изменений (с небольшой задержкой на пачку)
    if (!sigTimer) sigTimer = setTimeout(() => { sigTimer = null; const s = readStreakSignal(); if (s) liveSig = s; }, 250);
    if (extendedSeen) return;
    for (const m of muts) {
      const nodes = m.type === 'characterData' ? [m.target] : m.addedNodes;
      for (const n of nodes) {
        const el = n.nodeType === 1 ? n : n.parentElement;
        if (!el || (el.closest && el.closest(CHAT_SEL))) continue;
        const t = n.textContent;
        if (t && t.length < 500 && EXTENDED_RE.test(t)) {
          const mm = t.match(/из\s+(\d+)\s+трансляци/i);
          extendedSeen = { n: mm ? +mm[1] : null };
          return;
        }
      }
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true });

  // ---------- Плавающая кнопка ----------
  let widget = null;
  function createWidget() {
    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;left:50%;bottom:10px;transform:translateX(-50%);z-index:2147483647;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
        .box{font:12px/1.3 system-ui,sans-serif;background:rgba(24,24,27,.92);color:#efeff1;
             border:1px solid #9147ff;border-radius:8px;padding:5px 8px;display:flex;gap:8px;align-items:center;
             box-shadow:0 2px 8px rgba(0,0,0,.4)}
        button{font:inherit;background:#9147ff;color:#fff;border:0;border-radius:5px;padding:4px 8px;cursor:pointer}
        button.stop{background:#c4302b}
      </style>
      <div class="box"><span id="s"></span><button id="b"></button></div>`;
    document.documentElement.appendChild(host);
    widget = { s: root.getElementById('s'), b: root.getElementById('b') };
    widget.b.addEventListener('click', async () => {
      if (isActive()) await stopRotation(); else await startRotation();
    });
  }

  function badgeStatusText() {
    const c = bs.current;
    const b = c && findBadge(c.key);
    if (!b || !b.farm) return null;
    const p = bs.progress[b.key] || { days: {} };
    const need = b.farm.minutes + C.BUFFER;
    const today = C.utcDay(Date.now());
    const pend = wt.key === b.key ? wt.pend : {};
    const m = Math.floor((p.days[today] || 0) + (pend[today] || 0));
    let txt = `${m}/${Math.ceil(Math.max(need, c.blockEnd || 0))} мин`;
    if (b.farm.days > 1) txt += ` · день ${Math.min(C.daysDone(p, need) + 1, b.farm.days)}/${b.farm.days}`;
    return `🏆 ${b.title} · ${txt}`;
  }

  function dropsStatusText() {
    const c = ds.current;
    if (!c) return null;
    if (c.step === 'scan') return '🎁 Дропсы: сверяю инвентарь…';
    const camp = ds.catalog.find(x => x.key === c.key);
    if (!camp) return null;
    const w = Math.floor(((c.watched || 0) + (wt.kind === 'drops' ? pendSum() : 0)));
    return `🎁 ${camp.name} · ${w}/${dropsVerifyAfter(c)} мин до сверки`;
  }

  function renderWidget() {
    if (!widget) return;
    if (!isActive()) {
      widget.s.textContent = 'Streak Rotator';
      widget.b.textContent = 'Запустить в этой вкладке';
      widget.b.className = '';
      return;
    }
    let txt = null;
    if (lastActivity === 'streaks' && state.phase === 'watching') {
      const m = Math.floor((Date.now() - state.watchStart) / 60000);
      const streak = state.baseline != null ? ` · серия ${state.baseline}` : '';
      txt = `▶ ${who()} · ${m}/${settings.watchMinutes} мин${streak}`;
    } else if (lastActivity === 'badges') txt = badgeStatusText();
    else if (lastActivity === 'drops') txt = dropsStatusText();
    if (!txt) {
      const left = Math.ceil((state.nextSearchAt - Date.now()) / 60000);
      txt = settings.activities.streaks && left > 0 ? `⏳ Задач нет, проверка серий через ${left} мин` : '⏳ Задач нет';
    }
    widget.s.textContent = txt;
    widget.b.textContent = 'Стоп';
    widget.b.className = 'stop';
  }

  // ---------- Запуск ----------
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (ch.rotator && ch.rotator.newValue) state = { ...emptyState(), ...ch.rotator.newValue };
    if (ch.settings && ch.settings.newValue) settings = loadSettings(ch.settings.newValue);
    if (ch.badges && ch.badges.newValue) bs = { ...C.emptyBadges(), ...ch.badges.newValue };
    if (ch.home) home = ch.home.newValue || null;
    if (ch.drops && ch.drops.newValue) ds = { ...C.emptyDrops(), ...ch.drops.newValue };
    if (ch.streaks) streaks = ch.streaks.newValue || {};
    if (ch.streamPrefs) prefs = { order: [], excluded: {}, ...(ch.streamPrefs.newValue || {}) };
    renderWidget();
  });

  (async () => {
    try {
      const r = await chrome.runtime.sendMessage({ type: 'whoami' });
      myTabId = r && r.tabId != null ? r.tabId : null;
    } catch (e) { console.warn(TAG, e); }
    const d = await store.get(['rotator', 'settings', 'badges', 'home', 'streaks', 'streamPrefs', 'drops']);
    state = { ...emptyState(), ...(d.rotator || {}) };
    settings = loadSettings(d.settings);
    bs = { ...C.emptyBadges(), ...(d.badges || {}) };
    ds = { ...C.emptyDrops(), ...(d.drops || {}) };
    // старые установки: сбор бейджей был отдельным переключателем
    if (!(d.settings && d.settings.activities) && bs.enabled) settings.activities.badges = true;
    home = d.home || null;
    streaks = d.streaks || {};
    prefs = { order: [], excluded: {}, ...(d.streamPrefs || {}) };
    createWidget();
    renderWidget();
    setTimeout(tick, 1500);
    setInterval(tick, 5000);
    // фоновая вкладка: таймеры страницы замедляются, поэтому нас будит background (alarms), и при возврате на вкладку
    chrome.runtime.onMessage.addListener(m => { if (m && m.type === 'tick') tick(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
    // инвентарь дропсов: сканируем, когда пользователь сам его открыл (в том числе без перезагрузки страницы)
    let lastPath = '';
    const watchPath = () => { if (location.pathname !== lastPath) { lastPath = location.pathname; passiveDropsScan(); } };
    watchPath();
    setInterval(watchPath, 2000);
  })();
  if (window.__ROTATOR_TEST__) {
    window.__rotatorTest = { isLiveStream, isOfflinePage, mergeOwned, readOwnedMenu, seriesSearch, accountTick, getWt: () => wt, scanSidebar, readStreakSignal, parseNotifications, sidebarSignal, channelFromPath,
      pageId, kindOf, noteCandidates, watchStep, findSeriesCandidates, dispatch, badgeStep, watchBadgeStep, verifyFailed, scanDropsInventory, dropsPanelText, readDropsPanel,
      hasDropsWork, dropsQueue, getBs: () => bs, setBs: v => { bs = v; store.set({ badges: v }); }, getDs: () => ds, setDs: v => { ds = v; store.set({ drops: v }); }, getAct: () => lastActivity,
      setWt: (k, kind) => { wt = newWt(k, kind, Date.now() - 5000); }, getStreaks: () => streaks,
      setCfg: (cfg, p) => { if (cfg) settings = loadSettings({ ...settings, ...cfg }); if (p) prefs = { order: [], excluded: {}, ...p }; },
      getState: () => state, setState: s => { state = s; } };
  }
})();
