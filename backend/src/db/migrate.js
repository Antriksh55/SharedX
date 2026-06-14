'use strict';

const mysql = require('mysql2/promise');
const fs    = require('fs');
const path  = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });

async function migrate() {
  // Connect without a database selected so we can CREATE it
  const conn = await mysql.createConnection({
    host:     process.env.DB_HOST     || 'localhost',
    port:     parseInt(process.env.DB_PORT || '3306', 10),
    user:     process.env.DB_USER     || 'root',
    password: process.env.DB_PASSWORD || '',
    multipleStatements: true,
  });

  const dbName = process.env.DB_NAME || 'shared_expenses';
  console.log(`Creating database "${dbName}" if it does not exist...`);
  await conn.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\``);
  await conn.query(`USE \`${dbName}\``);

  console.log('Applying schema.sql...');
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');

  // Split on ; and run each statement individually (multipleStatements can be tricky with DDL)
  const statements = sql
    .split(';')
    .map(s => s.trim())
    .filter(s => s && !s.startsWith('--'));

  for (const stmt of statements) {
    await conn.query(stmt);
  }

  console.log('Migration complete.');
  await conn.end();
}

migrate().catch(err => { console.error(err); process.exit(1); });
