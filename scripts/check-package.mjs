import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
console.log('name =', pkg.name);
console.log('version =', pkg.version);
console.log('displayName =', pkg.displayName);
console.log('description =', pkg.description);
console.log('hasRepository =', Boolean(pkg.repository));
console.log('files =', JSON.stringify(pkg.files));
console.log('dsh.bundle.patch =', pkg.dsh?.bundle?.patch);
console.log('dsh.client.platform =', pkg.dsh?.client?.platform);
console.log('dsh.client.inject =', JSON.stringify(pkg.dsh?.client?.inject));

const patch = readFileSync('cordis.patch.yml', 'utf8');
console.log('patchHasRoot =', patch.includes("dshHomePath('llm-workbench')"));
console.log('patchHasInsert =', patch.includes('- insert:'));
console.log('patchLines =', patch.trim().split('\n').length);

for (const file of ['dsh/index.js', 'dsh/store.js', 'dsh/providers.js', 'lib/client.js']) {
  const text = readFileSync(file, 'utf8');
  const bad = /\uFFFD/.test(text);
  console.log(`${file}: bytes=${Buffer.byteLength(text)} replacementChars=${bad}`);
}
