import crypto from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';

// Only in the disposable worker. Credential/nonces still use OS entropy.
// Wall time moves at step boundaries, elapsed time and deadlines stay monotonic.
export function fixtureClock(dir, initial) {
  const NativeDate = Date;
  let now = NativeDate.parse(initial);
  const counters = new Map();
  globalThis.Date = class extends NativeDate {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };
  // Background persistence and socket bookkeeping may draw random IDs between
  // foreground calls. Give each call path its own deterministic sequence.
  function bytes() {
    const sites = new Error().stack.split('\n').slice(2,10)
      .map(line => line.trim().replace(/:\d+:\d+/g,'').replace(/(?:file:\/\/)?(?:\/[^ ()]+)+\/([^/ ()]+)(?=\)?$)/g,'$1'));
    // The QQ producer awaits the queue before minting its ID. Frames above
    // qq-home belong to whichever timer/event resumed it and are not identity.
    const producer = sites.findIndex(site => site.includes('qq-home.js'));
    const key = JSON.stringify([now,producer < 0 ? sites : ['qq-home']]);
    const n = (counters.get(key) ?? 0) + 1;
    counters.set(key,n);
    return crypto.createHash('sha256').update(key + n).digest();
  }
  const uuid = () => {
    const h = bytes().toString('hex');
    return h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);
  };
  crypto.randomUUID = uuid;
  Object.defineProperty(globalThis.crypto,'randomUUID',{value:uuid});
  const entropy = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  Object.defineProperty(globalThis.crypto,'getRandomValues',{value:array => {
    if (array instanceof Uint8Array && array.byteLength === 16) {
      array.set(Buffer.from(uuid().replaceAll('-',''),'hex'));
      return array;
    }
    return entropy(array);
  }});
  syncBuiltinESMExports();
  Math.random = () => bytes().readUInt32LE() / 4294967296;
  function set(time) {
    now = time;
    writeFileSync(join(dir,'clock'),String(now));
  }
  set(now);
  // Mnemosyne's evidence projection includes generated Bank IDs and dates.
  // Seed its record-ID source only; do not seed the Memory bearer token.
  writeFileSync(join(dir,'sitecustomize.py'), `import datetime, itertools, os
from pathlib import Path
clock = Path(__file__).with_name("clock")
original = datetime.datetime
class FixedDate(original):
    @classmethod
    def now(cls, tz=None):
        return cls.fromtimestamp(int(clock.read_text()) / 1000, tz)
datetime.datetime = FixedDate
if os.environ.get("CHATPET_MEMORY_SCOPE"):
    from cognitive_memory.storage import ids
    counters = {}
    def record_id(prefix):
        seq = next(counters.setdefault(prefix, itertools.count(1)))
        return f"{prefix}_{int(clock.read_text()):x}{seq:010x}"
    ids.new_id = record_id
`);
  return set;
}
