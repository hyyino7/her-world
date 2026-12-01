import { linkSync } from 'node:fs';
import { type CompanionWritingScope } from '../../memory/records/companion-writing.js';
import { type RecordHost } from '../../memory/records/store.js';
export declare function reviewSnapshot(host: RecordHost, scope: CompanionWritingScope, day: string, link?: typeof linkSync): string | undefined;
