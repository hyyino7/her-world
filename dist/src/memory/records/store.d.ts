import { linkSync } from 'node:fs';
import type { PetCoreHost } from '../../core/index.js';
import { type CompanionWritingScope } from './companion-writing.js';
import { type ExportCheck } from './export-check.js';
export { readRecordFile, recordPath, RECORD_BYTES, sha256 } from './export-check.js';
export declare const RECORD_TEXT_ERROR = "\u8FD9\u4E00\u4EFD\u4E0D\u662F\u6709\u6548\u7684\u6587\u5B57\uFF0C\u53EA\u80FD\u6309\u539F\u6837\u5BFC\u51FA\u3002";
export declare const RECORDS_UNAVAILABLE = "\u8BB0\u5FC6\u5E93\u6682\u65F6\u4E0D\u53EF\u7528\uFF0C\u7A0D\u540E\u518D\u5199\u3002";
export declare const RECORDS_MIGRATING = "\u6B63\u5728\u628A\u65E5\u8BB0\u548C\u81EA\u8FF0\u8FC1\u8FDB\u8BB0\u5FC6\u5E93\uFF0C\u7A0D\u540E\u518D\u5199\u3002";
export declare const RECORDS_UNKNOWN = "\u8FD9\u6B21\u5199\u5165\u7ED3\u679C\u672A\u77E5\uFF0C\u5148\u8BFB\u4E00\u4E0B\u5F53\u524D\u7248\u672C\u518D\u51B3\u5B9A\u3002";
export type RecordKind = 'diary' | 'self' | 'self-snapshot';
export type RecordSource = 'migrated' | 'review' | 'owner' | 'console' | 'restore' | 'reupgrade';
export type RecordMode = 'file' | 'bank' | 'readonly';
export interface RecordKey {
    record: RecordKind;
    key: string;
}
export interface RecordEntry extends RecordKey {
    version: string;
    bytes: Buffer;
    text: string | null;
    textError?: string;
    sha256: string;
    nonempty: boolean;
    requestId: string;
}
export interface RecordWrite extends RecordKey {
    bytes: Buffer;
    requestId: string;
    source: RecordSource;
    expected?: string;
    expectedFileRevision?: string;
    openDays?: readonly string[];
    missingDays?: readonly string[];
    validate?: () => void;
}
export interface RecordReceipt {
    status: 'written' | 'existing' | 'stale' | 'expected-version' | 'closed' | 'unavailable' | 'unknown' | 'migrating';
    entry?: RecordEntry;
    exported?: boolean;
}
export type RecordHost = Pick<PetCoreHost, 'workspace'>;
export type RecordBank = <T>(operation: string, input?: Record<string, unknown>, validate?: () => void) => Promise<T>;
export interface BankRecord extends RecordKey {
    version: number;
    sha256: string;
    size: number;
    nonempty: boolean;
    request_id: string;
}
export interface ExportReceipt extends RecordKey {
    path: string;
    confirmed_version: number | null;
    confirmed_sha256: string | null;
    target_version: number | null;
    target_sha256: string | null;
}
interface BankIndex {
    records: BankRecord[];
    exports: ExportReceipt[];
}
export declare function diaryRequestPrefix(storageId: string, sessionId: string, turn: number): string;
type DiaryIndexEntry = Pick<RecordEntry, 'requestId' | 'version' | 'nonempty'>;
export declare class MemoryRecords {
    readonly host: RecordHost;
    readonly scope: CompanionWritingScope;
    readonly assertCurrent: () => void;
    private backendMode;
    bank?: RecordBank;
    bankOnline?: () => boolean;
    progressMessage?: string;
    recreatedSelf: boolean;
    ready: boolean;
    private diaryIndex;
    private starting?;
    private sealed;
    private swapping?;
    private readonly pending;
    private readonly parents;
    get mode(): RecordMode;
    set mode(mode: RecordMode);
    constructor(host: RecordHost, scope: CompanionWritingScope, assertCurrent: () => void);
    start(activate: (records: MemoryRecords) => Promise<void>): Promise<void>;
    pause(error: unknown): void;
    loadDiaryIndex(): Promise<void>;
    diaryStatus(day: string): DiaryIndexEntry | null | undefined;
    private rememberDiary;
    private refreshDiaryAfterUnknown;
    awaitWriteReady(): Promise<boolean>;
    file(key: RecordKey): string;
    readFile(key: RecordKey): RecordEntry | undefined;
    read(key: RecordKey, version?: string): Promise<RecordEntry | undefined>;
    readBank({ record, key }: RecordKey, version?: string): Promise<RecordEntry | undefined>;
    call<T>(operation: string, input?: Record<string, unknown>, validate?: () => void): Promise<T>;
    bankIndex(): Promise<BankIndex>;
    takeNoticeMessages(): Promise<string[]>;
    write(input: RecordWrite): Promise<RecordReceipt>;
    private trackWrite;
    private publishSnapshot;
    writeBank(input: RecordWrite, publish?: boolean): Promise<RecordReceipt>;
    restorePrevious(expected: string, requestId: string, validate?: () => void): Promise<RecordReceipt>;
    snapshotFile(day: string, link?: typeof linkSync): string | undefined;
    snapshot(day: string, validate: () => void): Promise<string | undefined>;
    waitForSwap(): Promise<ExportCheck> | undefined;
    prepareSwap(): Promise<ExportCheck>;
    close(): Promise<void>;
    reconcile(): Promise<void>;
    seal(): void;
    private writeFile;
}
