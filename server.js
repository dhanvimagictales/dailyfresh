import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

// ---- tiny .env loader (no dependency) ----
const __dir = path.dirname(fileURLToPath(import.meta.url));
try {
  for (const l of fs.readFileSync(path.join(__dir, '.env'), 'utf8').split('\n')) {
    const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m && !l.trim().startsWith('#') && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
} catch {}

const { db } = await import('./db.js');
const E = process.env;
const PORT = +E.PORT || 3000;
const SECRET = E.SECRET || 'dev-secret-change-me';
const ADMINS = (E.ADMIN_MOBILES || '9999999999').split(',').map(s => s.trim());
const DEV_OTP = E.DEV_OTP !== 'false';
const CFG = {
  shopName: E.SHOP_NAME || 'Daily Fresh', upiId: E.UPI_ID || '', upiName: E.UPI_NAME || E.SHOP_NAME || 'Daily Fresh',
  deliveryFee: +(E.DELIVERY_FEE ?? 30), freeAbove: +(E.FREE_DELIVERY_ABOVE ?? 50),
  areaName: E.SERVICE_AREA_NAME || '',
  pincodes: (E.SERVICE_PINCODES || '').split(',').map(s => s.trim()).filter(Boolean), // empty = no restriction
  cod: E.COD_ENABLED !== 'false',
};
// ---- delivery slots: hourly 7 AM–10 PM, 30 min lead time, plus 'Within 30 minutes' and a custom-time request ----
const TZ = E.SHOP_TZ || 'Asia/Kolkata', OPEN = 7, CLOSE = 22, LEAD = +(E.SLOT_LEAD_MIN ?? 30);
const hr = h => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
function availableSlots() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
    .formatToParts(new Date()).map(x => [x.type, x.value]));
  const now = +p.hour * 60 + +p.minute, out = [];
  if (now >= OPEN * 60 && now + 30 <= CLOSE * 60) out.push('Within 30 minutes');
  for (const day of ['Today', 'Tomorrow'])
    for (let h = OPEN; h < CLOSE; h++)
      if (day === 'Tomorrow' || h * 60 >= now + LEAD) out.push(`${day} ${hr(h)} - ${hr(h + 1)}`);
  return out;
}
const serviceable = pin => !CFG.pincodes.length || CFG.pincodes.includes(pin);
if (!E.SECRET) console.warn('WARNING: SECRET not set; using insecure dev secret.');

// ---- helpers ----
const sha = s => crypto.createHash('sha256').update(SECRET + s).digest('hex');
const b64 = b => Buffer.from(b).toString('base64url');
const sign = p => { const d = b64(JSON.stringify(p)); return d + '.' + crypto.createHmac('sha256', SECRET).update(d).digest('base64url'); };
function verify(tok) {
  const [d, s] = (tok || '').split('.');
  if (!d || !s) return null;
  const good = crypto.createHmac('sha256', SECRET).update(d).digest('base64url');
  if (s.length !== good.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(good))) return null;
  const p = JSON.parse(Buffer.from(d, 'base64url').toString());
  return p.exp > Date.now() ? p : null;
}
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const bad = (m, c = 400) => { throw new HttpError(c, m); };
const validMobile = m => /^[6-9]\d{9}$/.test(m); // Indian 10-digit mobile
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);

async function sendSms(mobile, text) {
  if (E.TWILIO_SID && E.TWILIO_TOKEN && E.TWILIO_FROM) {
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${E.TWILIO_SID}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(`${E.TWILIO_SID}:${E.TWILIO_TOKEN}`).toString('base64') },
      body: new URLSearchParams({ To: '+91' + mobile, From: E.TWILIO_FROM, Body: text }),
    });
    if (!r.ok) throw new Error('SMS failed: ' + await r.text());
  } else console.log(`[SMS to ${mobile}] ${text}`);
}

const rate = new Map(); // ip -> [count, resetAt]
function limit(ip, max = 30, windowMs = 60000) {
  const n = Date.now(); let r = rate.get(ip);
  if (!r || r[1] < n) rate.set(ip, r = [0, n + windowMs]);
  if (++r[0] > max) bad('Too many requests, slow down', 429);
}

// ---- API routes ----
const routes = [];
const route = (method, pattern, auth, fn) =>
  routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), auth, fn });

// auth
route('POST', '/api/auth/send-otp', null, async ({ body }) => {
  const mobile = str(body.mobile, 10);
  if (!validMobile(mobile)) bad('Enter a valid 10-digit mobile number');
  const prev = db.prepare('SELECT sent_at FROM otps WHERE mobile=?').get(mobile);
  if (prev && Date.now() - prev.sent_at < 30000) bad('Please wait 30 seconds before requesting another OTP', 429);
  const code = String(crypto.randomInt(100000, 1000000));
  db.prepare('INSERT OR REPLACE INTO otps(mobile,code_hash,expires,attempts,sent_at) VALUES(?,?,?,0,?)')
    .run(mobile, sha(mobile + code), Date.now() + 5 * 60000, Date.now());
  await sendSms(mobile, `Your ${CFG.shopName} OTP is ${code}. Valid for 5 minutes.`);
  return { ok: true, ...(DEV_OTP ? { devOtp: code } : {}) };
});

route('POST', '/api/auth/verify', null, ({ body }) => {
  const mobile = str(body.mobile, 10), otp = str(body.otp, 6);
  const rec = db.prepare('SELECT * FROM otps WHERE mobile=?').get(mobile);
  if (!rec || rec.expires < Date.now()) bad('OTP expired. Request a new one');
  if (rec.attempts >= 5) bad('Too many wrong attempts. Request a new OTP', 429);
  if (rec.code_hash !== sha(mobile + otp)) {
    db.prepare('UPDATE otps SET attempts=attempts+1 WHERE mobile=?').run(mobile);
    bad('Incorrect OTP');
  }
  db.prepare('DELETE FROM otps WHERE mobile=?').run(mobile);
  const role = ADMINS.includes(mobile) ? 'admin' : 'customer';
  db.prepare('INSERT OR IGNORE INTO users(mobile,name,role) VALUES(?,?,?)').run(mobile, str(body.name, 60), role);
  db.prepare('UPDATE users SET role=? WHERE mobile=?').run(role, mobile); // admin list is the source of truth
  const u = db.prepare('SELECT * FROM users WHERE mobile=?').get(mobile);
  return { token: sign({ uid: u.id, exp: Date.now() + 30 * 864e5 }), user: u };
});

route('GET', '/api/config', null, () => CFG);
route('GET', '/api/slots', null, () => availableSlots());
route('GET', '/api/me', 'user', ({ user }) => user);
route('PUT', '/api/me', 'user', ({ user, body }) => {
  db.prepare('UPDATE users SET name=? WHERE id=?').run(str(body.name, 60), user.id);
  return db.prepare('SELECT * FROM users WHERE id=?').get(user.id);
});

// products
route('GET', '/api/products', null, () => db.prepare('SELECT * FROM products WHERE active=1 ORDER BY category,name').all());

// addresses
const addrFields = b => {
  const a = { label: str(b.label, 30), name: str(b.name, 60), phone: str(b.phone, 10),
    line1: str(b.line1), line2: str(b.line2), city: str(b.city, 60), pincode: str(b.pincode, 6) };
  if (!a.label || !a.name || !a.line1 || !a.city) bad('Label, name, address line 1 and city are required');
  if (!validMobile(a.phone)) bad('Enter a valid 10-digit phone for delivery');
  if (!/^\d{6}$/.test(a.pincode)) bad('Enter a valid 6-digit pincode');
  if (!serviceable(a.pincode)) bad(`Sorry, we only deliver to ${CFG.areaName || 'pincodes ' + CFG.pincodes.join(', ')} right now`);
  return a;
};
route('GET', '/api/addresses', 'user', ({ user }) =>
  db.prepare('SELECT * FROM addresses WHERE user_id=? AND deleted=0 ORDER BY is_default DESC,id DESC').all(user.id));
route('POST', '/api/addresses', 'user', ({ user, body }) => {
  const a = addrFields(body);
  const first = db.prepare('SELECT COUNT(*) c FROM addresses WHERE user_id=? AND deleted=0').get(user.id).c === 0;
  const r = db.prepare('INSERT INTO addresses(user_id,label,name,phone,line1,line2,city,pincode,is_default) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(user.id, a.label, a.name, a.phone, a.line1, a.line2, a.city, a.pincode, first ? 1 : 0);
  return db.prepare('SELECT * FROM addresses WHERE id=?').get(r.lastInsertRowid);
});
route('PUT', '/api/addresses/:id', 'user', ({ user, params, body }) => {
  const a = addrFields(body);
  const r = db.prepare('UPDATE addresses SET label=?,name=?,phone=?,line1=?,line2=?,city=?,pincode=? WHERE id=? AND user_id=? AND deleted=0')
    .run(a.label, a.name, a.phone, a.line1, a.line2, a.city, a.pincode, params.id, user.id);
  if (!r.changes) bad('Address not found', 404);
  return { ok: true };
});
route('POST', '/api/addresses/:id/default', 'user', ({ user, params }) => {
  db.prepare('UPDATE addresses SET is_default=0 WHERE user_id=?').run(user.id);
  db.prepare('UPDATE addresses SET is_default=1 WHERE id=? AND user_id=?').run(params.id, user.id);
  return { ok: true };
});
route('DELETE', '/api/addresses/:id', 'user', ({ user, params }) => {
  db.prepare('UPDATE addresses SET deleted=1,is_default=0 WHERE id=? AND user_id=?').run(params.id, user.id);
  return { ok: true };
});

// orders
const withItems = o => o && { ...o, address: JSON.parse(o.address_json || '{}'), address_json: undefined,
  items: db.prepare('SELECT * FROM order_items WHERE order_id=?').all(o.id) };

route('POST', '/api/orders', 'user', ({ user, body }) => {
  const method = body.payment_method;
  if (method === 'cod' ? !CFG.cod : method !== 'upi') bad('Choose a payment method');
  if (method === 'upi' && !CFG.upiId) bad('Online payment is not available right now');
  const slot = str(body.slot, 80);
  if (slot.startsWith('Custom: ') ? slot.length < 10 : !availableSlots().includes(slot)) bad('That delivery slot is no longer available. Please choose another');
  const addr = db.prepare('SELECT * FROM addresses WHERE id=? AND user_id=? AND deleted=0').get(body.address_id, user.id);
  if (!addr) bad('Select a delivery address');
  if (!serviceable(addr.pincode)) bad('This address is outside our delivery area');
  const lines = Array.isArray(body.items) ? body.items : [];
  if (!lines.length || lines.length > 50) bad('Cart is empty');

  db.exec('BEGIN IMMEDIATE');
  try {
    let subtotal = 0; const rows = [];
    for (const l of lines) {
      const qty = Number(l.qty);
      if (!(qty > 0) || qty > 50) bad('Invalid quantity');
      const p = db.prepare('SELECT * FROM products WHERE id=? AND active=1').get(l.product_id);
      if (!p) bad('A product in your cart is no longer available');
      if (p.stock < qty) bad(`Only ${p.stock} ${p.unit} of ${p.name} left`);
      subtotal += p.price * qty; rows.push([p, qty]);
    }
    subtotal = Math.round(subtotal * 100) / 100;
    const fee = subtotal >= CFG.freeAbove ? 0 : CFG.deliveryFee;
    const total = subtotal + fee;
    const { id, mobile, ...rest } = addr;
    const r = db.prepare('INSERT INTO orders(user_id,address_json,subtotal,delivery_fee,total,payment_method,note,slot) VALUES(?,?,?,?,?,?,?,?)')
      .run(user.id, JSON.stringify(rest), subtotal, fee, total, method, str(body.note, 300), slot);
    const oid = r.lastInsertRowid;
    for (const [p, qty] of rows) {
      db.prepare('INSERT INTO order_items(order_id,product_id,name,price,qty,unit) VALUES(?,?,?,?,?,?)').run(oid, p.id, p.name, p.price, qty, p.unit);
      db.prepare('UPDATE products SET stock=stock-? WHERE id=?').run(qty, p.id);
    }
    db.exec('COMMIT');
    return withItems(db.prepare('SELECT * FROM orders WHERE id=?').get(oid));
  } catch (e) { db.exec('ROLLBACK'); throw e; }
});
route('GET', '/api/orders', 'user', ({ user }) =>
  db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY id DESC').all(user.id).map(withItems));
route('GET', '/api/orders/:id', 'user', ({ user, params }) => {
  const o = db.prepare('SELECT * FROM orders WHERE id=? AND user_id=?').get(params.id, user.id);
  if (!o) bad('Order not found', 404);
  return withItems(o);
});
route('POST', '/api/orders/:id/paid', 'user', ({ user, params }) => {
  const r = db.prepare("UPDATE orders SET payment_status='submitted' WHERE id=? AND user_id=? AND payment_method='upi' AND payment_status IN ('pending','failed') AND status!='cancelled'")
    .run(params.id, user.id);
  if (!r.changes) bad('Cannot update payment for this order');
  return { ok: true };
});
function cancelOrder(id, userId) {
  const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
  if (!o || (userId && o.user_id !== userId)) bad('Order not found', 404);
  if (userId && o.status !== 'placed') bad('Order can no longer be cancelled');
  if (['cancelled', 'delivered'].includes(o.status)) bad('Order is already ' + o.status);
  db.exec('BEGIN');
  for (const it of db.prepare('SELECT * FROM order_items WHERE order_id=?').all(id))
    db.prepare('UPDATE products SET stock=stock+? WHERE id=?').run(it.qty, it.product_id);
  db.prepare("UPDATE orders SET status='cancelled', payment_status=CASE WHEN payment_status='paid' THEN 'refunded' ELSE payment_status END WHERE id=?").run(id);
  db.exec('COMMIT');
}
route('POST', '/api/orders/:id/cancel', 'user', ({ user, params }) => (cancelOrder(params.id, user.id), { ok: true }));

// admin
const orderList = (where = '', args = []) =>
  db.prepare(`SELECT o.*, u.mobile, u.name customer FROM orders o JOIN users u ON u.id=o.user_id ${where} ORDER BY o.id DESC LIMIT 500`)
    .all(...args).map(withItems);
route('GET', '/api/admin/stats', 'admin', () => {
  const q = s => db.prepare(s).get();
  return {
    todayOrders: q("SELECT COUNT(*) c FROM orders WHERE date(created_at)=date('now')").c,
    pendingOrders: q("SELECT COUNT(*) c FROM orders WHERE status IN ('placed','confirmed','out_for_delivery')").c,
    revenue: q("SELECT COALESCE(SUM(total),0) s FROM orders WHERE payment_status='paid'").s,
    pendingPayments: q("SELECT COALESCE(SUM(total),0) s FROM orders WHERE payment_status IN ('pending','submitted') AND status!='cancelled'").s,
    toVerify: q("SELECT COUNT(*) c FROM orders WHERE payment_status='submitted' AND status!='cancelled'").c,
    customers: q("SELECT COUNT(*) c FROM users WHERE role='customer'").c,
    lowStock: db.prepare('SELECT name,stock,unit FROM products WHERE active=1 AND stock<=10 ORDER BY stock').all(),
  };
});
route('GET', '/api/admin/orders', 'admin', ({ query }) =>
  query.status ? orderList('WHERE o.status=?', [query.status]) : orderList());
route('PUT', '/api/admin/orders/:id/status', 'admin', ({ params, body }) => {
  const st = body.status;
  if (!['placed', 'confirmed', 'out_for_delivery', 'delivered', 'cancelled'].includes(st)) bad('Invalid status');
  if (st === 'cancelled') cancelOrder(params.id, null);
  else {
    const o = db.prepare('SELECT * FROM orders WHERE id=?').get(params.id);
    if (!o) bad('Order not found', 404);
    if (o.status === 'cancelled') bad('Cancelled orders cannot be reopened');
    db.prepare('UPDATE orders SET status=? WHERE id=?').run(st, params.id);
    // Cash on delivery is collected on delivery
    if (st === 'delivered' && o.payment_method === 'cod') db.prepare("UPDATE orders SET payment_status='paid' WHERE id=?").run(params.id);
  }
  return { ok: true };
});
route('PUT', '/api/admin/orders/:id/payment', 'admin', ({ params, body }) => {
  if (!['pending', 'submitted', 'paid', 'failed', 'refunded'].includes(body.payment_status)) bad('Invalid payment status');
  const r = db.prepare('UPDATE orders SET payment_status=? WHERE id=?').run(body.payment_status, params.id);
  if (!r.changes) bad('Order not found', 404);
  return { ok: true };
});
route('GET', '/api/admin/products', 'admin', () => db.prepare('SELECT * FROM products ORDER BY category,name').all());
const prodFields = b => {
  const p = { name: str(b.name, 80), category: str(b.category, 40) || 'Vegetables', price: Number(b.price),
    unit: str(b.unit, 15) || 'kg', stock: Number(b.stock), step: Number(b.step) > 0 ? Number(b.step) : null, emoji: str(b.emoji, 8) || '🥬', active: b.active === false || b.active === 0 ? 0 : 1 };
  if (!p.name || !(p.price >= 0) || !(p.stock >= 0)) bad('Name, price and stock are required');
  return p;
};
route('POST', '/api/admin/products', 'admin', ({ body }) => {
  const p = prodFields(body);
  db.prepare('INSERT INTO products(name,category,price,unit,stock,emoji,active,step) VALUES(?,?,?,?,?,?,?,?)')
    .run(p.name, p.category, p.price, p.unit, p.stock, p.emoji, p.active, p.step);
  return { ok: true };
});
route('PUT', '/api/admin/products/:id', 'admin', ({ params, body }) => {
  const p = prodFields(body);
  db.prepare('UPDATE products SET name=?,category=?,price=?,unit=?,stock=?,emoji=?,active=?,step=? WHERE id=?')
    .run(p.name, p.category, p.price, p.unit, p.stock, p.emoji, p.active, p.step, params.id);
  return { ok: true };
});
route('GET', '/api/admin/customers', 'admin', () => db.prepare(
  `SELECT u.id,u.mobile,u.name,u.created_at,COUNT(o.id) orders,COALESCE(SUM(CASE WHEN o.status!='cancelled' THEN o.total END),0) spent
   FROM users u LEFT JOIN orders o ON o.user_id=u.id WHERE u.role='customer' GROUP BY u.id ORDER BY u.id DESC`).all());

// ---- server ----
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.json': 'application/manifest+json' };
const PUB = path.join(__dir, 'public');

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  try {
    if (url.pathname.startsWith('/api/')) {
      limit(req.socket.remoteAddress);
      const r = routes.find(r => r.method === req.method && r.re.test(url.pathname));
      if (!r) return send(404, { error: 'Not found' });
      let body = {};
      if (req.method !== 'GET') {
        let raw = ''; for await (const c of req) { raw += c; if (raw.length > 1e5) bad('Payload too large', 413); }
        try { body = raw ? JSON.parse(raw) : {}; } catch { bad('Invalid JSON'); }
      }
      let user = null;
      if (r.auth) {
        const p = verify((req.headers.authorization || '').replace('Bearer ', ''));
        user = p && db.prepare('SELECT * FROM users WHERE id=?').get(p.uid);
        if (!user) bad('Please log in', 401);
        if (r.auth === 'admin' && !(user.role === 'admin' && ADMINS.includes(user.mobile))) bad('Admins only', 403);
      }
      const params = r.re.exec(url.pathname).groups || {};
      return send(200, await r.fn({ body, user, params, query: Object.fromEntries(url.searchParams) }) ?? {});
    }
    // static files
    let p = url.pathname === '/' ? '/index.html' : url.pathname === '/admin' ? '/admin.html' : url.pathname;
    const file = path.join(PUB, path.normalize(p));
    if (!file.startsWith(PUB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    if (e instanceof HttpError) return send(e.code, { error: e.message });
    console.error(e); send(500, { error: 'Something went wrong' });
  }
}).listen(PORT, () => {
  console.log(`\n${CFG.shopName} running:\n  Shop : http://localhost:${PORT}\n  Admin: http://localhost:${PORT}/admin  (admin mobiles: ${ADMINS.join(', ')})\n`);
});
