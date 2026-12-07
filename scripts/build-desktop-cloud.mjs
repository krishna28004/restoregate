import { readFile, writeFile } from 'node:fs/promises';
import { getScenarioReport } from '../demo/scenarios.mjs';
import { scenarios } from '../fixtures/scenarios.mjs';

const output = process.argv[2];
if (!output) throw new Error('Specify the bundled CloudReview.html path.');
const read = name => readFile(new URL('../demo/' + name, import.meta.url), 'utf8');
const [page, css, app, reports, logo, favicon] = await Promise.all([
  read('index.html'), read('styles.css'), read('app.mjs'), read('report.mjs'),
  readFile(new URL('../demo/brand/logo.png', import.meta.url)),
  readFile(new URL('../demo/brand/icon-64.png', import.meta.url)),
]);
const data = Object.fromEntries([
  ['./api/scenarios', scenarios],
  ...scenarios.map(({ id }) => ['./api/scenarios/' + id, getScenarioReport(id)]),
]);
const encoded = JSON.stringify(data).replaceAll('<', '\\u003C');
const imports = /^import[^\r\n]+from '\.\/report\.mjs';\r?\n/u;
if (!imports.test(app)) throw new Error('Cloud app import changed. Update the offline bundle.');
const local = reports.replace(/^export /gmu, '') + '\n' + app.replace(imports, '');
const script = 'globalThis.RESTOREGATE_DEMO_DATA = ' + encoded + ';\n' + local;
if (/<\/script/iu.test(script)) throw new Error('Unexpected script terminator.');
const html = page.replace('<link rel="stylesheet" href="./styles.css">', () => '<style>' + css + '</style>')
  .replace('<script type="module" src="./app.mjs"></script>', () => '<script type="module">' + script + '</script>')
  .replaceAll('./brand/logo.png', () => 'data:image/png;base64,' + logo.toString('base64'))
  .replaceAll('./brand/icon-64.png', () => 'data:image/png;base64,' + favicon.toString('base64'));
await writeFile(output, html, 'utf8');