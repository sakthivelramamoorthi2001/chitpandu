import { closeDatabase, initializeDatabase, transaction } from './database.js';

let membersRemoved = 0;
let chitsRemoved = 0;

try {
  await initializeDatabase();
  await transaction(async tx => {
    const members = await tx.all('SELECT id FROM members WHERE is_demo = 1');
    membersRemoved = members.length;
    for (const member of members) {
      const chits = await tx.all('SELECT id FROM chits WHERE user_id = ?', member.id);
      for (const chit of chits) {
        await tx.run('DELETE FROM installments WHERE chit_id = ?', chit.id);
        await tx.run('DELETE FROM chit_items WHERE chit_id = ?', chit.id);
        await tx.run('DELETE FROM chits WHERE id = ?', chit.id);
        chitsRemoved++;
      }
    }
    await tx.run('DELETE FROM members WHERE is_demo = 1');
  });
  console.log(`Removed ${membersRemoved} demo members and ${chitsRemoved} related chits.`);
} finally {
  await closeDatabase();
}
