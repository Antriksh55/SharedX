'use strict';

const express = require('express');
const pool    = require('../db/pool');
const auth    = require('../middleware/auth');

const router = express.Router({ mergeParams: true });

// POST /api/groups/:groupId/settlements
router.post('/', auth, async (req, res) => {
  try {
    const groupId = parseInt(req.params.groupId, 10);
    const { paidBy, paidTo, amount, currency = 'INR', settledDate, notes } = req.body;

    let amountInr = amount;
    if (currency !== 'INR') {
      const [[rate]] = await pool.query(
        'SELECT rate_to_inr FROM exchange_rates WHERE currency_code = ? ORDER BY effective_date DESC LIMIT 1',
        [currency]
      );
      if (!rate) return res.status(400).json({ error: `No exchange rate for ${currency}` });
      amountInr = Math.round(amount * rate.rate_to_inr * 100) / 100;
    }

    const [res2] = await pool.query(
      `INSERT INTO settlements (group_id, paid_by, paid_to, amount, currency, amount_inr, settled_date, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [groupId, paidBy, paidTo, amount, currency, amountInr, settledDate, notes || '']
    );
    res.status(201).json({ id: res2.insertId });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/groups/:groupId/settlements
router.get('/', auth, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT s.*, pb.name AS paid_by_name, pt.name AS paid_to_name
       FROM settlements s
       JOIN users pb ON pb.id = s.paid_by
       JOIN users pt ON pt.id = s.paid_to
       WHERE s.group_id = ?
       ORDER BY s.settled_date DESC`,
      [req.params.groupId]
    );
    res.json(rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
