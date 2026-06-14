'use strict';

const express = require('express');
const pool    = require('../db/pool');
const auth    = require('../middleware/auth');
const { equalSplit, unequalSplit, percentageSplit, shareSplit, normalisePercentages }
  = require('../utils/splitCalculator');
const { computeGroupBalances } = require('../utils/balanceCalculator');

const router = express.Router({ mergeParams: true });

// ---------------------------------------------------------------------------
// POST /api/groups/:groupId/expenses  — create an expense
// ---------------------------------------------------------------------------
router.post('/', auth, async (req, res) => {
  try {
    const groupId = parseInt(req.params.groupId, 10);
    const { description, paidBy, amount, currency = 'INR', expenseDate, splitType, splitDetails, notes } = req.body;

    // Resolve exchange rate
    let amountInr = amount;
    if (currency !== 'INR') {
      const [[rate]] = await pool.query(
        'SELECT rate_to_inr FROM exchange_rates WHERE currency_code = ? ORDER BY effective_date DESC LIMIT 1',
        [currency]
      );
      if (!rate) return res.status(400).json({ error: `No exchange rate for ${currency}` });
      amountInr = Math.round(amount * rate.rate_to_inr * 100) / 100;
    }

    // Compute splits
    let splits = [];
    const participants = splitDetails.map(s => s.userId);

    if (splitType === 'equal') {
      splits = equalSplit(amountInr, participants);
    } else if (splitType === 'unequal') {
      splits = unequalSplit(amountInr, splitDetails);
    } else if (splitType === 'percentage') {
      const { normalised, correction } = normalisePercentages(splitDetails.map(s => s.percentage));
      const normDetails = splitDetails.map((s, i) => ({ userId: s.userId, percentage: normalised[i] }));
      splits = percentageSplit(amountInr, normDetails);
    } else if (splitType === 'share') {
      splits = shareSplit(amountInr, splitDetails);
    } else {
      return res.status(400).json({ error: `Unknown splitType "${splitType}"` });
    }

    const conn = await pool.getConnection();
    await conn.beginTransaction();
    try {
      const [eRes] = await conn.query(
        `INSERT INTO expenses (group_id, description, paid_by, amount, currency, amount_inr, expense_date, split_type, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [groupId, description, paidBy, amount, currency, amountInr, expenseDate, splitType, notes || '']
      );
      const expenseId = eRes.insertId;
      for (const s of splits) {
        const shareVal = splitType !== 'equal'
          ? (splitDetails.find(d => d.userId === s.userId)?.percentage
            ?? splitDetails.find(d => d.userId === s.userId)?.shares
            ?? null)
          : null;
        await conn.query(
          'INSERT INTO expense_splits (expense_id, user_id, share_value, amount_owed) VALUES (?, ?, ?, ?)',
          [expenseId, s.userId, shareVal, s.amountOwed]
        );
      }
      await conn.commit();
      res.status(201).json({ id: expenseId });
    } catch (e) { await conn.rollback(); throw e; }
    finally { conn.release(); }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/groups/:groupId/expenses
router.get('/', auth, async (req, res) => {
  try {
    const [expenses] = await pool.query(
      `SELECT e.*, u.name AS paid_by_name
       FROM expenses e JOIN users u ON u.id = e.paid_by
       WHERE e.group_id = ? AND e.is_voided = FALSE
       ORDER BY e.expense_date DESC`,
      [req.params.groupId]
    );
    res.json(expenses);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/groups/:groupId/expenses/:expenseId
router.get('/:expenseId', auth, async (req, res) => {
  try {
    const [[expense]] = await pool.query(
      `SELECT e.*, u.name AS paid_by_name
       FROM expenses e JOIN users u ON u.id = e.paid_by
       WHERE e.id = ? AND e.group_id = ?`,
      [req.params.expenseId, req.params.groupId]
    );
    if (!expense) return res.status(404).json({ error: 'Expense not found' });

    const [splits] = await pool.query(
      `SELECT es.*, u.name FROM expense_splits es JOIN users u ON u.id = es.user_id
       WHERE es.expense_id = ?`,
      [req.params.expenseId]
    );
    res.json({ ...expense, splits });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// DELETE /api/groups/:groupId/expenses/:expenseId  (soft delete)
router.delete('/:expenseId', auth, async (req, res) => {
  try {
    await pool.query('UPDATE expenses SET is_voided = TRUE WHERE id = ? AND group_id = ?',
      [req.params.expenseId, req.params.groupId]);
    res.json({ message: 'Expense voided' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/groups/:groupId/balances  — group-wide + settle-up list
router.get('/../balances', auth, async (req, res) => {
  try {
    const groupId = parseInt(req.params.groupId, 10);

    const [expenses] = await pool.query(
      `SELECT e.id AS expenseId, e.paid_by AS paidById, e.amount_inr AS amountInr
       FROM expenses e WHERE e.group_id = ? AND e.is_voided = FALSE`,
      [groupId]
    );
    for (const e of expenses) {
      const [splits] = await pool.query(
        'SELECT user_id AS userId, amount_owed AS amountOwed FROM expense_splits WHERE expense_id = ?',
        [e.expenseId]
      );
      e.splits = splits;
    }

    const [settlements] = await pool.query(
      'SELECT paid_by AS paidById, paid_to AS paidToId, amount_inr AS amountInr FROM settlements WHERE group_id = ?',
      [groupId]
    );

    const { netBalances, settleUp } = computeGroupBalances(expenses, settlements);

    // Attach user names
    const [users] = await pool.query('SELECT id, name FROM users');
    const nameMap = Object.fromEntries(users.map(u => [u.id, u.name]));

    const balancesWithNames = Object.entries(netBalances).map(([userId, balance]) => ({
      userId: parseInt(userId), name: nameMap[userId] || userId, balance,
    }));

    const settleUpWithNames = settleUp.map(t => ({
      from: nameMap[t.fromUserId], fromUserId: t.fromUserId,
      to:   nameMap[t.toUserId],   toUserId:   t.toUserId,
      amount: t.amount,
    }));

    res.json({ balances: balancesWithNames, settleUp: settleUpWithNames });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/groups/:groupId/balances/:userId  — individual drill-down (Rohan's request)
router.get('/../balances/:userId', auth, async (req, res) => {
  try {
    const { groupId, userId } = req.params;

    // All expenses where this user is involved (paid or in split)
    const [splits] = await pool.query(
      `SELECT e.id, e.description, e.expense_date, e.amount_inr AS totalInr,
              u.name AS paid_by_name, e.paid_by AS paid_by_id,
              es.amount_owed
       FROM expense_splits es
       JOIN expenses e ON e.id = es.expense_id
       JOIN users u ON u.id = e.paid_by
       WHERE es.user_id = ? AND e.group_id = ? AND e.is_voided = FALSE
       ORDER BY e.expense_date DESC`,
      [userId, groupId]
    );

    const [paid] = await pool.query(
      `SELECT e.id, e.description, e.expense_date, e.amount_inr AS totalInr
       FROM expenses e
       WHERE e.paid_by = ? AND e.group_id = ? AND e.is_voided = FALSE
       ORDER BY e.expense_date DESC`,
      [userId, groupId]
    );

    res.json({
      userId: parseInt(userId),
      expensesOwed: splits,    // every expense where this person owes something
      expensesPaid: paid,      // every expense this person paid for
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
