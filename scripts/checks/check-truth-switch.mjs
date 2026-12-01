import assert from 'node:assert/strict';
import {createWriteStream, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {captureServer} from '../measure/capture-server.mjs';
import {listenLoopback, probePort} from '../measure/lib/confinement.mjs';
import {fixture, truthSamples} from './lib/c4-fixture.mjs';
import {install, pack, prepareDependencies, read, save, toolEnv} from './lib/c4-packages.mjs';
import {open} from './lib/c4-profile.mjs';
import {launch, profileEnvironment} from './lib/c4-run.mjs';
import {compactEntries} from './lib/c4-compaction.mjs';
import {rawLog, talk} from './lib/c4-sessions.mjs';
import {extractCandidateScripts} from './lib/c5-offline.mjs';
import {exerciseRestore,runRestoreCases} from './lib/c5-restore.mjs';

const executable = fileURLToPath(import.meta.url);
const initial = new Map(Object.entries(truthSamples).map(([k,v])=>[k,Buffer.from(v)]));
const self = 'self.md', day = '2026-01-01', diary = 'diary/'+day+'.md', snapshot = 'self.history/'+day+'.md';
const nextDiary = 'diary/2026-01-03.md';
const version2 = Buffer.from('提交之后尚未导出\r\n');
const version3 = Buffer.from('升级后新增的自述\r\n\r\n');
const oldSelf = '旧版保存的自述\r\n\r\n';
const oldDiary = Buffer.from('降级后补写的空白页\r\n');
const rule = 'SYNTHETIC_C5 独立规则';
const stages = ['baseline','hot','abandon','crash','stale','recover','current','legacy-edit','reupgrade','verify'];
const older = new Set(['baseline','abandon','stale','legacy-edit','file-old']);
const baselines = ['v0.12.0','v0.13.0-rc.1','v0.13.0-rc.2','v0.6.0'];

function identity(name) {
  return name === self ? {record:'self',key:'self'} :
    {record:name.startsWith('diary/') ? 'diary' : 'self-snapshot', key:name.slice(-13,-3)};
}
const location = (p,name) => join(p.root,'.chatpet',name);
function checkExports(p, changes={}) {
  const expected=new Map([...initial,...Object.entries(changes)]);
  for (const [name,raw] of expected) assert.deepEqual(readFileSync(location(p,name)),raw,name);
}
async function checkBankRecords(p, records, changes={}) {
  const expected = new Map([...initial,...Object.entries(changes)]);
  const {exports} = await records.bankIndex();
  for (const [name, value] of expected) {
    const [version, raw] = Buffer.isBuffer(value) ? ['1',value] : value;
    const entry = await records.read(identity(name));
    assert.equal(entry?.version,version,name);
    assert.deepEqual(entry.bytes,raw,name);
    const ledger = exports.find(row=>row.path===name);
    assert.equal(ledger?.confirmed_version,Number(version),name);
    assert.equal(ledger?.confirmed_sha256,entry.sha256,name);
    assert.equal(ledger?.target_version,null,name);
    assert.deepEqual(readFileSync(location(p,name)),raw,name);
  }
  assert.equal(readFileSync(join(p.root,'AGENTS.md'),'utf8'),rule);
}
async function writeRecord(records, name, raw, expected, publish=true) {
  const receipt = await records.writeBank({...identity(name),bytes:raw,expected,source:'console',
    ...(name.startsWith('diary/') ? {openDays:[identity(name).key]} : {}),requestId:'c5:' + name + ':' + expected},publish);
  assert.equal(receipt.status,'written',name);
  if (publish) assert.equal(receipt.exported,true,name);
  return receipt.entry.version;
}
async function oldRead(p, expected, expectedDiary=initial.get(diary)) {
  const form=await p.host.records.readSelf(p.workspace.id);
  assert.equal(form.text.replace(/^\ufeff/,''), expected.toString().replace(/^\ufeff/,''));
  const modern='memory/records/companion-writing.js', dist=join(p.profile,'node_modules/her-world/dist/src');
  const {readCompanionWriting}=await p.fromPackage(existsSync(join(dist,modern)) ? modern : 'core/companion-writing.js');
  const scope={id:p.workspace.id,directory:location(p,''),sessionIds:p.sessionIds(),isHome:()=>false,timeZone:'UTC'};
  const actual=await readCompanionWriting(p.host,scope,diary);
  assert.equal(actual.replace(/^\ufeff/,''),expectedDiary.toString().replace(/^\ufeff/,''));
}
async function evidence(p,state,seed=false) {
  const memory=p.host.native.memory;
  if (seed) {
    const {resolveCompanionHome}=await p.fromPackage('core/companion-foundation.js');
    const home=await resolveCompanionHome(p.ctx,p.host);
    state.home=await talk(p,'c5_baseline',home);
    state.checkpoint=(await compactEntries(p,'baseline',{home:state.home},false)).home;
    await memory.prepare(state.home);
    const bank=memory.connection;
    state.memories=[];
    for (const label of ['eligible','withdrawn']) {
      const content='SYNTHETIC_C5_' + label, source='c5-' + label;
      await bank.call('observe',{source_id:source,content,revision:'1',actor_id:p.config.ownerActorId});
      const created=await bank.call('propose',{operation_id:source,content,sources:[{id:source,revision:'1'}]});
      if (label==='withdrawn') await bank.call('withdraw',{memory_id:created.id,expected_version:created.version});
      state.memories.push({id:created.id,revision:String(created.version),source});
    }
  }
  const {events}=await rawLog(p,state.home), checkpoint=state.checkpoint;
  const committed=events.find(row=>row.seq===checkpoint.seq);
  assert.equal(committed?.type,'compaction/summary');
  assert.deepEqual(committed.data.summary.map(block=>block.text),[checkpoint.text]);
  await memory.prepare(state.home);
  const [kept,withdrawn]=state.memories, bank=memory.connection;
  assert.equal(await bank.validate({sources:[{id:kept.source,revision:'1'}],memories:[{id:kept.id,revision:kept.revision}]}),'eligible');
  await assert.rejects(bank.call('read',{memory_id:withdrawn.id}),{status:409});
  const recalled=await bank.call('recall',{query:'SYNTHETIC_C5_withdrawn',limit:30});
  assert.ok(!recalled.records.some(row=>row.memory.id===withdrawn.id));
}
async function exercise(p, state, input, crash) {
  const stage=input.truthSwitch, host=p.host;
  if (stage==='baseline') {
    for (const [name,raw] of initial) writeFileSync(location(p,name),raw);
    writeFileSync(join(p.root,'AGENTS.md'),rule);
    await oldRead(p,initial.get(self));
    if (!input.withoutBank) await evidence(p,state,true);
    return;
  }
  const records=host.records.forWorkspace?.(p.workspace.id);
  if (records) {
    assert.ok(await records.awaitWriteReady() && records.ready,'C5_RECORDS_NOT_READY');
    assert.equal(records.mode, ['hot','file','seed-person'].includes(stage) ? 'file' : 'bank');
  }
  if (input.restore && !stages.includes(stage))
    return exerciseRestore(p,state,stage,records,{oldRead,checkBankRecords,checkExports,evidence,writeRecord,
      self,diary,snapshot,nextDiary,initial});
  if (!input.withoutBank) await evidence(p,state);
  switch(stage) {
    case 'hot':
      assert.match(records.progressMessage,/重启 DSH 后迁入记忆库/);
      assert.equal(await records.call('record_migration_read'),null);
      checkExports(p);
      break;
    case 'abandon':
    case 'stale':
      checkExports(p);
      await oldRead(p,initial.get(self));
      break;
    case 'crash': {
      checkExports(p);
      assert.equal((await records.call('record_migration_read')).phase,'switched');
      await checkBankRecords(p,records);
      // Stop the running package after SQLite commits and before its normal export.
      const bank=records.bank;
      records.bank=async (operation,args,validate)=>{
        if (operation==='record_export_begin') {
          const {exports}=await records.bankIndex();
          const ledger=exports.find(row=>row.path===self);
          assert.equal(ledger.target_version,2);
          assert.equal(ledger.confirmed_version,1);
          checkExports(p);
          crash();
        }
        return bank(operation,args,validate);
      };
      await writeRecord(records,self,version2,'1');
      assert.fail('C5_DID_NOT_CRASH');
      break;
    }
    case 'recover':
      await checkBankRecords(p,records,{[self]:['2',version2]});
      break;
    case 'current':
      await writeRecord(records,self,version3,'2');
      await writeRecord(records,nextDiary,Buffer.from('新版补写缺页\r\n'),'0');
      await checkBankRecords(p,records,{[self]:['3',version3],[nextDiary]:Buffer.from('新版补写缺页\r\n')});
      break;
    case 'legacy-edit': {
      await oldRead(p,version3);
      checkExports(p,{[self]:version3,[nextDiary]:Buffer.from('新版补写缺页\r\n')});
      const form=await host.records.readSelf(p.workspace.id);
      await host.records.saveSelf(p.workspace.id,form.revision,oldSelf);
      assert.deepEqual(readFileSync(location(p,self)),Buffer.from(oldSelf));
      writeFileSync(location(p,'diary/2026-01-02.md'),oldDiary);
      writeFileSync(location(p,snapshot),'旧包覆盖的同日快照');
      rmSync(location(p,diary));
      break;
    }
    case 'reupgrade':
    case 'verify': {
      await checkBankRecords(p,records,{[self]:['4',Buffer.from(oldSelf)],
        'diary/2026-01-02.md':['2',oldDiary],[nextDiary]:Buffer.from('新版补写缺页\r\n')});
      assert.deepEqual((await records.call('record_versions',identity(self))).map(row=>row.version),[4,3,2,1]);
      assert.equal((await records.call('record_versions',identity(snapshot))).length,1);
      const notices=await records.takeNoticeMessages();
      if (stage==='reupgrade') assert.deepEqual(notices,['降级期间删掉了 1 个日记或自述文件，记忆库里的版本保留，已重新导出。']);
      else assert.deepEqual(notices,[]);
      break;
    }
    case 'file': {
      assert.equal(host.native.memory,undefined);
      const previous=await records.read(identity(self));
      const receipt=await records.write({...identity(self),bytes:Buffer.from(oldSelf),expected:previous.version,
        requestId:'c5-file',source:'console'});
      assert.equal(receipt.status,'written');
      assert.match(receipt.entry.version,/^[a-f0-9]{12}$/);
      checkExports(p,{[self]:Buffer.from(oldSelf)});
      break;
    }
    case 'file-old':
      await oldRead(p,Buffer.from(oldSelf));
      checkExports(p,{[self]:Buffer.from(oldSelf)});
      break;
    default: assert.fail('C5_UNKNOWN_STAGE');
  }
}

async function worker() {
  const dir=dirname(realpathSync(process.cwd())), report=join(dir,'phase.json');
  const input=read(join(dir,'input.json')), state=read(join(dir,'state.json'));
  let result;
  try {
    await using cleanup = new AsyncDisposableStack();
    assert.ok((await probePort(input.probe)).denied,'C5_ISOLATION_FAILED');
    const p=await open(input,state,cleanup);
    assert.equal(p.version,'0.2.2-rc.5','C5_HOST_NOT_RC5');
    await exercise(p,state,input,()=>{
      save(report,{ok:true,stage:input.truthSwitch,version:p.version,killedAfterCommit:true});
      process.kill(-process.pid,'SIGKILL');
    });
    assert.deepEqual(p.trace.blocked,[]);
    save(join(dir,'state.json'),state);
    result={ok:true,stage:input.truthSwitch,version:p.version};
  } catch(error) {
    result={ok:false,stage:input.truthSwitch,detail:error.message};
    process.exitCode=1;
  }
  save(report,result);
}

async function runC5Stage({app,dir,pkg,stage,withoutBank=false,capture,probe,output,label,extra={}}) {
  const memory=await listenLoopback();
  const ports={capture:Number(new URL(capture.baseURL).port),memory:memory.port};
  await memory.close();
  save(join(dir,'input.json'),{truthSwitch:stage,phase:stage==='baseline'?'baseline':'candidate',
    withoutBank, app, legacyChannels:pkg.hasChannelExport,version:pkg.version,ports,baseURL:capture.baseURL,probe:probe.port,...extra});
  const receipt=join(dir,'phase.json');
  rmSync(receipt,{force:true});
  const log=createWriteStream(join(output,label+'.log'),{flags:'wx',mode:0o600});
  await new Promise((ready,reject)=>log.once('open',ready).once('error',reject));
  const requests=capture.posts.length;
  let exit;
  try {exit=await launch(app,dir,profileEnvironment(dir,capture.token),ports,log,executable);}
  finally {log.close();}
  const answer=existsSync(receipt) ? read(receipt) : undefined;
  const crashed=stage==='crash';
  assert.ok(answer?.ok && answer.version==='0.2.2-rc.5' && answer.stage===stage &&
    (crashed ? exit.signal==='SIGKILL' && answer.killedAfterCommit : exit.code===0),
    answer?.detail ?? (exit.signal==='SIGABRT' ? 'ENV_ELECTRON_SIGABRT' : 'C5_WORKER_' + (exit.signal ?? exit.code)));
  assert.ok(capture.posts.slice(requests).every(post=>post.complete && post.status===200));
}

async function matrix() {
  const args=process.argv.slice(2).filter(arg=>arg!=='--');
  const {values}=parseArgs({args,options:{candidate:{type:'string',default:'HEAD'},'official-v060':{type:'string'},
    baseline:{type:'string',multiple:true},route:{type:'string',default:'direct'}}});
  assert.ok(['direct','restore'].includes(values.route),'--route 仅接受 direct 或 restore');
  const restore=values.route==='restore', route=restore ? '恢复旧备份' : '直接换旧包';
  const tags=values.baseline ?? baselines;
  assert.ok(tags.every(tag=>baselines.includes(tag)) && new Set(tags).size===tags.length);
  assert.ok(!tags.includes('v0.6.0') || values['official-v060'],'需要 --official-v060 <0.6.0 正式原包>');
  const output=realpathSync(mkdtempSync(join(tmpdir(),'her-world-c5-'))), env=toolEnv(output);
  const checks=[], packages=[], result=join(output,'result.json');
  const routes={'直接换旧包':restore ? '未执行' : '已选定','恢复旧备份':restore ? '已选定' : '未执行'};
  let active;
  try {
    const app='/Applications/DeepSeek Harness.app/Contents';
    const candidate=pack(values.candidate,'candidate',false,output,env);
    packages.push(candidate);
    const scripts=restore ? extractCandidateScripts(candidate,output,env) : undefined;
    await using resources = new AsyncDisposableStack();
    const capture=await captureServer({reply:meta=>meta.reply});
    resources.defer(capture.close);
    const probe=await listenLoopback();
    resources.defer(probe.close);
    assert.equal((await probePort(probe.port)).code,'connected');
    for (const [i,tag] of tags.entries()) {
      active={tag,stage:'pack',route};
      try {
        const official=tag==='v0.6.0';
        const baseline=pack(official ? values['official-v060'] : tag,'baseline-'+i,!official,output,env);
        assert.equal(baseline.version,tag.slice(1));
        packages.push(baseline);
        const deps=prepareDependencies(output,env,baseline,candidate);
        if (restore) {
          await runRestoreCases({tag,baseline,candidate,app,scripts,env,deps,
            run:(dir,pkg,stage,scenario,extra)=>runC5Stage({app,dir,pkg,stage,capture,probe,output,
              label:[i,'restore',scenario,stage,extra?.repeat?'repeat':null].filter(x=>x!==null).join('-'),extra:{restore:true,...extra}}),
            record:row=>checks.push({...row,route}),
          });
        } else {
          for (const withoutBank of [false,true]) {
            await using profile = new AsyncDisposableStack();
            const dir=realpathSync(mkdtempSync(join(tmpdir(),'her-world-c5-profile-')));
            profile.defer(()=>rmSync(dir,{force:true,recursive:true}));
            fixture(dir);
            let selected;
            for (const stage of withoutBank ? ['baseline','file','file-old'] : stages) {
              active={tag,stage,withoutBank,route};
              const pkg=older.has(stage) ? baseline : candidate;
              if (pkg!==selected) install(dir,pkg,deps,env);
              selected=pkg;
              await runC5Stage({app,dir,pkg,stage,withoutBank,capture,probe,output,label:[i,withoutBank?'file':'bank',stage].join('-')});
              checks.push({...active,status:'通过'});
            }
          }
        }
      } catch(error) {
        checks.push({...active,status:'失败',detail:error.message});
      }
      save(result,{packages,checks,routes,hosts:{'0.2.2-rc.5':'已运行','0.2.2-rc.1':'未适用'}});
    }
  } catch(error) {checks.push({...active,status:'失败',detail:error.message});}
  save(result,{packages,checks,routes,hosts:{'0.2.2-rc.1':'未适用'}});
  const failures=checks.filter(row=>row.status==='失败');
  const skipped=restore ? '直接换旧包' : '恢复旧备份';
  console.log('C5 '+route+'通过 '+(checks.length-failures.length)+'，失败 '+failures.length+'；'+skipped+'未执行；宿主 rc.1 未适用\n'+result);
  process.exitCode=Number(failures.length>0);
}

if (process.versions.electron) await worker();
else await matrix();
