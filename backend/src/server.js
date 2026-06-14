'use strict';

require('dotenv').config();
const express    = require('express');
const cors       = require('cors');
const path       = require('path');

const authRoutes       = require('./routes/auth');
const groupRoutes      = require('./routes/groups');
const expenseRoutes    = require('./routes/expenses');
const settlementRoutes = require('./routes/settlements');
const importRoutes     = require('./routes/import');

const app  = express();
const PORT = process.env.PORT || 4000;

app.use(cors());
app.use(express.json());

// ── API routes ──
app.use('/api/auth',                        authRoutes);
app.use('/api/groups',                      groupRoutes);
app.use('/api/groups/:groupId/expenses',    expenseRoutes);
app.use('/api/groups/:groupId/settlements', settlementRoutes);
app.use('/api/groups/:groupId/import',      importRoutes);

// Balances routes are mounted on the expenses router (see expenses.js /../balances)
// Re-mount directly here for cleaner URL
const balancesRouter = require('./routes/expenses');
app.use('/api/groups/:groupId', balancesRouter);

app.get('/api/health', (_, res) => res.json({ status: 'ok' }));

// ── Serve React frontend in production ──
if (process.env.NODE_ENV === 'production') {
  const frontendPath = path.join(__dirname, '../../frontend/dist');
  app.use(express.static(frontendPath));
  app.get('*', (req, res) => {
    if (req.path.startsWith('/api')) return res.status(404).json({ error: 'Not found' });
    res.sendFile(path.join(frontendPath, 'index.html'));
  });
}

app.listen(PORT, () => console.log(`Server running on port ${PORT}`));

module.exports = app;
