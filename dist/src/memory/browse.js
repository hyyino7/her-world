import { localDayStart } from '#dsh-world/memoryStore';
import { normalizeFind, normalizeRead } from '#dsh-world/memory';
import { formatLocalTime } from '#dsh-world/timeContext';
import { evidenceOccasions } from '../contracts/common.js';
import { check, digest } from '../core/storage.js';
export const browseOccasions = [evidenceOccasions.face, evidenceOccasions.room, evidenceOccasions.desktop, evidenceOccasions.life];
export const browseKinds = ['原话', '情节'];
export const browseSpeakers = ['主人', '我'];
const maxRows = 40;
const maxChars = 4000;
const empty = '这段时间里没有找到符合的内容。可以放宽时间或去掉条件再找；没找到不代表没发生过。';
const partial = '部分内容暂时无法校验，没有列出。';
export const unavailableBrowse = `${empty}\n${partial}`;
const compare = (a, b) => a.at - b.at || a.until - b.until || a.id.localeCompare(b.id, 'en');
const clip = (value) => Array.from(value);
function windowOf({ day, from, to }, timeZone) {
    const instant = (value) => {
        check(/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value)), '请填写带时区的时间。');
        return Date.parse(value);
    };
    if (day === undefined) {
        const start = from === undefined ? -Infinity : instant(from), end = to === undefined ? Infinity : instant(to);
        check(start < end, '开始时间需要早于结束时间。');
        return { start, end };
    }
    check(from === undefined && to === undefined, '日期和起止时间只能选一种。');
    const start = localDayStart(day, timeZone);
    check(start, '请填写有效的日期（YYYY-MM-DD）。');
    const tomorrow = new Date(Date.parse(day + 'T00:00:00Z') + 86400_000).toISOString().slice(0, 10);
    return { start: start.ms, end: localDayStart(tomorrow, timeZone).ms };
}
function positionOf(cursor, fingerprint) {
    if (cursor === undefined)
        return;
    let saved;
    try {
        saved = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    }
    catch { }
    check(saved && saved.query === fingerprint && Number.isFinite(saved.at) && Number.isFinite(saved.until) && typeof saved.id === 'string', '这个游标与当前翻看条件不匹配，请从第一页重新翻看。');
    return saved;
}
const unavailableOccasion = (value) => value === evidenceOccasions.tv || value === evidenceOccasions.envelope;
function* admittedDialogue(runtime, bank, sessionIds) {
    const store = runtime.store;
    for (const sessionId of new Set(sessionIds)) {
        if (store.get('memory-session', sessionId)?.workspaceId !== bank)
            continue;
        for (const id of store.get('native-session-sources', sessionId) ?? []) {
            const source = store.get('source', id);
            if (!source || (source.origin !== 'owner_statement' && source.origin !== 'model_interpretation'))
                continue;
            const work = store.get('memory-source-work', id);
            if (work?.workspaceId !== bank)
                continue;
            const state = store.get('memory-ack', id) ? 'acknowledged' : work.state === 'queued' ? 'queued' : 'unknown';
            yield { id, sessionId, source, state };
        }
    }
}
/** The owner's existing archive search still uses a text query and character
 * offsets. It shares the original admission check with the companion's browse. */
export async function searchArchiveDialogue(runtime, bank, sessionIds, input, validate, captureQueued) {
    const { query, limit: rows } = normalizeFind({ query: input.query }, input.timeZone);
    const { offset, limit: chars } = normalizeRead({ ref: 'dialogue', offset: input.offset });
    if (input.day !== undefined)
        check(localDayStart(input.day, input.timeZone), 'Invalid local day');
    const candidates = [], queued = [];
    let coverage = 'eligible';
    for (const { id, sessionId, source, state } of admittedDialogue(runtime, bank, sessionIds)) {
        const time = formatLocalTime(new Date(source.recordedAt), input.timeZone);
        if ((input.day && time.slice(0, 10) !== input.day) || (query && !source.text.includes(query)))
            continue;
        if (state === 'queued')
            queued.push(id);
        else if (state !== 'acknowledged') {
            coverage = 'partial';
            continue;
        }
        candidates.push({ id, sessionId, time: source.recordedAt, role: source.origin === 'owner_statement' ? 'user' : 'assistant', text: source.text });
    }
    if (queued.length)
        await captureQueued(queued);
    candidates.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
    const items = [];
    let position = 0, length = 0, nextOffset;
    for (const line of candidates) {
        const decision = await validate([line.id]);
        if (decision !== 'eligible') {
            if (decision === 'unknown')
                coverage = 'partial';
            continue;
        }
        const points = clip(line.text);
        if (offset >= position + points.length) {
            position += points.length;
            continue;
        }
        const start = Math.max(0, offset - position);
        if (items.length === rows || length === chars) {
            nextOffset = position + start;
            break;
        }
        const end = Math.min(points.length, start + chars - length);
        items.push({ ...line, time: formatLocalTime(new Date(line.time), input.timeZone), text: points.slice(start, end).join('') });
        length += end - start;
        if (end < points.length) {
            nextOffset = position + end;
            break;
        }
        position += points.length;
    }
    check(await validate(items.map(line => line.id)) === 'eligible', 'Dialogue sources changed during the read');
    return { items, nextOffset, coverage };
}
function references(ids) {
    const hashes = [...new Set(ids)].map(id => [id, digest(id).slice(7)]).sort((a, b) => a[1].localeCompare(b[1], 'en'));
    const refs = new Map();
    for (let index = 0; index < hashes.length; index++) {
        const [id, hash] = hashes[index];
        let length = 8;
        while (length < hash.length && [hashes[index - 1], hashes[index + 1]].some(pair => pair?.[1].startsWith(hash.slice(0, length))))
            length++;
        refs.set(id, hash.slice(0, length));
    }
    return refs;
}
/** Read admitted originals from Core. The owning Bank checks the candidates
 * and rechecks the exact page immediately before any source text is released. */
export async function browseMemory(runtime, bank, input, timeZone, reader) {
    const { what = browseKinds[0], speaker, occasion, cursor } = input;
    check(browseKinds.some(value => value === what), '请选择翻看原话或情节。');
    const originals = what === browseKinds[0];
    check(originals || (speaker === undefined && occasion === undefined), '说话人和场合只用于翻看原话。');
    const { start, end } = windowOf(input, timeZone);
    const fingerprint = digest([bank, timeZone, what, String(start), String(end), speaker ?? '', occasion ?? '']);
    const after = positionOf(cursor, fingerprint);
    const matches = (row) => row.at < end && row.until >= start && (!after || compare(row, after) > 0)
        && (speaker === undefined || row.speaker === speaker) && (occasion === undefined || row.occasion === occasion);
    let withheld = false;
    let candidates = [];
    if (originals) {
        const active = reader.sessions();
        if (!active)
            return unavailableBrowse;
        const refs = references(runtime.store.all('memory-source-work')
            .filter(work => work.workspaceId === bank).map(work => work.sourceId));
        const queued = new Set(), seen = new Set();
        for (const { id, sessionId, source, state } of admittedDialogue(runtime, bank, active)) {
            if (seen.has(id) || !refs.has(id))
                continue;
            seen.add(id);
            if (unavailableOccasion(source.occasion) || !source.text.trim())
                continue;
            const speaking = source.origin === 'owner_statement' ? browseSpeakers[0] : browseSpeakers[1];
            const at = Date.parse(source.recordedAt);
            const row = { id, at, until: at, text: source.text, occasion: source.occasion ?? evidenceOccasions.unknown,
                speaker: speaking, ref: refs.get(id), sessionId, dependencies: { sources: [{ id, revision: '1' }], memories: [] } };
            if (!matches(row))
                continue;
            if (!source.occasion && speaking === browseSpeakers[1] && !source.rootSourceIds.some(root => runtime.store.get('source', root)?.origin === 'owner_statement')) {
                withheld = true;
                continue;
            }
            if (state === 'queued')
                queued.add(id);
            else if (state !== 'acknowledged') {
                withheld = true;
                continue;
            }
            candidates.push(row);
        }
        if (queued.size)
            try {
                await reader.capture([...queued]);
            }
            catch {
                withheld = true;
            }
    }
    else {
        let written;
        try {
            written = await reader.episodes();
        }
        catch {
            return unavailableBrowse;
        }
        candidates = written.map(row => ({
            id: row.id, text: row.text, at: Date.parse(row.time.from), until: Date.parse(row.time.to),
            occasion: row.time.occasion ?? evidenceOccasions.unknown, dependencies: row.dependencies,
        })).filter(matches);
    }
    candidates.sort(compare);
    const survivors = [];
    let chars = 0, more = false;
    for (let index = 0; index < candidates.length && !more; index += maxRows) {
        const batch = candidates.slice(index, index + maxRows);
        const decisions = await reader.validate(batch.map(({ id, dependencies }) => ({ key: id, ...dependencies })));
        for (const row of batch) {
            if (decisions[row.id] !== 'eligible') {
                if (decisions[row.id] !== 'ineligible')
                    withheld = true;
                continue;
            }
            const length = Math.min(clip(row.text).length, maxChars);
            if (survivors.length === maxRows || survivors.length && chars + length > maxChars) {
                more = true;
                break;
            }
            survivors.push(row);
            chars += length;
        }
    }
    const final = await reader.validate(survivors.map(({ id, dependencies }) => ({ key: id, ...dependencies })));
    const sessions = originals ? new Set(reader.sessions() ?? []) : undefined;
    const lines = survivors.flatMap(row => {
        if (final[row.id] !== 'eligible' || (row.sessionId && !sessions?.has(row.sessionId))) {
            if (final[row.id] !== 'ineligible')
                withheld = true;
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
    if (!lines.length)
        lines.push(empty);
    if (more && tail) {
        const next = Buffer.from(JSON.stringify({ at: tail.at, until: tail.until, id: tail.id, query: fingerprint })).toString('base64url');
        lines.push(`（还有更多，cursor=${next}）`);
    }
    else if (lines[0] !== empty)
        lines.push('（已到末尾）');
    if (withheld)
        lines.push(partial);
    return lines.join('\n');
}
//# sourceMappingURL=browse.js.map