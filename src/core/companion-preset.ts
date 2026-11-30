import type {Context} from '@deepseek-ai/cordis';
import type {Agent} from '@deepseek-ai/dsh-agent';
import {PERSONA_PREFIX_SECTION} from '@deepseek-ai/dsh-system-prompt';
import {companionPresets, type CompanionPresetId} from './companion-presets.js';
import type {} from './plugin.js';

const VOICE_INSTRUCTION = '请用中文、以第一人称思考和写记忆：「我」就是你自己；提到主人时明确指主人，不用「他」「她」代称。';

export function installCompanionPreset(ctx: Context, id: CompanionPresetId) {
  // 根监听接收后代作用域的事件。这里仅挂属于这份组合的身份和启动检查。
  const admitted = (agent?: Agent) => {
    const core = ctx.get('petCore');
    return agent && core && core.workspace.currentPreset(agent.session) === id
      && ctx.get('petWorld')?.sessionStatus(agent.session)?.state === 'ready';
  };
  ctx.systemPrompt.section({name:'harness:identity',order:ctx.systemPrompt.getSectionOrder('HARNESS_IDENTITY'),text:''});
  ctx.inject(['petCore'], scope => {
    scope.systemPrompt.section({
      name:PERSONA_PREFIX_SECTION, order:scope.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'), interpolate:false,
      text:({agent}) => {
        if (!admitted(agent)) return '';
        const name = scope.petCore.workspace.runtime.identity().displayName;
        const identity = name ? `你是${name}，主人的伙伴。` : '你是主人的伙伴。';
        return identity + VOICE_INSTRUCTION;
      },
    });
  });
  ctx.on('agent/pre-step', async ({agent,step},next) => {
    if (admitted(agent)) return next();
    if (step > 1) return {kind:'reject'};

    const workspace = ctx.get('petCore')?.workspace;
    if (id === companionPresets.life.id && workspace?.currentPreset(agent.session) === id) {
      const bound = workspace.homeScope();
      const {cwd} = agent.session.header;
      if (bound && (!cwd || cwd === bound.path)) {
        const native = ctx as unknown as {get(name:'workspaceRegistry'): Parameters<NonNullable<typeof workspace>['sessionStatus']>[1]};
        const target = native.get('workspaceRegistry')?.get(bound.workspaceId);
        if (target?.path === bound.path && target.sessionIds.includes(agent.id)
          && workspace.readCompanionHome(bound)?.sessionId !== agent.id) {
          throw Error('「生活」只有一个，由她的家、Life、QQ 和微信共用，不能手动新开。日常聊天请新开「当面」，或者去 Room、桌宠找我。');
        }
      }
    }
    throw Error('这是伙伴预设，请在伙伴工作区使用，或切回标准预设');
  },{prepend:true});
}
