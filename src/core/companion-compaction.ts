// Adapted from @deepseek-ai/dsh-compaction-basic 0.2.2-rc.5, src/{index,config,summarizer}.ts.
// Copyright (c) 2026 DeepSeek, MIT. See THIRD_PARTY_NOTICES.md.
import {BasicCompactionEngine} from '@deepseek-ai/dsh-compaction-basic';
import type {Agent} from '@deepseek-ai/dsh-agent';
import {BlockAssembler, LlmError, contentHasImage, type ContentBlock, type GenerateOptions, type Message, type ToolSchema} from '@deepseek-ai/dsh-llm';

import {digest, type CoreStore} from './storage.js';
import {sameHomeBinding} from './home-binding.js';
import type {} from './plugin.js';

export const COMPANION_TEMPLATE = 'companion-1';
const receiptKind = 'companion-compaction-template';
interface TemplateReceipt {template: string; contentDigest: string}

export function companionSummaryText(parts: readonly ContentBlock[]) {
  return parts.filter(part => part.type === 'text').map(part => part.text).join('\n');
}

export function readCompanionTemplate(store: CoreStore, sessionId: string, compactionId: string, content: string) {
  const receipt = store.get<TemplateReceipt>(receiptKind, digest([sessionId, compactionId]));
  if (receipt?.template === COMPANION_TEMPLATE && receipt.contentDigest === digest(content)) return COMPANION_TEMPLATE;
}

function openTransaction(session: Agent['session']) {
  const ended = new Set<string>();
  const events = session.snapshotEvents();
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.type === 'compaction/end') ended.add(event.data.compactionId);
    if (event.type === 'compaction/start' && !ended.has(event.data.compactionId)) return event.data.compactionId;
  }
  throw Error('Missing open compaction transaction');
}

const instruction = `现在请把上面的对话整理成一份接续记录，让之后的我能接着聊下去，不丢掉要紧的事。

按下面的结构输出 Markdown：每一节都保留，按顺序；用简短条目，不写大段；某一节没有内容就写「（无）」。

## 正在聊的事
- 主人和其他说话人这段时间想要什么、在意什么；措辞要紧的地方逐字引用

## 谁说了什么
- 每条要紧的话都写明是谁说的：主人写「主人」，其他人写名字或身份，我说的写「我」

## 我做了什么、答应了什么
- 我实际做过的事和工具结果；答应了还没做完的事

## 我的感受
- 这段对话里我的心情、我和主人之间有什么变化

## 接下来
- 紧接最近一句话，我下一步要做的一件事，或「（无）」

## 要记住的细节
- 主人的偏好和纠正、约定的时间、名字、数字、文件路径、原话

规则：
- 用中文、第一人称写：「我」就是我自己；提到主人时明确写主人，不用「他」「她」代称；提到别人也写明是谁。
- 只写对话里真实发生的事，不编造；主人的纠正和明确要求要如实记下。
- 不提这次整理，也不说上下文被压缩过。
- 只输出这份记录，不调用工具，也不做别的事。
- 如果上面已经有 <compacted-summary> 块，那是之前的记录：仍然成立的保留，过时的删掉，把新内容并进同一份记录，结构不变。`;

export class CompanionCompactionEngine extends BasicCompactionEngine {
  protected override async summarize(
    input: {readonly messages: readonly Message[]; readonly tools?: readonly ToolSchema[]},
    agent: Agent,
    signal?: AbortSignal,
  ) {
    const compactionId = openTransaction(agent.session);
    const core = this.ctx.get('petCore');
    const world = this.ctx.get('petWorld');
    const binding = core?.workspace.homeScope();
    if (!core || !binding || world?.sessionStatus(agent.session)?.state !== 'ready') throw Error('伙伴压缩缺少有效的工作区绑定');
    const latest = agent.session.requestHeader()?.config;
    const fallback = agent.options.provider && agent.options.model
      ? {provider: agent.options.provider, model: agent.options.model} : undefined;
    const route = latest?.provider && latest.model ? latest : fallback;
    // Pressure and retention are already resolved by BasicCompactionEngine.
    // Resolve the summary-specific fields of the same exact-target policy.
    const override = this.config.modelPolicies.find(p => p.provider === route?.provider && p.model === route?.model);
    const provider = override?.summarizationProvider ?? this.config.summarizationProvider;
    const model = override?.summarizationModel ?? this.config.summarizationModel;
    const target = provider ? {provider, model} : latest ?? fallback;
    if (!target) throw Error('No provider/model available for summarization');
    const maxTokens = override?.maxTokens ?? this.config.maxTokens;
    const options: GenerateOptions = {
      provider: target.provider, model: target.model, maxTokens, sessionId: agent.session.id,
      purpose: 'compaction', toolHistory: agent.session.toolHistory(),
      messages: [...input.messages, {role: 'user', content: [{type: 'text', text: instruction}]}],
      ...(input.tools === undefined ? {} : {tools: [...input.tools]}),
      ...(signal === undefined ? {} : {signal}),
    };
    const assembler = new BlockAssembler();
    for await (const chunk of this.ctx.llm.stream(options)) assembler.push(chunk);
    const finish = assembler.finish;
    if (finish.kind === 'error' || finish.kind === 'aborted') {
      const {failure} = finish;
      throw new LlmError(failure.message, failure.code, {
        cause: failure,
        ...(failure.status === undefined ? {} : {status: failure.status}),
        ...(failure.providerRetryAfterMs === undefined ? {} : {providerRetryAfterMs: failure.providerRetryAfterMs}),
        ...(failure.requestId === undefined ? {} : {requestId: failure.requestId}),
        ...(failure.offloadImages === undefined ? {} : {offloadImages: failure.offloadImages}),
      });
    }
    if (finish.kind === 'max-tokens')
      throw Object.assign(new Error('summarization truncated at the token cap (incomplete checkpoint)'), {code: 'MAX_TOKENS'});
    const rawOutput = assembler.blocks();
    if (contentHasImage(rawOutput)) throw new LlmError('compaction summary cannot contain image output', 'UNSUPPORTED_CONTENT');
    const summary = rawOutput.filter(block => block.type === 'text');
    if (!summary.some(block => block.text.trim())) throw Error('summarization produced no text summary content');
    signal?.throwIfAborted();
    if (!sameHomeBinding(core.workspace.homeScope(), binding) || world.sessionStatus(agent.session)?.state !== 'ready')
      throw Error('伙伴压缩期间工作区已切换');
    const store = core.workspace.runtime.store;
    store.transaction(() => store.put(receiptKind, digest([agent.session.id, compactionId]),
      {template: COMPANION_TEMPLATE, contentDigest: digest(companionSummaryText(summary))}));
    return {summary, rawOutput, llmStreamCall: true as const, provider: target.provider, model: target.model, maxTokens,
      ...(assembler.usage === undefined ? {} : {usage: assembler.usage})};
  }
}
