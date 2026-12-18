// Durable outbox-style background worker.
// Jobs live in SQLite, so they survive restarts. A failed job is retried
// with exponential backoff (2^attempts seconds) up to max_attempts, then
// parked as 'failed' (dead-letter) with last_error for inspection.
function enqueue(db, type, payload = {}, maxAttempts = 3) {
  const info = db.prepare('INSERT INTO jobs (type, payload, max_attempts) VALUES (?,?,?)')
    .run(type, JSON.stringify(payload), maxAttempts);
  return info.lastInsertRowid;
}

const handlers = {
  // Simulates sending a notification: writes to the notifications table.
  // In production this is where an email/webhook call would go.
  notify(db, payload) {
    if (!payload.userId || !payload.message) throw new Error('notify requires userId and message');
    db.prepare('INSERT INTO notifications (user_id, message) VALUES (?,?)').run(payload.userId, payload.message);
    return { delivered: true };
  },
  // Generates a project progress report asynchronously.
  project_report(db, payload) {
    const p = db.prepare('SELECT * FROM projects WHERE id=?').get(payload.projectId);
    if (!p) throw new Error(`project ${payload.projectId} not found`);
    const stories = db.prepare(`SELECT status, COUNT(*) c FROM stories WHERE project_id=? GROUP BY status`).all(p.id);
    const tasks = db.prepare(`SELECT t.status, COUNT(*) c FROM tasks t JOIN stories s ON s.id=t.story_id
      WHERE s.project_id=? GROUP BY t.status`).all(p.id);
    const report = { project: p.name, generatedAt: new Date().toISOString(), stories, tasks };
    db.prepare('INSERT INTO notifications (user_id, message) VALUES (?,?)')
      .run(payload.requestedBy, `Report ready for "${p.name}": ${JSON.stringify(report)}`);
    return report;
  },
};

function processDueJobs(db, now = new Date()) {
  const due = db.prepare(`SELECT * FROM jobs WHERE status='pending' AND run_after <= datetime(?)
    ORDER BY id LIMIT 20`).all(now.toISOString());
  let processed = 0;
  for (const job of due) {
    const claim = db.prepare(`UPDATE jobs SET status='running', attempts=attempts+1,
      updated_at=datetime('now') WHERE id=? AND status='pending'`).run(job.id);
    if (!claim.changes) continue; // another worker claimed it
    processed++;
    try {
      const handler = handlers[job.type];
      if (!handler) throw new Error(`unknown job type: ${job.type}`);
      const result = handler(db, JSON.parse(job.payload));
      db.prepare(`UPDATE jobs SET status='done', result=?, last_error=NULL,
        updated_at=datetime('now') WHERE id=?`).run(JSON.stringify(result), job.id);
    } catch (err) {
      const attempts = job.attempts + 1;
      if (attempts >= job.max_attempts) {
        db.prepare(`UPDATE jobs SET status='failed', last_error=?, updated_at=datetime('now') WHERE id=?`)
          .run(err.message, job.id);
      } else {
        const delaySec = 2 ** attempts;
        db.prepare(`UPDATE jobs SET status='pending', last_error=?,
          run_after=datetime('now', ?), updated_at=datetime('now') WHERE id=?`)
          .run(err.message, `+${delaySec} seconds`, job.id);
      }
    }
  }
  return processed;
}

function startWorker(db, intervalMs = 2000) {
  const timer = setInterval(() => { try { processDueJobs(db); } catch (e) { console.error('worker', e); } }, intervalMs);
  timer.unref();
  return timer;
}
module.exports = { enqueue, processDueJobs, startWorker, handlers };
