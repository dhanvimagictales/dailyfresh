import { $, api, esc, rs, toast, loginDialog, token, TOKEN_KEY } from './common.js';
const app = $('#app');
const ST = ['placed', 'confirmed', 'out_for_delivery', 'delivered', 'cancelled'];
const PS = ['pending', 'submitted', 'paid', 'failed', 'refunded'];
const label = s => s.replace(/_/g, ' ');
const opts = (arr, cur) => arr.map(x => `<option value="${x}" ${x === cur ? 'selected' : ''}>${label(x)}</option>`).join('');
const addr = a => `${esc(a.name)}, ${esc(a.phone)}<br>${esc(a.line1)} ${esc(a.line2)}, ${esc(a.city)} ${esc(a.pincode)}`;

async function guard() {
  if (token()) try { await api('/admin/stats'); return true; } catch (e) { if (e.status === 403) { toast('This number is not an admin', true); localStorage.removeItem(TOKEN_KEY); } }
  app.innerHTML = '<div class="card"><h3>Admin login</h3><p>Log in with an admin mobile number.</p><button class="btn" id="li">Login</button></div>';
  $('#li').onclick = async () => { if (await loginDialog()) route(); };
  return false;
}
$('#out').onclick = () => { localStorage.removeItem(TOKEN_KEY); route(); };

async function dashboard() {
  const s = await api('/admin/stats');
  const box = (l, v) => `<div class="card stat"><span class="muted">${l}</span><b>${v}</b></div>`;
  app.innerHTML = `<div class="stats">${box('Orders today', s.todayOrders)}${box('Active orders', s.pendingOrders)}${box('Revenue (paid)', rs(s.revenue))}
    ${box('Payments outstanding', rs(s.pendingPayments))}${box('UPI to verify', s.toVerify)}${box('Customers', s.customers)}</div>
    <div class="card"><h3>Low stock (≤ 10)</h3>${s.lowStock.map(p => `<div>${esc(p.name)} — <b>${p.stock} ${esc(p.unit)}</b></div>`).join('') || '<p class="muted">All items well stocked.</p>'}</div>`;
}

async function orders(payments) {
  const list = (await api('/admin/orders')).filter(o => !payments || o.payment_status !== 'paid' || true);
  let filter = payments ? 'submitted' : 'active';
  const draw = () => {
    const f = list.filter(o => filter === 'all' ? true : payments
      ? (filter === 'submitted' ? o.payment_status === 'submitted' : o.payment_status === filter)
      : filter === 'active' ? !['delivered', 'cancelled'].includes(o.status) : o.status === filter);
    const fopts = payments ? ['all', ...PS] : ['active', 'all', ...ST];
    app.innerHTML = `<div class="row"><h2 style="flex:1">${payments ? 'Payments' : 'Orders'}</h2>
      <select id="flt" style="width:auto">${opts(fopts, filter)}</select></div>
      <div class="tbl"><table><tr><th>#</th><th>Customer / Address</th><th>Items</th><th>Total</th><th>Payment</th><th>Order status</th></tr>
      ${f.map(o => `<tr><td><b>${o.id}</b><br><span class="muted">${esc(o.created_at)}</span></td>
        <td>${esc(o.customer || '')} ${esc(o.mobile)}<br><span class="muted">${addr(o.address)}</span>${o.slot ? `<br><b>Slot: ${esc(o.slot)}</b>` : ''}${o.note ? `<br><i>“${esc(o.note)}”</i>` : ''}</td>
        <td>${o.items.map(i => `${esc(i.name)} ${i.qty}${esc(i.unit)}`).join('<br>')}</td><td><b>${rs(o.total)}</b></td>
        <td>${o.payment_method.toUpperCase()}<br>${o.payment_ref ? `<span class="muted">Ref: ${esc(o.payment_ref)}</span><br>` : ''}
          <select data-p="${o.id}">${opts(PS, o.payment_status)}</select>
          ${o.payment_status === 'submitted' ? `<br><button class="btn sm" data-ok="${o.id}">Mark paid</button>` : ''}</td>
        <td><select data-s="${o.id}">${opts(ST, o.status)}</select></td></tr>`).join('') || '<tr><td colspan="6">Nothing here.</td></tr>'}</table></div>`;
    $('#flt').onchange = e => { filter = e.target.value; draw(); };
    const upd = async (path, body, o) => { try { await api(path, 'PUT', body); toast('Updated'); orders(payments); } catch (e) { toast(e.message, true); draw(); } };
    app.querySelectorAll('[data-s]').forEach(s => s.onchange = () => {
      if (s.value === 'cancelled' && !confirm('Cancel this order and restore stock?')) return draw();
      upd(`/admin/orders/${s.dataset.s}/status`, { status: s.value });
    });
    app.querySelectorAll('[data-p]').forEach(s => s.onchange = () => upd(`/admin/orders/${s.dataset.p}/payment`, { payment_status: s.value }));
    app.querySelectorAll('[data-ok]').forEach(b => b.onclick = () => upd(`/admin/orders/${b.dataset.ok}/payment`, { payment_status: 'paid' }));
  };
  draw();
}

async function products() {
  const list = await api('/admin/products');
  const row = p => `<tr data-id="${p.id || ''}"><td><input class="e" value="${esc(p.emoji || '🥬')}" style="width:56px"></td>
    <td><input class="n" value="${esc(p.name || '')}" placeholder="Name"></td><td><input class="c" value="${esc(p.category || 'Vegetables')}"></td>
    <td><input class="pr" type="number" min="0" step="0.5" value="${p.price ?? ''}" style="width:80px"></td><td><input class="st" type="number" min="0" step="0.05" value="${p.step ?? ''}" placeholder="auto" style="width:70px"></td><td><input class="u" value="${esc(p.unit || 'kg')}" style="width:70px"></td>
    <td><input class="s" type="number" min="0" step="0.5" value="${p.stock ?? ''}" style="width:80px"></td>
    <td><input class="a" type="checkbox" ${p.active !== 0 ? 'checked' : ''} style="width:auto"></td><td><button class="btn sm">${p.id ? 'Save' : 'Add'}</button></td></tr>`;
  app.innerHTML = `<h2>Products</h2><div class="tbl"><table><tr><th>Icon</th><th>Name</th><th>Category</th><th>Price ₹</th><th>Step</th><th>Unit</th><th>Stock</th><th>Active</th><th></th></tr>
    ${row({})}${list.map(row).join('')}</table></div>`;
  app.querySelectorAll('tr[data-id]').forEach(tr => tr.querySelector('button').onclick = async () => {
    const g = c => tr.querySelector(c), id = tr.dataset.id;
    const body = { emoji: g('.e').value, name: g('.n').value, category: g('.c').value, price: g('.pr').value, unit: g('.u').value, step: g('.st').value, stock: g('.s').value, active: g('.a').checked };
    try { id ? await api('/admin/products/' + id, 'PUT', body) : await api('/admin/products', 'POST', body); toast('Saved'); products(); }
    catch (e) { toast(e.message, true); }
  });
}

async function customers() {
  const list = await api('/admin/customers');
  app.innerHTML = `<h2>Customers</h2><div class="tbl"><table><tr><th>Name</th><th>Mobile</th><th>Orders</th><th>Total spent</th><th>Joined</th></tr>
    ${list.map(c => `<tr><td>${esc(c.name) || '—'}</td><td>${esc(c.mobile)}</td><td>${c.orders}</td><td>${rs(c.spent)}</td><td>${esc(c.created_at)}</td></tr>`).join('') || '<tr><td colspan="5">No customers yet.</td></tr>'}</table></div>`;
}

async function route() {
  if (!await guard()) return;
  const h = location.hash.slice(1) || '/';
  document.querySelectorAll('header a[data-t]').forEach(a => a.classList.toggle('on', '/' + a.dataset.t === h || (h === '/' && a.dataset.t === '')));
  try { await ({ '/': dashboard, '/orders': () => orders(false), '/payments': () => orders(true), '/products': products, '/customers': customers }[h] || dashboard)(); }
  catch (e) { toast(e.message, true); }
}
window.addEventListener('hashchange', route); route();
