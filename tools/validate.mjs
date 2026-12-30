import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import validator from 'gltf-validator';

const dir = process.argv[2];
const files = readdirSync(dir).filter(f => f.endsWith('.glb'));
let errors = files.length === 4 ? 0 : 1;
const out = {};
for (const file of files) {
  const r = await validator.validateBytes(new Uint8Array(readFileSync(`${dir}/${file}`)));
  out[file] = r.issues;
  errors += r.issues.numErrors;
  console.log(file, 'errors:', r.issues.numErrors, 'warnings:', r.issues.numWarnings);
}
writeFileSync(`${dir}/validation.json`, JSON.stringify(out, null, 2));
process.exit(errors ? 1 : 0);
