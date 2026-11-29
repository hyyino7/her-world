import type {Context} from '@deepseek-ai/cordis';
import type {Agent} from '@deepseek-ai/dsh-agent';

import {CompanionCompactionEngine} from './companion-compaction.js';

// 原生预设 ID 同时决定请求组合和可恢复的会话身份。
export const companionPresets = {
  face: {id: 'chatpet-companion-face', name: '当面', purpose: '原生对话、房间和桌宠'},
  life: {id: 'chatpet-companion-life', name: '生活', purpose: '当前 home'},
} as const;

export const companionPresetIds = Object.values(companionPresets).map(row => row.id);
export type CompanionPresetId = typeof companionPresetIds[number];

const PRESET_SELECTION = 'agent-preset/selected';

// 冷日志还没有 Session 投影，最后一次原生选择覆盖创建头。
export function recordedPreset(header: {agentPreset?: unknown}, events: readonly {type: unknown; data?: unknown}[]) {
  const last = [...events].reverse().find(event => event.type === PRESET_SELECTION);
  const selected = last ? (last.data as {agentPreset?: unknown})?.agentPreset : header.agentPreset;
  return typeof selected === 'string' ? selected : null;
}

const requiredModules = ['@deepseek-ai/dsh-time-context', '@deepseek-ai/dsh-tool-fs',
  '@deepseek-ai/dsh-command-compact', '@deepseek-ai/dsh-compaction-tool-result-pruner'];

// rc.5 可以停用单个子项，同时仍将整个预设报告为可用。
export function checkCompanionComposition(ctx: Context, agent: Agent, preset: CompanionPresetId) {
  type Registry = {
    inspectCompositions?(scope: Context): {id:string; modules:{moduleName:string}[]}[];
    serviceFor?(agent: Agent, name: string): unknown;
  };
  const registry = (ctx as unknown as {get(name:string): Registry|undefined}).get('agentPresets');
  if (registry?.serviceFor) {
    const engine = registry.serviceFor(agent, 'compaction');
    if (!engine) throw Error('伙伴预设缺少压缩引擎');
    if (!(engine instanceof CompanionCompactionEngine)) throw Error('伙伴预设压缩引擎挂错');
  }
  if (registry?.inspectCompositions) {
    const row = registry.inspectCompositions(agent.ctx).find(row=>row.id===preset);
    const names = row?.modules.map(module => module.moduleName) ?? [];
    // rc.5 reports active module names. The verified engine accounts for one Core row.
    if (names.filter(name => name === 'her-world/00-Core').length < 2) throw Error('伙伴预设缺少身份子项');
    const active = new Set(names);
    const missing = requiredModules.find(name=>!active.has(name));
    if (missing) throw Error('伙伴预设缺少子项 '+missing);
  }
}
