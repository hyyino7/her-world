import {compileFunction} from 'node:vm';
import {traceSeries} from '../../scripts/measure/lib/trace.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {captureServer} from '../../scripts/measure/capture-server.mjs';

test('回环捕获只接收指定路径和令牌，保留 POST 原字节及 SSE 用量', async t => {
  const dir = mkdtempSync(join(tmpdir(),'cost-capture-')), file = join(dir,'posts.jsonl');
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const server = await captureServer({file,reply:() => ({text:'SYNTHETIC_reply'})});
  t.after(server.close);
  const trace = {run:'run',step:'qq',attempt:1,session:'home',request:1,httpAttempt:1};
  const headers = {'x-api-key':server.token,'x-measure-trace':Buffer.from(JSON.stringify(trace)).toString('base64url')};
  const body = '{ "model":"deepseek-flash","messages":[] }';
  const post = (path,headers) => fetch(server.baseURL+path,{method:'POST',headers,body});
  assert.equal((await post('/wrong',headers)).status,404);
  assert.equal((await fetch(server.baseURL+'/v1/messages',{headers})).status,404);
  assert.equal((await post('/v1/messages',{})).status,403);
  const response = await post('/v1/messages',headers);
  assert.match(await response.text(),/event: message_stop/);
  const saved = readFileSync(file,'utf8'), record = JSON.parse(saved);
  assert.equal(saved.includes(server.token),false);
  assert.equal(Buffer.from(record.raw,'base64').toString(),body);
  assert.equal(record.usage.output_tokens,7);
  assert.ok(record.firstTextAt >= record.startedAt && record.endedAt >= record.firstTextAt);
});

test('系列标记归给最近的登记者，agent 调用 prompt 时两者可分开',async()=>{
  const listeners=[];
  class Events {on(_name,listener){listeners.push(listener);}}
  const events=new Events(), state={}, prefix='/SYNTHETIC_package';
  traceSeries(Events,prefix,state);
  const register=owner=>compileFunction('work()', ['work'],{filename:prefix+'/dist/src/core/native/'+owner+'.js'});
  const agent=register('agent'), prompt=register('prompt');
  const mark=()=>events.on('agent/pre-step',async(_payload,next)=>({...await next(),startsRequestSeries:true}));
  agent(()=>{mark();prompt(mark);});
  for (const listener of listeners) await listener({},async()=>({kind:'enter'}));
  assert.deepEqual(state.series,{agent:{entered:1,added:1},prompt:{entered:1,added:1}});
});
