import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {pathToFileURL} from 'node:url';
import {comparePosts} from './lib/byte-compare.mjs';

function blocks(body) {
  const rows = [];
  const add = (path, value) => rows.push({path, value});
  for (const [name, value] of Object.entries(body).filter(([k]) => !['system','tools','messages'].includes(k)).sort(([a],[b]) => a.localeCompare(b))) add(name,value);
  for (const key of ['system','tools']) {
    const data = body[key];
    if (Array.isArray(data)) {
      add(key, 'array');
      data.forEach((item,i) => add(key + '[' + i + ']',item));
    } else if (data !== undefined) add(key,data);
  }
  for (const [i, {content,...meta}] of body.messages.entries()) {
    const path = 'messages[' + i + ']';
    add(path, meta);
    if (Array.isArray(content)) content.forEach((block,j) => add(path + '.content[' + j + '].' + block.type, block));
    else add(path + '.content',content);
  }
  return rows;
}

export function difference(before, after) {
  const a = blocks(before), b = blocks(after);
  let i = 0;
  while (i < Math.min(a.length,b.length) && isDeepStrictEqual(a[i],b[i])) i++;
  return {kind:i < a.length ? 'rewrite' : i < b.length ? 'append' : 'same', index:i,
    before:a[i]?.path ?? null, after:b[i]?.path ?? null};
}

const payload = post => JSON.parse(Buffer.from(post.raw,'base64'));
function key(post) { return JSON.stringify([post.step,post.attempt,post.session,post.request,post.httpAttempt]); }
export function report(reference, current) {
  const prior = new Map(reference.map(p => [key(p),p])), adjacent = [], byStep = [];
  let previous;
  for (const post of current) {
    const id = key(post), match = prior.get(id);
    const body = payload(post);
    if (previous) adjacent.push({key:id, ...difference(previous,body)});
    byStep.push({key:id, ...(match ? difference(payload(match),body) : {kind:'added-request'})});
    previous = body;
    prior.delete(id);
  }
  for (const id of prior.keys()) byStep.push({key:id, kind:'missing-request'});
  const counts = {};
  for (const row of adjacent) {
    const name = row.kind + ' ' + (row.after ?? row.before ?? '');
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return {adjacent, byStep, counts};
}

export async function offline(runner) {
  const sequence = JSON.parse(readFileSync(new URL('./sequence.json',import.meta.url)));
  const segments = sequence.steps.find(step=>step.id==='q01').reply.split('\n\n');
  const results = {};
  let baseline;
  for (const group of ['baseline','recall','retire','slim','lifeTools','series']) {
    const run = await runner.run({off:group === 'baseline' ? undefined : group});
    baseline ??= run;
    results[group] = {id:run.id, evidence:run.evidence, diff:report(baseline.posts,run.posts)};
    runner.save('diff.json', results);
    assert.ok(run.valid, group + ': ' + JSON.stringify(run.errors));
    const q01 = run.answers.find(answer=>answer.id==='q01');
    assert.equal(q01?.answer,segments.join('\n'),'QQ 两段完整回执');
    if (group === 'lifeTools') {
      const declarations = (r, step) => r.streams.find(s=>s.step===step).tools;
      for (const step of ['life-first','life-due','life-day-two']) {
        assert.ok(!declarations(baseline,step).includes('bash') && declarations(run,step).includes('bash'),'Life mask');
      }
      assert.deepEqual(declarations(run,'review'),declarations(baseline,'review'),'review mask');
    }
    if (group === 'slim') comparePosts(baseline.posts, run.posts);
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {experiment} = await import('./run-sequence.mjs');
  await experiment(offline);
}
