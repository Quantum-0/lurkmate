// server.js: без сервера лимитов нет; с сервером без подписки действуют FREE_LIMITS
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
let n = 0;
const eq = (a, b) => { assert.strictEqual(JSON.stringify(a), JSON.stringify(b)); n++; };

function load(serverBase) {
  const store = {};
  const ctx = { console, chrome: {
    runtime: { getManifest: () => ({ version: '1.5.0' }) },
    storage: { local: {
      get: async k => { const o = {}; (Array.isArray(k) ? k : [k]).forEach(x => { if (x in store) o[x] = JSON.parse(JSON.stringify(store[x])); }); return o; },
      set: async o => Object.assign(store, JSON.parse(JSON.stringify(o))),
    } },
  }, fetch: async () => { throw new Error('offline'); } };
  ctx.self = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['core.js', 'config.js', 'server.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), ctx);
  ctx.CONFIG.SERVER_BASE = serverBase;
  return { S: ctx.Server, store };
}

(async () => {
  let { S, store } = load('');
  for (let i = 0; i < 9; i++) await S.record({ type: 'streak_extended', ts: i });
  eq(await S.quotaCheck('streaks'), { allowed: true });
  eq(store.server.queue.length, 9);
  await S.record({ type: 'debug', ts: 100, data: {} });
  eq([store.server.queue.length, store.server.debugLog.length], [9, 1]);

  ({ S, store } = load('https://api.example.com'));
  eq((await S.quotaCheck('streaks')).allowed, true);
  await Promise.all([1, 2, 3].map(i => S.record({ type: 'streak_extended', ts: i }))); // параллельно — не теряются
  eq(store.server.usage.streaks, 3);
  eq((await S.quotaCheck('streaks')).allowed, false);
  eq((await S.quotaCheck('badges')).allowed, true);
  store.server.entitlements = { plan: 'pro', limits: null };
  eq((await S.quotaCheck('streaks')).allowed, true);
  console.log('server: OK,', n, 'проверок');
})().catch(e => { console.error(e); process.exit(1); });
