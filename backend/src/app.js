const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { enqueue } = require('./jobs');

const SECRET = () => process.env.JWT_SECRET || 'dev-only-secret-change-in-production';
const STATUSES = {
  project: ['active', 'on_hold', 'completed', 'archived'],
  story: ['backlog', 'ready', 'in_progress', 'in_review', 'done'],
  task: ['todo', 'in_progress', 'blocked', 'done'],
  priority: ['low', 'medium', 'high', 'critical'],
};

function createApp(db) {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '100kb' }));

  const fail = (res, code, msg) => res.status(code).json({ error: msg });
  const clean = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

  function auth(req, res, next) {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return fail(res, 401, 'missing token');
    try { req.user = jwt.verify(token, SECRET()); next(); }
    catch { return fail(res, 401, 'invalid or expired token'); }
  }
  // Membership gate: user must belong to the project (owner or member).
  function memberProject(req, res, projectId) {
    const row = db.prepare(`SELECT p.*, m.role AS my_role FROM projects p
      JOIN project_members m ON m.project_id=p.id AND m.user_id=? WHERE p.id=?`)
      .get(req.user.id, projectId);
    if (!row) { fail(res, 404, 'project not found'); return null; }
    return row;
  }
  const storyOf = (id) => db.prepare('SELECT * FROM stories WHERE id=?').get(id);
  const taskOf = (id) => db.prepare(`SELECT t.*, s.project_id FROM tasks t
    JOIN stories s ON s.id=t.story_id WHERE t.id=?`).get(id);
  const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email });
  const sign = (u) => jwt.sign({ id: u.id, email: u.email }, SECRET(), { expiresIn: '7d' });

  app.get('/api/health', (req, res) => res.json({ ok: true }));

  // ---- Auth ----
  app.post('/api/auth/register', async (req, res) => {
    const name = clean(req.body.name, 80), email = clean(req.body.email, 120).toLowerCase();
    const password = req.body.password || '';
    if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || password.length < 8)
      return fail(res, 400, 'name, valid email and password (min 8 chars) required');
    if (db.prepare('SELECT id FROM users WHERE email=?').get(email))
      return fail(res, 409, 'email already registered');
    const hash = await bcrypt.hash(password, 10);
    const info = db.prepare('INSERT INTO users (name,email,password_hash) VALUES (?,?,?)').run(name, email, hash);
    const user = db.prepare('SELECT * FROM users WHERE id=?').get(info.lastInsertRowid);
    res.status(201).json({ token: sign(user), user: publicUser(user) });
  });
  app.post('/api/auth/login', async (req, res) => {
    const email = clean(req.body.email, 120).toLowerCase();
    const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
    if (!user || !(await bcrypt.compare(req.body.password || '', user.password_hash)))
      return fail(res, 401, 'invalid email or password');
    res.json({ token: sign(user), user: publicUser(user) });
  });
  app.get('/api/auth/me', auth, (req, res) => {
    const user = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
    if (!user) return fail(res, 404, 'user not found');
    res.json({ user: publicUser(user) });
  });
  app.get('/api/users', auth, (req, res) =>
    res.json(db.prepare('SELECT id,name,email FROM users ORDER BY name').all()));

  // ---- Projects ----
  app.get('/api/projects', auth, (req, res) => {
    const rows = db.prepare(`SELECT p.*, m.role AS my_role,
      (SELECT COUNT(*) FROM stories s WHERE s.project_id=p.id) AS story_count,
      (SELECT COUNT(*) FROM tasks t JOIN stories s ON s.id=t.story_id WHERE s.project_id=p.id) AS task_count,
      (SELECT COUNT(*) FROM tasks t JOIN stories s ON s.id=t.story_id WHERE s.project_id=p.id AND t.status='done') AS done_task_count
      FROM projects p JOIN project_members m ON m.project_id=p.id AND m.user_id=?
      ORDER BY p.updated_at DESC`).all(req.user.id);
    res.json(rows);
  });
  app.post('/api/projects', auth, (req, res) => {
    const name = clean(req.body.name, 120);
    if (!name) return fail(res, 400, 'name required');
    const tx = db.transaction(() => {
      const info = db.prepare('INSERT INTO projects (owner_id,name,description) VALUES (?,?,?)')
        .run(req.user.id, name, clean(req.body.description, 1000));
      db.prepare('INSERT INTO project_members (project_id,user_id,role) VALUES (?,?,?)')
        .run(info.lastInsertRowid, req.user.id, 'owner');
      return info.lastInsertRowid;
    });
    res.status(201).json(memberProject(req, res, tx()));
  });
  app.get('/api/projects/:id', auth, (req, res) => {
    const p = memberProject(req, res, req.params.id); if (!p) return;
    p.members = db.prepare(`SELECT u.id,u.name,u.email,m.role FROM project_members m
      JOIN users u ON u.id=m.user_id WHERE m.project_id=?`).all(p.id);
    p.stories = db.prepare('SELECT * FROM stories WHERE project_id=? ORDER BY id').all(p.id);
    for (const s of p.stories)
      s.tasks = db.prepare('SELECT * FROM tasks WHERE story_id=? ORDER BY id').all(s.id);
    res.json(p);
  });
  app.patch('/api/projects/:id', auth, (req, res) => {
    const p = memberProject(req, res, req.params.id); if (!p) return;
    if (req.body.status && !STATUSES.project.includes(req.body.status)) return fail(res, 400, 'bad status');
    db.prepare(`UPDATE projects SET name=?, description=?, status=?, updated_at=datetime('now') WHERE id=?`)
      .run(clean(req.body.name, 120) || p.name,
        req.body.description !== undefined ? clean(req.body.description, 1000) : p.description,
        req.body.status || p.status, p.id);
    res.json(memberProject(req, res, p.id));
  });
  app.delete('/api/projects/:id', auth, (req, res) => {
    const p = memberProject(req, res, req.params.id); if (!p) return;
    if (p.my_role !== 'owner') return fail(res, 403, 'only the owner can delete a project');
    db.prepare('DELETE FROM projects WHERE id=?').run(p.id);
    res.status(204).end();
  });
  app.post('/api/projects/:id/members', auth, (req, res) => {
    const p = memberProject(req, res, req.params.id); if (!p) return;
    const invitee = db.prepare('SELECT * FROM users WHERE email=?')
      .get(clean(req.body.email, 120).toLowerCase());
    if (!invitee) return fail(res, 404, 'no registered user with that email');
    db.prepare('INSERT OR IGNORE INTO project_members (project_id,user_id) VALUES (?,?)').run(p.id, invitee.id);
    enqueue(db, 'notify', { userId: invitee.id, message: `You were added to project "${p.name}"` });
    res.status(201).json({ added: publicUser(invitee) });
  });
  // Async workflow: enqueue a report; worker processes it with retries.
  app.post('/api/projects/:id/report', auth, (req, res) => {
    const p = memberProject(req, res, req.params.id); if (!p) return;
    const jobId = enqueue(db, 'project_report', { projectId: p.id, requestedBy: req.user.id });
    res.status(202).json({ jobId, status: 'pending' });
  });

  // ---- Stories ----
  app.post('/api/projects/:id/stories', auth, (req, res) => {
    const p = memberProject(req, res, req.params.id); if (!p) return;
    const title = clean(req.body.title, 200);
    if (!title) return fail(res, 400, 'title required');
    if (req.body.priority && !STATUSES.priority.includes(req.body.priority)) return fail(res, 400, 'bad priority');
    const info = db.prepare(`INSERT INTO stories (project_id,title,description,priority,points,assignee_id,due_date)
      VALUES (?,?,?,?,?,?,?)`).run(p.id, title, clean(req.body.description, 2000),
      req.body.priority || 'medium', req.body.points ?? null, req.body.assignee_id ?? null, req.body.due_date || null);
    res.status(201).json(storyOf(info.lastInsertRowid));
  });
  app.patch('/api/stories/:id', auth, (req, res) => {
    const s = storyOf(req.params.id);
    if (!s || !memberProject(req, res, s.project_id)) return;
    if (req.body.status && !STATUSES.story.includes(req.body.status)) return fail(res, 400, 'bad status');
    if (req.body.priority && !STATUSES.priority.includes(req.body.priority)) return fail(res, 400, 'bad priority');
    db.prepare(`UPDATE stories SET title=?, description=?, status=?, priority=?, points=?,
      assignee_id=?, due_date=?, updated_at=datetime('now') WHERE id=?`).run(
      clean(req.body.title, 200) || s.title,
      req.body.description !== undefined ? clean(req.body.description, 2000) : s.description,
      req.body.status || s.status, req.body.priority || s.priority,
      req.body.points !== undefined ? req.body.points : s.points,
      req.body.assignee_id !== undefined ? req.body.assignee_id : s.assignee_id,
      req.body.due_date !== undefined ? req.body.due_date : s.due_date, s.id);
    if (req.body.status === 'done' && s.status !== 'done')
      enqueue(db, 'notify', { userId: req.user.id, message: `Story "${s.title}" marked done` });
    res.json(storyOf(s.id));
  });
  app.delete('/api/stories/:id', auth, (req, res) => {
    const s = storyOf(req.params.id);
    if (!s || !memberProject(req, res, s.project_id)) return;
    db.prepare('DELETE FROM stories WHERE id=?').run(s.id);
    res.status(204).end();
  });

  // ---- Tasks ----
  app.post('/api/stories/:id/tasks', auth, (req, res) => {
    const s = storyOf(req.params.id);
    if (!s || !memberProject(req, res, s.project_id)) return;
    const title = clean(req.body.title, 200);
    if (!title) return fail(res, 400, 'title required');
    if (req.body.priority && !STATUSES.priority.includes(req.body.priority)) return fail(res, 400, 'bad priority');
    const info = db.prepare(`INSERT INTO tasks (story_id,title,description,priority,assignee_id,due_date)
      VALUES (?,?,?,?,?,?)`).run(s.id, title, clean(req.body.description, 2000),
      req.body.priority || 'medium', req.body.assignee_id ?? null, req.body.due_date || null);
    res.status(201).json(taskOf(info.lastInsertRowid));
  });
  app.patch('/api/tasks/:id', auth, (req, res) => {
    const t = taskOf(req.params.id);
    if (!t || !memberProject(req, res, t.project_id)) return;
    if (req.body.status && !STATUSES.task.includes(req.body.status)) return fail(res, 400, 'bad status');
    if (req.body.priority && !STATUSES.priority.includes(req.body.priority)) return fail(res, 400, 'bad priority');
    // Moving a task to another story must stay inside the same project.
    let storyId = t.story_id;
    if (req.body.story_id && req.body.story_id !== t.story_id) {
      const target = storyOf(req.body.story_id);
      if (!target || target.project_id !== t.project_id) return fail(res, 400, 'target story not in this project');
      storyId = target.id;
    }
    db.prepare(`UPDATE tasks SET story_id=?, title=?, description=?, status=?, priority=?,
      assignee_id=?, due_date=?, updated_at=datetime('now') WHERE id=?`).run(storyId,
      clean(req.body.title, 200) || t.title,
      req.body.description !== undefined ? clean(req.body.description, 2000) : t.description,
      req.body.status || t.status, req.body.priority || t.priority,
      req.body.assignee_id !== undefined ? req.body.assignee_id : t.assignee_id,
      req.body.due_date !== undefined ? req.body.due_date : t.due_date, t.id);
    res.json(taskOf(t.id));
  });
  app.delete('/api/tasks/:id', auth, (req, res) => {
    const t = taskOf(req.params.id);
    if (!t || !memberProject(req, res, t.project_id)) return;
    db.prepare('DELETE FROM tasks WHERE id=?').run(t.id);
    res.status(204).end();
  });

  // ---- Jobs & notifications (async workflow visibility) ----
  app.get('/api/jobs', auth, (req, res) =>
    res.json(db.prepare('SELECT * FROM jobs ORDER BY id DESC LIMIT 50').all()));
  app.get('/api/notifications', auth, (req, res) =>
    res.json(db.prepare('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 50').all(req.user.id)));

  app.use((req, res) => fail(res, 404, 'not found'));
  app.use((err, req, res, next) => { console.error(err); fail(res, 500, 'internal error'); });
  return app;
}
module.exports = { createApp };
