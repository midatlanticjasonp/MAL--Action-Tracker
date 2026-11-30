/* ══════════════════════════════════════════════════════════════════════
   VesselTrack — Office sign-in gate (Firebase Authentication)

   Used by index.html and suppliers.html. Shows a full-screen sign-in
   overlay until the user is signed in AND has a profile at
   users/{uid} with the required role (e.g. "office").

   Profiles are created by an administrator in the Firebase console —
   see docs/REPAIR_WORKFLOW_SETUP.md. Users cannot write their own role.

   VTAuth.mount({ app, db, role, appName, onReady(profile), onSignedOut() })
   VTAuth.signOut()
   VTAuth.profile  → { uid, email, name, role, vessel? } | null
   ══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  const PROFILE_CACHE_KEY = 'vt_auth_profile_v1';
  let _auth = null, _opts = null, _overlay = null, _readyFired = false, _rejectMsg = '';

  const CSS = `
  .vtauth-overlay{position:fixed;inset:0;z-index:99999;background:linear-gradient(135deg,#0b2b33 0%,#00756a 100%);
    display:flex;align-items:center;justify-content:center;font-family:'DM Sans',system-ui,sans-serif;}
  .vtauth-overlay.hidden{display:none;}
  .vtauth-card{background:#fff;border-radius:12px;padding:30px 30px 24px;width:min(380px,92vw);box-shadow:0 20px 60px rgba(0,0,0,.35);}
  .vtauth-brand{font-family:'Bebas Neue','DM Sans',sans-serif;font-size:28px;letter-spacing:1px;color:#00756a;line-height:1;}
  .vtauth-sub{font-size:13px;color:#6b7280;margin:6px 0 20px;}
  .vtauth-card label{display:block;font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:#4b5563;margin:0 0 5px;}
  .vtauth-card input{width:100%;box-sizing:border-box;height:40px;border:1px solid #d1d5db;border-radius:7px;padding:0 12px;font-size:14px;margin-bottom:14px;font-family:inherit;}
  .vtauth-card input:focus{outline:none;border-color:#00a896;box-shadow:0 0 0 3px rgba(0,168,150,.15);}
  .vtauth-btn{width:100%;height:42px;border:none;border-radius:7px;background:#00a896;color:#fff;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;}
  .vtauth-btn:disabled{opacity:.6;cursor:wait;}
  .vtauth-err{display:none;background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;border-radius:6px;padding:8px 10px;font-size:12.5px;margin-bottom:12px;line-height:1.45;}
  .vtauth-err.show{display:block;}
  .vtauth-link{background:none;border:none;color:#00756a;font-size:12px;cursor:pointer;margin-top:12px;padding:0;font-family:inherit;}
  .vtauth-foot{font-size:11px;color:#9ca3af;margin-top:16px;line-height:1.5;}`;

  function el(html) { const d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstChild; }

  function buildOverlay() {
    if (_overlay) return _overlay;
    const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
    _overlay = el(`
      <div class="vtauth-overlay" id="vtAuthOverlay" role="dialog" aria-modal="true" aria-labelledby="vtAuthTitle">
        <form class="vtauth-card" id="vtAuthForm" autocomplete="on">
          <div class="vtauth-brand" id="vtAuthTitle">VesselTrack</div>
          <div class="vtauth-sub" id="vtAuthSub">Sign in to continue</div>
          <div class="vtauth-err" id="vtAuthErr" role="alert"></div>
          <label for="vtAuthEmail">Email</label>
          <input id="vtAuthEmail" type="email" autocomplete="username" required>
          <label for="vtAuthPass">Password</label>
          <input id="vtAuthPass" type="password" autocomplete="current-password" required>
          <button class="vtauth-btn" id="vtAuthBtn" type="submit">Sign in</button>
          <button class="vtauth-link" id="vtAuthReset" type="button">Forgot password?</button>
          <div class="vtauth-foot">Every change you make is recorded against your name in the audit trail.</div>
        </form>
      </div>`);
    document.body.appendChild(_overlay);
    _overlay.querySelector('#vtAuthForm').addEventListener('submit', e => { e.preventDefault(); doSignIn(); });
    _overlay.querySelector('#vtAuthReset').addEventListener('click', doReset);
    return _overlay;
  }

  function showOverlay(msg) {
    buildOverlay();
    if (_opts && _opts.appName) _overlay.querySelector('#vtAuthSub').textContent = 'Sign in to ' + _opts.appName;
    setError(msg || '');
    _overlay.classList.remove('hidden');
    setTimeout(() => { const e = document.getElementById('vtAuthEmail'); if (e && !e.value) e.focus(); }, 50);
  }
  function hideOverlay() { if (_overlay) _overlay.classList.add('hidden'); }
  function setError(msg) {
    const e = _overlay && _overlay.querySelector('#vtAuthErr'); if (!e) return;
    e.textContent = msg; e.classList.toggle('show', !!msg);
  }
  function setBusy(b) {
    const btn = _overlay && _overlay.querySelector('#vtAuthBtn'); if (!btn) return;
    btn.disabled = b; btn.textContent = b ? 'Signing in…' : 'Sign in';
  }

  function friendlyError(err) {
    const c = (err && err.code) || '';
    if (/wrong-password|invalid-credential|user-not-found|invalid-login/.test(c)) return 'Incorrect email or password.';
    if (/too-many-requests/.test(c)) return 'Too many attempts. Wait a few minutes and try again.';
    if (/network-request-failed/.test(c)) return 'No connection. Sign-in needs internet the first time on each device.';
    if (/user-disabled/.test(c)) return 'This account has been disabled. Contact your administrator.';
    return (err && err.message) || 'Sign-in failed.';
  }

  function doSignIn() {
    const email = document.getElementById('vtAuthEmail').value.trim();
    const pass = document.getElementById('vtAuthPass').value;
    if (!email || !pass) { setError('Enter your email and password.'); return; }
    setBusy(true); setError('');
    _auth.signInWithEmailAndPassword(email, pass)
      .catch(err => setError(friendlyError(err)))
      .finally(() => setBusy(false));
  }

  function doReset() {
    const email = document.getElementById('vtAuthEmail').value.trim();
    if (!email) { setError('Type your email above first, then click "Forgot password?".'); return; }
    _auth.sendPasswordResetEmail(email)
      .then(() => setError('Password reset email sent to ' + email + '.'))
      .catch(err => setError(friendlyError(err)));
  }

  function readCachedProfile(uid) {
    try { const p = JSON.parse(localStorage.getItem(PROFILE_CACHE_KEY) || 'null'); return p && p.uid === uid ? p : null; }
    catch (e) { return null; }
  }
  function writeCachedProfile(p) { try { localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(p)); } catch (e) {} }
  function clearCachedProfile() { try { localStorage.removeItem(PROFILE_CACHE_KEY); } catch (e) {} }

  function accept(profile) {
    VTAuth.profile = profile;
    hideOverlay();
    if (!_readyFired) { _readyFired = true; _opts.onReady && _opts.onReady(profile); }
  }

  function reject(msg) {
    VTAuth.profile = null;
    clearCachedProfile();
    _rejectMsg = msg;          // keep it visible through the sign-out callback
    showOverlay(msg);
    _auth.signOut().catch(() => {});
  }

  function onUser(user) {
    if (!user) {
      VTAuth.profile = null;
      if (_readyFired) { _readyFired = false; _opts.onSignedOut && _opts.onSignedOut(); }
      showOverlay(_rejectMsg);
      _rejectMsg = '';
      return;
    }
    // Offline start-up: trust the cached profile so the app still opens at sea,
    // then confirm against the server once we're connected.
    const cached = readCachedProfile(user.uid);
    if (cached && cached.role === _opts.role) accept(cached);

    _opts.db.ref('users/' + user.uid).once('value').then(snap => {
      const p = snap.val();
      if (!p || p.role !== _opts.role) {
        reject(p ? 'Your account (' + (user.email || '') + ') does not have ' + _opts.role + ' access.'
                 : 'Your account (' + (user.email || '') + ') has not been set up yet. Ask your administrator to add it under users/' + user.uid + '.');
        return;
      }
      const profile = { uid: user.uid, email: user.email || '', name: p.name || user.email || 'Unknown', role: p.role, vessel: p.vessel || null };
      writeCachedProfile(profile);
      if (!_readyFired) accept(profile);
      else VTAuth.profile = profile;
    }).catch(err => {
      if (!cached) showOverlay('Could not load your profile: ' + (err && err.message || err));
    });
  }

  const VTAuth = {
    profile: null,
    mount(opts) {
      _opts = opts;
      _auth = opts.app.auth();
      buildOverlay();
      if (!_auth.currentUser) showOverlay('');
      _auth.onAuthStateChanged(onUser);
    },
    signOut() {
      clearCachedProfile();
      return _auth ? _auth.signOut() : Promise.resolve();
    }
  };
  window.VTAuth = VTAuth;
})();
