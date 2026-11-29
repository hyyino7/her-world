import test from 'node:test';
import {checkCompanionRequests} from '../../scripts/measure/companion-requests.mjs';

test('C2 rc.5 两份 profile 的最终请求、原生写入和空白会话冷恢复',async ()=>{
  await checkCompanionRequests();
});
