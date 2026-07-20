require('dotenv').config();
const express = require('express');
const Database = require('better-sqlite3');
const PDFDocument = require('pdfkit');
const https = require('https');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// ─── DATABASE SETUP ──────────────────────────────────────────────────────────
const db = new Database(path.join(__dirname, 'telur.db'));

// Aktifkan WAL mode untuk performa lebih baik
db.pragma('journal_mode = WAL');

// Inisialisasi tabel
db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    key   TEXT UNIQUE NOT NULL,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS pembelian_supplier (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kg          REAL NOT NULL,
    harga_per_kg REAL NOT NULL,
    total_harga  REAL NOT NULL,
    keterangan  TEXT DEFAULT '',
    timestamp   DATETIME DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS penjualan_pelanggan (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kg          REAL NOT NULL,
    harga_per_kg REAL NOT NULL,
    total_harga  REAL NOT NULL,
    keterangan  TEXT DEFAULT '',
    timestamp   DATETIME DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS pengeluaran_non_ops (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    jumlah      REAL NOT NULL,
    keterangan  TEXT DEFAULT '',
    timestamp   DATETIME DEFAULT (datetime('now','localtime'))
  );
`);

// Seed harga default jika belum ada
const hargaDefault = db.prepare("SELECT value FROM settings WHERE key = 'harga_telur_per_kg'").get();
if (!hargaDefault) {
  db.prepare("INSERT INTO settings (key, value) VALUES ('harga_telur_per_kg', '30000')").run();
}

// Migrasi: tambah kolom keterangan ke penjualan_pelanggan jika belum ada
try {
  db.exec("ALTER TABLE penjualan_pelanggan ADD COLUMN keterangan TEXT DEFAULT ''");
} catch (e) { /* kolom sudah ada, skip */ }

// Migrasi: buat tabel riwayat_harga jika belum ada
db.exec(`
  CREATE TABLE IF NOT EXISTS riwayat_harga (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    harga_lama  REAL,
    harga_baru  REAL NOT NULL,
    timestamp   DATETIME DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS utang_pelanggan (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    nama        TEXT NOT NULL,
    jumlah      REAL NOT NULL DEFAULT 0,
    keterangan  TEXT DEFAULT '',
    status      TEXT DEFAULT 'belum',
    timestamp   DATETIME DEFAULT (datetime('now','localtime')),
    lunas_at    DATETIME
  );
`);

// ─── MIDDLEWARE ───────────────────────────────────────────────────────────────
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Auth middleware (hanya aktif jika APP_PASSWORD di-set dan bukan development)
app.use((req, res, next) => {
  const password = process.env.APP_PASSWORD;
  const isDev = process.env.NODE_ENV === 'development' || !password;
  if (isDev || req.path === '/api/auth') return next();

  const token = req.headers['x-auth-token'];
  if (token !== password) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
});

// ─── HARGA PASAR CACHE ────────────────────────────────────────────────────────
// Cache reset setiap hari (atau manual trigger)
let hargaPasarCache = { harga: null, tanggal: null, fetchedAt: null };

function fetchHtml(url) {
  return new Promise((resolve, reject) => {
    const options = {
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'id-ID,id;q=0.9',
      }
    };
    https.get(url, options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
}

async function scrapeHargaJakarta() {
  try {
    const html = await fetchHtml('https://www.kandangternakindonesia.com/harga-telur/');

    // Struktur HTML:
    // <div class="dynamic-content-for-elementor-acf">Jakarta</div>
    // ... beberapa div wrapper ...
    // <p class="elementor-heading-title ...">Rp 21.300/Kg</p>
    // Cari "Jakarta" lalu ambil harga di <p class="elementor-heading-title"> berikutnya
    const idx = html.toLowerCase().indexOf('jakarta</div>');
    if (idx === -1) return null;

    const snippet = html.slice(idx, idx + 800);
    const hargaMatch = snippet.match(/elementor-heading-title[^>]*>Rp\s*([\d.,]+)\/Kg/i);
    if (!hargaMatch) return null;

    // Ambil tanggal update dari halaman
    const tglMatch = html.match(/Update[:\s]+([^\n<"]{8,40})/i);
    const tanggal = tglMatch ? tglMatch[1].trim().replace(/\s+/g, ' ') : 'Tidak diketahui';

    // Parse harga: "21.300" → 21300
    const hargaStr = hargaMatch[1].replace(/\./g, '').replace(',', '.');
    const harga = parseFloat(hargaStr);

    return { harga, tanggal };
  } catch (e) {
    console.error('Scraping gagal:', e.message);
    return null;
  }
}

function isCacheValid() {
  if (!hargaPasarCache.fetchedAt) return false;
  const now = new Date();
  const fetched = new Date(hargaPasarCache.fetchedAt);
  // Cache valid jika masih di hari yang sama
  return now.toDateString() === fetched.toDateString();
}

// ─── API AUTH ─────────────────────────────────────────────────────────────────
app.post('/api/auth', (req, res) => {
  const { password } = req.body;
  const appPassword = process.env.APP_PASSWORD;
  const isDev = process.env.NODE_ENV === 'development' || !appPassword;

  if (isDev || password === appPassword) {
    res.json({ success: true, token: appPassword || 'dev', isDev });
  } else {
    res.status(401).json({ success: false, error: 'Password salah' });
  }
});

app.get('/api/auth/status', (req, res) => {
  const appPassword = process.env.APP_PASSWORD;
  const isDev = process.env.NODE_ENV === 'development' || !appPassword;
  res.json({ requireAuth: !isDev });
});

// ─── API SETTINGS ─────────────────────────────────────────────────────────────
app.get('/api/settings', (req, res) => {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const settings = {};
  rows.forEach(r => settings[r.key] = r.value);
  res.json(settings);
});

app.post('/api/settings/harga', (req, res) => {
  const { harga } = req.body;
  if (!harga || isNaN(harga) || Number(harga) <= 0) {
    return res.status(400).json({ error: 'Harga tidak valid' });
  }
  // Ambil harga lama untuk riwayat
  const hargaLamaRow = db.prepare("SELECT value FROM settings WHERE key = 'harga_telur_per_kg'").get();
  const hargaLama = hargaLamaRow ? Number(hargaLamaRow.value) : null;

  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('harga_telur_per_kg', ?)").run(String(harga));
  // Catat ke riwayat
  db.prepare("INSERT INTO riwayat_harga (harga_lama, harga_baru) VALUES (?, ?)").run(hargaLama, Number(harga));

  res.json({ success: true, harga: Number(harga) });
});

// ─── API DASHBOARD STATS ──────────────────────────────────────────────────────
app.get('/api/dashboard', (req, res) => {
  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD

  // Penjualan hari ini
  const penjualanHariIni = db.prepare(`
    SELECT 
      COUNT(*) as jumlah_transaksi,
      COALESCE(SUM(kg), 0) as total_kg,
      COALESCE(SUM(total_harga), 0) as total_pendapatan
    FROM penjualan_pelanggan
    WHERE date(timestamp) = ?
  `).get(today);

  // Rata-rata harian (semua hari yang ada transaksi)
  const rataHarian = db.prepare(`
    SELECT 
      AVG(daily_total) as rata_pendapatan_harian
    FROM (
      SELECT date(timestamp) as tgl, SUM(total_harga) as daily_total
      FROM penjualan_pelanggan
      GROUP BY date(timestamp)
    )
  `).get();

  // Kas utama kumulatif
  const totalPenjualan = db.prepare('SELECT COALESCE(SUM(total_harga), 0) as total FROM penjualan_pelanggan').get();
  const totalPembelian = db.prepare('SELECT COALESCE(SUM(total_harga), 0) as total FROM pembelian_supplier').get();
  const totalPengeluaran = db.prepare('SELECT COALESCE(SUM(jumlah), 0) as total FROM pengeluaran_non_ops').get();

  const kasUtama = totalPenjualan.total - totalPembelian.total - totalPengeluaran.total;

  // Stok tersedia
  const totalBeliKg = db.prepare('SELECT COALESCE(SUM(kg), 0) as total FROM pembelian_supplier').get();
  const totalJualKg = db.prepare('SELECT COALESCE(SUM(kg), 0) as total FROM penjualan_pelanggan').get();
  const stokTersedia = totalBeliKg.total - totalJualKg.total;

  // Harga saat ini
  const hargaRow = db.prepare("SELECT value FROM settings WHERE key = 'harga_telur_per_kg'").get();

  res.json({
    hari_ini: {
      jumlah_transaksi: penjualanHariIni.jumlah_transaksi,
      total_kg: penjualanHariIni.total_kg,
      total_pendapatan: penjualanHariIni.total_pendapatan,
      rata_per_transaksi: penjualanHariIni.jumlah_transaksi > 0
        ? penjualanHariIni.total_pendapatan / penjualanHariIni.jumlah_transaksi
        : 0,
      rata_kg_per_transaksi: penjualanHariIni.jumlah_transaksi > 0
        ? penjualanHariIni.total_kg / penjualanHariIni.jumlah_transaksi
        : 0,
    },
    rata_pendapatan_harian: rataHarian.rata_pendapatan_harian || 0,
    kas_utama: kasUtama,
    stok_tersedia: stokTersedia,
    harga_telur_per_kg: Number(hargaRow?.value || 30000),
  });
});

// ─── API RIWAYAT HARGA ────────────────────────────────────────────────────────
app.get('/api/riwayat-harga', (req, res) => {
  const rows = db.prepare('SELECT * FROM riwayat_harga ORDER BY timestamp DESC LIMIT 20').all();
  res.json(rows);
});

// ─── API HARGA PASAR REFERENSI ────────────────────────────────────────────────
app.get('/api/harga-pasar', async (req, res) => {
  const force = req.query.force === '1';

  // Kembalikan cache kalau masih valid hari ini (kecuali force refresh)
  if (!force && isCacheValid() && hargaPasarCache.harga) {
    return res.json({
      success: true,
      harga: hargaPasarCache.harga,
      tanggal: hargaPasarCache.tanggal,
      fetchedAt: hargaPasarCache.fetchedAt,
      cached: true
    });
  }

  const result = await scrapeHargaJakarta();
  if (!result) {
    // Kalau scraping gagal, kembalikan cache lama kalau ada
    if (hargaPasarCache.harga) {
      return res.json({
        success: true,
        harga: hargaPasarCache.harga,
        tanggal: hargaPasarCache.tanggal,
        fetchedAt: hargaPasarCache.fetchedAt,
        cached: true,
        warning: 'Gagal fetch terbaru, menampilkan data terakhir'
      });
    }
    return res.status(503).json({ success: false, error: 'Gagal mengambil data harga pasar' });
  }

  // Update cache
  hargaPasarCache = { harga: result.harga, tanggal: result.tanggal, fetchedAt: new Date().toISOString() };

  res.json({
    success: true,
    harga: result.harga,
    tanggal: result.tanggal,
    fetchedAt: hargaPasarCache.fetchedAt,
    cached: false
  });
});

// ─── API STOK ─────────────────────────────────────────────────────────────────
app.get('/api/stok', (req, res) => {
  const totalBeli = db.prepare('SELECT COALESCE(SUM(kg), 0) as total FROM pembelian_supplier').get();
  const totalJual = db.prepare('SELECT COALESCE(SUM(kg), 0) as total FROM penjualan_pelanggan').get();
  const stok = totalBeli.total - totalJual.total;
  res.json({ stok_tersedia: stok, total_beli: totalBeli.total, total_jual: totalJual.total });
});

// ─── API PENJUALAN PELANGGAN ──────────────────────────────────────────────────
app.get('/api/penjualan', (req, res) => {
  const { range } = req.query; // today | week | month | all
  let where = '';
  if (range === 'today') where = "WHERE date(timestamp) = date('now','localtime')";
  else if (range === 'week') where = "WHERE timestamp >= date('now','localtime','-6 days')";
  else if (range === 'month') where = "WHERE timestamp >= date('now','localtime','start of month')";

  const rows = db.prepare(`
    SELECT * FROM penjualan_pelanggan ${where} ORDER BY timestamp DESC LIMIT 200
  `).all();
  res.json(rows);
});

app.post('/api/penjualan', (req, res) => {
  const { kg } = req.body;
  if (!kg || isNaN(kg) || Number(kg) <= 0) {
    return res.status(400).json({ error: 'KG tidak valid' });
  }

  // Cek stok tersedia
  const totalBeli = db.prepare('SELECT COALESCE(SUM(kg), 0) as total FROM pembelian_supplier').get();
  const totalJual = db.prepare('SELECT COALESCE(SUM(kg), 0) as total FROM penjualan_pelanggan').get();
  const stokTersedia = totalBeli.total - totalJual.total;

  if (Number(kg) > stokTersedia) {
    return res.status(400).json({
      error: `Stok tidak cukup! Stok tersisa: ${stokTersedia.toFixed(2)} kg, kamu mau jual: ${Number(kg)} kg`
    });
  }

  const hargaRow = db.prepare("SELECT value FROM settings WHERE key = 'harga_telur_per_kg'").get();
  const harga_per_kg = Number(hargaRow?.value || 30000);
  const total_harga = Number(kg) * harga_per_kg;

  const result = db.prepare(`
    INSERT INTO penjualan_pelanggan (kg, harga_per_kg, total_harga) VALUES (?, ?, ?)
  `).run(Number(kg), harga_per_kg, total_harga);

  res.json({ success: true, id: result.lastInsertRowid, kg: Number(kg), harga_per_kg, total_harga, stok_sisa: stokTersedia - Number(kg) });
});

app.delete('/api/penjualan/:id', (req, res) => {
  db.prepare('DELETE FROM penjualan_pelanggan WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

app.put('/api/penjualan/:id', (req, res) => {
  const { kg, keterangan } = req.body;
  if (!kg || isNaN(kg) || Number(kg) <= 0) {
    return res.status(400).json({ error: 'KG tidak valid' });
  }
  const row = db.prepare('SELECT * FROM penjualan_pelanggan WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Data tidak ditemukan' });

  // Cek stok: stok tersedia + kg lama (dikembalikan) - kg baru
  const totalBeli = db.prepare('SELECT COALESCE(SUM(kg), 0) as total FROM pembelian_supplier').get();
  const totalJual = db.prepare('SELECT COALESCE(SUM(kg), 0) as total FROM penjualan_pelanggan').get();
  const stokTersedia = totalBeli.total - totalJual.total + row.kg; // kembalikan kg lama dulu

  if (Number(kg) > stokTersedia) {
    return res.status(400).json({
      error: `Stok tidak cukup! Stok tersisa: ${stokTersedia.toFixed(2)} kg`
    });
  }

  const total_harga = Number(kg) * row.harga_per_kg;
  db.prepare(`
    UPDATE penjualan_pelanggan SET kg = ?, total_harga = ?, keterangan = ? WHERE id = ?
  `).run(Number(kg), total_harga, keterangan || '', req.params.id);

  res.json({ success: true, kg: Number(kg), harga_per_kg: row.harga_per_kg, total_harga });
});

// ─── API PEMBELIAN SUPPLIER ───────────────────────────────────────────────────
app.get('/api/pembelian', (req, res) => {
  const rows = db.prepare(`
    SELECT * FROM pembelian_supplier ORDER BY timestamp DESC LIMIT 50
  `).all();
  res.json(rows);
});

app.post('/api/pembelian', (req, res) => {
  const { kg, harga_per_kg, keterangan } = req.body;
  if (!kg || isNaN(kg) || !harga_per_kg || isNaN(harga_per_kg)) {
    return res.status(400).json({ error: 'Data tidak valid' });
  }
  const total_harga = Number(kg) * Number(harga_per_kg);
  const result = db.prepare(`
    INSERT INTO pembelian_supplier (kg, harga_per_kg, total_harga, keterangan) VALUES (?, ?, ?, ?)
  `).run(Number(kg), Number(harga_per_kg), total_harga, keterangan || '');

  res.json({ success: true, id: result.lastInsertRowid, total_harga });
});

app.delete('/api/pembelian/:id', (req, res) => {
  db.prepare('DELETE FROM pembelian_supplier WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

app.put('/api/pembelian/:id', (req, res) => {
  const { kg, harga_per_kg, keterangan } = req.body;
  if (!kg || isNaN(kg) || !harga_per_kg || isNaN(harga_per_kg)) {
    return res.status(400).json({ error: 'Data tidak valid' });
  }
  const total_harga = Number(kg) * Number(harga_per_kg);
  const result = db.prepare(`
    UPDATE pembelian_supplier SET kg = ?, harga_per_kg = ?, total_harga = ?, keterangan = ? WHERE id = ?
  `).run(Number(kg), Number(harga_per_kg), total_harga, keterangan || '', req.params.id);
  if (result.changes === 0) return res.status(404).json({ error: 'Data tidak ditemukan' });
  res.json({ success: true, total_harga });
});

// ─── API PENGELUARAN NON-OPS ──────────────────────────────────────────────────
app.get('/api/pengeluaran', (req, res) => {
  const rows = db.prepare(`
    SELECT * FROM pengeluaran_non_ops ORDER BY timestamp DESC LIMIT 50
  `).all();
  res.json(rows);
});

app.post('/api/pengeluaran', (req, res) => {
  const { jumlah, keterangan } = req.body;
  if (!jumlah || isNaN(jumlah) || Number(jumlah) <= 0) {
    return res.status(400).json({ error: 'Jumlah tidak valid' });
  }
  const result = db.prepare(`
    INSERT INTO pengeluaran_non_ops (jumlah, keterangan) VALUES (?, ?)
  `).run(Number(jumlah), keterangan || '');

  res.json({ success: true, id: result.lastInsertRowid });
});

app.delete('/api/pengeluaran/:id', (req, res) => {
  db.prepare('DELETE FROM pengeluaran_non_ops WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

app.put('/api/pengeluaran/:id', (req, res) => {
  const { jumlah, keterangan } = req.body;
  if (!jumlah || isNaN(jumlah) || Number(jumlah) <= 0) {
    return res.status(400).json({ error: 'Jumlah tidak valid' });
  }
  const result = db.prepare(`
    UPDATE pengeluaran_non_ops SET jumlah = ?, keterangan = ? WHERE id = ?
  `).run(Number(jumlah), keterangan || '', req.params.id);
  if (result.changes === 0) return res.status(404).json({ error: 'Data tidak ditemukan' });
  res.json({ success: true });
});

// ─── API EKSPOR PDF ───────────────────────────────────────────────────────────
app.get('/api/export/pdf', (req, res) => {
  const { range } = req.query;

  let label = 'Semua Waktu';
  let whereJual = '';
  if (range === 'today') {
    whereJual = "WHERE date(timestamp) = date('now','localtime')";
    label = 'Hari Ini';
  } else if (range === 'week') {
    whereJual = "WHERE timestamp >= date('now','localtime','-6 days')";
    label = 'Minggu Ini';
  } else if (range === 'month') {
    whereJual = "WHERE timestamp >= date('now','localtime','start of month')";
    label = 'Bulan Ini';
  }

  const penjualan   = db.prepare(`SELECT * FROM penjualan_pelanggan ${whereJual} ORDER BY timestamp DESC`).all();
  const pembelian   = db.prepare(`SELECT * FROM pembelian_supplier ORDER BY timestamp DESC LIMIT 50`).all();
  const pengeluaran = db.prepare(`SELECT * FROM pengeluaran_non_ops ORDER BY timestamp DESC LIMIT 50`).all();

  // Ringkasan keuangan
  const totalJualRp  = penjualan.reduce((s, r) => s + r.total_harga, 0);
  const totalJualKg  = penjualan.reduce((s, r) => s + r.kg, 0);
  const totalBeliRp  = pembelian.reduce((s, r) => s + r.total_harga, 0);
  const totalKeluarRp = pengeluaran.reduce((s, r) => s + r.jumlah, 0);
  const kasUtama     = totalJualRp - totalBeliRp - totalKeluarRp;

  const tanggal  = new Date().toLocaleDateString('id-ID', { day:'2-digit', month:'long', year:'numeric' });
  const filename = `Laporan_TelurJalu_${label.replace(/ /g,'_')}_${new Date().toISOString().slice(0,10)}.pdf`;

  // ── helpers ──
  const rp = (n) => 'Rp ' + Number(n||0).toLocaleString('id-ID');
  const fmtDate = (ts) => {
    if (!ts) return '-';
    const d = new Date(ts);
    return d.toLocaleDateString('id-ID',{day:'2-digit',month:'short',year:'numeric'})
      + ' ' + d.toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit'});
  };

  const doc = new PDFDocument({ margin: 45, size: 'A4' });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  doc.pipe(res);

  // ── WARNA TEMA ──
  const ORANGE = '#E67E22';
  const DARK   = '#1F2937';
  const GRAY   = '#6B7280';
  const LGRAY  = '#F3F4F6';
  const WHITE  = '#FFFFFF';
  const RED    = '#DC2626';
  const GREEN  = '#16A34A';

  const W = doc.page.width - 90; // lebar konten

  // ─── HEADER ───────────────────────────────────────────────────────────────
  doc.rect(45, 40, W, 60).fill(ORANGE);
  doc.fillColor(WHITE).fontSize(20).font('Helvetica-Bold')
     .text('TelurJalu', 60, 52);
  doc.fontSize(9).font('Helvetica')
     .text('Laporan Pencatatan Toko Telur', 60, 76);
  doc.fontSize(9)
     .text(`Periode: ${label}  |  Dicetak: ${tanggal}`, W - 100, 68, { align: 'right', width: 200 });

  let y = 118;

  // ─── RINGKASAN KAS ────────────────────────────────────────────────────────
  const boxW = (W - 10) / 3;
  const boxes = [
    { label: 'Total Penjualan', val: rp(totalJualRp), color: GREEN },
    { label: 'Total Pembelian Supplier', val: rp(totalBeliRp), color: RED },
    { label: 'Kas Utama (Saldo)', val: rp(kasUtama), color: kasUtama >= 0 ? GREEN : RED },
  ];
  boxes.forEach((b, i) => {
    const bx = 45 + i * (boxW + 5);
    doc.rect(bx, y, boxW, 52).fill(LGRAY);
    doc.rect(bx, y, 4, 52).fill(b.color);
    doc.fillColor(GRAY).fontSize(7.5).font('Helvetica').text(b.label, bx + 10, y + 10, { width: boxW - 14 });
    doc.fillColor(b.color).fontSize(12).font('Helvetica-Bold').text(b.val, bx + 10, y + 24, { width: boxW - 14 });
  });
  y += 68;

  // ─── FUNGSI TABEL ─────────────────────────────────────────────────────────
  const drawTable = (title, color, headers, colWidths, rows, emptyMsg) => {
    // Pastikan ada ruang, kalau tidak tambah halaman baru
    if (y > doc.page.height - 150) { doc.addPage(); y = 45; }

    // Judul seksi
    doc.rect(45, y, W, 22).fill(color);
    doc.fillColor(WHITE).fontSize(9).font('Helvetica-Bold')
       .text(title, 55, y + 7);
    y += 22;

    // Header kolom
    doc.rect(45, y, W, 18).fill('#374151');
    let hx = 45;
    headers.forEach((h, i) => {
      doc.fillColor(WHITE).fontSize(7.5).font('Helvetica-Bold')
         .text(h, hx + 4, y + 5, { width: colWidths[i] - 6, align: i > 1 ? 'right' : 'left' });
      hx += colWidths[i];
    });
    y += 18;

    if (!rows.length) {
      doc.rect(45, y, W, 20).fill(LGRAY);
      doc.fillColor(GRAY).fontSize(8).font('Helvetica')
         .text(emptyMsg, 55, y + 6);
      y += 20;
      return;
    }

    rows.forEach((row, idx) => {
      const rowH = 18;
      if (y + rowH > doc.page.height - 50) { doc.addPage(); y = 45; }

      doc.rect(45, y, W, rowH).fill(idx % 2 === 0 ? WHITE : LGRAY);
      // border bawah tipis
      doc.moveTo(45, y + rowH).lineTo(45 + W, y + rowH).strokeColor('#E5E7EB').lineWidth(0.5).stroke();

      let cx = 45;
      row.forEach((cell, i) => {
        const isNum = i > 1;
        doc.fillColor(DARK).fontSize(7.5).font('Helvetica')
           .text(String(cell), cx + 4, y + 5, { width: colWidths[i] - 6, align: isNum ? 'right' : 'left' });
        cx += colWidths[i];
      });
      y += rowH;
    });
    y += 12;
  };

  // ─── TABEL 1: PENJUALAN PELANGGAN ─────────────────────────────────────────
  const colJual = [28, 120, 52, 90, 100, W - 28 - 120 - 52 - 90 - 100];
  drawTable(
    `Penjualan Pelanggan  (${penjualan.length} transaksi  |  Total KG: ${totalJualKg.toFixed(2)}  |  Total: ${rp(totalJualRp)})`,
    ORANGE,
    ['No', 'Tanggal & Waktu', 'KG', 'Harga/KG', 'Total Harga', 'Note'],
    colJual,
    penjualan.map((r, i) => [i+1, fmtDate(r.timestamp), r.kg, rp(r.harga_per_kg), rp(r.total_harga), '']),
    'Belum ada data penjualan'
  );

  // ─── TABEL 2: PEMBELIAN SUPPLIER ──────────────────────────────────────────
  const colBeli = [28, 120, 52, 90, 100, W - 28 - 120 - 52 - 90 - 100];
  drawTable(
    `Pembelian Supplier  (Total: ${rp(totalBeliRp)})`,
    '#D97706',
    ['No', 'Tanggal & Waktu', 'KG', 'Harga/KG', 'Total Harga', 'Keterangan'],
    colBeli,
    pembelian.map((r, i) => [i+1, fmtDate(r.timestamp), r.kg, rp(r.harga_per_kg), rp(r.total_harga), r.keterangan||'']),
    'Belum ada data pembelian'
  );

  // ─── TABEL 3: PENGELUARAN NON-OPS ─────────────────────────────────────────
  const colKeluar = [28, 140, 130, W - 28 - 140 - 130];
  drawTable(
    `Pengeluaran Non-Operasional  (Total: ${rp(totalKeluarRp)})`,
    '#B91C1C',
    ['No', 'Tanggal & Waktu', 'Jumlah', 'Keterangan'],
    colKeluar,
    pengeluaran.map((r, i) => [i+1, fmtDate(r.timestamp), rp(r.jumlah), r.keterangan||'']),
    'Belum ada pengeluaran'
  );

  // ─── FOOTER ───────────────────────────────────────────────────────────────
  const pages = doc.bufferedPageRange ? doc.bufferedPageRange() : null;
  doc.fontSize(7).fillColor(GRAY).font('Helvetica')
     .text(`Digenerate otomatis oleh TelurJalu  •  ${new Date().toLocaleString('id-ID')}`,
       45, doc.page.height - 35, { width: W, align: 'center' });

  doc.end();
});

// ─── PHASE 3: KALENDER RINGKASAN ─────────────────────────────────────────────
app.get('/api/kalender', (req, res) => {
  const { tahun, bulan } = req.query;
  if (!tahun || !bulan) return res.status(400).json({ error: 'tahun dan bulan wajib' });

  const rows = db.prepare(`
    SELECT
      date(timestamp) as tanggal,
      COUNT(*) as jumlah_transaksi,
      COALESCE(SUM(kg), 0) as total_kg,
      COALESCE(SUM(total_harga), 0) as total_pendapatan
    FROM penjualan_pelanggan
    WHERE strftime('%Y', timestamp) = ? AND strftime('%m', timestamp) = ?
    GROUP BY date(timestamp)
  `).all(String(tahun), String(bulan).padStart(2, '0'));

  res.json(rows);
});

// ─── PHASE 2: GRAFIK 7 HARI ──────────────────────────────────────────────────
app.get('/api/grafik/7hari', (req, res) => {
  const rows = db.prepare(`
    SELECT
      date(timestamp) as tanggal,
      COUNT(*)        as jumlah_transaksi,
      COALESCE(SUM(kg), 0)          as total_kg,
      COALESCE(SUM(total_harga), 0) as total_pendapatan
    FROM penjualan_pelanggan
    WHERE date(timestamp) >= date('now','localtime','-6 days')
    GROUP BY date(timestamp)
    ORDER BY tanggal ASC
  `).all();

  // Isi hari yang tidak ada transaksi dengan 0
  const result = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const tgl = d.toISOString().slice(0, 10);
    const found = rows.find(r => r.tanggal === tgl);
    result.push(found || { tanggal: tgl, jumlah_transaksi: 0, total_kg: 0, total_pendapatan: 0 });
  }
  res.json(result);
});

// ─── PHASE 2: PENJUALAN DENGAN FILTER TANGGAL ────────────────────────────────
app.get('/api/penjualan/filter', (req, res) => {
  const { dari, sampai } = req.query;
  if (!dari || !sampai) {
    return res.status(400).json({ error: 'Parameter dari dan sampai wajib diisi' });
  }
  const rows = db.prepare(`
    SELECT * FROM penjualan_pelanggan
    WHERE date(timestamp) BETWEEN ? AND ?
    ORDER BY timestamp DESC
  `).all(dari, sampai);
  res.json(rows);
});

app.get('/api/pembelian/filter', (req, res) => {
  const { dari, sampai } = req.query;
  if (!dari || !sampai) {
    return res.status(400).json({ error: 'Parameter dari dan sampai wajib diisi' });
  }
  const rows = db.prepare(`
    SELECT * FROM pembelian_supplier
    WHERE date(timestamp) BETWEEN ? AND ?
    ORDER BY timestamp DESC
  `).all(dari, sampai);
  res.json(rows);
});

// ─── PHASE 2: UTANG PELANGGAN ─────────────────────────────────────────────────
app.get('/api/utang', (req, res) => {
  const { status } = req.query;
  let where = '';
  if (status === 'belum') where = "WHERE status = 'belum'";
  else if (status === 'lunas') where = "WHERE status = 'lunas'";
  const rows = db.prepare(`SELECT * FROM utang_pelanggan ${where} ORDER BY timestamp DESC`).all();
  res.json(rows);
});

app.post('/api/utang', (req, res) => {
  const { nama, jumlah, keterangan } = req.body;
  if (!nama || !nama.trim()) return res.status(400).json({ error: 'Nama pelanggan wajib diisi' });
  if (!jumlah || isNaN(jumlah) || Number(jumlah) <= 0) return res.status(400).json({ error: 'Jumlah utang tidak valid' });

  const result = db.prepare(`
    INSERT INTO utang_pelanggan (nama, jumlah, keterangan, status)
    VALUES (?, ?, ?, 'belum')
  `).run(nama.trim(), Number(jumlah), keterangan || '');
  res.json({ success: true, id: result.lastInsertRowid });
});

app.put('/api/utang/:id/lunas', (req, res) => {
  const result = db.prepare(`
    UPDATE utang_pelanggan SET status = 'lunas', lunas_at = datetime('now','localtime') WHERE id = ?
  `).run(req.params.id);
  if (result.changes === 0) return res.status(404).json({ error: 'Data tidak ditemukan' });
  res.json({ success: true });
});

app.put('/api/utang/:id', (req, res) => {
  const { nama, jumlah, keterangan } = req.body;
  if (!nama || !nama.trim()) return res.status(400).json({ error: 'Nama wajib diisi' });
  if (!jumlah || isNaN(jumlah)) return res.status(400).json({ error: 'Jumlah tidak valid' });
  const result = db.prepare(`
    UPDATE utang_pelanggan SET nama = ?, jumlah = ?, keterangan = ? WHERE id = ?
  `).run(nama.trim(), Number(jumlah), keterangan || '', req.params.id);
  if (result.changes === 0) return res.status(404).json({ error: 'Data tidak ditemukan' });
  res.json({ success: true });
});

app.delete('/api/utang/:id', (req, res) => {
  db.prepare('DELETE FROM utang_pelanggan WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// ─── PHASE 2: BACKUP DATABASE ─────────────────────────────────────────────────
app.get('/api/backup/db', (req, res) => {
  const dbPath = path.join(__dirname, 'telur.db');
  const tanggal = new Date().toISOString().slice(0, 10);
  const filename = `TelurJalu_Backup_${tanggal}.db`;

  if (!fs.existsSync(dbPath)) {
    return res.status(404).json({ error: 'File database tidak ditemukan' });
  }
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  fs.createReadStream(dbPath).pipe(res);
});

// ─── START SERVER ─────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n🥚 TelurJalu berjalan di http://localhost:${PORT}`);
  console.log(`   Mode: ${process.env.NODE_ENV || 'development'}`);
  console.log(`   Database: telur.db\n`);
});
