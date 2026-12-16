import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { initReconciliation, reconciliationRouter } from '../reconciliation.js';

const db = new DatabaseSync(':memory:');
db.exec(readFileSync(new URL('../database/schema.sql', import.meta.url), 'utf8'));
initReconciliation(db);
db.prepare('INSERT INTO ReconcileMaster VALUES(?,?,?,?,?,?)').run('master', 'EXAMPLE, Mary', '1990-01-01', '45826 Perdaman Ceres', 2, '{}');
db.prepare('INSERT INTO ReconcileIdentity(IdentityKey,SourceName,DOB,Queue,MasterKey) VALUES(?,?,?,?,?)').run('identity', 'EXAMPLE, Marie', '1990-01-01', 'REVIEW_MATCH', 'master');
db.prepare('INSERT INTO ReconcileCandidate VALUES(?,?,?,?)').run('identity', 'master', .9, 'Name variant; DOB agrees');
db.prepare('INSERT INTO ReconcileSource(SourceKey,Source,Sheet,RowNumber,Disposition,IdentityKey,RawJSON) VALUES(?,?,?,?,?,?,?)').run('event', 'AOD', 'AODS', 3, 'STAGED', 'identity', JSON.stringify({ Date: '16/12/2026', 'Type of test': 'Random', BAC: 0, 'Oral result': 'Negative' }));
const app = express();
app.use(express.json());
app.use((req,res,next) => { console.log('Fixture request', req.method, req.url); res.on('finish', () => console.log('Fixture response', res.statusCode)); next(); });
app.get('/api/auth/config', (req,res) => res.json({ secureLogin: false }));
app.get('/api/lookups', (req,res) => res.json({ sexes: [], workerTypes: [], testTypes: [], config: [] }));
app.use('/api/reconciliation', reconciliationRouter(db, (req,res,next) => {
  if (req.headers.authorization !== 'Bearer synthetic-review-session') return res.status(401).json({ error: 'Synthetic test session required' });
  req.user = { userId: null }; next();
}));
app.use('/api', (req,res) => res.json({}));
const dist = fileURLToPath(new URL('../../dist/', import.meta.url));
app.use(express.static(dist));
app.get('*', (req,res) => res.sendFile(dist + 'index.html'));
app.listen(8196, '127.0.0.1', () => console.log('Synthetic-only review fixture ready on port 8196'));
