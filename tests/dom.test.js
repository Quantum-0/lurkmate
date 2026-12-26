const assert = require('assert');
const C = require('../core.js');
const { page, ready } = require('./harness');
let n = 0;
const eq = (a, b, m) => { assert.strictEqual(JSON.stringify(a), JSON.stringify(b), m); n++; };
const ok = (c, m) => { assert.ok(c, m); n++; };

// ---- разметка из реальных страниц ----
const OFFLINE = `<div class="home-carousel-info"><div class="channel-status-info channel-status-info--offline"><strong>Не в сети</strong></div>
  <h2>Посмотрите <a href="/videos/2968450439"><span>трансляцию</span></a> Общение (10 часов назад).</h2></div><video></video>`;
const LIVE = login => `<a href="/${login}"><div class="tw-avatar"></div><div class="tw-channel-status-text-indicator"><span>В ЭФИРЕ</span></div></a>`;
const badge = (extra = {}) => C.buildBadge({ setId: extra.setId || 'extractionin', version: '1', title: extra.title || 'Extraction_in', img: '', scope: 'global', startAt: null, endAt: null },
  { updatedAt: 'x', availability: [{ scope: 'global', slot: 'global_vanity_badges', cost: 'free',
    objectives: [[{ type: 'twitch_watch', minutes: 15 }]], categories: [{ slug: 'escape-from-tarkov', game: { id: '1', name: 'Escape from Tarkov' } }], channels: null }] }, {});
const CUR = (key, extra) => ({ key, step: 'check', login: 'dead', catIndex: 0, cardIndex: 0, hops: 0, blockEnd: 0, reloaded: false, extraDone: false, panelDone: false, ...extra });
const baseState = (t, extra) => ({ ...t.getState(), tabId: 1, done: {}, noteDone: {}, log: [], ...extra });

async function liveDetection() {
  eq(page(OFFLINE, 'https://www.twitch.tv/sheeppyoz').t.isLiveStream(), false, 'офлайн-страница с играющим VOD — не эфир');
  eq(page(OFFLINE, 'https://www.twitch.tv/sheeppyoz').t.isOfflinePage(), true);
  eq(page(LIVE('yunblus'), 'https://www.twitch.tv/yunblus').t.isLiveStream(), true, '«В ЭФИРЕ» у аватара этого канала');
  eq(page(LIVE('other'), 'https://www.twitch.tv/yunblus').t.isLiveStream(), false, 'значок чужого канала не в счёт');
  eq(page('<video></video><div data-a-target="player-seekbar"></div>', 'https://www.twitch.tv/yunblus').t.isLiveStream(), false, 'есть перемотка — запись');
  eq(page('<video></video>', 'https://www.twitch.tv/videos/1').t.isLiveStream(), false);
  eq(page('<video></video>', 'https://www.twitch.tv/yunblus').t.isLiveStream(), true);
  // минуты на офлайн-странице не копятся
  const off = page(OFFLINE, 'https://www.twitch.tv/dead'); await ready();
  off.t.setWt('k', 'badges'); off.t.accountTick(Date.now());
  eq(Object.keys(off.t.getWt().pend).length, 0);
  const on = page(LIVE('yunblus') + '<video></video>', 'https://www.twitch.tv/yunblus'); await ready();
  on.t.setWt('k', 'badges'); on.t.accountTick(Date.now());
  ok(Object.values(on.t.getWt().pend)[0] > 0);
}

async function series() {
  const run = async (html, extra) => {
    const p = page(html, 'https://www.twitch.tv/dead'); await ready();
    const now = Date.now();
    p.t.setState(baseState(p.t, { phase: 'watching', channel: 'dead', key: 'dead', src: 'sidebar', kind: 'streak', page: 'dead', startPage: '/x',
      watchStart: now - 20000, sigBase: null, offSince: 0, ...extra }));
    await p.t.watchStep(now);
    return p;
  };
  let p = await run(OFFLINE);
  eq(p.t.getState().phase, 'idle', 'обычная серия на офлайн-канале завершается сразу');
  ok(p.t.getState().done.dead, 'и канал уходит в паузу');
  p = await run(OFFLINE, { kind: 'save' });
  eq(p.t.getState().phase, 'watching', 'восстановление серии по VOD продолжается');
  // пользователь ушёл со страницы — не тянем обратно
  p = page('', 'https://www.twitch.tv/elsewhere'); await ready();
  p.t.setState(baseState(p.t, { phase: 'watching', channel: 'dead', key: 'dead', page: 'dead', watchStart: Date.now() - 20000 }));
  await p.t.watchStep(Date.now());
  ok(p.t.getState().done.dead && p.t.getState().phase === 'idle');
  // панель ещё не загрузилась — ход не отдаётся дропсам
  p = page('', 'https://www.twitch.tv/x'); await ready();
  eq(await p.t.seriesSearch(Date.now() + 10000, false), true);
  eq(await p.t.seriesSearch(Date.now() + 40000, false), false);
}

async function badges() {
  const b = badge();
  // эфир закончился: не возвращаемся к тому же стримеру
  const p = page(OFFLINE, 'https://www.twitch.tv/dead'); await ready();
  p.t.setBs({ ...C.emptyBadges(), ownedAt: Date.now(), catalog: [b], current: CUR(b.key) });
  await p.t.badgeStep(Date.now());
  let cur = p.t.getBs().current;
  eq([cur.step, cur.login, cur.skip], ['goto', null, ['dead']]);
  // в директории пропущенный логин не выбирается
  const card = l => `<a data-a-target="preview-card-image-link" href="/${l}"></a>`;
  const d = page(card('dead') + card('alive'), 'https://www.twitch.tv/directory/category/escape-from-tarkov'); await ready();
  d.t.setBs({ ...C.emptyBadges(), catalog: [b], current: CUR(b.key, { step: 'goto', login: null, skip: ['dead'] }) });
  await d.t.badgeStep(Date.now());
  eq(d.t.getBs().current.login, 'alive');
  // Twitch называет бейдж extraction_in, каталог — extractionin
  const m = page('', 'https://www.twitch.tv/x'); await ready();
  m.t.setBs({ ...C.emptyBadges(), catalog: [b], current: CUR(b.key, { step: 'watch' }), progress: { [b.key]: { status: 'watching', days: { '2026-12-22': 14 } } } });
  await m.t.mergeOwned(['extraction_in'], ['Extraction_in']);
  eq([m.t.getBs().progress[b.key].status, m.t.getBs().current], ['earned', null]);
  ok(m.w.__events.some(e => e.type === 'badge_earned'), 'событие для сервера');
}

async function quotaAndPriority() {
  const b = badge();
  const setup = async quota => {
    const p = page('', 'https://www.twitch.tv/x'); await ready();
    p.w.__quota = quota;
    p.t.setState(baseState(p.t, { nextSearchAt: Date.now() + 1e7 }));
    p.t.setCfg({ activities: { streaks: true, badges: true, drops: false }, priority: ['streaks', 'badges', 'drops'] }, { order: [], excluded: {} });
    p.t.setBs({ ...C.emptyBadges(), catalog: [b] });
    p.t.setDs(C.emptyDrops());
    await p.t.dispatch(Date.now());
    return p;
  };
  eq((await setup(null)).t.getBs().current.key, b.key);
  eq((await setup({ allowed: false, reason: 'тест' })).t.getBs().current, null, 'лимит тарифа');
}

async function signalsAndDrops() {
  const status = `<div data-test-selector="community-points-summary"><p><div role="status">Вы достигли серии из 25 трансляций</div></p></div>`;
  eq(page(status).t.readStreakSignal(), { n: 25, kind: 'status' });
  const reward = (name, pct, label) => `<div class="card"><div><p>${name}</p></div><div><div role="progressbar" aria-valuenow="${pct}"></div><div><p><span>${pct}</span>% от ${label}</p></div></div></div>`;
  const inv = `<main><div class="row"><div><p><a href="/drops/campaigns?dropID=1">S6: Chasing Shadows</a></p><p><span> Дата окончания: </span> <span>вт, 5 янв., 21:59 GMT+3</span></p>
    <p><a href="/directory/category/overwatch-2?filter=drops">перейдите на канал участника</a></p></div>
    <div class="tower">${reward('RoT Epic Lootbox', 5, '15 часов')}${reward('Kirimari Avatar', 75, '1 час')}</div></div></main>`;
  const [c] = page(inv, 'https://www.twitch.tv/drops/inventory').t.scanDropsInventory();
  eq([c.name, c.slug, c.dirHref, c.remainMin, c.rewards.map(r => r.name)], ['S6: Chasing Shadows', 'overwatch-2', '/directory/category/overwatch-2?filter=drops', 855, ['RoT Epic Lootbox', 'Kirimari Avatar']]);
}

(async () => {
  for (const test of [liveDetection, series, badges, quotaAndPriority, signalsAndDrops]) await test();
  console.log('dom: OK,', n, 'проверок');
  process.exit(0); // таймеры расширения держат процесс
})().catch(e => { console.error(e); process.exit(1); });
