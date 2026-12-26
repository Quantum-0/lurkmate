// jsdom-обвязка: имитация страницы Twitch и chrome.* для content.js
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

function page(html, url = 'https://www.twitch.tv/somechan') {
  const vc = new VirtualConsole(); // «навигация не реализована» и логи расширения не печатаем
  const dom = new JSDOM(`<body>${html}</body>`, { url, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window;
  Object.defineProperty(w.HTMLElement.prototype, 'innerText', { get() { return this.textContent; } });
  w.HTMLElement.prototype.getBoundingClientRect = () => ({ left: 10, top: 100, width: 220, height: 40, right: 230, bottom: 140 });
  // видео «играет», если на нём нет data-paused
  Object.defineProperty(w.HTMLMediaElement.prototype, 'paused', { get() { return this.hasAttribute('data-paused'); } });
  Object.defineProperty(w.HTMLMediaElement.prototype, 'readyState', { get() { return 4; } });
  w.HTMLMediaElement.prototype.play = () => Promise.resolve();
  const store = {};
  w.__events = [];
  w.chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage: async m => {
        if (m.type === 'event') { w.__events.push(m.event); return; }
        if (m.type === 'quota-check') return w.__quota || { allowed: true };
        if (m.type === 'live-check') return w.__live || { ok: true, live: false };
        return { tabId: 1 };
      },
    },
    storage: {
      local: {
        get: async k => { const o = {}; (Array.isArray(k) ? k : [k]).forEach(x => { if (x in store) o[x] = JSON.parse(JSON.stringify(store[x])); }); return o; },
        set: async o => { Object.assign(store, JSON.parse(JSON.stringify(o))); },
      },
      onChanged: { addListener() {} },
    },
  };
  w.__ROTATOR_TEST__ = true; // открывает window.__rotatorTest
  w.eval(fs.readFileSync(path.join(ROOT, 'core.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(ROOT, 'content.js'), 'utf8'));
  return { w, t: w.__rotatorTest, store };
}
const ready = () => new Promise(r => setTimeout(r, 40)); // дождаться асинхронной инициализации
module.exports = { page, ready };
