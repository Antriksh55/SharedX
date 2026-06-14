'use strict';

const express = require('express');
const pool    = require('../db/pool');
const auth    = require('../middleware/auth');

const router = express.Router();

// POST /api/groups
router.post('/', auth, async (req, res) => {
  try {
    const { name } = req.body;
    if (!name) return res.status(400).json({ error: 'name required' });

    const conn = await pool.getConnection();
    await conn.beginTransaction();
    try {
      const [g] = await conn.query('INSERT INTO `groups` (name) VALUES (?)', [name]);
      const groupId = g.insertId;
      // Creator auto-joins
      await conn.query(
        'INSERT INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, CURDATE())',
        [groupId, req.user.id]
      );
      await conn.commit();
      res.status(201).json({ id: groupId, name });
    } catch (e) { await conn.rollback(); throw e; }
    finally { conn.release(); }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/groups
router.get('/', auth, async (req, res) => {
  try {
    const [groups] = await pool.query(
      `SELECT g.* FROM \`groups\` g
       JOIN group_members gm ON gm.group_id = g.id
       WHERE gm.user_id = ? AND gm.left_at IS NULL`,
      [req.user.id]
    );
    res.json(groups);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/groups/:id
router.get('/:id', auth, async (req, res) => {
  try {
    const [[group]] = await pool.query('SELECT * FROM `groups` WHERE id = ?', [req.params.id]);
    if (!group) return res.status(404).json({ error: 'Group not found' });

    const [members] = await pool.query(
      `SELECT gm.*, u.name, u.email
       FROM group_members gm JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id = ? ORDER BY gm.joined_at`,
      [req.params.id]
    );
    res.json({ ...group, members });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/groups/:id/members
router.post('/:id/members', auth, async (req, res) => {
  try {
    const { userId, joinedAt } = req.body;
    await pool.query(
      'INSERT INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)',
      [req.params.id, userId, joinedAt || new Date().toISOString().slice(0, 10)]
    );
    res.status(201).json({ message: 'Member added' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// DELETE /api/groups/:id/members/:userId
router.delete('/:id/members/:userId', auth, async (req, res) => {
  try {
    const { leftAt } = req.body;
    await pool.query(
      'UPDATE group_members SET left_at = ? WHERE group_id = ? AND user_id = ? AND left_at IS NULL',
      [leftAt || new Date().toISOString().slice(0, 10), req.params.id, req.params.userId]
    );
    res.json({ message: 'Member removed' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
