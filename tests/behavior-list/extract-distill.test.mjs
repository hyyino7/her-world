import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {createUserMessage} from '@deepseek-ai/dsh-llm';
import {formatLocalTime} from '#dsh-world/timeContext';
import {digest} from '../../dist/src/core/storage.js';
import {fixture, signal, until} from './fixture.mjs';
import {nextReview, prepareMemory} from './policy-evidence.mjs';

const owner = 'owner-b';
const input = (text, source = {kind:'user'}) => createUserMessage({source, content:[{type:'text', text}]});
const setup = (t, options = {}) => fixture(t, {memory:true, policy:true, economy:false, life:false, ...options});
const bank = f => f.service('petMemory').connection;
const begin = (f, text) => f.begin(owner, input(text));
const write = (f, active, args) => f.tool(active, 'pet_memory_remember', args);
const browse = (f, active, args = {}) => f.tool(active, 'pet_memory_browse', args);
const read = (f, active, memoryId) => f.tool(active, 'pet_memory_read', {memory_id:memoryId});
const detail = (f, memoryId) => bank(f).call('read', {memory_id:memoryId});
const shortRef = id => digest(id).slice(7, 15);
const quoteFor = (page, text) => {
  const line = page.split('\n').find(line => line.endsWith('：' + text));
  assert.ok(line, '翻看返回指定的合成原话');
  return {text, ref:line.match(/^#([0-9a-f]+)/)?.[1]};
};
const forget = async (f, active, memoryId, version) => {
  assert.equal((await f.tool(active, 'pet_memory_forget', {memory_id:memoryId, expected_version:version})).state, 'settled');
};
async function rawProjection(f, text) {
  const {records} = await bank(f).call('recall', {query:text, limit:40, include_recent:true});
  const record = records.find(row => row.conversation?.some(item => item.role === 'user' && item.text === text));
  assert.ok(record, 'Bank 保有原话投影');
  return record.memory;
}
const tvImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jD1sAAAAASUVORK5CYII=';
async function roomTurn(f, endpoint, data, reply) {
  const pending = f.service('petRoom').request('world', endpoint, data, endpoint + '-extract', signal());
  let agent;
  await Promise.race([pending, until(() => {
    agent = f.agents().find(row => row.id.startsWith('chatpet-room-') && row.inbox.nextTurn.length);
    return agent;
  }, 'Room 投递合成输入')]);
  assert.ok(agent);
  const message = agent.inbox.nextTurn[0];
  await f.end(await f.begin(agent.id, message), 'completed', reply);
  await pending;
  return `native-input:${digest([agent.id, message.id])}`;
}

test('EX-1 主人转述、人物卡和精读原话归属', async t => {
  const f = await setup(t, {life:true, intervals:true, now:'2026-11-15T22:59:30'});
  await f.enable();
  const quote = '妈妈说她下周去旅游。';
  await f.end(await begin(f, quote), 'completed', '我听见了。');
  const {home, message} = await nextReview(f,t);
  const review = await f.begin(home.id, message);
  assert.ok(f.schemas(review).includes('pet_memory_browse'));
  const evidence = quoteFor(await browse(f, review, {day:message.source.reviewDay}), quote);
  const fact = await write(f, review, {kind:'事实', content:'我记下妈妈下周去旅游。', subject:'妈妈', mode:'转述', evidence_quotes:[evidence]});
  await write(f, review, {kind:'人物', content:'我和主人聊到的家人', subject:'妈妈', evidence_quotes:[evidence]});
  assert.match(await f.tool(review,'pet_memory_people',{name:'妈妈'}), /妈妈｜目录：我和主人聊到的家人｜id=.* version=1/);
  const result = await read(f, review, fact.memoryId);
  assert.match(result.原话引文[0], /主人：「妈妈说她下周去旅游。」/);
  assert.deepEqual(result.conversation, []);
  assert.equal(result.memory.metadata.pet_subject, '妈妈');
  await f.end(review);
});

test('EX-2 本人说和转述的主体写错时整条拒绝', async t => {
  const f = await setup(t);
  const quote = '妈妈说她下周去旅游。', active = await begin(f,quote);
  const args = {kind:'事实', content:'我记下这条未通过的记录。', evidence_quotes:[quote]};
  assert.equal(await write(f,active,{...args,subject:'妈妈',mode:'本人说'}),
    '第 1 条引文是主人说的，你写的是「妈妈本人说」，对不上。是转述的话请写「转述」和被转述的人。');
  assert.equal(await write(f,active,{...args,subject:'主人',mode:'转述'}),
    '第 1 条引文是主人自己说的，「转述」要写被转述的那个人。');
  assert.ok(!(await bank(f).call('recall',{query:'未通过的记录'})).records.some(row => row.memory.content === args.content));
  await f.end(active);
});

test('EX-3 我的复述只能作为我自己的推断', async t => {
  const f = await setup(t);
  const text = '妈妈说要去旅游呢。';
  await f.end(await begin(f,'主人提到了妈妈。'), 'completed', text);
  const turn = await begin(f,'她后来会去哪呢？');
  const evidence = quoteFor(await browse(f,turn,{speaker:'我'}),text);
  const args = {kind:'事实',subject:'妈妈',content:'我猜妈妈要去旅行。',evidence_quotes:[evidence]};
  assert.equal(await write(f,turn,{...args,mode:'本人说'}), '第 1 条引文是我自己说的，不能作为别人说过的证据；可以记成「我推断」。');
  const saved = await write(f,turn,{...args,mode:'我推断'});
  assert.equal((await detail(f,saved.memoryId)).memory.metadata.pet_mode, '我推断');
  await f.end(turn);
});

test('EX-4 错引文、撤回、电视和生活信封都不能当证据', async t => {
  const f = await setup(t, {room:true,life:true});
  await f.enable();
  const text = '这句合成原话随后撤回。', turn = await begin(f,text);
  const evidence = quoteFor(await browse(f,turn),text);
  const args = {kind:'事实',subject:'主人',content:'我想记下这段原话。'};
  assert.match(await write(f,turn,{...args,evidence_quotes:[{...evidence,text:'不在原话里'}]}), /在原话里找不到/);
  const original = await rawProjection(f,text);
  await forget(f,turn,original.id,original.version);
  assert.match(await write(f,turn,{...args,evidence_quotes:[evidence]}), /原话已经撤回或不能用作记忆依据/);
  await f.end(turn);
  const tv = await roomTurn(f,'roomTelevision',{image:tvImage},'合成电视回复。');
  const candidate = await begin(f,'核对一段看电视时的材料。');
  assert.match(await write(f,candidate,{...args,evidence_quotes:[{ref:shortRef(tv),text:'【电视画面】'}]}), /不能用作记忆依据/);
  await f.end(candidate);
  const {fact} = await f.body.act('world','water','ex-envelope');
  await f.restart(() => {
    const file = join(f.repo,'.chatpet/data/life/life.json');
    const state = JSON.parse(readFileSync(file,'utf8'));
    state.factBatch = {at:new Date(Date.now()-1000).toISOString(),messageId:'ex-envelope-delivery',
      refs:[{domain:fact.domain,id:fact.id}]};
    delete state.greeting;
    writeFileSync(file,JSON.stringify(state));
  });
  await f.enable();
  const home = await f.home();
  await until(()=>f.life.runtime,'记录就绪后 Life 启动',1200);
  await f.life.runtime.deliver();
  const delivered = () => f.sent.find(row => row.source.facts?.some(source => source.id===fact.id));
  await until(delivered,'Life 投递合成照料事实',1200);
  const envelope = delivered().content.map(part => part.text).join('\n');
  assert.ok(envelope);
  const life = await f.begin(home.id,delivered());
  assert.match(await write(f,life,{...args,evidence_quotes:[envelope]}), /不能用作记忆依据/);
  await f.end(life,'completed','这是生活信封引出的合成回复。');
  const review = await begin(f, '翻看今天。');
  const page = await browse(f,review);
  assert.doesNotMatch(page,/合成电视回复|生活信封引出的合成回复/);
  assert.ok(!page.includes(envelope));
  await f.end(review);
});

async function linkedRecords(f) {
  const a = 'A 原话里有蓝花。', b = 'B 原话里有纸船。';
  await f.end(await begin(f,a), 'completed', '我看到蓝花。');
  const turn = await begin(f,b), page = await browse(f,turn,{speaker:'主人'});
  const qa = quoteFor(page,a), qb = quoteFor(page,b);
  const remember = (kind, content, subject, evidence_quotes) => write(f,turn,{kind,content,...(subject && {subject}),evidence_quotes});
  const rawA = await rawProjection(f,a);
  const episode = await remember('情节','我先看到蓝花，后来看到纸船。',undefined,[qa,qb]);
  const factA = await remember('事实','我记得蓝花。','主人',[qa]);
  const factB = await remember('事实','我记得纸船。','主人',[qb]);
  const person = await remember('人物','我记录和主人谈过的纸船','小鱼',[qb]);
  await f.end(turn);
  await f.restart();
  await prepareMemory(f,owner);
  return {a,b,rawA,episode,factA,factB,person};
}

test('EX-5 重启后撤回 A 原话，只失效依赖 A 的条目', async t => {
  const f = await setup(t);
  const {a,b,rawA,episode,factA,factB,person} = await linkedRecords(f);
  const turn = await begin(f,'请撤回 A 的原话投影。');
  await forget(f,turn,rawA.id,rawA.version);
  for (const row of [episode,factA]) await assert.rejects(detail(f,row.memoryId), {status:409});
  for (const row of [factB,person]) assert.equal((await detail(f,row.memoryId)).memory.id,row.memoryId);
  const page = await browse(f,turn);
  assert.ok(!page.includes(a) && page.includes(b));
  await f.end(turn);
});

test('EX-6 撤回独立条目时人物卡和原话继续有效', async t => {
  const f = await setup(t);
  const {b,factB,person} = await linkedRecords(f);
  const turn = await begin(f,'只撤回纸船事实。');
  const day=formatLocalTime(new Date(),f.host.records.timeZone).slice(0,10);
  assert.match(await f.tool(turn,'pet_self_write',{expected_version:'0',text:'这是独立的自述。'}),/已保存/);
  assert.match(await f.tool(turn,'pet_diary_write',{day,text:'这是独立的日记。'}),/已保存/);
  const paths=['self.md','diary/'+day+'.md'].map(name=>join(f.repo,'.chatpet',name));
  const exports=paths.map(path=>readFileSync(path));
  await forget(f,turn,factB.memoryId,factB.revision);
  assert.deepEqual(paths.map(path=>readFileSync(path)),exports);
  await assert.rejects(detail(f,factB.memoryId), {status:409});
  assert.equal((await detail(f,person.memoryId)).memory.id,person.memoryId);
  assert.ok(quoteFor(await browse(f,turn),b).ref);
  await f.end(turn);
});

test('EX-13 主人纠正推断时保留原话和同句人物卡，纠正后的事实只由主人改', async t => {
  const f = await setup(t);
  const original = '主人提到了同事小周。', replacement = '小周是我的邻居。';
  const first = await begin(f,original);
  const fact = await write(f,first,{kind:'事实',subject:'小周',mode:'我推断',
    content:'我推断小周和主人一起工作。',evidence_quotes:[original]});
  const card = await write(f,first,{kind:'人物',subject:'小周',
    content:'我和主人聊到的小周',evidence_quotes:[original]});
  await f.end(first);
  const second = await begin(f,replacement);
  const corrected = await f.tool(second,'pet_memory_correct',{memory_id:fact.memoryId,expected_version:fact.revision,
    content:'我记得主人说小周是邻居。',evidence_quotes:[replacement]});
  assert.equal(corrected.revision,2);
  assert.ok(quoteFor(await browse(f,second),original).ref);
  assert.equal((await detail(f,card.memoryId)).evidence_quotes[0].text,original);
  const {memory,evidence_quotes} = await detail(f,corrected.memoryId);
  assert.equal(evidence_quotes[0].text,replacement);
  assert.deepEqual([memory.metadata.pet_subject,memory.metadata.pet_mode],['主人','本人说']);
  assert.equal(await write(f,second,{kind:'事实',subject:'小周',mode:'我推断',
    memory_id:corrected.memoryId,expected_version:corrected.revision,
    content:'我还是推断小周和主人一起工作。',evidence_quotes:[replacement]}),
    '这条不是我写的人物卡、约定、情节或我自己的推断，我不能改；主人说过的事只有主人能改。');
  await f.end(second);
});

test('EX-7 约定改期和取消各有证据，旧版本被拒且重放幂等', async t => {
  const f = await setup(t);
  const first = await begin(f,'我们约周五见。');
  const save = (turn, content, status, text, when, old) => write(f,turn,{kind:'约定',subject:'主人',content,
    status,when,evidence_quotes:[text],...(old && {memory_id:old.memoryId,expected_version:old.revision})});
  const a = await save(first,'我和主人周五见。','约定中','我们约周五见。','2026-11-20T12:00:00+07:00');
  assert.equal((await detail(f,a.memoryId)).evidence_quotes[0].text,'我们约周五见。');
  await f.end(first);
  const second = await begin(f,'改约到周六。');
  const b = await save(second,'我和主人改约到周六。','已改期','改约到周六。','2026-11-21T12:00:00+07:00',a);
  assert.equal((await detail(f,b.memoryId)).evidence_quotes[0].text,'改约到周六。');
  assert.match(await save(second,'我尝试用旧版本。','已改期','改约到周六。',null,a), /请先读最新版本/);
  await f.end(second);
  const third = await begin(f,'取消周六的约定。');
  const tool = f.host.native.tools(owner).find(row => row.name === 'pet_memory_remember');
  const args = {kind:'约定',subject:'主人',content:'我和主人取消约定。',status:'已取消',when:null,memory_id:b.memoryId,
    expected_version:b.revision,evidence_quotes:['取消周六的约定。']};
  const execution = {callId:'EX7-cancel',agent:third.agent,signal:signal()};
  const c = JSON.parse(await tool.execute(args,execution));
  assert.deepEqual(JSON.parse(await tool.execute(args,execution)),c);
  assert.deepEqual([a.revision,b.revision,c.revision],[1,2,3]);
  for (const old of [a,b]) await assert.rejects(detail(f,old.memoryId),{status:409});
  const current = await detail(f,c.memoryId);
  assert.equal(current.memory.metadata.pet_supersedes,b.memoryId);
  assert.equal(current.memory.metadata.pet_status,'已取消');
  assert.equal(current.evidence_quotes[0].text,'取消周六的约定。');
  await f.end(third);
});

test('EX-8 同键判重，她能更新自己的卡、情节和推断', async t => {
  const f = await setup(t);
  const sentence = '主人提到了同事小王。', turn = await begin(f,sentence);
  const args = {evidence_quotes:[sentence]};
  for (const record of [
    {kind:'人物',subject:'小王（主人同事）',content:'我和主人谈过的工作话题'},
    {kind:'情节',content:'我听主人提到同事。'},
    {kind:'事实',mode:'我推断',subject:'小王',content:'我推断小王和主人一起工作。'},
    {kind:'事实',subject:'主人',content:'我听见主人说过小王。'},
  ]) {
    const old = await write(f,turn,{...args,...record});
    const target = {memory_id:old.memoryId,expected_version:old.revision};
    if (record.kind === '人物') {
      assert.match(await write(f,turn,{...args,...record}),/已经有「小王（主人同事）」/);
      const other = await write(f,turn,{...args,...record,subject:'小王（邻居）'});
      assert.ok(other.memoryId);
      assert.match(await f.tool(turn,'pet_memory_people',{}),/有另一张同名的卡（小王（邻居））/);
      assert.equal(await write(f,turn,{...args,...record,...target,kind:'情节'}),
        '这条是我写的人物卡，不能改成情节；要记成别的种类，就另记一条。');
    }
    const edited = await write(f,turn,{...args,...target,content:record.content+' 我加了一句。'});
    if (record.subject === '主人') {
      assert.match(edited,/主人说过的事只有主人能改/);
      assert.equal(await write(f,turn,{...args,...record,...target,kind:'情节'}),
        '这条不是我写的人物卡、约定、情节或我自己的推断，我不能改；主人说过的事只有主人能改。');
    } else {
      assert.equal(edited.revision,2);
      const {memory} = await detail(f,edited.memoryId);
      const expectedKind = {'人物':'person','情节':'episode','事实':'fact'}[record.kind];
      assert.deepEqual(['pet_kind','pet_person_key','pet_mode','pet_subject'].map(key => memory.metadata[key]), [
        expectedKind, record.kind === '人物' ? record.subject : undefined,
        record.mode, record.kind === '事实' ? record.subject : undefined,
      ]);
    }
  }
  await f.end(turn);
});

test('EX-9 真合并 worker 只把派生观察留作证据', async t => {
  const f = await setup(t);
  const text = '这条逐字引文用于合成 worker 验证。', turn = await begin(f,text);
  const observations = [];
  for (const kind of ['情节','事实','人物','约定']) {
    const record = await write(f,turn,{kind,subject:kind==='人物'?'小乙':'主人',content:`我写了合成的${kind}。`,
      ...(kind==='约定' && {status:'约定中'}),evidence_quotes:[text]});
    observations.push((await detail(f,record.memoryId)).memory.source_ids[0]);
  }
  const db = new DatabaseSync(join(f.repo,'.chatpet/data/memory/data/memory.db'),{readOnly:true});
  try {
    const done = db.prepare("SELECT status FROM tasks WHERE task_type='memory.consolidation' AND json_extract(payload_json,'$.observation_id')=?");
    await until(() => observations.every(id => done.get(id)?.status==='done'),'后台合并已处理四条派生观察');
    const links = db.prepare('SELECT COUNT(*) AS total FROM memory_evidence WHERE observation_id=?');
    assert.deepEqual(observations.map(id=>links.get(id).total),[1,1,1,1]);
  } finally {db.close();}
  const recalled = await f.tool(turn,'pet_memory_recall',{query:'合成'});
  assert.doesNotMatch(recalled,/#\w+ 主人：「|我写了合成的情节。/);
  await f.end(turn);
});

test('EX-10 翻看按日期场合和说话人分页，情节独立可读', async t => {
  const f = await setup(t,{room:true});
  await roomTurn(f,'roomChat',{text:'Room 合成原话。'},'我在 Room 听见了。');
  const tail = '这几个字在截断线之后。';
  const text = '这是一条很长的合成原话。'.repeat(400)+tail, turn = await begin(f,text);
  const today = formatLocalTime(new Date(),Intl.DateTimeFormat().resolvedOptions().timeZone).slice(0,10);
  const room = await browse(f,turn,{day:today,occasion:'Room',speaker:'主人'});
  const evidence = quoteFor(room,'Room 合成原话。');
  assert.doesNotMatch(room,/我在 Room 听见了/);
  const pages = [];
  let cursor;
  do {
    const page = await browse(f,turn,{day:today,...(cursor && {cursor})});
    assert.ok(!pages.includes(page));
    pages.push(page);
    cursor = page.match(/cursor=([^）]+)/)?.[1];
  } while (cursor);
  assert.ok(pages.length >= 2);
  const longPage = pages.find(value=>value.includes('本行较长，已截断显示'));
  assert.ok(longPage && !longPage.includes(tail));
  const ref = longPage.match(/^#([0-9a-f]+)/)?.[1];
  const longFact = await write(f,turn,{content:'我引用了长原话的结尾。',evidence_quotes:[{ref,text:tail}]});
  assert.equal((await detail(f,longFact.memoryId)).evidence_quotes[0].text,tail);
  assert.match(await browse(f,turn,{day:'2026-11-01'}),/没找到不代表没发生过/);
  const episode = await write(f,turn,{kind:'情节',content:'我在 Room 聊了一会儿。',evidence_quotes:[evidence]});
  const fact = await write(f,turn,{kind:'事实',content:'我记得 Room 的话。',evidence_quotes:[evidence]});
  const episodes = await browse(f,turn,{what:'情节',day:today});
  assert.ok(episodes.includes(episode.memoryId) && !episodes.includes(fact.memoryId));
  await f.end(turn);
});

test('EX-11 回顾停了仍能找原话，记忆库故障说清写入失败', async t => {
  const f = await setup(t);
  const text = '没有回顾时也要留下这句合成原话。';
  await f.end(await begin(f,text));
  const turn = await begin(f,'现在翻看。');
  assert.ok(quoteFor(await browse(f,turn),text).ref);
  await f.end(turn);
  await f.restart(() => {f.config.memory.serviceEntry = join(f.root,'missing-bank.py');});
  const pending = await begin(f,'Bank 不可用期间的合成原话。');
  assert.equal(await write(f,pending,{content:'我想保存原话。',evidence_quotes:['Bank 不可用期间的合成原话。']}),
    '记忆库暂时不可用，这条没有记下，稍后再试。');
  assert.match(await browse(f,pending),/部分内容暂时无法校验，没有列出/);
  await f.end(pending);
});

test('EX-12 旧字符串调用和桌宠播放证据兼容', async t => {
  const f = await setup(t);
  const quote = '请记得以后再播放这个合成动作。', turn = await begin(f,quote);
  const old = await write(f,turn,{content:'我记下主人的话。',evidence_quotes:[quote]});
  assert.equal((await detail(f,old.memoryId)).memory.metadata.pet_kind,'fact');
  let associated;
  const registration = f.host.native.registerPlaybackEvidence((id,playback) => id===owner && playback==='ex-playback'
    ? {text:'合成桌宠动作转圈。',occurredAt:Date.now(),associated:id=>{associated=id;}} : undefined);
  try {
    const saved = await write(f,turn,{content:'我记得主人要转圈。',playback_id:'ex-playback',evidence_quotes:[quote]});
    assert.equal(associated,saved.memoryId);
    assert.equal((await detail(f,saved.memoryId)).dependencies.sources.length,2);
  } finally {registration.revoke();}
  await f.end(turn);
});
