import assert from 'node:assert/strict';
import {spawnSync,execFileSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {read,save} from './c4-packages.mjs';

export function extractCandidateScripts(candidate, output, env) {
  const root=join(output,'candidate-scripts');
  mkdirSync(root,{mode:0o700});
  execFileSync('/usr/bin/tar',['-xzf',candidate.tarball,'-C',root],{env,stdio:'ignore'});
  return join(root,'package','scripts');
}

function cli(binary, script, args, dir, env) {
  const result=spawnSync(binary,[script,...args],{cwd:dir,env,encoding:'utf8',timeout:120_000});
  if (result.error) throw result.error;
  if (result.status === 0) return JSON.parse(result.stdout);
  let reason;
  try {reason=JSON.parse(result.stderr.trim().split('\n').at(-1)).reason;} catch {}
  if (/Quit DSH before backup or restore/.test(result.stderr) || reason==='dsh-running') throw Error('ENV_DSH_RUNNING');
  if (result.signal==='SIGABRT') throw Error('ENV_ELECTRON_SIGABRT');
  throw Error(reason ?? result.stderr.trim());
}

export function c5Offline(dir, app, scripts, env, baseline) {
  const binary=join(app,'MacOS/DeepSeek Harness'), dshHome=join(dir,'dsh');
  const profile=join(dshHome,'profiles/desktop');
  const installation=join(profile,'chatpet-installation/installation.json');
  const configEnv={...env,HOME:join(dir,'home'),DSH_HOME:dshHome,DSH_AGENTS_HOME:join(dir,'agents'),
    TMPDIR:join(dir,'tmp'),ELECTRON_RUN_AS_NODE:'1'};
  const setup=(args)=>cli(binary,join(scripts,'install-dsh.mjs'),[
    ...args,'--dsh-app',dirname(app),'--dsh-home',dshHome,'--profile','desktop',
  ],dir,configEnv);
  const bindings=join(dir,'backup-bindings.json');
  save(bindings,{registry:join(dir,'workspace/storage/workspace.json'),sessions:join(dir,'workspace/sessions')});
  const backupEnv={...configEnv,PATH:configEnv.PATH+':/usr/sbin'};
  const backup=(script,args)=>cli(process.execPath,script,[
    ...args,'--installation',installation,'--bindings',bindings,
  ],dir,backupEnv);
  return {
    repair() {
      setup(['repair-core-config','--apply']);
      const receipt=read(installation);
      assert.equal(receipt.packageVersion,baseline.version);
      assert.equal(receipt.config.memory.serviceEntry.endsWith('/scripts/measure/lib/memory-port.py'),true);
    },
    create(directory, old=false) {
      const source=old ? join(profile,'node_modules/her-world/scripts') : scripts;
      backup(join(source,'companion-backup.mjs'),['create','--output',directory]);
    },
    restore(directory,before) {
      const result=backup(join(scripts,'companion-backup.mjs'),['restore','--backup',directory,'--before',before]);
      assert.equal(result.restored,true);
      return result;
    },
    setupReason(expected) {
      // Registry installation is separate from this archived-package rehearsal.
      // A missing interpreter supplies a deterministic rejection after admission.
      const {serviceEntry}=read(installation).config.memory;
      assert.throws(()=>setup(['--apply','--no-backup','--offline','--version',baseline.version,
        '--memory-service-entry',serviceEntry,
        '--memory-python',join(dir,'synthetic-python-absent')]),{message:expected});
    },
  };
}
