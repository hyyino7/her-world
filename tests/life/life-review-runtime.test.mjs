import {closedDiaryRefusal,diaryPermission} from '../../dist/src/world/life/diary.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync,linkSync,lstatSync,mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createLifeRuntime} from '../../dist/src/world/life/runtime.js';
import {createLifeStore} from '../../dist/src/world/life/lifeStore.js';
import {greetingText, wakeText} from '../../dist/src/world/life/alarm.js';
import {readAlarmMessages} from '../../dist/src/world/life/messages.js';
import {MemoryRecords,diaryRequestPrefix} from '../../dist/src/memory/records/store.js';
import {reviewDiaryStatus} from '../../dist/src/living/plan/review-completion.js';
import {reviewSnapshot} from '../../dist/src/living/plan/review-snapshot.js';
import {REVIEW_ALARM_FILE} from '../../dist/src/living/plan/review.js';

const voiceReminder = /请用中文、以第一人称思考和写记忆：「我」就是你自己；提到主人时明确指主人，不用「他」「她」代称。$/;

test('Life 闹钟、早晨兜底和问候采用伙伴提醒的结尾', () => {
  const messages = readAlarmMessages(REVIEW_ALARM_FILE);
  assert.equal(messages.error, undefined);
  const now = new Date('2026-11-15T07:00:00Z');
  for (const source of ['plan', 'fallback']) {
    assert.match(wakeText({source,at:now.toISOString()},now,'UTC','07:00',messages), voiceReminder);
  }
  for (const kind of ['arrival', 'return']) {
    assert.match(greetingText(kind,'UTC','07:00',messages), voiceReminder);
  }
});

async function fixture(t,{reviewTime='23:00',scheduledAt=`2026-11-15T${reviewTime}:00Z`}={}) {
  const root=mkdtempSync(join(tmpdir(),'life-review-runtime-')),records=join(root,'.chatpet'),directory=join(records,'data/life');
  mkdirSync(join(records,'diary'),{recursive:true});mkdirSync(directory,{recursive:true});
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const store=createLifeStore(directory,'UTC');
  store.update(state=>Object.assign(state,{homeSessionId:'home',planRevision:1,currentPlan:{id:'retained'},review:{day:'2026-11-15',at:scheduledAt}}));
  let unknown=false;
  let now=Date.parse(scheduledAt),serial=0,turn=0,runtime,recordStore,completed=0;
  const handles=new Map(),handlers=new Map(),events=[],sent=[],guards=[];
  const session={id:'home',header:{agentPreset:'standard',cwd:root},get seq(){return events.length;},eventAt:seq=>events[seq],snapshotEvents:()=>events};
  const agent={id:'home',session,status:'idle',inbox:{nextStep:[],nextTurn:[]},ctx:{tools:{include:()=>()=>{},register:()=>()=>{},guard(fn){guards.push(fn);return()=>{const index=guards.indexOf(fn);if(index>=0)guards.splice(index,1);};}}},
    steer(message){sent.push(message);this.inbox.nextStep.push(message);}};
  const ctx={logger:{error(){}},on(name,handler){const set=handlers.get(name)??new Set();handlers.set(name,set);set.add(handler);return()=>set.delete(handler);},
    get:()=>undefined,agents:{list:()=>[agent],get:()=>agent},sessions:{flush:async()=>true}};
  const host={workspace:{status:()=>({state:'ready',target:{id:'world',path:root}})}};
  const scope={id:'world',directory:records,timeZone:'UTC',sessionIds:['home'],isHome:id=>id==='home'};
  const emit=async(type,data)=>{const event={type,data,seq:events.length,time:now};events.push(event);for(const handler of handlers.get('session/event')??[])await handler(session,event);};
  const start=async()=>{
    recordStore=new MemoryRecords(host,scope,()=>{});await recordStore.loadDiaryIndex();
    runtime=createLifeRuntime({ctx,store,config:{agentPreset:'standard',worldId:'world'},
      options:{worldDir:directory,roomDir:root,diaryDir:join(records,'diary'),selfFile:join(records,'self.md'),timeZone:'UTC',schedule:()=>({wake:'',review:reviewTime}),alarmFile:REVIEW_ALARM_FILE},
      clock:()=>new Date(now),timers:{set(fn,ms){const id=++serial;handles.set(id,{at:now+ms,fn});return id;},clear:id=>handles.delete(id)},
      hasCurrentPlan:()=>true,requirePlanningDecision:true,planningRepairAttempts:()=>1,inWorkspace:id=>id==='home',notifier:{outlets:[]},
      host:{workspace:async()=>({id:'world',sessionIds:['home']}),resolveAgent:async()=>agent,isArchived:()=>false,rename:async()=>{},origin:()=>''},
      selfSnapshot:day=>reviewSnapshot(host,scope,day),
      reviewDiaryStatus:(day,session,id)=>{if(unknown)throw Error('Unreadable native record');return reviewDiaryStatus(recordStore,'world',day,session,id);},afterReview:()=>{completed++;}});
    await runtime.start();return runtime;
  };
  const advance=async ms=>{
    const until=now+ms;let count=0;
    for(;;){const due=[...handles].filter(([,h])=>h.at<=until).sort((a,b)=>a[1].at-b[1].at)[0];if(!due)break;
      assert.ok(++count<100,'No busy retry loop');now=due[1].at;handles.delete(due[0]);due[1].fn();await Promise.resolve();await runtime.settled();await Promise.resolve();}
    now=until;
  };
  const admit=async()=>{const message=agent.inbox.nextStep.shift();assert.ok(message);agent.status='running';await emit('turn/start',{turn:++turn});await emit('user/message',message);return message;};
  const end=async(kind='completed')=>{agent.status='idle';await emit('turn/end',{turn,reason:{kind}});};
  const write=async(day,{error=false,content='A first-person diary.'}={})=>{
    const request = 'tool-'+events.length, args = {day,text:content};
    await emit('tool/call',{turn,name:'pet_diary_write',callId:request,arguments:JSON.stringify(args)});
    const today = new Date(now).toISOString().slice(0,10);
    const {open,backfill} = runtime.diaryWindow(today);
    const permission = diaryPermission(day,open,today,backfill);
    if (!error) {
      const requestId=diaryRequestPrefix('world',session.id,turn)+JSON.stringify(request)+']';
      const receipt=await recordStore.write({record:'diary',key:day,bytes:Buffer.from(content),requestId,source:'owner',
        openDays:permission==='open'?[day]:[],missingDays:permission==='backfill'?[day]:[]});
      error=receipt.status!=='written';
    }
    await emit('tool/result',{turn,message:{role:'tool',toolCallId:request,isError:error,content:[{type:'text',text:error?'Write denied':'Written'}]}});
  };
  const existing=async(day,content)=>{
    const receipt=await recordStore.write({record:'diary',key:day,bytes:Buffer.from(content),requestId:'legacy-'+day,source:'migrated'});
    assert.equal(receipt.status,'written');
  };
  await start();t.after(()=>runtime.stop());
  return{store,sent,records,agent,emit,advance,admit,end,write,existing,start,owner:async()=>{agent.status='running';await emit('turn/start',{turn:++turn});await emit('user/message',{id:'owner-'+turn,role:'user',source:{kind:'user'},content:[{type:'text',text:'Backfill the missed diary.'}]});},status:day=>reviewDiaryStatus(recordStore,'world',day,session,sent.at(-1)?.id??''),get runtime(){return runtime;},get completed(){return completed;},
    set flush(fn){ctx.sessions.flush=fn;},
    set reviewTime(value){reviewTime=value;runtime.reschedule();},set unknown(value){unknown=value;},
    set now(value){now=value;},get now(){return now;}};
}

test('review not admitted leaves the alarm on time and retries the original date across midnight',async t=>{
  const f=await fixture(t,{reviewTime:'23:59'});
  const steer=f.agent.steer;
  const attempts=[];
  f.agent.steer=function(message){
    if(message.source.purpose==='review'){
      attempts.push(message.source.reviewDay);
      throw Error('Synthetic failure before enqueue');
    }
    steer.call(this,message);
  };
  f.store.update(s=>{s.alarm={at:'2026-11-15T23:59:30Z',setAt:'2026-11-15T23:58:00Z',note:'Existing plan',source:'plan'};});
  await f.advance(0);
  assert.equal(f.store.read().reviewWake,undefined,'Undelivered review must release the Life queue');
  assert.equal(f.store.read().pendingReviews[0].retryAt,'2026-11-16T00:00:00.000Z');
  await f.advance(30_000);
  assert.equal(f.sent.length,1,'The alarm is sent at its own time');
  await f.admit();await f.end();
  await f.advance(29_999);assert.deepEqual(attempts,['2026-11-15']);
  await f.advance(1);assert.deepEqual(attempts,['2026-11-15','2026-11-15']);
  const state=f.store.read();
  assert.equal(state.review.day,'2026-11-16','The next daily slot remains scheduled');
  assert.equal(state.pendingReviews[0].retryAt,undefined);
  assert.ok(state.pendingReviews[0].failure);
  await f.advance(60_000);assert.equal(attempts.length,2,'Transport retries are bounded');
});

test('queued review survives a flush failure and settles on admission of the original message',async t=>{
  const f=await fixture(t);
  f.flush=async()=>{throw Error('Synthetic flush failure before admission');};
  await f.advance(0);
  const message=f.sent[0];
  assert.equal(f.store.read().delivering?.messageId,message.id,'Queued input still owns its delivery receipt');
  await f.advance(60_000);assert.equal(f.sent.length,1);
  assert.equal((await f.admit()).id,message.id);
  await f.write('2026-11-15');await f.end();
  assert.equal(f.completed,1);
  assert.deepEqual(f.store.read().pendingReviews,[]);
});

test('admitted review survives a flush failure and settles at the end of its original turn',async t=>{
  const f=await fixture(t);
  f.flush=async()=>{await f.admit();throw Error('Synthetic flush failure after admission');};
  await f.advance(0);
  assert.equal(f.store.read().delivering,undefined);
  assert.equal(f.store.read().reviewWake?.messageId,f.sent[0].id);
  await f.write('2026-11-15');await f.end();
  assert.equal(f.completed,1);
  assert.equal(f.sent.length,1);
});

test('running turn that took a review but never admitted it settles the receipt at turn end',async t=>{
  const f=await fixture(t);
  f.flush=async()=>{
    f.agent.inbox.nextStep.shift();
    f.agent.status='running';
    await f.emit('turn/start',{turn:1});
    f.flush=async()=>true;
    throw Error('Synthetic flush failure while starting a turn');
  };
  await f.advance(0);
  assert.equal(f.store.read().delivering?.messageId,f.sent[0].id,'A running turn may still admit the input');
  await f.end('aborted');
  assert.equal(f.store.read().reviewWake,undefined);
  assert.equal(f.store.read().delivering,undefined);
  await f.advance(60_000);
  assert.equal(f.sent[1]?.source.reviewDay,'2026-11-15','Only the unadmitted turn is retried');
});

test('queued greeting is not sent again after a flush failure',async t=>{
  const f=await fixture(t);
  f.store.update(s=>{s.greeting={at:new Date(f.now).toISOString(),kind:'arrival'};});
  f.flush=async()=>{throw Error('Synthetic flush failure while greeting is queued');};
  await f.advance(0);
  f.reviewTime='';
  await f.advance(60_000);
  assert.equal(f.sent.length,1,'The original greeting is still queued');
  assert.equal(f.store.read().delivering?.messageId,f.sent[0].id);
  await f.admit();await f.end();
  assert.equal(f.store.read().delivering,undefined);
});

test('a failed write in expect does not leave a review receipt on the running session',async t=>{
  const f=await fixture(t);
  const write=f.store.write;
  let failed=false;
  f.store.write=state=>{
    if(!failed && state.delivering?.source==='review'){
      failed=true;
      throw Error('Synthetic receipt write failure');
    }
    write(state);
  };
  f.agent.status='running';
  await f.advance(0);
  assert.ok(failed);
  assert.equal(f.sent.length,0);
  const state=f.store.read();
  assert.equal(state.delivering,undefined);
  assert.equal(state.reviewWake,undefined);
  assert.equal(state.pendingReviews[0].retryAt,'2026-11-15T23:01:00.000Z');
});

test('the snapshot from a failed first expect survives the same-day retry',async t=>{
  const f=await fixture(t);
  const self=join(f.records,'self.md'), snapshot=join(f.records,'self.history/2026-11-15.md');
  writeFileSync(self,'First attempt.');
  const write=f.store.write;
  f.store.write=state=>{
    if (state.delivering?.source==='review') {
      f.store.write=write;
      throw Error('Synthetic receipt write failure');
    }
    write(state);
  };
  await f.advance(0);
  assert.equal(f.sent.length,0);
  assert.equal(readFileSync(snapshot,'utf8'),'First attempt.');
  writeFileSync(self,'After the failed attempt.');
  await f.advance(60_000);
  assert.ok((await f.admit()).content[0].text.includes(snapshot));
  assert.equal(readFileSync(snapshot,'utf8'),'First attempt.');
});

function snapshotFixture(t) {
  const root=mkdtempSync(join(tmpdir(),'review-snapshot-')), directory=join(root,'.chatpet');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const day='2026-11-15', history=join(directory,'self.history');
  mkdirSync(history,{recursive:true});
  const self=join(directory,'self.md'), partial=join(history,`.${day}.md.partial`), target=join(history,`${day}.md`);
  writeFileSync(self,'Current writing.');
  const host={workspace:{status:()=>({state:'ready',target:{id:'world',path:root}})}};
  const scope={id:'world',directory,timeZone:'UTC',sessionIds:[],isHome:()=>false};
  return {host,scope,self,partial,target,save:link=>reviewSnapshot(host,scope,day,link)};
}

test('snapshot removes an unlinked partial and completes an already linked partial',t=>{
  const f=snapshotFixture(t);
  writeFileSync(f.partial,'Incomplete.');
  assert.equal(f.save(),f.target);
  assert.equal(readFileSync(f.target,'utf8'),'Current writing.');
  assert.equal(existsSync(f.partial),false);
  linkSync(f.target,f.partial);
  writeFileSync(f.self,'New writing.');
  assert.equal(f.save(),f.target);
  assert.equal(readFileSync(f.target,'utf8'),'Current writing.');
  assert.equal(existsSync(f.partial),false);
  assert.equal(lstatSync(f.target).nlink,1);
});

test('snapshot keeps the winner of an exclusive link race',t=>{
  const f=snapshotFixture(t);
  assert.equal(f.save((partial,target)=>{
    writeFileSync(target,'Other writer.');
    linkSync(partial,target);
  }),f.target);
  assert.equal(readFileSync(f.target,'utf8'),'Other writer.');
  assert.equal(existsSync(f.partial),false);
});

test('snapshot rechecks the target with companionWritingFile after the link attempt',t=>{
  const f=snapshotFixture(t);
  assert.throws(()=>f.save((partial,target)=>{
    symlinkSync(f.self,target);
    linkSync(partial,target);
  }),/Unexpected companion writing path/);
  assert.equal(lstatSync(f.target).isSymbolicLink(),true);
  assert.equal(existsSync(f.partial),false);
});

test('wrong tool refusal does not complete review; exact day survives midnight and restart until native write',async t=>{
  const f=await fixture(t);await f.advance(0);const first=await f.admit();
  assert.equal(first.source.reviewDay,'2026-11-15');
  assert.match(first.content[0].text, voiceReminder);
  await f.emit('tool/call',{turn:1,name:'bash',callId:'wrong-tool',arguments:'{}'});
  await f.emit('tool/result',{turn:1,message:{toolCallId:'wrong-tool',isError:true,content:[]}});
  await f.end();assert.equal(f.completed,0);
  assert.match(f.store.read().pendingReviews[0].failure,/尚无成功写入/);
  assert.equal(f.store.read().planningRecovery,undefined,'A diary-only turn need not replace the life plan');
  f.runtime.stop();f.now=Date.parse('2026-11-16T00:02:00Z');await f.start();await f.advance(0);
  const retry=await f.admit();assert.equal(retry.source.reviewDay,'2026-11-15');
  await f.write('2026-11-15');assert.equal(f.status('2026-11-15'),'written');await f.end();assert.equal(f.completed,1);assert.deepEqual(f.store.read().pendingReviews,[]);
  assert.equal(f.store.read().review.day,'2026-11-16','Backfill does not consume the next daily review');
  f.runtime.stop();await f.start();await f.advance(60_000);assert.equal(f.sent.length,2,'Completed diary is never replayed');
});

test('failed and empty writes retain review; automatic retry is bounded and original plan clock is retained',async t=>{
  const f=await fixture(t);f.store.update(s=>{s.alarm={at:'2026-11-16T07:00:00Z',setAt:'2026-11-15T23:00:00Z',note:'Existing plan',source:'plan'};});
  await f.advance(0);await f.admit();await f.write('2026-11-15',{error:true});await f.end();
  await f.advance(60_000);await f.admit();await f.write('2026-11-15',{content:''});await f.end();
  const state=f.store.read();assert.equal(state.pendingReviews.length,1);assert.equal(state.pendingReviews[0].retryAt,undefined);
  assert.equal(state.alarm.at,'2026-11-16T07:00:00Z');assert.equal(f.completed,0);
  await f.advance(60_000);assert.equal(f.sent.length,2);
});

test('an overdue retry dispatches its own date and does not delay the alarm behind an exhausted review',async t=>{
  const f=await fixture(t);f.runtime.stop();
  f.now=Date.parse('2026-11-15T22:00:00Z');
  f.store.update(state=>{
    state.pendingReviews=[
      {day:'2026-11-13',at:'2026-11-13T23:00:00Z',attempts:1},
      {day:'2026-11-14',at:'2026-11-14T23:00:00Z',attempts:1,retryAt:'2026-11-15T21:59:00Z'},
    ];
    state.alarm={at:'2026-11-15T22:00:30Z',setAt:'2026-11-15T21:00:00Z',note:'Existing plan',source:'plan'};
  });
  await f.start();await f.advance(0);
  assert.equal((await f.admit()).source.reviewDay,'2026-11-14');
  await f.end();
  await f.advance(29_999);assert.equal(f.sent.length,1);
  await f.advance(1);assert.match((await f.admit()).content[0].text,/Existing plan/);
  await f.end();await f.advance(60_000);
  assert.equal(f.sent.length,2,'The exhausted older date waits for a daily review');
});

test('a retry and an overdue daily review keep both dates pending when the schedule advances',async t=>{
  const f=await fixture(t);f.runtime.stop();
  f.store.update(state=>{
    state.pendingReviews=[{day:'2026-11-14',at:'2026-11-14T23:00:00Z',attempts:1,retryAt:'2026-11-15T22:59:00Z'}];
  });
  await f.start();await f.advance(0);
  assert.equal((await f.admit()).source.reviewDay,'2026-11-14');
  const state=f.store.read();
  assert.deepEqual(state.pendingReviews.map(item=>item.day),['2026-11-14','2026-11-15']);
  assert.equal(state.review.day,'2026-11-16');
  await f.write('2026-11-14');await f.end();
  await f.advance(60_000);
  assert.equal((await f.admit()).source.reviewDay,'2026-11-15');
});

test('owner cancellation waits for next daily opportunity; backlog dates run separately and existing history is preserved',async t=>{
  const f=await fixture(t);await f.advance(0);await f.admit();await f.end('aborted');
  await f.advance(60_000);assert.equal(f.sent.length,1);
  f.runtime.stop();f.now=Date.parse('2026-11-16T23:00:00Z');await f.start();await f.advance(0);
  const retry=await f.admit();assert.equal(retry.source.reviewDay,'2026-11-15');
  const old=join(f.records,'diary/2026-11-15.md');await f.existing('2026-11-15','Written by the companion in another owner turn.');
  await f.end();assert.equal(readFileSync(old,'utf8'),'Written by the companion in another owner turn.');
  await f.advance(60_000);const today=await f.admit();assert.equal(today.source.reviewDay,'2026-11-16');
  await f.write('2026-11-16');await f.end();assert.deepEqual(f.store.read().pendingReviews,[]);
});

test('crash after file/receipt but before turn end reconciles without another model turn',async t=>{
  const f=await fixture(t);await f.advance(0);await f.admit();await f.write('2026-11-15');
  f.runtime.stop();f.agent.status='idle';await f.start();
  assert.deepEqual(f.store.read().pendingReviews,[]);assert.equal(f.completed,1);
  await f.advance(60_000);assert.equal(f.sent.length,1);
});

test('review preference disables dispatch without deleting a failed date',async t=>{
  const f=await fixture(t);await f.advance(0);await f.admit();await f.end();
  f.reviewTime='';await f.advance(120_000);assert.equal(f.sent.length,1);assert.equal(f.store.read().pendingReviews.length,1);
  f.reviewTime='23:00';await f.advance(0);await f.admit();await f.write('2026-11-15');await f.end();assert.deepEqual(f.store.read().pendingReviews,[]);
});

test('an unverifiable diary retains its task without blocking ordinary scheduling',async t=>{
  const f=await fixture(t);await f.advance(0);await f.admit();f.unknown=true;await f.end();
  assert.equal(f.store.read().reviewWake,undefined);assert.match(f.store.read().pendingReviews[0].failure,/无法核对/);
  assert.equal(f.store.read().pendingReviews[0].retryAt,undefined);assert.equal(f.completed,0);
});

test('legacy delivered review with no diary becomes a dated pending task after restart',async t=>{
  const f=await fixture(t);f.runtime.stop();
  f.store.appendWake({source:'review',scheduledAt:'2026-11-14T23:00:00Z',deliveredAt:'2026-11-14T23:00:00Z',lateMs:0});
  await f.start();assert.equal(f.store.read().pendingReviews[0].day,'2026-11-14');
  await f.advance(0);const message=await f.admit();assert.equal(message.source.reviewDay,'2026-11-14');
  await f.write('2026-11-14');await f.end();assert.equal(f.store.read().pendingReviews[0].day,'2026-11-15');
});

test('a refusal with a preexisting record is reconciled as existing, never a verified new write',async t=>{
  const f=await fixture(t);await f.advance(0);await f.admit();
  await f.existing('2026-11-15','Original old diary');
  await f.write('2026-11-15',{error:true});assert.equal(f.status('2026-11-15'),'existing');await f.end();
  assert.equal(readFileSync(join(f.records,'diary/2026-11-15.md'),'utf8'),'Original old diary');
});

test('owner input ends autonomous review access without immediately reviving the unfinished task',async t=>{
  const f=await fixture(t);await f.advance(0);await f.admit();
  await f.emit('user/message',{id:'owner-input',role:'user',source:{kind:'user'},content:[{type:'text',text:'Talk with me first.'}]});
  await f.end();assert.equal(f.store.read().pendingReviews[0].retryAt,undefined);
  assert.match(f.store.read().pendingReviews[0].failure,/owner-interrupted/);
  await f.advance(60_000);assert.equal(f.sent.length,1);
});

test('ordinary owner turn can create a pending historical diary through the record service, then cannot overwrite it',async t=>{
  const f=await fixture(t);f.runtime.stop();f.now=Date.parse('2026-11-16T01:00:00Z');
  f.store.update(state=>{state.review={day:'2026-11-16',at:'2026-11-16T23:00:00Z'};state.pendingReviews=[{day:'2026-11-15',at:'2026-11-15T23:00:00Z',attempts:0}];});
  await f.start();await f.owner();
  await f.write('2026-11-15',{content:'Backfilled on 2026-11-16. My original diary.'});
  assert.equal(f.status('2026-11-15'),'existing','Owner write is not attributed to a nonexistent autonomous wake');
  const path=join(f.records,'diary/2026-11-15.md');assert.match(readFileSync(path,'utf8'),/Backfilled/);
  await f.write('2026-11-15',{content:'Forbidden replacement'});assert.match(readFileSync(path,'utf8'),/My original diary/);
  await f.end();assert.deepEqual(f.store.read().pendingReviews,[],'The successful owner receipt clears the exact pending date');
  assert.equal(f.sent.length,0,'Backfill needs no extra autonomous model turn');
});

test('pending-date permission permits only missing past-file creation and rejects aliases, edits and replacements',async t=>{
  const f=await fixture(t),day='2026-11-14',file=join(f.records,'diary',day+'.md'),today='2026-11-16';
  const open=new Set([today]),pending=new Set([day]);
  const check=(tool,path=file,days=pending,opened=open)=>closedDiaryRefusal(tool,{file_path:path},join(f.records,'diary'),join(f.records,'..'),opened,today,days);
  assert.equal(check('write','.chatpet/diary/'+day+'.md'),undefined);
  assert.match(check('write',file,new Set()),/已经合上/);
  assert.match(check('edit'),/已经合上/);
  assert.match(check('write',join(f.records,'diary/2026-11-17.md'),new Set(['2026-11-17'])),/已经合上/);
  writeFileSync(file,'Historical record');assert.match(check('write',file,pending,new Set([today,day])),/已经合上/);
  unlinkSync(file);symlinkSync(join(f.records,'missing-target'),file);assert.match(check('write'),/已经合上/);
});
