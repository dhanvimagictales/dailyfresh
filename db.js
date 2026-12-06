import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';

fs.mkdirSync('data', { recursive: true });
export const db = new DatabaseSync(process.env.DB_FILE || 'data/shop.db');
db.exec(`
PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, mobile TEXT UNIQUE NOT NULL, name TEXT DEFAULT '',
  role TEXT DEFAULT 'customer', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS otps(
  mobile TEXT PRIMARY KEY, code_hash TEXT, expires INTEGER, attempts INTEGER DEFAULT 0, sent_at INTEGER);
CREATE TABLE IF NOT EXISTS products(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT DEFAULT 'Vegetables',
  price REAL NOT NULL, unit TEXT DEFAULT 'kg', stock REAL DEFAULT 0,
  emoji TEXT DEFAULT '🥬', active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS addresses(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  label TEXT, name TEXT, phone TEXT, line1 TEXT, line2 TEXT, city TEXT, pincode TEXT,
  is_default INTEGER DEFAULT 0, deleted INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS orders(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  address_json TEXT, subtotal REAL, delivery_fee REAL, total REAL,
  status TEXT DEFAULT 'placed',            -- placed, confirmed, out_for_delivery, delivered, cancelled
  payment_method TEXT,                     -- cod, upi
  payment_status TEXT DEFAULT 'pending',   -- pending, submitted, paid, failed, refunded
  payment_ref TEXT, note TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS order_items(
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id),
  product_id INTEGER, name TEXT, price REAL, qty REAL, unit TEXT);
`);

// lightweight migrations for databases created by the first version
for (const sql of ['ALTER TABLE products ADD COLUMN step REAL', "ALTER TABLE orders ADD COLUMN slot TEXT DEFAULT ''"])
  try { db.exec(sql); } catch {}

if (db.prepare('SELECT COUNT(*) c FROM products').get().c === 0) {
  const ins = db.prepare('INSERT INTO products(name,category,price,unit,stock,emoji) VALUES(?,?,?,?,?,?)');
  const seed = [
    ['Tomato','Vegetables',40,'kg',100,'🍅'], ['Potato','Vegetables',30,'kg',150,'🥔'],
    ['Onion','Vegetables',35,'kg',150,'🧅'], ['Carrot','Vegetables',50,'kg',80,'🥕'],
    ['Brinjal','Vegetables',45,'kg',60,'🍆'], ['Green Chilli','Vegetables',80,'kg',30,'🌶️'],
    ['Cucumber','Vegetables',35,'kg',70,'🥒'], ['Capsicum','Vegetables',70,'kg',40,'🫑'],
    ['Spinach','Leafy',25,'bunch',50,'🥬'], ['Coriander','Leafy',15,'bunch',60,'🌿'],
    ['Banana','Fruits',60,'dozen',40,'🍌'], ['Apple','Fruits',180,'kg',30,'🍎'],
    ['Lemon','Fruits',10,'piece',200,'🍋'], ['Corn','Vegetables',20,'piece',80,'🌽'],
  ];
  for (const s of seed) ins.run(...s);
}

// meat range (added once; admin can edit/remove afterwards)
if (!db.prepare("SELECT 1 FROM products WHERE category IN ('Chicken','Mutton')").get()) {
  const ins = db.prepare('INSERT INTO products(name,category,price,unit,stock,emoji,step) VALUES(?,?,?,?,?,?,?)');
  for (const m of [
    ['Chicken Curry Cut (skinless)','Chicken',240,'kg',30,'🍗',0.25], ['Chicken Boneless','Chicken',340,'kg',20,'🍗',0.25],
    ['Chicken Legs','Chicken',260,'kg',15,'🍗',0.25], ['Chicken Wings','Chicken',200,'kg',15,'🍗',0.25],
    ['Mutton Curry Cut (with bone)','Mutton',820,'kg',20,'🥩',0.25], ['Mutton Boneless','Mutton',980,'kg',10,'🥩',0.25],
    ['Mutton Keema','Mutton',900,'kg',10,'🥩',0.25],
  ]) ins.run(...m);
  const f = db.prepare('INSERT INTO products(name,category,price,unit,stock,emoji) VALUES(?,?,?,?,?,?)');
  for (const x of [['Orange','Fruits',80,'kg',40,'🍊'],['Grapes','Fruits',90,'kg',25,'🍇'],['Mango','Fruits',120,'kg',30,'🥭'],['Papaya','Fruits',45,'kg',25,'🍈']])
    if (!db.prepare('SELECT 1 FROM products WHERE name=?').get(x[0])) f.run(...x);
}

