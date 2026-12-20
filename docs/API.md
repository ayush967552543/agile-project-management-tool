# API Documentation

Base URL (local): `http://localhost:4000`. All bodies are JSON.
Authenticated routes need `Authorization: Bearer <token>` from register/login.
Errors return `{ "error": "message" }` with a suitable HTTP status.
Common statuses: `400` invalid input/enum, `401` missing or bad token,
`403` authenticated but not allowed (e.g. non-owner delete), `404` not
found — also returned for projects you are not a member of, so their
existence is not leaked — and `409` duplicate email on register.
Quick liveness check (no auth): `curl http://localhost:4000/api/health`
returns `{"ok":true}`.

## Auth
| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/api/auth/register` | `{name, email, password}` (password ≥ 8 chars) | `201 {token, user}`; `409` if email exists |
| POST | `/api/auth/login` | `{email, password}` | `{token, user}`; `401` on bad credentials |
| GET | `/api/auth/me` | — | `{user}` |
| GET | `/api/users` | — | `[{id, name, email}]` (for assignee pickers) |

## Projects
| Method | Path | Notes |
|---|---|---|
| GET | `/api/projects` | Projects you belong to, with `story_count`, `task_count`, `done_task_count` |
| POST | `/api/projects` | `{name, description?}` → `201` project; you become owner |
| GET | `/api/projects/:id` | Full hierarchy: project + `members` + `stories[]` each with `tasks[]`. `404` if not a member |
| PATCH | `/api/projects/:id` | `{name?, description?, status?}` status ∈ `active, on_hold, completed, archived` |
| DELETE | `/api/projects/:id` | Owner only (`403` otherwise) → `204`; cascades to stories/tasks |
| POST | `/api/projects/:id/members` | `{email}` of a registered user → `201`; enqueues a `notify` job |
| POST | `/api/projects/:id/report` | Enqueues async report job → `202 {jobId, status:"pending"}` |

## Stories
| Method | Path | Notes |
|---|---|---|
| POST | `/api/projects/:id/stories` | `{title, description?, priority?, points?, assignee_id?, due_date?}` |
| PATCH | `/api/stories/:id` | Any subset; status ∈ `backlog, ready, in_progress, in_review, done`. Marking `done` enqueues a notification |
| DELETE | `/api/stories/:id` | → `204`; cascades to tasks |

## Tasks
| Method | Path | Notes |
|---|---|---|
| POST | `/api/stories/:id/tasks` | `{title, description?, priority?, assignee_id?, due_date?}` |
| PATCH | `/api/tasks/:id` | Any subset; status ∈ `todo, in_progress, blocked, done`. `story_id` moves the task, only within the same project |
| DELETE | `/api/tasks/:id` | → `204` |

Priorities: `low, medium, high, critical`. Invalid enum values → `400`.

## Async workflow visibility
| Method | Path | Notes |
|---|---|---|
| GET | `/api/jobs` | Latest 50 background jobs: type, status (`pending/running/done/failed`), attempts, `last_error`, `result` |
| GET | `/api/notifications` | Your notifications (delivered by the `notify`/`project_report` jobs) |
| GET | `/api/health` | `{ok:true}` (no auth) |

### Example
```bash
TOKEN=$(curl -s localhost:4000/api/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"demo@example.com","password":"demo1234"}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["token"])')
curl -s localhost:4000/api/projects -H "Authorization: Bearer $TOKEN"
curl -s -X POST localhost:4000/api/projects/1/report -H "Authorization: Bearer $TOKEN"
```
