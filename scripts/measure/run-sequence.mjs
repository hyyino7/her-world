import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,existsSync,readFileSync,writeFileSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {captureServer} from './capture-server.mjs';
import {app} from './lib/profile.mjs';
import {oneBotPeer} from '../lib/check-messaging.mjs';
import {listenLoopback,probePort,workerPolicy} from './lib/confinement.mjs';

const repo = realpathSync(fileURLToPath(new URL('../../',import.meta.url)));
const worker = fileURLToPath(new URL('./lib/worker.mjs',import.meta.url));
const json = (file,value) => writeFileSync(file,JSON.stringify(value,null,2)+'\n',{mode:0o600});
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
export const cache = join(repo,'.cache/measure');
const sequence = JSON.parse(readFileSync(new URL('./sequence.json',import.meta.url)));
const actionEntries = {enable:'life',wake:'life',water:'life',review:'review',compact:'maintenance'};
const entries = new Map(sequence.steps.map(s=>[s.id,s.action ? actionEntries[s.action] : 'qq-owner']));
function pack(root, work, reference, tag) {
  const source = reference ? join(work,'reference') : repo;
  const env = {PATH:dirname(process.execPath)+':/usr/bin:/bin',HOME:work,TMPDIR:work,
    npm_config_offline:'true',npm_config_ignore_scripts:'true',XDG_CONFIG_HOME:work,CI:'true'};
  if (reference) {
    mkdirSync(source);
    const tar = join(work,'reference.tar');
    execFileSync('/usr/bin/git',['archive','-o',tar,tag],{cwd:repo,env});
    execFileSync('/usr/bin/tar',['xf',tar,'-C',source],{env});
  }
  const pnpm = process.env.npm_execpath || execFileSync('mise',['which','pnpm'],{cwd:repo,encoding:'utf8'}).trim();
  const tgz = join(root,reference ? 'reference.tgz' : 'candidate.tgz');
  execFileSync(pnpm,['pack','--out',tgz],{cwd:source,env,stdio:'pipe'});
  return {tgz,sha256:digest(tgz)};
}

// Each adapter stream owns its own HTTP counter. The synthetic home is serial;
// match ledger rows by session, purpose and completion order within that step.
export function reconcile(result, posts) {
  const errors = [], joined = [], pending = new Map(), usedRows = new Set();
  for (const p of posts) {
    const key = JSON.stringify([p.run,p.step,p.attempt,p.session,p.request]);
    if (!pending.has(key)) pending.set(key,[]);
    pending.get(key).push(p);
  }
  for (const s of result.streams) {
    const key = JSON.stringify([s.run,s.step,s.attempt,s.session,s.request]);
    const http = pending.get(key) ?? [], row = result.ledger.find(r => r.rowid === s.ledgerRow);
    const entry = s.purpose==='compaction' ? 'maintenance' : entries.get(s.step);
    if (!entry || row?.entry!==entry) errors.push('entry-mismatch '+key);
    if (!s.ended || s.overlap || !row || usedRows.has(row.rowid) || row.session_id !== s.session || row.purpose !== s.purpose ||
        !http.length || s.httpAttempt !== http.length || http.some((p,n)=>p.httpAttempt !== n+1)) errors.push('unaligned '+key);
    const last = http.at(-1);
    if (last?.complete && row && (last.usage.input_tokens !== row.input_miss || last.usage.output_tokens !== row.output ||
        (last.usage.cache_read_input_tokens ?? null) !== row.cache_read || (last.usage.cache_creation_input_tokens ?? null) !== row.cache_write))
      errors.push('usage-mismatch '+key);
    if (row) usedRows.add(row.rowid);
    joined.push({key,ledgerRow:row?.rowid,attempts:http.length,purpose:s.purpose});
    pending.delete(key);
  }
  if (pending.size || result.ledger.length !== result.streams.length || !joined.length) errors.push('unmatched-count');
  if (result.blocked.length) errors.push('unexpected-endpoint');
  return {errors,joined};
}

function execute(env, root, confine, ports, peer, deliveries) {
  return new Promise((resolve,reject) => {
    const binary = join(app,'MacOS/DeepSeek Harness'), args = ['--expose-internals',worker];
    const child = spawn(confine ? '/usr/bin/sandbox-exec' : binary,
      confine ? ['-p',workerPolicy(repo,dirname(root),app,ports),binary,...args] : args,
      {cwd:root,env,stdio:['inherit','inherit','inherit','ipc'],timeout:45*60000});
    deliveries.send = packet=>{
      if (child.connected) child.send(packet,()=>{});
    };
    child.on('message',packet=>{
      if (packet?.type==='qq-input' && peer.client) peer.client.send(JSON.stringify(packet.message));
    });
    child.on('error',reject);
    child.on('exit',(code,signal)=>code === 0 ? resolve() : reject(Error('rc.5 worker: ' + (signal ?? code))));
  });
}

export async function experiment(action, {reference = false,confine = false,tag='v0.8.0',presetChecks=false} = {}) {
  mkdirSync(cache,{recursive:true,mode:0o700});
  const output = mkdtempSync(join(cache,'experiment-'));
  const work = join(realpathSync(tmpdir()),presetChecks ? 'her-world-preset-c2' : 'her-world-cost-baseline-1b');
  mkdirSync(work,{mode:0o700}); // Exclusive: never reuse or remove another experiment's directory.
  const dir = join(work,'run');
  console.log('测量结果',output);
  try {
    const candidate = pack(output,work,false), original = reference && pack(output,work,true,tag);
    let n = 0;
    async function run({off,reference = false,perspective,override} = {}) {
      const id = String(++n).padStart(3,'0') + '-' + (off || 'baseline');
      const dest = join(output,id), root = join(dir,'workspace'), home = join(dir,'dsh');
      mkdirSync(dest);
      const capture = await captureServer({file:join(dest,'http.jsonl'),intervalMs:sequence.requestIntervalMs,reply:meta=>meta.reply});
      const cleanup = new AsyncDisposableStack();
      cleanup.defer(capture.close);
      try {
        const deliveries = {};
        const peer = await oneBotPeer(action=>{
          if (action.action==='send_private_msg' && String(action.params.user_id)==='101')
            deliveries.send?.({type:'qq-delivery',message:action.params.message,at:Number(process.hrtime.bigint())/1e6});
        });
        cleanup.defer(peer.close);
        let probe;
        if (confine) {
          probe = await listenLoopback();
          cleanup.defer(probe.close);
          assert.equal((await probePort(probe.port)).code,'connected','合成探针监听不可达');
        }
        const memory = await listenLoopback();
        cleanup.defer(memory.close);
        const ports = {capture:Number(new URL(capture.baseURL).port),memory:memory.port,oneBot:peer.ws.address().port};
        mkdirSync(dir);
        for (const d of [root,home,join(dir,'agents'),join(dir,'home'),join(dir,'tmp')]) mkdirSync(d);
        const selected = reference ? original : candidate;
        assert.equal(digest(selected.tgz),selected.sha256);
        const pkg = join(home,'profiles/desktop/node_modules/her-world');
        mkdirSync(pkg,{recursive:true});
        execFileSync('/usr/bin/tar',['xzf',selected.tgz,'--strip-components','1','-C',pkg],{env:{PATH:'/usr/bin:/bin'}});
        const env = {PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8',TZ:'Asia/Ho_Chi_Minh',HOME:join(dir,'home'),
          TMPDIR:join(dir,'tmp'),PYTHONPATH:dir,PYTHONDONTWRITEBYTECODE:'1',ELECTRON_RUN_AS_NODE:'1',
          DSH_HOME:home,DSH_AGENTS_HOME:join(dir,'agents'),DSH_TELEMETRY_DISABLED:'1',
          CHATPET_MEASURE_RUN:randomUUID(),CHATPET_MEASURE_TOKEN:capture.token};
        if (off !== undefined) env.CHATPET_MEASURE_OFF = off;
        json(join(home,'measure-run.json'),{run:env.CHATPET_MEASURE_RUN});
        const input={id,off,reference,perspective,presetChecks,override,baseURL:capture.baseURL,ports,probe:probe?.port};
        json(join(dir,'input.json'),input);
        await memory.close(); // Hand this exact port to the packaged Python service.
        try {
          await execute(env,root,confine,ports,peer,deliveries);
          if (presetChecks && !reference) {
            json(join(dir,'input.json'),{...input,resumeChecks:true});
            await execute(env,root,confine,ports,peer,deliveries);
          }
        }
        catch (error) {
          if (probe && existsSync(join(dir,'probe.json'))) json(join(dest,'probe.json'),JSON.parse(readFileSync(join(dir,'probe.json'))));
          throw error;
        }
        const result = JSON.parse(readFileSync(join(dir,'result.json')));
        if (probe) {
          result.portProbe = JSON.parse(readFileSync(join(dir,'probe.json')));
          assert.equal(result.portProbe.port,probe.port);
          assert.equal(result.portProbe.denied,true);
        }
        if (presetChecks) {
          assert.deepEqual(result.blocked,[]);
          assert.ok(capture.posts.every(post=>post.complete && post.status===200));
          assert.equal(capture.posts.length,result.streams.length);
          json(join(dest,'run.json'),result);
          return {...result,posts:capture.posts};
        }
        const {joined,errors} = reconcile(result,capture.posts);
        result.errors.push(...errors);
        Object.assign(result,{id,joined,packageHash:selected.sha256,valid:!result.errors.length});
        if (perspective) result.alignmentErrors = errors;
        json(join(dest,'run.json'),result);
        return {...result,posts:capture.posts};
      } finally {
        await cleanup.disposeAsync();
        rmSync(dir,{recursive:true,force:true});
      }
    }
    return await action({output,run,save:(name,value)=>json(join(output,name),value)});
  } finally { rmSync(work,{recursive:true,force:true}); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode,...extra] = process.argv.slice(2);
  assert.ok(!extra.length && ['--confined-fake','--confined-perspective'].includes(mode));
  const {offline,perspective} = await import('./request-diff.mjs');
  await experiment(mode === '--confined-perspective' ? perspective : offline,{confine:true});
}
