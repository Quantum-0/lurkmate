importScripts('core.js', 'config.js', 'server.js');
const C = self.BadgeCore;

const LIST_HTML = 'https://www.streamdatabase.com/twitch/global-badges';
const LIST_API = 'https://api.streamdatabase.com/twitch/global-badges';
const SYNC_EVERY = 6 * 3600000;   // полная синхронизация не чаще раза в 6 часов
const RETRY_AFTER = 3600000;      // после ошибки — повтор через час
const MANUAL_GAP = 60000;         // ручной запуск — не чаще раза в минуту
const REQ_GAP = 150;              // пауза между запросами деталей

let syncing = false;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- Вкладка и очистка ----------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  // --- сервис: события, лимиты, диагностика (server.js) ---
  if (msg.type === 'event') {
    self.Server.record(msg.event).catch(e => console.warn('event', e));
    return;
  }
  if (msg.type === 'quota-check') {
    self.Server.quotaCheck(msg.kind).then(sendResponse, () => sendResponse({ allowed: true }));
    return true;
  }
  if (msg.type === 'diagnostics') {
    self.Server.diagnostics().then(sendResponse);
    return true;
  }
  if (msg.type === 'whoami') {
    sendResponse({ tabId: sender.tab ? sender.tab.id : null });
  } else if (msg.type === 'badges-sync') {
    handleSync(!!msg.manual).then(sendResponse);
    return true;
  } else if (msg.type === 'live-check') {
    liveCheck(msg.login).then(sendResponse);
    return true;
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { rotator, badges, drops, home } = await chrome.storage.local.get(['rotator', 'badges', 'drops', 'home']);
  const set = {};
  if (rotator && rotator.tabId === tabId) set.rotator = { ...rotator, tabId: null, phase: 'idle', channel: null };
  if (rotator && rotator.tabId === tabId && badges) set.badges = { ...badges, current: null };
  if (rotator && rotator.tabId === tabId && drops) set.drops = { ...drops, current: null };
  if (home && home.tabId === tabId) set.home = null;
  if (Object.keys(set).length) await chrome.storage.local.set(set);
});

// ---------- Хранилище ----------
async function patchBadges(fn) {
  const d = await chrome.storage.local.get('badges');
  const cur = { ...C.emptyBadges(), ...(d.badges || {}) };
  fn(cur);
  await chrome.storage.local.set({ badges: cur });
  return cur;
}
async function bgLog(msg) {
  const { rotator } = await chrome.storage.local.get('rotator');
  const r = rotator || {};
  const t = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  r.log = [...(r.log || []).slice(-14), `${t} ${msg}`];
  await chrome.storage.local.set({ rotator: r });
}

// ---------- Загрузка ----------
async function getText(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) { const e = new Error(`HTTP ${res.status}`); e.status = res.status; throw e; }
  return res.text();
}
async function loadListA() {
  const html = await getText(LIST_HTML);
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('нет __NEXT_DATA__');
  const data = JSON.parse(m[1]);
  const list = data && data.props && data.props.pageProps && data.props.pageProps.initialTwitchGlobalBadges;
  if (!Array.isArray(list)) throw new Error('нет initialTwitchGlobalBadges');
  return list;
}
async function loadListC() {
  const j = JSON.parse(await getText(LIST_API));
  if (!j || !Array.isArray(j.data)) throw new Error('неожиданный ответ списка');
  return j.data;
}
async function loadDetail(setId, version) {
  const url = `${LIST_API}/${encodeURIComponent(setId)}/${encodeURIComponent(version)}`;
  const j = JSON.parse(await getText(url));
  return j && j.data ? j.data : null;
}

// ---------- Синхронизация каталога (6.1) ----------
async function syncCatalog() {
  const now = Date.now();
  const b0 = { ...C.emptyBadges(), ...((await chrome.storage.local.get('badges')).badges || {}) };
  const owned = b0.owned || {};
  const prev = new Map((b0.catalog || []).map(x => [x.key, x]));

  let list, mode;
  try { list = await loadListA(); mode = 'A'; }
  catch (e) { list = await loadListC(); mode = 'C'; }

  const cands = list.filter(it => it && it.current && it.current.set_id && it.current.version &&
    (mode === 'A' ? C.listCandidate(it, now) : C.cCandidate(it)));

  const out = [];
  let errors = 0;
  for (const it of cands) {
    const setId = it.current.set_id, version = it.current.version.id;
    const key = `${setId}/${version}`;
    let detail = null;
    try { detail = await loadDetail(setId, version); }
    catch (e) { if (e.status !== 404) errors++; }
    await sleep(REQ_GAP);

    const old = prev.get(key);
    if (!detail) { if (old) out.push(C.refresh(old, owned)); continue; }
    if (old && old.updatedAt && old.updatedAt === detail.updatedAt) { out.push(C.refresh(old, owned)); continue; }

    const avs = (detail.availability || []).filter(a => (mode === 'A' ? true : C.availOk(a, now)));
    if (!avs.length) continue; // детали не подтвердили «бесплатный vanity»

    const w = mode === 'A' ? C.windowOf(it) : C.windowOf(avs[0]);
    const v = it.current.version;
    out.push(C.buildBadge({
      setId, version, title: v.title || setId, img: v.image_url_4x || v.image_url_2x || v.image_url_1x || '',
      scope: it.scope || avs[0].scope, startAt: w.startAt, endAt: w.endAt,
    }, detail, owned));
  }
  if (cands.length && errors === cands.length) throw new Error('детали бейджей недоступны');

  await patchBadges(b => {
    b.catalog = out;
    b.catalogAt = Date.now();
    b.syncTryAt = Date.now();
    b.syncError = null;
    // новая синхронизация снимает «ошибку» с бейджей
    for (const p of Object.values(b.progress)) if (p.status === 'error') { p.status = 'pending'; p.fails = 0; p.nextAt = 0; }
  });
  return out.length;
}

async function handleSync(manual) {
  if (syncing) return { ok: false, error: 'синхронизация уже идёт' };
  const now = Date.now();
  const b = { ...C.emptyBadges(), ...((await chrome.storage.local.get('badges')).badges || {}) };
  if (manual) {
    if (now - (b.syncTryAt || 0) < MANUAL_GAP) return { ok: false, error: 'не чаще раза в минуту' };
  } else {
    const fresh = b.catalogAt && now - b.catalogAt < SYNC_EVERY && !b.syncError;
    const waitRetry = b.syncError && now - (b.syncTryAt || 0) < RETRY_AFTER;
    if (fresh || waitRetry) return { ok: true, skipped: true, count: (b.catalog || []).length };
  }
  syncing = true;
  try {
    const count = await syncCatalog();
    return { ok: true, count };
  } catch (e) {
    const msg = String((e && e.message) || e);
    await patchBadges(x => { x.syncError = msg; x.syncTryAt = Date.now(); });
    await bgLog(`streamdatabase недоступен: ${msg}`);
    return { ok: false, error: msg };
  } finally { syncing = false; }
}

// ---------- В эфире ли канал (без токенов): превью стрима есть только у live-каналов ----------
// У офлайн-канала превью-адрес перенаправляет на заглушку 404_preview
async function liveCheck(login) {
  try {
    if (!/^[a-z0-9_]{3,25}$/i.test(login || '')) return { ok: false };
    const url = `https://static-cdn.jtvnw.net/previews-ttv/live_user_${login.toLowerCase()}-80x45.jpg?t=${Date.now()}`;
    const res = await fetch(url, { cache: 'no-store' });
    const type = res.headers.get('content-type') || '';
    return { ok: true, live: res.ok && !/404_preview/.test(res.url) && /image/.test(type) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// ---------- Пульс ----------
// В фоновой вкладке Chrome замедляет таймеры страницы (до раза в минуту) и может её выгрузить.
// Поэтому: будим вкладку отсюда каждые 30 с и запрещаем её автоматическую выгрузку.
async function syncAlarm() {
  const { rotator } = await chrome.storage.local.get('rotator');
  const tabId = rotator && rotator.tabId;
  if (tabId != null) {
    chrome.alarms.create('hb', { periodInMinutes: 0.5 });
    chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {});
  } else {
    chrome.alarms.clear('hb');
  }
}

chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name === 'server') {
    await self.Server.periodic();
  } else if (a.name === 'hb') {
    const { rotator } = await chrome.storage.local.get('rotator');
    if (rotator && rotator.tabId != null) chrome.tabs.sendMessage(rotator.tabId, { type: 'tick' }).catch(() => {});
  } else if (a.name === 'backup') {
    try { await saveBackup(); } catch (e) { console.warn('backup', e); }
  }
});

chrome.storage.onChanged.addListener(async (ch, area) => {
  if (area !== 'local') return;
  if (ch.rotator) {
    const nv = ch.rotator.newValue && ch.rotator.newValue.tabId;
    const ov = ch.rotator.oldValue && ch.rotator.oldValue.tabId;
    if (nv !== ov) {
      if (ov != null) chrome.tabs.update(ov, { autoDiscardable: true }).catch(() => {});
      syncAlarm();
    }
  }
  // копия в облако Chrome: через минуту после первого изменения (чтобы не писать на каждый чих)
  if (C.BACKUP_KEYS.some(k => ch[k]) && !(await chrome.alarms.get('backup'))) {
    chrome.alarms.create('backup', { delayInMinutes: 1 });
  }
});

// ---------- Резервная копия: chrome.storage.sync ----------
// Данные переживают переустановку, если расширение стоит с тем же ID (он зафиксирован ключом в манифесте)
// и в Chrome включена синхронизация. Лимиты sync: 8 КБ на запись, ~100 КБ всего — режем на куски.
const CHUNK = 3500;
async function saveBackup() {
  const l = await chrome.storage.local.get(C.BACKUP_KEYS);
  let b = C.buildBackup(l);
  let s = JSON.stringify(b);
  if (s.length > 60000) { b.streaks = {}; s = JSON.stringify(b); }          // стримеры наберутся заново
  if (s.length > 60000) { b.badges.progress = {}; s = JSON.stringify(b); }
  const n = Math.ceil(s.length / CHUNK);
  const items = { bkMeta: { n, at: Date.now(), v: 1 } };
  for (let i = 0; i < n; i++) items['bk' + i] = s.slice(i * CHUNK, (i + 1) * CHUNK);
  const old = (await chrome.storage.sync.get('bkMeta')).bkMeta;
  await chrome.storage.sync.set(items);
  const rm = [];
  for (let i = n; i < (old ? old.n : 0); i++) rm.push('bk' + i);
  if (rm.length) await chrome.storage.sync.remove(rm);
}
async function restoreBackup() {
  const m = (await chrome.storage.sync.get('bkMeta')).bkMeta;
  if (!m) return false;
  const keys = Array.from({ length: m.n }, (_, i) => 'bk' + i);
  const d = await chrome.storage.sync.get(keys);
  const bk = JSON.parse(keys.map(k => d[k] || '').join(''));
  const local = await chrome.storage.local.get(C.BACKUP_KEYS);
  await chrome.storage.local.set(C.restoreFrom(bk, local));
  return true;
}
async function restoreIfFresh() {
  try {
    const l = await chrome.storage.local.get('settings');
    if (!l.settings && await restoreBackup()) await bgLog('Данные восстановлены из облачной копии Chrome');
  } catch (e) { console.warn('restore', e); }
}
chrome.runtime.onInstalled.addListener(async () => { await restoreIfFresh(); syncAlarm(); });
chrome.runtime.onStartup.addListener(() => { syncAlarm(); });
syncAlarm();

// сервер не подключён (CONFIG.SERVER_BASE пуст) — будить worker незачем
if (self.Server.enabled()) {
  chrome.alarms.get('server').then(a => { if (!a) chrome.alarms.create('server', { delayInMinutes: 0.5, periodInMinutes: 30 }); });
}
