import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

// Both runs start from the same synthetic state. Never normalize paths, IDs,
// timestamps, whitespace or JSON ordering in the captured POST bytes.
export function comparePosts(reference, candidate) {
  function aligned(posts) {
    assert.ok(posts.length, 'empty capture');
    const map = new Map();
    for (const {step, attempt, session, request, httpAttempt, raw} of posts) {
      const key = JSON.stringify([step, attempt, session, request, httpAttempt]);
      assert.ok(!map.has(key) && typeof raw === 'string', 'invalid capture at ' + key);
      map.set(key, Buffer.from(raw, 'base64'));
    }
    return map;
  }
  const left = aligned(reference), right = aligned(candidate);
  assert.deepEqual([...right.keys()], [...left.keys()], 'logical request sequence');
  for (const [key, bytes] of left) {
    const actual = right.get(key);
    if (!bytes.equals(actual)) {
      let i = 0;
      while (i < Math.min(bytes.length, actual.length) && bytes[i] === actual[i]) i++;
      throw Error('POST differs at ' + key + ', byte ' + i);
    }
  }
  return left.size;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {experiment} = await import('../run-sequence.mjs');
  await experiment(async runner => {
    for (const off of [undefined, '']) {
      const reference = await runner.run({reference: true, off});
      const candidate = await runner.run({off});
      for (const run of [reference,candidate]) assert.ok(run.valid,JSON.stringify(run.errors));
      console.log('相同 POST', off === undefined ? '未设置' : '空值', comparePosts(reference.posts, candidate.posts));
    }
  }, {reference: true});
}
