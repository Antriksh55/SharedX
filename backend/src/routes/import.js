'use strict';

const express  = require('express');
const { memoryStorage, MulterError } = require('multer');
const multer   = require('multer');
const pool     = require('../db/pool');
const auth     = require('../middleware/auth');
const { analyzeImport, parseCSV, ANOMALY } = require('../utils/csvImporter');

const router = express.Router({ mergeParams: true });
const upload = multer({ storage: memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function loadContext(conn, groupId) {
  const [users]     = await conn.query('SELECT id, name FROM users');
  const [rates]     = await conn.query('SELECT currency_code, rate_to_inr FROM exchange_rates');
  const [members]   = await conn.query(
    'SELECT user_id AS userId, joined_at AS joinedAt, left_at AS leftAt FROM group_members WHERE group_id = ?',
    [groupId]
  );
  return { knownUsers: users, exchangeRates: rates, memberships: members, groupId };
}

function summaryStats(result) {
  const counts = {};
  for (const a of result.anomalies) {
    counts[a.type] = (counts[a.type] || 0) + 1;
  }
  return {
    totalRows:      result.expenses.length + result.settlements.length + result.rejectedRows.length,
    expensesReady:  result.expenses.filter(e => !e.isVoided).length,
    voidedExpenses: result.expenses.filter(e => e.isVoided).length,
    settlements:    result.settlements.length,
    rejectedRows:   result.rejectedRows.length,
    anomalyCount:   result.anomalies.length,
    anomalyBreakdown: counts,
  };
}

// ---------------------------------------------------------------------------
// POST /api/groups/:groupId/import/preview
// Upload CSV, run analysis, return anomaly list + planned expenses — NO writes.
// ---------------------------------------------------------------------------
router.post('/preview', auth, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    const groupId = parseInt(req.params.groupId, 10);
    const text    = req.file.buffer.toString('utf8');
    const rows    = parseCSV(text);

    const conn    = await pool.getConnection();
    const context = await loadContext(conn, groupId);
    conn.release();

    const result = analyzeImport(rows, context);

    res.json({
      message: 'Preview complete — no data written.',
      summary: summaryStats(result),
      anomalies: result.anomalies,
      plannedExpenses: result.expenses.map(e => ({
        rowNumber:   e.rowNumber,
        description: e.description,
        paidBy:      e.paidByName,
        amount:      e.amount,
        currency:    e.currency,
        amountInr:   e.amountInr,
        date:        e.expenseDate,
        splitType:   e.splitType,
        splits:      e.splits,
        isVoided:    e.isVoided,
      })),
      plannedSettlements: result.settlements.map(s => ({
        rowNumber: s.rowNumber,
        paidBy:    s.paidByName,
        paidTo:    s.paidToName,
        amount:    s.amount,
        currency:  s.currency,
        amountInr: s.amountInr,
        date:      s.settledDate,
      })),
      rejectedRows: result.rejectedRows,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// POST /api/groups/:groupId/import/commit
// Re-analyze + write everything in a single transaction.
// Creates an import_batch + import_anomaly rows, then all expenses/settlements.
// ---------------------------------------------------------------------------
router.post('/commit', auth, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    const groupId = parseInt(req.params.groupId, 10);
    const text    = req.file.buffer.toString('utf8');
    const rows    = parseCSV(text);

    const conn    = await pool.getConnection();
    const context = await loadContext(conn, groupId);
    const result  = analyzeImport(rows, context);

    await conn.beginTransaction();
    try {
      // 1. Create import batch
      const [batchRes] = await conn.query(
        'INSERT INTO import_batches (group_id, filename, imported_by, status) VALUES (?, ?, ?, ?)',
        [groupId, req.file.originalname, req.user.id, 'pending_review']
      );
      const batchId = batchRes.insertId;

      // 2. Write anomalies
      for (const a of result.anomalies) {
        await conn.query(
          `INSERT INTO import_anomalies
             (import_batch_id, row_number, raw_row, anomaly_type, description, severity, suggested_action)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [batchId, a.rowNumber, a.rawRow, a.type, a.description, a.severity, a.suggestedAction]
        );
      }

      // 3. Write expenses + splits
      for (const e of result.expenses) {
        const [expRes] = await conn.query(
          `INSERT INTO expenses
             (group_id, description, paid_by, amount, currency, amount_inr, expense_date,
              split_type, notes, is_voided, import_batch_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            groupId, e.description, e.paidById, e.amount, e.currency, e.amountInr,
            e.expenseDate, e.splitType, e.notes, e.isVoided ? 1 : 0, batchId,
          ]
        );
        const expenseId = expRes.insertId;

        // Update anomaly rows that reference this expense
        await conn.query(
          'UPDATE import_anomalies SET resolved_expense_id = ? WHERE import_batch_id = ? AND row_number = ?',
          [expenseId, batchId, e.rowNumber]
        );

        // Write splits (skip for voided expenses — no splits to calculate)
        if (!e.isVoided) {
          for (const s of e.splits) {
            await conn.query(
              'INSERT INTO expense_splits (expense_id, user_id, share_value, amount_owed) VALUES (?, ?, ?, ?)',
              [expenseId, s.userId, s.shareValue ?? null, s.amountOwed]
            );
          }
        }
      }

      // 4. Write settlements
      for (const s of result.settlements) {
        const [settRes] = await conn.query(
          `INSERT INTO settlements
             (group_id, paid_by, paid_to, amount, currency, amount_inr, settled_date, notes, import_batch_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            groupId, s.paidById, s.paidToId, s.amount, s.currency, s.amountInr,
            s.settledDate, s.notes, batchId,
          ]
        );
        await conn.query(
          'UPDATE import_anomalies SET resolved_settlement_id = ? WHERE import_batch_id = ? AND row_number = ?',
          [settRes.insertId, batchId, s.rowNumber]
        );
      }

      await conn.commit();
      res.json({
        message: 'Import committed. Batch is pending_review — Meera can approve or reject.',
        batchId,
        summary: summaryStats(result),
      });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// GET /api/groups/:groupId/import/:batchId/report
// Full import report: batch metadata + all anomalies + created records.
// ---------------------------------------------------------------------------
router.get('/:batchId/report', auth, async (req, res) => {
  try {
    const { groupId, batchId } = req.params;

    const [[batch]] = await pool.query(
      `SELECT ib.*, u.name AS imported_by_name
       FROM import_batches ib
       JOIN users u ON u.id = ib.imported_by
       WHERE ib.id = ? AND ib.group_id = ?`,
      [batchId, groupId]
    );
    if (!batch) return res.status(404).json({ error: 'Batch not found' });

    const [anomalies] = await pool.query(
      `SELECT ia.*, e.description AS expense_desc, s.notes AS settlement_notes
       FROM import_anomalies ia
       LEFT JOIN expenses    e ON e.id = ia.resolved_expense_id
       LEFT JOIN settlements s ON s.id = ia.resolved_settlement_id
       WHERE ia.import_batch_id = ?
       ORDER BY ia.row_number, ia.id`,
      [batchId]
    );

    const [expenses] = await pool.query(
      `SELECT e.*, u.name AS paid_by_name
       FROM expenses e
       JOIN users u ON u.id = e.paid_by
       WHERE e.import_batch_id = ?`,
      [batchId]
    );

    const [settlements] = await pool.query(
      `SELECT s.*, pb.name AS paid_by_name, pt.name AS paid_to_name
       FROM settlements s
       JOIN users pb ON pb.id = s.paid_by
       JOIN users pt ON pt.id = s.paid_to
       WHERE s.import_batch_id = ?`,
      [batchId]
    );

    // Severity counts
    const severityCounts = anomalies.reduce((acc, a) => {
      acc[a.severity] = (acc[a.severity] || 0) + 1;
      return acc;
    }, {});

    res.json({
      batch,
      summary: {
        anomalyCount:  anomalies.length,
        severityCounts,
        expensesCreated:    expenses.length,
        settlementsCreated: settlements.length,
      },
      anomalies,
      expenses,
      settlements,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// GET /api/groups/:groupId/import
// List all import batches for this group.
// ---------------------------------------------------------------------------
router.get('/', auth, async (req, res) => {
  try {
    const [batches] = await pool.query(
      `SELECT ib.*, u.name AS imported_by_name,
              COUNT(ia.id) AS anomaly_count
       FROM import_batches ib
       JOIN users u ON u.id = ib.imported_by
       LEFT JOIN import_anomalies ia ON ia.import_batch_id = ib.id
       WHERE ib.group_id = ?
       GROUP BY ib.id
       ORDER BY ib.imported_at DESC`,
      [req.params.groupId]
    );
    res.json(batches);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// PATCH /api/groups/:groupId/import/:batchId/approve
// Approve or reject a batch. On rejection: void all expenses, delete settlements.
// ---------------------------------------------------------------------------
router.patch('/:batchId/approve', auth, async (req, res) => {
  try {
    const { groupId, batchId } = req.params;
    const { action } = req.body; // 'approve' | 'reject'

    if (!['approve', 'reject'].includes(action)) {
      return res.status(400).json({ error: 'action must be "approve" or "reject"' });
    }

    const [[batch]] = await pool.query(
      'SELECT * FROM import_batches WHERE id = ? AND group_id = ?',
      [batchId, groupId]
    );
    if (!batch) return res.status(404).json({ error: 'Batch not found' });
    if (batch.status !== 'pending_review') {
      return res.status(400).json({ error: `Batch is already "${batch.status}"` });
    }

    const newStatus = action === 'approve' ? 'approved' : 'rejected';
    const conn = await pool.getConnection();

    await conn.beginTransaction();
    try {
      await conn.query(
        'UPDATE import_batches SET status = ? WHERE id = ?',
        [newStatus, batchId]
      );

      // Mark anomalies as approved/rejected
      await conn.query(
        'UPDATE import_anomalies SET approved_by = ?, approved_at = NOW() WHERE import_batch_id = ?',
        [req.user.id, batchId]
      );

      if (action === 'reject') {
        // Soft-delete expenses (is_voided = TRUE) — keeps audit trail
        await conn.query(
          'UPDATE expenses SET is_voided = TRUE WHERE import_batch_id = ?',
          [batchId]
        );
        // Hard-delete settlements — no is_voided on settlements (see DECISIONS.md D13)
        await conn.query(
          'DELETE FROM settlements WHERE import_batch_id = ?',
          [batchId]
        );
        // Log final_action on all anomaly rows
        await conn.query(
          `UPDATE import_anomalies
           SET final_action = 'Batch rejected — expenses voided, settlements deleted'
           WHERE import_batch_id = ?`,
          [batchId]
        );
      } else {
        await conn.query(
          `UPDATE import_anomalies SET final_action = 'Batch approved' WHERE import_batch_id = ?`,
          [batchId]
        );
      }

      await conn.commit();
      res.json({ message: `Batch ${batchId} ${newStatus}.`, batchId, status: newStatus });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
