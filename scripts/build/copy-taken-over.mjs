import {copyFileSync, mkdirSync, readdirSync} from 'node:fs';
import {join, resolve} from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const source = join(root, 'src/world/life');
const output = join(root, 'dist/src/world/life');
mkdirSync(output, {recursive: true});
for (const name of readdirSync(source)) {
  if (name.endsWith('.js') || name.endsWith('.d.ts') || name === 'origin.json') {
    copyFileSync(join(source, name), join(output, name));
  }
}
