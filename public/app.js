import { $, api, esc, rs, toast, loginDialog, token, TOKEN_KEY } from './common.js';

let cfg = {}, products = [], user = null, cat = 'All', search = '';
const cart = JSON.parse(localStorage.getItem('cart') || '{}'); // {productId: qty}
const app = $('#app');
const saveCart = () => { localStorage.setItem('cart', JSON.stringify(cart)); $('#cc').textContent = Object.keys(cart).length; };
const STATUS = { placed: 'Placed', confirmed: 'Confirmed', out_for_delivery: 'Out for delivery', delivered: 'Delivered', cancelled: 'Cancelled' };
const PAY = { pending: 'Payment pending', submitted: 'Payment under verification', paid: 'Paid', failed: 'Payment failed', refunded: 'Refunded' };
const step = p => p.step || (p.unit === 'kg' ? 0.5 : 1);
const CATICON = { All: '🛍️', Vegetables: '🥦', Leafy: '🥬', Fruits: '🍎', Chicken: '🍗', Mutton: '🥩' };

async function requireLogin() {
  if (user) return user;
  if (token()) try { user = await api('/me'); return user; } catch {}
  user = await loginDialog(); renderAuth(); return user;
}
function renderAuth() {
  $('#auth').textContent = user ? `Logout (${user.name || user.mobile})` : 'Login';
}
$('#auth').onclick = async () => {
  if (user) { localStorage.removeItem(TOKEN_KEY); user = null; renderAuth(); location.hash = '#/'; route(); }
  else { await requireLogin(); route(); }
};

// ---- views ----
function home() {
  const cats = ['All', ...new Set(products.map(p => p.category))];
  const list = products.filter(p => (cat === 'All' || p.category === cat) && p.name.toLowerCase().includes(search.toLowerCase()));
  app.innerHTML = `${cfg.areaName ? `<p class="muted area">📍 Delivering in ${esc(cfg.areaName)}</p>` : ''}<input id="q" placeholder="Search vegetables, fruits, chicken, mutton…" value="${esc(search)}">
    <div class="chips">${cats.map(c => `<button class="chip ${c === cat ? 'on' : ''}" data-c="${esc(c)}">${CATICON[c] || '🛒'} ${esc(c)}</button>`).join('')}</div>
    <div class="grid">${list.map(p => `<div class="card prod"><div class="em">${esc(p.emoji)}</div><b>${esc(p.name)}</b>
      <span class="price">${rs(p.price)}</span><span class="muted"> / ${esc(p.unit)}</span>
      ${p.stock <= 0 ? '<p class="error">Out of stock</p>' : cart[p.id]
        ? `<div class="qty"><button data-m="${p.id}">−</button><b>${cart[p.id]}</b><button data-p="${p.id}">+</button></div>`
        : `<button class="btn" data-a="${p.id}">Add</button>`}</div>`).join('') || '<p>No items found.</p>'}</div>`;
  const q = $('#q'); q.oninput = () => { search = q.value; const pos = q.selectionStart; home(); $('#q').focus(); $('#q').setSelectionRange(pos, pos); };
  app.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { cat = b.dataset.c; home(); });
  bindQty(home);
}
function bindQty(rerender) {
  const P = id => products.find(p => p.id == id);
  app.querySelectorAll('[data-a]').forEach(b => b.onclick = () => { cart[b.dataset.a] = step(P(b.dataset.a)); saveCart(); rerender(); });
  app.querySelectorAll('[data-p]').forEach(b => b.onclick = () => {
    const p = P(b.dataset.p), n = cart[p.id] + step(p);
    if (n > p.stock) return toast(`Only ${p.stock} ${p.unit} available`, true);
    cart[p.id] = n; saveCart(); rerender();
  });
  app.querySelectorAll('[data-m]').forEach(b => b.onclick = () => {
    const p = P(b.dataset.m), n = cart[p.id] - step(p);
    n > 0 ? cart[p.id] = n : delete cart[p.id]; saveCart(); rerender();
  });
}
const cartLines = () => Object.entries(cart).map(([id, qty]) => ({ p: products.find(p => p.id == id), qty })).filter(l => l.p);
const totals = () => {
  const sub = cartLines().reduce((s, l) => s + l.p.price * l.qty, 0);
  const fee = sub === 0 ? 0 : sub >= cfg.freeAbove ? 0 : cfg.deliveryFee;
  return { sub, fee, total: sub + fee };
};
const summary = t => `<div class="tot"><span>Subtotal</span><span>${rs(t.sub)}</span></div>
  <div class="tot"><span>Delivery</span><span>${t.fee ? rs(t.fee) : 'FREE'}</span></div>
  <div class="tot big"><span>Total</span><span>${rs(t.total)}</span></div>
  ${t.fee ? `<p class="muted">Free delivery above ${rs(cfg.freeAbove)}</p>` : ''}`;

function cartView() {
  const lines = cartLines();
  if (!lines.length) { app.innerHTML = '<div class="card"><h3>Your cart is empty</h3><a href="#/">Browse vegetables</a></div>'; return; }
  app.innerHTML = `<h2>Your cart</h2><div class="two"><div>${lines.map(l => `<div class="card row" style="margin-bottom:8px">
    <span style="font-size:34px">${esc(l.p.emoji)}</span><div style="flex:1"><b>${esc(l.p.name)}</b><br><span class="muted">${rs(l.p.price)} / ${esc(l.p.unit)}</span></div>
    <div class="qty"><button data-m="${l.p.id}">−</button><b>${l.qty}</b><button data-p="${l.p.id}">+</button></div>
    <b style="width:70px;text-align:right">${rs(l.p.price * l.qty)}</b></div>`).join('')}</div>
    <div class="card">${summary(totals())}<button class="btn" id="co">Proceed to checkout</button></div></div>`;
  bindQty(cartView);
  $('#co').onclick = async () => { if (await requireLogin()) location.hash = '#/checkout'; };
}

async function checkout() {
  if (!await requireLogin()) return location.hash = '#/cart';
  if (!cartLines().length) return location.hash = '#/cart';
  const addrs = await api('/addresses');
  let selAddr = (addrs.find(a => a.is_default) || addrs[0])?.id, pay = cfg.upiId ? 'upi' : 'cod', slot = '', customSlot = '';
  const slots = await api('/slots'); slot = slots[0] || '';
  const draw = () => {
    app.innerHTML = `<h2>Checkout</h2><div class="two"><div>
      <h3>Delivery address</h3>${addrs.map(a => `<label class="opt ${a.id === selAddr ? 'sel' : ''}"><input type="radio" name="ad" value="${a.id}" ${a.id === selAddr ? 'checked' : ''}>
        <span><b>${esc(a.label)}</b> — ${esc(a.name)}, ${esc(a.phone)}<br>${esc(a.line1)} ${esc(a.line2)}, ${esc(a.city)} ${esc(a.pincode)}</span></label>`).join('')}
      <a href="#/addresses">+ Add / manage addresses</a>
      <h3>Payment</h3>
      ${cfg.upiId ? `<label class="opt ${pay === 'upi' ? 'sel' : ''}"><input type="radio" name="pm" value="upi" ${pay === 'upi' ? 'checked' : ''}><span><b>UPI</b><br><span class="muted">Scan the QR code on the next screen and pay with any UPI app</span></span></label>` : ''}
      ${cfg.cod ? `<label class="opt ${pay === 'cod' ? 'sel' : ''}"><input type="radio" name="pm" value="cod" ${pay === 'cod' ? 'checked' : ''}><span><b>Cash on delivery</b><br><span class="muted">Pay when your order arrives</span></span></label>` : ''}
      ${!cfg.upiId && !cfg.cod ? '<p class="error">Payments are not available right now.</p>' : ''}
      <h3>Delivery slot</h3><div class="chips wrap">${slots.map(t => `<button type="button" class="chip ${t === slot ? 'on' : ''}" data-slot="${esc(t)}">${esc(t)}</button>`).join('')}
        <button type="button" class="chip ${slot === 'custom' ? 'on' : ''}" data-slot="custom">✏️ Other time</button></div>
      ${slot === 'custom' ? `<input id="cslot" maxlength="60" placeholder="e.g. Today 4:30 PM, or Tomorrow 6:15 AM" value="${esc(customSlot)}">` : ''}
      <label>Delivery note (optional)<input id="note" maxlength="300" placeholder="e.g. call before arriving"></label></div>
      <div class="card"><h3>Order summary</h3>${cartLines().map(l => `<div class="tot"><span>${esc(l.p.name)} × ${l.qty}${esc(l.p.unit)}</span><span>${rs(l.p.price * l.qty)}</span></div>`).join('')}
      ${summary(totals())}<button class="btn" id="place">Place order</button></div></div>`;
    app.querySelectorAll('[name=ad]').forEach(r => r.onchange = () => { selAddr = +r.value; keep(); });
    app.querySelectorAll('[name=pm]').forEach(r => r.onchange = () => { pay = r.value; keep(); });
    app.querySelectorAll('[data-slot]').forEach(b => b.onclick = () => { slot = b.dataset.slot; keep(); });
    $('#place').onclick = async e => {
      if (!selAddr) return toast('Add a delivery address first', true);
      customSlot = $('#cslot')?.value.trim() ?? customSlot;
      if (slot === 'custom' && !customSlot) return toast('Type the time you need', true);
      e.target.disabled = true;
      try {
        const o = await api('/orders', 'POST', { address_id: selAddr, payment_method: pay, slot: slot === 'custom' ? 'Custom: ' + customSlot : slot, note: $('#note').value,
          items: cartLines().map(l => ({ product_id: l.p.id, qty: l.qty })) });
        for (const k in cart) delete cart[k]; saveCart(); products = await api('/products');
        location.hash = '#/order/' + o.id;
      } catch (err) { toast(err.message, true); e.target.disabled = false; }
    };
  };
  const keep = () => { const n = $('#note')?.value; customSlot = $('#cslot')?.value ?? customSlot; draw(); if (n) $('#note').value = n; };
  draw();
}

const upiUri = o => `upi://pay?pa=${encodeURIComponent(cfg.upiId)}&pn=${encodeURIComponent(cfg.upiName)}&am=${o.total.toFixed(2)}&cu=INR&tn=${encodeURIComponent('Order ' + o.id)}`;

async function orderView(id) {
  if (!await requireLogin()) return;
  const o = await api('/orders/' + id);
  app.innerHTML = `<div class="card"><h2>Order #${o.id}</h2>
    <p><span class="badge s-${o.status}">${STATUS[o.status]}</span> <span class="badge p-${o.payment_status}">${PAY[o.payment_status]}</span></p>
    <p class="muted">${esc(o.created_at)} UTC · ${o.payment_method === 'cod' ? 'Cash on delivery' : 'UPI'}</p>
    ${o.slot ? `<p><b>Delivery slot:</b> ${esc(o.slot.replace(/^Custom: /, 'Requested time: '))}</p>` : ''}
    <p><b>Deliver to:</b> ${esc(o.address.name)}, ${esc(o.address.phone)}<br>${esc(o.address.line1)} ${esc(o.address.line2)}, ${esc(o.address.city)} ${esc(o.address.pincode)}</p>
    ${o.items.map(i => `<div class="tot"><span>${esc(i.name)} × ${i.qty}${esc(i.unit)}</span><span>${rs(i.price * i.qty)}</span></div>`).join('')}
    <div class="tot"><span>Delivery</span><span>${o.delivery_fee ? rs(o.delivery_fee) : 'FREE'}</span></div>
    <div class="tot big"><span>Total</span><span>${rs(o.total)}</span></div>
    ${o.payment_method === 'upi' && ['pending', 'submitted', 'failed'].includes(o.payment_status) && o.status !== 'cancelled' ? `<div class="hint" style="text-align:center">
      <b style="font-size:20px">Pay ${rs(o.total)}</b><br>Pay to: <b>${esc(cfg.upiName)}</b><br><span class="muted">UPI ID: ${esc(cfg.upiId)} · Order #${o.id}</span><br><span class="muted">Scan with any UPI app (GPay, PhonePe, Paytm…)</span>
      <div id="qr" style="margin:10px auto;width:220px;background:#fff;padding:8px;border-radius:8px"></div>
      <a class="btn sm" id="upilink" href="${esc(upiUri(o))}" style="display:inline-block;text-decoration:none">Pay with UPI app</a>
      ${o.payment_status === 'submitted' ? '<p><b>Thanks! We are verifying your payment.</b></p>' : '<br><button class="btn" id="paid">I have paid</button>'}</div>` : ''}
    ${o.status === 'placed' ? '<button class="btn red sm" id="cx">Cancel order</button>' : ''}
    <p><a href="#/orders">← All orders</a></p></div>`;
  if ($('#qr')) { const q = qrcode(0, 'M'); q.addData(upiUri(o)); q.make(); $('#qr').innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); }
  $('#paid')?.addEventListener('click', async () => {
    try { await api(`/orders/${id}/paid`, 'POST'); toast('Thanks! We will verify your payment.'); orderView(id); }
    catch (e) { toast(e.message, true); }
  });
  $('#cx')?.addEventListener('click', async () => {
    if (!confirm('Cancel this order?')) return;
    try { await api(`/orders/${id}/cancel`, 'POST'); products = await api('/products'); orderView(id); } catch (e) { toast(e.message, true); }
  });
}

async function orders() {
  if (!await requireLogin()) return app.innerHTML = '<p>Please log in to see your orders.</p>';
  const list = await api('/orders');
  app.innerHTML = `<h2>Order history</h2>` + (list.map(o => `<a href="#/order/${o.id}" style="text-decoration:none;color:inherit"><div class="card" style="margin-bottom:8px">
    <div class="row"><b style="flex:1">Order #${o.id}</b><b>${rs(o.total)}</b></div>
    <span class="muted">${esc(o.created_at)} UTC · ${o.items.map(i => esc(i.name)).join(', ')}</span><br>
    <span class="badge s-${o.status}">${STATUS[o.status]}</span> <span class="badge p-${o.payment_status}">${PAY[o.payment_status]}</span></div></a>`).join('') || '<div class="card">No orders yet. <a href="#/">Start shopping</a></div>');
}

async function addresses() {
  if (!await requireLogin()) return app.innerHTML = '<p>Please log in to manage addresses.</p>';
  const list = await api('/addresses');
  let editing = null;
  const draw = () => {
    const a = editing || {};
    app.innerHTML = `<h2>My addresses</h2><div class="two"><div>${list.map(x => `<div class="card" style="margin-bottom:8px">
      <b>${esc(x.label)}</b> ${x.is_default ? '<span class="badge p-paid">Default</span>' : ''}<br>${esc(x.name)}, ${esc(x.phone)}<br>
      ${esc(x.line1)} ${esc(x.line2)}, ${esc(x.city)} ${esc(x.pincode)}<br>
      <button class="link" data-e="${x.id}">Edit</button> ${x.is_default ? '' : `<button class="link" data-d="${x.id}">Make default</button>`} <button class="link" data-x="${x.id}">Delete</button></div>`).join('') || '<p>No addresses yet.</p>'}</div>
      <div class="card"><h3>${a.id ? 'Edit' : 'Add'} address</h3>
      ${[['label', 'Label (Home/Work)', 1, 30, ''], ['name', 'Receiver name', 1, 60, ''], ['phone', 'Phone (10 digits)', 1, 10, 'numeric'], ['line1', 'Address line 1', 1, 200, ''],
        ['line2', 'Address line 2 (optional)', 0, 200, ''], ['city', 'City', 1, 60, ''], ['pincode', 'Pincode (6 digits)', 1, 6, 'numeric']]
        .map(([k, l, req, max, im]) => `<label>${l}${req ? ' <span class="req">*</span>' : ''}<input id="f_${k}" ${req ? 'required' : ''} maxlength="${max}" ${im ? `inputmode="${im}"` : ''} value="${esc(a[k] ?? (k === 'name' ? user.name : k === 'phone' ? user.mobile : ''))}"></label><span class="fe" id="e_${k}"></span>`).join('')}
      <button class="btn" id="save">Save address</button>${a.id ? '<button class="link" id="cancel">Cancel edit</button>' : ''}</div></div>`;
    app.querySelectorAll('[data-e]').forEach(b => b.onclick = () => { editing = list.find(x => x.id == b.dataset.e); draw(); });
    $('#cancel')?.addEventListener('click', () => { editing = null; draw(); });
    app.querySelectorAll('[data-d]').forEach(b => b.onclick = async () => { await api(`/addresses/${b.dataset.d}/default`, 'POST'); addresses(); });
    app.querySelectorAll('[data-x]').forEach(b => b.onclick = async () => { if (confirm('Delete this address?')) { await api('/addresses/' + b.dataset.x, 'DELETE'); addresses(); } });
    $('#save').onclick = async () => {
      const body = Object.fromEntries(['label', 'name', 'phone', 'line1', 'line2', 'city', 'pincode'].map(k => [k, $('#f_' + k).value.trim()]));
      const rules = { label: [/./, 'Enter a label, e.g. Home'], name: [/./, 'Enter receiver name'], phone: [/^[6-9]\d{9}$/, 'Enter a valid 10-digit mobile number'],
        line1: [/./, 'Enter address line 1'], city: [/./, 'Enter city'], pincode: [/^\d{6}$/, 'Enter a valid 6-digit pincode'] };
      let first = null;
      for (const k of ['label', 'name', 'phone', 'line1', 'line2', 'city', 'pincode']) {
        const bad = rules[k] && !rules[k][0].test(body[k]);
        $('#e_' + k).textContent = bad ? rules[k][1] : ''; $('#f_' + k).classList.toggle('invalid', !!bad);
        if (bad && !first) first = k;
      }
      if (first) { $('#f_' + first).focus(); return toast('Please fill all mandatory fields', true); }
      try { a.id ? await api('/addresses/' + a.id, 'PUT', body) : await api('/addresses', 'POST', body); toast('Address saved'); addresses(); }
      catch (e) { toast(e.message, true); }
    };
  };
  draw();
}

async function route() {
  const h = location.hash.slice(1) || '/';
  document.querySelectorAll('header a,#bnav a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + h));
  try {
    if (h === '/') home(); else if (h === '/cart') cartView(); else if (h === '/checkout') await checkout();
    else if (h === '/orders') await orders(); else if (h === '/addresses') await addresses();
    else if (h.startsWith('/order/')) await orderView(h.split('/')[2]); else home();
  } catch (e) { toast(e.message, true); }
}
window.addEventListener('hashchange', route);

(async () => {
  cfg = await api('/config'); products = await api('/products');
  $('#shop').textContent = '🥬 ' + cfg.shopName; document.title = cfg.shopName;
  if (token()) try { user = await api('/me'); } catch {}
  renderAuth(); saveCart(); route();
})();
