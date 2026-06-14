'use strict';

const bcrypt = require('bcrypt');
const pool   = require('./pool');
require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });

async function seed() {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    // ── Users ──
    const users = [
      { name: 'Aisha', email: 'aisha@flat4b.local' },
      { name: 'Rohan', email: 'rohan@flat4b.local' },
      { name: 'Priya', email: 'priya@flat4b.local' },
      { name: 'Meera', email: 'meera@flat4b.local' },
      { name: 'Sam',   email: 'sam@flat4b.local'   },
      { name: 'Dev',   email: 'dev@flat4b.local'   },  // guest who joins Goa trip
    ];
    const passwordHash = await bcrypt.hash('password123', 10);
    const userIds = {};

    for (const u of users) {
      const [existing] = await conn.query('SELECT id FROM users WHERE name = ?', [u.name]);
      if (existing.length) {
        userIds[u.name] = existing[0].id;
        console.log(`  User "${u.name}" already exists (id=${existing[0].id})`);
      } else {
        const [res] = await conn.query(
          'INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)',
          [u.name, u.email, passwordHash]
        );
        userIds[u.name] = res.insertId;
        console.log(`  Created user "${u.name}" (id=${res.insertId})`);
      }
    }

    // ── Group ──
    let groupId;
    const [existingGroup] = await conn.query('SELECT id FROM `groups` WHERE name = ?', ['Flat 4B']);
    if (existingGroup.length) {
      groupId = existingGroup[0].id;
      console.log(`  Group "Flat 4B" already exists (id=${groupId})`);
    } else {
      const [res] = await conn.query('INSERT INTO `groups` (name) VALUES (?)', ['Flat 4B']);
      groupId = res.insertId;
      console.log(`  Created group "Flat 4B" (id=${groupId})`);
    }

    // ── Memberships ──
    // Membership windows based on the assignment + CSV data:
    //   Aisha:  joined 2026-02-01 (first expense), still active
    //   Rohan:  joined 2026-02-01, still active
    //   Priya:  joined 2026-02-01, still active
    //   Meera:  joined 2026-02-01, left 2026-03-31 (farewell dinner 28-03)
    //   Sam:    joined 2026-04-08 (deposit date), still active
    //   Dev:    guest — no flat membership (appears in Goa trip expenses only)
    const memberships = [
      { name: 'Aisha', joinedAt: '2026-02-01', leftAt: null },
      { name: 'Rohan', joinedAt: '2026-02-01', leftAt: null },
      { name: 'Priya', joinedAt: '2026-02-01', leftAt: null },
      { name: 'Meera', joinedAt: '2026-02-01', leftAt: '2026-03-31' },
      { name: 'Sam',   joinedAt: '2026-04-08', leftAt: null },
    ];

    for (const m of memberships) {
      const uid = userIds[m.name];
      const [existing] = await conn.query(
        'SELECT id FROM group_members WHERE group_id = ? AND user_id = ?',
        [groupId, uid]
      );
      if (!existing.length) {
        await conn.query(
          'INSERT INTO group_members (group_id, user_id, joined_at, left_at) VALUES (?, ?, ?, ?)',
          [groupId, uid, m.joinedAt, m.leftAt]
        );
        console.log(`  Added "${m.name}" to Flat 4B (joined ${m.joinedAt}${m.leftAt ? ', left ' + m.leftAt : ''})`);
      }
    }

    // ── Exchange rate ──
    const [existingRate] = await conn.query(
      'SELECT id FROM exchange_rates WHERE currency_code = ? AND effective_date = ?',
      ['USD', '2026-01-01']
    );
    if (!existingRate.length) {
      await conn.query(
        'INSERT INTO exchange_rates (currency_code, rate_to_inr, effective_date) VALUES (?, ?, ?)',
        ['USD', 85.0000, '2026-01-01']
      );
      console.log('  Added exchange rate: 1 USD = ₹85 (effective 2026-01-01)');
    }

    await conn.commit();
    console.log('\nSeed complete.');
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

seed().catch(err => { console.error(err); process.exit(1); });
