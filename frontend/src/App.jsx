import { useEffect, useState, useCallback } from 'react';
import { api } from './api.js';

const STORY_COLS = [['backlog', 'Backlog'], ['ready', 'Ready'], ['in_progress', 'In Progress'], ['in_review', 'In Review'], ['done', 'Done']];
const TASK_STATUSES = ['todo', 'in_progress', 'blocked', 'done'];
const label = (s) => s.replace(/_/g, ' ');

export default function App() {
  const [user, setUser] = useState(() => JSON.parse(localStorage.getItem('user') || 'null'));
  const [projects, setProjects] = useState([]);
  const [project, setProject] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [notifications, setNotifications] = useState([]);

  const loadProjects = useCallback(async () => {
    try { setProjects(await api('GET', '/api/projects')); } catch (e) { setError(e.message); }
  }, []);
  const loadProject = useCallback(async (id) => {
    try { setProject(await api('GET', `/api/projects/${id}`)); } catch (e) { setError(e.message); }
  }, []);
  const loadNotifications = useCallback(async () => {
    try { setNotifications(await api('GET', '/api/notifications')); } catch { /* non-critical */ }
  }, []);

  useEffect(() => { if (user) { loadProjects(); loadNotifications(); } }, [user, loadProjects, loadNotifications]);
  const refresh = async () => { await loadProjects(); if (project) await loadProject(project.id); loadNotifications(); };
  const act = async (fn, msg) => {
    setError('');
    try { await fn(); await refresh(); if (msg) setNotice(msg); }
    catch (e) { setError(e.message); }
  };

  if (!user) return <Auth onDone={(u) => setUser(u)} />;

  return (
    <div className="layout">
      <aside>
        <h1>Agile Board</h1>
        <p className="muted">{user.name} · {user.email}</p>
        <button className="ghost" onClick={() => { localStorage.clear(); setUser(null); }}>Log out</button>
        <h2>Projects</h2>
        {projects.map((p) => (
          <button key={p.id} className={`project ${project?.id === p.id ? 'active' : ''}`}
            onClick={() => loadProject(p.id)}>
            <strong>{p.name}</strong>
            <span>{p.story_count} stories · {p.done_task_count}/{p.task_count} tasks done</span>
            <span className="bar"><i style={{ width: p.task_count ? `${(100 * p.done_task_count) / p.task_count}%` : '0%' }} /></span>
          </button>
        ))}
        <InlineForm placeholder="New project name" button="Create project"
          onSubmit={(name) => act(async () => {
            const p = await api('POST', '/api/projects', { name }); await loadProject(p.id);
          })} />
        <h2>Notifications</h2>
        {notifications.slice(0, 5).map((n) => <p key={n.id} className="note">{n.message}</p>)}
        {!notifications.length && <p className="muted">None yet.</p>}
      </aside>

      <main>
        {error && <p className="error">{error}</p>}
        {notice && <p className="notice">{notice}</p>}
        {!project && <p className="muted">Pick or create a project to see its board.</p>}
        {project && (
          <>
            <header className="row">
              <div><h2>{project.name}</h2><p className="muted">{project.description}</p>
                <p className="muted">Team: {project.members.map((m) => `${m.name} (${m.role})`).join(', ')}</p></div>
              <div className="actions">
                <button onClick={() => act(() => api('POST', `/api/projects/${project.id}/report`),
                  'Report queued — it will appear in Notifications when the worker finishes.')}>Generate report</button>
                {project.my_role === 'owner' && (
                  <button className="danger" onClick={() => act(async () => {
                    await api('DELETE', `/api/projects/${project.id}`); setProject(null);
                  })}>Delete project</button>)}
              </div>
            </header>
            <div className="row">
              <InlineForm placeholder="Invite member by registered email" button="Invite"
                onSubmit={(email) => act(() => api('POST', `/api/projects/${project.id}/members`, { email }), 'Member invited.')} />
              <InlineForm placeholder="New user story title" button="Add story"
                onSubmit={(title) => act(() => api('POST', `/api/projects/${project.id}/stories`, { title }))} />
            </div>
            <div className="board">
              {STORY_COLS.map(([status, title]) => (
                <section key={status} className="col">
                  <h3>{title}</h3>
                  {project.stories.filter((s) => s.status === status).map((s) => (
                    <article key={s.id} className="card">
                      <strong>{s.title}</strong>
                      <p className="muted">{s.priority} priority{s.points != null ? ` · ${s.points} pts` : ''}</p>
                      <select value={s.status} onChange={(e) => act(() => api('PATCH', `/api/stories/${s.id}`, { status: e.target.value }))}>
                        {STORY_COLS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                      </select>
                      <ul>
                        {s.tasks.map((t) => (
                          <li key={t.id}>
                            <span className={t.status === 'done' ? 'done' : ''}>{t.title}</span>
                            <select value={t.status} aria-label="task status"
                              onChange={(e) => act(() => api('PATCH', `/api/tasks/${t.id}`, { status: e.target.value }))}>
                              {TASK_STATUSES.map((v) => <option key={v} value={v}>{label(v)}</option>)}
                            </select>
                            <button className="ghost small" onClick={() => act(() => api('DELETE', `/api/tasks/${t.id}`))}>✕</button>
                          </li>
                        ))}
                      </ul>
                      <InlineForm placeholder="New task" button="Add"
                        onSubmit={(title) => act(() => api('POST', `/api/stories/${s.id}/tasks`, { title }))} />
                      <button className="ghost small" onClick={() => act(() => api('DELETE', `/api/stories/${s.id}`))}>Delete story</button>
                    </article>
                  ))}
                </section>
              ))}
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function InlineForm({ placeholder, button, onSubmit }) {
  const [value, setValue] = useState('');
  return (
    <form className="inline" onSubmit={(e) => { e.preventDefault(); if (value.trim()) { onSubmit(value.trim()); setValue(''); } }}>
      <input value={value} onChange={(e) => setValue(e.target.value)} placeholder={placeholder} />
      <button type="submit">{button}</button>
    </form>
  );
}

function Auth({ onDone }) {
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: 'demo@example.com', password: 'demo1234' });
  const [error, setError] = useState('');
  const submit = async (e) => {
    e.preventDefault(); setError('');
    try {
      const data = await api('POST', `/api/auth/${mode}`, form);
      localStorage.setItem('token', data.token);
      localStorage.setItem('user', JSON.stringify(data.user));
      onDone(data.user);
    } catch (err) { setError(err.message); }
  };
  return (
    <div className="auth">
      <h1>Agile Board</h1>
      <p className="muted">Projects → User Stories → Tasks, for small teams.</p>
      <form onSubmit={submit}>
        {mode === 'register' && <input placeholder="Name" value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })} required />}
        <input placeholder="Email" type="email" value={form.email}
          onChange={(e) => setForm({ ...form, email: e.target.value })} required />
        <input placeholder="Password (min 8 chars)" type="password" value={form.password}
          onChange={(e) => setForm({ ...form, password: e.target.value })} required />
        {error && <p className="error">{error}</p>}
        <button type="submit">{mode === 'login' ? 'Log in' : 'Create account'}</button>
      </form>
      <button className="ghost" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
        {mode === 'login' ? 'Need an account? Register' : 'Already registered? Log in'}
      </button>
      <p className="muted">Demo (after <code>npm run seed</code>): demo@example.com / demo1234</p>
    </div>
  );
}
