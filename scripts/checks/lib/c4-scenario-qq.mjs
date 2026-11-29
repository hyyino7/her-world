import assert from 'node:assert/strict';
import {until} from '../../measure/lib/qq.mjs';
import {matchingInputs} from './c4-sessions.mjs';

const identity = {channel:'qq', accountId:'100', conversationType:'private', conversationId:'101',
  speakerId:'qq:101', platformMessageId:'7041'};
const text = 'SYNTHETIC_C4_QQ_CHECKPOINT';
export const qqReply = 'SYNTHETIC_C4_QQ_ANSWER';
const request = (p, op, input = {}) => p.ctx.petChannels.request(p.workspace.id, op, input);
const status = async p => (await request(p, 'channelStatus')).messaging.qq;

// Send the same platform input, followed on the same socket by an unlisted speaker.
// Its rejection establishes that the connected adapter has processed the preceding frame.
async function replay(p) {
  const before = await until(async () => { const s = await status(p); return s.connected && s; }, 'QQ_ONEBOT_RECONNECT_TIMEOUT');
  for (const user of [101, 102]) {
    process.send({type:'qq-input', message:{time:Math.floor(Date.now()/1000), self_id:100, post_type:'message',
      message_type:'private', sub_type:'friend', user_id:user, message_id:user === 101 ? 7041 : 7042,
      sender:{user_id:user}, message:[{type:'text',data:{text}}]}});
  }
  await until(async () => (await status(p)).blocked === before.blocked + 1, 'QQ_ONEBOT_REPLAY_TIMEOUT');
  const after = await status(p);
  assert.equal(after.failed, 0, 'QQ_REPLAY_FAILED');
  assert.equal(after.pending, 0, 'QQ_REPLAY_REQUEUED');
  assert.equal(after.uncertain, 0, 'QQ_REPLAY_UNCERTAIN');
}

export const qq = {
  holdsHome:true,
  async seed(p, old) {
    const {createQQInbox, probeQQAdmission} = await p.fromPackage('channels/qq-inbox.js');
    const {createUserMessage} = await p.load('dsh-llm');
    const {identityPrefix} = await p.fromInstalled('vendor/dsh-world/lib/ecosystem/shared/identity.js');
    const message = createUserMessage({source:{kind:'user', identity}, content:[{type:'text',text:identityPrefix(identity) + text}]});
    const {workspace} = p.host;
    const inbox = createQQInbox({store:workspace.runtime.store, storageId:workspace.storageId(),
      active:() => true, allowed:id => id.speakerId === identity.speakerId, owner:id => id.speakerId === identity.speakerId,
      probe:submission => probeQQAdmission(old.ctx, submission, () => true)});
    const input = inbox.receive({identity, text, at:new Date().toISOString(), record:false, directed:true, replyToSelf:false});
    const batch = inbox.batch([inbox.ready(input, 'v1', true)], text, []);
    inbox.checkpoint(batch, {sessionId:old.id, message});
    // Keep the exact checkpoint including its bound native message, without reconciling early.
    const original = inbox.current(batch.key);
    assert.equal(original.state, 'unknown', 'QQ_CHECKPOINT_NOT_PERSISTED');
    assert.equal(await probeQQAdmission(old.ctx, original.submission, () => true), 'absent', 'QQ_ALREADY_ADMITTED');
    return {batch:original, input:inbox.inputs(batch)[0]};
  },
  async settle(p, old) {
    p.trace.step.id = 'c4-original-qq';
    p.trace.reply = () => ({text:qqReply});
    const {messaging} = await request(p, 'channelStatus');
    await request(p, 'messagingSettings', {expected:messaging.config, next:{qq:{enabled:true, accountId:'100',
      ownerSpeakerId:'101', allowPrivate:['101'], wsUrl:'ws://127.0.0.1:' + p.ports.oneBot}}});
    // Starting the installed Channels service reconciles and delivers its saved batch.
    await until(async () => {
      const s = await status(p);
      assert.equal(s.failed, 0, 'QQ_ORIGINAL_DELIVERY_FAILED');
      return s.connected && !s.outbox && s.sent === 1 && !s.pending && !s.uncertain;
    }, 'QQ_ORIGINAL_RECEIPT_TIMEOUT');
    await old.whenIdle();
    assert.ok(await p.ctx.sessions.flush(old.session), 'QQ_NATIVE_LOG_NOT_FLUSHED');
  },
  onRollback:(p, phase) => phase === 'rollback' ? replay(p) : undefined,
  afterRestart:replay,
  async inspect(p, old, receipt, settled) {
    const store = p.host.workspace.runtime.store;
    const rows = store.all('channel-received').filter(row => row.identity?.platformMessageId === identity.platformMessageId);
    assert.equal(rows.length, 2, 'QQ_ORIGINAL_RECEIPTS_LOST_OR_DUPLICATED');
    const batch = store.get('channel-received', receipt.batch.key), input = store.get('channel-received', receipt.input.key);
    const {submission} = receipt.batch;
    if (settled) {
      const {digest} = await p.fromPackage('core/storage.js');
      const {kind, version, key, storageId, owner, identity, inputs} = receipt.batch;
      assert.deepEqual(batch, {kind,version,key,storageId,owner,identity,inputs,state:'admitted',
        sessionId:old.id,messageId:submission.message.id,sourceDigest:digest(submission.message.source)}, 'QQ_SETTLED_BATCH_CHANGED');
      assert.deepEqual(input, {kind:'qq-input',version,key:receipt.input.key,storageId,owner,identity,state:'admitted',
        batchId:key}, 'QQ_SETTLED_INPUT_CHANGED');
    } else {
      assert.deepEqual(batch, receipt.batch, 'QQ_CHECKPOINT_CHANGED');
      assert.deepEqual(input, receipt.input, 'QQ_BATCHED_INPUT_CHANGED');
    }
    const admissions = await matchingInputs(p, m => m.id === submission.message.id ||
      m.source.identity?.platformMessageId === identity.platformMessageId);
    assert.deepEqual(admissions, settled ? [{sessionId:old.id, messageId:submission.message.id}] : [], 'QQ_ADMISSION_LOST_OR_REPLAYED');
    return {batchKey:batch.key, messageId:submission.message.id, state:batch.state, admissions:admissions.length};
  },
};
