import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {oneBotPeer} from '../../lib/check-messaging.mjs';

export async function until(predicate, label, timeout = 30000) {
  const start = performance.now();
  do {
    const result = await predicate();
    if (result) return result;
    await delay(30);
  } while (performance.now() - start < timeout);
  throw Error('timeout: ' + label);
}

export async function qqDriver(profile, state) {
  const {ctx,workspace,agent,ledger,host} = profile;
  const deliveries = [];
  const peer = await oneBotPeer(action => {
    if (action.action === 'send_private_msg' && String(action.params.user_id) === '101')
      deliveries.push({at:performance.now(),message:action.params.message});
  });
  const request = (op,input={}) => ctx.petChannels.request(workspace.id,op,input);
  const status = await request('channelStatus');
  await request('messagingSettings',{expected:status.messaging.config,next:{qq:{enabled:true,ownerReach:true,
    accountId:'100',ownerSpeakerId:'101',allowPrivate:['101'],wsUrl:'ws://127.0.0.1:'+peer.ws.address().port}}});
  await until(async () => peer.client && (await request('channelStatus')).messaging.qq.connected,'OneBot connected');
  let id = 7000;
  async function send(step) {
    const start = agent.session.snapshotEvents().length, before = deliveries.length, rows = ledger().length;
    const sent = performance.now();
    const events = () => agent.session.snapshotEvents().slice(start);
    for (let attempt = 1; attempt <= 2; attempt++) {
      state.step.attempt = attempt;
      const messageId = ++id, offset = agent.session.snapshotEvents().length;
      const attemptEvents = () => agent.session.snapshotEvents().slice(offset);
      peer.client.send(JSON.stringify({time:Math.floor(Date.now()/1000),self_id:100,post_type:'message',
        message_type:'private',sub_type:'friend',message_id:messageId,user_id:101,
        sender:{user_id:101,nickname:'SYNTHETIC_主人'},message:[{type:'text',data:{text:step.text}}]}));
      const accepted = () => events().some(e => e.type === 'user/message' && String(e.data.source.identity?.platformMessageId) === String(messageId));
      try {
        await until(accepted,'QQ input ' + messageId);
      } catch (error) {
        // A persisted inbox item may still be queued. Never resend an ambiguous outcome.
        const inbox = host.workspace.runtime.store.all('channel-received');
        if (attempt === 2 || accepted() || deliveries.length > before || ledger().length > rows ||
          inbox.some(row => String(row.identity?.platformMessageId) === String(messageId))) throw error;
        continue;
      }
      await until(() => attemptEvents().some(e => e.type === 'turn/end'),'QQ turn/end',300000);
      await agent.whenIdle();
      await ctx.sessions.flush(agent.session);
      const terminal = attemptEvents().findLast(e=>e.type === 'turn/end').data.reason.kind;
      if (terminal !== 'completed') {
        const hasEffect = deliveries.length > before || attemptEvents().some(e => ['tool/call','assistant/message'].includes(e.type));
        if (attempt === 1 && !hasEffect) continue;
        throw Error('QQ turn ' + terminal);
      }
      await until(() => deliveries.length > before,'QQ delivery');
      assert.equal(host.workspace.readCompanionHome(host.workspace.homeScope()).sessionId,agent.id);
      assert.ok(ledger().slice(rows).some(r=>r.session_id === agent.id && r.entry === 'qq-owner'),'QQ ledger');
      const replies = deliveries.slice(before);
      return {id:step.id,attempt,firstQQ:replies[0].at - sent,
        answer:replies.flatMap(r => typeof r.message === 'string' ? [r.message] :
          r.message.filter(b=>b.type==='text').map(b=>b.data.text)).join('\n')};
    }
  }
  return {send,close:peer.close};
}
