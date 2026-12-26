// Чистые функции режима «Сбор бейджей». Общие для background, content и popup.
(function (root) {
  'use strict';
  const DAY = 86400000;
  const BUFFER = 3; // запас минут к требуемому времени

  const emptyBadges = () => ({
    enabled: false, tabId: null, catalogAt: 0, syncError: null, syncTryAt: 0,
    catalog: [], owned: {}, ownedAt: 0, skip: {}, progress: {}, current: null,
  });

  // ---------- Владение бейджем ----------
  // set_id в каталоге и на Twitch может различаться написанием (extractionin / extraction_in),
  // поэтому сверяем ещё по нормализованному id и названию (такие записи в owned начинаются с '~')
  const norm = s => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9а-яё]+/g, '');
  const ownedHas = (owned, setId, title) => !!(owned && (owned[setId] ||
    (norm(setId) && owned['~' + norm(setId)]) || (norm(title) && owned['~' + norm(title)])));
  // '1.10.0' > '1.9.3'
  function cmpVersion(a, b) {
    const x = String(a || '0').split('.').map(Number), y = String(b || '0').split('.').map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (x[i] || 0) - (y[i] || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return 0;
  }

  // ---------- Время ----------
  const utcDay = ms => new Date(ms).toISOString().slice(0, 10);
  function nextUtcDayStart(ms) {
    const d = new Date(ms);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  }
  // 'YYYY-MM-DD' + 'HH:MM' (UTC). Пусто — null; нет времени — 00:00
  function parseUtc(date, time) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || '').trim());
    if (!m) return null;
    const t = /^(\d{1,2}):(\d{2})/.exec(String(time || '').trim());
    return Date.UTC(+m[1], +m[2] - 1, +m[3], t ? +t[1] : 0, t ? +t[2] : 0);
  }
  const windowOf = o => ({
    startAt: parseUtc(o.start_at_date, o.start_at_time),
    endAt: parseUtc(o.end_at_date, o.end_at_time),
  });
  const activeNow = (w, now) => (w.startAt == null || w.startAt <= now) && (w.endAt == null || now <= w.endAt);
  const startsSoon = (w, now) => w.startAt != null && w.startAt > now && w.startAt <= now + 7 * DAY;

  // 'Dungeons & Dragons' -> 'dungeons-and-dragons'
  function deriveSlug(name) {
    return String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }

  // ---------- Отбор из списка streamdatabase ----------
  // Список A (HTML, плоские поля)
  function listCandidate(it, now) {
    if (!it || it.removed || it.cost !== 'free' || it.slot !== 'global_vanity_badges') return false;
    if (it.scope !== 'global' && it.scope !== 'channel') return false;
    const w = windowOf(it);
    return activeNow(w, now) || startsSoon(w, now);
  }
  // Резервный список C (api): нет scope/slot/дат — оставляем с бесплатной availability, остальное по деталям
  function cCandidate(it) {
    if (!it || it.removed) return false;
    const av = it.availability;
    return Array.isArray(av) && av.some(a => a && a.cost === 'free');
  }
  // Элемент availability из деталей (B): подходит ли под «бесплатный vanity»
  function availOk(a, now) {
    if (!a || a.cost !== 'free' || a.slot !== 'global_vanity_badges') return false;
    if (a.scope !== 'global' && a.scope !== 'channel') return false;
    const w = windowOf(a);
    return activeNow(w, now) || startsSoon(w, now);
  }

  // ---------- Нормализация деталей ----------
  function compactObjective(o) {
    if (!o || !o.type) return null;
    if (o.type === 'twitch_watch') {
      return { type: o.type, minutes: +o.minutes > 0 ? +o.minutes : null, days: +o.days > 0 ? +o.days : null };
    }
    if (o.type === 'twitch_unlock') {
      const list = (o.twitch_global_chat_badges || []).filter(Boolean).map(b => ({
        setId: b.set_id, title: (b.version && b.version.title) || b.set_id,
      }));
      return { type: o.type, unlock: list };
    }
    return { type: o.type };
  }
  function compactAvailability(a) {
    const w = windowOf(a || {});
    return {
      scope: a.scope || null, slot: a.slot || null, cost: a.cost || null,
      startAt: w.startAt, endAt: w.endAt,
      objectives: (a.objectives || []).map(g => (g || []).map(compactObjective).filter(Boolean)).filter(g => g.length),
      // categories: null = любая; game.id == null — заглушки
      categories: (a.categories || []).filter(c => c && c.game && c.game.id != null).map(c => ({
        id: String(c.game.id), name: c.game.name || '', slug: c.slug || deriveSlug(c.game.name),
      })),
      channels: (a.channels || []).map(c => c && c.user && c.user.login).filter(Boolean).map(s => String(s).toLowerCase()),
    };
  }

  function reasonFor(objs) {
    const t = objs.map(o => o.type);
    if (t.some(x => /subscription|bits|turbo|prime/.test(x))) return 'платно';
    if (t.includes('twitch_clip')) return 'нужно сделать клип, не автоматизируем';
    if (t.includes('twitch_stream')) return 'нужно вести стрим';
    return 'ручное условие';
  }

  // Условия → { farm | null, reason | null }. objectives: внешний массив = ИЛИ, внутренний = И.
  function normalize(avail, owned) {
    owned = owned || {};
    let blockedReason = null, openReason = null;
    for (const a of avail || []) {
      for (const group of a.objectives || []) {
        const rest = [];
        let blockedBy = null;
        for (const o of group) {
          if (o.type === 'twitch_unlock') {
            const miss = (o.unlock || []).find(u => !ownedHas(owned, u.setId, u.title));
            if (miss) blockedBy = miss.title || miss.setId;
          } else rest.push(o);
        }
        if (blockedBy) { blockedReason = blockedReason || `сначала нужен бейдж ${blockedBy}`; continue; }
        if (!rest.length) { openReason = openReason || 'выдаётся автоматически при наличии предыдущего бейджа'; continue; }
        const watch = rest.filter(o => o.type === 'twitch_watch');
        if (rest.length === 1 && watch.length === 1) {
          const w = watch[0];
          if (w.minutes > 0) {
            return { farm: { minutes: w.minutes, days: w.days || 1, categories: a.categories || [], channels: a.channels || [] }, reason: null };
          }
          openReason = openReason || 'неизвестно время просмотра';
          continue;
        }
        const other = rest.filter(o => o.type !== 'twitch_watch');
        openReason = openReason || (other.length ? reasonFor(other) : 'несколько условий просмотра');
      }
    }
    return { farm: null, reason: openReason || blockedReason || 'условия не описаны' };
  }

  function refresh(b, owned) {
    const r = normalize(b.avail || [], owned);
    return { ...b, farm: r.farm, reason: r.reason };
  }

  // base: { setId, version, title, img, scope, startAt, endAt }, detail: data из эндпоинта B
  function buildBadge(base, detail, owned) {
    const b = {
      key: `${base.setId}/${base.version}`, setId: base.setId, version: base.version,
      title: base.title, img: base.img || '', scope: base.scope || null,
      startAt: base.startAt == null ? null : base.startAt, endAt: base.endAt == null ? null : base.endAt,
      updatedAt: (detail && detail.updatedAt) || null,
      detailUrl: `https://api.streamdatabase.com/twitch/global-badges/${encodeURIComponent(base.setId)}/${encodeURIComponent(base.version)}`,
      avail: ((detail && detail.availability) || []).map(compactAvailability),
    };
    return refresh(b, owned);
  }

  // ---------- Очередь ----------
  const totalMin = p => Object.values((p && p.days) || {}).reduce((s, v) => s + v, 0);
  const daysDone = (p, need) => Object.values((p && p.days) || {}).filter(v => v >= need).length;

  function eligible(b, ctx) {
    const { owned, skip, progress, now } = ctx;
    if (!b.farm || ownedHas(owned, b.setId, b.title) || skip[b.key]) return false;
    if (b.startAt != null && b.startAt > now) return false;
    if (b.endAt != null && now > b.endAt) return false;
    const p = progress[b.key] || {};
    const st = p.status || 'pending';
    if (st === 'earned' || st === 'error') return false;
    return (p.nextAt || 0) <= now;
  }
  // Ручной порядок (order — массив ключей) важнее всего; остальные: endAt по возрастанию
  // (без даты — в конец), затем minutes по возрастанию
  function sortQueue(list, order) {
    const pos = new Map((order || []).map((k, i) => [k, i]));
    return [...list].sort((a, b) => {
      const pa = pos.has(a.key) ? pos.get(a.key) : Infinity, pb = pos.has(b.key) ? pos.get(b.key) : Infinity;
      if (pa !== pb) return pa < pb ? -1 : 1;
      const ea = a.endAt == null ? Infinity : a.endAt, eb = b.endAt == null ? Infinity : b.endAt;
      if (ea !== eb) return ea < eb ? -1 : 1;
      return a.farm.minutes - b.farm.minutes;
    });
  }

  function farmText(b) {
    const f = b.farm;
    if (!f) return '';
    let s = `${f.minutes} мин` + (f.days > 1 ? ` × ${f.days} дн` : '');
    if (f.channels.length) s += ` · канал ${f.channels.slice(0, 2).join(', ')}${f.channels.length > 2 ? '…' : ''}`;
    else if (f.categories.length) s += ` · ${f.categories.slice(0, 2).map(c => c.name).join(', ')}${f.categories.length > 2 ? '…' : ''}`;
    else s += ' · любая категория';
    return s;
  }


  // ---------- Серии: зрители, порядок, «раз в день» ----------
  // '8' -> 8, '446' -> 446, '1,2 тыс.' -> 1200, '12 тыс' -> 12000, '1 234' -> 1234
  function parseViewers(text) {
    const t = String(text || '').replace(/\u00a0/g, ' ').trim();
    const m = /(\d{1,3}(?:\s\d{3})+|\d+(?:[.,]\d+)?)\s*(тыс|млн|k|m)?\.?$/i.exec(t);
    if (!m) return null;
    let v = parseFloat(m[1].replace(/\s/g, '').replace(',', '.'));
    const u = (m[2] || '').toLowerCase();
    if (u === 'тыс' || u === 'k') v *= 1000; else if (u === 'млн' || u === 'm') v *= 1e6;
    return Math.round(v);
  }
  const sameLocalDay = (a, b) => !!(a && b && new Date(a).toDateString() === new Date(b).toDateString());

  // items: { login, kind: 'save'|'streak', index, viewers, streakN }; mode — настройка orderMode
  function orderSeries(items, mode, ctx) {
    ctx = ctx || {};
    const order = ctx.order || [], streaks = ctx.streaks || {};
    const pos = new Map(order.map((k, i) => [k, i]));
    const byIndex = (a, b) => (a.index || 0) - (b.index || 0);
    const saveFirst = (a, b) => (a.kind === 'save' ? 0 : 1) - (b.kind === 'save' ? 0 : 1);
    const streakOf = c => (c.streakN != null ? c.streakN : ((streaks[c.login] || {}).streak || 0));
    const view = (c, empty) => (c.viewers == null ? empty : c.viewers);
    const cmps = {
      list: byIndex,
      longest: (a, b) => streakOf(b) - streakOf(a) || byIndex(a, b),
      'viewers-desc': (a, b) => view(b, -1) - view(a, -1) || byIndex(a, b),
      'viewers-asc': (a, b) => view(a, Infinity) === view(b, Infinity) ? byIndex(a, b) : (view(a, Infinity) < view(b, Infinity) ? -1 : 1),
      custom: (a, b) => {
        const pa = pos.has(a.login) ? pos.get(a.login) : Infinity, pb = pos.has(b.login) ? pos.get(b.login) : Infinity;
        if (pa !== pb) return pa < pb ? -1 : 1;
        return saveFirst(a, b) || byIndex(a, b);
      },
    };
    const cmp = cmps[mode] || ((a, b) => saveFirst(a, b) || byIndex(a, b)); // 'save-first' по умолчанию
    return [...items].sort(cmp);
  }

  // ---------- Дропсы ----------
  const emptyDrops = () => ({ catalog: [], scannedAt: 0, selected: {}, order: [], progress: {}, current: null });

  // Прогресс награды. Форматы: '5% от 15 часов', '57% от 1 час 30 минут', '20/20 мин. (день 2)'
  const unitMin = u => {
    u = String(u).toLowerCase();
    if (/^(мин|min)/.test(u)) return 1;
    if (/^(час|ч\.?$|hour|hr|h$)/.test(u)) return 60;
    if (/^(дн|ден|day)/.test(u)) return 1440;
    return null;
  };
  function parseDropProgress(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    let m = /^(\d{1,3})\s*%\s*(?:от|of)\s+(.+)$/i.exec(t);
    if (m) {
      const re = /(\d+(?:[.,]\d+)?)\s*([a-zа-яё.]+)/gi;
      let p, total = 0, any = false;
      while ((p = re.exec(m[2]))) {
        const mult = unitMin(p[2]);
        if (mult == null) return null;
        total += parseFloat(p[1].replace(',', '.')) * mult;
        any = true;
      }
      return any ? { pct: Math.min(100, +m[1]), totalMin: Math.round(total) } : null;
    }
    // многодневные: «20/20 мин. (день 2)» — минуты сегодняшнего дня
    m = /^(\d+)\s*\/\s*(\d+)\s*(?:мин|min)[a-zа-яё.]*\s*(?:\(\s*(?:день|day)\s*(\d+)\s*\))?$/i.exec(t);
    if (m && +m[2] > 0) {
      return { pct: Math.min(100, Math.round(+m[1] / +m[2] * 100)), totalMin: +m[2], daily: true, watched: +m[1], day: m[3] ? +m[3] : 1 };
    }
    return null;
  }

  // 'Дата окончания: вт, 5 янв., 21:59 GMT+3' -> UTC мс (год угадываем по ближайшему будущему)
  const MONTHS = { янв: 0, фев: 1, мар: 2, апр: 3, май: 4, мая: 4, июн: 5, июл: 6, авг: 7, сен: 8, окт: 9, ноя: 10, дек: 11 };
  function parseDropEnd(text, now) {
    const m = /(\d{1,2})\s+([а-яё]+)\.?,?\s+(\d{1,2}):(\d{2})(?:\s*(?:GMT|UTC)\s*([+-]\d{1,2})(?::?(\d{2}))?)?/i.exec(String(text || ''));
    if (!m) return null;
    const mon = MONTHS[m[2].toLowerCase().slice(0, 3)];
    if (mon == null) return null;
    const mk = year => {
      if (m[5] == null) return new Date(year, mon, +m[1], +m[3], +m[4]).getTime();
      const off = (+m[5]) * 60 + (m[5].startsWith('-') ? -1 : 1) * (+m[6] || 0);
      return Date.UTC(year, mon, +m[1], +m[3], +m[4]) - off * 60000;
    };
    const y = new Date(now).getUTCFullYear();
    let t = mk(y);
    if (t < now - 60 * DAY) t = mk(y + 1);
    return t;
  }

  // сколько минут осталось до последней незавершённой награды (награды копятся параллельно)
  function dropRemain(rewards) {
    let r = 0;
    for (const w of rewards || []) if (!w.gone && w.pct < 100) r = Math.max(r, Math.ceil(w.totalMin * (100 - w.pct) / 100));
    return r;
  }
  function dropEligible(c, ctx) {
    const { selected, progress, now } = ctx;
    if (!selected[c.key] || !c.slug || !(c.remainMin > 0)) return false;
    if (c.endAt != null && now > c.endAt - 5 * 60000) return false;
    const p = progress[c.key] || {};
    if (p.status === 'done') return false;
    if ((c.waitUntil || 0) > now) return false; // на сегодня всё (многодневный дроп)
    return (p.nextAt || 0) <= now;
  }
  function sortDrops(list, order) {
    const pos = new Map((order || []).map((k, i) => [k, i]));
    return [...list].sort((a, b) => {
      const pa = pos.has(a.key) ? pos.get(a.key) : Infinity, pb = pos.has(b.key) ? pos.get(b.key) : Infinity;
      if (pa !== pb) return pa < pb ? -1 : 1;
      const ea = a.endAt == null ? Infinity : a.endAt, eb = b.endAt == null ? Infinity : b.endAt;
      if (ea !== eb) return ea < eb ? -1 : 1;
      return a.remainMin - b.remainMin;
    });
  }
  function remainText(min) {
    if (!(min > 0)) return 'готово';
    const h = Math.floor(min / 60), m = min % 60;
    return h ? `~${h} ч${m ? ` ${m} мин` : ''}` : `~${m} мин`;
  }

  // ---------- Резервная копия (облако Chrome и ручной экспорт) ----------
  const BACKUP_KEYS = ['settings', 'streamPrefs', 'badges', 'streaks', 'drops'];
  function buildBackup(l) {
    l = l || {};
    const b = l.badges || {}, d = l.drops || {};
    const progress = {};
    for (const [k, p] of Object.entries(b.progress || {})) {
      progress[k] = { status: p.status, days: p.days, sessions: p.sessions, extraMin: p.extraMin, nextAt: p.nextAt, fails: p.fails, multi: p.multi };
    }
    const streaks = {};
    for (const [k, e] of Object.entries(l.streaks || {})) streaks[k] = { streak: e.streak, ext: e.ext, lastAt: e.lastAt };
    return {
      v: 1, at: Date.now(), settings: l.settings || {}, streamPrefs: l.streamPrefs || {},
      badges: { skip: b.skip || {}, order: b.order || [], owned: b.owned || {}, ownedAt: b.ownedAt || 0, progress },
      streaks,
      drops: { selected: d.selected || {}, order: d.order || [], progress: d.progress || {} },
    };
  }
  // backup + текущее локальное состояние -> что записать в chrome.storage.local
  function restoreFrom(bk, local) {
    local = local || {};
    const out = {};
    if (bk.settings && Object.keys(bk.settings).length) out.settings = bk.settings;
    if (bk.streamPrefs && Object.keys(bk.streamPrefs).length) out.streamPrefs = bk.streamPrefs;
    if (bk.badges) out.badges = { ...emptyBadges(), ...(local.badges || {}), skip: bk.badges.skip || {}, order: bk.badges.order || [],
      owned: bk.badges.owned || {}, ownedAt: bk.badges.ownedAt || 0, progress: bk.badges.progress || {} };
    if (bk.streaks) {
      const st = { ...(local.streaks || {}) };
      for (const [k, e] of Object.entries(bk.streaks)) st[k] = { login: k, avatar: (st[k] && st[k].avatar) || '', streak: e.streak || 0, ext: e.ext || 0, lastAt: e.lastAt || 0 };
      out.streaks = st;
    }
    if (bk.drops) out.drops = { ...emptyDrops(), ...(local.drops || {}), selected: bk.drops.selected || {}, order: bk.drops.order || [], progress: bk.drops.progress || {} };
    return out;
  }

  const api = {
    norm, ownedHas, cmpVersion,
    DAY, BUFFER, emptyBadges, utcDay, nextUtcDayStart, parseUtc, windowOf, activeNow, startsSoon, deriveSlug,
    listCandidate, cCandidate, availOk, compactAvailability, normalize, refresh, buildBadge,
    totalMin, daysDone, eligible, sortQueue, farmText, parseViewers, sameLocalDay, orderSeries,
    emptyDrops, parseDropProgress, parseDropEnd, dropRemain, dropEligible, sortDrops, remainText, BACKUP_KEYS, buildBackup, restoreFrom,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BadgeCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
