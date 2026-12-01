'use strict';

/**
 * Vercel serverless entry point.
 *
 * The app is a plain Node `http.Server`. On Vercel there is no long-running
 * process, so instead of `listen()` we hand each incoming request straight to
 * the server's `request` listener. `server.js` skips `listen()` when the
 * VERCEL env var is present.
 */

const server = require('../server');

module.exports = (req, res) => {
  server.emit('request', req, res);
};
