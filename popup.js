const C = BadgeCore;
const ACTS = ['streaks', 'badges', 'drops'];
const ACT_NAMES = { streaks: '🔥 Серии стримеров', badges: '🏆 Бейджи', drops: '🎁 Дропсы' };
const DEFAULTS = {
  watchMinutes: 7, checkMinutes: 5, cooldownMinutes: 60,
  autoClaim: true, useNotifications: true, returnHome: true,
  orderMode: 'save-first', supportAuthor: true, debug: false,
  activities: { streaks: true, badges: false, drops: false },
  priority: ['streaks', 'badges', 'drops'],
};
const $ = id => document.getElementById(id);
const NUM = ['watchMinutes', 'checkMinutes', 'cooldownMinutes'];
const BOOL = ['autoClaim', 'useNotifications', 'returnHome', 'supportAuthor', 'debug'];
const MAX_STREAMERS = 50;
const get = k => chrome.storage.local.get(k);
let tab = null;
let rotAction = null;
let dragging = false;
let lastListSig = '';

function loadSettings(raw) {
  const s = { ...DEFAULTS, ...(raw || {}) };
  s.activities = { ...DEFAULTS.activities, ...((raw && raw.activities) || {}) };
  const pr = (Array.isArray(s.priority) ? s.priority : []).filter((a, i, arr) => ACTS.includes(a) && arr.indexOf(a) === i);
  s.priority = [...pr, ...ACTS.filter(a => !pr.includes(a))];
  return s;
}

// ---------- Данные ----------
async function badgesNow() {
  const { badges } = await get('badges');
  return { ...C.emptyBadges(), ...(badges || {}) };
}
async function patchBadges(fn) { const cur = await badgesNow(); fn(cur); await chrome.storage.local.set({ badges: cur }); }
async function patchDrops(fn) {
  const { drops } = await get('drops');
  const cur = { ...C.emptyDrops(), ...(drops || {}) };
  fn(cur);
  await chrome.storage.local.set({ drops: cur });
}
async function patchPrefs(fn) {
  const { streamPrefs } = await get('streamPrefs');
  const cur = { order: [], excluded: {}, ...(streamPrefs || {}) };
  fn(cur);
  await chrome.storage.local.set({ streamPrefs: cur });
}
async function patchSettings(fn) {
  const { settings } = await get('settings');
  const cur = loadSettings(settings);
  fn(cur);
  await chrome.storage.local.set({ settings: cur });
}
const normLogin = s => String(s || '').trim().toLowerCase().replace(/^.*twitch\.tv\//, '').replace(/[/?#].*$/, '').replace(/[^a-z0-9_]/g, '');
const mergeOrder = (visible, prev) => [...visible, ...(prev || []).filter(k => !visible.includes(k))];

// ---------- Перетаскивание ----------
function sortable(container, onDone) {
  let drag = null;
  container.addEventListener('dragstart', e => {
    const it = e.target.closest && e.target.closest('.item[draggable="true"]');
    if (!it) return;
    drag = it; dragging = true;
    it.classList.add('drag');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', it.dataset.key || '');
  });
  container.addEventListener('dragover', e => {
    if (!drag) return;
    e.preventDefault();
    const after = [...container.querySelectorAll('.item:not(.drag)')].find(el => {
      const r = el.getBoundingClientRect();
      return e.clientY < r.top + r.height / 2;
    });
    if (after) container.insertBefore(drag, after); else container.appendChild(drag);
  });
  container.addEventListener('dragend', () => {
    if (!drag) return;
    drag.classList.remove('drag');
    drag = null; dragging = false;
    onDone([...container.querySelectorAll('.item')].map(i => i.dataset.key).filter(Boolean));
  });
}

async function init() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const { settings } = await get('settings');
  const s = loadSettings(settings);
  NUM.forEach(k => { $(k).value = s[k]; });
  BOOL.forEach(k => { $(k).checked = !!s[k]; });
  $('orderMode').value = s.orderMode;

  const onChange = () => patchSettings(cur => {
    NUM.forEach(k => { cur[k] = Math.max(1, parseInt($(k).value, 10) || DEFAULTS[k]); });
    BOOL.forEach(k => { cur[k] = $(k).checked; });
    cur.orderMode = $('orderMode').value;
  });
  [...NUM, ...BOOL, 'orderMode'].forEach(k => $(k).addEventListener('change', onChange));

  $('toggle').addEventListener('click', () => rotAction && rotAction());
  $('refresh').addEventListener('click', async () => {
    $('refresh').disabled = true;
    const r = await chrome.runtime.sendMessage({ type: 'badges-sync', manual: true }).catch(e => ({ ok: false, error: String(e) }));
    if (r && !r.ok) $('syncInfo').textContent = `Ошибка: ${r.error}`;
    $('refresh').disabled = false;
  });
  $('resetOrder').addEventListener('click', () => patchBadges(x => { x.order = []; }));
  $('openInv').addEventListener('click', () => { chrome.tabs.update(tab.id, { url: 'https://www.twitch.tv/drops/inventory' }); window.close(); });

  const addEx = () => {
    const l = normLogin($('exInput').value);
    if (l.length >= 3) patchPrefs(x => { x.excluded[l] = true; });
    $('exInput').value = '';
  };
  $('exAdd').addEventListener('click', addEx);
  $('exInput').addEventListener('keydown', e => { if (e.key === 'Enter') addEx(); });

  sortable($('actList'), keys => patchSettings(x => { x.priority = [...keys, ...x.priority.filter(a => !keys.includes(a))]; }));
  sortable($('badgeList'), keys => patchBadges(x => { x.order = mergeOrder(keys, x.order); }));
  sortable($('streamList'), keys => patchPrefs(x => { x.order = mergeOrder(keys, x.order); }));
  sortable($('dropsList'), keys => patchDrops(x => { x.order = mergeOrder(keys, x.order); }));

  $('diag').addEventListener('click', async () => {
    const d = await chrome.runtime.sendMessage({ type: 'diagnostics' });
    const txt = JSON.stringify(d);
    try { await navigator.clipboard.writeText(txt); $('diagInfo').textContent = 'Скопировано'; }
    catch { $('diagText').hidden = false; $('diagText').value = txt; $('diagInfo').textContent = 'Скопируйте текст ниже'; }
  });

  // резервная копия вручную
  $('bkExport').addEventListener('click', async () => {
    const l = await get(C.BACKUP_KEYS);
    const txt = JSON.stringify(C.buildBackup(l));
    $('bkText').value = txt;
    try { await navigator.clipboard.writeText(txt); $('bkInfo').textContent = 'Скопировано'; } catch { $('bkInfo').textContent = 'Выделите текст и скопируйте'; }
  });
  $('bkImport').addEventListener('click', async () => {
    try {
      const bk = JSON.parse($('bkText').value);
      if (!bk || bk.v !== 1) throw new Error('неизвестный формат');
      const l = await get(C.BACKUP_KEYS);
      await chrome.storage.local.set(C.restoreFrom(bk, l));
      $('bkInfo').textContent = 'Восстановлено';
      location.reload();
    } catch (e) { $('bkInfo').textContent = `Ошибка: ${e.message}`; }
  });

  chrome.runtime.sendMessage({ type: 'badges-sync' }).catch(() => {}); // при открытии (не чаще раза в 6 часов)
  chrome.storage.onChanged.addListener(render);
  render();
}

// ---------- Отрисовка ----------
function statusOf(b, bs, now) {
  const p = bs.progress[b.key] || {};
  if (C.ownedHas(bs.owned, b.setId, b.title) || p.status === 'earned') return ['✔ получен', 'ok'];
  if (bs.skip[b.key]) return ['пропущен', ''];
  const need = b.farm.minutes + C.BUFFER;
  if (bs.current && bs.current.key === b.key) {
    const m = Math.floor((p.days || {})[C.utcDay(now)] || 0);
    return [`сейчас: ${m}/${Math.ceil(Math.max(need, bs.current.blockEnd || 0))} мин`, ''];
  }
  if (p.status === 'error') return ['ошибка', ''];
  if (p.status === 'unverified') return ['не подтверждён', ''];
  if (p.status === 'wait_day') return ['ждёт следующий день', ''];
  if (b.startAt != null && b.startAt > now) return ['ещё не началось', ''];
  if ((p.nextAt || 0) > now) return ['ждёт эфира', ''];
  return ['в очереди', ''];
}

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

function badgeRow(b, bs, now, withSkip) {
  const row = el('div', 'item');
  row.dataset.key = b.key;
  if (withSkip) row.draggable = true;
  if (b.img) { const im = el('img'); im.src = b.img; im.alt = ''; im.draggable = false; row.appendChild(im); }
  const t = el('div', 't');
  const name = el('div', 'name', b.title); name.title = b.title;
  t.append(name, el('div', 'cond', b.farm ? C.farmText(b) : (b.reason || '')));
  row.appendChild(t);
  if (withSkip) {
    const [txt, cls] = statusOf(b, bs, now);
    const lab = el('label', 'skip');
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!bs.skip[b.key];
    cb.addEventListener('change', () => patchBadges(x => { if (cb.checked) x.skip[b.key] = true; else delete x.skip[b.key]; }));
    lab.append(cb, 'пропуск');
    row.append(el('div', 'st ' + cls, txt), lab);
  }
  return row;
}

function streamerRow(e, excluded, custom, watching) {
  const row = el('div', 'item' + (excluded ? ' excluded' : '') + (watching ? ' now' : ''));
  row.dataset.key = e.login;
  if (custom) row.draggable = true;
  const av = el('div', 'av');
  const letter = (e.login || '?')[0].toUpperCase();
  if (e.avatar) {
    const im = el('img'); im.src = e.avatar; im.alt = ''; im.draggable = false;
    im.addEventListener('error', () => { av.textContent = letter; });
    av.appendChild(im);
  } else av.textContent = letter;
  const t = el('div', 't');
  const name = el('div', 'name', (watching ? '▶ ' : '') + e.login); name.title = e.login;
  t.appendChild(name);
  const num = el('div', 'num', e.streak ? `🔥 ${e.streak}` : '—');
  if (e.ext) { const sm = el('small', '', `+${e.ext}`); sm.title = `Продлено расширением: ${e.ext}`; num.appendChild(sm); }
  const lab = el('label', 'skip');
  const cb = el('input'); cb.type = 'checkbox'; cb.checked = excluded;
  cb.addEventListener('change', () => patchPrefs(x => { if (cb.checked) x.excluded[e.login] = true; else delete x.excluded[e.login]; }));
  lab.append(cb, 'искл.');
  row.append(av, t, num, lab);
  return row;
}

function actRow(a, set) {
  const row = el('div', 'item');
  row.dataset.key = a;
  row.draggable = true;
  row.appendChild(el('div', 'grip', '≡'));
  const lab = el('label', 'row');
  lab.style.flex = '1';
  const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!set.activities[a];
  cb.addEventListener('change', () => patchSettings(x => { x.activities[a] = cb.checked; }));
  lab.append(cb, ACT_NAMES[a]);
  row.appendChild(lab);
  return row;
}

function dropRow(c, ds, now) {
  const row = el('div', 'item');
  row.dataset.key = c.key;
  row.draggable = true;
  const t = el('div', 't');
  const name = el('div', 'name', c.name); name.title = c.name;
  const sub = el('div', 'sub', [c.game || 'категория не определена', c.connect ? '⚠ аккаунт не подключён' : '', c.remainMin > 0 ? `осталось ${C.remainText(c.remainMin)}` : 'всё получено',
    c.endAt ? `до ${new Date(c.endAt).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })}` : ''].filter(Boolean).join(' · '));
  t.append(name, sub);
  const p = ds.progress[c.key] || {};
  let st = '';
  if (ds.current && ds.current.key === c.key) st = 'сейчас';
  else if (c.remainMin <= 0 || p.status === 'done') st = '✔ готово';
  else if (p.status === 'stalled') st = 'нет прогресса';
  else if (p.status === 'wait_day' || (c.waitUntil || 0) > now) st = 'ждёт завтра';
  else if (!c.slug) st = '⚠ нет категории';
  else if (ds.selected[c.key]) st = 'в очереди';
  const lab = el('label', 'skip');
  const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!ds.selected[c.key]; cb.disabled = !c.slug;
  cb.addEventListener('change', () => patchDrops(x => { x.selected[c.key] = cb.checked; if (cb.checked) { const q = x.progress[c.key]; if (q && (q.status === 'stalled' || q.status === 'pending')) q.nextAt = 0; } }));
  lab.append(cb, 'собирать');
  row.append(t, el('div', 'st' + (st.startsWith('✔') ? ' ok' : ''), st), lab);
  return row;
}

async function render() {
  if (dragging) return;
  const d = await get(['rotator', 'home', 'streaks', 'streamPrefs', 'settings', 'drops']);
  const { rotator, home } = d;
  const streaks = d.streaks || {};
  const prefs = { order: [], excluded: {}, ...(d.streamPrefs || {}) };
  const set = loadSettings(d.settings);
  const ds = { ...C.emptyDrops(), ...(d.drops || {}) };
  const bs = await badgesNow();
  const now = Date.now();
  const onTwitch = !!(tab && /^https:\/\/www\.twitch\.tv\//.test(tab.url || ''));

  // --- обновление и тариф (заполняется, когда подключён сервер) ---
  const { server } = await get('server');
  const banner = $('banner');
  banner.replaceChildren();
  const up = server && server.update;
  if (up && up.available) {
    banner.append(up.required ? 'Нужно обновить расширение: доступна версия ' : 'Доступна версия ', up.latest, ' ');
    if (/^https:\/\//.test(up.url)) { const a = el('a', '', 'скачать'); a.href = up.url; a.target = '_blank'; a.rel = 'noopener'; banner.appendChild(a); }
  }
  const ent = server && server.entitlements;
  if (ent && ent.plan) banner.append(el('div', 'muted', `Тариф: ${ent.plan}`));
  banner.hidden = !banner.childNodes.length;

  // --- статус и кнопка ---
  const running = !!(rotator && rotator.tabId != null);
  const here = running && tab && rotator.tabId === tab.id;
  const lines = [];
  if (running) {
    let what = 'Работает: ищу задачи';
    if (rotator.phase === 'watching') what = `Смотрю ${rotator.channel || rotator.label || '…'}`;
    else if (bs.current && set.activities.badges) { const b = bs.catalog.find(x => x.key === bs.current.key); if (b) what = `Бейдж: ${b.title}`; }
    else if (ds.current && set.activities.drops) { const c = ds.catalog.find(x => x.key === ds.current.key); what = c ? `Дропс: ${c.name}` : 'Дропсы: сверяю инвентарь'; }
    lines.push(what + (here ? '' : ' (в другой вкладке)'));
  } else lines.push('Остановлено');
  if (running && home && home.url) { try { lines.push(`Исходная страница: ${new URL(home.url).pathname}`); } catch {} }
  $('status').textContent = lines.join('\n');

  const btn = $('toggle');
  const anyAct = ACTS.some(a => set.activities[a]);
  if (running && (here || !onTwitch)) {
    btn.textContent = 'Остановить'; btn.className = 'stop'; btn.disabled = false;
    rotAction = async () => {
      const { rotator: r } = await get('rotator');
      await chrome.storage.local.set({ rotator: { ...r, tabId: null, phase: 'idle', channel: null } });
    };
  } else if (onTwitch && anyAct) {
    btn.textContent = 'Запустить в этой вкладке'; btn.className = ''; btn.disabled = false;
    rotAction = async () => {
      const { rotator: r } = await get('rotator');
      await chrome.storage.local.set({ home: { tabId: tab.id, url: tab.url } });
      await chrome.storage.local.set({
        rotator: {
          ...(r || {}), tabId: tab.id, phase: 'idle', channel: null, key: null, label: '',
          nextSearchAt: Date.now(), nextNoteCheck: 0,
          done: (r && r.done) || {}, noteDone: (r && r.noteDone) || {}, log: (r && r.log) || [],
        },
      });
    };
  } else {
    btn.textContent = onTwitch ? 'Отметьте хотя бы одно занятие' : 'Откройте вкладку twitch.tv';
    btn.className = ''; btn.disabled = true; rotAction = null;
  }

  $('log').textContent = ((rotator && rotator.log) || []).slice().reverse().join('\n') || '—';
  const when = bs.catalogAt ? new Date(bs.catalogAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'никогда';
  $('syncInfo').textContent = bs.syncError ? `Ошибка: ${bs.syncError}` : `Обновлено: ${when}`;

  // --- списки пересобираем только при изменении данных (иначе ломается перетаскивание) ---
  const watching = rotator && rotator.phase === 'watching' && running ? rotator.channel : null;
  const sig = JSON.stringify([bs.catalog, bs.owned, bs.skip, bs.order, bs.progress, bs.current && bs.current.key,
    streaks, prefs, set, watching, ds.catalog, ds.selected, ds.order, ds.progress, ds.current && ds.current.key, Math.floor(now / 60000)]);
  if (sig === lastListSig) return;
  lastListSig = sig;

  // занятия
  $('actList').replaceChildren(...set.priority.map(a => actRow(a, set)));

  // серии стримеров
  const custom = set.orderMode === 'custom';
  $('orderMode').value = set.orderMode;
  const pos = new Map((prefs.order || []).map((k, i) => [k, i]));
  const all = Object.values(streaks);
  all.sort((a, b) => {
    if (custom) {
      const pa = pos.has(a.login) ? pos.get(a.login) : Infinity, pb = pos.has(b.login) ? pos.get(b.login) : Infinity;
      if (pa !== pb) return pa < pb ? -1 : 1;
    }
    return (b.streak || 0) - (a.streak || 0) || (b.lastAt || 0) - (a.lastAt || 0);
  });
  const shown = all.slice(0, MAX_STREAMERS);
  $('streakCount').textContent = all.length ? `(${all.length})` : '';
  $('orderHint').textContent = custom
    ? 'Перетаскивайте строки: сверху — первыми. Новые стримеры встают в конец.'
    : `Список по длине серии (до ${MAX_STREAMERS}). «+N» — сколько раз серию продлило расширение.`;
  $('streamList').replaceChildren(...shown.map(e => streamerRow(e, !!prefs.excluded[e.login], custom, e.login === watching)));
  if (!shown.length) $('streamList').appendChild(el('div', 'muted', 'Пока пусто — стримеры появятся, когда расширение найдёт серии.'));
  $('exList').replaceChildren(...Object.keys(prefs.excluded).map(l => {
    const c = el('span', 'chip', l);
    const x = el('b', '', '×'); x.title = 'Убрать из исключений';
    x.addEventListener('click', () => patchPrefs(p => { delete p.excluded[l]; }));
    c.appendChild(x);
    return c;
  }));

  // бейджи
  const view = (bs.catalog || []).map(b => C.refresh(b, bs.owned));
  const farm = C.sortQueue(view.filter(b => b.farm), bs.order);
  const manual = view.filter(b => !b.farm);
  const got = farm.filter(b => C.ownedHas(bs.owned, b.setId, b.title) || (bs.progress[b.key] || {}).status === 'earned').length;
  $('badgeSummary').textContent = farm.length
    ? `Получено: ${got} из ${farm.length} · порядок можно менять перетаскиванием`
    : 'Список бейджей пуст — нажмите «Обновить список»';
  $('badgeList').replaceChildren(...farm.map(b => badgeRow(b, bs, now, true)));
  $('manualTitle').textContent = `Не автоматизируется (${manual.length})`;
  $('manualList').replaceChildren(...manual.map(b => badgeRow(b, bs, now, false)));

  // дропсы
  // закончившиеся кампании не показываем
  const camps = C.sortDrops(ds.catalog.filter(c => !(c.endAt && c.endAt < now)), ds.order);
  $('dropsCount').textContent = camps.length ? `(${camps.length})` : '';
  $('dropsHint').textContent = camps.length
    ? 'Отметьте игры, дропсы которых вам интересны. Порядок — перетаскиванием (иначе: что раньше кончается).'
    : 'Расширение читает страницу twitch.tv/drops/inventory. Откройте её — кампании появятся здесь.';
  $('dropsList').replaceChildren(...camps.map(c => dropRow(c, ds, now)));
  $('dropsInfo').textContent = ds.scannedAt ? `Просканировано: ${new Date(ds.scannedAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : '';
}

init();
