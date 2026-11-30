import { localDayStart } from '#dsh-world/memoryStore';
import { formatLocalTime } from '#dsh-world/timeContext';
import { evidenceOccasions, type EvidenceOccasion, type EvidenceSource } from '../contracts/common.js';
import type { CoreRuntime } from '../core/runtime.js';
import { check, digest } from '../core/storage.js';
import type { Decision, Dependencies, ValidationItem } from './client.js';

export const browseOccasions = [evidenceOccasions.face, evidenceOccasions.room, evidenceOccasions.desktop, evidenceOccasions.life] as const;
export const browseKinds = ['原话', '情节'] as const;
export const browseSpeakers = ['主人', '我'] as const;
const maxRows = 40;
const maxChars = 4000;
const empty = '这段时间里没有找到符合的内容。可以放宽时间或去掉条件再找；没找到不代表没发生过。';
const partial = '部分内容暂时无法校验，没有列出。';
export const unavailableBrowse = `${empty}\n${partial}`;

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

/** Read admitted originals from Core. The owning Bank checks the candidates
 * and rechecks the exact page immediately before any source text is released. */
export async function browseMemory(runtime: CoreRuntime, bank: string, input: MemoryBrowseQuery, timeZone: string, reader: BrowseReader) {
  const {what = browseKinds[0], speaker, occasion, cursor} = input;
  check(browseKinds.some(value => value === what), '请选择翻看原话或情节。');
  const originals = what === browseKinds[0];
  check(originals || (speaker === undefined && occasion === undefined), '说话人和场合只用于翻看原话。');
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
    for (const sessionId of new Set(active)) {
      if (runtime.store.get<{workspaceId: string}>('memory-session', sessionId)?.workspaceId !== bank) continue;
      for (const id of runtime.store.get<string[]>('native-session-sources', sessionId) ?? []) {
        if (seen.has(id) || !refs.has(id)) continue;
        seen.add(id);
        const source = runtime.store.get<EvidenceSource>('source', id);
        if (!source || unavailableOccasion(source.occasion) || !source.text.trim()) continue;
        const speaking = source.origin === 'owner_statement' ? browseSpeakers[0]
          : source.origin === 'model_interpretation' ? browseSpeakers[1] : undefined;
        if (!speaking) continue;
        const at = Date.parse(source.recordedAt);
        const row = {id, at, until: at, text: source.text, occasion: source.occasion ?? evidenceOccasions.unknown,
          speaker: speaking, ref: refs.get(id), sessionId, dependencies: {sources: [{id, revision: '1'}], memories: []}};
        if (!matches(row)) continue;
        if (!source.occasion && speaking === browseSpeakers[1] && !source.rootSourceIds.some(root =>
          runtime.store.get<EvidenceSource>('source', root)?.origin === 'owner_statement')) {
          withheld = true;
          continue;
        }
        if (!runtime.store.get('memory-ack', id)) queued.add(id);
        candidates.push(row);
      }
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
  if (!lines.length) lines.push(empty);
  if (more && tail) {
    const next = Buffer.from(JSON.stringify({at: tail.at, until: tail.until, id: tail.id, query: fingerprint})).toString('base64url');
    lines.push(`（还有更多，cursor=${next}）`);
  } else if (lines[0] !== empty) lines.push('（已到末尾）');
  if (withheld) lines.push(partial);
  return lines.join('\n');
}
