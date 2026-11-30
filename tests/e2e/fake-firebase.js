// Minimal in-browser stand-in for the Firebase compat SDK (app + database + auth),
// persisted in localStorage so several tabs share one "server". Test use only.
(function () {
  const KEY = '__fakedb_v1', ONLINE_KEY = '__fake_online';
  const load = () => JSON.parse(localStorage.getItem(KEY) || '{}');
  let tree = load();
  let online = localStorage.getItem(ONLINE_KEY) !== '0';
  const listeners = new Set();
  const connListeners = new Set();
  let pendingWhileOffline = [];

  const clone = v => v === undefined ? null : JSON.parse(JSON.stringify(v));
  const parts = p => String(p || '').split('/').filter(Boolean);
  function getAt(t, p) { let c = t; for (const k of parts(p)) { if (c == null || typeof c !== 'object') return null; c = c[k]; } return c === undefined ? null : c; }
  function resolveSv(v) {
    if (v && typeof v === 'object') {
      if (v['.sv'] === 'timestamp') return Date.now();
      const o = Array.isArray(v) ? [] : {};
      Object.keys(v).forEach(k => { const r = resolveSv(v[k]); if (r !== null && r !== undefined) o[k] = r; });
      return Object.keys(o).length ? o : null;
    }
    return v;
  }
  function setAt(t, p, v) {
    const ks = parts(p);
    if (!ks.length) return resolveSv(v) || {};
    let c = t;
    for (let i = 0; i < ks.length - 1; i++) { if (c[ks[i]] == null || typeof c[ks[i]] !== 'object') c[ks[i]] = {}; c = c[ks[i]]; }
    const last = ks[ks.length - 1];
    const rv = resolveSv(v);
    if (rv === null || rv === undefined) { if (Array.isArray(c)) c[last] = undefined; else delete c[last]; } else c[last] = rv;
    return t;
  }
  function persist() { localStorage.setItem(KEY, JSON.stringify(tree)); notifyAll(); }
  function applyWrite(fn) {
    if (!online) { pendingWhileOffline.push(fn); return Promise.resolve(); }
    fn(); persist(); window.__fakeWrites = (window.__fakeWrites || 0) + 1; return Promise.resolve();
  }
  window.addEventListener('storage', e => { if (e.key === KEY) { tree = load(); notifyAll(); } });

  function snap(key, val) {
    return { key, val: () => clone(val), exists: () => val !== null && val !== undefined,
             forEach(cb) { if (val && typeof val === 'object') Object.keys(val).forEach(k => cb(snap(k, val[k]))); } };
  }
  function queryFilter(val, q) {
    if (!q || !val || typeof val !== 'object') return val;
    const o = {}; Object.keys(val).forEach(k => { if (val[k] && val[k][q.child] === q.eq) o[k] = val[k]; });
    return Object.keys(o).length ? o : null;
  }
  function current(l) { return queryFilter(clone(getAt(tree, l.path)), l.q); }
  function fire(l) {
    const now = current(l);
    if (l.event === 'value') {
      const s = JSON.stringify(now);
      if (s !== l.last) { l.last = s; setTimeout(() => l.cb(snap(parts(l.path).pop() || null, now)), 0); }
      return;
    }
    const prev = l.prev || {}, cur = (now && typeof now === 'object') ? now : {};
    if (l.event === 'child_added') Object.keys(cur).forEach(k => { if (!(k in prev)) setTimeout(() => l.cb(snap(k, cur[k])), 0); });
    if (l.event === 'child_changed') Object.keys(cur).forEach(k => { if (k in prev && JSON.stringify(prev[k]) !== JSON.stringify(cur[k])) setTimeout(() => l.cb(snap(k, cur[k])), 0); });
    if (l.event === 'child_removed') Object.keys(prev).forEach(k => { if (!(k in cur)) setTimeout(() => l.cb(snap(k, prev[k])), 0); });
    l.prev = clone(cur);
  }
  function notifyAll() { listeners.forEach(fire); }

  let pushCounter = 0;
  function pushId() { return '-N' + Date.now().toString(36) + (pushCounter++).toString(36).padStart(4, '0') + Math.random().toString(36).slice(2, 6); }

  function Ref(path, q) {
    this.path = parts(path).join('/'); this.q = q || null;
    this.key = parts(path).pop() || null;
  }
  Ref.prototype.child = function (p) { return new Ref(this.path + '/' + p); };
  Ref.prototype.orderByChild = function (c) { return new Ref(this.path, { child: c }); };
  Ref.prototype.equalTo = function (v) { return new Ref(this.path, Object.assign({}, this.q, { eq: v })); };
  Ref.prototype.on = function (event, cb) {
    if (this.path === '.info/connected') { connListeners.add(cb); setTimeout(() => cb(snap('connected', online)), 0); return cb; }
    const l = { path: this.path, q: this.q, event, cb, ref: this };
    if (event === 'child_added') l.prev = {};
    else if (event !== 'value') l.prev = clone(current(l)) || {};
    listeners.add(l); fire(l); return cb;
  };
  Ref.prototype.off = function (event, cb) {
    listeners.forEach(l => { if (l.path === this.path && (!event || l.event === event) && (!cb || l.cb === cb)) listeners.delete(l); });
  };
  Ref.prototype.once = function () { const v = current({ path: this.path, q: this.q }); return Promise.resolve(snap(this.key, v)); };
  Ref.prototype.set = function (v) { const p = this.path; return applyWrite(() => { tree = setAt(tree, p, clone(v)); }); };
  Ref.prototype.remove = function () { return this.set(null); };
  Ref.prototype.update = function (obj) {
    const base = this.path;
    if (window.__fakeDeny && Object.keys(obj).some(k => window.__fakeDeny.test((base + '/' + k)))) {
      const e = new Error('PERMISSION_DENIED: Permission denied'); e.code = 'PERMISSION_DENIED'; return Promise.reject(e);
    }
    return applyWrite(() => { Object.keys(obj).forEach(k => { tree = setAt(tree, base + '/' + k, clone(obj[k])); }); });
  };
  Ref.prototype.push = function () { return new Ref(this.path + '/' + pushId()); };
  Ref.prototype.transaction = function (fn) {
    const cur = clone(getAt(tree, this.path));
    const next = fn(cur);
    if (next === undefined) return Promise.resolve({ committed: false, snapshot: snap(this.key, cur) });
    return this.set(next).then(() => ({ committed: true, snapshot: snap(this.key, next) }));
  };

  // ── auth ──
  const ACCOUNTS = JSON.parse(localStorage.getItem('__fake_accounts') || '{}'); // email → {uid,password}
  let authUser = JSON.parse(localStorage.getItem('__fake_authuser_' + location.pathname) || 'null');
  const authCbs = [];
  const Auth = {
    get currentUser() { return authUser; },
    onAuthStateChanged(cb) { authCbs.push(cb); setTimeout(() => cb(authUser), 0); return () => {}; },
    signInWithEmailAndPassword(email, pw) {
      const a = ACCOUNTS[email];
      if (!a || a.password !== pw) { const e = new Error('bad'); e.code = 'auth/invalid-credential'; return Promise.reject(e); }
      authUser = { uid: a.uid, email };
      localStorage.setItem('__fake_authuser_' + location.pathname, JSON.stringify(authUser));
      authCbs.forEach(cb => setTimeout(() => cb(authUser), 0));
      return Promise.resolve({ user: authUser });
    },
    signOut() { authUser = null; localStorage.removeItem('__fake_authuser_' + location.pathname); authCbs.forEach(cb => setTimeout(() => cb(null), 0)); return Promise.resolve(); },
    sendPasswordResetEmail() { return Promise.resolve(); }
  };

  const Database = { ref: p => new Ref(p || '') };
  function App(name) { this.name = name; }
  App.prototype.auth = function () { return Auth; };
  App.prototype.delete = function () { return Promise.resolve(); };
  App.prototype.database = function () { return Database; };

  const fb = {
    initializeApp: (cfg, name) => new App(name || '[DEFAULT]'),
    app: () => { throw new Error('no default app'); },
    database: Object.assign(() => Database, { ServerValue: { TIMESTAMP: { '.sv': 'timestamp' } } }),
    auth: () => Auth
  };
  window.firebase = fb;
  window.__fake = {
    tree: () => clone(tree),
    get: p => clone(getAt(tree, p)),
    setOnline(v) {
      online = v; localStorage.setItem(ONLINE_KEY, v ? '1' : '0');
      connListeners.forEach(cb => setTimeout(() => cb(snap('connected', v)), 0));
      if (v && pendingWhileOffline.length) { const q = pendingWhileOffline; pendingWhileOffline = []; q.forEach(fn => fn()); persist(); }
    }
  };
})();
