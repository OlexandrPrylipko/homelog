/* HomeLOG PWA: офлайн-режим (service worker) і автооновлення.
   Автооновлення (як у CarLOG): раз на добу під час запуску / повернення в застосунок перевіряємо version.json.
   На iPhone застосунок часто не закривається, а «прокидається» — це теж вважаємо запуском.
   Є нова версія і нічого не відкрито / не вводиться — тихо перезавантажуємось (один раз на версію),
   інакше показуємо плашку «Доступна нова версія HomeLOG — Оновити». */
(() => {
  window.HOMELOG = Object.assign(window.HOMELOG || {}, { pwa: true });   // не перезаписувати: тут же setAddress / getAddress
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  const BUILD = '202612221420', DAY = 24 * 3600e3, LK = 'homelog.updCheck';
  window.HOMELOG_BUILD = BUILD;
  const busy = () => document.body.classList.contains('lock') || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  const banner = () => {
    if (document.getElementById('updBar')) return;
    const b = document.createElement('div'); b.id = 'updBar'; b.className = 'upd-bar'; b.setAttribute('role', 'status');
    b.innerHTML = '<span>Доступна нова версія HomeLOG</span><button type="button">Оновити</button>';
    b.querySelector('button').onclick = () => location.reload();
    document.body.appendChild(b);
  };
  async function checkUpdate(force) {
    if (!navigator.onLine) return;
    let last = 0; try { last = +localStorage.getItem(LK) || 0; } catch (e) {}
    if (!force && Date.now() - last < DAY) return;
    try {
      const j = await (await fetch('version.json?t=' + Date.now(), { cache: 'no-store' })).json();
      try { localStorage.setItem(LK, String(Date.now())); } catch (e) {}
      if (!j?.v || j.v === BUILD) return;
      navigator.serviceWorker?.getRegistration().then(r => r?.update()).catch(() => {});
      let tried = null; try { tried = localStorage.getItem('homelog.upd'); } catch (e) {}
      if (tried === j.v || busy()) return banner();
      try { localStorage.setItem('homelog.upd', j.v); } catch (e) {}
      location.reload();
    } catch (e) {}
  }
  setTimeout(checkUpdate, 3000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkUpdate(); });
  window.HomelogUpdate = { check: () => checkUpdate(true) };
})();
