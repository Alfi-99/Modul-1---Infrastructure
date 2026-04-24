// ── Globals ───────────────────────────────────────────────
let currentUser = null;
const apiBaseUrl = window.location.origin;
let chartInstance = null;

// ── Init ──────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  ['username','password'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('keypress', e => { if (e.key === 'Enter') login(); });
  });

  const token = localStorage.getItem('authToken');
  const user  = JSON.parse(localStorage.getItem('currentUser') || 'null');
  if (token && user) {
    currentUser = user;
    enterApp(user);
  }
});

// ── Auth ──────────────────────────────────────────────────
function enterApp(user) {
  document.getElementById('loginPage').classList.add('hidden');
  document.getElementById('mainApp').classList.remove('hidden');
  document.getElementById('userName').textContent = user.username;
  document.getElementById('userInitial').textContent = user.username[0].toUpperCase();
  setNav('dashboard');
  showDashboard();
  checkHealth();
  setInterval(checkHealth, 30000);
}

function login() {
  const username = document.getElementById('username').value.trim();
  const password = document.getElementById('password').value;
  const btn = document.getElementById('loginBtn');

  if (!username || !password) { showLoginError('Username dan password wajib diisi'); return; }

  btn.innerHTML = '<span class="loading loading-spinner loading-sm"></span> Logging in...';
  btn.disabled = true;

  fetch(`${apiBaseUrl}/api/users/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  })
  .then(r => r.json())
  .then(data => {
    btn.innerHTML = '<i class="fas fa-sign-in-alt mr-2"></i> Login';
    btn.disabled = false;
    if (data.token) {
      currentUser = data.user;
      localStorage.setItem('authToken', data.token);
      localStorage.setItem('currentUser', JSON.stringify(data.user));
      hideLoginError();
      enterApp(data.user);
    } else {
      showLoginError(data.error || 'Login gagal');
    }
  })
  .catch(err => {
    btn.innerHTML = '<i class="fas fa-sign-in-alt mr-2"></i> Login';
    btn.disabled = false;
    showLoginError('Tidak bisa terhubung ke server: ' + err.message);
  });
}

function logout() {
  localStorage.removeItem('authToken');
  localStorage.removeItem('currentUser');
  currentUser = null;
  document.getElementById('mainApp').classList.add('hidden');
  document.getElementById('loginPage').classList.remove('hidden');
  document.getElementById('username').value = '';
  document.getElementById('password').value = '';
  hideLoginError();
}

function showLoginError(msg) {
  const el = document.getElementById('loginError');
  document.getElementById('loginErrorMsg').textContent = msg;
  el.classList.remove('hidden');
}
function hideLoginError() {
  document.getElementById('loginError').classList.add('hidden');
}

function getHeaders() {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${localStorage.getItem('authToken')}`
  };
}

// ── Navigation ────────────────────────────────────────────
function setNav(active) {
  document.querySelectorAll('[id^="nav-"]').forEach(el => {
    el.classList.remove('active', 'bg-primary', 'text-primary-content');
  });
  const el = document.getElementById(`nav-${active}`);
  if (el) el.classList.add('active', 'bg-primary', 'text-primary-content');
  // Close drawer on mobile
  const toggle = document.getElementById('drawerToggle');
  if (toggle) toggle.checked = false;
}

// ── Dashboard ─────────────────────────────────────────────
function showDashboard() {
  document.getElementById('pageTitle').textContent = 'Dashboard';
  setContent(`<div class="flex justify-center items-center h-48">
    <span class="loading loading-spinner loading-lg text-primary"></span>
  </div>`);

  fetch(`${apiBaseUrl}/api/products`, { headers: getHeaders() })
  .then(r => { if (r.status === 401) { logout(); throw new Error('Unauthorized'); } return r.json(); })
  .then(products => {
    if (!Array.isArray(products)) throw new Error(products.error || 'Invalid response');

    let lowStock = 0, outOfStock = 0, totalValue = 0;
    products.forEach(p => {
      totalValue += parseFloat(p.price) * p.stock_quantity;
      if (p.stock_quantity === 0) outOfStock++;
      else if (p.stock_quantity < 10) lowStock++;
    });

    setContent(`
      <!-- Stats -->
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        ${statCard('fas fa-boxes',        'Total Products',   products.length,          'bg-primary text-primary-content')}
        ${statCard('fas fa-dollar-sign',  'Inventory Value',  '$'+totalValue.toFixed(2),'bg-success text-success-content')}
        ${statCard('fas fa-exclamation-triangle', 'Low Stock', lowStock,                'bg-warning text-warning-content')}
        ${statCard('fas fa-times-circle', 'Out of Stock',     outOfStock,               'bg-error text-error-content')}
      </div>

      <!-- Chart + Activities -->
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-4 mb-6">
        <div class="lg:col-span-2 card bg-base-100 shadow">
          <div class="card-body">
            <h2 class="card-title text-base">Inventory by Category</h2>
            <canvas id="inventoryChart"></canvas>
          </div>
        </div>
        <div class="card bg-base-100 shadow">
          <div class="card-body">
            <h2 class="card-title text-base">System Status</h2>
            <div class="space-y-3 mt-2">
              <div class="flex items-center gap-3 p-3 bg-base-200 rounded-lg">
                <i class="fas fa-database text-primary"></i>
                <div><div class="text-sm font-semibold">Database</div>
                <div id="dbStatusText" class="text-xs text-base-content/60">Checking...</div></div>
              </div>
              <div class="flex items-center gap-3 p-3 bg-base-200 rounded-lg">
                <i class="fas fa-cloud text-success"></i>
                <div><div class="text-sm font-semibold">AWS Services</div>
                <div class="text-xs text-base-content/60">IAM Role (auto)</div></div>
              </div>
              <div class="flex items-center gap-3 p-3 bg-base-200 rounded-lg">
                <i class="fas fa-server text-info"></i>
                <div><div class="text-sm font-semibold">Application</div>
                <div class="text-xs text-success">Running</div></div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Low Stock Table -->
      <div class="card bg-base-100 shadow">
        <div class="card-body">
          <div class="flex justify-between items-center mb-2">
            <h2 class="card-title text-base">Low Stock Alert</h2>
            <button onclick="setNav('stock'); showStock()" class="btn btn-primary btn-sm">
              <i class="fas fa-plus mr-1"></i> Add Stock
            </button>
          </div>
          ${products.filter(p => p.stock_quantity < 10).length === 0
            ? `<div class="alert alert-success"><i class="fas fa-check-circle"></i> Semua stok mencukupi</div>`
            : `<div class="overflow-x-auto">
              <table class="table table-sm">
                <thead><tr><th>Product</th><th>SKU</th><th>Stock</th><th>Status</th><th></th></tr></thead>
                <tbody>
                  ${products.filter(p => p.stock_quantity < 10).map(p => `
                  <tr>
                    <td class="font-medium">${p.name}</td>
                    <td class="text-base-content/60 font-mono text-xs">${p.sku}</td>
                    <td><span class="font-bold ${p.stock_quantity === 0 ? 'text-error' : 'text-warning'}">${p.stock_quantity}</span></td>
                    <td><div class="badge ${p.stock_quantity === 0 ? 'badge-error' : 'badge-warning'} badge-sm">
                      ${p.stock_quantity === 0 ? 'Out of Stock' : 'Low Stock'}
                    </div></td>
                    <td><button onclick="setNav('stock'); showStock(${p.id})" class="btn btn-success btn-xs">
                      <i class="fas fa-plus"></i> Reorder
                    </button></td>
                  </tr>`).join('')}
                </tbody>
              </table>
            </div>`
          }
        </div>
      </div>
    `);

    renderChart(products);
    checkHealth();
  })
  .catch(err => {
    if (err.message !== 'Unauthorized')
      setContent(errorCard('Gagal memuat dashboard: ' + err.message));
  });
}

function statCard(icon, label, value, cls) {
  return `<div class="card ${cls} shadow">
    <div class="card-body p-4">
      <div class="flex justify-between items-center">
        <div>
          <p class="text-sm opacity-80">${label}</p>
          <p class="text-3xl font-bold mt-1">${value}</p>
        </div>
        <i class="${icon} text-3xl opacity-40"></i>
      </div>
    </div>
  </div>`;
}

function renderChart(products) {
  const canvas = document.getElementById('inventoryChart');
  if (!canvas) return;
  if (chartInstance) { chartInstance.destroy(); chartInstance = null; }
  const cats = [...new Set(products.map(p => p.category_name || 'Uncategorized'))];
  const data = cats.map(c => products.filter(p => (p.category_name||'Uncategorized')===c).reduce((s,p)=>s+p.stock_quantity,0));
  chartInstance = new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels: cats,
      datasets: [{ label: 'Stock', data, backgroundColor: 'oklch(65.69% 0.196 275.75 / 0.7)', borderColor: 'oklch(65.69% 0.196 275.75)', borderWidth: 1, borderRadius: 4 }]
    },
    options: { responsive: true, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, grid: { color: '#f0f0f0' } } } }
  });
}

// ── Products ──────────────────────────────────────────────
function showProducts() {
  document.getElementById('pageTitle').textContent = 'Product Management';
  setContent(`<div class="flex justify-center items-center h-48">
    <span class="loading loading-spinner loading-lg text-primary"></span>
  </div>`);

  fetch(`${apiBaseUrl}/api/products`, { headers: getHeaders() })
  .then(r => { if (r.status===401){logout();throw new Error('Unauthorized');} return r.json(); })
  .then(products => {
    if (!Array.isArray(products)) throw new Error(products.error||'Invalid response');
    setContent(`
      <div class="card bg-base-100 shadow">
        <div class="card-body">
          <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 mb-4">
            <h2 class="card-title">Products (${products.length})</h2>
            <div class="flex gap-2 w-full sm:w-auto">
              <input type="text" id="productSearch" placeholder="Search..." onkeyup="filterTable()"
                class="input input-bordered input-sm flex-1 sm:w-48">
              <button onclick="showAddProduct()" class="btn btn-primary btn-sm">
                <i class="fas fa-plus"></i> Add
              </button>
            </div>
          </div>
          <div class="overflow-x-auto">
            <table class="table table-zebra table-sm" id="productsTable">
              <thead><tr class="bg-base-200">
                <th>SKU</th><th>Product</th><th>Category</th>
                <th class="text-right">Price</th><th class="text-center">Stock</th>
                <th class="text-center">Status</th><th></th>
              </tr></thead>
              <tbody>
                ${products.map(p => `
                <tr>
                  <td class="font-mono text-xs text-base-content/60">${p.sku}</td>
                  <td>
                    <div class="font-semibold">${p.name}</div>
                    <div class="text-xs text-base-content/50 max-w-xs truncate">${p.description||''}</div>
                  </td>
                  <td><div class="badge badge-ghost badge-sm">${p.category_name||'—'}</div></td>
                  <td class="text-right font-medium">$${parseFloat(p.price).toFixed(2)}</td>
                  <td class="text-center font-bold ${p.stock_quantity===0?'text-error':p.stock_quantity<10?'text-warning':''}">${p.stock_quantity}</td>
                  <td class="text-center">
                    <div class="badge badge-sm ${getStockBadge(p.stock_quantity)}">${getStockText(p.stock_quantity)}</div>
                  </td>
                  <td>
                    <button onclick="setNav('stock');showStock(${p.id})" class="btn btn-ghost btn-xs" title="Adjust Stock">
                      <i class="fas fa-exchange-alt"></i>
                    </button>
                  </td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `);
  })
  .catch(err => { if(err.message!=='Unauthorized') setContent(errorCard('Error: '+err.message)); });
}

function filterTable() {
  const q = document.getElementById('productSearch').value.toLowerCase();
  document.querySelectorAll('#productsTable tbody tr').forEach(row => {
    row.style.display = row.textContent.toLowerCase().includes(q) ? '' : 'none';
  });
}

function showAddProduct() {
  showAlert('Gunakan API: POST /api/products dengan Authorization header', 'info');
}

// ── Stock Management ──────────────────────────────────────
function showStock(preselect) {
  document.getElementById('pageTitle').textContent = 'Stock Management';

  fetch(`${apiBaseUrl}/api/products`, { headers: getHeaders() })
  .then(r => { if(r.status===401){logout();throw new Error('Unauthorized');} return r.json(); })
  .then(products => {
    if (!Array.isArray(products)) throw new Error(products.error||'Invalid response');
    setContent(`
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <!-- Adjust form -->
        <div class="card bg-base-100 shadow">
          <div class="card-body">
            <h2 class="card-title text-base">Adjust Stock</h2>
            <div class="form-control mt-2">
              <label class="label"><span class="label-text">Product</span></label>
              <select id="stockProduct" class="select select-bordered select-primary w-full">
                ${products.map(p=>`<option value="${p.id}">${p.name} — Stock: ${p.stock_quantity}</option>`).join('')}
              </select>
            </div>
            <div class="grid grid-cols-2 gap-3 mt-2">
              <div class="form-control">
                <label class="label"><span class="label-text">Type</span></label>
                <select id="adjustmentType" class="select select-bordered w-full">
                  <option value="IN">Stock In ↑</option>
                  <option value="OUT">Stock Out ↓</option>
                  <option value="ADJUST">Adjustment</option>
                  <option value="RETURN">Return</option>
                </select>
              </div>
              <div class="form-control">
                <label class="label"><span class="label-text">Quantity</span></label>
                <input type="number" id="adjustmentQuantity" min="1" value="1"
                  class="input input-bordered input-primary w-full">
              </div>
            </div>
            <div class="form-control mt-2">
              <label class="label"><span class="label-text">Reason</span></label>
              <textarea id="adjustmentReason" rows="2" placeholder="e.g. Regular restock, damaged goods..."
                class="textarea textarea-bordered textarea-primary w-full"></textarea>
            </div>
            <div class="card-actions justify-end mt-3">
              <button onclick="submitStockAdjustment()" class="btn btn-primary">
                <i class="fas fa-check mr-2"></i> Apply Adjustment
              </button>
            </div>
          </div>
        </div>

        <!-- Current stock table -->
        <div class="card bg-base-100 shadow">
          <div class="card-body">
            <h2 class="card-title text-base">Current Stock Levels</h2>
            <div class="overflow-x-auto mt-2">
              <table class="table table-sm">
                <thead><tr><th>Product</th><th class="text-center">Stock</th><th class="text-center">Status</th></tr></thead>
                <tbody>
                  ${products.map(p=>`<tr>
                    <td class="font-medium text-sm">${p.name}</td>
                    <td class="text-center font-bold ${p.stock_quantity===0?'text-error':p.stock_quantity<10?'text-warning':''}">${p.stock_quantity}</td>
                    <td class="text-center"><div class="badge badge-xs ${getStockBadge(p.stock_quantity)}">${getStockText(p.stock_quantity)}</div></td>
                  </tr>`).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    `);
    if (preselect) {
      const sel = document.getElementById('stockProduct');
      if (sel) sel.value = preselect;
    }
  })
  .catch(err => { if(err.message!=='Unauthorized') setContent(errorCard('Error: '+err.message)); });
}

function submitStockAdjustment() {
  const product_id = document.getElementById('stockProduct').value;
  const adjustment = parseInt(document.getElementById('adjustmentQuantity').value);
  const type       = document.getElementById('adjustmentType').value;
  const reason     = document.getElementById('adjustmentReason').value.trim();

  if (!reason) { showAlert('Alasan wajib diisi', 'warning'); return; }
  if (!adjustment || adjustment < 1) { showAlert('Quantity minimal 1', 'warning'); return; }

  fetch(`${apiBaseUrl}/api/stock/adjust`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({ product_id: parseInt(product_id), adjustment, type, reason })
  })
  .then(r => r.json())
  .then(data => {
    if (data.product) {
      showAlert(`✓ Stok diupdate. ${data.product.name}: ${data.product.stock_quantity} unit`, 'success');
      setTimeout(() => showStock(), 800);
    } else {
      showAlert(data.error||'Gagal update stok', 'error');
    }
  })
  .catch(err => showAlert('Error: '+err.message, 'error'));
}



// ── Reports ───────────────────────────────────────────────
function showReports() {
  document.getElementById('pageTitle').textContent = 'Reports';
  const end = new Date().toISOString().split('T')[0];
  const start = new Date(Date.now() - 30*24*3600*1000).toISOString().split('T')[0];

  setContent(`<div class="card bg-base-100 shadow"><div class="card-body">
    <h2 class="card-title mb-4">Inventory Report</h2>
    <div class="flex flex-wrap gap-3 mb-4">
      <div class="form-control">
        <label class="label"><span class="label-text">Start Date</span></label>
        <input type="date" id="reportStart" value="${start}" class="input input-bordered input-sm">
      </div>
      <div class="form-control">
        <label class="label"><span class="label-text">End Date</span></label>
        <input type="date" id="reportEnd" value="${end}" class="input input-bordered input-sm">
      </div>
      <div class="form-control justify-end">
        <button onclick="loadReport()" class="btn btn-primary btn-sm">
          <i class="fas fa-search mr-1"></i> Generate
        </button>
      </div>
    </div>
    <div id="reportResult"><div class="text-center text-base-content/40 py-8">
      <i class="fas fa-chart-bar text-4xl mb-2"></i><br>Klik Generate untuk melihat laporan
    </div></div>
  </div></div>`);
}

function loadReport() {
  const start = document.getElementById('reportStart').value;
  const end   = document.getElementById('reportEnd').value;
  const el    = document.getElementById('reportResult');
  el.innerHTML = '<div class="flex justify-center py-8"><span class="loading loading-spinner text-primary"></span></div>';

  fetch(`${apiBaseUrl}/api/reports/inventory?start_date=${start}&end_date=${end}`, { headers: getHeaders() })
  .then(r => r.json())
  .then(data => {
    if (!Array.isArray(data) || data.length === 0) {
      el.innerHTML = '<div class="alert alert-warning">Tidak ada data untuk periode ini</div>';
      return;
    }
    el.innerHTML = `<div class="overflow-x-auto"><table class="table table-sm table-zebra">
      <thead><tr><th>Product</th><th>SKU</th><th class="text-center">Stock</th><th class="text-center">In</th><th class="text-center">Out</th></tr></thead>
      <tbody>${data.map(r=>`<tr>
        <td>${r.name}</td>
        <td class="font-mono text-xs">${r.sku}</td>
        <td class="text-center font-bold">${r.stock_quantity}</td>
        <td class="text-center text-success">${r.total_in||0}</td>
        <td class="text-center text-error">${r.total_out||0}</td>
      </tr>`).join('')}</tbody>
    </table></div>`;
  })
  .catch(err => { el.innerHTML = errorCard('Error: '+err.message); });
}

// ── Users ─────────────────────────────────────────────────
function showUsers() {
  document.getElementById('pageTitle').textContent = 'Users';
  setContent(`<div class="card bg-base-100 shadow"><div class="card-body">
    <h2 class="card-title mb-4">Register New User</h2>
    <div class="grid grid-cols-1 md:grid-cols-2 gap-3 max-w-lg">
      <div class="form-control">
        <label class="label"><span class="label-text">Username</span></label>
        <input id="newUsername" type="text" class="input input-bordered input-sm" placeholder="username">
      </div>
      <div class="form-control">
        <label class="label"><span class="label-text">Email</span></label>
        <input id="newEmail" type="email" class="input input-bordered input-sm" placeholder="email@example.com">
      </div>
      <div class="form-control">
        <label class="label"><span class="label-text">Password</span></label>
        <input id="newPassword" type="password" class="input input-bordered input-sm" placeholder="••••••••">
      </div>
      <div class="form-control">
        <label class="label"><span class="label-text">Role</span></label>
        <select id="newRole" class="select select-bordered select-sm">
          <option value="USER">User</option>
          <option value="ADMIN">Admin</option>
        </select>
      </div>
    </div>
    <div class="mt-4">
      <button onclick="registerUser()" class="btn btn-primary btn-sm">
        <i class="fas fa-user-plus mr-2"></i> Register
      </button>
    </div>
  </div></div>`);
}

function registerUser() {
  const body = {
    username: document.getElementById('newUsername').value.trim(),
    email:    document.getElementById('newEmail').value.trim(),
    password: document.getElementById('newPassword').value,
    role:     document.getElementById('newRole').value
  };
  if (!body.username||!body.email||!body.password) { showAlert('Semua field wajib diisi','warning'); return; }

  fetch(`${apiBaseUrl}/api/users/register`, {
    method: 'POST', headers: getHeaders(), body: JSON.stringify(body)
  })
  .then(r=>r.json())
  .then(data => {
    if (data.id) showAlert(`User "${data.username}" berhasil dibuat`,'success');
    else showAlert(data.error||'Gagal membuat user','error');
  })
  .catch(err => showAlert('Error: '+err.message,'error'));
}

// ── Health Check ──────────────────────────────────────────
function checkHealth() {
  fetch(`${apiBaseUrl}/health`)
  .then(r=>r.json())
  .then(data => {
    const el = document.getElementById('systemStatus');
    if (!el) return;
    const dbOk = data.services?.database === 'Connected';
    el.innerHTML = dbOk
      ? '<span class="text-success flex items-center gap-1"><i class="fas fa-check-circle"></i> Operational</span>'
      : `<span class="text-warning flex items-center gap-1"><i class="fas fa-exclamation-triangle"></i> DB: ${data.services?.database||'Unknown'}</span>`;
    el.classList.remove('hidden');

    const dbText = document.getElementById('dbStatusText');
    if (dbText) dbText.textContent = data.services?.database || 'Unknown';
    if (dbText) dbText.className = `text-xs ${dbOk?'text-success':'text-warning'}`;
  })
  .catch(() => {
    const el = document.getElementById('systemStatus');
    if (el) el.innerHTML = '<span class="text-error flex items-center gap-1"><i class="fas fa-times-circle"></i> Offline</span>';
  });
}

// ── Utility ───────────────────────────────────────────────
function setContent(html) {
  document.getElementById('contentArea').innerHTML = html;
}

function errorCard(msg) {
  return `<div class="alert alert-error"><i class="fas fa-exclamation-circle"></i><span>${msg}</span></div>`;
}

function showAlert(message, type) {
  const map = { success:'alert-success', error:'alert-error', warning:'alert-warning', info:'alert-info' };
  const bar = document.getElementById('alertBar');
  if (!bar) return;
  const id = 'a' + Date.now();
  const div = document.createElement('div');
  div.id = id;
  div.className = `alert ${map[type]||'alert-info'} shadow-lg text-sm py-2 transition-all`;
  div.innerHTML = `<span>${message}</span>
    <button onclick="document.getElementById('${id}').remove()" class="btn btn-ghost btn-xs">✕</button>`;
  bar.prepend(div);
  setTimeout(() => { const a=document.getElementById(id); if(a) a.remove(); }, 4000);
}

function refreshData() {
  const t = document.getElementById('pageTitle').textContent;
  if (t==='Dashboard') showDashboard();
  else if (t==='Product Management') showProducts();
  else if (t==='Stock Management') showStock();
  else if (t==='Reports') showReports();
  showAlert('Data refreshed', 'info');
}

function getStockBadge(qty) {
  if (qty===0) return 'badge-error';
  if (qty<10)  return 'badge-warning';
  if (qty<50)  return 'badge-info';
  return 'badge-success';
}
function getStockText(qty) {
  if (qty===0) return 'Out of Stock';
  if (qty<10)  return 'Low Stock';
  if (qty<50)  return 'Adequate';
  return 'In Stock';
}

// ══════════════════════════════════════════════════════════
// CATEGORIES
// ══════════════════════════════════════════════════════════
function showCategories() {
  document.getElementById('pageTitle').textContent = 'Categories';
  setContent(`<div class="flex justify-center items-center h-48"><span class="loading loading-spinner loading-lg text-primary"></span></div>`);

  fetch(`${apiBaseUrl}/api/categories`, { headers: getHeaders() })
  .then(r => { if(r.status===401){logout();throw new Error('u');} return r.json(); })
  .then(cats => {
    setContent(`
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <!-- Add form -->
        <div class="card bg-base-100 shadow">
          <div class="card-body">
            <h2 class="card-title text-base">Add Category</h2>
            <div class="form-control mt-2">
              <label class="label"><span class="label-text">Name</span></label>
              <input id="catName" type="text" placeholder="Category name" class="input input-bordered input-primary input-sm">
            </div>
            <div class="form-control mt-2">
              <label class="label"><span class="label-text">Description</span></label>
              <textarea id="catDesc" rows="2" placeholder="Description..." class="textarea textarea-bordered textarea-primary textarea-sm"></textarea>
            </div>
            <div class="form-control mt-2">
              <label class="label"><span class="label-text">Parent Category</span></label>
              <select id="catParent" class="select select-bordered select-sm">
                <option value="">— No Parent —</option>
                ${cats.map(c=>`<option value="${c.id}">${c.name}</option>`).join('')}
              </select>
            </div>
            <button onclick="addCategory()" class="btn btn-primary btn-sm mt-3">
              <i class="fas fa-plus mr-1"></i> Add Category
            </button>
          </div>
        </div>

        <!-- List -->
        <div class="lg:col-span-2 card bg-base-100 shadow">
          <div class="card-body">
            <h2 class="card-title text-base">All Categories (${cats.length})</h2>
            <div class="overflow-x-auto mt-2">
              <table class="table table-sm table-zebra">
                <thead><tr><th>Name</th><th>Description</th><th>Parent</th><th></th></tr></thead>
                <tbody id="catsTable">
                  ${cats.length === 0
                    ? '<tr><td colspan="4" class="text-center text-base-content/40">No categories yet</td></tr>'
                    : cats.map(c => {
                        const parent = cats.find(p => p.id === c.parent_id);
                        return `<tr>
                          <td class="font-semibold">${c.name}</td>
                          <td class="text-sm text-base-content/60">${c.description||'—'}</td>
                          <td>${parent ? `<div class="badge badge-ghost badge-sm">${parent.name}</div>` : '—'}</td>
                          <td><button onclick="deleteCategory(${c.id},'${c.name}')" class="btn btn-ghost btn-xs text-error">
                            <i class="fas fa-trash"></i>
                          </button></td>
                        </tr>`;
                      }).join('')
                  }
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    `);
  })
  .catch(err => { if(err.message!=='u') setContent(errorCard('Error: '+err.message)); });
}

function addCategory() {
  const name = document.getElementById('catName').value.trim();
  const description = document.getElementById('catDesc').value.trim();
  const parent_id = document.getElementById('catParent').value || null;
  if (!name) { showAlert('Nama kategori wajib diisi', 'warning'); return; }

  fetch(`${apiBaseUrl}/api/categories`, {
    method:'POST', headers: getHeaders(),
    body: JSON.stringify({ name, description, parent_id })
  })
  .then(r=>r.json())
  .then(data => {
    if (data.id) { showAlert(`Kategori "${data.name}" ditambahkan`, 'success'); showCategories(); }
    else showAlert(data.error||'Gagal', 'error');
  })
  .catch(err => showAlert('Error: '+err.message, 'error'));
}

function deleteCategory(id, name) {
  if (!confirm(`Hapus kategori "${name}"?`)) return;
  fetch(`${apiBaseUrl}/api/categories/${id}`, { method:'DELETE', headers: getHeaders() })
  .then(r=>r.json())
  .then(data => {
    if (data.success) { showAlert(`Kategori "${name}" dihapus`, 'success'); showCategories(); }
    else showAlert(data.error||'Gagal hapus', 'error');
  })
  .catch(err => showAlert('Error: '+err.message, 'error'));
}

// ══════════════════════════════════════════════════════════
// SUPPLIERS
// ══════════════════════════════════════════════════════════
function showSuppliers() {
  document.getElementById('pageTitle').textContent = 'Suppliers';
  setContent(`<div class="flex justify-center items-center h-48"><span class="loading loading-spinner loading-lg text-primary"></span></div>`);

  fetch(`${apiBaseUrl}/api/suppliers`, { headers: getHeaders() })
  .then(r => { if(r.status===401){logout();throw new Error('u');} return r.json(); })
  .then(suppliers => {
    setContent(`
      <!-- Add Supplier Modal trigger -->
      <div class="flex justify-between items-center mb-4">
        <h2 class="text-xl font-bold">Suppliers (${suppliers.length})</h2>
        <button onclick="document.getElementById('addSupplierModal').showModal()" class="btn btn-primary btn-sm">
          <i class="fas fa-plus mr-1"></i> Add Supplier
        </button>
      </div>

      <!-- Modal -->
      <dialog id="addSupplierModal" class="modal">
        <div class="modal-box">
          <h3 class="font-bold text-lg mb-4">Add New Supplier</h3>
          <div class="grid grid-cols-2 gap-3">
            <div class="form-control col-span-2">
              <label class="label"><span class="label-text">Company Name *</span></label>
              <input id="supName" type="text" class="input input-bordered input-primary input-sm" placeholder="PT. Supplier Indonesia">
            </div>
            <div class="form-control">
              <label class="label"><span class="label-text">Contact Person</span></label>
              <input id="supContact" type="text" class="input input-bordered input-sm">
            </div>
            <div class="form-control">
              <label class="label"><span class="label-text">Email</span></label>
              <input id="supEmail" type="email" class="input input-bordered input-sm">
            </div>
            <div class="form-control">
              <label class="label"><span class="label-text">Phone</span></label>
              <input id="supPhone" type="tel" class="input input-bordered input-sm">
            </div>
            <div class="form-control">
              <label class="label"><span class="label-text">Address</span></label>
              <input id="supAddress" type="text" class="input input-bordered input-sm">
            </div>
          </div>
          <div class="modal-action">
            <form method="dialog"><button class="btn btn-ghost btn-sm">Cancel</button></form>
            <button onclick="addSupplier()" class="btn btn-primary btn-sm">Save</button>
          </div>
        </div>
        <form method="dialog" class="modal-backdrop"><button>close</button></form>
      </dialog>

      <!-- Table -->
      <div class="card bg-base-100 shadow">
        <div class="card-body p-4">
          <div class="overflow-x-auto">
            <table class="table table-sm table-zebra">
              <thead><tr><th>Name</th><th>Contact</th><th>Email</th><th>Phone</th><th>Address</th><th></th></tr></thead>
              <tbody>
                ${suppliers.length === 0
                  ? '<tr><td colspan="6" class="text-center text-base-content/40 py-8">No suppliers yet. Add one!</td></tr>'
                  : suppliers.map(s => `<tr>
                    <td class="font-semibold">${s.name}</td>
                    <td>${s.contact_person||'—'}</td>
                    <td><a href="mailto:${s.email}" class="link link-primary text-sm">${s.email||'—'}</a></td>
                    <td class="text-sm">${s.phone||'—'}</td>
                    <td class="text-sm text-base-content/60 max-w-xs truncate">${s.address||'—'}</td>
                    <td><button onclick="deleteSupplier(${s.id},'${s.name}')" class="btn btn-ghost btn-xs text-error">
                      <i class="fas fa-trash"></i>
                    </button></td>
                  </tr>`).join('')
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `);
  })
  .catch(err => { if(err.message!=='u') setContent(errorCard('Error: '+err.message)); });
}

function addSupplier() {
  const body = {
    name: document.getElementById('supName').value.trim(),
    contact_person: document.getElementById('supContact').value.trim(),
    email: document.getElementById('supEmail').value.trim(),
    phone: document.getElementById('supPhone').value.trim(),
    address: document.getElementById('supAddress').value.trim(),
  };
  if (!body.name) { showAlert('Nama supplier wajib diisi', 'warning'); return; }
  fetch(`${apiBaseUrl}/api/suppliers`, { method:'POST', headers:getHeaders(), body:JSON.stringify(body) })
  .then(r=>r.json())
  .then(data => {
    if (data.id) {
      document.getElementById('addSupplierModal').close();
      showAlert(`Supplier "${data.name}" ditambahkan`, 'success');
      showSuppliers();
    } else showAlert(data.error||'Gagal', 'error');
  })
  .catch(err => showAlert('Error: '+err.message, 'error'));
}

function deleteSupplier(id, name) {
  if (!confirm(`Hapus supplier "${name}"?`)) return;
  fetch(`${apiBaseUrl}/api/suppliers/${id}`, { method:'DELETE', headers:getHeaders() })
  .then(r=>r.json())
  .then(data => {
    if (data.success) { showAlert(`Supplier "${name}" dihapus`, 'success'); showSuppliers(); }
    else showAlert(data.error||'Gagal', 'error');
  });
}

// ══════════════════════════════════════════════════════════
// PURCHASE ORDERS
// ══════════════════════════════════════════════════════════
function showPurchaseOrders() {
  document.getElementById('pageTitle').textContent = 'Purchase Orders';
  setContent(`<div class="flex justify-center items-center h-48"><span class="loading loading-spinner loading-lg text-primary"></span></div>`);

  Promise.all([
    fetch(`${apiBaseUrl}/api/purchase-orders`, { headers: getHeaders() }).then(r=>r.json()),
    fetch(`${apiBaseUrl}/api/suppliers`, { headers: getHeaders() }).then(r=>r.json()),
    fetch(`${apiBaseUrl}/api/products`, { headers: getHeaders() }).then(r=>r.json()),
  ])
  .then(([orders, suppliers, products]) => {
    const statusBadge = s => ({
      PENDING:'badge-warning', APPROVED:'badge-info',
      RECEIVED:'badge-success', CANCELLED:'badge-error'
    }[s]||'badge-ghost');

    setContent(`
      <div class="flex justify-between items-center mb-4">
        <h2 class="text-xl font-bold">Purchase Orders (${orders.length})</h2>
        <button onclick="document.getElementById('addPOModal').showModal()" class="btn btn-primary btn-sm">
          <i class="fas fa-plus mr-1"></i> New PO
        </button>
      </div>

      <!-- New PO Modal -->
      <dialog id="addPOModal" class="modal">
        <div class="modal-box w-11/12 max-w-2xl">
          <h3 class="font-bold text-lg mb-4">New Purchase Order</h3>
          <div class="grid grid-cols-2 gap-3">
            <div class="form-control">
              <label class="label"><span class="label-text">Supplier *</span></label>
              <select id="poSupplier" class="select select-bordered select-primary select-sm">
                <option value="">Select supplier...</option>
                ${suppliers.map(s=>`<option value="${s.id}">${s.name}</option>`).join('')}
              </select>
            </div>
            <div class="form-control">
              <label class="label"><span class="label-text">Expected Delivery</span></label>
              <input id="poDelivery" type="date" class="input input-bordered input-sm">
            </div>
          </div>
          <div class="mt-4">
            <div class="flex justify-between items-center mb-2">
              <label class="label-text font-semibold">Items</label>
              <button onclick="addPOItem()" class="btn btn-ghost btn-xs">
                <i class="fas fa-plus"></i> Add Item
              </button>
            </div>
            <div id="poItems" class="space-y-2">
              <div class="grid grid-cols-12 gap-2 po-item">
                <div class="col-span-5">
                  <select class="select select-bordered select-sm w-full po-product">
                    <option value="">Select product...</option>
                    ${products.map(p=>`<option value="${p.id}" data-price="${p.price}">${p.name}</option>`).join('')}
                  </select>
                </div>
                <div class="col-span-3">
                  <input type="number" min="1" value="1" placeholder="Qty" class="input input-bordered input-sm w-full po-qty">
                </div>
                <div class="col-span-3">
                  <input type="number" min="0" step="0.01" placeholder="Unit Price" class="input input-bordered input-sm w-full po-price">
                </div>
                <div class="col-span-1 flex items-center">
                  <button onclick="this.closest('.po-item').remove()" class="btn btn-ghost btn-xs text-error"><i class="fas fa-times"></i></button>
                </div>
              </div>
            </div>
          </div>
          <div class="modal-action">
            <form method="dialog"><button class="btn btn-ghost btn-sm">Cancel</button></form>
            <button onclick="submitPO()" class="btn btn-primary btn-sm">Create PO</button>
          </div>
        </div>
        <form method="dialog" class="modal-backdrop"><button>close</button></form>
      </dialog>

      <!-- PO Table -->
      <div class="card bg-base-100 shadow">
        <div class="card-body p-4">
          <div class="overflow-x-auto">
            <table class="table table-sm table-zebra">
              <thead><tr><th>PO Number</th><th>Supplier</th><th>Status</th><th>Items</th><th>Total</th><th>Expected</th><th>Created</th><th></th></tr></thead>
              <tbody>
                ${orders.length === 0
                  ? '<tr><td colspan="8" class="text-center text-base-content/40 py-8">No purchase orders yet</td></tr>'
                  : orders.map(o => `<tr>
                    <td class="font-mono font-semibold text-sm">${o.po_number||'PO-'+o.id}</td>
                    <td>${o.supplier_name||'—'}</td>
                    <td><div class="badge badge-sm ${statusBadge(o.status)}">${o.status}</div></td>
                    <td class="text-center">${(o.items||[]).length}</td>
                    <td class="font-medium">${o.total_amount ? '$'+parseFloat(o.total_amount).toFixed(2) : '—'}</td>
                    <td class="text-sm">${o.expected_delivery ? new Date(o.expected_delivery).toLocaleDateString() : '—'}</td>
                    <td class="text-sm text-base-content/60">${new Date(o.created_at).toLocaleDateString()}</td>
                    <td>
                      ${o.status === 'PENDING' ? `
                        <button onclick="updatePOStatus(${o.id},'APPROVED')" class="btn btn-ghost btn-xs text-info" title="Approve">
                          <i class="fas fa-check"></i>
                        </button>
                        <button onclick="updatePOStatus(${o.id},'CANCELLED')" class="btn btn-ghost btn-xs text-error" title="Cancel">
                          <i class="fas fa-times"></i>
                        </button>` : ''
                      }
                      ${o.status === 'APPROVED' ? `
                        <button onclick="updatePOStatus(${o.id},'RECEIVED')" class="btn btn-ghost btn-xs text-success" title="Mark Received">
                          <i class="fas fa-truck"></i>
                        </button>` : ''
                      }
                    </td>
                  </tr>`).join('')
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `);
  })
  .catch(err => setContent(errorCard('Error: '+err.message)));
}

function addPOItem() {
  const container = document.getElementById('poItems');
  const products = container.querySelectorAll('.po-product')[0];
  const newItem = document.createElement('div');
  newItem.className = 'grid grid-cols-12 gap-2 po-item';
  newItem.innerHTML = `
    <div class="col-span-5">${products.outerHTML.replace('class="select','class="select po-product select')}</div>
    <div class="col-span-3"><input type="number" min="1" value="1" placeholder="Qty" class="input input-bordered input-sm w-full po-qty"></div>
    <div class="col-span-3"><input type="number" min="0" step="0.01" placeholder="Unit Price" class="input input-bordered input-sm w-full po-price"></div>
    <div class="col-span-1 flex items-center"><button onclick="this.closest('.po-item').remove()" class="btn btn-ghost btn-xs text-error"><i class="fas fa-times"></i></button></div>
  `;
  container.appendChild(newItem);
}

function submitPO() {
  const supplier_id = document.getElementById('poSupplier').value;
  const expected_delivery = document.getElementById('poDelivery').value;
  if (!supplier_id) { showAlert('Pilih supplier', 'warning'); return; }

  const items = [];
  document.querySelectorAll('.po-item').forEach(row => {
    const product_id = row.querySelector('.po-product').value;
    const quantity   = parseInt(row.querySelector('.po-qty').value);
    const unit_price = parseFloat(row.querySelector('.po-price').value);
    if (product_id && quantity > 0 && unit_price >= 0)
      items.push({ product_id: parseInt(product_id), quantity, unit_price });
  });
  if (items.length === 0) { showAlert('Tambahkan minimal 1 item', 'warning'); return; }

  fetch(`${apiBaseUrl}/api/purchase-orders`, {
    method:'POST', headers: getHeaders(),
    body: JSON.stringify({ supplier_id: parseInt(supplier_id), items, expected_delivery })
  })
  .then(r=>r.json())
  .then(data => {
    if (data.id) {
      document.getElementById('addPOModal').close();
      showAlert(`Purchase Order #${data.id} berhasil dibuat`, 'success');
      showPurchaseOrders();
    } else showAlert(data.error||'Gagal membuat PO', 'error');
  })
  .catch(err => showAlert('Error: '+err.message, 'error'));
}

function updatePOStatus(id, status) {
  const labels = { APPROVED:'approve', CANCELLED:'cancel', RECEIVED:'mark as received' };
  if (!confirm(`${labels[status]||status} PO #${id}?`)) return;
  fetch(`${apiBaseUrl}/api/purchase-orders/${id}/status`, {
    method:'PUT', headers: getHeaders(), body: JSON.stringify({ status })
  })
  .then(r=>r.json())
  .then(data => {
    if (data.id) { showAlert(`PO #${id} → ${status}`, 'success'); showPurchaseOrders(); }
    else showAlert(data.error||'Gagal update status', 'error');
  })
  .catch(err => showAlert('Error: '+err.message, 'error'));
}
