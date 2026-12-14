import type {Context} from '@deepseek-ai/cordis';
import type {Agent} from '@deepseek-ai/dsh-agent';
import type {ToolDefinition} from '@deepseek-ai/dsh-tools';

/** Register a tool that an Agent sees only while `when` holds, re-evaluated at every lookup.
 * Views without an Agent (catalogs, restriction names) always list it. */
export function registerConditionalTool(ctx:Context,tool:ToolDefinition,when:(context:{agent?:Agent})=>boolean):()=>void {
  const visible=(scope?:object)=>!scope || !('session' in scope) || when({agent:scope as Agent});
  return ctx.tools.include({
    get:(name,scope)=>name===tool.name && visible(scope) ? tool : undefined,
    getAll:scope=>visible(scope) ? [tool] : [],
  });
}
