import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { createPhotoStore } from '../world/photos.js';
import type { PhotoStore } from '../world/life/photos.js';
import { sameHomeBinding } from './home-binding.js';
import type { CoreWorkspace, HomeBinding } from './workspace.js';
import type { CoreNative } from './native/conversation.js';
import type { ActivityReader, CompanionBinding } from './tables/companion-ports.js';
import { COMPANION_ALBUM_FILES, checked, companionRecordPaths, prepareRecordDirectory } from './record-paths.js';
import { checkJournalDay, diaryDates, readSelf, recordDiaryDates, selfFormValue } from '../memory/records/journal.js';
import {unknownExportState} from '../memory/records/export-check.js';
import type { CompanionWritingScope } from '../memory/records/companion-writing.js';
import {MemoryRecords, RECORDS_MIGRATING, RECORDS_UNAVAILABLE, RECORDS_UNKNOWN, type RecordReceipt} from '../memory/records/store.js';
import { check, Rejection } from './storage.js';
import {unknownEffect} from '../contracts/common.js';

/** The original diary reader and album store, owned by Core rather than a scheduler. */
export class CompanionRecordLibrary {
  private photos?: PhotoStore;
  readonly paths: ReturnType<typeof companionRecordPaths>;
  constructor(readonly root: string, readonly timeZone: string) { this.paths = companionRecordPaths(root); }
  album() {
    if (this.photos) return this.photos;
    const dir = join(this.paths.photoDirectory, 'photos');
    prepareRecordDirectory(this.paths.photoDirectory); prepareRecordDirectory(dir);
    for (const name of COMPANION_ALBUM_FILES) checked(join(dir, name));
    return this.photos = createPhotoStore(this.paths.photoDirectory);
  }
  readonly photoTools = Object.freeze({
    keep: (...args: Parameters<PhotoStore['keep']>) => this.album().keep(...args),
    list: (...args: Parameters<PhotoStore['list']>) => this.album().list(...args),
    forget: (...args: Parameters<PhotoStore['forget']>) => this.album().forget(...args),
  });
  dates(activityDays: () => readonly string[] = () => []) {
    return [...new Set([...diaryDates(this.paths.diaryDir), ...activityDays()])].sort().reverse();
  }
  journal(day: string, readActivity: (day: string) => ReturnType<ActivityReader['activity']> = () => []) {
    checkJournalDay(this.paths.diaryDir, day);
    return {day, activity:readActivity(day)};
  }
  close() { this.photos?.close(); this.photos = undefined; }
}

export type RecordOperation = 'dates' | 'journal' | 'album' | 'photo' | 'forgetPhoto' | 'search';
type NativeWorkspace = {path: string; sessionIds: readonly string[]};

export class CoreRecords {
  private closed = false;
  private sealing = false;
  private missingSelf?: {id:string;path:string};
  private active?: {binding:HomeBinding; records:MemoryRecords};
  activate?: (records: MemoryRecords, binding: HomeBinding) => Promise<void>;
  private current?: {id:string; root:string; library:CompanionRecordLibrary};
  private lookup: (id:string) => NativeWorkspace | undefined = () => undefined;
  readonly timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  constructor(private workspace:CoreWorkspace, private native:CoreNative) {}
  connect(lookup:(id:string)=>NativeWorkspace|undefined) { this.lookup = lookup; }
  getLibrary(workspaceId:string) {
    const state = this.workspace.status(), target = state.state === 'ready' ? state.target : null;
    if (!target || target.id !== workspaceId) throw {code:'STALE_BINDING'};
    if (this.current?.id !== target.id || this.current.root !== target.path) {
      this.current?.library.close();
      this.current = {id:target.id, root:target.path, library:new CompanionRecordLibrary(target.path, this.timeZone)};
    }
    return this.current.library;
  }
  private scope(workspaceId:string):CompanionWritingScope {
    const library = this.getLibrary(workspaceId), current = this.lookup(workspaceId);
    return {id:workspaceId, directory:library.paths.directory, timeZone:this.timeZone,
      sessionIds:current?.sessionIds ?? [], isHome:()=>false};
  }
  async readSelf(workspaceId:string) {
    return readSelf(this.forWorkspace(workspaceId));
  }
  forWorkspace(workspaceId: string) {
    const binding = this.workspace.homeScope();
    if (this.closed || binding?.workspaceId !== workspaceId) throw {code:'STALE_BINDING'};
    if (this.active && sameHomeBinding(this.active.binding, binding)) return this.active.records;
    if (this.sealing) throw {code:'STALE_BINDING'};
    const previous = this.active?.records;
    previous?.seal();
    const records = new MemoryRecords({workspace:this.workspace}, this.scope(workspaceId), () => {
      if (this.closed || !sameHomeBinding(this.workspace.homeScope(), binding)) throw {code:'STALE_BINDING'};
    });
    if (binding.workspaceId === this.missingSelf?.id && binding.path === this.missingSelf.path) {
      records.recreatedSelf = true;
      this.missingSelf = undefined;
    }
    this.active = {binding, records};
    if (this.activate) void records.start(async service => {
      const swap = previous?.waitForSwap();
      if (swap) await swap;
      if (this.isCurrent(service)) await this.activate!(service, binding);
    });
    return records;
  }
  captureMissingSelf(target: {id:string;path:string}) {
    if (this.workspace.status().state !== 'unavailable' ||
        lstatSync(join(target.path, '.chatpet', 'self.md'), {throwIfNoEntry:false})) return () => {};
    const captured = this.missingSelf = target;
    return () => { if (this.missingSelf === captured) this.missingSelf = undefined; };
  }
  isCurrent(records: MemoryRecords) {
    try { records.assertCurrent(); return this.active?.records === records; }
    catch { return false; }
  }
  async takeNoticeMessages(workspaceId: string) {
    const records = this.forWorkspace(workspaceId), binding = this.workspace.homeScope()!;
    const notices = await records.takeNoticeMessages().catch(() => []);
    records.assertCurrent();
    return [...notices, ...(this.native.memory?.connection.takeWithdrawalMessages(binding.storageId) ?? [])];
  }
  prepareSwap(workspaceId: string) {
    const status = this.workspace.status();
    if (status.state !== 'ready') return unknownExportState(status.error ?? '工作区尚未就绪');
    return this.forWorkspace(workspaceId).prepareSwap();
  }
  async saveSelf(workspaceId:string, expectedRevision:string, value:string, validate?: () => void, requestId: string = randomUUID()) {
    validate?.();
    check(typeof value === 'string' && Buffer.byteLength(value) <= 64 * 1024, 'Invalid self-description');
    const records = this.forWorkspace(workspaceId);
    if (!await records.awaitWriteReady()) this.migrationTimeout();
    const identity = {record:'self', key:'self'} as const;
    const fileMode = records.mode === 'file';
    if (fileMode && (await this.readSelf(workspaceId)).revision !== expectedRevision) throw {code:'STALE_REVISION'};
    const receipt = await records.write({...identity, bytes:Buffer.from(value), requestId, source:'console',
      expected: fileMode ? records.readFile(identity)?.version ?? '0' : expectedRevision,
      expectedFileRevision: fileMode ? expectedRevision : undefined, validate});
    return this.selfReceipt(records, receipt);
  }

  async restoreSelf(workspaceId: string, expectedRevision: string, validate: () => void, requestId: string) {
    validate();
    const records = this.forWorkspace(workspaceId);
    if (!await records.awaitWriteReady()) this.migrationTimeout();
    const receipt = await records.restorePrevious(expectedRevision, requestId, validate);
    return {...this.selfReceipt(records, receipt), restoredFrom:String(Number(expectedRevision) - 1)};
  }

  private migrationTimeout(): never {
    throw new Rejection({code:'TIMED_OUT', message:RECORDS_MIGRATING, effect:'none', retry:'same_request'});
  }

  private selfReceipt(records: MemoryRecords, receipt: RecordReceipt) {
    records.assertCurrent();
    if (receipt.status === 'stale') throw {code:'STALE_REVISION'};
    if (receipt.status === 'unavailable') throw new Rejection({code:'UNAVAILABLE', message:RECORDS_UNAVAILABLE, effect:'none', retry:'same_request'});
    if (receipt.status === 'migrating') this.migrationTimeout();
    if (receipt.status !== 'written' || !receipt.entry) throw new Rejection(unknownEffect('OUTCOME_UNKNOWN', RECORDS_UNKNOWN));
    return selfFormValue(records, receipt.entry);
  }
  async library(workspaceId:string, operation:RecordOperation, input?:unknown) {
    const library = this.getLibrary(workspaceId), current = this.lookup(workspaceId);
    if (!current || current.path !== library.root) throw {code:'STALE_BINDING'};
    const binding: CompanionBinding = {workspaceId, path:library.root, storageId:this.workspace.storageId()};
    const records = this.forWorkspace(workspaceId);
    const read = async (key:string) => {
      await records.awaitWriteReady();
      const entry = await records.read({record:'diary', key});
      return entry?.text ?? undefined;
    };
    const verify = () => {
      if (this.getLibrary(workspaceId) !== library || this.lookup(workspaceId)?.path !== binding.path ||
          this.workspace.storageId() !== binding.storageId) throw {code:'STALE_BINDING'};
    };
    const activities = () => this.native.companionPorts.get('activities');
    const dates = async () => {
      const diary = await recordDiaryDates(records);
      verify();
      return [...new Set([...diary, ...(activities()?.activityDays(binding) ?? [])])].sort().reverse();
    };
    if (operation === 'dates') return dates();
    if (operation === 'journal' && typeof input === 'string') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) throw Error('日期无效');
      const diary = await read(input); verify();
      return {day:input, activity:activities()?.activity(binding, input) ?? [], diary:diary ?? null};
    }
    if (operation === 'search') {
      const {query, offset} = input as {query:string; offset:number};
      if (typeof query !== 'string' || !query.trim() || query.length > 256 || !Number.isSafeInteger(offset) || offset < 0) throw {code:'INVALID_ARGUMENT'};
      const dialogue = await this.native.memory?.dialogueForDay(workspaceId, current.sessionIds, {query,offset,timeZone:this.timeZone});
      const diaries = [];
      if (offset === 0) for (const date of await dates()) {
        const content = await read(date);
        const at = content?.toLocaleLowerCase().indexOf(query.trim().toLocaleLowerCase()) ?? -1;
        if (content && at >= 0) diaries.push({date, excerpt:content.slice(Math.max(0, at - 50), at + 150)});
      }
      verify(); return {dialogue,diaries};
    }
    if (operation === 'album' && Number.isSafeInteger(input)) return library.album().list(12, input as number);
    if (typeof input !== 'string' || !/^photo-[a-z0-9-]{1,80}$/i.test(input)) throw {code:'INVALID_ARGUMENT'};
    if (operation === 'forgetPhoto') {library.album().forget(input); return {removed:true};}
    if (operation !== 'photo') throw {code:'INVALID_ARGUMENT'};
    const image = library.album().image(input);
    if (!image) throw {code:'NOT_FOUND'};
    return {mediaType:image.ref.mediaType, data:Buffer.from(image.data).toString('base64')};
  }
  seal() { this.sealing = true; this.active?.records.seal(); }
  async close() {
    this.seal();
    const swap = this.active?.records.waitForSwap();
    if (swap) await swap;
    try {
      if (this.active && sameHomeBinding(this.active.binding, this.workspace.homeScope())) await this.active.records.close();
    } finally {
      this.closed = true;
      this.current?.library.close();
      this.current = undefined;
    }
  }
}
