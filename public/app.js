// ─── STATE ────────────────────────────────────────────────────────────────────
let authToken = localStorage.getItem('telurToken') || '';
let currentHarga = 30000;
let currentStok = 0;
let batasKritis = Number(localStorage.getItem('batasKritis') || 5);
let currentPage = 'dashboard';
let isDark = localStorage.getItem('darkMode') === '1';

// ─── HELPERS ──────────────────────────────────────────────────────────────────
const rupiah = n => 'Rp ' + Number(n || 0).toLocaleString('id-ID');
const fmtDate = ts => {
  if (!ts) return '—';
  const d = new Date(ts);
  return d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })
    + ' ' + d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
};
const fmtTime = ts => {
  if (!ts) return '—';
  return new Date(ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
};

// ─── API ──────────────────────────────────────────────────────────────────────
async function api(url, opts = {}) {
  opts.headers = { ...(opts.headers || {}), 'x-auth-token': authToken };
  const res = await fetch(url, opts);
  if (res.status === 401) { localStorage.removeItem('telurToken'); location.reload(); return; }
  return res.json();
}

// ─── TOAST ────────────────────────────────────────────────────────────────────
let _toastTimer;
function showToast(msg, type = 'ok') {
  const el = document.getElementById('toast');
  const box = document.getElementById('toastMsg');
  const icon = type === 'error'
    ? '<svg class="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>'
    : '<svg class="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"/></svg>';
  box.className = `toast-enter flex items-center gap-3 px-4 py-3 rounded-xl shadow-xl text-sm font-medium text-white max-w-sm ${type === 'error' ? 'bg-red-600' : 'bg-slate-800'}`;
  box.innerHTML = icon + '<span>' + msg + '</span>';
  el.classList.remove('hidden');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => el.classList.add('hidden'), 3000);
}

// ─── AUTH ─────────────────────────────────────────────────────────────────────
async function checkAuth() {
  const res = await fetch('/api/auth/status');
  const data = await res.json();
  if (!data.requireAuth) { authToken = 'dev'; initApp(); }
  else if (authToken) { initApp(); }
  else { document.getElementById('loginOverlay').classList.remove('hidden'); }
}
async function doLogin() {
  const pass = document.getElementById('loginInput').value;
  const res = await fetch('/api/auth', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: pass })
  });
  const data = await res.json();
  if (data.success) {
    authToken = data.token;
    localStorage.setItem('telurToken', authToken);
    document.getElementById('loginOverlay').classList.add('hidden');
    document.getElementById('loginError').classList.add('hidden');
    initApp();
  } else {
    document.getElementById('loginError').classList.remove('hidden');
    document.getElementById('loginInput').select();
  }
}
document.getElementById('loginInput').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });

// ─── INIT ─────────────────────────────────────────────────────────────────────
function initApp() {
  applyDarkMode();
  initShortcuts();
  updateDate();
  document.getElementById('inputStokKritis').value = batasKritis;
  document.getElementById('stokKritisLabel').textContent = batasKritis;
  loadDashboard();
  loadSupplierPage();
  loadKasirData();
  loadHargaPasar();
  loadGrafik();
  loadRiwayatHarga();
  loadKalender();
  initFilterDate();
  loadUtang('belum');
  setInterval(updateDate, 60000);
  setInterval(loadGrafik, 5 * 60000);
}
function updateDate() {
  const now = new Date();
  const s = now.toLocaleDateString('id-ID', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  document.getElementById('headerDate').textContent = s;
  document.getElementById('sidebarDate').textContent = now.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
}

// ─── PAGE NAVIGATION ──────────────────────────────────────────────────────────
const PAGE_TITLES = {
  dashboard: 'Dashboard', kasir: 'Kasir', supplier: 'Supplier & Pengeluaran',
  laporan: 'Laporan', utang: 'Utang Pelanggan', pengaturan: 'Pengaturan'
};
function switchPage(page) {
  const pages = ['dashboard','kasir','supplier','laporan','utang','pengaturan'];
  pages.forEach(p => {
    const el = document.getElementById(`page-${p}`);
    if (el) el.classList.toggle('hidden', p !== page);
    const nav = document.getElementById(`nav-${p}`);
    if (nav) nav.classList.toggle('active', p === page);
  });
  currentPage = page;
  document.getElementById('pageTitle').textContent = PAGE_TITLES[page] || page;
  // Mobile: close sidebar
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('sidebarBackdrop')?.classList.add('hidden');
  if (page === 'kasir') loadKasirData();
  if (page === 'utang') loadUtang('belum');
  if (page === 'supplier') { loadSupplierPage(); }
  if (page === 'laporan') { loadRiwayatHarga(); initFilterDate(); }
  if (page === 'pengaturan') { loadDashboard(); } // refresh harga saat ini
}
function toggleSidebar() {
  const sb = document.getElementById('sidebar');
  const bd = document.getElementById('sidebarBackdrop');
  sb.classList.toggle('open');
  bd.classList.toggle('hidden', !sb.classList.contains('open'));
}

// ─── DARK MODE ────────────────────────────────────────────────────────────────
function applyDarkMode() {
  const html = document.getElementById('htmlRoot');
  const knob = document.getElementById('darkToggleKnob');
  const toggleBtn = document.getElementById('darkToggleBtn');
  const iconEl = document.getElementById('iconDark');
  if (isDark) {
    html.classList.add('dark');
    if (knob) knob.style.transform = 'translateX(24px)';
    if (toggleBtn) toggleBtn.style.backgroundColor = '#F39C12';
    if (iconEl) iconEl.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z"/>';
    if (grafikChart) { grafikChart.options.scales.x.ticks.color='#94a3b8'; grafikChart.options.scales.y.ticks.color='#94a3b8'; grafikChart.options.scales.y.grid.color='#334155'; grafikChart.update(); }
  } else {
    html.classList.remove('dark');
    if (knob) knob.style.transform = 'translateX(0)';
    if (toggleBtn) toggleBtn.style.backgroundColor = '';
    if (iconEl) iconEl.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z"/>';
    if (grafikChart) { grafikChart.options.scales.x.ticks.color='#64748b'; grafikChart.options.scales.y.ticks.color='#64748b'; grafikChart.options.scales.y.grid.color='#f1f5f9'; grafikChart.update(); }
  }
}
function toggleDarkMode() {
  isDark = !isDark;
  localStorage.setItem('darkMode', isDark ? '1' : '0');
  applyDarkMode();
  showToast(isDark ? '🌙 Dark mode aktif' : '☀️ Light mode aktif');
}

// ─── SHORTCUTS ────────────────────────────────────────────────────────────────
function initShortcuts() {
  document.addEventListener('keydown', e => {
    const tag = document.activeElement.tagName;
    const modal = !document.getElementById('editModal').classList.contains('hidden');
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (modal && e.key !== 'Escape') return;
    switch (e.key.toLowerCase()) {
      case 'd': switchPage('dashboard'); break;
      case 'k': switchPage('kasir'); setTimeout(() => document.getElementById('kasirKg')?.focus(), 100); break;
      case 's': switchPage('supplier'); break;
      case 'l': switchPage('laporan'); break;
      case 'u': switchPage('utang'); break;
      case 'p': switchPage('pengaturan'); break;
      case 'n': toggleDarkMode(); break;
    }
  });
  document.getElementById('kasirKg')?.addEventListener('keydown', e => { if (e.key === 'Enter') simpanTransaksi(); });
  // Delegated fallback — works even when kasir page is initially hidden
  document.addEventListener('keydown', e => { if (e.target?.id === 'kasirKg' && e.key === 'Enter') simpanTransaksi(); });
}

// ─── PARSE ANGKA ──────────────────────────────────────────────────────────────
function parseAngka(str) {
  if (!str && str !== 0) return 0;
  const s = String(str).trim();
  const hasDot = s.includes('.');
  const hasComma = s.includes(',');
  if (hasDot && hasComma) {
    return s.lastIndexOf(',') > s.lastIndexOf('.')
      ? parseFloat(s.replace(/\./g,'').replace(',','.')) || 0
      : parseFloat(s.replace(/,/g,'')) || 0;
  }
  if (hasComma && !hasDot) {
    const parts = s.split(',');
    return (parts[parts.length-1].length === 3 && parts.length === 2)
      ? parseFloat(s.replace(/,/g,'')) || 0
      : parseFloat(s.replace(',','.')) || 0;
  }
  if (hasDot && !hasComma) {
    const parts = s.split('.');
    return (parts.length > 2 || parts[parts.length-1].length === 3)
      ? parseFloat(s.replace(/\./g,'')) || 0
      : parseFloat(s) || 0;
  }
  return parseFloat(s) || 0;
}

// ─── MODAL ────────────────────────────────────────────────────────────────────
function bukaModal(title, bodyHTML, onSave) {
  document.getElementById('editModalTitle').textContent = title;
  document.getElementById('editModalBody').innerHTML = bodyHTML;
  const saveBtn = document.getElementById('editModalSave');
  saveBtn.classList.remove('hidden');
  if (onSave) { saveBtn.onclick = onSave; } else { saveBtn.classList.add('hidden'); }
  document.getElementById('editModal').classList.remove('hidden');
  setTimeout(() => document.querySelector('#editModalBody input')?.focus(), 80);
}
function tutupModal() {
  document.getElementById('editModal').classList.add('hidden');
  document.getElementById('editModalSave').classList.remove('hidden');
}
document.getElementById('editModal').addEventListener('click', e => { if (e.target === document.getElementById('editModal')) tutupModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') tutupModal(); });

// ─── DASHBOARD ────────────────────────────────────────────────────────────────
async function loadDashboard() {
  const data = await api('/api/dashboard');
  if (!data) return;
  currentHarga = data.harga_telur_per_kg;
  currentStok = data.stok_tersedia;

  document.getElementById('statPembeli').textContent = data.hari_ini.jumlah_transaksi;
  document.getElementById('statRataPembeli').textContent = rupiah(data.hari_ini.rata_per_transaksi);
  document.getElementById('statKg').textContent = Number(data.hari_ini.total_kg).toFixed(1) + ' kg';
  document.getElementById('statRataKg').textContent = Number(data.hari_ini.rata_kg_per_transaksi).toFixed(2);
  document.getElementById('statPendapatan').textContent = rupiah(data.hari_ini.total_pendapatan);
  document.getElementById('statRataHarian').textContent = rupiah(data.rata_pendapatan_harian);
  document.getElementById('statKas').textContent = rupiah(data.kas_utama);
  document.getElementById('hargaBadge').textContent = rupiah(currentHarga) + '/kg';
  document.getElementById('hargaSaatIni').textContent = rupiah(currentHarga) + '/kg';
  document.getElementById('inputHarga').placeholder = currentHarga;
  document.getElementById('kasirHarga').textContent = rupiah(currentHarga) + '/kg';
  document.getElementById('kasirHargaDisplay').textContent = rupiah(currentHarga);

  // Stok card
  const stok = Number(currentStok).toFixed(2) + ' kg';
  document.getElementById('statStok').textContent = stok;
  document.getElementById('statStok').className = `text-2xl font-bold ${currentStok <= 0 ? 'text-red-600' : currentStok <= batasKritis ? 'text-yellow-500' : 'text-green-600'}`;

  // Kasir stok
  const stokEl = document.getElementById('kasirStok');
  if (stokEl) {
    stokEl.textContent = stok;
    stokEl.className = `font-semibold ${currentStok <= 0 ? 'text-red-600' : currentStok <= batasKritis ? 'text-yellow-500' : 'text-green-600'}`;
  }

  // Banner stok kritis
  const banner = document.getElementById('bannerStokKritis');
  if (currentStok <= batasKritis && currentStok >= 0) {
    document.getElementById('bannerStokText').textContent = `Sisa stok ${Number(currentStok).toFixed(2)} kg — segera order ke supplier!`;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }

  // Load transaksi hari ini untuk sidebar dashboard
  loadDashTxList();
}

async function loadDashTxList() {
  const rows = await api('/api/penjualan?range=today');
  const el = document.getElementById('dashTxList');
  const ctr = document.getElementById('dashTxCount');
  if (!rows?.length) {
    el.innerHTML = '<p class="text-slate-400 text-xs text-center mt-8">Belum ada transaksi</p>';
    ctr.textContent = '0 tx';
    return;
  }
  ctr.textContent = rows.length + ' tx';
  el.innerHTML = rows.slice(0,10).map(r => `
    <div class="flex items-center justify-between py-2 border-b border-slate-100 last:border-0">
      <div>
        <p class="text-sm font-semibold text-slate-700">${r.kg} kg</p>
        <p class="text-xs text-slate-400">${fmtTime(r.timestamp)} ${r.keterangan ? '· ' + r.keterangan : ''}</p>
      </div>
      <p class="text-sm font-bold text-brand-600">${rupiah(r.total_harga)}</p>
    </div>
  `).join('') + (rows.length > 10 ? `<p class="text-xs text-slate-400 text-center pt-2">+${rows.length-10} lainnya</p>` : '');
}

// ─── SET HARGA ────────────────────────────────────────────────────────────────
async function setHarga() {
  const val = parseAngka(document.getElementById('inputHarga').value);
  if (!val || val <= 0) return showToast('Masukkan harga yang valid', 'error');
  const data = await api('/api/settings/harga', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ harga: val })
  });
  if (data?.success) {
    showToast(`Harga diubah ke ${rupiah(data.harga)}/kg`);
    document.getElementById('inputHarga').value = '';
    loadDashboard(); loadHargaPasar(); loadRiwayatHarga();
  }
}

// ─── BATAS KRITIS ─────────────────────────────────────────────────────────────
function simpanBatasKritis() {
  const val = parseAngka(document.getElementById('inputStokKritis').value);
  if (isNaN(val) || val < 0) return showToast('Batas tidak valid', 'error');
  batasKritis = val;
  localStorage.setItem('batasKritis', val);
  document.getElementById('stokKritisLabel').textContent = val;
  showToast(`Batas kritis diset ke ${val} kg`);
  loadDashboard();
}

// ─── KASIR ────────────────────────────────────────────────────────────────────
function hitungKasir() {
  const kg = parseAngka(document.getElementById('kasirKg').value);
  const total = kg * currentHarga;
  document.getElementById('kasirTotal').textContent = rupiah(total);
  document.getElementById('kasirKgDisplay').textContent = kg.toFixed(2);
  const btn = document.getElementById('btnSimpanTransaksi');
  const warn = document.getElementById('stokWarning');
  if (kg > 0 && kg > currentStok) {
    warn.textContent = `Stok tidak cukup! Tersisa ${Number(currentStok).toFixed(2)} kg`;
    warn.classList.remove('hidden');
    btn.disabled = true; btn.classList.add('opacity-50','cursor-not-allowed');
  } else {
    warn.classList.add('hidden');
    btn.disabled = false; btn.classList.remove('opacity-50','cursor-not-allowed');
  }
}

async function simpanTransaksi() {
  const kg = parseAngka(document.getElementById('kasirKg').value);
  if (!kg || kg <= 0) return showToast('Masukkan jumlah KG', 'error');
  const ket = document.getElementById('kasirKet')?.value || '';
  const btn = document.getElementById('btnSimpanTransaksi');
  btn.disabled = true;
  btn.innerHTML = '<span class="spin"></span> Menyimpan…';
  const data = await api('/api/penjualan', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kg, keterangan: ket })
  });
  btn.disabled = false;
  btn.innerHTML = 'Simpan Transaksi';
  if (data?.success) {
    showToast(`${kg} kg · ${rupiah(data.total_harga)} tersimpan`);
    document.getElementById('kasirKg').value = '';
    if (document.getElementById('kasirKet')) document.getElementById('kasirKet').value = '';
    document.getElementById('kasirTotal').textContent = 'Rp 0';
    document.getElementById('kasirKgDisplay').textContent = '0';
    document.getElementById('stokWarning').classList.add('hidden');
    loadKasirData(); loadDashboard();
    const k = `${kalenderTahun}-${kalenderBulan}`;
    delete kalenderDataCache[k];
    if (currentPage === 'dashboard') loadKalender();
  } else if (data?.error) showToast(data.error, 'error');
}

async function loadKasirData() {
  const rows = await api('/api/penjualan?range=today');
  const tbody = document.getElementById('tabelKasir');
  const ctr = document.getElementById('kasirJumlahTransaksi');
  if (!rows?.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="text-center py-10 text-slate-400 text-sm">Belum ada transaksi hari ini</td></tr>';
    ctr.textContent = '0 transaksi'; return;
  }
  ctr.textContent = rows.length + ' transaksi';
  tbody.innerHTML = rows.map(r => `<tr>
    <td class="text-slate-500">${fmtTime(r.timestamp)}</td>
    <td class="text-right font-semibold text-slate-700">${r.kg} kg</td>
    <td class="text-right text-slate-500">${rupiah(r.harga_per_kg)}</td>
    <td class="text-right font-bold text-brand-600">${rupiah(r.total_harga)}</td>
    <td class="text-slate-400 max-w-[120px] truncate">${r.keterangan || '—'}</td>
    <td class="text-right">
      <button onclick="editTransaksi(${r.id},${r.kg},'${(r.keterangan||'').replace(/'/g,"&#39;")}')" class="text-xs text-blue-500 hover:text-blue-700 font-medium mr-2">Edit</button>
      <button onclick="hapusTransaksi(${r.id})" class="text-xs text-red-400 hover:text-red-600">Hapus</button>
    </td>
  </tr>`).join('');
}

async function hapusTransaksi(id) {
  if (!confirm('Hapus transaksi ini?')) return;
  await api(`/api/penjualan/${id}`, { method: 'DELETE' });
  showToast('Transaksi dihapus'); loadKasirData(); loadDashboard();
}

function editTransaksi(id, kg, ket) {
  bukaModal('Edit Transaksi', `
    <div class="bg-brand-50 rounded-lg p-3 text-sm text-brand-700 font-medium border border-brand-100 mb-1">Harga aktif: ${rupiah(currentHarga)}/kg</div>
    <div><label class="lbl">KG</label>
    <input id="eTxKg" type="number" value="${kg}" step="0.1" min="0.1"
      oninput="document.getElementById('eTxPrev').textContent=rupiah(parseAngka(this.value)*currentHarga)"
      class="inp"/><p class="text-xs text-slate-400 mt-1">Total: <span id="eTxPrev" class="font-semibold text-brand-600">${rupiah(kg*currentHarga)}</span></p></div>
    <div><label class="lbl">Catatan</label>
    <input id="eTxKet" type="text" value="${ket}" class="inp"/></div>
  `, async () => {
    const nKg = parseAngka(document.getElementById('eTxKg').value);
    const res = await api(`/api/penjualan/${id}`, {
      method: 'PUT', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ kg: nKg, keterangan: document.getElementById('eTxKet').value })
    });
    if (res?.success) { showToast('Transaksi diupdate'); tutupModal(); loadKasirData(); loadDashboard(); }
    else showToast(res?.error||'Gagal','error');
  });
}

// ─── SUPPLIER PAGE ────────────────────────────────────────────────────────────
async function loadSupplierPage() {
  loadPembelian(); loadPengeluaran();
}

function hitungTotalBeli() {
  const kg = parseAngka(document.getElementById('beliKg').value);
  const h = parseAngka(document.getElementById('beliHarga').value);
  document.getElementById('beliTotal').value = kg > 0 && h > 0 ? rupiah(kg * h) : '';
}

async function simpanPembelian() {
  const kg = parseAngka(document.getElementById('beliKg').value);
  const harga = parseAngka(document.getElementById('beliHarga').value);
  const ket = document.getElementById('beliKet').value;
  if (!kg || !harga) return showToast('Isi KG dan harga beli', 'error');
  const data = await api('/api/pembelian', {
    method: 'POST', headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ kg, harga_per_kg: harga, keterangan: ket })
  });
  if (data?.success) {
    showToast(`Pembelian ${kg} kg dicatat (${rupiah(data.total_harga)})`);
    ['beliKg','beliHarga','beliTotal','beliKet'].forEach(id => { const el = document.getElementById(id); if(el) el.value=''; });
    loadPembelian(); loadDashboard();
    tampilSaranHarga(harga);
  }
}

async function loadPembelian() {
  const rows = await api('/api/pembelian');
  const tbody = document.getElementById('tabelPembelian');
  if (!rows?.length) { tbody.innerHTML='<tr><td colspan="6" class="text-center py-10 text-slate-400 text-sm">Belum ada data pembelian</td></tr>'; return; }
  tbody.innerHTML = rows.map(r=>`<tr>
    <td class="text-slate-500">${fmtDate(r.timestamp)}</td>
    <td class="text-right font-semibold text-slate-700">${r.kg} kg</td>
    <td class="text-right text-slate-500">${rupiah(r.harga_per_kg)}</td>
    <td class="text-right font-bold text-orange-600">${rupiah(r.total_harga)}</td>
    <td class="text-slate-400">${r.keterangan||'—'}</td>
    <td class="text-right">
      <button onclick="editPembelian(${r.id},${r.kg},${r.harga_per_kg},'${(r.keterangan||'').replace(/'/g,"&#39;")}')" class="text-xs text-blue-500 hover:text-blue-700 font-medium mr-2">Edit</button>
      <button onclick="hapusPembelian(${r.id})" class="text-xs text-red-400 hover:text-red-600">Hapus</button>
    </td>
  </tr>`).join('');
}

async function hapusPembelian(id) {
  if (!confirm('Hapus data pembelian ini?')) return;
  await api(`/api/pembelian/${id}`, {method:'DELETE'});
  showToast('Pembelian dihapus'); loadPembelian(); loadDashboard();
}

function editPembelian(id, kg, harga, ket) {
  bukaModal('Edit Pembelian', `
    <div><label class="lbl">KG</label><input id="eBKg" type="number" value="${kg}" step="0.1" min="0.1" class="inp"/></div>
    <div><label class="lbl">Harga/KG</label><input id="eBHarga" type="number" value="${harga}" min="1" class="inp"/></div>
    <div><label class="lbl">Keterangan</label><input id="eBKet" type="text" value="${ket}" class="inp"/></div>
  `, async () => {
    const res = await api(`/api/pembelian/${id}`, {
      method:'PUT', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ kg: parseAngka(document.getElementById('eBKg').value), harga_per_kg: parseAngka(document.getElementById('eBHarga').value), keterangan: document.getElementById('eBKet').value })
    });
    if (res?.success) { showToast('Pembelian diupdate'); tutupModal(); loadPembelian(); loadDashboard(); }
    else showToast(res?.error||'Gagal','error');
  });
}

async function tambahPengeluaran() {
  const jumlah = parseAngka(document.getElementById('inputPengeluaran').value);
  const ket = document.getElementById('inputKetPengeluaran').value;
  if (!jumlah || jumlah <= 0) return showToast('Masukkan nominal pengeluaran','error');
  const data = await api('/api/pengeluaran', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ jumlah, keterangan: ket })
  });
  if (data?.success) {
    showToast(`Pengeluaran ${rupiah(jumlah)} dicatat`);
    document.getElementById('inputPengeluaran').value='';
    document.getElementById('inputKetPengeluaran').value='';
    loadPengeluaran(); loadDashboard();
  }
}

async function loadPengeluaran() {
  const rows = await api('/api/pengeluaran');
  const tbody = document.getElementById('tabelPengeluaran');
  if (!rows?.length) { tbody.innerHTML='<tr><td colspan="4" class="text-center py-10 text-slate-400 text-sm">Belum ada pengeluaran</td></tr>'; return; }
  tbody.innerHTML = rows.map(r=>`<tr>
    <td class="text-slate-500">${fmtDate(r.timestamp)}</td>
    <td class="text-right font-bold text-red-500">${rupiah(r.jumlah)}</td>
    <td class="text-slate-400">${r.keterangan||'—'}</td>
    <td class="text-right">
      <button onclick="editPengeluaran(${r.id},${r.jumlah},'${(r.keterangan||'').replace(/'/g,"&#39;")}')" class="text-xs text-blue-500 hover:text-blue-700 font-medium mr-2">Edit</button>
      <button onclick="hapusPengeluaran(${r.id})" class="text-xs text-red-400 hover:text-red-600">Hapus</button>
    </td>
  </tr>`).join('');
}

async function hapusPengeluaran(id) {
  if (!confirm('Hapus pengeluaran ini?')) return;
  await api(`/api/pengeluaran/${id}`, {method:'DELETE'});
  showToast('Pengeluaran dihapus'); loadPengeluaran(); loadDashboard();
}

function editPengeluaran(id, jumlah, ket) {
  bukaModal('Edit Pengeluaran', `
    <div><label class="lbl">Jumlah (Rp)</label><input id="ePJumlah" type="number" value="${jumlah}" min="1" class="inp"/></div>
    <div><label class="lbl">Keterangan</label><input id="ePKet" type="text" value="${ket}" class="inp"/></div>
  `, async () => {
    const res = await api(`/api/pengeluaran/${id}`, {
      method:'PUT', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ jumlah: parseAngka(document.getElementById('ePJumlah').value), keterangan: document.getElementById('ePKet').value })
    });
    if (res?.success) { showToast('Pengeluaran diupdate'); tutupModal(); loadPengeluaran(); loadDashboard(); }
    else showToast(res?.error||'Gagal','error');
  });
}

// ─── SARAN HARGA ──────────────────────────────────────────────────────────────
function tampilSaranHarga(hargaBeli) {
  const m = [10,15,20].map(p => ({ p, v: Math.ceil(hargaBeli*(1+p/100)/100)*100 }));
  bukaModal('Saran Harga Jual', `
    <p class="text-sm text-slate-600 mb-1">Harga beli: <span class="font-bold text-slate-800">${rupiah(hargaBeli)}/kg</span></p>
    <p class="text-xs text-slate-400 mb-3">Pilih margin keuntungan atau Batal untuk skip.</p>
    <div class="grid grid-cols-3 gap-2">
      ${m.map(x=>`<button onclick="terapkanSaranHarga(${x.v})" class="border border-slate-200 hover:border-brand-300 hover:bg-brand-50 rounded-xl p-3 text-center transition">
        <div class="text-xs font-semibold text-slate-500">+${x.p}%</div>
        <div class="text-sm font-bold text-slate-800 mt-0.5">${rupiah(x.v)}</div>
      </button>`).join('')}
    </div>
  `, null);
}
async function terapkanSaranHarga(harga) {
  const res = await api('/api/settings/harga', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ harga })
  });
  if (res?.success) { showToast(`Harga jual diset ke ${rupiah(harga)}/kg`); tutupModal(); loadDashboard(); }
}

// ─── HARGA PASAR ──────────────────────────────────────────────────────────────
async function loadHargaPasar(force=false) {
  const el = document.getElementById('hargaPasarText');
  const badge = document.getElementById('hargaPasarBadge');
  el.textContent = 'Memuat…';
  badge.classList.add('opacity-60');
  try {
    const data = await api(force ? '/api/harga-pasar?force=1' : '/api/harga-pasar');
    if (data?.success) {
      const selisih = data.harga - currentHarga;
      const arah = selisih > 0 ? '↑' : selisih < 0 ? '↓' : '=';
      el.textContent = `${rupiah(data.harga)}/kg ${arah}`;
      el.className = `text-sm font-bold ${selisih > 2000 ? 'text-green-600' : selisih < -2000 ? 'text-red-500' : 'text-slate-700'}`;
      badge.title = `Pasar Jakarta: ${rupiah(data.harga)}/kg\nSelisih: ${rupiah(Math.abs(selisih))}\nUpdate: ${data.tanggal}\nKlik untuk refresh`;
      if (data.warning) showToast(data.warning,'error');
      if (!data.cached && force) showToast('Data harga pasar diperbarui');
    } else { el.textContent = 'Gagal'; }
  } catch { el.textContent = 'Offline'; }
  badge.classList.remove('opacity-60');
}
async function refreshHargaPasar() { await loadHargaPasar(true); }

// ─── LAPORAN ──────────────────────────────────────────────────────────────────
function exportPDF(range) {
  const a = document.createElement('a'); a.href = `/api/export/pdf?range=${range}`; a.click();
  showToast('Mengunduh laporan PDF…');
}
function downloadBackup() {
  const a = document.createElement('a'); a.href = '/api/backup/db'; a.click();
  showToast('Mengunduh backup database…');
}

function initFilterDate() {
  const today = new Date().toISOString().slice(0,10);
  const week = new Date(Date.now()-6*86400000).toISOString().slice(0,10);
  document.getElementById('filterDari').value = week;
  document.getElementById('filterSampai').value = today;
}

async function filterRiwayat(tipe) {
  const dari = document.getElementById('filterDari').value;
  const sampai = document.getElementById('filterSampai').value;
  if (!dari||!sampai) return showToast('Pilih rentang tanggal','error');
  if (dari>sampai) return showToast('"Dari" tidak boleh setelah "Sampai"','error');
  const rows = await api(`/api/${tipe==='penjualan'?'penjualan':'pembelian'}/filter?dari=${dari}&sampai=${sampai}`);
  const container = document.getElementById('filterResult');
  const thead = document.getElementById('filterThead');
  const tbody = document.getElementById('filterTbody');
  const summary = document.getElementById('filterSummary');
  container.classList.remove('hidden');
  const cols = tipe==='penjualan'
    ? ['Waktu','KG','Harga/KG','Total','Catatan']
    : ['Waktu','KG','Harga/KG','Total','Keterangan'];
  thead.innerHTML = cols.map((c,i)=>`<th class="${i>1&&i<4?'text-right':''}">${c}</th>`).join('');
  if (!rows?.length) {
    tbody.innerHTML=`<tr><td colspan="5" class="text-center py-8 text-slate-400 text-sm">Tidak ada data</td></tr>`;
    summary.textContent=''; return;
  }
  const colorClass = tipe==='penjualan' ? 'text-brand-600' : 'text-orange-600';
  tbody.innerHTML = rows.map(r=>`<tr>
    <td>${fmtDate(r.timestamp)}</td>
    <td class="text-right font-semibold text-slate-700">${r.kg} kg</td>
    <td class="text-right text-slate-500">${rupiah(r.harga_per_kg)}</td>
    <td class="text-right font-bold ${colorClass}">${rupiah(r.total_harga)}</td>
    <td class="text-slate-400">${r.keterangan||'—'}</td>
  </tr>`).join('');
  const totKg=rows.reduce((s,r)=>s+r.kg,0), totRp=rows.reduce((s,r)=>s+r.total_harga,0);
  summary.textContent=`${rows.length} transaksi · ${totKg.toFixed(2)} kg · ${rupiah(totRp)}`;
}
function resetFilter() { document.getElementById('filterResult').classList.add('hidden'); initFilterDate(); }

async function loadRiwayatHarga() {
  const rows = await api('/api/riwayat-harga');
  const tbody = document.getElementById('tabelRiwayatHarga');
  if (!tbody) return;
  if (!rows?.length) { tbody.innerHTML='<tr><td colspan="5" class="text-center py-8 text-slate-400 text-sm">Belum ada perubahan harga</td></tr>'; return; }
  tbody.innerHTML = rows.map(r => {
    const s = r.harga_baru-(r.harga_lama||0);
    const col = s>0?'text-green-600':s<0?'text-red-500':'text-slate-400';
    const arah = s>0?'▲':s<0?'▼':'─';
    return `<tr>
      <td>${fmtDate(r.timestamp)}</td>
      <td class="text-right text-slate-500">${r.harga_lama?rupiah(r.harga_lama):'—'}</td>
      <td class="text-center text-slate-300">→</td>
      <td class="text-right font-semibold text-slate-800">${rupiah(r.harga_baru)}</td>
      <td class="text-right font-semibold ${col}">${arah} ${r.harga_lama?rupiah(Math.abs(s)):'—'}</td>
    </tr>`;
  }).join('');
}

// ─── UTANG ────────────────────────────────────────────────────────────────────
let utangFilter = 'belum';
async function loadUtang(status=utangFilter) {
  utangFilter = status;
  ['belum','lunas','all'].forEach(s => {
    const btn = document.getElementById(`filterUtang${s.charAt(0).toUpperCase()+s.slice(1)}`);
    if (!btn) return;
    btn.className = s===status
      ? `text-xs px-3 py-1.5 rounded-lg font-semibold ${s==='belum'?'bg-red-500':'bg-green-600'} text-white transition`
      : 'text-xs px-3 py-1.5 rounded-lg font-semibold bg-slate-100 text-slate-600 hover:bg-slate-200 transition';
  });
  const param = status==='all' ? '' : `?status=${status}`;
  const [rows, semua] = await Promise.all([api(`/api/utang${param}`), api('/api/utang')]);
  const belum = semua?.filter(r=>r.status==='belum') || [];
  document.getElementById('utangTotalBelum').textContent = rupiah(belum.reduce((s,r)=>s+r.jumlah,0));
  document.getElementById('utangJumlahOrang').textContent = belum.length + ' orang';
  const badge = document.getElementById('badgeUtang');
  if (belum.length>0) { badge.textContent=belum.length>9?'9+':belum.length; badge.classList.remove('hidden'); }
  else { badge.classList.add('hidden'); }
  const tbody = document.getElementById('tabelUtang');
  if (!rows?.length) { tbody.innerHTML='<tr><td colspan="6" class="text-center py-10 text-slate-400 text-sm">Tidak ada data</td></tr>'; return; }
  tbody.innerHTML = rows.map(r=>`<tr>
    <td class="text-slate-500">${fmtDate(r.timestamp)}</td>
    <td class="font-semibold text-slate-800">${r.nama}</td>
    <td class="text-right font-bold text-red-500">${rupiah(r.jumlah)}</td>
    <td class="text-slate-400">${r.keterangan||'—'}</td>
    <td class="text-center"><span class="badge ${r.status==='lunas'?'bg-green-100 text-green-700':'bg-red-100 text-red-700'}">${r.status==='lunas'?'✓ Lunas':'Belum'}</span></td>
    <td class="text-right">
      <div class="flex gap-1 justify-end">
        ${r.status==='belum'?`<button onclick="lunaskanUtang(${r.id})" class="text-xs text-green-600 hover:text-green-800 font-semibold">Lunas</button>`:''}
        <button onclick="editUtang(${r.id},'${r.nama.replace(/'/g,"&#39;")}',${r.jumlah},'${(r.keterangan||'').replace(/'/g,"&#39;")}')" class="text-xs text-blue-500 hover:text-blue-700 font-medium">Edit</button>
        <button onclick="hapusUtang(${r.id})" class="text-xs text-red-400 hover:text-red-600">Hapus</button>
      </div>
    </td>
  </tr>`).join('');
}

async function tambahUtang() {
  const nama=document.getElementById('utangNama').value.trim();
  const jumlah=parseAngka(document.getElementById('utangJumlah').value);
  const ket=document.getElementById('utangKet').value;
  if (!nama) return showToast('Nama pelanggan wajib diisi','error');
  if (!jumlah||jumlah<=0) return showToast('Jumlah tidak valid','error');
  const res = await api('/api/utang',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({nama,jumlah,keterangan:ket})});
  if (res?.success) { showToast(`Utang ${nama} (${rupiah(jumlah)}) dicatat`); document.getElementById('utangNama').value=''; document.getElementById('utangJumlah').value=''; document.getElementById('utangKet').value=''; loadUtang(utangFilter); }
  else showToast(res?.error||'Gagal','error');
}
async function lunaskanUtang(id) {
  if (!confirm('Tandai sebagai LUNAS?')) return;
  const res = await api(`/api/utang/${id}/lunas`,{method:'PUT'});
  if (res?.success) { showToast('Utang ditandai lunas ✓'); loadUtang(utangFilter); }
}
function editUtang(id,nama,jumlah,ket) {
  bukaModal('Edit Utang',`
    <div><label class="lbl">Nama</label><input id="eUNama" type="text" value="${nama}" class="inp"/></div>
    <div><label class="lbl">Jumlah (Rp)</label><input id="eUJumlah" type="number" value="${jumlah}" class="inp"/></div>
    <div><label class="lbl">Keterangan</label><input id="eUKet" type="text" value="${ket}" class="inp"/></div>
  `, async()=>{
    const res=await api(`/api/utang/${id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({nama:document.getElementById('eUNama').value.trim(),jumlah:parseAngka(document.getElementById('eUJumlah').value),keterangan:document.getElementById('eUKet').value})});
    if (res?.success){showToast('Utang diupdate');tutupModal();loadUtang(utangFilter);}else showToast(res?.error||'Gagal','error');
  });
}
async function hapusUtang(id) {
  if (!confirm('Hapus data utang ini?')) return;
  await api(`/api/utang/${id}`,{method:'DELETE'});
  showToast('Utang dihapus'); loadUtang(utangFilter);
}

// ─── GRAFIK ───────────────────────────────────────────────────────────────────
let grafikChart = null, grafikData = [], grafikMode = 'pendapatan';
async function loadGrafik() {
  grafikData = await api('/api/grafik/7hari');
  if (grafikData) renderGrafik();
}
function switchGrafik(mode) {
  grafikMode = mode;
  document.getElementById('btnGrafikPendapatan').className = mode==='pendapatan'
    ? 'text-xs px-3 py-1.5 rounded-lg font-semibold bg-brand-500 text-white transition'
    : 'text-xs px-3 py-1.5 rounded-lg font-semibold bg-slate-100 text-slate-600 hover:bg-slate-200 transition';
  document.getElementById('btnGrafikKg').className = mode==='kg'
    ? 'text-xs px-3 py-1.5 rounded-lg font-semibold bg-violet-500 text-white transition'
    : 'text-xs px-3 py-1.5 rounded-lg font-semibold bg-slate-100 text-slate-600 hover:bg-slate-200 transition';
  renderGrafik();
}
function renderGrafik() {
  if (!grafikData?.length) return;
  const labels = grafikData.map(d => new Date(d.tanggal+'T00:00:00').toLocaleDateString('id-ID',{weekday:'short',day:'numeric',month:'short'}));
  const values = grafikMode==='pendapatan' ? grafikData.map(d=>d.total_pendapatan) : grafikData.map(d=>d.total_kg);
  const color = grafikMode==='pendapatan' ? '#F39C12' : '#7C3AED';
  const bg = grafikMode==='pendapatan' ? 'rgba(243,156,18,.08)' : 'rgba(124,58,237,.08)';
  if (grafikChart) grafikChart.destroy();
  const tickColor = isDark ? '#94a3b8' : '#64748b';
  const gridColor = isDark ? '#334155' : '#f1f5f9';
  grafikChart = new Chart(document.getElementById('grafikPenjualan').getContext('2d'), {
    type:'line', data:{ labels, datasets:[{
      data:values, borderColor:color, backgroundColor:bg, borderWidth:2,
      pointBackgroundColor:color, pointRadius:3, pointHoverRadius:5, fill:true, tension:.4
    }]},
    options:{
      responsive:true, maintainAspectRatio:false,
      plugins:{ legend:{display:false}, tooltip:{callbacks:{label:ctx=>grafikMode==='pendapatan'?'Rp '+Number(ctx.parsed.y).toLocaleString('id-ID'):ctx.parsed.y.toFixed(2)+' kg'}} },
      scales:{
        x:{grid:{display:false},ticks:{color:tickColor,font:{size:10}}},
        y:{grid:{color:gridColor},ticks:{color:tickColor,font:{size:10},callback:v=>grafikMode==='pendapatan'?(v>=1e6?(v/1e6).toFixed(1)+'jt':v>=1000?(v/1000).toFixed(0)+'rb':v):v+' kg'}}
      }
    }
  });
}

// ─── KALENDER ─────────────────────────────────────────────────────────────────
let kalenderTahun = new Date().getFullYear();
let kalenderBulan = new Date().getMonth()+1;
let kalenderDataCache = {};

async function loadKalender() {
  const key = `${kalenderTahun}-${kalenderBulan}`;
  if (!kalenderDataCache[key]) {
    const data = await api(`/api/kalender?tahun=${kalenderTahun}&bulan=${kalenderBulan}`);
    kalenderDataCache[key] = data || [];
  }
  renderKalender(kalenderDataCache[key]);
}
function renderKalender(data) {
  const map = {}; data.forEach(d => map[d.tanggal] = d);
  document.getElementById('kalenderJudul').textContent =
    new Date(kalenderTahun, kalenderBulan-1, 1).toLocaleDateString('id-ID',{month:'long',year:'numeric'});
  const firstDay = new Date(kalenderTahun, kalenderBulan-1, 1).getDay();
  const days = new Date(kalenderTahun, kalenderBulan, 0).getDate();
  const today = new Date().toISOString().slice(0,10);
  let html = '<div class="hidden"></div>'.repeat(firstDay);
  for (let d=1; d<=days; d++) {
    const tgl = `${kalenderTahun}-${String(kalenderBulan).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    const info = map[tgl];
    const isToday = tgl===today;
    html += `<div class="cal-cell ${isToday?'active-day':''} ${info?'has-tx':''}"
      onclick="kalenderKlik('${tgl}',${JSON.stringify(info||null).replace(/"/g,'&quot;')})">
      <span class="text-xs font-bold ${isToday?'text-brand-600':'text-slate-700'} leading-none">${d}</span>
      ${info?`<span class="text-brand-600 font-bold leading-none mt-auto block" style="font-size:8px">${rupiah(info.total_pendapatan).replace('Rp ','')}</span>
              <span class="text-slate-400 leading-none block" style="font-size:7px">${info.total_kg.toFixed(1)}kg</span>`:''}
    </div>`;
  }
  document.getElementById('kalenderGrid').innerHTML = html;
  document.getElementById('kalenderDetail').classList.add('hidden');
}
function kalenderKlik(tgl, info) {
  const d = new Date(tgl+'T00:00:00');
  document.getElementById('kalenderDetailJudul').textContent =
    d.toLocaleDateString('id-ID',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
  document.getElementById('kalenderDetailIsi').innerHTML = !info
    ? '<p class="text-sm text-slate-400 col-span-4">Tidak ada transaksi hari ini.</p>'
    : `<div class="bg-white rounded-xl p-3 border border-slate-100"><p class="text-xs text-slate-500">Transaksi</p><p class="text-lg font-bold text-slate-800">${info.jumlah_transaksi}</p></div>
       <div class="bg-white rounded-xl p-3 border border-slate-100"><p class="text-xs text-slate-500">Total KG</p><p class="text-lg font-bold text-slate-800">${Number(info.total_kg).toFixed(2)} kg</p></div>
       <div class="bg-white rounded-xl p-3 border border-slate-100"><p class="text-xs text-slate-500">Pendapatan</p><p class="text-lg font-bold text-brand-600">${rupiah(info.total_pendapatan)}</p></div>
       <div class="bg-white rounded-xl p-3 border border-slate-100"><p class="text-xs text-slate-500">Rata-rata/tx</p><p class="text-lg font-bold text-slate-800">${rupiah(info.total_pendapatan/info.jumlah_transaksi)}</p></div>`;
  document.getElementById('kalenderDetail').classList.remove('hidden');
}
function kalenderPrev() { kalenderBulan--; if(kalenderBulan<1){kalenderBulan=12;kalenderTahun--;} loadKalender(); }
function kalenderNext() { kalenderBulan++; if(kalenderBulan>12){kalenderBulan=1;kalenderTahun++;} loadKalender(); }

// ─── START ────────────────────────────────────────────────────────────────────
checkAuth();
