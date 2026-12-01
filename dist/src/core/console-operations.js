import { usageReport } from './usage/report.js';
import { sameHomeBinding } from './home-binding.js';
import { reject, Rejection } from './storage.js';
import { fail, object, requiredText } from './tables/console.js';
export function unwrap(result) {
    if (!result.ok)
        throw new Rejection(result.error);
    return result.value;
}
const identityFields = {
    expectedScope: true, expectedRevision: true, displayName: true, character: true,
};
const libraryOperations = {
    lifeDates: ['dates'], lifeJournal: ['journal', 'day'], lifeAlbum: ['album', 'offset'],
    lifePhoto: ['photo', 'id'], lifeForgetPhoto: ['forgetPhoto', 'id'], lifeSearch: ['search', 'query', 'offset'],
};
export function coreConsoleOperations(host) {
    const { core, workspace, preferences } = host.services;
    const context = (endpoint, call) => host.operator.request(`settings:${endpoint}:${call.requestId}`);
    const library = Object.fromEntries(Object.entries(libraryOperations)
        .map(([endpoint, [operation, ...fields]]) => [endpoint, (call) => {
            const input = object(call.input, ['workspaceId', ...fields]);
            const id = requiredText(input.workspaceId, 200);
            call.checkBinding(id);
            if (fields.length === 0)
                return host.records.library(id, operation);
            return host.records.library(id, operation, operation === 'search' ? { query: input.query, offset: input.offset } : input[fields[0] ?? '']);
        }]));
    return { operations: {
            ...library,
            recordsPrepareSwap(call) {
                const input = object(call.input, ['workspaceId']);
                const id = requiredText(input.workspaceId, 200);
                call.checkBinding(id);
                return host.records.prepareSwap(id);
            },
            usageLedger(call) {
                const dated = call.input !== null && typeof call.input === 'object' && Object.hasOwn(call.input, 'day');
                const input = object(call.input, dated ? ['workspaceId', 'day'] : ['workspaceId']);
                call.checkBinding(requiredText(input.workspaceId, 200), true);
                const scope = host.workspace.homeScope();
                if (!scope)
                    fail('STALE_BINDING');
                return usageReport(host, scope, input.day);
            },
            async foundation(call) {
                const writing = Boolean(call.input && typeof call.input === 'object' && Object.hasOwn(call.input, 'text'));
                const input = object(call.input, writing ? ['workspaceId', 'expectedRevision', 'text'] : ['workspaceId']);
                call.checkBinding(input.workspaceId);
                const request = context('foundation', call), options = { signal: call.signal };
                return writing ? unwrap(await workspace.saveFoundation(request, {
                    workspaceId: requiredText(input.workspaceId, 200),
                    expectedRevision: requiredText(input.expectedRevision, 256), text: input.text,
                }, options)) : unwrap(await workspace.readFoundation(request, {}, options));
            },
            self(call) {
                const writing = Boolean(call.input && typeof call.input === 'object' && Object.hasOwn(call.input, 'text'));
                const restoring = Boolean(call.input && typeof call.input === 'object' && Object.hasOwn(call.input, 'restorePrevious'));
                const input = object(call.input, writing ? ['workspaceId', 'expectedRevision', 'text']
                    : restoring ? ['workspaceId', 'expectedRevision', 'restorePrevious'] : ['workspaceId']);
                const id = requiredText(input.workspaceId, 200);
                call.checkBinding(id);
                if (restoring) {
                    if (input.restorePrevious !== true)
                        fail('INVALID_ARGUMENT');
                    return host.records.restoreSelf(id, requiredText(input.expectedRevision, 256), call.validate, call.requestId);
                }
                return writing ? host.records.saveSelf(id, requiredText(input.expectedRevision, 256), input.text, call.validate, call.requestId)
                    : host.records.readSelf(id);
            },
            async companion(call) {
                const input = object(call.input, ['workspaceId', 'expectedSettings', 'settings']);
                call.checkBinding(input.workspaceId);
                return unwrap(await workspace.saveCompanion(context('companion', call), {
                    workspaceId: input.workspaceId, expectedSettings: input.expectedSettings,
                    settings: input.settings,
                }, { signal: call.signal }));
            },
            async initialize(call) {
                const input = object(call.input, ['expectedPreferencesRevision']);
                const request = context('initialize', call), options = { signal: call.signal };
                const home = host.workspace.homeScope(), editor = host.workspace.editScope();
                const validate = () => {
                    call.validate();
                    if (!sameHomeBinding(host.workspace.homeScope(), home))
                        fail('STALE_BINDING');
                    host.workspace.assertEditScope(editor);
                };
                const prefs = unwrap(await preferences.read(request, {}, options));
                validate();
                const target = prefs.workspace && call.getWorkspaces()?.get(prefs.workspace.id);
                if (!target || target.path !== prefs.workspace?.path)
                    fail('NOT_FOUND');
                const status = await target.status();
                validate();
                if (status !== 'ok')
                    fail('NOT_FOUND');
                const initializeOptions = { ...options, validateInitialization: () => {
                        try {
                            call.validate();
                        }
                        catch {
                            reject('STALE_BINDING', 'Core provider changed during initialization');
                        }
                        if (call.getWorkspaces()?.get(target.id) !== target)
                            reject('STALE_BINDING', 'Workspace registration changed during initialization');
                    } };
                const release = host.records.captureMissingSelf(target);
                try {
                    const result = unwrap(await workspace.initialize(request, { expectedPreferencesRevision: input.expectedPreferencesRevision }, initializeOptions));
                    if (result.state === 'ready')
                        await host.records.forWorkspace(target.id).awaitWriteReady();
                    return result;
                }
                finally {
                    release();
                }
            },
            async profile(call) {
                const input = object(call.input, ['expectedScope', 'expectedRevision', 'text']);
                return unwrap(await workspace.saveProfile(context('profile', call), {
                    expectedScope: input.expectedScope,
                    expectedRevision: input.expectedRevision, text: input.text,
                }, { signal: call.signal }));
            },
            async identity(call) {
                const input = object(call.input, Object.keys(identityFields));
                const { revision, displayName, character } = unwrap(await core.reviseIdentity(context('identity', call), input, { signal: call.signal }));
                return { revision, displayName, character };
            },
            async quiet(call) {
                const input = object(call.input, ['expectedRevision', 'quiet']);
                if (typeof input.quiet !== 'boolean')
                    fail('INVALID_ARGUMENT');
                return unwrap(await preferences.setQuiet(context('quiet', call), {
                    expectedRevision: input.expectedRevision, quiet: input.quiet,
                }, { signal: call.signal }));
            },
            async preferences(call) {
                const input = object(call.input, ['expectedRevision', 'workspaceId', 'conversation']);
                if (input.workspaceId !== null && typeof input.workspaceId !== 'string')
                    fail('INVALID_ARGUMENT');
                let target = null;
                if (input.workspaceId !== null) {
                    const registered = call.getWorkspaces()?.get(input.workspaceId);
                    if (!registered || await registered.status() !== 'ok')
                        fail('NOT_FOUND');
                    target = { id: registered.id, title: registered.title, path: registered.path };
                }
                object(input.conversation, ['maxContextChars', 'maxSteps', 'maxToolCalls', 'maxDurationMs']);
                call.validate();
                return unwrap(await preferences.save(context('preferences', call), {
                    expectedRevision: input.expectedRevision, workspace: target,
                    conversation: input.conversation,
                }, { signal: call.signal }));
            },
        } };
}
//# sourceMappingURL=console-operations.js.map