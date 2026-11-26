export const $ = (s, r = document) => r.querySelector(s);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const rs = n => '₹' + (Math.round(n * 100) / 100).toLocaleString('en-IN');
export const TOKEN_KEY = 'token';
export const token = () => localStorage.getItem(TOKEN_KEY);

export async function api(path, method = 'GET', body) {
  const r = await fetch('/api' + path, {
    method, headers: { 'Content-Type': 'application/json', ...(token() ? { Authorization: 'Bearer ' + token() } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401) localStorage.removeItem(TOKEN_KEY);
    throw Object.assign(new Error(d.error || 'Request failed'), { status: r.status });
  }
  return d;
}

export function toast(msg, err) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.append(t); }
  t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
  clearTimeout(t._t); t._t = setTimeout(() => t.className = '', 3000);
}

// Mobile OTP login dialog. Resolves with user on success, null if cancelled.
export function loginDialog() {
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    d.innerHTML = `<div class="card">
      <h3>Login with mobile number</h3>
      <div id="step1"><label>Mobile number<div class="row"><span class="pre">+91</span>
        <input id="mob" inputmode="numeric" maxlength="10" placeholder="10-digit number"></div></label>
        <button class="btn" id="send">Send OTP</button></div>
      <div id="step2" hidden><p class="muted" id="sent"></p><div id="dev" class="hint" hidden></div>
        <label>Enter OTP<input id="otp" inputmode="numeric" maxlength="6" placeholder="6-digit OTP"></label>
        <label>Your name (new users)<input id="nm" maxlength="60" placeholder="Name"></label>
        <button class="btn" id="ver">Verify &amp; Login</button>
        <button class="link" id="back">Change number</button></div>
      <p id="err" class="error"></p><button class="link" id="x">Cancel</button></div>`;
    document.body.append(d); d.showModal();
    const q = s => d.querySelector(s); const err = m => q('#err').textContent = m || '';
    q('#x').onclick = () => { d.close(); d.remove(); resolve(null); };
    q('#back').onclick = () => { q('#step1').hidden = false; q('#step2').hidden = true; err(); };
    q('#send').onclick = async () => {
      err(); try {
        const r = await api('/auth/send-otp', 'POST', { mobile: q('#mob').value.trim() });
        q('#step1').hidden = true; q('#step2').hidden = false;
        q('#sent').textContent = 'OTP sent to +91 ' + q('#mob').value;
        if (r.devOtp) { q('#dev').hidden = false; q('#dev').textContent = 'Test mode — your OTP is ' + r.devOtp; }
        q('#otp').focus();
      } catch (e) { err(e.message); }
    };
    q('#ver').onclick = async () => {
      err(); try {
        const r = await api('/auth/verify', 'POST', { mobile: q('#mob').value.trim(), otp: q('#otp').value.trim(), name: q('#nm').value });
        localStorage.setItem(TOKEN_KEY, r.token); d.close(); d.remove(); resolve(r.user);
      } catch (e) { err(e.message); }
    };
  });
}
