import assert from 'node:assert/strict';
import {AsyncLocalStorage} from 'node:async_hooks';

// Wrap the resolved rc.5 adapter generation. A host retry opens another
// stream; multiple HTTP attempts within a stream retain its request number.
export function traceAdapter(llm, baseURL, state) {
  const active = new AsyncLocalStorage(), originalFetch = globalThis.fetch, streams = [];
  const register = llm.registerAdapter.bind(llm);
  llm.registerAdapter = (providers, adapter) => {
    assert.deepEqual(providers,['deepseek-official']);
    const prepare = adapter.prepareCall.bind(adapter);
    adapter.prepareCall = async (...args) => {
      const call = await prepare(...args);
      return {...call, stream:async function*(options) {
        const {id:step, attempt} = state.step, session = options.sessionId;
        assert.ok(session && options.provider === 'deepseek-official' && options.model === 'deepseek-flash');
        const request = 1 + streams.filter(s => s.step === step && s.attempt === attempt && s.session === session).length;
        const row = {run:state.id, step, attempt, session, request, httpAttempt:0,
          purpose:options.purpose ?? null, capabilities:call.model, tools:(options.tools ?? []).map(tool => tool.name)};
        row.position = state.position?.();
        if (row.purpose === 'compaction') row.trigger = state.compactionSource?.();
        row.overlap = streams.some(s=>!s.ended && s.session===session && s.purpose===row.purpose);
        streams.push(row);
        const iterator = call.stream(options)[Symbol.asyncIterator]();
        try {
          while (true) {
            const next = await active.run(row, () => iterator.next());
            if (next.done) break;
            yield next.value;
          }
        } finally { await active.run(row, () => iterator.return?.()); row.ended = true; }
      }};
    };
    return register(providers, adapter);
  };
  globalThis.fetch = (input, init) => {
    const url = new URL(input.url ?? input);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') {
      state.blocked.push('non-loopback');
      throw Error('non-loopback fetch refused');
    }
    if (url.origin !== baseURL) {
      if (!active.getStore()) return originalFetch(input,{...init,redirect:'error'});
      state.blocked.push('unexpected-adapter-endpoint');
      throw Error('unexpected adapter endpoint');
    }
    const row = active.getStore();
    assert.ok(row && url.pathname === '/v1/messages','unattributed adapter dispatch');
    state.observe?.(JSON.parse(init.body));
    const {run,step,session,attempt,request,purpose} = row;
    const trace = {run,step,session,attempt,request,httpAttempt:++row.httpAttempt};
    if (state.fake) trace.reply = state.reply({step,request,purpose});
    const headers = new Headers(init?.headers);
    headers.set('x-measure-trace',Buffer.from(JSON.stringify(trace)).toString('base64url'));
    return originalFetch(input,{...init,headers,redirect:'error'});
  };
  return streams;
}

// Observe the two Her World pre-step producers separately from rc.5's later
// header decision. Record only a false-to-true transition across that listener.
export function traceSeries(EventsService, packageRoot, state) {
  const original = EventsService.prototype.on;
  const prefix = packageRoot + '/dist/src/core/native/';
  state.series = {agent:{entered:0,added:0},prompt:{entered:0,added:0}};
  EventsService.prototype.on = function(name, listener, options) {
    if (name !== 'agent/pre-step') return original.call(this,name,listener,options);
    const stack = new Error().stack;
    const owner = stack.split('\n').map(frame=>['agent','prompt'].find(n=>frame.includes(prefix+n+'.js:'))).find(Boolean);
    if (!owner) return original.call(this,name,listener,options);
    return original.call(this,name,async function(payload,next) {
      let downstream;
      const result = await listener.call(this,payload,async()=>downstream=await next());
      if (result?.kind === 'enter' && downstream?.kind === 'enter') {
        state.series[owner].entered++;
        if (result.startsRequestSeries && !downstream.startsRequestSeries) state.series[owner].added++;
      }
      return result;
    },options);
  };
}
