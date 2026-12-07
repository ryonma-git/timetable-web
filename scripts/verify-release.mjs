import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
const directory = path.resolve(process.argv[2] || 'dist/public');
const html = await fs.readFile(path.join(directory, 'index.html'), 'utf8');
assert(!html.includes('%VITE_'), 'Unconfigured HTML environment placeholder');
assert(!html.includes('__manus__'), 'Development runtime in production HTML');
const manifest = JSON.parse(await fs.readFile(path.join(directory, 'release-manifest.json'), 'utf8'));
const worker = await fs.readFile(path.join(directory, 'sw.js'), 'utf8');
assert(worker.includes(manifest.buildId), 'Service worker version mismatch');
for (const file of manifest.offlineAssets) await fs.access(path.join(directory, file));
for (const file of await fs.readdir(path.join(directory, 'assets'))) {
  const asset = `assets/${file}`;
  if (/^browserQwen\.worker-.*\.js$/.test(file)) {
    assert(manifest.onDemandAssets?.includes(asset) && !manifest.offlineAssets.includes(asset), 'Qwen worker must load on demand');
  } else assert(manifest.offlineAssets.includes(asset), `Missing offline asset: ${file}`);
}
assert(manifest.offlineAssets.includes('fonts/NotoSansJP-Regular.ttf'), 'Missing offline PDF font');
for (const name of ['about.html', 'privacy.html', 'terms.html']) {
  assert(manifest.offlineAssets.includes(name), `Missing public information page: ${name}`);
  const page = await fs.readFile(path.join(directory, name), 'utf8');
  assert(page.includes('<h1>') && !page.includes('<script'), `Expected a standalone public document: ${name}`);
  for (const link of page.matchAll(/href="\.\/([^"]+)"/g)) await fs.access(path.join(directory, link[1]));
}
const shell = manifest.offlineAssets.find(name => /^app-shell-.*\.html$/.test(name));
assert.equal(await fs.readFile(path.join(directory, shell), 'utf8'), html, 'Offline shell differs from entry HTML');
for (const forbidden of ['__pubtest__', '__manus__', '.DS_Store', 'sample_data.zip']) {
  await assert.rejects(fs.access(path.join(directory, forbidden)), `Unexpected distribution file: ${forbidden}`);
}
const catalog = JSON.parse(await fs.readFile(path.join(directory, 'templates/teaching/index.json'), 'utf8'));
for (const entry of catalog.templates) await fs.access(path.join(directory, 'templates/teaching', entry.file));
if (manifest.distribution === 'guest') {
  assert(catalog.templates.every(entry => entry.sourceKind === 'builtin'), 'Publisher content in guest distribution');
  assert.equal((await fs.readdir(path.join(directory, 'templates/teaching'))).length, catalog.templates.length + 1);
}
const expectedSamples = ['ab', 'homeroom', 'multi', 'senka', 'single'].map(name => `sample_${name}.timetable`).sort();
assert.deepEqual((await fs.readdir(path.join(directory, 'samples'))).sort(), expectedSamples);
for (const file of expectedSamples) {
  const sample = JSON.parse(await fs.readFile(path.join(directory, 'samples', file), 'utf8'));
  assert.equal(sample.meta.school, '架空のサンプル小学校');
  assert.equal(sample.semesters.length, 3);
  assert.equal(sample.semesters.reduce((count, semester) => count + semester.ops.length, 0), 6);
  for (const part of sample.semesters) assert(part.base.every(entry => entry.date >= part.semester.startDate && entry.date <= part.semester.endDate));
}
console.log(`Release verified: ${manifest.distribution}, ${manifest.offlineAssets.length} offline assets, ${catalog.templates.length} templates, 5 fictional samples.`);
