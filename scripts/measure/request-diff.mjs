import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {join} from 'node:path';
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

const reviewTool = 'read_review_dialogue';
const roleDescriptions = {
  oldRole:'user 是伙伴说的话，assistant 是助手的回复',
  newRole:'user 是主人说的原话，assistant 是你当时的回复',
};
const preamble = 'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Continue the task directly from the messages that follow, without acknowledging this checkpoint.';
const openTag = '<compacted-summary>', closeTag = '</compacted-summary>';
const headings = ['Primary Request and Intent','Key Technical Concepts','Files and Code','Errors and Fixes',
  'Pending Jobs','Current Work','Next Step','Critical Context'];
const requestKey = p => JSON.stringify([p.run,p.step,p.attempt,p.session,p.request]);
const occurrences = (text,needle) => text.split(needle).length-1;
function fields(content,path) {
  if (typeof content==='string') return [{type:'text',text:content,path}];
  return (content ?? []).map((block,i)=>({...block,path:path+'['+i+']'}));
}
const textPath = field => field.path.endsWith(']') ? field.path+'.text' : field.path;

// 只识别活动工具定义。回执正文是一个编码为字符串的 JSON 页，单列解码后的路径。
function reviewFields(body,post,markers,reviewIds,hit) {
  const system = field => {
    if (field.type!=='text') return;
    hit('coding',textPath(field),[...field.text.matchAll(/You are a coding agent powered by the [^\n]+? model\./g)].length);
    hit('harness',textPath(field),occurrences(field.text,'You are an AI agent powered by DeepSeek Harness.'));
  };
  fields(body.system,'$.system').forEach(system);
  for (const [i,tool] of (body.tools ?? []).entries()) if (tool.name===reviewTool) {
    const path = '$.tools['+i+'].description';
    hit('description',path,1);
    for (const [kind,phrase] of Object.entries(roleDescriptions)) hit(kind,path,occurrences(tool.description,phrase));
  }
  // 只接纳本轮原生日志和 POST 同时出现的调用 ID。
  const calls = new Set();
  for (const [i,message] of body.messages.entries()) {
    for (const block of fields(message.content,'$.messages['+i+'].content')) {
      if (message.role==='system') system(block);
      if (message.role==='assistant' && block.type==='tool_use' && block.name===reviewTool &&
          reviewIds.has(block.id)) calls.add(block.id);
      if (message.role!=='user' || block.type!=='tool_result' || !calls.has(block.tool_use_id) || block.is_error) continue;
      for (const field of fields(block.content,block.path+'.content')) {
        if (field.type!=='text') continue;
        let page;
        try { page = JSON.parse(field.text); } catch { continue; }
        if (!Array.isArray(page?.items)) continue;
        for (const [j,line] of page.items.entries()) {
          if (line.sessionId!==post.session || typeof line.text!=='string') continue;
          for (const [kind,marker] of Object.entries(markers)) {
            hit(kind,textPath(field),occurrences(line.text,marker),{decodedPath:'$.items['+j+'].text',
              role:line.role,text:line.text,callId:block.tool_use_id,coverage:page.coverage});
          }
        }
      }
    }
  }
}

function compactionFields(body,hit) {
  const last = body.messages.length-1, message = body.messages[last];
  if (message?.role!=='user') return;
  const field = fields(message.content,'$.messages['+last+'].content').at(-1);
  const text = field?.text;
  if (text?.startsWith('You are now acting as a compaction engine for this AI coding assistant.') &&
      text.includes('Write concise English engineering prose.') && text.endsWith('under the same structure.') &&
      isDeepStrictEqual([...text.matchAll(/^## (.+)$/gm)].map(m=>m[1]),headings)) hit('englishInstruction',textPath(field),1);
}

function continuationFields(body,summary,recallHashes,hit) {
  for (const [i,message] of body.messages.entries()) {
    if (message.role!=='user') continue;
    const parts = fields(message.content,'$.messages['+i+'].content');
    let opening, enclosed = [];
    for (const part of parts) {
      if (part.type!=='text') { opening = undefined; continue; }
      const path = textPath(part);
      if (recallHashes.includes(createHash('sha256').update(part.text).digest('hex'))) {
        hit('recallSummary',path,occurrences(part.text,summary));
      } else if (part.text.endsWith(openTag)) {
        hit('preamble',path,occurrences(part.text,preamble));
        opening = path;
        enclosed = [];
      } else if (part.text===closeTag && opening) {
        hit('tagPair',opening,1,{closePath:path});
        for (const field of enclosed) hit('checkpointSummary',textPath(field),occurrences(field.text,summary));
        opening = undefined;
      } else if (opening) enclosed.push(part);
    }
  }
}

export function perspectiveReport(run,posts,sequence) {
  const meta = run.evidence.perspective;
  const day = sequence.days[0].slice(0,10);
  const reviewIds = new Set((run.evidence.reviewReads ?? []).filter(call=>call.input.day===day).map(call=>call.id));
  const home = run.streams.filter(s=>s.session===meta.home);
  const manual = home.findIndex(s=>s.step==='compact' && s.trigger==='manual' && s.purpose==='compaction');
  const later = manual<0 ? [] : home.slice(manual+1).filter(s=>s.purpose!=='compaction');
  const first = later[0], question = later.find(s=>s.step==='q01');
  const byKey = new Map(home.map(s=>[requestKey(s),s]));
  const joins = new Map(run.joined.map(j=>[j.key,j]));
  // run.errors 也包含对账错误；这里取出 worker 自身的失败原因。
  const stepErrors = run.errors.filter(error=>!run.alignmentErrors.includes(error));
  const rows = [], issues = [...run.alignmentErrors];
  for (const [i,post] of posts.entries()) {
    const key = requestKey(post), stream = byKey.get(key);
    if (!stream) { issues.push('未对齐 home '+key); continue; }
    const group = stream.purpose==='compaction' ? 'compaction' : stream.step==='review' ? 'review'
      : stream===first ? 'firstAfter' : stream===question ? 'ownerQuestion' : undefined;
    if (!group) continue;
    const hits = [];
    const row = {group,line:i+1,key,session:post.session,step:post.step,request:post.request,attempt:post.attempt,
      httpAttempt:post.httpAttempt,purpose:stream.purpose,trigger:stream.trigger,ledgerRow:joins.get(key)?.ledgerRow,
      route:post.route,model:post.model,status:post.status,hits};
    rows.push(row);
    if (!post.complete || post.status!==200 || row.ledgerRow!==stream.ledgerRow || !row.ledgerRow) {
      issues.push('HTTP 或账本无效 '+row.line); continue;
    }
    const body = payload(post);
    const hit = (kind,path,count,extra) => { if (count) hits.push({kind,path,count,...extra}); };
    if (group==='review') reviewFields(body,post,meta.markers,reviewIds,hit);
    else if (group==='compaction') compactionFields(body,hit);
    else {
      row.manualCheckpoint = stream.manualCheckpoint?.[post.httpAttempt-1]===true;
      continuationFields(body,sequence.summary,meta.recallHashes,hit);
    }
  }
  function counts(group,kinds) {
    const attempts = rows.filter(r=>r.group===group);
    return Object.fromEntries(kinds.map(kind=>{
      const matches = attempts.filter(r=>r.hits.some(h=>h.kind===kind));
      return [kind,attempts.length ? {logicalHits:new Set(matches.map(r=>r.key)).size,
        logicalChecked:new Set(attempts.map(r=>r.key)).size,httpHits:matches.length,httpChecked:attempts.length,
        occurrences:matches.reduce((n,r)=>n+r.hits.filter(h=>h.kind===kind).reduce((a,h)=>a+h.count,0),0)} : null];
    }));
  }
  const review = rows.filter(r=>r.group==='review');
  const expectedRoles = [['owner','user'],['assistant','assistant']];
  const hasBoth = hits=>expectedRoles.every(([kind,role])=>hits.some(h=>h.kind===kind && h.role===role));
  const reviewHits = review.flatMap(row=>row.hits);
  const wrongRole = expectedRoles.some(([kind,role])=>reviewHits.some(h=>h.kind===kind && h.role!==role));
  const reproduced = review.some(row=>row.hits.some(h=>h.kind==='oldRole') && hasBoth(row.hits));
  if (!['standard','chatpet-companion-life'].includes(meta.agentPreset)) issues.push('home 预设未知');
  const reviewIssues = [...issues], compressionIssues = [...issues];
  if (review.some(row=>!row.hits.some(hit=>hit.kind==='description'))) reviewIssues.push('缺少回顾活动工具声明');
  if (!run.evidence.review || !hasBoth(reviewHits) || wrongRole) reviewIssues.push('回顾缺少成功回执或双方原话归属');
  if (!run.evidence.manual || !meta.originalsRetained || first?.step!=='life-day-two' || !question)
    compressionIssues.push('手动压缩、原事件或同会话续轮缺失');
  for (const group of ['firstAfter','ownerQuestion']) {
    const groupRows = rows.filter(r=>r.group===group);
    if (!groupRows.length || groupRows.some(r=>!r.manualCheckpoint)) compressionIssues.push(group+' 未核实手动检查点');
  }
  const result = (pathIssues,found) => {
    const errors = [...stepErrors,...pathIssues];
    return {status:errors.length ? '本遍无效' : found ? '已复现' : '未命中',errors};
  };
  const checkpointKinds = ['preamble','tagPair','checkpointSummary','recallSummary'];
  const summary = {review:counts('review',['coding','harness','oldRole','newRole','owner','assistant']),
    compaction:counts('compaction',['englishInstruction']),firstAfter:counts('firstAfter',checkpointKinds),
    ownerQuestion:counts('ownerQuestion',checkpointKinds)};
  // 中途失败仍可核对已取得的 POST；缺少后续步骤不抹去前面各组的计数。
  if (!stepErrors.length) {
    if (reviewIssues.length) summary.review = null;
    if (compressionIssues.length) summary.compaction = summary.firstAfter = summary.ownerQuestion = null;
  }
  const checkpoint = group=>rows.some(r=>r.group===group && checkpointKinds.slice(0,3).every(k=>r.hits.some(h=>h.kind===k)));
  return {review:result(reviewIssues,reproduced),
    compaction:result(compressionIssues,rows.some(r=>r.trigger==='manual' && r.hits.some(h=>h.kind==='englishInstruction'))
      && checkpoint('firstAfter') && checkpoint('ownerQuestion')),summary,rows,runErrors:run.errors,
    total:{logical:run.joined.length,http:posts.length,logicalInspected:new Set(rows.map(r=>r.key)).size,httpInspected:rows.length}};
}

async function perspectiveSource() {
  const cwd = new URL('../../',import.meta.url);
  const {files} = JSON.parse(readFileSync(new URL('package.json',cwd)));
  const packagePaths = files.map(pattern=>pattern.startsWith('!')
    ? ':(exclude,glob)'+pattern.slice(1) : ':(glob)'+pattern);
  // package.json 和 README 随包提供；测量入口还从目录外加载这四个脚本。
  const paths = ['package.json','README.md',...packagePaths,'scripts/measure',
    'scripts/lib/check-messaging.mjs','scripts/lib/native-fixture-mount.mjs',
    'scripts/checks/lib/native-conversation-scenarios.mjs','scripts/checks/lib/native-standard-preset.mjs'];
  const sourceHead = execFileSync('git',['rev-parse','HEAD'],{cwd,encoding:'utf8'}).trim();
  const status = execFileSync('git',['status','--porcelain','--untracked-files=normal','--',...paths],{cwd});
  if (!status.length) return {sourceHead,cleanTree:true};

  const hash = createHash('sha256');
  const diff = spawn('git',['diff','HEAD','--',...paths],{cwd,stdio:['ignore','pipe','inherit']});
  diff.stdout.on('data',chunk=>hash.update(chunk));
  const [code] = await once(diff,'close');
  assert.equal(code,0,'git diff HEAD 失败');
  return {sourceHead,cleanTree:false,diffSha256:hash.digest('hex')};
}

export async function perspective(runner) {
  const sequence = JSON.parse(readFileSync(new URL('./sequence.json',import.meta.url)));
  const source = await perspectiveSource();
  const markers = {owner:sequence.steps.find(s=>s.id==='arrival').text,assistant:'SYNTHETIC_我来给灯塔笔记画封面。'};
  let run;
  try { run = await runner.run({perspective:markers}); }
  catch (error) {
    const invalid = {status:'本遍无效',errors:[error.message]};
    runner.save('perspective.json',{...source,review:invalid,compaction:invalid,summary:null});
    throw error;
  }
  const file = run.id+'/http.jsonl';
  const posts = run.posts.length ? readFileSync(join(runner.output,file),'utf8').trimEnd().split('\n').map(line=>JSON.parse(line)) : [];
  const report = perspectiveReport(run,posts,sequence);
  runner.save('perspective.json',{...source,packageHash:run.packageHash,portProbe:run.portProbe ?? null,
    ...run.evidence.perspective,httpFile:file,...report});
  assert.ok(!report.review.errors.length && !report.compaction.errors.length,JSON.stringify([report.review,report.compaction]));
  return report;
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
        assert.ok(!declarations(baseline,step).includes('write') && declarations(run,step).includes('write'),'Life mask');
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
