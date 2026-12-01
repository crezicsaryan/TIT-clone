'use strict';

/**
 * Minimal zero-dependency .env loader.
 *
 * Reads `<project>/.env` (if present) and copies any keys that are not already
 * set in `process.env`. Real environment variables always win, so container /
 * PaaS configuration keeps working without touching the file.
 */

const fs = require('fs');
const path = require('path');

const ENV_FILE = path.join(__dirname, '..', '.env');

function parse(src) {
  const out = {};
  src.split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;

    const eq = trimmed.indexOf('=');
    if (eq === -1) return;

    const key = trimmed.slice(0, eq).trim();
    if (!key) return;

    let value = trimmed.slice(eq + 1).trim();

    const quoted =
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"));
    if (quoted) {
      value = value.slice(1, -1);
    } else {
      // strip trailing "  # comment"
      const hash = value.indexOf(' #');
      if (hash !== -1) value = value.slice(0, hash).trim();
    }

    out[key] = value;
  });
  return out;
}

let loaded = false;

function load() {
  if (loaded) return;
  loaded = true;

  let raw;
  try {
    raw = fs.readFileSync(ENV_FILE, 'utf8');
  } catch (_) {
    return; // no .env — rely on the real environment
  }

  const vars = parse(raw);
  Object.keys(vars).forEach((key) => {
    if (process.env[key] === undefined) process.env[key] = vars[key];
  });
}

load();

module.exports = { load, parse, ENV_FILE };
