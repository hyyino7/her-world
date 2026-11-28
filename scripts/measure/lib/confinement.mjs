import {dirname,join} from 'node:path';
import {realpathSync} from 'node:fs';

// The actual model can request native filesystem/shell tools. Apply the same
// OS confinement to the preceding fake qualification and all paid workers.
export function workerPolicy(repo, dir, app) {
  const runtime = dirname(dirname(realpathSync(join(repo,'.venv/bin/python'))));
  const reads = [app, runtime, ...['scripts','dist','vendor','node_modules','.venv'].map(p=>join(repo,p)),
    '/System/Library','/System/Volumes/Preboot/Cryptexes/OS/usr','/usr','/bin','/sbin',
    '/Library/Apple','/Library/Preferences','/private/etc','/private/var/db/timezone','/dev/null','/dev/random','/dev/urandom'];
  const subpath = p => '(subpath ' + JSON.stringify(p) + ')';
  return ['(version 1)','(allow default)','(deny file-read-data file-write*)',
    '(allow file-read-data '+reads.map(subpath).join(' ')+' (literal '+JSON.stringify(join(repo,'package.json'))+') (literal "/"))',
    '(allow file-read-data file-write* '+subpath(dir)+')','(allow file-write* (literal "/dev/null"))',
    '(deny network-outbound)','(allow network-outbound (remote ip "localhost:*"))'].join('\n');
}
