import assert from 'node:assert/strict';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {readFileSync, writeFileSync} from 'node:fs';
import {until} from '../../measure/lib/qq.mjs';
import {FixtureUnavailable} from './c4-fixture.mjs';
import {matchingInputs} from './c4-sessions.mjs';

async function lifeStore(p) {
  const {createLifeStore} = await p.fromInstalled('vendor/dsh-world/lib/life/lifeStore.js');
  return createLifeStore(join(p.root, '.chatpet/data/life'), 'UTC');
}
function planAlarm(note, offset) {
  const now = Date.now();
  return {at:new Date(now + offset).toISOString(), setAt:new Date(now - 1000).toISOString(), source:'plan', note};
}
const dayMs = 86_400_000;
const hasNote = (message, note) => message.source.kind === 'dsh-world-life' &&
  message.content.some(block => block.type === 'text' && block.text.includes(note));
const wakesAt = (store, at, source) => store.wakes().filter(row => row.scheduledAt === at && row.source === source);

async function startAndPause(p, check) {
  const life = p.ctx.petLife, ws = p.workspace.id;
  try {
    assert.ok((await life.control(ws, true)).running, 'LIFE_DID_NOT_START');
    await check?.();
    // Give already-due work a timer turn, then drain its send and native log
    // before pausing. Future alarms keep their actual deadline.
    await delay(0);
    await life.runtime?.settled();
    const agent = p.ctx.agents.get(life.homeSessionId());
    assert.ok(agent, 'RUNNING_LIFE_HOME_MISSING');
    await agent.whenIdle();
    assert.ok(await p.ctx.sessions.flush(agent.session), 'RUNNING_LIFE_LOG_NOT_FLUSHED');
  } finally { await life.control(ws, false); }
}

async function reloadAlarm(p, receipt) {
  await startAndPause(p, async () => {
    const snapshot = await p.ctx.petLife.snapshot(p.workspace.id);
    assert.deepEqual(snapshot.life.alarm, receipt, 'SCHEDULER_FUTURE_ALARM_CHANGED');
  });
}

export const alarm = {
  holdsHome:false,
  async seed(p) {
    const scheduled = planAlarm('SYNTHETIC_C4_FUTURE', 7 * dayMs);
    (await lifeStore(p)).update(state => { state.alarm = scheduled; });
    return scheduled;
  },
  // Let both installed schedulers load the future job before checking its bytes.
  onRollback:(p, phase, receipt) => phase === 'downgrade' ? reloadAlarm(p, receipt) : undefined,
  afterRestart:reloadAlarm,
  async inspect(p, old, receipt) {
    const store = await lifeStore(p);
    assert.ok(Date.now() < Date.parse(receipt.at), 'FIXTURE_ALARM_ALREADY_DUE');
    assert.deepEqual(store.read().alarm, receipt, 'FUTURE_ALARM_CHANGED');
    assert.equal(wakesAt(store, receipt.at, 'plan').length, 0, 'FUTURE_ALARM_COUNTED_EARLY');
    assert.deepEqual(await matchingInputs(p, m => hasNote(m, receipt.note)), [], 'FUTURE_ALARM_DELIVERED_EARLY');
    return {scheduledAt:receipt.at, setAt:receipt.setAt, admissions:0, wakes:0};
  },
};

export const delivered = {
  holdsHome:true,
  async seed(p, old) {
    if (typeof old.session.append !== 'function')
      throw new FixtureUnavailable('FIXTURE_NATIVE_ADMISSION_APPEND_UNAVAILABLE');
    const {createUserMessage} = await p.load('dsh-llm');
    const job = planAlarm('SYNTHETIC_C4_DELIVERED', -500);
    const message = createUserMessage({source:{kind:'dsh-world-life'}, content:[{type:'text',text:job.note}]});
    const pending = {sessionId:old.id, messageId:message.id, sentAt:new Date().toISOString(),
      scheduledAt:job.at, source:'plan', what:'闹钟', job:{alarm:job}};
    // Same durable crash cut as C1: native admission exists, Life has not acknowledged it.
    (await lifeStore(p)).update(state => {
      delete state.greeting;
      state.alarm = planAlarm('SYNTHETIC_C4_NEXT_ALARM', 7 * dayMs);
      state.delivering = pending;
    });
    old.session.append('user/message', message);
    assert.ok(await p.ctx.sessions.flush(old.session), 'NATIVE_ADMISSION_NOT_FLUSHED');
    return pending;
  },
  async settle(p) {
    const store = await lifeStore(p);
    await startAndPause(p, () => until(() => !store.read().delivering, 'LIFE_ORIGINAL_ACK_TIMEOUT'));
  },
  onRollback:(p, phase) => phase === 'rollback' ? startAndPause(p) : undefined,
  afterRestart:p => startAndPause(p),
  async inspect(p, old, receipt, settled) {
    const store = await lifeStore(p);
    assert.deepEqual(store.read().delivering, settled ? undefined : receipt, 'LIFE_DELIVERY_RECEIPT_CHANGED');
    const inputs = await matchingInputs(p, m => m.id === receipt.messageId || hasNote(m, receipt.job.alarm.note));
    assert.deepEqual(inputs, [{sessionId:old.id, messageId:receipt.messageId}], 'LIFE_ADMISSION_LOST_OR_REPLAYED');
    const wakes = wakesAt(store, receipt.scheduledAt, 'plan');
    assert.equal(wakes.length, Number(settled), 'LIFE_WAKE_COUNT_WRONG');
    return {messageId:receipt.messageId, scheduledAt:receipt.scheduledAt, admissions:inputs.length, wakes:wakes.length,
      wake:wakes[0] ?? null};
  },
};

const originalSelf = 'SYNTHETIC_C4_SELF_AT_REVIEW', laterSelf = 'SYNTHETIC_C4_SELF_AFTER_REVIEW';
const diaryText = 'SYNTHETIC_C4 我给今天留了一页日记。';
function reviewPaths(p, day) {
  const records = join(p.root, '.chatpet');
  return {records, self:join(records,'self.md'), snapshot:join(records,'self.history',day+'.md'), diary:join(records,'diary',day+'.md')};
}

// Start from the supported cut between expect() and steer(). The installed
// candidate recovers that due job on the old home and makes the actual write.
async function seedReview(p, old) {
  const store = await lifeStore(p), life = p.ctx.petLife, ws = p.workspace.id;
  const {formatLocalTime} = await p.fromInstalled('vendor/dsh-world/lib/timeContext.js');
  const due = new Date(Date.now() - dayMs);
  due.setHours(23, 0, 0, 0);
  const day = formatLocalTime(due, life.timeZone).slice(0,10), at = due.toISOString();
  const files = reviewPaths(p, day);
  writeFileSync(files.self, originalSelf);
  const {preferences} = await life.snapshot(ws);
  await life.settings(ws, preferences, {...preferences, review:'23:00', compactAfterReview:false});
  store.update(state => {
    delete state.greeting;
    const messageId = randomUUID(), review = {day, at};
    state.reviewWake = {day, messageId, sessionId:old.id};
    state.pendingReviews = [{...review, attempts:0}];
    state.delivering = {messageId, sessionId:old.id, source:'review', scheduledAt:at,
      sentAt:at, what:'每日回顾', job:{review}};
    state.alarm = planAlarm('SYNTHETIC_C4_AFTER_REVIEW', 7 * dayMs);
  });
  let checkpoint;
  p.trace.step.id = 'c4-original-review';
  p.trace.reply = () => {
    const {reviewWake, pendingReviews} = store.read();
    if (reviewWake?.day === day && !checkpoint) {
      checkpoint = {reviewWake, pendingReviews};
      return {id:'c4-diary-write', name:'write', input:{file_path:files.diary, content:diaryText}};
    }
    return {text:'SYNTHETIC_C4_REVIEW_DONE'};
  };
  await startAndPause(p, async () => {
    // A host without the optional test seam can take its normal one-minute retry.
    await life.runtime?.deliver?.();
    await until(() => checkpoint && !store.read().reviewWake, 'REVIEW_ORIGINAL_WRITE_TIMEOUT', 100_000);
    await old.whenIdle();
    assert.ok(await p.ctx.sessions.flush(old.session), 'REVIEW_WRITE_NOT_FLUSHED');
  });
  assert.equal(checkpoint.reviewWake.sessionId, old.id, 'REVIEW_USED_WRONG_HOME');
  assert.ok(checkpoint.pendingReviews.some(item => item.day === day), 'REVIEW_PENDING_DATE_MISSING');
  assert.equal(readFileSync(files.diary, 'utf8'), diaryText, 'NATIVE_DIARY_WRITE_MISSING');
  writeFileSync(files.self, laterSelf);
  // Restore only the two fields actually sampled before the native write. All
  // tool events, diary bytes, snapshot and delivery journal stay as produced.
  store.update(state => Object.assign(state, checkpoint));
  return {day, at, ...checkpoint};
}

export const diary = {
  holdsHome:true, seed:seedReview,
  async settle(p, old, receipt) {
    const store = await lifeStore(p);
    await startAndPause(p, () => until(() => !store.read().reviewWake &&
      !store.read().pendingReviews?.some(item => item.day === receipt.day), 'REVIEW_SETTLEMENT_TIMEOUT'));
  },
  onRollback:(p, phase) => phase === 'rollback' ? startAndPause(p) : undefined,
  afterRestart:p => startAndPause(p),
  async inspect(p, old, receipt, settled) {
    const {day, at, reviewWake, pendingReviews} = receipt, files = reviewPaths(p, day);
    const store = await lifeStore(p), saved = store.read();
    assert.deepEqual(saved.reviewWake, settled ? undefined : reviewWake, 'REVIEW_WAKE_CHANGED');
    const pendingDate = (saved.pendingReviews ?? []).filter(item => item.day === day);
    assert.deepEqual(pendingDate, settled ? [] : pendingReviews.filter(item => item.day === day), 'REVIEW_PENDING_DATE_CHANGED');
    const inputs = await matchingInputs(p, m => m.source.kind === 'dsh-world-life' && m.source.reviewDay === day);
    assert.deepEqual(inputs, [{sessionId:old.id, messageId:reviewWake.messageId}], 'REVIEW_ADMISSION_LOST_OR_REPLAYED');
    assert.equal(wakesAt(store, at, 'review').length, 1, 'REVIEW_WAKE_COUNT_WRONG');
    assert.equal(readFileSync(files.snapshot,'utf8'), originalSelf, 'SELF_SNAPSHOT_OVERWRITTEN');
    assert.equal(readFileSync(files.self,'utf8'), laterSelf, 'CURRENT_SELF_CHANGED');
    assert.equal(readFileSync(files.diary,'utf8'), diaryText, 'DIARY_BYTES_CHANGED');
    const {reviewDiaryStatus} = await p.fromPackage('living/plan/review-completion.js');
    const {companionWritingScope} = await p.fromPackage('core/companion-foundation.js');
    const scope = companionWritingScope(p.ctx, p.host);
    assert.ok(scope, 'REVIEW_WRITING_SCOPE_UNAVAILABLE');
    assert.equal(reviewDiaryStatus(p.host, scope, day, old.session, reviewWake.messageId), 'written', 'NATIVE_DIARY_WRITE_MISSING');
    return {day, messageId:reviewWake.messageId, admissions:inputs.length, wake:wakesAt(store, at, 'review')[0],
      pendingDates:pendingDate.length, snapshotPreserved:true};
  },
};
