/** Register a tool that an Agent sees only while `when` holds, re-evaluated at every lookup.
 * Views without an Agent (catalogs, restriction names) always list it. */
export function registerConditionalTool(ctx, tool, when) {
    const visible = (scope) => !scope || !('session' in scope) || when({ agent: scope });
    return ctx.tools.include({
        get: (name, scope) => name === tool.name && visible(scope) ? tool : undefined,
        getAll: scope => visible(scope) ? [tool] : [],
    });
}
//# sourceMappingURL=conditional-tool.js.map