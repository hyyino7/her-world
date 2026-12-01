import { linkSync } from 'node:fs';
import { companionWritingFile, type CompanionWritingScope } from '../../memory/records/companion-writing.js';
export declare function reviewSnapshot(host: Parameters<typeof companionWritingFile>[0], scope: CompanionWritingScope, day: string, link?: typeof linkSync): string | undefined;
