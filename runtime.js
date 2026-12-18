/* Dungeons After Midnight loot council: connects the page to Supabase.
   It gives the page the same small set of calls it used on Claude (db, user, downloads),
   and adds Discord sign-in, the waiting-for-approval screen and the officer tools. */
(() => {
  'use strict';
  const CFG = window.GUILD_CONFIG || {};
  const GUILD = CFG.guildName || 'Dungeons After Midnight';
  const $ = s => document.querySelector(s);
  const el = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (k === 'class') e.className = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : String(k));
    return e;
  };
  const clone = v => (v == null ? v : JSON.parse(JSON.stringify(v)));
  const ROLE_LABEL = { owner: 'Owner', officer: 'Officer', raider: 'Raider', viewer: 'Viewer', pending: 'Waiting' };

  window.__gate = true; // the page waits until sign-in is sorted out
  const domReady = new Promise(r => (document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', r, { once: true }) : r()));

  // ------------------------------------------------------------------ screens shown before the page
  async function screen(title, ...body) {
    await domReady;
    const m = $('#main');
    if (!m) return;
    m.replaceChildren(el('div', { class: 'panel', style: { maxWidth: '560px', margin: '40px auto' } },
      el('h1', { style: { marginTop: 0 } }, title), ...body));
    const mode = $('#mode');
    if (mode) mode.textContent = title === 'Sign in' ? 'Signed out' : title === 'Waiting for an officer' ? 'Waiting' : '';
    document.querySelectorAll('#qsb,#thm').forEach(b => { b.hidden = true; });
    const g = $('#gname'); if (g) g.textContent = GUILD;
    document.title = GUILD + ' loot council';
  }
  const p = (t, cls) => el('p', { class: cls || '' }, t);

  // ------------------------------------------------------------------ errors in the page's terms
  function pageError(err) {
    const e = new Error((err && (err.message || err.msg)) || 'Request failed');
    const c = err && (err.code || '');
    const st = err && err.status;
    if (c === '42501' || st === 401 || st === 403 || /row-level security|permission denied|Only the owner/i.test(e.message)) e.code = 'invalid_argument';
    else if (c === 'P0002' || /not_found/.test(e.message)) e.code = 'not_found';
    else if (c === 'PGRST301' || /JWT/i.test(e.message)) e.code = 'unauthenticated';
    else e.code = err && err.name === 'TypeError' ? 'unavailable' : (c || 'unknown');
    return e;
  }
  const split = path => {
    const i = String(path).indexOf('/');
    if (i < 1) throw Object.assign(new Error('Bad path ' + path), { code: 'invalid_argument' });
    return [path.slice(0, i), path.slice(i + 1)];
  };

  // ------------------------------------------------------------------ the database, shaped like the one on Claude
  function makeDb(sb) {
    const colls = new Map();   // coll -> { docs: Map(id -> data), cbs: Set, errs: Set, loaded, limit, order }
    const docLs = new Map();   // path -> { exists, data, cbs: Set, errs: Set, loaded }
    const pending = new Map(); // coll -> Set(ids) waiting to be re-read
    let flushT = null, everSubscribed = false, lastSync = Date.now();

    const collSnap = c => {
      const s = colls.get(c);
      const docs = [...s.docs.entries()].map(([id, data]) => ({ id, exists: true, data: () => clone(data) }));
      return { docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false } };
    };
    const docSnap = (path, s) => {
      const [, id] = split(path);
      return { id, exists: !!s.exists, data: () => (s.exists ? clone(s.data) : undefined), metadata: { fromCache: false } };
    };
    const emitColl = c => { const s = colls.get(c); if (!s || !s.loaded) return; const snap = collSnap(c); s.cbs.forEach(cb => { try { cb(snap); } catch (e) { console.error(e); } }); };
    const emitDoc = path => { const s = docLs.get(path); if (!s || !s.loaded) return; const snap = docSnap(path, s); s.cbs.forEach(cb => { try { cb(snap); } catch (e) { console.error(e); } }); };

    function trimLog(s) {
      if (!s.limit || s.docs.size <= s.limit) return;
      const keep = [...s.docs.entries()].sort((a, b) => (+(b[1] && b[1].at) || 0) - (+(a[1] && a[1].at) || 0)).slice(0, s.limit);
      s.docs = new Map(keep);
    }
    // apply what we now know about one record, everywhere it is shown
    function put(c, id, data) {
      const s = colls.get(c);
      if (s && s.loaded) {
        if (data === null) s.docs.delete(id); else { s.docs.set(id, data); trimLog(s); }
      }
      const d = docLs.get(c + '/' + id);
      if (d) { d.exists = data !== null; d.data = data; d.loaded = true; }
    }
    function emitFor(c, ids) {
      if (colls.has(c)) emitColl(c);
      ids.forEach(id => { if (docLs.has(c + '/' + id)) emitDoc(c + '/' + id); });
    }

    async function loadColl(c) {
      const s = colls.get(c);
      const m = new Map();
      if (s.limit) {
        let q = sb.from('docs').select('id,data').eq('coll', c).order('at_ms', { ascending: false, nullsFirst: false }).limit(s.limit);
        const { data, error } = await q;
        if (error) throw pageError(error);
        data.forEach(r => m.set(r.id, r.data));
      } else {
        for (let from = 0; ; from += 1000) {
          const { data, error } = await sb.from('docs').select('id,data').eq('coll', c).order('id').range(from, from + 999);
          if (error) throw pageError(error);
          data.forEach(r => m.set(r.id, r.data));
          if (data.length < 1000) break;
        }
      }
      s.docs = m; s.loaded = true;
      emitColl(c);
    }
    async function loadDoc(path) {
      const [c, id] = split(path);
      const { data, error } = await sb.from('docs').select('data').eq('coll', c).eq('id', id).maybeSingle();
      if (error) throw pageError(error);
      const s = docLs.get(path);
      s.exists = !!data; s.data = data ? data.data : null; s.loaded = true;
      emitDoc(path);
    }

    // live updates: note which records changed, then re-read them in one go
    function queue(c, id, deleted) {
      if (deleted) { put(c, id, null); emitFor(c, [id]); return; }
      if (!colls.has(c) && !docLs.has(c + '/' + id)) return;
      if (!pending.has(c)) pending.set(c, new Set());
      pending.get(c).add(id);
      clearTimeout(flushT); flushT = setTimeout(flush, 120);
    }
    async function flush() {
      const work = [...pending.entries()]; pending.clear();
      for (const [c, set] of work) {
        const ids = [...set];
        for (let i = 0; i < ids.length; i += 100) {
          const part = ids.slice(i, i + 100);
          const { data, error } = await sb.from('docs').select('id,data').eq('coll', c).in('id', part);
          if (error) { console.warn('Re-read failed', error); continue; }
          const got = new Map(data.map(r => [r.id, r.data]));
          part.forEach(id => put(c, id, got.has(id) ? got.get(id) : null));
          emitFor(c, part);
        }
      }
    }
    async function resyncAll() {
      lastSync = Date.now();
      for (const c of colls.keys()) loadColl(c).catch(e => colls.get(c).errs.forEach(f => f(e)));
      for (const path of docLs.keys()) loadDoc(path).catch(e => docLs.get(path).errs.forEach(f => f(e)));
    }
    sb.channel('docs-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'docs' }, pl => {
        const row = pl.eventType === 'DELETE' ? pl.old : pl.new;
        if (row && row.coll && row.id) queue(row.coll, row.id, pl.eventType === 'DELETE');
      })
      .subscribe(status => {
        if (status === 'SUBSCRIBED') { if (everSubscribed) resyncAll(); everSubscribed = true; }
      });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - lastSync > 60000) resyncAll(); });
    // Safety net: every 15 seconds, fetch only records changed since the last check.
    // Live updates usually get there first; this catches anything they miss (a dropped connection, a blocked network).
    let mark = null, polling = false;
    async function pollChanges() {
      if (polling || document.hidden) return;
      polling = true;
      try {
        if (!mark) {
          const { data } = await sb.from('docs').select('updated_at').order('updated_at', { ascending: false }).limit(1);
          mark = data && data[0] ? data[0].updated_at : new Date(0).toISOString();
          return;
        }
        const { data, error } = await sb.from('docs').select('coll,id,data,updated_at').gt('updated_at', mark).order('updated_at').limit(500);
        if (error || !data || !data.length) return;
        const touched = new Map();
        for (const r of data) {
          if (!colls.has(r.coll) && !docLs.has(r.coll + '/' + r.id)) continue;
          put(r.coll, r.id, r.data);
          if (!touched.has(r.coll)) touched.set(r.coll, []);
          touched.get(r.coll).push(r.id);
        }
        mark = data[data.length - 1].updated_at;
        touched.forEach((ids, c) => emitFor(c, ids));
      } catch (e) { /* try again next time */ } finally { polling = false; }
    }
    setInterval(pollChanges, 15000);
    pollChanges();
    setInterval(() => { if (!document.hidden && Date.now() - lastSync > 15 * 60000) resyncAll(); }, 60000);

    function collection(c, limit) {
      return {
        orderBy() { return this; },
        limit(n) { return collection(c, n); },
        onSnapshot(cb, err) {
          let s = colls.get(c);
          const first = !s;
          if (!s) { s = { docs: new Map(), cbs: new Set(), errs: new Set(), loaded: false, limit: limit || 0 }; colls.set(c, s); }
          s.cbs.add(cb); if (err) s.errs.add(err);
          if (first) loadColl(c).catch(e => { s.errs.forEach(f => f(e)); });
          else if (s.loaded) cb(collSnap(c));
          return () => { s.cbs.delete(cb); if (err) s.errs.delete(err); };
        },
      };
    }
    function doc(path) {
      const [c, id] = split(path);
      return {
        id,
        onSnapshot(cb, err) {
          let s = docLs.get(path);
          const first = !s;
          if (!s) { s = { exists: false, data: null, cbs: new Set(), errs: new Set(), loaded: false }; docLs.set(path, s); }
          s.cbs.add(cb); if (err) s.errs.add(err);
          if (first) loadDoc(path).catch(e => { s.errs.forEach(f => f(e)); });
          else if (s.loaded) cb(docSnap(path, s));
          return () => { s.cbs.delete(cb); };
        },
        async get() {
          const { data, error } = await sb.from('docs').select('data').eq('coll', c).eq('id', id).maybeSingle();
          if (error) throw pageError(error);
          return { id, exists: !!data, data: () => (data ? clone(data.data) : undefined) };
        },
        async set(data) {
          const body = clone(data || {});
          const { error } = await sb.from('docs').upsert({ coll: c, id, data: body }, { onConflict: 'coll,id' });
          if (error) throw pageError(error);
          put(c, id, body); emitFor(c, [id]);
        },
        async update(patch) {
          const { data, error } = await sb.rpc('doc_merge', { p_coll: c, p_id: id, p_patch: clone(patch || {}), p_create: false });
          if (error) {
            const e = pageError(error);
            // the record is there but the rules hid it from the update: that's a permission problem
            const known = (colls.get(c) && colls.get(c).docs.has(id)) || (docLs.get(path) && docLs.get(path).exists);
            if (e.code === 'not_found' && known) throw pageError({ code: '42501', message: 'permission denied' });
            throw e;
          }
          put(c, id, data); emitFor(c, [id]);
        },
        async delete() {
          const { data, error } = await sb.from('docs').delete().eq('coll', c).eq('id', id).select('id');
          if (error) throw pageError(error);
          const known = (colls.get(c) && colls.get(c).docs.has(id)) || (docLs.get(path) && docLs.get(path).exists);
          if (!data.length && known) throw pageError({ code: '42501', message: 'permission denied' });
          put(c, id, null); emitFor(c, [id]);
        },
      };
    }
    return { collection: c => collection(c), doc };
  }

  // ------------------------------------------------------------------ files
  const downloads = {
    async save({ filename, data }) {
      const type = /\.json$/i.test(filename) ? 'application/json' : /\.png$/i.test(filename) ? 'image/png' : /\.csv$/i.test(filename) ? 'text/csv' : 'text/plain';
      const blob = data instanceof Blob ? data : new Blob([data], { type });
      const a = el('a', { href: URL.createObjectURL(blob), download: filename, style: { display: 'none' } });
      document.body.append(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    },
  };

  // ------------------------------------------------------------------ sign-in
  let sb = null, session = null, me = null; // me = { role, name }
  const SB = window.SB = {
    get role() { return me && me.role; },
    get name() { return me && me.name; },
    get uid() { return session && session.user.id; },
    async signOut() { try { await sb.auth.signOut(); } catch (e) {} location.replace(location.pathname + location.hash); },
    async listMembers() {
      const { data, error } = await sb.from('members').select('user_id,role,display_name,avatar,joined_at,last_seen').order('joined_at');
      if (error) throw pageError(error);
      return data;
    },
    async setRole(uid, role) { const { error } = await sb.rpc('set_member_role', { p_user: uid, p_role: role }); if (error) throw pageError(error); },
    async removeMember(uid) { const { error } = await sb.rpc('remove_member', { p_user: uid }); if (error) throw pageError(error); },
    async restore(items, progress) {
      // send in pieces of about 200 KB so big files don't hit request limits
      let n = 0, part = [], size = 0;
      const send = async () => {
        if (!part.length) return;
        const { error } = await sb.rpc('restore_docs', { p_docs: part });
        if (error) throw pageError(error);
        n += part.length; part = []; size = 0; if (progress) progress(n, items.length);
      };
      for (const it of items) {
        const sz = JSON.stringify(it).length;
        if (part.length && (size + sz > 200000 || part.length >= 150)) await send();
        part.push(it); size += sz;
      }
      await send();
      return n;
    },
  };

  function signInScreen(note) {
    screen('Sign in',
      p('This is the ' + GUILD + ' raid and loot council page. Sign in with your Discord account to see it.'),
      note ? p(note, 'small') : null,
      el('button', { class: 'btn pri', style: { fontSize: '16px', padding: '10px 18px', marginTop: '6px' }, onclick: async e => {
        e.target.disabled = true; e.target.textContent = 'Opening Discord…';
        const { error } = await sb.auth.signInWithOAuth({ provider: 'discord', options: { redirectTo: location.origin + location.pathname } });
        if (error) { e.target.disabled = false; e.target.textContent = 'Sign in with Discord'; alert('Discord sign-in didn’t start: ' + error.message); }
      } }, 'Sign in with Discord'),
      p('New here? After you sign in, an officer approves you. Officers see your Discord name and picture.', 'muted small'));
    // coming back from Discord with the Back button: make the button usable again
    window.addEventListener('pageshow', () => { const btn = [...document.querySelectorAll('#main button')].find(x => /Discord/.test(x.textContent)); if (btn) { btn.disabled = false; btn.textContent = 'Sign in with Discord'; } });
  }
  function waitingScreen() {
    screen('Waiting for an officer',
      p('You’re signed in as ' + me.name + '. An officer needs to approve you before you can see the guild’s records.'),
      p('Let an officer know in Discord. This page checks every 30 seconds and opens by itself once you’re approved.', 'muted small'),
      el('button', { class: 'btn', onclick: () => SB.signOut() }, 'Sign out'));
    const t = setInterval(async () => {
      const { data } = await sb.rpc('ensure_member');
      if (data && data.role !== 'pending') { clearInterval(t); location.reload(); }
    }, 30000);
  }
  function setupScreen() {
    screen('Almost there',
      p('This page isn’t connected to its database yet. Open config.js and paste in the Project URL and the publishable key from your Supabase project (Project Settings › API Keys), then reload.'),
      p('The setup guide walks through it step by step.', 'muted small'));
  }

  async function addAccountButton() {
    await domReady;
    const mode = $('#mode');
    if (!mode || $('#acct')) return;
    const b = el('button', { id: 'acct', class: 'hbtn', type: 'button', title: 'Signed in as ' + me.name + ' (' + ROLE_LABEL[me.role] + '). Press to sign out.', 'aria-label': 'Sign out (' + me.name + ')', onclick: () => { if (confirm('Sign out of the guild page?')) SB.signOut(); } },
      el('span', { class: 'hl' }, 'Sign out'));
    b.insertAdjacentHTML('afterbegin', '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 17l-5-5 5-5"/><path d="M5 12h11"/></svg>');
    mode.after(b);
  }

  function makeGuildApi(sb) {
    // For the scheduled updates, which run in a browser signed in as an officer.
    return {
      whoami: () => ({ uid: session.user.id, role: me.role, name: me.name }),
      async get(path) { const [c, id] = split(path); const { data, error } = await sb.from('docs').select('data,version').eq('coll', c).eq('id', id).maybeSingle(); if (error) throw pageError(error); return data ? { exists: true, version: data.version, data: data.data } : { exists: false }; },
      async list(c) { const out = []; for (let from = 0; ; from += 1000) { const { data, error } = await sb.from('docs').select('id,data,version').eq('coll', c).order('id').range(from, from + 999); if (error) throw pageError(error); out.push(...data); if (data.length < 1000) break; } return out; },
      async write(ops) {
        const res = [];
        for (const o of ops || []) {
          const [c, id] = split(o.path);
          let r;
          if (o.op === 'set') r = await sb.from('docs').upsert({ coll: c, id, data: o.data || {} }, { onConflict: 'coll,id' });
          else if (o.op === 'merge' || o.op === 'update') r = await sb.rpc('doc_merge', { p_coll: c, p_id: id, p_patch: o.data || {}, p_create: o.op === 'merge' });
          else if (o.op === 'delete') r = await sb.from('docs').delete().eq('coll', c).eq('id', id);
          else throw new Error('Unknown op ' + o.op);
          if (r.error) throw Object.assign(pageError(r.error), { path: o.path, done: res.length });
          res.push({ path: o.path, ok: true });
        }
        return res;
      },
    };
  }

  async function boot() {
    if (!window.supabase || !CFG.supabaseUrl || !CFG.supabaseKey || /PASTE/i.test(CFG.supabaseUrl + CFG.supabaseKey)) { setupScreen(); return null; }
    sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' } });
    let res;
    try { res = await sb.auth.getSession(); } catch (e) { res = { data: {} }; }
    session = res.data && res.data.session;
    if (/[?&](code|error)=/.test(location.search)) history.replaceState(null, '', location.pathname + location.hash);
    if (!session) {
      const q = new URLSearchParams(location.search);
      signInScreen(q.get('error_description') ? 'Discord sign-in didn’t finish: ' + q.get('error_description') : null);
      return null;
    }
    const { data, error } = await sb.rpc('ensure_member');
    if (error) {
      screen('Can’t reach the guild records', p('The database answered: ' + error.message), p('If you just set up the site, check that setup.sql ran without errors in Supabase.', 'muted small'),
        el('button', { class: 'btn', onclick: () => location.reload() }, 'Try again'), ' ', el('button', { class: 'btn', onclick: () => SB.signOut() }, 'Sign out'));
      return null;
    }
    me = data;
    sb.auth.onAuthStateChange((ev, s) => { if (ev === 'SIGNED_OUT') location.reload(); else if (s) session = s; });
    if (me.role === 'pending') { waitingScreen(); return null; }
    const db = makeDb(sb);
    const user = {
      can: async perm => perm === 'data.write' ? (me.role === 'owner' || me.role === 'officer') : perm === 'data.interact' ? me.role === 'raider' : false,
      id: async () => session.user.id,
      profiles: async () => ({}), // keep officers anonymous in the change log
    };
    if (me.role === 'owner' || me.role === 'officer') window.guildApi = makeGuildApi(sb);
    window.__gate = false;
    domReady.then(() => document.querySelectorAll('#qsb,#thm').forEach(b => { b.hidden = false; }));
    addAccountButton();
    return { db, user };
  }

  const ready = boot().catch(e => { console.error(e); screen('Something went wrong', p(String(e && e.message || e)), el('button', { class: 'btn', onclick: () => location.reload() }, 'Reload')); return null; });
  window.claude = {
    async use(name) {
      if (name === 'downloads') return downloads;
      const rt = await ready;
      if (!rt) return new Promise(() => {}); // stay on the sign-in or waiting screen
      if (name === 'db') return rt.db;
      if (name === 'user') return rt.user;
      throw Object.assign(new Error('Not available: ' + name), { code: 'unavailable' });
    },
  };
})();
