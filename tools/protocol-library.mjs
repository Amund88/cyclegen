// The protocol library: protocols/*.json in the repo, shared by the app and the AI agent
// (the neware-protocol skill saves its specs there). The dev server exposes it to the app:
//
//   GET  /api/protocols          -> [{ file, name, cell, steps, modified }]
//   GET  /api/protocols/<file>   -> the spec text, with ETag = hash of the content
//   PUT  /api/protocols/<file>   -> save a spec; If-Match: <etag> refuses (409) when the file
//                                   changed on disk since it was read (e.g. the agent edited it)
//
// and tells the app over the HMR socket when a file there changes ('protocols:changed'),
// so a protocol the agent just wrote shows up without reloading the page.
// Only in `npm run dev`: a built app is static and has no library.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { specToProtocol, SpecError } from '../src/agent/spec.js';

export const LIBRARY_DIR = 'protocols';
const NAME = /^[\w][\w .()-]*\.json$/;
export const hashOf = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);

function list(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => NAME.test(f)).map((file) => {
    const full = path.join(dir, file);
    const entry = { file, modified: fs.statSync(full).mtimeMs };
    try {
      const spec = JSON.parse(fs.readFileSync(full, 'utf8'));
      entry.name = typeof spec.name === 'string' ? spec.name : file.replace(/\.json$/, '');
      entry.cell = spec.cell ? `${spec.cell.chemistry ?? ''} ${spec.cell.capacityAh ?? '?'} Ah`.trim() : '';
      entry.steps = Array.isArray(spec.steps) ? spec.steps.length : 0;
      if (typeof spec.basedOn === 'string') entry.basedOn = spec.basedOn;
    } catch {
      entry.name = file.replace(/\.json$/, '');
      entry.error = 'not valid JSON';
    }
    return entry;
  }).sort((a, b) => b.modified - a.modified);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { body += c; if (body.length > 5e6) reject(new Error('too large')); });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

export function protocolLibrary({ dir = LIBRARY_DIR } = {}) {
  return {
    name: 'cyclegen-protocol-library',
    configureServer(server) {
      const root = path.resolve(server.config.root, dir);
      const send = (res, status, body, headers = {}) => {
        res.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json', ...headers });
        res.end(typeof body === 'string' ? body : JSON.stringify(body));
      };

      server.middlewares.use('/api/protocols', async (req, res) => {
        try {
          const file = decodeURIComponent((req.url ?? '/').split('?')[0].replace(/^\/+/, ''));
          if (!file) {
            if (req.method !== 'GET') return send(res, 405, 'GET only');
            return send(res, 200, list(root));
          }
          if (!NAME.test(file) || file.includes('..')) return send(res, 400, 'File names are letters, digits, spaces, . _ - ( ) and end in .json.');
          const full = path.join(root, file);
          if (req.method === 'GET') {
            if (!fs.existsSync(full)) return send(res, 404, 'No such protocol.');
            const text = fs.readFileSync(full, 'utf8');
            return send(res, 200, text, { 'Content-Type': 'application/json; charset=utf-8', ETag: hashOf(text) });
          }
          if (req.method === 'PUT') {
            const text = await readBody(req);
            let spec;
            try { spec = JSON.parse(text); } catch { return send(res, 400, 'Not valid JSON.'); }
            try { specToProtocol(spec); } catch (err) {
              if (err instanceof SpecError) return send(res, 422, err.message);
              throw err;
            }
            const match = req.headers['if-match'];
            const exists = fs.existsSync(full);
            if (exists && match !== '*') {
              const now = hashOf(fs.readFileSync(full, 'utf8'));
              if (match !== now) return send(res, 409, { error: 'changed', hash: now });
            }
            fs.mkdirSync(root, { recursive: true });
            fs.writeFileSync(full, text);
            return send(res, exists ? 200 : 201, { file, hash: hashOf(text) });
          }
          return send(res, 405, 'GET or PUT');
        } catch (err) {
          return send(res, 500, String(err?.message ?? err));
        }
      });

      // Tell the app when the library changes on disk (the agent wrote a spec).
      server.watcher.add(root);
      const notify = (p) => {
        if (path.dirname(path.resolve(p)) !== root || !p.endsWith('.json')) return;
        server.ws.send({ type: 'custom', event: 'protocols:changed', data: { file: path.basename(p) } });
      };
      server.watcher.on('add', notify);
      server.watcher.on('change', notify);
      server.watcher.on('unlink', notify);
    },
  };
}
