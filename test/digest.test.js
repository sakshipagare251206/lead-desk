import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

test('digest includes the full previous IST day, including late-night leads', async () => {
  const originalTimezone = process.env.TZ;
  process.env.TZ = 'UTC';
  const t = await startTestServer({ clock: () => new Date('2026-06-12T03:30:00.000Z') });
  try {
    const insertLead = t.db.prepare(
      'INSERT INTO leads (name, email, message, created_at) VALUES (?, ?, ?, ?)',
    );
    insertLead.run('Start of day', 'start@mail.example', 'Hello', '2026-06-10T18:30:00.000Z');
    insertLead.run('Late night', 'late@mail.example', 'Hello', '2026-06-11T18:29:59.999Z');
    insertLead.run('Next day', 'next@mail.example', 'Hello', '2026-06-11T18:30:00.000Z');

    const res = await t.request('/api/internal/digest', { method: 'POST' });
    assert.equal(res.status, 200);
    assert.equal(res.body.date, '2026-06-11');
    assert.equal(res.body.count, 2);
    assert.deepEqual(res.body.leads.map((lead) => lead.name), ['Start of day', 'Late night']);
  } finally {
    await t.close();
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
  }
});
