import {linkSync} from 'node:fs';
import {type CompanionWritingScope} from '../../memory/records/companion-writing.js';
import {MemoryRecords, type RecordHost} from '../../memory/records/store.js';

export function reviewSnapshot(host: RecordHost, scope: CompanionWritingScope, day: string, link = linkSync) {
  return new MemoryRecords(host, scope, () => {}).snapshotFile(day, link);
}
