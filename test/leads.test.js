import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';
import { createMailer } from '../server/lib/mailer.js';
import { openDb } from '../server/db.js';

test('health check responds', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
  await t.close();
});

test('enquiry form creates a lead and sends a thank-you email', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/leads', {
    method: 'POST',
    body: { name: 'Test Person', email: 'test@mail.example', message: 'Hello' },
  });
  assert.equal(res.status, 201);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  await t.close();
});

test('enquiry form rejects a missing email', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/leads', { method: 'POST', body: { name: 'A', message: 'Hi' } });
  assert.equal(res.status, 400);
  await t.close();
});

test('admin can list leads', async () => {
  const t = await startTestServer();
  addUser(t.db, { id: 1, role: 'admin', team: 'sales' });
  await t.request('/api/leads', { method: 'POST', body: { name: 'A', email: 'a@mail.example', message: 'Hi' } });
  const res = await t.request('/api/leads', { userId: 1 });
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 1);
  await t.close();
});

test('today counter reads persisted leads after the API restarts', async () => {
  const originalTimezone = process.env.TZ;
  process.env.TZ = 'UTC';
  const clock = () => new Date('2026-06-12T03:30:00.000Z');
  let first;
  let restarted;
  try {
    first = await startTestServer({ clock });
    const insertLead = first.db.prepare(
      'INSERT INTO leads (name, email, message, created_at) VALUES (?, ?, ?, ?)',
    );
    insertLead.run('Today', 'today@mail.example', 'Hello', '2026-06-11T18:30:00.000Z');
    insertLead.run('Yesterday', 'yesterday@mail.example', 'Hello', '2026-06-11T18:29:59.999Z');
    insertLead.run('Tomorrow', 'tomorrow@mail.example', 'Hello', '2026-06-12T18:30:00.000Z');
    const db = first.db;
    await first.close();
    first = null;

    restarted = await startTestServer({ db, clock });
    const res = await restarted.request('/api/stats');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { leadsToday: 1 });
  } finally {
    if (first) await first.close();
    if (restarted) await restarted.close();
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
  }
});

test('leads list uses a constant number of queries and includes owner and note counts', async () => {
  let prepareCount = 0;
  const t = await startTestServer({ onPrepare: () => { prepareCount += 1; } });
  try {
    addUser(t.db, { id: 1, role: 'manager', team: 'sales' });
    addUser(t.db, { id: 2, role: 'member', team: 'sales' });
    const insertLead = t.db.prepare(
      'INSERT INTO leads (name, email, message, team, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const first = insertLead.run('First', 'first@mail.example', 'Hello', 'sales', 2, '2026-01-01T00:00:00.000Z').lastInsertRowid;
    insertLead.run('Second', 'second@mail.example', 'Hello', 'sales', null, '2026-01-02T00:00:00.000Z');
    insertLead.run('Third', 'third@mail.example', 'Hello', 'sales', 2, '2026-01-03T00:00:00.000Z');
    t.db.prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)').run(
      first,
      1,
      'Follow up',
      'Follow up',
    );

    prepareCount = 0;
    const res = await t.request('/api/leads', { userId: 1 });
    assert.equal(res.status, 200);
    assert.equal(prepareCount, 2);
    assert.deepEqual(
      res.body.map(({ name, owner_name, notes_count }) => ({ name, owner_name, notes_count })),
      [
        { name: 'Third', owner_name: 'User 2', notes_count: 0 },
        { name: 'Second', owner_name: null, notes_count: 0 },
        { name: 'First', owner_name: 'User 2', notes_count: 1 },
      ],
    );
  } finally {
    await t.close();
  }
});

test('team users cannot list, view, or add notes to another team lead', async () => {
  const t = await startTestServer();
  try {
    addUser(t.db, { id: 1, role: 'manager', team: 'sales' });
    addUser(t.db, { id: 2, role: 'manager', team: 'accounts' });
    addUser(t.db, { id: 3, role: 'admin', team: 'sales' });
    const insertLead = t.db.prepare(
      'INSERT INTO leads (name, email, message, team) VALUES (?, ?, ?, ?)',
    );
    const salesLead = insertLead.run('Sales', 'sales@mail.example', 'Hello', 'sales').lastInsertRowid;
    const accountsLead = insertLead.run('Accounts', 'accounts@mail.example', 'Hello', 'accounts').lastInsertRowid;

    const salesList = await t.request('/api/leads', { userId: 1 });
    assert.deepEqual(salesList.body.map((lead) => lead.name), ['Sales']);
    assert.equal((await t.request(`/api/leads/${accountsLead}`, { userId: 1 })).status, 404);
    assert.equal(
      (await t.request(`/api/leads/${accountsLead}/notes`, {
        method: 'POST',
        body: { text: 'Unauthorized note' },
        userId: 1,
      })).status,
      404,
    );

    const adminList = await t.request('/api/leads', { userId: 3 });
    assert.deepEqual(new Set(adminList.body.map((lead) => lead.name)), new Set(['Sales', 'Accounts']));
    assert.equal((await t.request(`/api/leads/${accountsLead}`, { userId: 3 })).status, 200);
    assert.equal((await t.request(`/api/leads/${salesLead}`, { userId: 1 })).status, 200);
  } finally {
    await t.close();
  }
});

test('repeated concurrent enquiry submissions create one lead and send one thank-you', async () => {
  const t = await startTestServer();
  try {
    const body = {
      name: 'Duplicate Person',
      email: 'duplicate@mail.example',
      message: 'Hello',
      submission_id: 'submission-123',
    };
    const responses = await Promise.all([
      t.request('/api/leads', { method: 'POST', body }),
      t.request('/api/leads', { method: 'POST', body }),
    ]);

    assert.deepEqual(responses.map((res) => res.status).sort(), [200, 201]);
    assert.equal(responses[0].body.id, responses[1].body.id);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
    assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  } finally {
    await t.close();
  }
});

test('failed outbox enqueue rolls back lead and idempotency key so a retry succeeds once', async () => {
  const db = openDb();
  const baseMailer = createMailer(db, { delayMs: 0 });
  const mailer = {
    ...baseMailer,
    enqueue(message) {
      baseMailer.enqueue(message);
      if (this.failNextEnqueue) {
        this.failNextEnqueue = false;
        throw new Error('Simulated outbox failure');
      }
    },
    failNextEnqueue: true,
  };
  const t = await startTestServer({ db, mailer });
  try {
    const body = {
      name: 'Retry Person',
      email: 'retry@mail.example',
      message: 'Please contact me',
      submission_id: 'retry-submission',
    };
    const failed = await t.request('/api/leads', { method: 'POST', body });
    assert.equal(failed.status, 500);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lead_submissions').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 0);

    const retried = await t.request('/api/leads', { method: 'POST', body });
    assert.equal(retried.status, 201);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lead_submissions').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);

    const duplicate = await t.request('/api/leads', { method: 'POST', body });
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.body.id, retried.body.id);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  } finally {
    await t.close();
    db.close();
  }
});
