import {setTimeout as delay} from 'node:timers/promises';
import {connect,createServer} from 'node:net';
import {once} from 'node:events';
import {dirname,join} from 'node:path';
import {realpathSync} from 'node:fs';

// 受限假跑使用系统沙箱限制文件访问，只放行本遍指定的回环端口。
export function workerPolicy(repo, dir, app, {capture,memory}) {
  const ports = [capture,memory];
  if (new Set(ports).size!==ports.length || ports.some(port=>!Number.isSafeInteger(port) || port<1 || port>65535))
    throw Error('本遍的两个回环端口必须已确定且互异');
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

export async function until(predicate, label, timeout = 30000) {
  const start = performance.now();
  do {
    const result = await predicate();
    if (result) return result;
    await delay(30);
  } while (performance.now() - start < timeout);
  throw Error('timeout: ' + label);
}
