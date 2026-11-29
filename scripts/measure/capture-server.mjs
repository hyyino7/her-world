import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {randomBytes} from 'node:crypto';
import {appendFileSync} from 'node:fs';

const endpoint = 'https://api.deepseek.com/anthropic/v1/messages';
const usageFields = ['input_tokens','cache_read_input_tokens','cache_creation_input_tokens'];
const frame = (type, data = {}) => 'event: ' + type + '\ndata: ' + JSON.stringify({type, ...data}) + '\n\n';

export function scriptedSSE(reply, model) {
  const tool = reply.name !== undefined;
  const usage = {input_tokens:17, output_tokens:0, cache_read_input_tokens:2, cache_creation_input_tokens:0};
  return frame('message_start', {message:{id:'SYNTHETIC_response', type:'message', role:'assistant', model, content:[], usage}})
    + frame('content_block_start', {index:0, content_block:tool
      ? {type:'tool_use', id:reply.id, name:reply.name, input:{}} : {type:'text', text:''}})
    + frame('content_block_delta', {index:0, delta:tool
      ? {type:'input_json_delta', partial_json:JSON.stringify(reply.input)} : {type:'text_delta', text:reply.text}})
    + frame('content_block_stop', {index:0})
    + frame('message_delta', {delta:{stop_reason:tool ? 'tool_use' : 'end_turn'}, usage:{output_tokens:7}})
    + frame('message_stop');
}

// Forward original chunks immediately. Decode a separate copy solely for timing and metering.
async function relay(source, response, record) {
  const decoder = new TextDecoder();
  let pending = '', stopped = false;
  function event(block) {
    const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n');
    if (!data) return;
    const e = JSON.parse(data);
    if (e.type === 'content_block_start' && e.content_block?.type === 'text') record.firstTextAt ??= Date.now();
    const usage = e.type === 'message_start' ? e.message?.usage : e.type === 'message_delta' ? e.usage : undefined;
    for (const key of usageFields) if (usage && Number.isSafeInteger(usage[key]) && usage[key] >= 0) record.usage[key] = usage[key];
    if (e.type === 'message_delta') {
      const output = e.usage?.output_tokens;
      if (Number.isSafeInteger(output) && output>=0) record.usage.output_tokens = output;
      else delete record.usage.output_tokens;
    }
    if (e.type === 'message_stop') stopped = true;
  }
  for await (const chunk of source) {
    response.write(chunk);
    pending += decoder.decode(chunk, {stream:true});
    const parts = pending.split(/\r?\n\r?\n/);
    pending = parts.pop();
    for (const part of parts) event(part);
  }
  event(pending + decoder.decode());
  if (!stopped) throw Error('incomplete-sse');
}

export async function captureServer({file, reply, proxy, intervalMs = 0, onPost = () => {}}) {
  if (Boolean(reply) === Boolean(proxy)) throw Error('select one capture mode');
  const target = proxy?.testURL ?? endpoint;
  if (proxy?.testURL && !/^http:\/\/127\.0\.0\.1:\d+\/v1\/messages$/.test(target)) throw Error('invalid fake upstream');
  if (proxy && (!proxy.key || !proxy.budget)) throw Error('proxy requires credentials and a budget');
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 0) throw Error('invalid request interval');
  let nextStart = 0;
  const token = randomBytes(32).toString('hex'), posts = [];
  const server = createServer(async (req,res) => {
    const reject = status => {res.writeHead(status); res.end();};
    if (req.method !== 'POST' || req.url !== '/v1/messages') return reject(404);
    if (req.headers['x-api-key'] !== token) return reject(403);
    let record, ticket;
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const bytes = Buffer.concat(chunks), body = JSON.parse(bytes);
      if (bytes.includes(token) || (proxy && bytes.includes(proxy.key))) return reject(400);
      const meta = JSON.parse(Buffer.from(req.headers['x-measure-trace'], 'base64url').toString());
      const {run, step, attempt, session, request, httpAttempt} = meta;
      if (![run, step, session].every(v => typeof v === 'string' && v.length > 0)
        || ![attempt,request,httpAttempt].every(v => Number.isSafeInteger(v) && v > 0)) return reject(400);
      const start = Math.max(performance.now(),nextStart);
      nextStart = start + intervalMs;
      if (start > performance.now()) await delay(start - performance.now());
      record = {run, step, attempt, session, request, httpAttempt, raw:bytes.toString('base64'),
        route:'deepseek-official', model:body.model, effort:body.output_config?.effort ?? body.thinking?.type,
        serverVersion:'未知', startedAt:Date.now(), firstTextAt:null, usage:{}};
      let source;
      if (proxy) {
        ticket = proxy.budget.reserve(body, record);
        const headers = {'content-type':'application/json', 'anthropic-version':req.headers['anthropic-version'],
          'x-api-key':proxy.key};
        if (req.headers['anthropic-beta']) headers['anthropic-beta'] = req.headers['anthropic-beta'];
        const upstream = await fetch(target, {method:'POST', headers, body:bytes, redirect:'manual',
          signal:AbortSignal.timeout(300_000)});
        record.status = upstream.status;
        if (upstream.status !== 200) {
          record.complete = false;
          res.writeHead(upstream.status);
          await upstream.body?.cancel();
          return;
        }
        source = upstream.body;
      } else {
        source = [Buffer.from(scriptedSSE(await reply(meta, body), body.model))];
        record.status = 200;
      }
      res.writeHead(200, {'content-type':'text/event-stream'});
      await relay(source, res, record);
      record.complete = true;
    } catch {
      if (record) record.complete = false;
      if (!res.headersSent) res.writeHead(502);
    } finally {
      try {
        if (record) {
          record.endedAt = Date.now();
          if (ticket) proxy.budget.settle(ticket, record);
          record.status ??= res.statusCode;
          posts.push(record);
          if (file) appendFileSync(file, JSON.stringify(record) + '\n', {mode:0o600});
          onPost(record);
        }
      } finally { res.end(); }
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {baseURL:'http://127.0.0.1:' + server.address().port, token, posts,
    close:() => new Promise(resolve => {server.close(resolve); server.closeIdleConnections();})};
}
