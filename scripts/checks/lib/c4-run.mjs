import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createWriteStream, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parse} from 'yaml';
import {scenarioIds, scenarioStages} from './c4-scenarios.mjs';
import {captureServer} from '../../measure/capture-server.mjs';
import {listenLoopback, probePort, workerPolicy} from '../../measure/lib/confinement.mjs';
import {fixture} from './c4-fixture.mjs';
import {checkCheckpointPosts} from './c4-compaction.mjs';
import {install, read, repo, save} from './c4-packages.mjs';

const phases = ['standard-control','baseline','candidate','candidate-restart','downgrade','mirror-restart','reupgrade','hot-uninstall','cold-uninstall'];
const companionIds = ['chatpet-companion-face', 'chatpet-companion-life'];
const entryChecks = ['home','room','television','desktop'];
const expectations = {
  'standard-control':['ordinary-control'],
  baseline:[...entryChecks,'compact','seed-baseline','baseline-paused'],
  candidate:[...entryChecks,'compact','storage-versions','list-difference','candidate-paused'],
  'candidate-restart':['memory-after-restart','checkpoint-posts'],
  downgrade:['paused-mirror','mirror-pointers',...entryChecks,'prior-compaction','checkpoint-posts','paused-after-open','storage-versions','old-settings','exports','withdrawn','resumed-write'],
  'mirror-restart':['restart-mirror'],
  reupgrade:[...entryChecks,'prior-compaction','checkpoint-posts','reused-pointers'],
  'hot-uninstall':['before-removal','remove-bundle-rows','ordinary','exports'],
  'cold-uninstall':['ordinary','exports'],
};
function declaredPresets(profile) {
  const pkg = join(profile,'node_modules/her-world'), manifest = read(join(pkg,'package.json'));
  const presets = [manifest.dsh.bundle.patch].flat()
    .flatMap(file => parse(readFileSync(join(pkg,file),'utf8')))
    .flatMap(row => row.insert ?? []).filter(row => row.name === '@deepseek-ai/dsh-agent-preset');
  const ids = presets.map(row => row.config.id);
  const companions = presets.filter(row => companionIds.includes(row.config.id));
  assert.ok(companions.length === 0 || companions.length === 2, 'PARTIAL_COMPANION_ROSTER');
  const localized = companions.filter(row => row.config.plugins.find(child => child.id === 'compaction')
    ?.config.some(child => child.name === 'her-world/00-Core' && child.config?.companionCompaction === true));
  const shipsEngine = existsSync(join(pkg,'dist/src/core/companion-compaction.js'));
  if (shipsEngine || localized.length || manifest.peerDependencies?.['@deepseek-ai/dsh-compaction-basic']) {
    assert.equal(localized.length, 2, 'PARTIAL_COMPANION_COMPACTION');
    assert.ok(shipsEngine, 'MISSING_COMPANION_ENGINE');
  }
  return {ids, localized:localized.length === 2};
}
const worker = fileURLToPath(new URL('./c4-worker.mjs', import.meta.url));
export function launch(app, dir, env, ports, log, script = worker) {
  const binary = join(app, 'MacOS/DeepSeek Harness');
  const policy = [workerPolicy(repo, dir, app, ports)];
  // rc.5 的 ensureDurableHome 逐级打开父目录并 fsync 到根（@deepseek-ai/dsh-attachment-local/src/store.ts:164,179）。
  // 共用策略已放行 /。C4 只为其余祖先目录节点增加只读权限。
  for (let parent = dirname(env.DSH_HOME); parent !== '/'; parent = dirname(parent)) {
    policy.push(`(allow file-read-data (literal ${JSON.stringify(parent)}))`);
  }
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/sandbox-exec', ['-p',policy.join('\n'),binary,'--expose-internals',script],
      {cwd:join(dir,'workspace'), env, stdio:['ignore',log.fd,log.fd], timeout:180000, killSignal:'SIGKILL',
        detached:script !== worker});
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({code,signal}));
  });
}
export function profileEnvironment(dir, token) {
  return {PATH:'/usr/bin:/bin', HOME:join(dir,'home'), DSH_HOME:join(dir,'dsh'), DSH_AGENTS_HOME:join(dir,'agents'),
    TMPDIR:join(dir,'tmp'), DSH_TELEMETRY_DISABLED:'1', ELECTRON_RUN_AS_NODE:'1', PYTHONDONTWRITEBYTECODE:'1',
    LANG:'en_US.UTF-8', TZ:'UTC', CHATPET_MEASURE_TOKEN:token};
}
function environmentReason(error) {
  if (['EACCES','EPERM'].includes(error.code)) return 'ENV_PERMISSION_' + error.syscall;
  return error.code ?? 'ROUNDTRIP_FAILED';
}
// Keep the three existing gate items per case. Each contains the actual
// cold-start, probe and phase receipts which determined its outcome.
function reportScenario(result, scenario, detail) {
  const groups = {candidate:['prepare','isolation','baseline','candidate'], downgrade:['downgrade'],
    reupgrade:['settle','rollback','reupgrade']};
  for (const [phase, stages] of Object.entries(groups)) {
    const evidence = detail.checks.filter(row => stages.includes(row.phase));
    const issue = evidence.find(row => row.status === '失败') ?? evidence.find(row => row.status !== '通过');
    const item = scenario + '.' + scenarioStages[phase];
    const outcome = issue ?? evidence.find(row => row.item === item);
    result.checks.push({scenario, phase, item, status:outcome?.status ?? '失败',
      reason:outcome?.reason ?? 'MISSING_CHECK_RECEIPT', evidence});
  }
}
export async function roundtrip(options) {
  const {result, prepare} = options;
  await runProfile(options);
  const blocked = result.checks.find(row => row.item === 'run' && (row.reason.startsWith('ENV_') || !result.candidateCompanionPresets));
  for (const scenario of scenarioIds) {
    if (scenario === 'extract-distill' && options.baseline.input !== 'v0.11.0') continue;
    if (!blocked && !prepare && result.candidateCompanionPresets?.length === 2) {
      const detail = {id:result.id, checks:[]};
      await runProfile({...options, result:detail}, scenario);
      reportScenario(result, scenario, detail);
      continue;
    }
    for (const phase of ['candidate','downgrade','reupgrade']) {
      const reason = blocked ? 'BLOCKED_BY_' + blocked.reason : prepare ? 'PREPARE_ONLY' : 'CANDIDATE_PRESETS_ABSENT';
      result.checks.push({scenario, phase, item:scenario + '.' + scenarioStages[phase],
        status:reason === 'CANDIDATE_PRESETS_ABSENT' ? '待候选版' : '未适用', reason});
    }
  }
}

async function runProfile({output, app, baseline, candidate, deps, env, prepare, result}, scenario) {
  let stages = scenario ? Object.keys(scenarioStages) : phases;
  const record = row => result.checks.push(row);
  const stack = new AsyncDisposableStack();
  let phase = 'prepare', failure, unavailable;
  try {
    const dir = realpathSync(mkdtempSync(join(tmpdir(),'her-world-c4-')));
    stack.defer(() => rmSync(dir, {recursive:true,force:true}));
    fixture(dir);
    // Exercise actual offline installs before opening even the first loopback socket.
    if (!scenario) {
      const rosters = [baseline,candidate].map(pkg => declaredPresets(install(dir, pkg, deps, env)));
      result.declaredNewPresets = rosters[1].ids.filter(id => !rosters[0].ids.includes(id));
      result.candidateCompanionPresets = companionIds.filter(id => rosters[1].ids.includes(id));
      result.localizedCompaction = rosters[1].localized;
      if (!result.localizedCompaction) stages = phases.filter(stage => stage !== 'candidate-restart');
      if (['v0.10.0','v0.10.1'].includes(baseline.input)) {
        assert.ok(companionIds.every(id => rosters[0].ids.includes(id)), 'BASELINE_PRESETS_ABSENT');
      }
      record({phase,item:'offline-install-and-fixture',status:'通过',reason:'OK'});
    }
    if (prepare) return;
    phase = 'isolation';
    const capture = await captureServer({reply:meta => meta.reply});
    stack.defer(capture.close);
    const probe = await listenLoopback();
    stack.defer(probe.close);
    assert.equal((await probePort(probe.port)).code, 'connected');
    if (!existsSync(join(app, 'MacOS/DeepSeek Harness'))) throw Object.assign(Error('host not installed'), {code:'ENV_HOST_ABSENT'});
    let selected;
    for (phase of stages) {
      const plain = phase === 'standard-control' || phase === 'cold-uninstall';
      const pkg = plain ? null : ['baseline','downgrade','mirror-restart','rollback'].includes(phase) ? baseline : candidate;
      if (phase === 'cold-uninstall') assert.ok(!existsSync(join(dir, 'dsh/profiles/desktop/node_modules/her-world')));
      else if (pkg !== selected) install(dir, pkg, deps, env);
      selected = pkg;
      const memory = await listenLoopback();
      const ports = {capture:Number(new URL(capture.baseURL).port), memory:memory.port};
      await memory.close();
      const legacyChannels = pkg === baseline && baseline.hasChannelExport;
      const input = {phase, scenario, app, legacyChannels, localized:result.localizedCompaction, version:pkg?.version, ports, baseURL:capture.baseURL, probe:probe.port};
      save(join(dir,'input.json'), input);
      const receipt = join(dir,'phase.json');
      rmSync(receipt, {force:true});
      const path = join(output, [result.id, scenario, phase].filter(Boolean).join('-') + '.log');
      const log = createWriteStream(path, {flags:'wx',mode:0o600});
      await new Promise((resolve,reject) => log.once('open',resolve).once('error',reject));
      const childEnv = profileEnvironment(dir,capture.token);
      const first = capture.posts.length;
      let exit;
      try { exit = await launch(app, dir, childEnv, ports, log); }
      finally { log.close(); }
      const observation = existsSync(receipt) ? read(receipt) : null;
      if (observation?.host) result.host = observation.host;
      for (const row of observation?.checks ?? []) record({phase, ...row});
      if (exit.code !== 0 || !observation?.completed) {
        const detail = readFileSync(path, 'utf8');
        let code = observation?.checks.find(row => row.status === '失败')?.reason ?? 'HOST_WORKER_FAILED';
        if (/sandbox-exec:.*(not permitted|denied)/i.test(detail)) code = 'ENV_NESTED_SANDBOX_DENIED';
        else if (exit.signal === 'SIGABRT') code = 'ENV_ELECTRON_SIGABRT';
        else if (/\b(?:EPERM|EACCES)\b.*\b(?:listen|mkdtemp)\b/.test(detail + JSON.stringify(observation))) code = 'ENV_HOST_PERMISSION';
        throw Object.assign(Error('worker ' + (exit.signal ?? exit.code)), {code});
      }
      if (observation.unavailable) {
        unavailable = observation.unavailable;
        break;
      }
      const posts = capture.posts.slice(first);
      assert.ok(posts.every(post => post.complete && post.status === 200));
      if (!scenario && result.localizedCompaction && ['candidate-restart','downgrade','reupgrade'].includes(phase)) {
        const receipts = observation.continuations;
        assert.equal(receipts?.length, phase === 'candidate-restart' ? 1 : 2, 'MISSING_CONTINUATION_RECEIPT');
        checkCheckpointPosts(posts, receipts);
        record({phase, item:'checkpoint-posts', status:'通过', reason:'COLD_CHECKPOINT_VERIFIED',
          evidence:receipts.map(({session, seq, step, request}) => ({session, seq, step, request}))});
      }
      record({phase,item:'worker',status:'通过',reason:'OK',ids:observation.ids, requests:posts.length});
    }
  } catch (error) {
    failure = environmentReason(error);
    record({phase,item:'run',status:'失败',reason:failure,detail:error.message});
  } finally {
    await stack.disposeAsync();
    for (const stage of stages) {
      const reason = failure ? 'BLOCKED_BY_' + failure : unavailable ?? 'PREPARE_ONLY';
      const expected = scenario ? [scenario + '.' + scenarioStages[stage]] : expectations[stage].filter(item => item !== 'checkpoint-posts' || result.localizedCompaction);
      const recorded = item => result.checks.some(row => row.phase === stage && row.item === item);
      for (const item of expected.filter(item => !recorded(item))) {
        record({phase:stage,item,status:failure || unavailable || prepare ? '未适用' : '失败',
          reason:failure || unavailable || prepare ? reason : 'MISSING_CHECK_RECEIPT'});
      }
    }
  }
}
