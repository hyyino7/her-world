import type { Session } from '@deepseek-ai/dsh-session';
import { type MemoryRecords } from '../../memory/records/store.js';
/** Settle only the bound day's record and the native turn containing the original message. */
export declare function reviewDiaryStatus(records: MemoryRecords, storageId: string, day: string, session: Session, messageId: string): 'written' | 'existing' | 'missing';
