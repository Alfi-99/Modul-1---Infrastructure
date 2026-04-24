const { Client } = require('pg');
const bcrypt = require('bcryptjs');
require('dotenv').config();

async function seedDatabase() {
  console.log('Seeding database with initial data...');
  
  const client = new Client({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
  });

  try {
    await client.connect();
    
    // BUG FIX: password harus di-hash dengan bcrypt, bukan disimpan plaintext
    const hashedPassword = await bcrypt.hash('Admin123!', 10);
    
    await client.query(`
      INSERT INTO users (username, email, password_hash, role) 
      VALUES ('admin', 'admin@stockmaster.com', $1, 'ADMIN')
      ON CONFLICT (username) DO NOTHING
    `, [hashedPassword]);
    
    // Insert sample categories
    // BUG FIX: tabel categories tidak punya UNIQUE constraint pada 'name',
    // ON CONFLICT (name) akan error. Gunakan INSERT yang aman.
    await client.query(`
      INSERT INTO categories (name, description) VALUES
      ('Electronics', 'Electronic devices and accessories'),
      ('Clothing', 'Apparel and fashion items'),
      ('Office Supplies', 'Office equipment and supplies'),
      ('Furniture', 'Office and home furniture'),
      ('Software', 'Computer software and licenses')
    `);
    
    // Insert sample suppliers
    // BUG FIX: tabel suppliers juga tidak punya UNIQUE constraint pada 'name'
    await client.query(`
      INSERT INTO suppliers (name, contact_person, email, phone, address) VALUES
      ('Tech Supplies Inc.', 'John Smith', 'john@techsupplies.com', '+1-555-0101', '123 Tech St, San Francisco'),
      ('Office World Ltd.', 'Sarah Johnson', 'sarah@officeworld.com', '+1-555-0102', '456 Office Ave, New York'),
      ('Global Distributors', 'Mike Brown', 'mike@globaldist.com', '+1-555-0103', '789 Global Blvd, Chicago')
    `);

    // Ambil category IDs yang baru diinsert
    const catResult = await client.query(
      `SELECT id, name FROM categories ORDER BY id DESC LIMIT 5`
    );
    const catMap = {};
    catResult.rows.forEach(r => { catMap[r.name] = r.id; });
    
    // Insert sample products (gunakan category_id yang valid)
    await client.query(`
      INSERT INTO products (sku, name, description, price, category_id, stock_quantity, min_stock_level) VALUES
      ('LAP-001', 'Laptop Pro', 'High-performance business laptop', 1299.99, $1, 25, 5),
      ('MON-001', '27" Monitor', '4K Ultra HD monitor', 349.99, $1, 15, 3),
      ('DESK-001', 'Office Desk', 'Ergonomic office desk', 299.99, $2, 8, 2),
      ('CHAIR-001', 'Ergonomic Chair', 'Comfortable office chair', 199.99, $2, 12, 4),
      ('PEN-001', 'Premium Pen Set', 'Executive pen set', 49.99, $3, 100, 20),
      ('NOTE-001', 'Notebook Pack', 'Set of 5 notebooks', 24.99, $3, 50, 10),
      ('SHIRT-001', 'Polo Shirt', 'Company branded polo shirt', 29.99, $4, 75, 15)
      ON CONFLICT (sku) DO NOTHING
    `, [
      catMap['Electronics'],
      catMap['Furniture'],
      catMap['Office Supplies'],
      catMap['Clothing']
    ]);
    
    console.log('Database seeding completed successfully');
    
  } catch (error) {
    console.error('Seeding failed:', error);
    process.exit(1);
  } finally {
    await client.end();
  }
}

seedDatabase();
