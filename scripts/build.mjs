import { cp, mkdir, writeFile } from 'node:fs/promises';
import { getScenarioReport } from '../demo/scenarios.mjs';
import { scenarios } from '../fixtures/scenarios.mjs';

const output = new URL('../dist/', import.meta.url);
await mkdir(output, { recursive: true });
for (const name of ['index.html', 'styles.css', 'app.mjs', 'report.mjs']) {
  await cp(new URL('../demo/' + name, import.meta.url), new URL(name, output));
}
await cp(new URL('../demo/brand/', import.meta.url), new URL('brand/', output), { recursive: true });
await mkdir(new URL('data/', output), { recursive: true });
await writeFile(new URL('data/scenarios.json', output), JSON.stringify(scenarios, null, 2));
for (const scenario of scenarios) {
  await writeFile(new URL('data/' + scenario.id + '.json', output), JSON.stringify(getScenarioReport(scenario.id), null, 2));
}
process.stdout.write('Static demo generated in dist/.\n');
