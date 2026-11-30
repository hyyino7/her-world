import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createUserMessage} from '@deepseek-ai/dsh-llm';
import {CoreNative, type NativeScope} from '../../src/core/native/conversation.js';
import type {CoreRuntime} from '../../src/core/runtime.js';
import {CoreStore} from '../../src/core/storage.js';

test('attention issues once on accepted companion input and keeps only recent turn tokens', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'companion-attention-'));
  const store = new CoreStore(directory);
  t.after(() => { store.close(); rmSync(directory, {recursive: true, force: true}); });
  const scope: NativeScope = {workspaceId: 'workspace', path: directory, storageId: 'fixture', guest: false};
  let binding = {...scope, bootId: 'boot', generation: 1};
  const native = new CoreNative({store, config: {ownerActorId: 'owner'}, files: {homeScope: () => binding}} as unknown as CoreRuntime);
  assert.deepEqual(Object.keys(native.attention).sort(),
    ['current','issueSequence','latestOwnerEffect','markOwnerEffect','observe','stale','token']);
  native.resolveNativeScope = id => ({...scope, guest: id === 'guest'});
  const input = createUserMessage({source: {kind: 'user'}, content: [{type: 'text', text: '你好'}]});

  native.observeInputs('ordinary', 1, [input]);
  native.observeInputs('guest', 1, [input], undefined, true);
  native.observeInputs('face', 1, [], undefined, true);
  assert.equal(native.attention.current('ordinary'), undefined);
  assert.equal(native.attention.current('guest'), undefined);
  assert.equal(native.attention.current('face'), undefined);
  native.observeInputs('face', 1, [input], undefined, true);
  const first = native.attention.current('face')!;
  assert.equal(first.admittedSeq, 1);
  native.observeInputs('face', 1, [input], undefined, true);
  assert.equal(native.attention.current('face'), first);
  await native.finishTurn('face', 1, {state:'failed', reason:'rejected', hostTurnIds:[], text:''});
  assert.equal(native.attention.current('face'), undefined);
  assert.equal(native.attention.token('face', 1), first);

  native.observeInputs('face', 8, [input], undefined, true);
  const second = native.attention.current('face')!;
  assert.equal(second.admittedSeq, 2);
  assert.equal(native.attention.token('face', 1), first);
  assert.equal(native.attention.markOwnerEffect(binding), 3);
  assert.equal(native.attention.latestOwnerEffect(binding), 3);
  assert.equal(native.attention.stale(second), true);
  native.attention.observe(second);
  assert.equal(native.attention.stale(second), false);

  native.observeInputs('face', 15, [input], undefined, true);
  assert.equal(native.attention.token('face', 1), undefined);
  assert.equal(native.attention.token('face', 8), second);
  const active = native.attention.current('face')!;
  binding = {...binding, generation: 3};
  assert.equal(native.attention.stale(second), true);
  assert.equal(native.attention.token('face', 8), undefined);
  assert.equal(native.captureEmotionFooter('face', 15), undefined);
  assert.equal(native.attention.current('face'), active);
  native.attention.observe(active);
  assert.equal(native.attention.stale(active), true);
  await native.finishTurn('face', 15, {state:'failed', reason:'rejected', hostTurnIds:[], text:''});
  assert.equal(native.attention.current('face'), undefined);
  assert.equal(native.attention.token('face', 15), undefined);
  assert.equal(native.attention.markOwnerEffect(binding), 5);
});
