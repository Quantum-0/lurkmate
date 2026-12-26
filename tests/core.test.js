// Чистые функции (core.js) и регулярки из content.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const C = require('../core.js');
let n = 0;
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const ok = (c, m) => { assert.ok(c, m); n++; };

// владение бейджем при разном написании set_id
ok(C.ownedHas({ extraction_in: true, '~extractionin': true }, 'extractionin', 'Extraction_in'));
ok(C.ownedHas({ '~goldrecap': true }, 'gold-recap-2026', 'Gold Recap'), 'по названию');
ok(!C.ownedHas({ other: true }, 'extractionin', 'Extraction_in'));
ok(!C.ownedHas({ '~': true }, 'x', ''), 'пустое название ничего не совпадает');
eq([C.cmpVersion('1.10.0', '1.9.3'), C.cmpVersion('1.5', '1.5.0'), C.cmpVersion('1.4.1', '1.5.0')], [1, 0, -1]);

// условия бейджей
const watch = (minutes, days) => ({ type: 'twitch_watch', minutes, days });
const av = (objectives, categories, channels) => C.compactAvailability({ scope: 'global', slot: 'global_vanity_badges', cost: 'free', objectives, categories, channels });
let r = C.normalize([av([[watch(15)]], [{ slug: null, game: { id: '1', name: 'Escape from Tarkov' } }], null)], {});
eq([r.farm.minutes, r.farm.days, r.farm.categories[0].slug], [15, 1, 'escape-from-tarkov']);
eq(C.normalize([av([[watch(null)]], null, null)], {}).reason, 'неизвестно время просмотра');
eq(C.normalize([av([[{ type: 'twitch_clip' }]], null, null)], {}).farm, null);
const unl = av([[{ type: 'twitch_unlock', twitch_global_chat_badges: [{ set_id: 'piplup', version: { id: '1', title: 'Piplup' } }] }]], null, null);
eq(C.normalize([unl], {}).reason, 'сначала нужен бейдж Piplup');
eq(C.normalize([unl], { piplup: true }).reason, 'выдаётся автоматически при наличии предыдущего бейджа');

// даты, порядок, дропсы
eq(C.parseUtc('2027-01-05', '10:59'), Date.UTC(2027, 0, 5, 10, 59));
const item = (login, kind, index, viewers, streakN) => ({ login, kind, index, viewers, streakN });
const items = [item('a', 'streak', 0, 50, 3), item('b', 'save', 1, 900, 10), item('c', 'streak', 2, 5, 40)];
const order = (mode, ctx) => C.orderSeries(items, mode, ctx).map(x => x.login).join('');
eq([order('save-first'), order('list'), order('longest'), order('viewers-desc'), order('custom', { order: ['c'] })], ['bac', 'abc', 'cba', 'bac', 'cba']);
eq(C.parseDropProgress('5% от 15 часов'), { pct: 5, totalMin: 900 });
eq(C.parseDropProgress('57% от 1 час 30 минут'), { pct: 57, totalMin: 90 });
eq(C.parseDropProgress('20/20 мин. (день 2)'), { pct: 100, totalMin: 20, daily: true, watched: 20, day: 2 });
eq(C.parseDropEnd('вт, 5 янв., 21:59 GMT+3', Date.UTC(2026, 11, 12)), Date.UTC(2027, 0, 5, 18, 59));
ok(!C.dropEligible({ key: 'a', slug: 'g', remainMin: 5, waitUntil: 2e12 }, { selected: { a: true }, progress: {}, now: 1e12 }));

// резервная копия
const local = { settings: { debug: true }, badges: { ...C.emptyBadges(), owned: { a: true }, skip: { k: true } },
  streaks: { v: { login: 'v', avatar: 'x', streak: 5, ext: 1, lastAt: 1 } }, drops: { ...C.emptyDrops(), selected: { d: true } } };
const back = C.restoreFrom(JSON.parse(JSON.stringify(C.buildBackup(local))), {});
eq([back.settings, back.badges.owned, back.streaks.v.streak, back.drops.selected], [{ debug: true }, { a: true }, 5, { d: true }]);

// регулярки берём из content.js, чтобы тест не расходился с кодом
const src = fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8');
const EXT = eval(src.match(/const EXTENDED_RE =\s*(\/.*\/i);/)[1]);
ok(EXT.test('4Ваша серия из 4 трансляций с vonshia сохранена!'));
ok(!EXT.test('Сохраните вашу серию просмотров'));
const NOTE = () => eval(src.match(/const noteRe = \(\) => (\/.*\/gi);/)[1]);
eq([...'Ваша серия из 2 трансляций на\nканале Gloomy_world прервалась!'.matchAll(NOTE())].map(m => m[2]), ['Gloomy_world']);

console.log('core: OK,', n, 'проверок');
