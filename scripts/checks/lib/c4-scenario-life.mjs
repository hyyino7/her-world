import assert from 'node:assert/strict';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {until} from '../../measure/lib/confinement.mjs';
import {FixtureUnavailable} from './c4-fixture.mjs';
import {matchingInputs} from './c4-sessions.mjs';

async function lifeStore(p) {
  const takenOver = 'dist/src/world/life/lifeStore.js';
  const {createLifeStore} = await p.fromInstalled(existsSync(join(p.profile, 'node_modules/her-world', takenOver))
    ? takenOver : 'vendor/dsh-world/lib/life/lifeStore.js');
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
    if (typeof old.steer !== 'function')
      throw new FixtureUnavailable('FIXTURE_NATIVE_STEER_UNAVAILABLE');
    const store = await lifeStore(p);
    const job = planAlarm('SYNTHETIC_C4_DELIVERED', -500);
    // Resume a due alarm from just before its first steer. Life retains the
    // legacy home, finds no native admission and retries the original job.
    store.update(state => {
      delete state.greeting;
      delete state.alarm;
      state.delivering = {sessionId:old.id, messageId:randomUUID(), sentAt:job.at,
        scheduledAt:job.at, source:'plan', what:'闹钟', job:{alarm:job},
        planRevision:state.planRevision ?? 0, decisionRevision:state.planDecisionRevision ?? 0};
    });
    let pending, captureError;
    // Life has persisted expect() before steer emits this event. Hold that
    // receipt aside so only the native side of the delivery becomes durable.
    const stop = p.ctx.on('agent/inbox/inserted', ({agent, message}) => {
      if (!hasNote(message, job.note) || pending || captureError) return;
      try {
        assert.equal(agent.id, old.id, 'LIFE_ORIGINAL_STEER_WRONG_HOME');
        store.update(state => {
          assert.equal(state.delivering?.messageId, message.id, 'LIFE_INBOX_RECEIPT_MISMATCH');
          pending = state.delivering;
          delete state.delivering;
          state.alarm = planAlarm('SYNTHETIC_C4_NEXT_ALARM', 7 * dayMs);
        });
      } catch (error) { captureError = error; } // DSH contains inbox listener errors.
    }, {global:true});
    try {
      await startAndPause(p, async () => {
        if (!pending && !captureError) await p.ctx.petLife.runtime?.deliver?.();
        await until(() => pending || captureError, 'LIFE_ORIGINAL_STEER_TIMEOUT', 100_000);
        if (captureError) throw captureError;
      });
    } finally { stop(); }
    assert.deepEqual(pending.job.alarm, job, 'LIFE_ORIGINAL_ALARM_CHANGED');
    assert.equal(pending.scheduledAt, job.at, 'LIFE_ORIGINAL_DEADLINE_CHANGED');
    assert.equal(pending.source, job.source, 'LIFE_ORIGINAL_SOURCE_CHANGED');
    assert.equal(pending.sessionId, old.id, 'LIFE_RECEIPT_WRONG_HOME');
    const inputs = await matchingInputs(p, m => hasNote(m, job.note));
    assert.deepEqual(inputs, [{sessionId:old.id, messageId:pending.messageId}], 'LIFE_ORIGINAL_ADMISSION_MISSING');
    assert.equal(wakesAt(store, job.at, 'plan').length, 0, 'LIFE_ORIGINAL_ALREADY_SETTLED');
    store.update(state => {
      assert.equal(state.delivering, undefined, 'LIFE_DELIVERY_RECEIPT_REPLACED');
      state.delivering = pending;
    });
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

async function saveReviewSelf(p, file, text, requestId) {
  const records = p.host.records.forWorkspace?.(p.workspace.id);
  if (!records) return writeFileSync(file,text);
  assert.ok(await records.awaitWriteReady(), 'RECORDS_NOT_READY');
  const key = {record:'self',key:'self'};
  const expected = (await records.read(key))?.version ?? '0';
  const receipt = await records.write({...key,expected,requestId,bytes:Buffer.from(text),source:'console'});
  assert.equal(receipt.status,'written');
  assert.equal(receipt.exported,true);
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
  await saveReviewSelf(p, files.self, originalSelf, 'c4-self-before-review');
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
      const recordTool = typeof p.host.records.forWorkspace === 'function';
      return recordTool
        ? {id:'c4-diary-write', name:'pet_diary_write', input:{day,text:diaryText}}
        : {id:'c4-diary-write', name:'write', input:{file_path:files.diary, content:diaryText}};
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
  await saveReviewSelf(p, files.self, laterSelf, 'c4-self-after-review');
  // Restore only the two fields actually sampled before the native write. All
  // tool events, diary bytes, snapshot and delivery journal stay as produced.
  store.update(state => Object.assign(state, checkpoint));
  return {day, at, recordTool:typeof p.host.records.forWorkspace === 'function', ...checkpoint};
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
    const records = p.host.records.forWorkspace?.(p.workspace.id);
    if (records) {
      assert.ok(await records.awaitWriteReady(), 'RECORDS_NOT_READY');
      assert.equal(reviewDiaryStatus(records,p.host.workspace.storageId(),day,old.session,reviewWake.messageId),
        'written','NATIVE_DIARY_WRITE_MISSING');
    } else assert.equal(reviewDiaryStatus(p.host, scope, day, old.session, reviewWake.messageId),
      receipt.recordTool ? 'existing' : 'written', 'NATIVE_DIARY_WRITE_MISSING');
    return {day, messageId:reviewWake.messageId, admissions:inputs.length, wake:wakesAt(store, at, 'review')[0],
      pendingDates:pendingDate.length, snapshotPreserved:true};
  },
};
