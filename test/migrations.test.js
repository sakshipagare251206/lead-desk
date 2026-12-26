import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb, migrate } from '../server/db.js';
import { startTestServer } from './helpers.js';

test('migrations preserve legacy notes and duplicate submission rows', async () => {
  const db = openDb();
  let t;
  try {
    db.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    const markApplied = db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)');
    for (const name of ['001_init.sql', '002_notes.sql']) {
      db.exec(readFileSync(new URL(`../server/migrations/${name}`, import.meta.url), 'utf8'));
      markApplied.run(name, '2026-01-01T00:00:00.000Z');
    }

    db.prepare('INSERT INTO users (id, name, email, role, team) VALUES (1, ?, ?, ?, ?)').run(
      'Manager',
      'manager@mail.example',
      'manager',
      'sales',
    );
    const leadId = db
      .prepare('INSERT INTO leads (name, email, message) VALUES (?, ?, ?)')
      .run('Lead', 'lead@mail.example', 'Hello').lastInsertRowid;
    db.prepare('INSERT INTO notes (lead_id, author_id, body) VALUES (?, 1, ?)').run(leadId, 'Existing customer notes');
    const insertDuplicate = db.prepare(
      'INSERT INTO leads (name, email, message, submission_id) VALUES (?, ?, ?, ?)',
    );
    insertDuplicate.run('Duplicate one', 'one@mail.example', 'Hello', 'legacy-key');
    insertDuplicate.run('Duplicate two', 'two@mail.example', 'Hello', 'legacy-key');

    migrate(db);
    t = await startTestServer({ db });
    const res = await t.request(`/api/leads/${leadId}`, { userId: 1 });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.notes.map((note) => note.text), ['Existing customer notes']);
    assert.equal(db.prepare('SELECT body FROM notes WHERE lead_id = ?').get(leadId).body, 'Existing customer notes');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads WHERE submission_id = ?').get('legacy-key').n, 2);
    assert.equal(
      db.prepare('SELECT lead_id FROM lead_submissions WHERE submission_id = ?').get('legacy-key').lead_id,
      db.prepare('SELECT MIN(id) AS id FROM leads WHERE submission_id = ?').get('legacy-key').id,
    );
  } finally {
    if (t) await t.close();
    db.close();
  }
});
