import { localDayStart } from '#dsh-world/memoryStore';
import { normalizeFind, normalizeRead } from '#dsh-world/memory';
import { formatLocalTime } from '#dsh-world/timeContext';
import type { AssistantMessage, UserMessage } from '@deepseek-ai/dsh-llm';
import { evidenceOccasions, type EvidenceOccasion, type EvidenceSource } from '../contracts/common.js';
import type { CoreRuntime } from '../core/runtime.js';
import { check, digest } from '../core/storage.js';
import {validDiaryDay} from '../world/life/diary.js';
import type { Decision, Dependencies, ValidationItem } from './client.js';

export const browseOccasions = [evidenceOccasions.face, evidenceOccasions.room, evidenceOccasions.desktop, evidenceOccasions.life] as const;
export const browseKinds = ['原话', '情节', '日记'] as const;
export const browseSpeakers = ['主人', '我'] as const;
const maxRows = 40;
const maxChars = 4000;
export const memoryNotFound = '没找到。可以换个说法，或者按人、按日期用 pet_memory_browse 翻原话和日记；没找到不代表没发生过。';
const partial = '部分内容暂时无法校验，没有列出。';
export const unavailableBrowse = `${memoryNotFound}\n${partial}`;

export interface MemoryBrowseQuery {
  what?: string; day?: string; from?: string; to?: string; speaker?: string; occasion?: string; cursor?: string;
}
interface Row {
  id: string; at: number; until: number; text: string; occasion: EvidenceOccasion;
  sessionId?: string; speaker?: string; ref?: string; dependencies: Dependencies;
}
export interface WrittenEpisode {
  id: string; text: string; time: { from: string; to: string; occasion?: EvidenceOccasion }; dependencies: Dependencies;
}
interface BrowseReader {
  sessions(): readonly string[] | undefined;
  capture(ids: string[]): Promise<void>;
  validate(items: readonly ValidationItem[]): Promise<Record<string, Decision>>;
  episodes(): Promise<WrittenEpisode[]>;
  diaryDates?(): Promise<string[]>;
  diary?(day: string): Promise<string | undefined>;
}
type Position = Pick<Row, 'at' | 'until' | 'id'>;
const compare = (a: Position, b: Position) => a.at - b.at || a.until - b.until || a.id.localeCompare(b.id, 'en');
const clip = (value: string) => Array.from(value);

function windowOf({day, from, to}: MemoryBrowseQuery, timeZone: string) {
  const instant = (value: string) => {
    check(/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value)), '请填写带时区的时间。');
    return Date.parse(value);
  };
  if (day === undefined) {
    const start = from === undefined ? -Infinity : instant(from), end = to === undefined ? Infinity : instant(to);
    check(start < end, '开始时间需要早于结束时间。');
    return {start, end};
  }
  check(from === undefined && to === undefined, '日期和起止时间只能选一种。');
  const start = localDayStart(day, timeZone);
  check(start, '请填写有效的日期（YYYY-MM-DD）。');
  const tomorrow = new Date(Date.parse(day + 'T00:00:00Z') + 86400_000).toISOString().slice(0, 10);
  return {start: start!.ms, end: localDayStart(tomorrow, timeZone)!.ms};
}

function positionOf(cursor: string | undefined, fingerprint: string): Position | undefined {
  if (cursor === undefined) return;
  let saved: {at: number; until: number; id: string; query: string} | undefined;
  try { saved = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch {}
  check(saved && saved.query === fingerprint && Number.isFinite(saved.at) && Number.isFinite(saved.until) && typeof saved.id === 'string',
    '这个游标与当前翻看条件不匹配，请从第一页重新翻看。');
  return saved;
}

const unavailableOccasion = (value?: EvidenceOccasion) => value === evidenceOccasions.tv || value === evidenceOccasions.envelope;

function* admittedDialogue(runtime: CoreRuntime, bank: string, sessionIds: readonly string[]) {
  const store = runtime.store;
  for (const sessionId of new Set(sessionIds)) {
    if (store.get<{workspaceId: string}>('memory-session', sessionId)?.workspaceId !== bank) continue;
    for (const id of store.get<string[]>('native-session-sources', sessionId) ?? []) {
      const source = store.get<EvidenceSource>('source', id);
      if (!source || (source.origin !== 'owner_statement' && source.origin !== 'model_interpretation')) continue;
      const work = store.get<{workspaceId: string; state: string}>('memory-source-work', id);
      if (work?.workspaceId !== bank) continue;
      const state = store.get('memory-ack', id) ? 'acknowledged' : work.state === 'queued' ? 'queued' : 'unknown';
      yield {id, sessionId, source, state};
    }
  }
}

export interface DialogueQuery { day?: string; timeZone: string; query?: string; offset?: number }
export interface DialogueLine { id: string; sessionId: string; time: string; role: (UserMessage | AssistantMessage)['role']; text: string }

/** The owner's existing archive search still uses a text query and character
 * offsets. It shares the original admission check with the companion's browse. */
export async function searchArchiveDialogue(runtime: CoreRuntime, bank: string, sessionIds: readonly string[],
  input: DialogueQuery, validate: (ids: string[]) => Promise<Decision>, captureQueued: (ids: string[]) => Promise<void>) {
  const {query, limit: rows} = normalizeFind({query: input.query}, input.timeZone);
  const {offset, limit: chars} = normalizeRead({ref: 'dialogue', offset: input.offset});
  if (input.day !== undefined) check(localDayStart(input.day, input.timeZone), 'Invalid local day');
  const candidates: DialogueLine[] = [], queued: string[] = [];
  let coverage: 'eligible' | 'partial' = 'eligible';
  for (const {id, sessionId, source, state} of admittedDialogue(runtime, bank, sessionIds)) {
    const time = formatLocalTime(new Date(source.recordedAt), input.timeZone);
    if ((input.day && time.slice(0, 10) !== input.day) || (query && !source.text.includes(query))) continue;
    if (state === 'queued') queued.push(id);
    else if (state !== 'acknowledged') { coverage = 'partial'; continue; }
    candidates.push({id, sessionId, time: source.recordedAt, role: source.origin === 'owner_statement' ? 'user' : 'assistant', text: source.text});
  }
  if (queued.length) await captureQueued(queued);
  candidates.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  const items: DialogueLine[] = [];
  let position = 0, length = 0, nextOffset: number | undefined;
  for (const line of candidates) {
    const decision = await validate([line.id]);
    if (decision !== 'eligible') {
      if (decision === 'unknown') coverage = 'partial';
      continue;
    }
    const points = clip(line.text);
    if (offset >= position + points.length) { position += points.length; continue; }
    const start = Math.max(0, offset - position);
    if (items.length === rows || length === chars) { nextOffset = position + start; break; }
    const end = Math.min(points.length, start + chars - length);
    items.push({...line, time: formatLocalTime(new Date(line.time), input.timeZone), text: points.slice(start, end).join('')});
    length += end - start;
    if (end < points.length) { nextOffset = position + end; break; }
    position += points.length;
  }
  check(await validate(items.map(line => line.id)) === 'eligible', 'Dialogue sources changed during the read');
  return {items, nextOffset, coverage};
}

function references(ids: Iterable<string>) {
  const hashes = [...new Set(ids)].map(id => [id, digest(id).slice(7)] as const).sort((a, b) => a[1].localeCompare(b[1], 'en'));
  const refs = new Map<string, string>();
  for (let index = 0; index < hashes.length; index++) {
    const [id, hash] = hashes[index];
    let length = 8;
    while (length < hash.length && [hashes[index - 1], hashes[index + 1]].some(pair => pair?.[1].startsWith(hash.slice(0, length)))) length++;
    refs.set(id, hash.slice(0, length));
  }
  return refs;
}

async function browseDiary(bank: string, {day, from, to, cursor}: MemoryBrowseQuery, reader: BrowseReader) {
  check(day === undefined || from === undefined && to === undefined, '日期和起止时间只能选一种。');
  for (const value of [day, from, to]) check(value === undefined || validDiaryDay(value), '请填写有效的日期（YYYY-MM-DD）。');
  check(from === undefined || to === undefined || from <= to, '开始日期不能晚于结束日期。');
  const fingerprint = digest([bank, browseKinds[2], day ?? '', from ?? '', to ?? '']);
  let nextDay: string | undefined;
  if (cursor !== undefined) {
    let saved: {query: string; nextDay: string} | undefined;
    try { saved = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch {}
    check(saved?.query === fingerprint && validDiaryDay(saved.nextDay), '这个游标与当前翻看条件不匹配，请从第一页重新翻看。');
    nextDay = saved.nextDay;
  }
  if (!reader.diaryDates || !reader.diary) return unavailableBrowse;
  try {
    const dates = (await reader.diaryDates()).filter(date => (!day || date === day) &&
      (!from || date >= from) && (!to || date <= to) && (!nextDay || date <= nextDay)).sort().reverse();
    for (const [index, date] of dates.entries()) {
      const text = await reader.diary(date);
      if (text === undefined) continue;
      const next = dates[index + 1];
      if (!next) return `${date} 的日记\n${text}\n（已到末尾）`;
      const encoded = Buffer.from(JSON.stringify({query:fingerprint, nextDay:next})).toString('base64url');
      return `${date} 的日记\n${text}\n（还有更多，cursor=${encoded}）`;
    }
    return memoryNotFound;
  } catch { return unavailableBrowse; }
}

/** Read admitted originals from Core. The owning Bank checks the candidates
 * and rechecks the exact page immediately before any source text is released. */
export async function browseMemory(runtime: CoreRuntime, bank: string, input: MemoryBrowseQuery, timeZone: string, reader: BrowseReader) {
  const {what = browseKinds[0], speaker, occasion, cursor} = input;
  check(browseKinds.some(value => value === what), '请选择翻看原话、情节或日记。');
  const originals = what === browseKinds[0];
  check(originals || (speaker === undefined && occasion === undefined), '说话人和场合只用于翻看原话。');
  if (what === browseKinds[2]) return browseDiary(bank, input, reader);
  const {start, end} = windowOf(input, timeZone);
  const fingerprint = digest([bank, timeZone, what, String(start), String(end), speaker ?? '', occasion ?? '']);
  const after = positionOf(cursor, fingerprint);
  const matches = (row: Row) => row.at < end && row.until >= start && (!after || compare(row, after) > 0)
    && (speaker === undefined || row.speaker === speaker) && (occasion === undefined || row.occasion === occasion);
  let withheld = false;
  let candidates: Row[] = [];
  if (originals) {
    const active = reader.sessions();
    if (!active) return unavailableBrowse;
    const refs = references(runtime.store.all<{workspaceId: string; sourceId: string}>('memory-source-work')
      .filter(work => work.workspaceId === bank).map(work => work.sourceId));
    const queued = new Set<string>(), seen = new Set<string>();
    for (const {id, sessionId, source, state} of admittedDialogue(runtime, bank, active)) {
      if (seen.has(id) || !refs.has(id)) continue;
      seen.add(id);
      if (unavailableOccasion(source.occasion) || !source.text.trim()) continue;
      const speaking = source.origin === 'owner_statement' ? browseSpeakers[0] : browseSpeakers[1];
      const at = Date.parse(source.recordedAt);
      const row = {id, at, until: at, text: source.text, occasion: source.occasion ?? evidenceOccasions.unknown,
        speaker: speaking, ref: refs.get(id), sessionId, dependencies: {sources: [{id, revision: '1'}], memories: []}};
      if (!matches(row)) continue;
      if (!source.occasion && speaking === browseSpeakers[1] && !source.rootSourceIds.some(root =>
        runtime.store.get<EvidenceSource>('source', root)?.origin === 'owner_statement')) {
        withheld = true;
        continue;
      }
      if (state === 'queued') queued.add(id);
      else if (state !== 'acknowledged') { withheld = true; continue; }
      candidates.push(row);
    }
    if (queued.size) try { await reader.capture([...queued]); } catch { withheld = true; }
  } else {
    let written;
    try { written = await reader.episodes(); } catch { return unavailableBrowse; }
    candidates = written.map(row => ({
      id: row.id, text: row.text, at: Date.parse(row.time.from), until: Date.parse(row.time.to),
      occasion: row.time.occasion ?? evidenceOccasions.unknown, dependencies: row.dependencies,
    })).filter(matches);
  }
  candidates.sort(compare);
  const survivors: Row[] = [];
  let chars = 0, more = false;
  for (let index = 0; index < candidates.length && !more; index += maxRows) {
    const batch = candidates.slice(index, index + maxRows);
    const decisions = await reader.validate(batch.map(({id, dependencies}) => ({key: id, ...dependencies})));
    for (const row of batch) {
      if (decisions[row.id] !== 'eligible') {
        if (decisions[row.id] !== 'ineligible') withheld = true;
        continue;
      }
      const length = Math.min(clip(row.text).length, maxChars);
      if (survivors.length === maxRows || survivors.length && chars + length > maxChars) { more = true; break; }
      survivors.push(row);
      chars += length;
    }
  }
  const final = await reader.validate(survivors.map(({id, dependencies}) => ({key: id, ...dependencies})));
  const sessions = originals ? new Set(reader.sessions() ?? []) : undefined;
  const lines = survivors.flatMap(row => {
    if (final[row.id] !== 'eligible' || (row.sessionId && !sessions?.has(row.sessionId))) {
      if (final[row.id] !== 'ineligible') withheld = true;
      return [];
    }
    const time = formatLocalTime(new Date(row.at), timeZone);
    const label = row.occasion === evidenceOccasions.unknown ? '场合未知' : row.occasion;
    const points = clip(row.text);
    const text = points.length > maxChars ? points.slice(0, maxChars).join('') + '（本行较长，已截断显示）' : row.text;
    return [originals ? `#${row.ref} [${time.slice(0, 10)} ${time.slice(11, 16)} ${label}] ${row.speaker}：${text}`
      : `[${time.slice(0, 10)} ${label}] 我写的情节：${text}（id=${row.id}）`];
  });
  const tail = survivors.at(-1);
  if (!lines.length) lines.push(memoryNotFound);
  if (more && tail) {
    const next = Buffer.from(JSON.stringify({at: tail.at, until: tail.until, id: tail.id, query: fingerprint})).toString('base64url');
    lines.push(`（还有更多，cursor=${next}）`);
  } else if (lines[0] !== memoryNotFound) lines.push('（已到末尾）');
  if (withheld) lines.push(partial);
  return lines.join('\n');
}
