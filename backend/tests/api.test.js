const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { createDb } = require('../src/db');
const { createApp } = require('../src/app');
const { enqueue, processDueJobs } = require('../src/jobs');

let server, base, db, token, otherToken;
async function call(method, path, body, tok = token) {
  const res = await fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: res.status === 204 ? null : await res.json() };
}
before(async () => {
  db = createDb(':memory:');
  server = createApp(db).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  token = (await call('POST', '/api/auth/register', { name: 'A', email: 'a@test.dev', password: 'password1' }, null)).body.token;
  otherToken = (await call('POST', '/api/auth/register', { name: 'B', email: 'b@test.dev', password: 'password1' }, null)).body.token;
});
after(() => server.close());

test('health endpoint is public and duplicate registration conflicts', async () => {
  const health = await call('GET', '/api/health', null, null);
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
  const dup = await call('POST', '/api/auth/register',
    { name: 'A2', email: 'a@test.dev', password: 'password1' }, null);
  assert.equal(dup.status, 409);
});

test('auth rejects bad login and missing token', async () => {
  assert.equal((await call('POST', '/api/auth/login', { email: 'a@test.dev', password: 'wrong' }, null)).status, 401);
  assert.equal((await call('GET', '/api/projects', null, null)).status, 401);
});

test('hierarchy CRUD: project -> story -> task, with progress counts', async () => {
  const p = await call('POST', '/api/projects', { name: 'Apollo' });
  assert.equal(p.status, 201);
  const s = await call('POST', `/api/projects/${p.body.id}/stories`, { title: 'Login story', points: 3 });
  assert.equal(s.status, 201);
  const t = await call('POST', `/api/stories/${s.body.id}/tasks`, { title: 'Hash passwords' });
  assert.equal(t.status, 201);
  const moved = await call('PATCH', `/api/tasks/${t.body.id}`, { status: 'done' });
  assert.equal(moved.body.status, 'done');
  const detail = await call('GET', `/api/projects/${p.body.id}`);
  assert.equal(detail.body.stories[0].tasks[0].title, 'Hash passwords');
  const list = await call('GET', '/api/projects');
  assert.equal(list.body[0].done_task_count, 1);
  // validation + cleanup
  assert.equal((await call('PATCH', `/api/tasks/${t.body.id}`, { status: 'nope' })).status, 400);
  assert.equal((await call('DELETE', `/api/tasks/${t.body.id}`)).status, 204);
});

test('non-member cannot see or modify a project', async () => {
  const p = await call('POST', '/api/projects', { name: 'Secret' });
  assert.equal((await call('GET', `/api/projects/${p.body.id}`, null, otherToken)).status, 404);
  assert.equal((await call('POST', `/api/projects/${p.body.id}/stories`, { title: 'x' }, otherToken)).status, 404);
  // inviting by email grants access and enqueues a notification job
  assert.equal((await call('POST', `/api/projects/${p.body.id}/members`, { email: 'b@test.dev' })).status, 201);
  assert.equal((await call('GET', `/api/projects/${p.body.id}`, null, otherToken)).status, 200);
});

test('async report job completes via worker', async () => {
  const p = await call('POST', '/api/projects', { name: 'Reports' });
  const r = await call('POST', `/api/projects/${p.body.id}/report`);
  assert.equal(r.status, 202);
  processDueJobs(db);
  const job = db.prepare('SELECT * FROM jobs WHERE id=?').get(r.body.jobId);
  assert.equal(job.status, 'done');
  assert.match(job.result, /Reports/);
});

test('failing job retries with backoff then dead-letters', () => {
  const id = enqueue(db, 'notify', {}, 2); // missing fields -> always throws
  processDueJobs(db);
  let job = db.prepare('SELECT * FROM jobs WHERE id=?').get(id);
  assert.equal(job.status, 'pending');
  assert.equal(job.attempts, 1);
  assert.ok(job.last_error);
  processDueJobs(db, new Date(Date.now() + 60_000)); // after backoff window
  job = db.prepare('SELECT * FROM jobs WHERE id=?').get(id);
  assert.equal(job.status, 'failed');
  assert.equal(job.attempts, 2);
});
