import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {fingerprint, pack, prepareDependencies, repo, save, toolEnv} from './lib/c4-packages.mjs';

const usage = 'pnpm run check:downgrade [--baseline <本地标签>] [--candidate <git 引用或 .tgz>] [--host <DSH.app>] [--official-v060 <正式原包.tgz>] [--prepare-only]';
if (process.argv.slice(2).filter(arg => arg !== '--').join(' ') === '--help') {
  console.log(usage);
  process.exit(0);
}
const cache = join(repo, '.cache/downgrade-roundtrip');
mkdirSync(cache, {recursive:true, mode:0o700});
const output = mkdtempSync(join(cache, 'run-')), reportFile = join(output, 'result.json');
const report = {checks:[], packages:[], runs:[]};
function allChecks() { return [...report.checks, ...report.runs.flatMap(run => run.checks)]; }
async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--') args.shift();
  const {values} = parseArgs({args, options:{
    baseline:{type:'string',multiple:true}, candidate:{type:'string',default:'HEAD'},
    host:{type:'string',default:'/Applications/DeepSeek Harness.app'}, 'prepare-only':{type:'boolean'},
    'official-v060':{type:'string'},
  }});
  const tags = values.baseline ?? ['v0.10.0','v0.10.1'];
  assert.ok(values.candidate && values.host && tags.every(tag => tag && !tag.startsWith('-')) && new Set(tags).size === tags.length);
  const prepare = Boolean(values['prepare-only']), env = toolEnv(output);
  Object.assign(report, {mode:prepare ? 'prepare' : 'roundtrip', requestedHost:resolve(values.host), baselines:tags});
  const candidate = pack(values.candidate, 'candidate', false, output, env);
  report.packages.push(candidate);
  const {roundtrip} = await import('./lib/c4-run.mjs');
  for (const [i,tag] of tags.entries()) {
    const run = {id:'baseline-' + i, tag, checks:[]};
    report.runs.push(run);
    try {
      const baseline = pack(tag, run.id, true, output, env);
      report.packages.push(baseline);
      if (tag === 'v0.6.0') {
        if (values['official-v060']) {
          const original = fingerprint(resolve(values['official-v060']), env);
          const match = original.contentSha256 === baseline.contentSha256;
          run.checks.push({item:'official-v060',status:match ? '通过' : '失败',
            reason:match ? 'CONTENT_FINGERPRINT_MATCH' : 'OFFICIAL_PACKAGE_MISMATCH',original});
        } else run.checks.push({item:'official-v060',status:'未适用',reason:'OFFICIAL_PACKAGE_UNPROVEN',detail:'未证明'});
      }
      if (tag === 'v0.11.0') assert.ok(baseline.hasChannelExport, 'BASELINE_CHANNEL_EXPORT_ABSENT');
      const deps = prepareDependencies(output, env, baseline, candidate);
      await roundtrip({output, app:join(report.requestedHost,'Contents'), baseline, candidate, deps, env, prepare, result:run});
    } catch (error) {
      run.checks.push({item:'baseline',status:'失败',reason:'BASELINE_FAILED',detail:error.message});
    }
    save(reportFile, report);
  }
  for (const host of ['0.2.2-rc.1','0.2.2-rc.5']) {
    if (!report.runs.some(run => run.host === host)) report.checks.push({item:host,status:'未适用',reason:'HOST_NOT_RUN',detail:host + ' 未跑'});
  }
}
try { await main(); }
catch (error) { report.checks.push({item:'prepare',status:'失败',reason:error.code ?? 'PREPARATION_FAILED',detail:error.message}); }
const checks = allChecks(), count = status => checks.filter(row => row.status === status).length;
const incomplete = checks.some(row => row.status === '待候选版' || row.reason === 'OFFICIAL_PACKAGE_UNPROVEN' ||
  row.status === '未适用' && row.reason.startsWith('FIXTURE_'));
report.exitCode = count('失败') ? 1 : report.mode === 'roundtrip' && incomplete ? 2 : 0;
save(reportFile, report);
const failure = checks.find(row => row.status === '失败');
const baseline = report.runs.find(run => run.checks.includes(failure))?.tag;
const firstFailure = failure ? [baseline, failure.phase, failure.item].filter(Boolean).join('/') : '';
console.log('C4' + (report.mode === 'prepare' ? ' 离线准备' : '') + '　' +
  ['通过','失败','待候选版','未适用'].map(k => k + ' ' + count(k)).join('，') +
  (failure ? `；首个失败项 ${firstFailure}（${failure.reason}）` : '') +
  (report.checks.some(row => row.item === '0.2.2-rc.1') ? '；rc.1 未跑' : '') + '\n' + reportFile);
process.exitCode = report.exitCode;
