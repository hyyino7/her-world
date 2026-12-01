import { linkSync } from 'node:fs';
import { MemoryRecords } from '../../memory/records/store.js';
export function reviewSnapshot(host, scope, day, link = linkSync) {
    return new MemoryRecords(host, scope, () => { }).snapshotFile(day, link);
}
//# sourceMappingURL=review-snapshot.js.map