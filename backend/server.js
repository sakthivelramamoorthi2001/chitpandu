import express from 'express';
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { all, closeDatabase, get, initializeDatabase, run, transaction } from './database.js';

process.env.ADMIN_USERNAME ||= 'admin';
process.env.ADMIN_PASSWORD ||= 'chitpandu123';
process.env.SESSION_SECRET ||= 'chitpandu-local-development-secret-change-me';

if (process.env.ADMIN_PASSWORD.length < 12 || process.env.SESSION_SECRET.length < 32) {
  throw new Error('ADMIN_PASSWORD must have at least 12 characters; SESSION_SECRET needs at least 32.');
}

const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.');
}

const baseUrl = new URL(process.env.APP_BASE_URL || `http://localhost:${port}`);
if (!['http:', 'https:'].includes(baseUrl.protocol) || baseUrl.pathname !== '/' || baseUrl.search || baseUrl.hash) {
  throw new Error('APP_BASE_URL must be an HTTP(S) origin without a path or query.');
}

const frontendOrigins = (process.env.FRONTEND_ORIGINS || '')
  .split(',')
  .map(origin => origin.trim())
  .filter(Boolean)
  .map(origin => {
    const url = new URL(origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.pathname !== '/' || url.search || url.hash) {
      throw new Error('FRONTEND_ORIGINS must contain comma-separated HTTP(S) origins without paths.');
    }
    return url.origin;
  });
const allowedOrigins = new Set([baseUrl.origin, ...frontendOrigins]);

await initializeDatabase();

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY'
  });
  next();
});
app.use((req, res, next) => {
  const origin = req.get('Origin');
  if (!origin) return next();
  if (!allowedOrigins.has(origin)) return res.status(403).json({ error: 'Origin not allowed.' });
  res.set('Access-Control-Allow-Origin', origin);
  res.vary('Origin');
  res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '16kb' }));

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const duplicatePhoneMessage = 'This phone number is already registered. Select the existing member and use Add chit to add another plan.';

const sign = value => createHmac('sha256', process.env.SESSION_SECRET).update(value).digest('base64url');
function equal(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
const salt = randomBytes(32);
const passwordHash = scryptSync(process.env.ADMIN_PASSWORD, salt, 64);
const attempts = new Map();
const cleanup = setInterval(() => {
  for (const [key, value] of attempts) if (value.until < Date.now()) attempts.delete(key);
}, 60_000);
cleanup.unref();

function throttle(req, namespace, limit) {
  const key = `${namespace}:${req.socket.remoteAddress}`;
  const now = Date.now();
  const record = attempts.get(key);
  const current = record && record.until > now ? record : { count: 0, until: now + 15 * 60_000 };
  current.count++;
  attempts.set(key, current);
  if (current.count > limit) throw new HttpError(429, 'Too many requests. Please try again in 15 minutes.');
}

function admin(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  const parts = token.split('.');
  if (parts.length !== 2 || !equal(sign(parts[0]), parts[1])) throw new HttpError(401, 'Please log in again.');
  let data;
  try { data = JSON.parse(Buffer.from(parts[0], 'base64url').toString()); }
  catch { throw new HttpError(401, 'Invalid login token.'); }
  if (data.role !== 'admin' || !Number.isFinite(data.exp) || data.exp < Date.now()) {
    throw new HttpError(401, 'Your login has expired. Please log in again.');
  }
  next();
}

function text(value, label, max = 100) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new HttpError(400, `${label} is required and must be at most ${max} characters.`);
  }
  return value.trim();
}

function phone(value) {
  const result = text(value, 'Phone number', 16).replace(/^\+/, '');
  if (!/^[1-9]\d{7,14}$/.test(result)) throw new HttpError(400, 'Enter 8–15 digits including the country code.');
  return result;
}

function id(value) {
  if (!/^[1-9]\d{0,9}$/.test(String(value)) || Number(value) > 2_147_483_647) throw new HttpError(400, 'Invalid ID.');
  return Number(value);
}

function amount(value, label) {
  const number = Number(value);
  if (typeof value === 'boolean' || value === '' || !Number.isFinite(number) || number <= 0 ||
      number > 1_000_000_000 || !/^\d+(\.\d{1,2})?$/.test(String(value))) {
    throw new HttpError(400, `${label} must be a positive amount with at most two decimal places.`);
  }
  return number;
}

function date(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new HttpError(400, `Invalid ${label}.`);
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new HttpError(400, `Invalid ${label}.`);
  return value;
}

function choice(value, options, label) {
  if (!options.includes(value)) throw new HttpError(400, `Invalid ${label}.`);
  return value;
}

function positiveInteger(value, label, maximum) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > maximum) {
    throw new HttpError(400, `${label} must be a whole number between 1 and ${maximum}.`);
  }
  return number;
}

function nonNegativeAmount(value, label) {
  if (value === '' || value === null || value === undefined) return 0;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 1_000_000_000 ||
      !/^\d+(\.\d{1,2})?$/.test(String(value))) {
    throw new HttpError(400, `${label} must be zero or a positive amount with at most two decimal places.`);
  }
  return number;
}

function planItems(value, planType) {
  if (planType === 'cash') return [];
  if (!Array.isArray(value) || !value.length || value.length > 25) {
    throw new HttpError(400, 'Add between 1 and 25 product items.');
  }
  return value.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new HttpError(400, `Product item ${index + 1} is invalid.`);
    }
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    const quantity = typeof item.quantity === 'string' ? item.quantity.trim() : '';
    const unit = typeof item.unit === 'string' ? item.unit.trim() : '';
    if (!name || name.length > 80) {
      throw new HttpError(400, `Product item ${index + 1}: enter a name of at most 80 characters.`);
    }
    if (quantity.length > 16 || !/^\d+(\.\d{1,3})?$/.test(quantity) || Number(quantity) <= 0) {
      throw new HttpError(400, `Product item ${index + 1}: quantity must be greater than zero with up to 3 decimal places.`);
    }
    if (!unit || unit.length > 24) {
      throw new HttpError(400, `Product item ${index + 1}: enter a unit of at most 24 characters.`);
    }
    return { name, quantity, unit };
  });
}

function planValues(body) {
  const type = choice(body.plan_type, ['cash', 'product'], 'plan type');
  return {
    name: text(body.name, 'Plan name'),
    type,
    monthly: amount(body.monthly_amount, 'Monthly amount'),
    months: positiveInteger(body.duration_months, 'Plan duration', 120),
    bonus: type === 'cash' ? nonNegativeAmount(body.cash_bonus, 'Cash return') : 0,
    items: planItems(body.items, type)
  };
}

function monthDate(firstDate, offset) {
  const first = new Date(`${firstDate}T00:00:00Z`);
  const year = first.getUTCFullYear();
  const month = first.getUTCMonth() + offset;
  const day = Math.min(first.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
}

async function savePlanItems(query, planId, items) {
  await query.run('DELETE FROM plan_items WHERE plan_id = ?', planId);
  for (const [index, item] of items.entries()) {
    await query.run(
      'INSERT INTO plan_items (plan_id, name, quantity, unit, sort_order) VALUES (?, ?, ?, ?, ?)',
      planId,
      item.name,
      item.quantity,
      item.unit,
      index
    );
  }
}

async function enrollMember(query, memberId, planId, firstPaymentDate) {
  const plan = await query.get('SELECT * FROM plans WHERE id = ?', planId);
  if (!plan) throw new HttpError(404, 'Plan not found.');
  const items = await query.all(
    'SELECT name, quantity, unit, sort_order FROM plan_items WHERE plan_id = ? ORDER BY sort_order, id',
    planId
  );
  if (plan.plan_type === 'product' && !items.length) throw new HttpError(400, 'This product plan has no items configured.');
  const duration = Number(plan.duration_months);
  const monthlyAmount = Number(plan.monthly_amount);
  const cashBonus = Number(plan.cash_bonus);
  const totalAmount = monthlyAmount * duration + (plan.plan_type === 'cash' ? cashBonus : 0);
  const result = await query.run(`
    INSERT INTO chits (
      user_id, name, monthly_amount, total_amount, start_date, due_date, payment_status,
      lifecycle, plan_id, plan_type, duration_months, cash_bonus
    ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 'active', ?, ?, ?, ?)
  `, memberId, plan.name, monthlyAmount, totalAmount, firstPaymentDate, firstPaymentDate,
  planId, plan.plan_type, duration, cashBonus);
  const chitId = Number(result.lastInsertRowid);

  for (const [index, item] of items.entries()) {
    await query.run(
      'INSERT INTO chit_items (chit_id, name, quantity, unit, sort_order) VALUES (?, ?, ?, ?, ?)',
      chitId,
      item.name,
      item.quantity,
      item.unit,
      index
    );
  }
  for (let index = 0; index < duration; index++) {
    await query.run(`
      INSERT INTO installments (chit_id, installment_no, due_date, amount, payment_status)
      VALUES (?, ?, ?, ?, 'pending')
    `, chitId, index + 1, monthDate(firstPaymentDate, index), monthlyAmount);
  }
  return chitId;
}

async function chitsForMember(userId) {
  const rows = await all(`SELECT ${chitFields} FROM chits WHERE user_id = ? ORDER BY start_date DESC, id DESC`, userId);
  return Promise.all(rows.map(async chit => ({
    ...chit,
    installments: await all(
      'SELECT id, installment_no, due_date, amount, payment_status, paid_at FROM installments WHERE chit_id = ? ORDER BY installment_no',
      chit.id
    ),
    items: await all(
      'SELECT name, quantity, unit, sort_order FROM chit_items WHERE chit_id = ? ORDER BY sort_order, id',
      chit.id
    )
  })));
}

const memberLink = user => `${baseUrl.origin}/${user.phone}?key=${user.access_key}`;
const chitFields = 'id, user_id, name, monthly_amount, total_amount, start_date, due_date, payment_status, lifecycle, plan_id, plan_type, duration_months, cash_bonus';

async function chitSummariesForMember(userId) {
  return all(
    'SELECT id, name, plan_type, monthly_amount, lifecycle FROM chits WHERE user_id = ? ORDER BY start_date DESC, id DESC',
    userId
  );
}

async function membersWithChits() {
  const rows = await all(`
    SELECT m.id, m.name, m.phone, m.access_key, m.created_at, m.is_demo,
      c.id AS chit_id, c.name AS chit_name, c.plan_type AS chit_plan_type,
      c.monthly_amount AS chit_monthly_amount, c.lifecycle AS chit_lifecycle
    FROM members m
    LEFT JOIN chits c ON c.user_id = m.id
    ORDER BY m.created_at DESC, m.id DESC, c.start_date DESC, c.id DESC
  `);
  const members = new Map();
  for (const row of rows) {
    let member = members.get(row.id);
    if (!member) {
      member = {
        id: row.id,
        name: row.name,
        phone: row.phone,
        access_key: row.access_key,
        created_at: row.created_at,
        is_demo: row.is_demo,
        chits: []
      };
      members.set(row.id, member);
    }
    if (row.chit_id !== null) {
      member.chits.push({
        id: row.chit_id,
        name: row.chit_name,
        plan_type: row.chit_plan_type,
        monthly_amount: row.chit_monthly_amount,
        lifecycle: row.chit_lifecycle
      });
    }
  }
  return [...members.values()].map(member => ({ ...member, link: memberLink(member) }));
}

app.post('/api/login', (req, res) => {
  throttle(req, 'login', 10);
  const username = text(req.body?.username, 'Username');
  const password = text(req.body?.password, 'Password', 1024);
  const validPassword = timingSafeEqual(passwordHash, scryptSync(password, salt, 64));
  if (!equal(username, process.env.ADMIN_USERNAME) || !validPassword) throw new HttpError(401, 'Incorrect username or password.');
  const expiresAt = Date.now() + 8 * 60 * 60_000;
  const payload = Buffer.from(JSON.stringify({ role: 'admin', exp: expiresAt })).toString('base64url');
  res.json({ token: `${payload}.${sign(payload)}`, expiresAt });
});

app.get('/api/admin/users', admin, async (req, res) => {
  res.json(await membersWithChits());
});

app.get('/api/admin/plans', admin, async (req, res) => {
  const plans = await all('SELECT id, name, plan_type, monthly_amount, duration_months, cash_bonus, is_demo FROM plans ORDER BY monthly_amount, id');
  res.json(await Promise.all(plans.map(async plan => ({
    ...plan,
    items: await all('SELECT name, quantity, unit, sort_order FROM plan_items WHERE plan_id = ? ORDER BY sort_order, id', plan.id)
  }))));
});

app.post('/api/admin/plans', admin, async (req, res) => {
  const values = planValues(req.body || {});
  const result = await transaction(async tx => {
    const inserted = await tx.run(`
      INSERT INTO plans (name, plan_type, monthly_amount, duration_months, cash_bonus)
      VALUES (?, ?, ?, ?, ?)
    `, values.name, values.type, values.monthly, values.months, values.bonus);
    const planId = Number(inserted.lastInsertRowid);
    await savePlanItems(tx, planId, values.items);
    return planId;
  });
  const plan = await get('SELECT id, name, plan_type, monthly_amount, duration_months, cash_bonus, is_demo FROM plans WHERE id = ?', result);
  plan.items = await all('SELECT name, quantity, unit, sort_order FROM plan_items WHERE plan_id = ? ORDER BY sort_order, id', result);
  res.status(201).json(plan);
});

app.put('/api/admin/plans/:id', admin, async (req, res) => {
  const planId = id(req.params.id);
  const values = planValues(req.body || {});
  await transaction(async tx => {
    const existing = await tx.get('SELECT id FROM plans WHERE id = ?', planId);
    if (!existing) throw new HttpError(404, 'Plan not found.');
    await tx.run(`
      UPDATE plans SET name = ?, plan_type = ?, monthly_amount = ?, duration_months = ?, cash_bonus = ?
      WHERE id = ?
    `, values.name, values.type, values.monthly, values.months, values.bonus, planId);
    await savePlanItems(tx, planId, values.items);
  });
  const plan = await get('SELECT id, name, plan_type, monthly_amount, duration_months, cash_bonus, is_demo FROM plans WHERE id = ?', planId);
  plan.items = await all('SELECT name, quantity, unit, sort_order FROM plan_items WHERE plan_id = ? ORDER BY sort_order, id', planId);
  res.json(plan);
});

app.delete('/api/admin/plans/:id', admin, async (req, res) => {
  const planId = id(req.params.id);
  await transaction(async tx => {
    const existing = await tx.get('SELECT id FROM plans WHERE id = ?', planId);
    if (!existing) throw new HttpError(404, 'Plan not found.');
    const assigned = await tx.get('SELECT COUNT(*) AS count FROM chits WHERE plan_id = ?', planId);
    if (Number(assigned.count)) throw new HttpError(409, 'This plan is assigned to members and cannot be deleted.');
    await tx.run('DELETE FROM plan_items WHERE plan_id = ?', planId);
    await tx.run('DELETE FROM plans WHERE id = ?', planId);
  });
  res.json({ message: 'Plan deleted.' });
});

app.post('/api/admin/users', admin, async (req, res) => {
  const body = req.body || {};
  const name = text(body.name, 'Name');
  const mobile = phone(body.phone);
  const planId = id(body.plan_id);
  const firstPaymentDate = date(body.start_date, 'first payment date');
  const created = await transaction(async tx => {
    const existing = await tx.get('SELECT id FROM members WHERE phone = ?', mobile);
    if (existing) throw new HttpError(409, duplicatePhoneMessage);
    const result = await tx.run(
      'INSERT INTO members (name, phone, access_key) VALUES (?, ?, ?)',
      name,
      mobile,
      randomBytes(24).toString('hex')
    );
    const user = await tx.get(
      'SELECT id, name, phone, access_key, created_at, is_demo FROM members WHERE id = ?',
      Number(result.lastInsertRowid)
    );
    const chitId = await enrollMember(tx, user.id, planId, firstPaymentDate);
    return { user, chitId };
  });
  const user = created.user;
  res.status(201).json({
    ...user,
    link: memberLink(user),
    chits: await chitSummariesForMember(user.id)
  });
});

app.get('/api/admin/users/:id/chits', admin, async (req, res) => {
  const userId = id(req.params.id);
  const member = await get('SELECT id FROM members WHERE id = ?', userId);
  if (!member) throw new HttpError(404, 'Member not found.');
  res.json(await chitsForMember(userId));
});

app.post('/api/admin/users/:id/chits', admin, async (req, res) => {
  const userId = id(req.params.id);
  const member = await get('SELECT id FROM members WHERE id = ?', userId);
  if (!member) throw new HttpError(404, 'Member not found.');
  const body = req.body || {};
  const planId = id(body.plan_id);
  const firstPaymentDate = date(body.start_date, 'first payment date');
  const chitId = await transaction(tx => enrollMember(tx, userId, planId, firstPaymentDate));
  const chit = (await chitsForMember(userId)).find(item => item.id === chitId);
  res.status(201).json(chit);
});

app.patch('/api/admin/chits/:id', admin, async (req, res) => {
  const body = req.body || {};
  const lifecycle = choice(body.lifecycle, ['active', 'completed'], 'chit state');
  const chitId = id(req.params.id);
  if (lifecycle === 'completed') {
    const unpaid = await get(
      "SELECT COUNT(*) AS count FROM installments WHERE chit_id = ? AND payment_status = 'pending'",
      chitId
    );
    if (Number(unpaid.count)) throw new HttpError(409, 'Mark all monthly payments paid before settling this plan.');
  }
  const result = await run('UPDATE chits SET lifecycle = ? WHERE id = ?', lifecycle, chitId);
  if (!result.changes) throw new HttpError(404, 'Chit not found.');
  const chit = await get(`SELECT ${chitFields} FROM chits WHERE id = ?`, chitId);
  res.json(chit);
});

app.patch('/api/admin/installments/:id', admin, async (req, res) => {
  const installmentId = id(req.params.id);
  const payment = choice(req.body?.payment_status, ['paid', 'pending'], 'payment status');
  await transaction(async tx => {
    const installment = await tx.get('SELECT id, chit_id, due_date FROM installments WHERE id = ?', installmentId);
    if (!installment) throw new HttpError(404, 'Installment not found.');
    const paidAt = payment === 'paid' ? new Date() : null;
    await tx.run(
      'UPDATE installments SET payment_status = ?, paid_at = ? WHERE id = ?',
      payment,
      paidAt,
      installmentId
    );
    const summary = await tx.get(`
      SELECT COUNT(*) AS total,
        SUM(CASE WHEN payment_status = 'paid' THEN 1 ELSE 0 END) AS paid
      FROM installments WHERE chit_id = ?
    `, installment.chit_id);
    const nextDue = await tx.get(
      'SELECT due_date FROM installments WHERE chit_id = ? AND payment_status = ? ORDER BY installment_no LIMIT 1',
      installment.chit_id,
      'pending'
    );
    await tx.run(
      'UPDATE chits SET payment_status = ?, due_date = ? WHERE id = ?',
      Number(summary.total) === Number(summary.paid) ? 'paid' : 'pending',
      nextDue?.due_date || installment.due_date,
      installment.chit_id
    );
  });
  const installment = await get(
    'SELECT id, chit_id, installment_no, due_date, amount, payment_status, paid_at FROM installments WHERE id = ?',
    installmentId
  );
  res.json(installment);
});

app.get('/api/member/:phone', async (req, res) => {
  throttle(req, 'member', 120);
  const mobile = phone(req.params.phone);
  const key = req.query.key;
  if (typeof key !== 'string' || !/^[a-f0-9]{48}$/.test(key)) throw new HttpError(404, 'This member link is invalid.');
  const member = await get('SELECT id, name FROM members WHERE phone = ? AND access_key = ?', mobile, key);
  if (!member) throw new HttpError(404, 'This member link is invalid.');
  const chits = await chitsForMember(member.id);
  res.json({ name: member.name, chits });
});

app.post('/api/admin/users/:id/notify', admin, async (req, res) => {
  throttle(req, 'notification', 30);
  const token = process.env.WHATSAPP_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const template = process.env.WHATSAPP_TEMPLATE_NAME;
  const version = process.env.WHATSAPP_API_VERSION;
  if (!token || !phoneId || !template || !version) throw new HttpError(503, 'WhatsApp is not configured. Set the Business API environment variables.');
  if (!/^v\d+\.\d+$/.test(version) || !/^\d+$/.test(phoneId)) throw new HttpError(503, 'Invalid WhatsApp API configuration.');
  const user = await get('SELECT * FROM members WHERE id = ?', id(req.params.id));
  if (!user) throw new HttpError(404, 'Member not found.');

  let response;
  try {
    response = await fetch(`https://graph.facebook.com/${version}/${phoneId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp', to: user.phone, type: 'template',
        template: {
          name: template, language: { code: process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en' },
          components: [{ type: 'body', parameters: [
            { type: 'text', text: user.name },
            { type: 'text', text: memberLink(user) }
          ] }]
        }
      }),
      signal: AbortSignal.timeout(15_000)
    });
  } catch (error) {
    console.error('WhatsApp network failure:', error.message);
    throw new HttpError(502, 'WhatsApp did not respond. Delivery is unknown; check Meta before retrying.');
  }

  let result;
  try { result = await response.json(); }
  catch {
    console.error('WhatsApp returned a non-JSON response:', response.status);
    throw new HttpError(502, 'Unexpected WhatsApp response. Check Meta before retrying.');
  }
  if (!response.ok || !result.messages?.[0]?.id) {
    console.error('WhatsApp rejected notification:', response.status, result.error?.code);
    throw new HttpError(502, 'WhatsApp rejected the notification. Check your approved template, recipient and API credentials.');
  }
  res.json({ message: 'WhatsApp accepted the notification. Delivery is not yet confirmed.', messageId: result.messages[0].id });
});

app.get('/health', (req, res) => res.json({ status: 'ok' }));
app.use((req, res) => res.status(404).json({ error: 'Not found.' }));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  let status = error instanceof HttpError ? error.status : 500;
  let message = error instanceof HttpError ? error.message : 'The server could not complete your request.';
  if (error.code === 'ER_DUP_ENTRY') {
    status = 409;
    message = duplicatePhoneMessage;
  }
  if (error.type === 'entity.parse.failed') { status = 400; message = 'Invalid JSON request.'; }
  if (error.type === 'entity.too.large') { status = 413; message = 'Your request is too large.'; }
  console.error(`${req.method} ${req.path}: ${status}`, error.message);
  res.status(status).json({ error: message });
});

const server = app.listen(port, () => {
  console.log(`Chitpandu is ready at ${baseUrl.origin}/admin`);
  console.log('Default local admin: admin / chitpandu123');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(async () => {
    clearInterval(cleanup);
    try { await closeDatabase(); }
    catch (error) {
      console.error('Database shutdown failed:', error.message);
      process.exitCode = 1;
    }
  }));
}
