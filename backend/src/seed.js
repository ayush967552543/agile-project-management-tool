// Demo seed: creates demo@example.com / demo1234 with a sample project.
// Local/demo use only — never seed this account in production.
const bcrypt = require('bcryptjs');
const { createDb } = require('./db');

(async () => {
  const db = createDb();
  let user = db.prepare('SELECT * FROM users WHERE email=?').get('demo@example.com');
  if (!user) {
    const info = db.prepare('INSERT INTO users (name,email,password_hash) VALUES (?,?,?)')
      .run('Demo User', 'demo@example.com', await bcrypt.hash('demo1234', 10));
    user = { id: info.lastInsertRowid };
  }
  if (!db.prepare('SELECT id FROM projects WHERE owner_id=?').get(user.id)) {
    const p = db.prepare('INSERT INTO projects (owner_id,name,description) VALUES (?,?,?)')
      .run(user.id, 'Website Revamp', 'Sample project for a small team');
    db.prepare('INSERT INTO project_members (project_id,user_id,role) VALUES (?,?,?)')
      .run(p.lastInsertRowid, user.id, 'owner');
    const s = db.prepare(`INSERT INTO stories (project_id,title,status,priority,points)
      VALUES (?,?,?,?,?)`).run(p.lastInsertRowid, 'As a visitor I can sign up', 'in_progress', 'high', 5);
    for (const [title, status] of [['Design signup form', 'done'], ['Build auth API', 'in_progress'], ['Add email verification', 'todo']])
      db.prepare('INSERT INTO tasks (story_id,title,status) VALUES (?,?,?)').run(s.lastInsertRowid, title, status);
  }
  console.log('Seeded. Login: demo@example.com / demo1234');
})();
