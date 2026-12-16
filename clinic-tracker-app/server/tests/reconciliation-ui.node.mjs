import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { chromium } from 'playwright-core';
import { initReconciliation, reconciliationRouter } from '../reconciliation.js';

test('built review UI links a staged identity and imports its event without page errors', { timeout: 45000 }, async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../database/schema.sql', import.meta.url), 'utf8'));
  initReconciliation(db);
  db.prepare('INSERT INTO ReconcileMaster VALUES(?,?,?,?,?,?)').run('master', 'EXAMPLE, Mary', '1990-01-01', '45826 Perdaman Ceres', 2, '{}');
  db.prepare('INSERT INTO ReconcileIdentity(IdentityKey,SourceName,DOB,Queue,MasterKey) VALUES(?,?,?,?,?)').run('identity', 'EXAMPLE, Marie', '1990-01-01', 'REVIEW_MATCH', 'master');
  db.prepare('INSERT INTO ReconcileCandidate VALUES(?,?,?,?)').run('identity', 'master', .9, 'Name variant; DOB agrees');
  db.prepare('INSERT INTO ReconcileSource(SourceKey,Source,Sheet,RowNumber,Disposition,IdentityKey,RawJSON) VALUES(?,?,?,?,?,?,?)').run('event', 'AOD', 'AODS', 3, 'STAGED', 'identity', JSON.stringify({ Date: '16/12/2026', 'Type of test': 'Random', BAC: 0, 'Oral result': 'Negative' }));
  const app = express();
  app.use(express.json());
  app.get('/api/auth/config', (req,res) => res.json({ secureLogin: false }));
  app.get('/api/lookups', (req,res) => res.json({ sexes: [], workerTypes: [], testTypes: [], config: [] }));
  app.use('/api/reconciliation', reconciliationRouter(db, (req,res,next) => {
    if (req.headers.authorization !== 'Bearer test-review') return res.status(401).json({ error: 'Sign in to review imported data' });
    req.user = { userId: null }; next();
  }));
  app.use('/api', (req,res) => res.json({}));
  const dist = fileURLToPath(new URL('../../dist/', import.meta.url));
  app.use(express.static(dist));
  app.get('*', (req,res) => res.sendFile(dist + 'index.html'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(10000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem('aod_token', 'test-review'));
    await page.goto(`http://127.0.0.1:${server.address().port}/reconciliation`);
    await page.getByRole('heading', { name: 'Historical data review' }).waitFor();
    await page.getByRole('button', { name: 'Review', exact: true }).click();
    await page.getByLabel('Master candidate').selectOption('master');
    await page.getByRole('button', { name: 'Use master identity' }).click();
    await page.getByText(/Status: RESOLVED/).waitFor();
    await page.getByRole('button', { name: 'Inspect record' }).click();
    await page.getByRole('button', { name: 'Import into clinical history' }).click();
    await page.getByText(/AOD · AODS · row 3 · IMPORTED/).waitFor();
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM AODTest').get().n, 1);
    assert.equal(db.prepare('SELECT FullName FROM Person').get().FullName, 'EXAMPLE, Mary');
    assert.deepEqual(errors, []);
    const unauthorized = await browser.newPage();
    unauthorized.setDefaultTimeout(10000);
    unauthorized.setDefaultNavigationTimeout(10000);
    await unauthorized.goto(`http://127.0.0.1:${server.address().port}/reconciliation`);
    await unauthorized.getByRole('alert').filter({ hasText: 'Sign in to review imported data' }).waitFor();
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); db.close(); }
});
