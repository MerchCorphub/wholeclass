// WholeClass — connection to the WholeClass database (Supabase).
// Members only ever read and write their own rows; access and payments change only through server functions.
(function () {
  const URL_ = 'https://uiwbwiznuradpmfdeeuy.supabase.co';
  const KEY_ = 'sb_publishable_30tCXrsJgIoyAdROi6WhcQ_mV-vEz5t';
  let client = null, loading = null;

  function lib() {
    if (window.supabase && window.supabase.createClient) return Promise.resolve(window.supabase);
    if (!loading) loading = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.js';
      s.onload = () => res(window.supabase); s.onerror = rej; document.head.appendChild(s);
    });
    return loading;
  }
  async function sb() {
    if (!client) { const L = await lib(); client = L.createClient(URL_, KEY_, { auth: { persistSession: true, storageKey: 'wholeclass-auth', detectSessionInUrl: true } }); }
    return client;
  }
  const ok = r => { if (r.error) throw r.error; return r.data; };
  const here = () => location.origin + location.pathname.replace(/[^/]*$/, '');

  async function session() { const c = await sb(); return (await c.auth.getSession()).data.session; }
  async function onAuth(fn) { const c = await sb(); c.auth.onAuthStateChange((ev, s) => fn(ev, s)); }
  async function signUp(email, password, meta) {
    const c = await sb();
    const d = ok(await c.auth.signUp({ email, password, options: { data: meta || {}, emailRedirectTo: here() } }));
    return { user: d.user, session: d.session };
  }
  async function signIn(email, password) { const c = await sb(); return ok(await c.auth.signInWithPassword({ email, password })).session; }
  async function signOut() { try { const c = await sb(); await c.auth.signOut(); } catch (e) {} }
  async function resetPassword(email) { const c = await sb(); ok(await c.auth.resetPasswordForEmail(email, { redirectTo: here() + '?reset=1' })); }
  async function setPassword(pw) { const c = await sb(); ok(await c.auth.updateUser({ password: pw })); }
  async function rpc(name, args) { const c = await sb(); return ok(await c.rpc(name, args || {})); }

  async function ensureMember(meta) {
    const s = await session(); if (!s) return null;
    const m = (s.user && s.user.user_metadata) || {};
    meta = meta || {};
    return rpc('ensure_member', { p_first: meta.first || m.first || '', p_last: meta.last || m.last || '', p_faith: meta.faith || m.faith || 'biblical',
      p_adult: !!(meta.adult || m.adult), p_agreed: !!(meta.agreed || m.agreed) });
  }
  async function loadProgress() { const c = await sb(), s = await session(); return ok(await c.from('progress').select('*').eq('member_id', s.user.id).maybeSingle()); }
  async function saveProgress(p) {
    const c = await sb(), s = await session(); if (!s) return;
    ok(await c.from('progress').upsert({ member_id: s.user.id, ...p }, { onConflict: 'member_id' }));
  }
  async function saveDay(entry) {
    const c = await sb(), s = await session(); if (!s) return;
    ok(await c.from('day_entries').upsert({ member_id: s.user.id, ...entry }, { onConflict: 'member_id,day' }));
  }
  async function updateMember(patch) { const c = await sb(), s = await session(); if (!s) return; ok(await c.from('members').update(patch).eq('id', s.user.id)); }
  async function access() { return rpc('my_access'); }
  async function price() { const c = await sb(); const r = ok(await c.from('prices').select('amount').eq('kind', 'individual').maybeSingle()); return r ? Number(r.amount) : 20; }
  async function interest(course) { const c = await sb(), s = await session(); if (!s) return; ok(await c.from('course_interest').upsert({ member_id: s.user.id, course }, { onConflict: 'member_id,course' })); }

  async function pay(action, extra) {
    const c = await sb(), s = await session(); if (!s) throw new Error('Please sign in again.');
    const r = await fetch(URL_ + '/functions/v1/stripe-pay', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.access_token, apikey: KEY_ },
      body: JSON.stringify({ action, ...(extra || {}) }) });
    let d = {}; try { d = await r.json(); } catch (e) {}
    if (!r.ok) throw new Error(d.error || 'Payment could not be started.');
    return d;
  }
  async function checkout(product, season) { const d = await pay('checkout', product ? (season ? { product, season } : { product }) : {}); location.href = d.url; }
  async function confirmPayment(id) { return pay('confirm', { session_id: id }); }

  // ---------- Daily thoughts and push reminders ----------
  const b64ToBytes = b => { const p = '='.repeat((4 - b.length % 4) % 4), s = atob((b + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(s, ch => ch.charCodeAt(0)); };
  const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = () => navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  async function swReg() { if (!('serviceWorker' in navigator)) return null; try { await navigator.serviceWorker.register('sw.js'); } catch (e) {} return navigator.serviceWorker.ready; }
  async function pushStatus() {
    // 'unsupported' | 'needs-home-screen' (iPhone outside the home-screen app) | 'blocked' | 'on' | 'off'
    if (isIOS() && !isStandalone()) return 'needs-home-screen';
    if (!pushSupported()) return 'unsupported';
    if (Notification.permission === 'denied') return 'blocked';
    const reg = await swReg(); const sub = reg && await reg.pushManager.getSubscription();
    return sub && Notification.permission === 'granted' ? 'on' : 'off';
  }
  async function enablePush() {
    if (!pushSupported()) throw new Error('This browser can’t receive notifications.');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error(perm === 'denied' ? 'Notifications are blocked for WholeClass. Turn them on in your phone or browser settings.' : 'Notifications were not turned on.');
    const reg = await swReg(), key = await rpc('push_public_key');
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
    const j = sub.toJSON();
    await rpc('save_push_subscription', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_user_agent: navigator.userAgent });
    return 'on';
  }
  async function disablePush() {
    const reg = await swReg(), sub = reg && await reg.pushManager.getSubscription();
    if (sub) { try { await rpc('delete_push_subscription', { p_endpoint: sub.endpoint }); } catch (e) {} await sub.unsubscribe(); }
    return 'off';
  }
  async function sendThought(thoughtId, mode) {
    const s = await session(); if (!s) throw new Error('Please sign in again.');
    const r = await fetch(URL_ + '/functions/v1/daily-push', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.access_token, apikey: KEY_ },
      body: JSON.stringify({ mode: ['test', 'reminder-test'].includes(mode) ? mode : 'send', thought_id: thoughtId }) });
    let d = {}; try { d = await r.json(); } catch (e) {}
    if (!r.ok) throw new Error(d.error || 'The notification could not be sent.');
    return d;
  }
  const thoughtLink = t => !t || !t.link_type ? null : t.link_type === 'chapter' ? 'read.html?ch=' + t.link_n : t.link_type === 'episode' ? 'listen.html?s=' + t.link_season + '&ep=' + t.link_n : 'listen.html?short=' + t.link_n;

  window.WC = { session, onAuth, signUp, signIn, signOut, resetPassword, setPassword, ensureMember, loadProgress, saveProgress, saveDay, updateMember,
    access, price, interest, checkout, confirmPayment,
    redeemKey: code => rpc('redeem_book_key', { p_code: code }),
    joinGroup: code => rpc('join_group', { p_code: code }),
    giveSeat: to => rpc('give_seat', { p_to: to || '' }),
    acceptSeat: code => rpc('accept_seat', { p_code: code }),
    exportData: () => rpc('export_my_data'),
    bookContents: () => rpc('book_contents'),
    seriesContents: () => rpc('series_contents'),
    episodes: () => rpc('series_episode_list'),
    episodeUrl: async path => { const c = await sb(); return ok(await c.storage.from('episodes').createSignedUrl(path, 4 * 3600)).signedUrl; },
    uploadEpisode: async (path, file) => { const c = await sb(); return ok(await c.storage.from('episodes').upload(path, file, { upsert: true, contentType: file.type || 'audio/mpeg', cacheControl: '3600' })); },
    removeEpisodeFile: async path => { const c = await sb(); return ok(await c.storage.from('episodes').remove([path])); },
    // Activity tracker: fire-and-forget, never interrupts the member
    track: (type, season, n, event, seconds, pct) => { rpc('track_view', { p_type: type, p_season: season || 0, p_n: n, p_event: event, p_seconds: Math.round(seconds || 0), p_pct: pct == null ? null : Math.round(pct) }).catch(() => {}); },
    trackAudio: (au, type, season, n) => {
      // counts real listening time (sent every 30 s while playing, and on pause) and the furthest point reached
      let acc = 0, lastT = null, done = false;
      const pct = () => au.duration ? Math.min(100, au.currentTime / au.duration * 100) : 0;
      const flush = () => { if (acc >= 1) { const s = acc; acc = 0; WC.track(type, season, n, 'listen', s, pct()); } };
      au.addEventListener('timeupdate', () => {
        if (!au.paused && lastT != null) { const d = au.currentTime - lastT; if (d > 0 && d < 3) acc += d / (au.playbackRate || 1); }
        lastT = au.currentTime;
        if (acc >= 30) flush();
        if (!done && au.duration && au.currentTime / au.duration >= 0.95) { done = true; flush(); WC.track(type, season, n, 'complete', 0, 100); }
      });
      au.addEventListener('pause', () => { flush(); lastT = null; });
      au.addEventListener('seeking', () => { lastT = null; });
      window.addEventListener('pagehide', flush);
    },
    todayThought: () => rpc('today_thought'), pastThoughts: n => rpc('past_thoughts', { p_limit: n || 30 }), thoughtLink,
    pushStatus, enablePush, disablePush, sendThought, isIOS, isStandalone,
    shorts: () => rpc('list_shorts'),
    shortUrl: async path => { const c = await sb(); return ok(await c.storage.from('shorts').createSignedUrl(path, 4 * 3600)).signedUrl; },
    uploadShort: async (path, file) => { const c = await sb(); return ok(await c.storage.from('shorts').upload(path, file, { upsert: true, contentType: file.type || 'video/mp4', cacheControl: '3600' })); },
    removeShortFile: async path => { const c = await sb(); return ok(await c.storage.from('shorts').remove([path])); },
    chapterAudio: n => rpc('chapter_audio', { p_n: n }),
    chapterAudioUrl: async path => { const c = await sb(); return ok(await c.storage.from('book-audio').createSignedUrl(path, 4 * 3600)).signedUrl; },
    uploadChapterAudio: async (path, file) => { const c = await sb(); return ok(await c.storage.from('book-audio').upload(path, file, { upsert: true, contentType: file.type || 'audio/mpeg', cacheControl: '3600' })); },
    removeChapterAudioFile: async path => { const c = await sb(); return ok(await c.storage.from('book-audio').remove([path])); },
    lesson: async n => { const c = await sb(); return ok(await c.from('series_lessons').select('n,title,html').eq('n', n).maybeSingle()); },
    chapter: async n => { const c = await sb(); return ok(await c.from('book_chapters').select('n,title,html').eq('n', n).maybeSingle()); },
    rpc,
    eraseAnswers: () => rpc('erase_my_answers') };
})();
