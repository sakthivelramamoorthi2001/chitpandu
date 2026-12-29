import { randomBytes } from 'node:crypto';
import { closeDatabase, get, initializeDatabase, transaction } from './database.js';

function monthDate(firstDate, offset) {
  const first = new Date(`${firstDate}T00:00:00Z`);
  const year = first.getUTCFullYear();
  const month = first.getUTCMonth() + offset;
  const day = Math.min(first.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
}

const demoMembers = [
  { name: 'Demo Cash Member', phone: '15550100101', planName: 'Cash plan - ₹1,000 / month', firstDate: '2026-10-01', paidCount: 2 },
  { name: 'Demo Product Member', phone: '15550100102', planName: 'Product plan - ₹1,000 / month (edit sample items)', firstDate: '2026-10-01', paidCount: 1 }
];

let membersAdded = 0;
let chitsAdded = 0;

try {
  await initializeDatabase();
  await transaction(async tx => {
    for (const sample of demoMembers) {
      let member = await tx.get('SELECT id, is_demo FROM members WHERE phone = ?', sample.phone);
      if (member && Number(member.is_demo) !== 1) {
        throw new Error(`The demo phone ${sample.phone} already belongs to a non-demo member; no records were changed.`);
      }
      if (!member) {
        await tx.run(
          'INSERT INTO members (name, phone, access_key, is_demo) VALUES (?, ?, ?, 1)',
          sample.name,
          sample.phone,
          randomBytes(24).toString('hex')
        );
        member = await tx.get('SELECT id, is_demo FROM members WHERE phone = ?', sample.phone);
        membersAdded++;
      }

      const plan = await tx.get('SELECT * FROM plans WHERE name = ?', sample.planName);
      if (!plan) throw new Error(`The sample plan "${sample.planName}" is missing.`);
      const existing = await tx.get(
        'SELECT id FROM chits WHERE user_id = ? AND plan_id = ? AND start_date = ?',
        member.id,
        plan.id,
        sample.firstDate
      );
      if (existing) continue;

      const items = await tx.all(
        'SELECT name, quantity, unit, sort_order FROM plan_items WHERE plan_id = ? ORDER BY sort_order, id',
        plan.id
      );
      const totalAmount = Number(plan.monthly_amount) * Number(plan.duration_months) +
        (plan.plan_type === 'cash' ? Number(plan.cash_bonus) : 0);
      const nextDueDate = monthDate(sample.firstDate, sample.paidCount);
      const result = await tx.run(`
        INSERT INTO chits (
          user_id, name, monthly_amount, total_amount, start_date, due_date, payment_status,
          lifecycle, plan_id, plan_type, duration_months, cash_bonus
        ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 'active', ?, ?, ?, ?)
      `, member.id, plan.name, plan.monthly_amount, totalAmount, sample.firstDate, nextDueDate,
      plan.id, plan.plan_type, plan.duration_months, plan.cash_bonus);
      const chitId = Number(result.lastInsertRowid);

      for (const [index, item] of items.entries()) {
        await tx.run(
          'INSERT INTO chit_items (chit_id, name, quantity, unit, sort_order) VALUES (?, ?, ?, ?, ?)',
          chitId,
          item.name,
          item.quantity,
          item.unit,
          index
        );
      }

      for (let index = 0; index < Number(plan.duration_months); index++) {
        const dueDate = monthDate(sample.firstDate, index);
        const isPaid = index < sample.paidCount;
        await tx.run(`
          INSERT INTO installments (chit_id, installment_no, due_date, amount, payment_status, paid_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `, chitId, index + 1, dueDate, plan.monthly_amount, isPaid ? 'paid' : 'pending', isPaid ? new Date(`${dueDate}T00:00:00.000Z`) : null);
      }
      chitsAdded++;
    }
  });
  console.log(`Demo data ready: ${membersAdded} members and ${chitsAdded} plans assigned.`);
  console.log('Remove these demo members later with: npm run clear:mock');
} finally {
  await closeDatabase();
}
