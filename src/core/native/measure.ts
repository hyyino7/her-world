import {readFileSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';

const names = ['recall', 'retire', 'slim', 'lifeTools', 'series'] as const;
type Switch = typeof names[number];
export type MeasureSwitches = Pick<ReadonlySet<Switch>, 'has' | typeof Symbol.iterator>;

export function measureSwitches(env = process.env, warn = console.warn): MeasureSwitches {
  const off = new Set<Switch>();
  const view = Object.freeze({has: off.has.bind(off), [Symbol.iterator]: off.values.bind(off)});
  const value = env.CHATPET_MEASURE_OFF?.trim();
  if (!value) return view;
  const home = env.DSH_HOME, run = env.CHATPET_MEASURE_RUN;
  let matched = false;
  if (home && isAbsolute(home) && run) {
    try {
      matched = JSON.parse(readFileSync(join(home, 'measure-run.json'), 'utf8')).run === run;
    } catch { /* An absent or invalid marker also identifies an ordinary profile. */ }
  }
  if (!matched) {
    warn('Her World: ignoring measurement switches without a matching run marker');
    return view;
  }
  for (const item of value.split(',').map(name => name.trim())) {
    const known = names.find(name => name === item);
    if (!known) throw Error('Her World: unknown measurement switch');
    off.add(known);
  }
  warn('Her World measurement switches disabled:', [...off].join(','));
  return view;
}
