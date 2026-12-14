import assert from 'node:assert/strict';
import {execFile,spawnSync} from 'node:child_process';
import {closeSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,openSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import test from 'node:test';
import {captureServer} from '../../scripts/measure/capture-server.mjs';
import {listenLoopback} from '../../scripts/measure/lib/confinement.mjs';
import {fixture} from '../../scripts/checks/lib/c4-fixture.mjs';
import {install,pack,prepareDependencies,read,repo,save,toolEnv} from '../../scripts/checks/lib/c4-packages.mjs';
import {launch,profileEnvironment} from '../../scripts/checks/lib/c4-run.mjs';

const run=promisify(execFile);
const app='/Applications/DeepSeek Harness.app/Contents';
const previousTag='v0.13.0-rc.2';
// The previous release declares DSH 0.2.x only, so a newer host cannot load it.
const hostVersion = existsSync(join(app,'MacOS/DeepSeek Harness'))
  ? /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)</.exec(readFileSync(join(app,'Info.plist'),'utf8'))?.[1] : undefined;
const installedRequired = !hostVersion?.startsWith('0.2.') ? '需要本机 rc.5 宿主'
  : spawnSync('/usr/bin/git',['show-ref','--verify','--quiet','refs/tags/'+previousTag],{cwd:repo}).status !== 0
    && '需要本地 '+previousTag+' 标签';
const sentinel='CHECKPOINT_SYNTHETIC_58eecfd4e1064087';
const entry=join(repo,'scripts/migrate/records-checkpoint.mjs');

test('记录迁移检查点逐份读回，输出、stderr 和日志均无合成哨兵', {skip:installedRequired,timeout:300000}, async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'checkpoint-synthetic-'))), dir=join(root,'copy-'+sentinel);
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(dir);
  fixture(dir);
  const env=toolEnv(root);
  const previous=pack(previousTag,'previous',true,root,env);
  const candidate=pack('HEAD','candidate',false,root,env);
  const deps=prepareDependencies(root,env,previous,candidate);
  const profile=install(dir,previous,deps,env);
  await using resources=new AsyncDisposableStack();
  const capture=await captureServer({reply:()=>({text:'SYNTHETIC_CHECKPOINT_REPLY'})});
  resources.defer(capture.close);
  const memory=await listenLoopback();
  const ports={capture:Number(new URL(capture.baseURL).port),memory:memory.port};
  await memory.close();
  const input=join(dir,'input.json');
  save(input,{phase:'baseline',truthSwitch:'baseline',app,legacyChannels:previous.hasChannelExport,
    ports,baseURL:capture.baseURL});
  const seed=join(dir,'tmp/seed.mjs');
  writeFileSync(seed,`
    import {join} from 'node:path';
    import {writeFileSync} from 'node:fs';
    import {open} from ${JSON.stringify(join(repo,'scripts/checks/lib/c4-profile.mjs'))};
    import {read,save} from ${JSON.stringify(join(repo,'scripts/checks/lib/c4-packages.mjs'))};
    const dir=${JSON.stringify(dir)};
    await using cleanup=new AsyncDisposableStack();
    const p=await open(read(join(dir,'input.json')),{},cleanup);
    const sentinel=${JSON.stringify(sentinel)};
    const managed=join(p.root,'.chatpet');
    writeFileSync(join(managed,'self.md'),'\\ufeff'+sentinel+'\\r\\n');
    writeFileSync(join(managed,'diary/2026-01-01.md'),sentinel+' diary\\r\\n');
    writeFileSync(join(managed,'self.history/2026-01-01.md'),sentinel+' snapshot\\n');
    save(join(dir,'synthetic-config.json'),{config:p.config,workspace:{id:p.workspace.id,path:p.root}});
  `);
  const discard=openSync('/dev/null','w');
  try {
    assert.deepEqual(await launch(app,dir,profileEnvironment(dir,capture.token),ports,{fd:discard},seed),
      {code:0,signal:null});
  } finally {closeSync(discard);}
  rmSync(input);
  rmSync(seed);
  const setup=read(join(dir,'synthetic-config.json'));
  rmSync(join(dir,'synthetic-config.json'));
  install(dir,candidate,deps,env);
  const installation=join(profile,'chatpet-installation');
  mkdirSync(installation,{recursive:true});
  save(join(installation,'installation.json'),{status:'installed',packageInstalled:true,
    profileDir:profile,packageVersion:candidate.version,config:setup.config,binding:{workspace:setup.workspace},
    actualPaths:{coreDataDir:setup.config.dataDir,memoryDataDir:setup.config.memory.dataDir}});
  copyFileSync(candidate.tarball,join(installation,'candidate.tgz'));
  copyFileSync(previous.tarball,join(installation,'previous.tgz'));
  const args=['--disable-warning=ExperimentalWarning',entry,'--copy',dir,'--installation',installation];
  const {stdout,stderr}=await run(process.execPath,args,{timeout:180_000});
  assert.equal(stdout.includes(sentinel),false);
  assert.equal(stderr,'');
  assert.deepEqual(JSON.parse(stdout),{ok:true,counts:{diary:1,snapshot:1,self:1,emptySelf:0,migrated:3,exported:3,
    tooLarge:0,skipped:0,mismatched:0,unreadable:0},codes:[]});
  for (const name of readdirSync(dir,{recursive:true}).filter(path=>path.endsWith('.log'))) {
    assert.equal(readFileSync(join(dir,name)).includes(Buffer.from(sentinel)),false);
  }
  const refused=await run(process.execPath,args,{timeout:180_000}).catch(error=>error);
  assert.equal(refused.code,1);
  assert.equal(refused.stdout.includes(sentinel),false);
  assert.equal(refused.stderr,'');
  const refusedResult=JSON.parse(refused.stdout);
  assert.equal(refusedResult.ok,false);
  assert.deepEqual(refusedResult.codes,['already-switched']);

  const manifest=join(profile,'package.json'), outside=join(root,'outside-profile.json');
  renameSync(manifest,outside);
  const original=readFileSync(outside);
  symlinkSync(outside,manifest);
  try {
    const rejected=await run(process.execPath,args,{timeout:20_000}).catch(error=>error);
    assert.equal(rejected.code,1);
    assert.equal(rejected.stderr,'');
    assert.deepEqual(JSON.parse(rejected.stdout).codes,['outside-copy']);
    assert.deepEqual(readFileSync(outside),original);
  } finally {
    rmSync(manifest);
    renameSync(outside,manifest);
  }
});
