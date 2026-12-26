// Настройки серверной части. Пока SERVER_BASE пуст, расширение работает полностью локально и без ограничений.
// Как подключить сервер — см. docs/dev-notes.md, раздел «Интеграция с сервисом».
self.CONFIG = {
  SERVER_BASE: '', // пример: 'https://api.example.com' (и добавьте 'https://api.example.com/*' в host_permissions)
  API: {
    version: '/api/extension/version',
    entitlements: '/api/me/entitlements',
    events: '/api/events',
    settings: '/api/settings',
  },
  // лимиты в сутки, когда сервер подключён, а действующей подписки нет (null = без ограничения)
  FREE_LIMITS: { streaks: 3, badges: 2, drops: 1 },
};
