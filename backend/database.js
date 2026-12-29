import mysql from 'mysql2/promise';

const requiredConfig = ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME'];
const missingConfig = requiredConfig.filter(name => !process.env[name]);

if (missingConfig.length) {
  throw new Error(`Missing MySQL configuration: ${missingConfig.join(', ')}.`);
}

const port = Number(process.env.DB_PORT || 3306);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('DB_PORT must be an integer between 1 and 65535.');
}

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  connectTimeout: 10000,
  decimalNumbers: true,
  dateStrings: true,
  charset: 'utf8mb4'
});

const schema = [
  `CREATE TABLE IF NOT EXISTS members (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    phone VARCHAR(16) NOT NULL UNIQUE,
    access_key CHAR(48) NOT NULL UNIQUE,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    is_demo TINYINT UNSIGNED NOT NULL DEFAULT 0
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS plans (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    plan_type ENUM('cash', 'product') NOT NULL,
    monthly_amount DECIMAL(12,2) NOT NULL,
    duration_months SMALLINT UNSIGNED NOT NULL,
    cash_bonus DECIMAL(12,2) NOT NULL DEFAULT 0,
    is_demo TINYINT UNSIGNED NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS plan_items (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    plan_id INT UNSIGNED NOT NULL,
    name VARCHAR(80) NOT NULL,
    quantity VARCHAR(16) NOT NULL,
    unit VARCHAR(24) NOT NULL,
    sort_order SMALLINT UNSIGNED NOT NULL,
    KEY plan_items_plan_id_idx (plan_id),
    CONSTRAINT plan_items_plan_fk FOREIGN KEY (plan_id) REFERENCES plans(id)
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS chits (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id INT UNSIGNED NOT NULL,
    name VARCHAR(150) NOT NULL,
    monthly_amount DECIMAL(12,2) NOT NULL,
    total_amount DECIMAL(14,2) NOT NULL,
    start_date DATE NOT NULL,
    due_date DATE NOT NULL,
    payment_status ENUM('paid', 'pending') NOT NULL,
    lifecycle ENUM('active', 'completed') NOT NULL,
    plan_id INT UNSIGNED NULL,
    plan_type ENUM('legacy', 'cash', 'product') NOT NULL DEFAULT 'legacy',
    duration_months SMALLINT UNSIGNED NOT NULL DEFAULT 1,
    cash_bonus DECIMAL(12,2) NOT NULL DEFAULT 0,
    KEY chits_user_id_idx (user_id),
    KEY chits_plan_id_idx (plan_id),
    CONSTRAINT chits_member_fk FOREIGN KEY (user_id) REFERENCES members(id),
    CONSTRAINT chits_plan_fk FOREIGN KEY (plan_id) REFERENCES plans(id)
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS chit_items (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    chit_id INT UNSIGNED NOT NULL,
    name VARCHAR(80) NOT NULL,
    quantity VARCHAR(16) NOT NULL,
    unit VARCHAR(24) NOT NULL,
    sort_order SMALLINT UNSIGNED NOT NULL,
    KEY chit_items_chit_id_idx (chit_id),
    CONSTRAINT chit_items_chit_fk FOREIGN KEY (chit_id) REFERENCES chits(id)
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS installments (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    chit_id INT UNSIGNED NOT NULL,
    installment_no SMALLINT UNSIGNED NOT NULL,
    due_date DATE NOT NULL,
    amount DECIMAL(12,2) NOT NULL,
    payment_status ENUM('paid', 'pending') NOT NULL,
    paid_at DATETIME(3) NULL,
    UNIQUE KEY installments_chit_number_uq (chit_id, installment_no),
    KEY installments_chit_id_idx (chit_id),
    CONSTRAINT installments_chit_fk FOREIGN KEY (chit_id) REFERENCES chits(id)
  ) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
];

function operations(connection) {
  return {
    all: async (sql, ...params) => (await connection.execute(sql, params))[0],
    get: async (sql, ...params) => (await connection.execute(sql, params))[0][0],
    run: async (sql, ...params) => {
      const [result] = await connection.execute(sql, params);
      return { changes: result.affectedRows, lastInsertRowid: result.insertId };
    }
  };
}

export async function transaction(action) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await action(operations(connection));
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function initializeDatabase() {
  for (const statement of schema) await pool.query(statement);

  const cashPlan = await get('SELECT id FROM plans WHERE name = ?', 'Cash plan - ₹1,000 / month');
  const productPlan = await get('SELECT id FROM plans WHERE name = ?', 'Product plan - ₹1,000 / month (edit sample items)');
  if (!cashPlan || !productPlan) {
    await transaction(async tx => {
      if (!cashPlan) {
        await tx.run(
          'INSERT INTO plans (name, plan_type, monthly_amount, duration_months, cash_bonus) VALUES (?, ?, ?, ?, ?)',
          'Cash plan - ₹1,000 / month',
          'cash',
          1000,
          10,
          2000
        );
      }
      if (!productPlan) {
        const result = await tx.run(
          'INSERT INTO plans (name, plan_type, monthly_amount, duration_months, cash_bonus, is_demo) VALUES (?, ?, ?, ?, ?, 1)',
          'Product plan - ₹1,000 / month (edit sample items)',
          'product',
          1000,
          10,
          0
        );
        const planId = Number(result.lastInsertRowid);
        const items = [
          ['Groceries', '1', 'bundle'],
          ['Sweets', '1', 'kg'],
          ['Crackers', '1', 'pack'],
          ['Gold gram', '1', 'gram']
        ];
        for (const [index, item] of items.entries()) {
          await tx.run(
            'INSERT INTO plan_items (plan_id, name, quantity, unit, sort_order) VALUES (?, ?, ?, ?, ?)',
            planId,
            item[0],
            item[1],
            item[2],
            index
          );
        }
      }
    });
  }
}

export async function all(sql, ...params) {
  return (await pool.execute(sql, params))[0];
}

export async function get(sql, ...params) {
  return (await pool.execute(sql, params))[0][0];
}

export async function run(sql, ...params) {
  const [result] = await pool.execute(sql, params);
  return { changes: result.affectedRows, lastInsertRowid: result.insertId };
}

export async function closeDatabase() {
  await pool.end();
}
