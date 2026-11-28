'use strict';
const path = require('path');
const express = require('express');
const cors = require('cors');
const config = require('./config');
const { HttpError } = require('./lib/errors');

const app = express();
app.disable('x-powered-by');
app.use(cors({ origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(','), exposedHeaders: ['Content-Disposition'] }));
app.use(express.json({ limit: '100kb' }));

app.get('/api/health', (req, res) => res.json({ status: 'ok', storage: config.storageMode, time: new Date().toISOString() }));

app.use('/api/auth', require('./routes/auth'));
app.use('/api', require('./routes/public'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/files', require('./routes/files'));
app.use('/api/permissions', require('./routes/permissions'));
app.use('/api/blood', require('./routes/blood'));
app.use('/api/audit', require('./routes/audit'));

// The web interface is served from the same server (no separate frontend server needed).
const frontendDir = path.join(__dirname, '..', '..', 'frontend');
app.use(express.static(frontendDir));
app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(frontendDir, 'index.html')));

app.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not found' } }));

// Central error handler: never leaks SQL or stack traces to the browser
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: { code: err.code, message: err.message } });
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: { code: 'TOO_LARGE', message: 'File is larger than 10 MB' } });
  if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: { code: 'DUPLICATE', message: 'Already exists' } });
  if (err.code === 'ER_NO_REFERENCED_ROW_2') return res.status(400).json({ error: { code: 'RULE', message: 'A referenced record does not exist' } });
  console.error('[error]', err);
  return res.status(500).json({ error: { code: 'SERVER', message: 'Something went wrong on the server' } });
});

module.exports = app;
