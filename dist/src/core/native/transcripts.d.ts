import type { Context } from '@deepseek-ai/cordis';
import type { PetCoreHost } from '../index.js';
/** Complete native log copies, not model-facing context. DSH remains the sole
 * session writer and validates imports through create/append/flush. */
export declare class NativeTranscripts {
    private ctx;
    private host;
    private tail;
    private pending;
    private flushing?;
    private closed;
    private timer?;
    private restored?;
    private last?;
    constructor(ctx: Context, host: PetCoreHost);
    private native;
    private target;
    private directory;
    private read;
    private write;
    private enqueue;
    capture(session: {
        id: string;
        header: {
            cwd?: string;
            parentSession?: unknown;
            agentPreset?: string;
        };
    }): void;
    private restoreCopy;
    restore(caller?: () => void): Promise<void>;
    private exportScope;
    private validateScope;
    private exportCaptured;
    save(sessionId: string): Promise<void>;
    schedule(sessionId: string): void;
    private arm;
    flush(force?: boolean): Promise<void>;
    close(): Promise<void>;
}
declare module '@deepseek-ai/cordis' {
    interface Context {
        petTranscripts: NativeTranscripts;
    }
}
export declare function installNativeTranscripts(ctx: Context, host: PetCoreHost): NativeTranscripts;
