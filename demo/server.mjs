import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { scenarios } from '../fixtures/scenarios.mjs';
import { getScenarioReport } from './scenarios.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.mjs', ['app.mjs', 'text/javascript; charset=utf-8']],
  ['/report.mjs', ['report.mjs', 'text/javascript; charset=utf-8']],
  ['/brand/logo.png', ['brand/logo.png', 'image/png']],
  ['/brand/icon-64.png', ['brand/icon-64.png', 'image/png']],
]);
const ports = process.env.PORT ?? '4175';
const port = Number(ports);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid demo PORT.');

function respond(response, status, type, body) {
  response.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
  });
  response.end(body);
}

const json = 'application/json; charset=utf-8';

export function createDemoServer() {
  return createServer(async (request, response) => {
    try {
      if (request.method !== 'GET') return respond(response, 405, json, '{"error":"Method not allowed"}');
      const path = request.url.split('?')[0];
      if (path === '/api/scenarios') return respond(response, 200, json, JSON.stringify(scenarios));
      if (path.startsWith('/api/scenarios/')) {
        const id = path.slice('/api/scenarios/'.length);
        if (scenarios.some(scenario => scenario.id === id)) {
          return respond(response, 200, json, JSON.stringify(getScenarioReport(id)));
        }
      }
      const asset = assets.get(path);
      if (asset) {
        const [filename, type] = asset;
        const data = await readFile(new URL(filename, import.meta.url));
        return respond(response, 200, type, data);
      }
      return respond(response, 404, json, '{"error":"Not found"}');
    } catch {
      return respond(response, 500, json, '{"error":"Demo unavailable"}');
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createDemoServer().listen(port, '127.0.0.1', () => {
    process.stdout.write('RestoreGate demo at http://127.0.0.1:' + port + '\n');
  });
}
