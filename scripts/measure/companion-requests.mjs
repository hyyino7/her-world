import assert from 'node:assert/strict';
import {experiment} from './run-sequence.mjs';
import {comparePosts} from './lib/byte-compare.mjs';
import {companionPresets} from '../../dist/src/core/companion-presets.js';

const tools = ['read','write','edit','pet_diary_write','pet_self_write','pet_keep_photo','pet_list_photos','pet_forget_photo','pet_emotion_update',
  'pet_memory_browse','pet_memory_people','pet_memory_read','pet_memory_recall','pet_memory_remember','pet_memory_correct','pet_memory_forget',
  'room_state','room_garden','room_photo','room_action','pet_economy_state','life_plan_read','life_plan_keep',
  'life_plan_update','life_activity_control','life_read_segment','life_read_confirm'].sort();

export async function checkCompanionRequests(confine=false) {
  await experiment(async runner=>{
    for(const override of [false,true]){
      const before=await runner.run({reference:true,override});
      const after=await runner.run({override});
      const posts=id=>after.posts.filter(p=>p.step===id);
      // Compare the original ordinary request and the auxiliary compression call as exact HTTP bytes.
      const standardChecks = new Set(['outside','outside-compact']);
      comparePosts(before.posts.filter(p=>standardChecks.has(p.step)),after.posts.filter(p=>standardChecks.has(p.step)));
      const body=post=>JSON.parse(Buffer.from(post.raw,'base64'));
      function compactRequest(label,continuation) {
        const step=label+'-compact', calls=posts(step);
        assert.equal(calls.length,1,step);
        assert.equal(after.streams.find(s=>s.step===step && s.session===calls[0].session)?.purpose,'compaction');
        const request=body(calls[0]), last=request.messages.at(-1);
        assert.equal(last.role,'user');
        const tail=typeof last.content==='string' ? last.content : last.content.at(-1)?.text;
        assert.equal(typeof tail,'string');
        // The landed checkpoint has three separate text blocks.
        const continued=posts(continuation).filter(post=>post.session===calls[0].session);
        assert.equal(continued.length,1);
        assert.ok(body(continued[0]).messages.some(message=>message.role==='user' && Array.isArray(message.content)
          && message.content.some((part,i,all)=>part.text?.endsWith('<compacted-summary>')
            && all[i+1]?.text==='SYNTHETIC_我和主人约好明天抄潮汐表。' && all[i+2]?.text==='</compacted-summary>')));
        return {request,tail};
      }
      const standard=body(posts('outside')[0]);
      assert.match(compactRequest('outside','outside-continue').tail,/AI coding assistant/);
      const inside=body(posts('inside')[0]);
      assert.deepEqual(inside.tools,standard.tools);
      assert.deepEqual(inside.system,standard.system);
      // 标准预设在绑定目录会额外读到该目录的 AGENTS.md。其余请求块逐项比较。
      const localGuidance=part=>part.type==='text' && part.text.startsWith('<system-reminder>\nThe following workspace instructions') &&
        part.text.includes('Instructions from: AGENTS.md');
      const ordinary=inside.messages.map(message=>({...message,content:message.content.filter(part=>!localGuidance(part))}));
      const external=standard.messages.map(message=>({...message,content:message.content.map(part=>part.type==='text' ?
        {...part,text:part.text.replaceAll('/run/outside"','/run/workspace"')} : part)}));
      assert.deepEqual(ordinary,external);
      assert.match(JSON.stringify(inside),override?/SYNTHETIC_STANDARD_OVERRIDE/:/coding agent/);
      assert.ok(!JSON.stringify(inside).includes('SYNTHETIC_一起照料灯塔'));
      for(const {id} of Object.values(companionPresets)){
        const {request:compact,tail}=compactRequest(id,'running-'+id);
        assert.match(tail,/^现在请把上面的对话整理成一份接续记录/);
        assert.match(tail,/用中文、第一人称写/);
        assert.doesNotMatch(tail,/compaction engine|AI coding assistant|English engineering prose/i);
        const turn=posts(id);
        assert.equal(turn.length,2);
        const lastHistory=body(turn.at(-1));
        assert.deepEqual(compact.system,lastHistory.system);
        assert.deepEqual(compact.tools,lastHistory.tools);
        const running=posts('running-'+id).filter(post=>post.session===turn[0].session);
        assert.ok(running.length>0);
        const alarms=['plan_next','check_alarm','cancel_alarm'];
        const activeTools=id===companionPresets.face.id ? [...tools,...alarms] : [
          ...tools.filter(name=>!['pet_keep_photo','pet_list_photos','pet_forget_photo'].includes(name)),
          ...alarms,'reach_out','keep_photo','list_photos','forget_photo',
        ];
        for(const post of running) {
          const request=body(post);
          assert.doesNotMatch(JSON.stringify(request),/You are the root agent|coding agent|You are an AI agent powered by DeepSeek Harness/i);
          assert.match(JSON.stringify(request),/你是SYNTHETIC_伙伴，主人的伙伴。请用中文、以第一人称思考和写记忆：「我」就是你自己；提到主人时明确指主人，不用「他」「她」代称。/);
          assert.deepEqual(request.tools.map(tool=>tool.name).sort(),activeTools.sort());
        }
        for(const post of turn){
          const request=body(post),text=JSON.stringify(request);
          assert.doesNotMatch(text,/You are the root agent|coding agent|You are an AI agent powered by DeepSeek Harness/i);
          assert.match(text,/你是SYNTHETIC_伙伴，主人的伙伴。请用中文、以第一人称思考和写记忆：「我」就是你自己；提到主人时明确指主人，不用「他」「她」代称。/);
          assert.deepEqual(request.tools.map(t=>t.name).sort(),tools);
        }
      }
      console.log(override?'覆盖 standard':'出厂 standard','外部 POST 字节、伙伴身份、完整工具及 write 回执通过');
    }
  },{reference:true,tag:'4784427',confine,presetChecks:true});
}

if(import.meta.main) {
  assert.ok(process.argv.slice(2).every(arg=>arg==='--confined'));
  await checkCompanionRequests(process.argv.includes('--confined'));
}
