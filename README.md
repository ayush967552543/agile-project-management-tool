# Agile Board — Project Management for Small Teams

A full-stack web app for a small team (3–10 people) to run a simple agile
workflow with hierarchical work tracking:

**Project → User Story → Task**

- **Frontend:** React + Vite board (stories grouped by status column, tasks inside each story)
- **Backend:** Node.js + Express REST API, JWT auth
- **Storage:** SQLite (via Node's built-in `node:sqlite`, no native build step), foreign keys + cascade deletes
- **Async workflow:** durable background job queue in SQLite (notifications + project reports) with retries, exponential backoff and dead-lettering
- **Tests:** Node's built-in test runner against the real API
  
## Project Demo & Walkthrough

A walkthrough of the project explaining its features,
technology stack, workflow and implementation.
[▶ Watch Project Explanation Video](https://github.com/ayush967552543/agile-project-management-tool/blob/main/Assignment_Video.mp4)

## Setup

Requires Node.js 22.5+ (for built-in `node:sqlite`).

```bash
# 1. Backend (terminal 1)
cd backend
npm install
npm run seed        # optional: demo@example.com / demo1234 with a sample project
npm start           # API on http://localhost:4000

# 2. Frontend (terminal 2)
cd frontend
npm install
npm run dev         # http://localhost:5173 (proxies /api to :4000)
```

Run tests: `cd backend && npm test`
Production build of the frontend: `cd frontend && npm run build`

Environment variables (backend): `PORT` (default 4000), `DB_PATH`
(default `backend/data.db`), `JWT_SECRET` (**set a strong value in production**;
the built-in fallback is for local development only).

Troubleshooting: if the frontend loads but API calls fail, check the backend
is running (`curl http://localhost:4000/api/health` should return
`{"ok":true}`) and that Node is 22.5+ — older versions lack `node:sqlite`
and the backend will not start. To reset demo data, stop the backend,
delete `backend/data.db`, and re-run `npm run seed`.

## What you can do

- Register / log in; create projects; invite registered teammates by email
- Create user stories (priority, story points, assignee, due date) and tasks under them
- Move stories across Backlog → Ready → In Progress → In Review → Done
- Move tasks across Todo → In Progress → Blocked → Done; move a task to another story in the same project
- See per-project progress (done/total tasks) in the sidebar
- Generate a project report asynchronously — the result lands in Notifications
- Inspect background jobs (`GET /api/jobs`) including retries and failures

Full endpoint reference: [docs/API.md](docs/API.md).

## Architecture

```
frontend/ (React + Vite, SPA)
  src/App.jsx     board UI, auth screen, project sidebar, notifications
  src/api.js      fetch wrapper (attaches JWT)
        │  REST / JSON
backend/ (Express)
  src/app.js      routes, validation, auth + membership authorization
  src/db.js       SQLite schema (single source of truth, created idempotently)
  src/jobs.js     background worker: claim → run → retry w/ backoff → dead-letter
  src/seed.js     demo data
  tests/          API + worker tests (in-memory SQLite)
```

The API is intentionally one Express app module: for this scope, route
handlers grouped by resource with shared helpers (`auth`, `memberProject`)
are easier to follow than a layered framework. The worker runs in-process on
an interval and polls the `jobs` table.

## Database schema

| Table | Key columns | Notes |
|---|---|---|
| `users` | id, name, email (unique), password_hash | bcrypt hashes only |
| `projects` | id, owner_id → users, name, description, status | |
| `project_members` | (project_id, user_id) PK, role owner/member | authorization boundary |
| `stories` | id, project_id → projects (cascade), title, status, priority, points, assignee_id, due_date | |
| `tasks` | id, story_id → stories (cascade), title, status, priority, assignee_id, due_date | |
| `jobs` | id, type, payload (JSON), status, attempts, max_attempts, run_after, last_error, result | async outbox |
| `notifications` | id, user_id, message | delivered output of jobs |

Enums are enforced twice: API validation (friendly `400`s) and SQLite
`CHECK` constraints (integrity even if a future code path forgets).

## Async workflow design

Notifications (member invited, story done) and project reports are **not**
done inline in the request. The handler inserts a row into `jobs` and
returns immediately (`202` for reports). A worker polls every 2s, claims due
jobs atomically (`UPDATE ... WHERE status='pending'`), and runs the handler:

- **Success** → `done`, result stored.
- **Failure** → `attempts` increments, job returns to `pending` with
  `run_after = now + 2^attempts seconds` (exponential backoff).
- **Attempts exhausted** → `failed` (dead-letter) with `last_error` kept for
  inspection via `GET /api/jobs`.

Because jobs are rows in the same SQLite database, they survive restarts and
need no extra infrastructure (no Redis/queue service) — the right trade for
a 3–10 person tool. Handlers are idempotent enough for at-least-once
delivery (a retried notification may duplicate; acceptable here, noted as a
tradeoff). In production, `notify` would call an email/webhook provider
instead of writing to the `notifications` table.

## Design decisions & tradeoffs

- **SQLite over Postgres:** zero-ops, file-based, plenty for a small team;
  WAL mode + short transactions. Cost: single-writer, so horizontal scaling
  would need a move to Postgres — the schema uses standard SQL to keep that
  path open.
- **Hierarchy as foreign keys, not a generic tree:** explicit
  Project/Story/Task tables keep queries, validation and cascade rules
  simple and type-safe, at the cost of a fixed depth (which the spec fixes).
- **Membership-based authorization:** every project-scoped route checks
  `project_members`; non-members get `404` (not `403`) so project existence
  isn't leaked. Only owners can delete projects.
- **JWT (7-day) over sessions:** stateless and simple for an SPA. Cost: no
  server-side revocation before expiry — acceptable here; production would
  add refresh-token rotation.
- **In-process worker over a queue service:** fewer moving parts; the claim
  query already tolerates multiple workers if the app is ever replicated.
- **No ORM:** hand-written parameterized SQL — full control, no injection
  surface, easy to audit at this size.

## Security considerations

- Passwords hashed with bcrypt (cost 10); never stored or returned in plain text
- All SQL parameterized; input length-capped and enum-validated
- JWT secret from environment; dev fallback clearly marked, must be overridden in production
- Authorization on every route (authentication ≠ membership); owner-only delete
- JSON body size capped (100kb); generic 500s (no stack traces leaked)
- Known gaps for production: rate limiting on auth endpoints, HTTPS
  termination, refresh-token revocation, email verification, audit log

## AI usage

AI tools were used as a supporting resource for code suggestions, debugging and documentation. The primary development work involved understanding requirements, implementing features, integrating frontend and backend components, modifying code, resolving issues and testing the application. AI-generated suggestions were reviewed, modified and integrated based on project requirements.

## What I would improve / build next

1. **Drag-and-drop board** with optimistic updates (currently status dropdowns)
2. **Sprints & burndown**: sprint entity, story assignment to sprints, velocity chart from `done` timestamps
3. **Real notifications**: email/webhook delivery in the `notify` handler + per-user preferences
4. **Comments & activity feed** on stories/tasks; file attachments
5. **Search/filter** across projects; saved views; due-date reminders via the job queue (scheduled `run_after`)
6. **Hardening**: auth rate limiting, refresh tokens, role-based permissions (viewer/editor), audit log
7. **Deployment**: Dockerfile + Postgres migration path, CI running tests/build on push
