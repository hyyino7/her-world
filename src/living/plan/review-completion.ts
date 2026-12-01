import type {Session} from '@deepseek-ai/dsh-session';
import {diaryRequestPrefix,type MemoryRecords} from '../../memory/records/store.js';

/** Settle only the bound day's record and the native turn containing the original message. */
export function reviewDiaryStatus(records: MemoryRecords, storageId: string, day: string, session: Session,
  messageId: string): 'written' | 'existing' | 'missing' {
  const entry = records.diaryStatus(day);
  if (entry === null) throw Error('日记无法读取');
  if (!entry?.nonempty) return 'missing';
  const events = session.snapshotEvents();
  const start = events.findIndex(event => event.type === 'user/message' && event.data.id === messageId);
  const turn = start < 0 ? undefined : events.slice(0, start).reverse().find(event => event.type === 'turn/start')?.data.turn;
  return turn !== undefined && entry.requestId.startsWith(diaryRequestPrefix(storageId, session.id, turn)) ? 'written' : 'existing';
}
