/* HomeLOG: вхід через Google, синхронізація і спільний доступ родини через Supabase (проєкт CarLOG).
   Застосунок і далі зберігає все на пристрої (localStorage + фото в IndexedDB) і працює офлайн.
   Цей файл лише стежить за змінами даних і віддзеркалює їх у хмару, а зміни з хмари (інший пристрій, дружина) — назад.
   Записи в homelog_records: col = homes | services | readings | paid | amounts, id = id запису або ключ мапи.
   Фото лічильників: приватне сховище homelog, шлях <household_id>/<photo_id>. */
(() => {
  if (!window.supabase) return;
  const SB_URL = 'https://sexavqoshntqwspwkaen.supabase.co';
  const SB_KEY = 'sb_publishable__IqVd3yBhEPmeHCcaMQrQw_2GxOZUxX';
  const BUCKET = 'homelog';
  const sb = window.supabase.createClient(SB_URL, SB_KEY, {
    auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'homelog-auth' } });

  /* дані застосунку: масиви з id і мапи ключ → значення */
  const ARR = { homes: 'homelog.homes', services: 'homelog.services', readings: 'homelog.readings' };
  const MAP = { paid: 'homelog.paid', amounts: 'homelog.amounts' };
  const COLS = [...Object.keys(ARR), ...Object.keys(MAP)];
  const DATA_KEYS = new Set([...Object.values(ARR), ...Object.values(MAP)]);
  const HK = 'homelog.sync.home', BK = 'homelog.sync.base', SK = 'homelog.sync.since', UK = 'homelog.sync.uploaded', LK = 'homelog.sync.last';

  const raw = Storage.prototype.getItem, rawSet = Storage.prototype.setItem, rawDel = Storage.prototype.removeItem;
  const ls = { get(k, d) { try { const v = raw.call(localStorage, k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { rawSet.call(localStorage, k, JSON.stringify(v)); } catch (e) {} }, del(k) { try { rawDel.call(localStorage, k); } catch (e) {} } };
  const withTimeout = (p, ms, fb) => Promise.race([p, new Promise(ok => setTimeout(() => ok(fb), ms))]);

  /* поточний стан пристрою як записи: 'col/id' → JSON */
  function snapshot() {
    const out = {};
    for (const [col, key] of Object.entries(ARR)) { const a = ls.get(key, []); if (Array.isArray(a)) for (const o of a) if (o && o.id != null) out[col + '/' + o.id] = JSON.stringify(o); }
    for (const [col, key] of Object.entries(MAP)) { const m = ls.get(key, {}); if (m && typeof m === 'object') for (const k of Object.keys(m)) out[col + '/' + k] = JSON.stringify({ v: m[k] }); }
    return out;
  }
  /* записати записи назад у localStorage (порядок масивів зберігаємо, нові — в кінець) */
  function writeBack(changes) {   // changes: {'col/id': JSON | null}
    const byCol = {}; for (const k of Object.keys(changes)) { const i = k.indexOf('/'); (byCol[k.slice(0, i)] = byCol[k.slice(0, i)] || {})[k.slice(i + 1)] = changes[k]; }
    applying = true;
    try {
      for (const [col, ch] of Object.entries(byCol)) {
        if (ARR[col]) { let a = ls.get(ARR[col], []); if (!Array.isArray(a)) a = [];
          a = a.filter(o => !(String(o.id) in ch && ch[String(o.id)] == null)).map(o => String(o.id) in ch ? JSON.parse(ch[String(o.id)]) : o);
          for (const [id, j] of Object.entries(ch)) if (j != null && !a.some(o => String(o.id) === id)) a.push(JSON.parse(j));
          if (col === 'readings') a.sort((x, y) => (x.month || '') < (y.month || '') ? -1 : (x.month || '') > (y.month || '') ? 1 : 0);
          ls.set(ARR[col], a); }
        else if (MAP[col]) { const m = ls.get(MAP[col], {}) || {};
          for (const [id, j] of Object.entries(ch)) { if (j == null) delete m[id]; else m[id] = JSON.parse(j).v; }
          ls.set(MAP[col], m); }
      }
    } finally { applying = false; }
  }

  /* ---------- стан ---------- */
  let user = null, home = ls.get(HK, null), applying = false, started = false;
  const st = { status: 'idle', error: null, last: ls.get(LK, null) };
  const subs = new Set();
  const notify = () => subs.forEach(f => { try { f(); } catch (e) {} });
  const setSt = (s, err) => { st.status = s; st.error = err || null; if (s === 'ok') { st.last = new Date().toISOString(); ls.set(LK, st.last); } notify(); };

  /* будь-яке збереження даних застосунком → відправити в хмару */
  let pushT = 0;
  const kick = () => { clearTimeout(pushT); pushT = setTimeout(sync, 700); };
  Storage.prototype.setItem = function (k, v) { const r = rawSet.call(this, k, v); if (this === localStorage && !applying && DATA_KEYS.has(k)) kick(); return r; };
  Storage.prototype.removeItem = function (k) { const r = rawDel.call(this, k); if (this === localStorage && !applying && DATA_KEYS.has(k)) kick(); return r; };

  /* ---------- дім (household) ---------- */
  async function loadHome() {
    const { data, error } = await sb.from('homelog_households').select('id,owner,name,created_at').order('created_at');
    if (error) throw error;
    const shared = data.find(h => h.owner !== user.id), own = data.find(h => h.owner === user.id);
    let hh = shared || own;   // дружина, якій відкрили доступ, бачить дім чоловіка
    if (!hh) {   // id задаємо самі й не просимо рядок назад — так створення дому не залежить від правила читання
      const id = crypto.randomUUID(), r = await sb.from('homelog_households').insert({ id, name: 'Дім' }); if (r.error) throw r.error;
      hh = { id, owner: user.id, name: 'Дім' }; }
    const prev = home && home.uid === user.id ? home.id : null;
    home = { id: hh.id, owner: hh.owner, role: hh.owner === user.id ? 'owner' : 'editor', uid: user.id, email: user.email || '' };
    if (prev !== home.id) { ls.del(BK); ls.del(SK); ls.del(UK); }
    sb.rpc('homelog_join').then(() => {}, () => {});   // позначка «увійшла» для власника (якщо мене запросили)   // інший дім — зливаємо дані пристрою з ним заново
    ls.set(HK, home); return home;
  }

  /* ---------- синхронізація ---------- */
  let busy = false, again = false;
  async function sync() {
    if (!user || !home) return;
    if (busy) { again = true; return; }
    if (!navigator.onLine) { setSt('offline'); return; }
    busy = true; setSt('sync');
    try {
      await pull();
      await push();
      await photos();
      setSt('ok');
    } catch (e) { setSt('error', e && (e.message || e.error_description) || String(e)); }
    busy = false;
    if (again) { again = false; sync(); }
  }
  /* з хмари: беремо зміни після останньої синхронізації; запис, який змінено на пристрої й ще не відправлено, лишаємо пристрою */
  async function pull() {
    const base = ls.get(BK, {}), cur = snapshot(), since = ls.get(SK, null), ch = {};
    let from = 0, max = since;
    for (;;) {
      let q = sb.from('homelog_records').select('col,id,data,deleted,updated_at').eq('household_id', home.id).in('col', COLS)
        .order('updated_at', { ascending: true }).range(from, from + 999);
      if (since) q = q.gt('updated_at', since);
      const { data, error } = await q; if (error) throw error;
      for (const r of data) {
        const k = r.col + '/' + r.id, j = r.deleted ? null : JSON.stringify(r.data);
        if (!max || r.updated_at > max) max = r.updated_at;
        const localDirty = (cur[k] ?? null) !== (base[k] ?? null);
        if (localDirty) continue;                      // переможе пристрій — відправимо в push
        if ((cur[k] ?? null) !== j) ch[k] = j;
        if (j == null) delete base[k]; else base[k] = j;
      }
      if (data.length < 1000) break; from += 1000;
    }
    ls.set(BK, base); if (max) ls.set(SK, max);
    if (Object.keys(ch).length) { writeBack(ch); if (window.HL_reload) window.HL_reload(); }
  }
  /* у хмару: усе, що відрізняється від останнього синхронізованого стану */
  async function push() {
    const base = ls.get(BK, {}), cur = snapshot(), rows = [];
    for (const k of new Set([...Object.keys(base), ...Object.keys(cur)])) {
      if ((cur[k] ?? null) === (base[k] ?? null)) continue;
      const i = k.indexOf('/'); rows.push({ k, household_id: home.id, col: k.slice(0, i), id: k.slice(i + 1), data: cur[k] != null ? JSON.parse(cur[k]) : {}, deleted: cur[k] == null });
    }
    for (let i = 0; i < rows.length; i += 200) {
      const part = rows.slice(i, i + 200);
      const { error } = await sb.from('homelog_records').upsert(part.map(({ k, ...r }) => r), { onConflict: 'household_id,col,id' });
      if (error) throw error;
      const b = ls.get(BK, {}); for (const r of part) { if (r.deleted) delete b[r.k]; else b[r.k] = cur[r.k]; } ls.set(BK, b);
    }
  }

  /* ---------- фото (IndexedDB застосунку: homelog-photos / p) ---------- */
  let dbp = null;
  const idb = () => dbp || (dbp = new Promise((ok, no) => { const r = indexedDB.open('homelog-photos', 1); r.onupgradeneeded = () => r.result.createObjectStore('p'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }));
  const ptx = (mode, fn) => idb().then(db => new Promise((ok, no) => { const t = db.transaction('p', mode), q = fn(t.objectStore('p')); t.oncomplete = () => ok(q && q.result); t.onerror = () => no(t.error); }));
  async function photos() {
    const reads = ls.get(ARR.readings, []), want = new Set((Array.isArray(reads) ? reads : []).map(r => r && r.photo).filter(Boolean));
    const have = new Set(await ptx('readonly', s => s.getAllKeys()).catch(() => []));
    const up = new Set(ls.get(UK, []));
    for (const id of want) {
      if (have.has(id) && !up.has(id)) {                       // є на пристрої, ще не в хмарі
        const blob = await ptx('readonly', s => s.get(id)).catch(() => null);
        if (blob) { const { error } = await sb.storage.from(BUCKET).upload(home.id + '/' + id, blob, { upsert: true, contentType: blob.type || 'image/jpeg' });
          if (error && !/exists|duplicate/i.test(error.message || '')) throw new Error('Фото: ' + error.message); }
        up.add(id); ls.set(UK, [...up]);
      } else if (!have.has(id)) {                               // з іншого пристрою — завантажуємо
        const { data, error } = await sb.storage.from(BUCKET).download(home.id + '/' + id);
        if (!error && data) { await ptx('readwrite', s => s.put(data, id)); up.add(id); ls.set(UK, [...up]); }
      }
    }
    const gone = [...up].filter(id => !want.has(id));            // фото видалених або замінених показників
    if (gone.length) { const { error } = await sb.storage.from(BUCKET).remove(gone.map(id => home.id + '/' + id));
      if (!error) { gone.forEach(id => up.delete(id)); ls.set(UK, [...up]); } }
  }

  /* ---------- живі оновлення: зміни дружини / іншого пристрою ---------- */
  let liveT = 0;
  function live() {
    sb.channel('homelog-' + home.id).on('postgres_changes', { event: '*', schema: 'public', table: 'homelog_records', filter: 'household_id=eq.' + home.id },
      () => { clearTimeout(liveT); liveT = setTimeout(sync, 400); }).subscribe();
  }

  /* ---------- вхід ---------- */
  const ready = (async () => {
    try { const r = await withTimeout(sb.auth.getSession(), 6000, null); user = r && r.data && r.data.session ? r.data.session.user : null; } catch (e) { user = null; }
    if (/[?&](code|error)=/.test(location.search)) history.replaceState(null, '', location.pathname + location.hash);
    if (user) { try { await loadHome(); } catch (e) { setSt('error', e.message || String(e)); } }
    notify();
    if (user && home) start();
  })();
  sb.auth.onAuthStateChange((ev, s) => {
    const was = user && user.id; user = s && s.user || null;
    if (ev === 'SIGNED_IN' && user && !was) loadHome().then(() => { notify(); start(); }).catch(e => setSt('error', e.message || String(e)));
  });
  function start() {
    if (started) { sync(); return; } started = true;
    sync(); try { live(); } catch (e) {}
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
    addEventListener('online', sync); addEventListener('offline', () => setSt('offline'));
    setInterval(() => { if (document.visibilityState === 'visible') sync(); }, 120000);
  }

  window.HLCloud = {
    ready,
    state: () => { const md = user && user.user_metadata || {}; return { user: user ? { email: user.email || '', name: md.full_name || md.name || '', avatar: md.avatar_url || md.picture || '' } : null, home, ...st }; },
    onChange(f) { subs.add(f); return () => subs.delete(f); },
    async signIn() {
      const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: 'select_account' } } });
      if (error) throw error;
    },
    /* вихід: дані лишаються на пристрої, зв'язок із хмарою скидається */
    async signOut() { await sb.auth.signOut().catch(() => {}); user = null; home = null; [HK, BK, SK, UK, LK].forEach(ls.del); st.last = null; setSt('idle'); },
    syncNow: () => sync(),
    async members() { if (!home) return [];
      let r = await sb.from('homelog_members').select('email,role,joined_at').eq('household_id', home.id).order('added_at');
      if (r.error) r = await sb.from('homelog_members').select('email,role').eq('household_id', home.id).order('added_at');   // SQL зі статусом ще не запущено
      if (r.error) throw r.error; return r.data || []; },
    async addMember(email) { const { error } = await sb.from('homelog_members').upsert({ household_id: home.id, email: email.toLowerCase(), role: 'editor' }); if (error) throw error; },
    async removeMember(email) { const { error } = await sb.from('homelog_members').delete().eq('household_id', home.id).eq('email', email); if (error) throw error; }
  };
  notify();
  if (window.HL_syncUI) window.HL_syncUI();
})();
