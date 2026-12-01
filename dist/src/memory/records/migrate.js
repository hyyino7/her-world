const startedProfiles = Symbol.for('her-world.records.process-start');
/** A process marker catches later Her World reloads. AppReady also catches the
 * first load of this code when the running release has no marker yet. */
export function coldRecordStart(ctx, profile) {
    const profiles = (process[startedProfiles] ??= new Set());
    const ready = ctx.get('appReady');
    let hot = profiles.has(profile);
    ready?.onReady(() => { hot = true; })();
    profiles.add(profile);
    return !hot;
}
//# sourceMappingURL=migrate.js.map