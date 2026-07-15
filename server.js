require('dotenv').config();
const express = require('express');
const Database = require('better-sqlite3');
const PDFDocument = require('pdfkit');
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
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('harga_telur_per_kg', ?)").run(String(harga));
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

// ─── START SERVER ─────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n🥚 TelurJalu berjalan di http://localhost:${PORT}`);
  console.log(`   Mode: ${process.env.NODE_ENV || 'development'}`);
  console.log(`   Database: telur.db\n`);
});
