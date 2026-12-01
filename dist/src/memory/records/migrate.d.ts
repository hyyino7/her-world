import type { Context } from '@deepseek-ai/cordis';
/** A process marker catches later Her World reloads. AppReady also catches the
 * first load of this code when the running release has no marker yet. */
export declare function coldRecordStart(ctx: Context, profile: string): boolean;
