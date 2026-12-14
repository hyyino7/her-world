import { createRequire } from 'node:module';
import { registerConditionalTool } from './conditional-tool.js';
const { photoTools } = createRequire(import.meta.url)('../world/life/photoTools.js');
export const upstreamAlbumToolNames = photoTools({}).map(tool => tool.name);
/** Use the upstream tools against the admitted message and the same bound album in ordinary chats. */
export function registerAlbumTools(ctx, host, currentAlbum) {
    const catalog = photoTools({});
    for (const [index, definition] of catalog.entries()) {
        const name = 'pet_' + definition.name;
        registerConditionalTool(ctx, { ...definition, name, description: definition.description?.replaceAll('list_photos', 'pet_list_photos'),
            execute: async (args, exec) => {
                const agent = exec.agent, album = agent && currentAlbum(agent);
                if (!agent || !album || !host.native.manages(agent.id))
                    throw Error('相册需要当前工作区的原生对话');
                exec.signal.throwIfAborted();
                const scoped = photoTools({ agent, store: () => album, attachments: () => ctx.get('attachments'),
                    inside: () => currentAlbum(agent) === album && host.native.manages(agent.id) });
                return scoped[index].execute(args, exec);
            },
        }, ({ agent }) => Boolean(agent && currentAlbum(agent)));
        ctx.effect(() => host.native.toolTable.register({ name, sources: ['owner'] }).revoke);
    }
}
//# sourceMappingURL=album-tools.js.map