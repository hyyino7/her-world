// Each scenario owns its seed before downgrade and its observations after each
// restart. A missing implementation stays pending, including on a preset build.
export const scenarios = [
  {id:'alarm-not-due'}, {id:'delivered-unsettled'}, {id:'diary-before-completion'}, {id:'qq-checkpoint'},
];
export async function runScenarios(stage, context, check, pending) {
  for (const scenario of scenarios) {
    const key = scenario.id + '.' + stage;
    if (!context.state.newSessions?.length) pending(key, 'CANDIDATE_PRESETS_ABSENT');
    else if (!scenario[stage]) pending(key, 'SCENARIO_NOT_IMPLEMENTED');
    else await check(key, async () => {
      const receipts = context.state.scenarios ??= {};
      if (stage !== 'seed' && !Object.hasOwn(receipts, scenario.id)) throw Error('scenario-seed-missing');
      const evidence = await scenario[stage](context, receipts[scenario.id]);
      if (evidence == null) throw Error('scenario-evidence-missing');
      if (stage === 'seed') receipts[scenario.id] = evidence;
      return evidence;
    });
  }
}
