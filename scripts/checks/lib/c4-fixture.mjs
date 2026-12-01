import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {save} from './c4-packages.mjs';

export class FixtureUnavailable extends Error {}

export const samples = {'self.md':'SYNTHETIC_C4_SELF', 'diary/2026-01-01.md':'SYNTHETIC_C4_DIARY',
  'self.history/2026-01-01.md':'SYNTHETIC_C4_HISTORY'};
export const reply = 'SYNTHETIC_C4_REPLY';
export const truthSamples = {
  'self.md':'\ufeff合成自述\r\n第一版\r\n\r\n',
  'diary/2026-01-01.md':'\ufeff合成日记\r\n\r\n',
  'diary/2026-01-02.md':'',
  'self.history/2026-01-01.md':'\ufeff合成同日留底\r\n',
};
export function fixture(dir) {
  for (const child of ['workspace','home','dsh','agents','tmp','samples']) mkdirSync(join(dir, child));
  for (const [name, value] of Object.entries(samples)) {
    const path = join(dir, 'samples', name);
    mkdirSync(dirname(path), {recursive:true});
    writeFileSync(path, value, {flag:'wx'});
  }
  verifyFiles(join(dir, 'samples'));
  save(join(dir, 'state.json'), {});
}
export function seedWriting(root) {
  for (const name of Object.keys(samples)) {
    const path = join(root, '.chatpet', name);
    mkdirSync(dirname(path), {recursive:true});
    writeFileSync(path, readFileSync(join(dirname(root), 'samples', name)));
  }
}
export function verifyFiles(directory) {
  for (const [name, value] of Object.entries(samples)) assert.equal(readFileSync(join(directory, name), 'utf8'), value);
}
