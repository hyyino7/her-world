import assert from 'node:assert/strict';
import {join} from 'node:path';
import {until} from './qq.mjs';

const eventsOf = agent => agent.session.snapshotEvents();
const textOf = message => message.content.filter(b=>b.type==='text').map(b=>b.text).join('');
function sourceOf(event) { return event.type === 'user/message' ? event.data.source : undefined; }
function dynamic(event) {
  const src = sourceOf(event);
  return src?.kind === 'runtime-context' && src.form === 'snapshot'
    ? src.sections.filter(s=>['chatpet.environment','chatpet.interactions'].includes(s.name)) : [];
}

export function scenario(profile,state,seq,setTime,markers) {
  const {ctx,host,workspace,agent,ledger,root,fromPackage} = profile, life = ctx.petLife;
  const day = seq.days[0].slice(0,10), diary = join(root,'.chatpet/diary',day+'.md');
  const evidence = {model:profile.model,series:state.series,days:seq.days,projections:0,retirements:0,staleWire:0,
    staleCandidates:0,recallMax:0,recallRetirements:0,denials:0,headers:[],compressions:[],withdrawn:false,review:false,manual:false};
  // Compaction and DSH can replace the same source nodes. Count the producer
  // at append time, alongside its committed single-node replacement.
  const append = agent.session.append.bind(agent.session);
  agent.session.append = (type,data,intent) => {
    const event = append(type,data,intent);
    const op = event.surfaceOp;
    if (op?.op === 'replace' && op.startSeq === op.endSeq && event.sourceEventSeqs?.length === 1) {
      const origin = agent.session.eventAt(op.startSeq);
      const stack = new Error().stack;
      if (dynamic(origin).length && stack.includes('at retireDynamicContext (')) evidence.retirements++;
      if (sourceOf(origin)?.kind === 'chatpet-recall' && stack.includes('at WorldRecall.request (')) evidence.recallRetirements++;
    }
    return event;
  };
  let fact, step, date = 0, clock = Date.parse(seq.days[0]);
  const batch = () => host.workspace.runtime.store.get('memory-batch',agent.id);
  const bank = host.native.memory.connection;
  async function absentFromBank() {
    try {
      await bank.call('read',{memory_id:fact.id});
      return false;
    } catch (error) {
      if (error.status!==409 || error.data?.detail!=='memory detail unavailable') throw error;
    }
    const {records} = await bank.call('recall',{query:seq.withdrawnPhrase,limit:50});
    return !records.some(({memory})=>memory.id===fact.id ||
      (!memory.metadata?.pet_context && memory.content.includes(seq.withdrawnPhrase)));
  }
  let reviewStart;
  function prepare(s) {
    if (markers && s.action === 'review') reviewStart = eventsOf(agent).length;
    step = s;
    if (s.day) date = s.day - 1;
    clock = Math.max(clock + seq.intervalMs,Date.parse(seq.days[date]));
    setTime(clock);
  }
  state.position = () => {
    const entry = eventsOf(agent).findLast(e => e.type === 'step/start');
    return entry ? {turn:entry.data.turn, step:entry.data.step} : null;
  };
  state.compactionSource = () => {
    if (step.action === 'compact') return 'manual';
    if (step.action === 'review') return 'review';
    const row = batch(), config = host.workspace.companionConfiguration();
    if (row?.lastAttempt === clock) {
      const causes = [];
      if (config.memorySummaryTurns != null && row.turns >= config.memorySummaryTurns) causes.push('turns');
      if (config.memorySummaryIdleMinutes != null && clock-row.lastActivity >= config.memorySummaryIdleMinutes*60000) causes.push('idle');
      if (causes.length) return causes.join('+');
    }
    return 'native';
  };
  state.reply = ({request,purpose}) => {
    if (purpose === 'compaction') return {text:seq.summary};
    let index = request-1;
    if (markers && step.action === 'review' && index>0) {
      const events = eventsOf(agent).slice(reviewStart);
      const reads = events.filter(e=>e.type==='tool/call' && e.data.name==='read_review_dialogue');
      const ids = new Set(reads.map(e=>e.data.callId));
      const pages = events.filter(e=>e.type==='tool/result' && ids.has(e.data.message.toolCallId) && !e.data.message.isError)
        .map(e=>JSON.parse(textOf(e.data.message)));
      const lines = pages.flatMap(page=>page.items);
      const offset = pages.at(-1)?.nextOffset;
      if (Number.isSafeInteger(offset) && !reads.some(e=>JSON.parse(e.data.arguments).offset===offset)
          && !Object.values(markers).every(marker=>lines.some(line=>line.text.includes(marker)))) {
        return {id:'SYNTHETIC_review_'+request,name:'read_review_dialogue',input:{day,offset}};
      }
      index -= Math.max(0,reads.length-1);
    }
    const call = step?.script?.[index];
    if (!call) return {text:step?.reply ?? seq.defaultReply};
    const values = {$day:day,$diary:diary,$fact:seq.fact,$memory:fact?.id,$version:fact?.version};
    const input = JSON.parse(JSON.stringify(call.input),(_k,v)=>typeof v === 'string' && v in values ? values[v] : v);
    return {id:'SYNTHETIC_'+step.id+'_'+request,name:call.name,input};
  };
  // Inspect visible native nodes when the adapter has actually serialized them.
  // A retained stale section counts only if its text also occurs in the POST.
  state.observe = body => {
    const visible = agent.session.surface.nodes.map(n=>agent.session.eventAt(n));
    if (markers && ['life-day-two','q01'].includes(step.id)) {
      const manual = evidence.compressions.find(c=>c.step==='compact');
      const stream = profile.streams.at(-1);
      (stream.manualCheckpoint ??= []).push(!!manual && visible.some(e=>sourceOf(e)?.kind==='compact-checkpoint'
        && e.sourceEventSeqs?.includes(manual.seq)));
    }
    const recalls = visible.filter(e=>sourceOf(e)?.kind==='chatpet-recall');
    evidence.recallMax = Math.max(evidence.recallMax,recalls.length);
    const snapshots = visible.filter(e=>dynamic(e).length);
    const current = new Map(dynamic(snapshots.at(-1) ?? {}).map(s=>[s.name,s.text]));
    const wire = body.messages.flatMap(m=>m.content).filter(b=>b.type==='text').map(b=>b.text);
    for (const old of snapshots.slice(0,-1)) for (const part of dynamic(old)) {
      if (!part.text || !current.has(part.name) || current.get(part.name) === part.text) continue;
      evidence.staleCandidates++;
      if (wire.some(block=>block.includes(part.text))) evidence.staleWire++;
    }
  };
  async function completed(start, branch) {
    const slice = () => eventsOf(agent).slice(start);
    await until(()=>slice().some(e=>sourceOf(e)?.kind === 'dsh-world-life' &&
      (!branch || sourceOf(e).purpose === branch)) && slice().some(e=>e.type === 'turn/end'),'Life '+step.id,300000);
    await agent.whenIdle();
    assert.equal(slice().findLast(e=>e.type==='turn/end').data.reason.kind,'completed');
    assert.equal((await life.snapshot(workspace.id)).life.homeSessionId,agent.id);
  }
  async function action(s) {
    const start = eventsOf(agent).length, id = workspace.id;
    if (s.action === 'enable') {
      await life.control(id,true);
      await completed(start);
    } else if (s.action === 'wake') {
      const due = s.at ? Date.parse(s.at) : Date.now()+60_000;
      if (s.at) {
        assert.ok(clock<due,'第二天的生活闹钟应在恢复 Life 后到期');
        await life.control(id,true);
      } else await life.runtime.planNext({at:new Date(due).toISOString()},'SYNTHETIC_查看草图');
      setTime(clock = due);
      await life.runtime.deliver();
      await completed(start);
      if (s.note) {
        const turns = eventsOf(agent).slice(start).filter(e=>sourceOf(e)?.kind==='dsh-world-life');
        assert.ok(turns.length===1 && textOf(turns[0].data).includes(s.note),'第二天的 Life 闹钟及缘由');
      }
    } else if (s.action === 'water') {
      const result = await life.act(id,'water');
      assert.equal(result.event.type,'water');
      // Consume the resulting scheduled fact before starting review.
      await until(()=>eventsOf(agent).slice(start).some(e=>sourceOf(e)?.facts?.some(f=>f.type==='water')),'water fact admitted');
      await completed(start);
      await until(async()=>{
        const snap = (await life.snapshot(id)).life;
        return !snap.factBatch && !snap.factAcknowledgement && !snap.delivering;
      },'water fact acknowledged');
    } else if (s.action === 'review') {
      await life.control(id,false);
      const {preferences} = await life.snapshot(id);
      await life.settings(id,preferences,{...preferences,review:'23:00',compactAfterReview:true});
      const {createLifeStore} = await fromPackage('vendor/dsh-world/lib/life/lifeStore.js');
      const store = createLifeStore(join(root,'.chatpet/data/life'),life.timeZone);
      store.update(saved => {
        delete saved.greeting;
        saved.review = {day,at:new Date(clock).toISOString()};
        saved.alarm = {at:new Date(clock+3*86400000).toISOString(),note:'SYNTHETIC_以后',source:'plan',setAt:new Date(clock).toISOString()};
      });
      // Match the configured local review minute so reschedule keeps the due job.
      setTime(clock = Date.parse(day+'T23:00:00+07:00'));
      store.update(saved=>{saved.review.at = new Date(clock).toISOString();});
      await life.control(id,true);
      await life.runtime.deliver();
      await completed(start,'review');
      const input = eventsOf(agent).slice(start).find(e=>sourceOf(e)?.reviewDay === day);
      const {reviewDiaryStatus} = await fromPackage('dist/src/living/plan/review-completion.js');
      const scope = {id,directory:join(root,'.chatpet'),isHome:n=>n===agent.id,sessionIds:workspace.sessionIds,timeZone:life.timeZone};
      evidence.review = Boolean(input && reviewDiaryStatus(host,scope,day,agent.session,input.data.id)==='written');
      assert.ok(evidence.review,'dated review receipt and diary');
      await drain('review');
      const nextWake = seq.steps.find(row=>row.day===2 && row.action==='wake');
      await life.runtime.planNext({at:nextWake.at},nextWake.note);
      await life.control(id,false);
    } else if (s.action === 'compact') {
      const before = ledger().length;
      const engine = ctx.agentPresets.serviceFor(agent,'compaction');
      const check = await engine.compactNow(agent,new AbortController().signal);
      evidence.manual = Boolean(check?.shadowedSeqs.length && eventsOf(agent).slice(start).some(e=>e.type==='compaction/summary') &&
        ledger().slice(before).some(r=>r.purpose==='compaction' && r.session_id === agent.id));
      assert.ok(evidence.manual,'manual summary, shadowed history and ledger purpose');
    } else throw Error('unknown step');
  }
  async function drain(reason) {
    const settings = host.workspace.companionConfiguration(), saved = batch();
    if (saved?.turns) {
      const due = reason === 'review' || (settings.memorySummaryTurns != null && saved.turns >= settings.memorySummaryTurns)
        || (settings.memorySummaryIdleMinutes != null && clock - saved.lastActivity >= settings.memorySummaryIdleMinutes*60000);
      if (due && (!saved.lastAttempt || clock - saved.lastAttempt >= Math.max(1000,(settings.memorySummaryMinimumMinutes ?? 0)*60000))) {
        await until(()=>!batch()?.turns || batch()?.failures,'Memory maintenance',300000);
        assert.ok(!batch()?.failures,'Memory maintenance failed');
      }
    }
    await agent.whenIdle();
    await ctx.sessions.flush(agent.session);
  }
  async function after(s, start) {
    const events = eventsOf(agent).slice(start);
    function receipts(name) {
      const calls = events.filter(e=>e.type==='tool/call' && e.data.name===name);
      return calls.flatMap(({data})=>{
        const msg = events.find(e=>e.type==='tool/result' && e.data.message.toolCallId===data.callId)?.data.message;
        if (!msg || msg.isError) return [];
        return [{args:JSON.parse(data.arguments),result:JSON.parse(textOf(msg))}];
      });
    }
    if (markers && s.action==='review') {
      evidence.reviewReads = events.filter(e=>e.type==='tool/call' && e.data.name==='read_review_dialogue')
        .map(e=>({id:e.data.callId,input:JSON.parse(e.data.arguments)}));
    }
    if (s.id === 'remember') {
      const targets = [];
      for (const {result} of receipts('pet_memory_remember')) {
        if (typeof result.memoryId==='string' && result.memoryId && Number.isSafeInteger(result.revision) && result.revision>=1)
          targets.push({id:result.memoryId,version:result.revision});
      }
      evidence.rememberReceipts = targets.length;
      fact = targets.length===1 ? targets[0] : undefined;
    }
    if (s.id === 'forget') {
      const ok = receipts('pet_memory_forget').some(({args,result})=>fact && args.memory_id===fact.id &&
        args.expected_version===fact.version && result.state==='settled' && result.withdrawalId==='withdraw:'+fact.id+':0');
      evidence.withdrawn = ok && await absentFromBank();
    }
    for (const event of events) {
      if (event.type === 'request/header') evidence.headers.push({step:s.id,reason:event.data.reason,startsSeries:event.data.startsSeries ?? false});
      if (event.type === 'compaction/summary') {
        const calls = profile.streams.filter(row=>row.step === s.id && row.purpose === 'compaction');
        evidence.compressions.push({step:s.id,seq:event.seq,triggers:[...new Set(calls.map(row=>row.trigger))]});
      }
      if (event.type === 'tool/result' && event.data.message.isError && textOf(event.data.message).includes('自主生活仅使用')) evidence.denials++;
      if (!['user/message','system/message','tool/result'].includes(event.type) || event.surfaceOp?.op!=='replace') continue;
      for (const n of event.sourceEventSeqs ?? []) {
        const original = agent.session.eventAt(n);
        if (event.type==='tool/result' && original.type==='tool/result' &&
          events.some(e=>e.type==='compaction/prune' && e.data.shadowedSeqs?.includes(n))) evidence.projections++;
      }
    }
  }
  function validate(off) {
    const errors = [];
    if (evidence.projections) errors.push('unexpected-slim-projection');
    if (!evidence.withdrawn) errors.push('withdrawal-unverified');
    if (!evidence.manual || !evidence.review) errors.push('missing-summary-or-review');
    if (off === 'retire' ? evidence.retirements || !evidence.staleWire || !evidence.staleCandidates : !evidence.retirements)
      errors.push('snapshot-retirement');
    if (off === 'recall' ? evidence.recallMax < 2 || evidence.recallRetirements : !evidence.recallRetirements) errors.push('recall-replacement');
    const {agent:agentFlags,prompt} = state.series;
    if (!agentFlags.entered || !prompt.entered || (off === 'series'
        ? agentFlags.added + prompt.added !== 0 : !agentFlags.added && !prompt.added)) errors.push('series-markers');
    return errors;
  }
  return {action,prepare,after,drain,evidence,validate};
}
