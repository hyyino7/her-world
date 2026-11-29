import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {workerPolicy,probePort,listenLoopback} from '../../scripts/measure/lib/confinement.mjs';

test('网络规则只允许三个已知端口，缺失、重复或任意端口必须拒绝',()=>{
  const repo=fileURLToPath(new URL('../../',import.meta.url));
  const policy=ports=>workerPolicy(repo,'/tmp/test-profile','/Applications/Test.app',ports);
  const ports={capture:12341,memory:12342,oneBot:12343};
  const rules=policy(ports);
  assert.deepEqual([...rules.matchAll(/localhost:([^"]+)/g)].map(m=>m[1]),['12341','12342','12343']);
  for (const value of [0,12341,'*',undefined,65536]) assert.throws(()=>policy({...ports,memory:value}),/端口/);
});
test('端口探针区分连通、未监听和系统拒绝',async()=>{
  const server=createServer(socket=>socket.end());
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const port=server.address().port;
  try {assert.deepEqual(await probePort(port),{port,denied:false,code:'connected'});}
  finally {await new Promise(resolve=>server.close(resolve));}
  assert.deepEqual(await probePort(port),{port,denied:false,code:'ECONNREFUSED'});
});

test('合成 profile 从包装入口启动 Mnemosyne，父进程指定的端口可达',async t=>{
  const repo=fileURLToPath(new URL('../../',import.meta.url)), dir=mkdtempSync(join(tmpdir(),'measure-memory-'));
  const home=join(dir,'dsh'), modules=join(home,'profiles/desktop/node_modules');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  mkdirSync(modules,{recursive:true});symlinkSync(repo,join(modules,'her-world'),'dir');
  const listener=await listenLoopback(), {port}=listener;
  writeFileSync(join(dir,'input.json'),JSON.stringify({ports:{memory:port}}));
  await listener.close();
  const child=spawn(join(repo,'.venv/bin/python'),[join(repo,'scripts/measure/lib/memory-port.py'),'--port','0',
    '--host','127.0.0.1','--data-dir',join(dir,'bank'),'--token=SYNTHETIC_loopback'],{cwd:dir,timeout:15000,
    env:{HOME:dir,DSH_HOME:home,PYTHONDONTWRITEBYTECODE:'1',PYTHONPATH:join(repo,'vendor/mnemosyne/service/src'),
      CHATPET_MEMORY_SCOPE:JSON.stringify({companionId:'fish',scopeId:'test',bankId:'bank'})}});
  const exited=once(child,'exit');
  try {
    let output='';
    for await (const part of child.stdout) {
      output+=part;
      if (output.includes('DSH_MEMORY_BOUND')) break;
    }
    assert.ok(output.includes('DSH_MEMORY_BOUND 127.0.0.1:'+port+'\n'));
    const response=await fetch('http://127.0.0.1:'+port+'/api/v1/health',{headers:{Authorization:'Bearer SYNTHETIC_loopback'}});
    assert.equal(response.status,200);
  } finally {child.kill();await exited;}
});
