import {connect,createServer} from 'node:net';
import {once} from 'node:events';
import {dirname,join} from 'node:path';
import {realpathSync} from 'node:fs';

// The actual model can request native filesystem/shell tools. Apply the same
// OS confinement to the preceding fake qualification and all paid workers.
export function workerPolicy(repo, dir, app, {capture,memory,oneBot}) {
  const ports = [capture,memory,oneBot];
  if (new Set(ports).size!==3 || ports.some(port=>!Number.isSafeInteger(port) || port<1 || port>65535))
    throw Error('本遍的三个回环端口必须已确定且互异');
  const runtime = dirname(dirname(realpathSync(join(repo,'.venv/bin/python'))));
  const reads = [app, runtime, ...['scripts','dist','vendor','node_modules','.venv'].map(p=>join(repo,p)),
    '/System/Library','/System/Volumes/Preboot/Cryptexes/OS/usr','/usr','/bin','/sbin',
    '/Library/Apple','/Library/Preferences','/private/etc','/private/var/db/timezone','/dev/null','/dev/random','/dev/urandom'];
  const subpath = p => '(subpath ' + JSON.stringify(p) + ')';
  return ['(version 1)','(allow default)','(deny file-read-data file-write*)',
    '(allow file-read-data '+reads.map(subpath).join(' ')+' (literal '+JSON.stringify(join(repo,'package.json'))+') (literal "/"))',
    '(allow file-read-data file-write* '+subpath(dir)+')','(allow file-write* (literal "/dev/null"))',
    '(deny network-outbound)',...ports.map(port=>'(allow network-outbound (remote ip "localhost:'+port+'"))')].join('\n');
}

export async function listenLoopback() {
  const server = createServer(socket=>socket.end());
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return {port:server.address().port,close:()=>server.listening ? new Promise(resolve=>server.close(resolve)) : Promise.resolve()};
}

// A refused connection or a timeout does not prove that the sandbox denied it.
export function probePort(port) {
  return new Promise(resolve=>{
    const socket = connect(port,'127.0.0.1');
    function finish(code) {
      socket.destroy();
      resolve({port,denied:code==='EPERM' || code==='EACCES',code});
    }
    socket.once('connect',()=>finish('connected'));
    socket.once('error',error=>finish(error.code));
    socket.setTimeout(3000,()=>finish('timeout'));
  });
}
