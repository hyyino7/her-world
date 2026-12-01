#!/usr/bin/env node
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {closeSync,existsSync,lstatSync,mkdirSync,mkdtempSync,openSync,readFileSync,readdirSync,realpathSync,rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {boundMemoryDirectory,copyDatabase,inspectRepoBinding,assertStopped} from '../lib/repo-storage.mjs';
import {fingerprint,install,pack,prepareDependencies,read,repo,save,toolEnv} from '../checks/lib/c4-packages.mjs';
import {open} from '../checks/lib/c4-profile.mjs';
import {launch,profileEnvironment} from '../checks/lib/c4-run.mjs';
import {listenLoopback} from '../measure/lib/confinement.mjs';
import {recordFileKeys,recordPath,readRecordFile,sha256} from '../../dist/src/memory/records/export-check.js';

const script=fileURLToPath(import.meta.url);
const app='/Applications/DeepSeek Harness.app/Contents';
const lastRelease='0.13.0-rc.2';
const phases=['before','migrate','previous','reupgrade'];
const emptyCounts=()=>({diary:0,snapshot:0,self:0,emptySelf:0,migrated:0,exported:0,tooLarge:0,skipped:0,mismatched:0,unreadable:0});
const result=(ok,counts,codes=[])=>({ok,counts,codes});
function requireCode(condition,code) {
  if (!condition) throw Object.assign(Error(code),{checkpointCode:code});
}
function within(root,path) {
  const local=relative(root,path);
  return local!=='' && local!=='..' && !local.startsWith('..'+sep) && !isAbsolute(local);
}
function localPath(root,path,directory) {
  requireCode(typeof path==='string' && isAbsolute(path) && within(root,path),'outside-copy');
  const actual=lstatSync(path);
  requireCode(realpathSync(path)===path && (directory?actual.isDirectory():actual.isFile() && actual.nlink===1),
    'outside-copy');
  return path;
}
function verifyTree(root,path) {
  const stat=lstatSync(path);
  localPath(root,path,stat.isDirectory());
  if (stat.isDirectory()) for (const entry of readdirSync(path)) verifyTree(root,join(path,entry));
}
function checkSessions(dir) {
  if (!existsSync(dir)) return;
  const stat=lstatSync(dir);
  if (stat.isDirectory()) {
    for (const entry of readdirSync(dir)) checkSessions(join(dir,entry));
  } else if (dir.endsWith(sep+'session.lock')) {
    const probe=spawnSync('/usr/sbin/lsof',['-t','--',dir],{encoding:'utf8',timeout:10_000});
    requireCode(!probe.error && [0,1].includes(probe.status) && !probe.stdout.trim() && !probe.stderr.trim(),'session-writer');
  }
}

function preflight(dir, installation) {
  const profile=join(dir,'dsh/profiles/desktop'), workspace=join(dir,'workspace');
  const pkg=join(profile,'node_modules/her-world');
  const receipt=read(localPath(dir,join(installation,'installation.json'),false));
  requireCode(receipt.status==='installed' && receipt.packageInstalled===true && receipt.profileDir===profile,
    'invalid-installation');
  for (const path of [workspace,profile,dirname(pkg),pkg,join(workspace,'storage'),join(dir,'tmp'),
    join(dir,'home'),join(dir,'agents')])
    localPath(dir,path,true);
  localPath(dir,join(profile,'package.json'),false);
  verifyTree(dir,pkg);
  requireCode(!existsSync(join(dir,'dsh/cordis.patch.yml')),'unexpected-profile-patch');
  const config=receipt.config;
  const core=join(workspace,'.chatpet/data/core');
  requireCode(config?.dataDir===core && config.memory && within(workspace,config.memory.dataDir),'outside-copy');
  requireCode(receipt.actualPaths?.coreDataDir===core && receipt.actualPaths?.memoryDataDir===config.memory.dataDir,
    'invalid-installation');
  for (const path of [join(workspace,'.chatpet'),join(workspace,'storage'),join(dir,'agents')])
    verifyTree(dir,path);
  for (const path of [join(workspace,'sessions'),join(dir,'dsh/attachments')]) if (existsSync(path)) verifyTree(dir,path);
  assertStopped(core,'core');
  const binding=inspectRepoBinding(config);
  requireCode(binding.state==='ready' && binding.root===workspace &&
    (!receipt.binding?.workspace || receipt.binding.workspace.id===binding.target.id && receipt.binding.workspace.path===workspace),
    'invalid-binding');
  const bank=boundMemoryDirectory(config,binding);
  requireCode(bank && within(workspace,bank),'outside-copy');
  assertStopped(bank,'memory');
  checkSessions(join(workspace,'sessions'));
  const registry=read(localPath(dir,join(workspace,'storage/workspace.json'),false));
  const entries=registry.tables?.workspaces;
  requireCode(entries?.[binding.target.id]?.path===workspace &&
    Object.values(entries).every(row=>within(dir,row.path) && Array.isArray(row.sessionIds) &&
      row.sessionIds.every(id=>typeof id==='string' && /^[\w.-]+$/.test(id) && id!=='.' && id!=='..')),
    'invalid-session-binding');
  return {profile,pkg,workspace,bank,binding,receipt,config:{
    dataDir:core,companionId:config.companionId,scopeId:config.scopeId,ownerActorId:config.ownerActorId,
    displayName:config.displayName,character:config.character,
    memory:{dataDir:bank,python:join(repo,'.venv/bin/python'),serviceEntry:join(repo,'scripts/measure/lib/memory-port.py')},
  }};
}

function inventory(workspace,counts) {
  const managed=join(workspace,'.chatpet');
  const keys=recordFileKeys(managed);
  const records=new Map();
  for (const key of keys) {
    const path=recordPath(key), full=join(managed,path);
    let bytes;
    try {
      bytes=readRecordFile(()=>{
        localPath(workspace,dirname(full),true);
        if (lstatSync(full,{throwIfNoEntry:false})) localPath(workspace,full,false);
        return full;
      });
    } catch(error) {
      if (error.code==='RECORD_OVERSIZE') counts.tooLarge++;
      else counts.unreadable++;
      continue;
    }
    if (!bytes) continue;
    if (key.record==='self') counts[bytes.length?'self':'emptySelf']++;
    else counts[key.record==='diary'?'diary':'snapshot']++;
    records.set(path,{key,sha256:sha256(bytes),size:bytes.length});
  }
  for (const folder of ['diary','self.history']) {
    const directory=join(managed,folder);
    if (existsSync(directory)) counts.skipped+=readdirSync(directory).length-
      keys.filter(key=>recordPath(key).startsWith(folder+'/')).length;
  }
  return records;
}

function assertBefore(dir, bank, storageId) {
  const copy=mkdtempSync(join(dir,'tmp/snapshot-'));
  try {
    const file=join(copy,'memory.db');
    copyDatabase(join(bank,'data/memory.db'),file);
    const db=new DatabaseSync(file);
    try {
      assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok');
      const hasMigration=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='pet_record_migration' AND type='table'").get();
      const phase=hasMigration && db.prepare('SELECT phase FROM pet_record_migration WHERE workspace_id=?').get(storageId)?.phase;
      requireCode(phase!=='switched','already-switched');
    } finally {db.close();}
  } finally {rmSync(copy,{recursive:true,force:true});}
}

async function worker() {
  // The fixture's model tracer wraps fetch when the host mounts. Keep the
  // receipt transport independent of the model adapter.
  const sendReceipt=globalThis.fetch.bind(globalThis);
  const root=realpathSync(process.cwd()), dir=dirname(root);
  let input;
  const counts=emptyCounts();
  let code='worker-input';
  try {
    input=read(join(dir,'input.json'));
    const {checkpoint,workspaceId,bank,storageId}=input;
    requireCode(phases.includes(checkpoint),'worker-input');
    if (checkpoint==='before') {
      code='before-read-failed';
      assertBefore(dir,bank,storageId);
    } else {
      code='host-load-failed';
      await using cleanup=new AsyncDisposableStack();
      const p=await open(input,{workspaceId},cleanup);
      const files=inventory(root,counts);
      if (checkpoint==='previous') {
        code='previous-read-failed';
        requireCode(typeof p.host.records.forWorkspace==='undefined','previous-reader');
        const {readCompanionWriting}=await p.fromPackage('memory/records/companion-writing.js');
        const scope={id:p.workspace.id,directory:join(root,'.chatpet'),sessionIds:p.sessionIds(),isHome:()=>false,timeZone:'UTC'};
        for (const path of files.keys()) {
          try {
            if (typeof await readCompanionWriting(p.host,scope,path)!=='string') counts.unreadable++;
          } catch {counts.unreadable++;}
        }
      } else {
        code='candidate-check-failed';
        const records=p.host.records.forWorkspace(p.workspace.id);
        requireCode(await records.awaitWriteReady() && records.mode==='bank','migration-incomplete');
        const migration=await records.call('record_migration_read');
        requireCode(migration?.phase==='switched','migration-incomplete');
        const checked=await records.prepareSwap();
        requireCode(checked.state==='switched' && checked.ok,'export-pending');
        const {records:rows}=await records.bankIndex();
        counts.migrated=rows.length;
        for (const [path,file] of files) {
          if (path==='self.md' && file.size===0) continue;
          const row=rows.find(item=>recordPath(item)===path);
          if (!row || row.sha256!==file.sha256 || row.version!==1 ||
            (await records.call('record_versions',file.key)).length!==1) counts.mismatched++;
          else counts.exported++;
        }
        counts.mismatched+=rows.filter(row=>!files.has(recordPath(row))).length;
      }
    }
  } catch(error) {
    code=error.checkpointCode ?? code;
    if (input) await sendReceipt(input.baseURL+'/receipt',{method:'POST',
      body:JSON.stringify(result(false,counts,[code]))}).catch(()=>undefined);
    process.exitCode=1;
    return;
  }
  const ok=counts.mismatched===0 && counts.unreadable===0;
  await sendReceipt(input.baseURL+'/receipt',{method:'POST',
    body:JSON.stringify(result(ok,counts,ok?[]:['record-readback-failed']))}).catch(()=>undefined);
}
function receiptServer() {
  let answer;
  const server=createServer((req,res)=>{
    if (req.method!=='POST' || req.url!=='/receipt') {res.writeHead(404).end();return;}
    let body='';
    req.setEncoding('utf8');
    req.on('data',chunk=>{body+=chunk;if (body.length>4096) req.destroy();});
    req.on('end',()=>{
      try {answer=JSON.parse(body);res.writeHead(204).end();} catch {res.writeHead(400).end();}
    });
  });
  return new Promise((done,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>done({port:server.address().port,
      take:()=>{const found=answer;answer=undefined;return found;},
      close:()=>new Promise(resolve=>server.close(resolve))}));
  });
}

async function checkpoint() {
  let code='invalid-arguments';
  let counts=emptyCounts();
  let scratch,inputFile;
  try {
    const {values}=parseArgs({args:process.argv.slice(2).filter(arg=>arg!=='--'),
      options:{copy:{type:'string'},installation:{type:'string'}}});
    requireCode(values.copy && values.installation,'invalid-arguments');
    const dir=resolve(values.copy);
    requireCode(realpathSync(dir)===dir && dir!==sep,'outside-copy');
    const installation=localPath(dir,resolve(values.installation),true);
    code='preflight-failed';
    const p=preflight(dir,installation);
    const old=inventory(p.workspace,counts);
    requireCode(counts.unreadable===0,'record-readback-failed');
    inputFile=join(dir,'input.json');
    requireCode(!lstatSync(inputFile,{throwIfNoEntry:false}),'runtime-path-occupied');
    scratch=mkdtempSync(join(dir,'tmp/records-check-'));
    const env=toolEnv(scratch);
    code='archive-unverified';
    const candidate=pack(localPath(dir,join(installation,'candidate.tgz'),false),'candidate',false,scratch,env);
    const previous=pack(localPath(dir,join(installation,'previous.tgz'),false),'previous',false,scratch,env);
    requireCode(candidate.version===p.receipt.packageVersion && previous.version===lastRelease &&
      candidate.contentSha256!==previous.contentSha256,'archive-unverified');
    requireCode(fingerprint(candidate.tarball,env,p.pkg).contentSha256===candidate.contentSha256,'archive-unverified');
    const deps=prepareDependencies(scratch,env,candidate,previous);
    code='worker-environment';
    const patch=join(p.profile,'cordis.patch.yml');
    if (existsSync(patch)) localPath(dir,patch,false);
    await using resources=new AsyncDisposableStack();
    const reports=await receiptServer();
    resources.defer(reports.close);
    const log=openSync('/dev/null','w');
    resources.defer(()=>closeSync(log));
    const baseURL='http://127.0.0.1:'+reports.port;
    let active=candidate;
    for (const phase of phases) {
      code=phase+'-failed';
      const pkg=phase==='previous'?previous:candidate;
      if (pkg!==active) install(dir,pkg,deps,env);
      active=pkg;
      save(patch,[{id:'00-Core',config:p.config}]);
      const memory=await listenLoopback();
      const ports={capture:reports.port,memory:memory.port};
      await memory.close();
      save(inputFile,{checkpoint:phase,phase:'checkpoint',workspaceId:p.binding.target.id,bank:p.bank,
        storageId:p.binding.storageId,app,legacyChannels:pkg.hasChannelExport,ports,baseURL});
      const exit=await launch(app,dir,profileEnvironment(dir,'checkpoint-synthetic-token'),ports,{fd:log},script);
      const checked=reports.take();
      if (exit.signal==='SIGABRT') return result(false,counts,['electron-sigabrt']);
      if (!checked) return result(false,counts,[exit.signal==='SIGKILL'?'worker-timeout-or-killed':code]);
      requireCode(Object.keys(checked.counts ?? {}).length===Object.keys(counts).length &&
        Object.keys(counts).every(key=>Number.isSafeInteger(checked.counts[key]) && checked.counts[key]>=0),
        'invalid-worker-receipt');
      counts.unreadable+=checked.counts.unreadable;
      counts.mismatched+=checked.counts.mismatched;
      if (phase==='migrate' || phase==='reupgrade') {
        counts.migrated=checked.counts.migrated;
        counts.exported=checked.counts.exported;
      }
      if (!checked.ok || exit.code!==0) {
        const reported=checked.codes?.[0];
        const safeCodes=new Set(['already-switched','record-readback-failed','migration-incomplete','export-pending','host-load-failed','candidate-check-failed','previous-read-failed']);
        return result(false,counts,[safeCodes.has(reported)?reported:code]);
      }
      const current=inventory(p.workspace,emptyCounts());
      for (const [path,file] of old) if (current.get(path)?.sha256!==file.sha256) counts.mismatched++;
      counts.mismatched+=[...current.keys()].filter(path=>!old.has(path)).length;
      if (counts.mismatched) return result(false,counts,['export-bytes-mismatch']);
    }
    return result(true,counts);
  } catch(error) {
    return result(false,counts,[error.checkpointCode ?? code]);
  } finally {
    try {if (inputFile && scratch) rmSync(inputFile,{force:true});} catch {}
    try {if (scratch) rmSync(scratch,{recursive:true,force:true});} catch {}
  }
}

if (process.versions.electron) await worker().catch(()=>{process.exitCode=1;});
else {
  const answer=await checkpoint().catch(()=>result(false,emptyCounts(),['checkpoint-failed']));
  console.log(JSON.stringify(answer));
  process.exitCode=answer.ok?0:1;
}
