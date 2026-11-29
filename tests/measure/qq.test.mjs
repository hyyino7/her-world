import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {openQQ} from '../../dist/src/channels/qq.js';
import {createQQInbox} from '../../dist/src/channels/qq-inbox.js';
import {qqDriver} from '../../scripts/measure/lib/qq.mjs';

test('QQ 分段与回执分别延迟，第一段用于计时，发完才收取完整答案',async t=>{
  const records=new Map(),events=[],rows=[],parts=[];
  const store={get:(_kind,id)=>records.get(id),put:(_kind,id,value)=>records.set(id,value),
    all:()=>[...records.values()],transaction:fn=>fn()};
  const inbox=createQQInbox({store,storageId:'test',active:()=>true,allowed:()=>true,owner:()=>true,probe:async()=>'admitted'});
  const first=Promise.withResolvers(),second=Promise.withResolvers(),ack=Promise.withResolvers();
  let input,channel;
  const agent={id:'home',session:{snapshotEvents:()=>events},whenIdle:async()=>{}};
  const config={enabled:true,autoReply:true,groupKeywords:[],batchQuietMs:1,accountId:'100',ownerSpeakerId:'101'};
  const ctx={sessions:{flush:async()=>true},petChannels:{async request(_id,op){
    if (op==='channelStatus') return {messaging:{config:{},qq:channel?.status() ?? {}}};
    channel=openQQ({settings:config,inbox,active:()=>true,allowed:()=>true,owner:()=>true,qzone:{},
      async ask(text,identity,_history,_mode,delivery){
        delivery.checkpoint({sessionId:'home',message:{id:'native',source:{identity}}});
        events.push({type:'user/message',data:{source:{identity}}},{type:'turn/end',data:{reason:{kind:'completed'}}});
        rows.push({entry:'qq-owner',session_id:'home'});
        return {text:'SYNTHETIC_第一段\n\nSYNTHETIC_第二段'};
      },
      transport(options){
        input=options.onPrivateMessage;
        return {start:async()=>{},stop:async()=>{},getState:()=>'online',async sendPrivate(_id,message){
          if (parts.length) await second.promise;
          parts.push(message);
          const at=Number(process.hrtime.bigint())/1e6;
          process.emit('message',{type:'qq-delivery',message,at});
          if (parts.length===1) first.resolve(at);
          else await ack.promise;
          return {messageId:'receipt-'+parts.length};
        }};
      }});
  }}};
  const workspace={homeScope(){},readCompanionHome:()=>({sessionId:'home'}),runtime:{store}};
  const original=process.send;
  process.send=({message:m})=>input({kind:'private',selfId:'100',userId:'101',messageId:String(m.message_id),text:m.message[0].data.text});
  const driver=await qqDriver({ctx,agent,workspace:{id:'test'},host:{workspace},ledger:()=>rows},{step:{}},12345);
  t.after(async()=>{second.resolve();ack.resolve();driver.close();await channel.close();
    if (original) process.send=original;else delete process.send;});
  const start=Number(process.hrtime.bigint())/1e6;
  let done=false;
  const answer=driver.send({id:'q01',text:'SYNTHETIC_试题'}).then(value=>{done=true;return value;});
  const firstAt=await first.promise;
  await delay(80);assert.equal(done,false);
  second.resolve();await delay(80);assert.equal(done,false);
  ack.resolve();
  const result=await answer;
  assert.equal(result.answer,parts.join('\n'));
  assert.equal(parts.length,2);
  assert.ok(result.firstQQ>=0 && result.firstQQ<=firstAt-start+1);
});
