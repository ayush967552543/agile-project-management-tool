const { createDb } = require('./db');
const { createApp } = require('./app');
const { startWorker } = require('./jobs');

const db = createDb();
startWorker(db);
const port = process.env.PORT || 4000;
createApp(db).listen(port, () => console.log(`API listening on http://localhost:${port}`));
