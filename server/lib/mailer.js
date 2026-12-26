// enqueue writes to the outbox synchronously for transactional lead creation.
// send retains the asynchronous interface used by digest messages.
export function createMailer(db, { delayMs = 25 } = {}) {
  function enqueue({ to, subject, body }) {
    db.prepare('INSERT INTO outbox (to_addr, subject, body) VALUES (?, ?, ?)').run(to, subject, body);
  }

  return {
    enqueue,
    async send({ to, subject, body }) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      enqueue({ to, subject, body });
    },
  };
}
