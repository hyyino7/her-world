// 原生预设 ID 同时决定请求组合和可恢复的会话身份。
export const companionPresets = {
    face: { id: 'chatpet-companion-face', name: '当面', purpose: '原生对话、房间和桌宠' },
    life: { id: 'chatpet-companion-life', name: '生活', purpose: '当前 home' },
};
export const companionPresetIds = Object.values(companionPresets).map(row => row.id);
const PRESET_SELECTION = 'agent-preset/selected';
// 冷日志还没有 Session 投影，最后一次原生选择覆盖创建头。
export function recordedPreset(header, events) {
    const last = [...events].reverse().find(event => event.type === PRESET_SELECTION);
    const selected = last ? last.data?.agentPreset : header.agentPreset;
    return typeof selected === 'string' ? selected : null;
}
const requiredModules = ['her-world/00-Core', '@deepseek-ai/dsh-time-context', '@deepseek-ai/dsh-tool-fs',
    '@deepseek-ai/dsh-compaction-basic', '@deepseek-ai/dsh-command-compact', '@deepseek-ai/dsh-compaction-tool-result-pruner'];
// rc.5 可以停用单个子项，同时仍将整个预设报告为可用。
export function checkCompanionComposition(ctx, agent, preset) {
    const registry = ctx.get('agentPresets');
    if (registry?.inspectCompositions) {
        const row = registry.inspectCompositions(agent.ctx).find(row => row.id === preset);
        const active = new Set(row?.modules.map(module => module.moduleName));
        const missing = requiredModules.find(name => !active.has(name));
        if (missing)
            throw Error('伙伴预设缺少子项 ' + missing);
    }
    if (registry?.serviceFor && !registry.serviceFor(agent, 'compaction'))
        throw Error('伙伴预设缺少压缩服务');
}
//# sourceMappingURL=companion-presets.js.map