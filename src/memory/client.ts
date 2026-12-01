import { fileURLToPath, pathToFileURL } from 'node:url';
import { isAbsolute, join, relative, sep } from 'node:path';
import { existsSync, lstatSync } from 'node:fs';

export interface MemoryConfig { dataDir: string; python: string; serviceEntry?: string; runtimeRoot?: string }
export function memoryDirectory(config: MemoryConfig, workspacePath: string, useConfiguredDirectory: boolean): string {
  const configured = relative(workspacePath, config.dataDir);
  return useConfiguredDirectory && configured && configured !== '..' && !configured.startsWith('..' + sep) && !isAbsolute(configured)
    ? config.dataDir : join(workspacePath, '.chatpet', 'data', 'memory');
}
export interface MemoryScope { companionId: string; scopeId: string; bankId: string }
export interface SourceDependency { id: string; revision: string }
export interface Dependencies { sources: SourceDependency[]; memories: SourceDependency[] }
export interface ValidationItem extends Dependencies { key: string }
export type Decision = 'eligible' | 'ineligible' | 'unknown';
export interface RecalledMemory { memory: { id: string; version: number; content: string;
  type?: string; status?: string; epistemic?: string; metadata?: { epistemic?: string; pet_version?: number } }; dependencies: Dependencies;
  conversation?: { sourceId: string; text: string; role?: string }[];
  evidence_quotes?: { sourceId: string; text: string; speaker: string; ref: string }[] }

const eligibilityOperations = new Set(['recall','context','read','written_episodes','written_people','validate','materialize']);

 /** One selected provider/client artifact, not a replacement REST or process host. */
export class MemoryConnection {
  private host: any;
  private client: any;
  private scope?: Readonly<MemoryScope>;
  private directory?: string;
  private transition: Promise<void> = Promise.resolve();
  private withdrawalReady = false;
  withdrawalError?: string;
  private withdrawalMessages: string[] = [];
  constructor(readonly config: MemoryConfig,
    private readonly resumeWithdrawals?: (scope: Readonly<MemoryScope>, assertConnection: () => void) => Promise<string[]>) {
    if (!isAbsolute(config.dataDir) || !isAbsolute(config.python)) throw new Error('Memory paths must be explicitly configured absolute paths');
    if (config.serviceEntry && !isAbsolute(config.serviceEntry)) throw new Error('Memory service entry must be an absolute trusted host path');
  }
  private connected(): boolean {
    const child = this.host?.child;
    return !!(this.client && this.host?.ready && child && !child.killed
      && child.exitCode === null && child.signalCode === null);
  }
  get lifecycle(): 'ready' | 'stopped' | 'unresolved' {
    return this.connected() ? 'ready' : this.host?.child ? 'unresolved' : 'stopped';
  }
  eligibilityEpoch(bankId?: string): object | undefined {
    return this.connected() && this.withdrawalReady && (bankId === undefined || this.scope?.bankId === bankId)
      ? this.scope : undefined;
  }
  assertEligibility(bankId?: string): void {
    this.assertBank(bankId);
    if (!this.eligibilityEpoch(bankId)) throw Error('撤回补做尚未就绪');
  }
  private assertBank(bankId?: string): void {
    if (bankId !== undefined && this.host && this.scope && this.scope.bankId !== bankId)
      throw Object.assign(new Error('Memory workspace changed'), { code: 'STALE_BINDING' });
  }
  takeWithdrawalMessages(bankId: string) {
    if (!this.eligibilityEpoch(bankId)) return [];
    return this.withdrawalMessages.splice(0);
  }
  async start({ companionId, scopeId, bankId }: MemoryScope, workspacePath: string, useConfiguredDirectory: boolean): Promise<void> {
    const directory = memoryDirectory(this.config, workspacePath, useConfiguredDirectory);
    let parent = workspacePath;
    for (const part of relative(workspacePath, directory).split(sep)) {
      parent = join(parent, part);
      if (existsSync(parent) && lstatSync(parent).isSymbolicLink()) throw new Error('Workspace Memory directory contains a symbolic link');
    }
    const snapshot = Object.freeze({ companionId, scopeId, bankId });
    const next = this.transition.then(() => this.open(snapshot, directory));
    this.transition = next.catch(() => {});
    return next;
  }
  private async open(scope: Readonly<MemoryScope>, directory: string): Promise<void> {
    if (this.connected() && directory === this.directory && JSON.stringify(scope) === JSON.stringify(this.scope)) return;
    if (this.host) await this.stop();
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const { MemoryProcessHost } = await import(pathToFileURL(`${root}vendor/mnemosyne/src/memory-process.js`).href);
    const { MemoryClient } = await import(pathToFileURL(`${root}vendor/mnemosyne/src/memory-client.js`).href);
    this.host = new MemoryProcessHost({ serviceRoot: `${root}vendor/mnemosyne/service`, serviceEntry: this.config.serviceEntry ?? `${root}src/memory/main.py`,
      dataDir: directory, python: this.config.python,
      serviceEnv: { CHATPET_MEMORY_SCOPE: JSON.stringify(scope), PYTHONDONTWRITEBYTECODE: '1' } });
    this.scope = scope;
    this.directory = directory;
    this.client = new MemoryClient(await this.host.start({ timeoutMs: 10000 }));
    const client = this.client;
    const assertConnection = () => {
      if (!this.connected() || this.client !== client || this.scope !== scope) throw Error('Memory connection changed');
    };
    if (!this.resumeWithdrawals) { this.withdrawalReady = true; return; }
    void this.resumeWithdrawals(scope, assertConnection).then(messages => {
      assertConnection();
      this.withdrawalMessages = messages;
      this.withdrawalReady = true;
    }).catch(error => {
      if (this.client === client && this.scope === scope) this.withdrawalError = error instanceof Error ? error.message : String(error);
    });
  }
  async call<T>(operation: string, args: Record<string, unknown>, expectedBankId?: string): Promise<T> {
    if (!this.connected() || !this.scope) throw new Error('Memory provider unavailable');
    const requiresEligibility = eligibilityOperations.has(operation);
    if (requiresEligibility) this.assertEligibility(expectedBankId);
    else this.assertBank(expectedBankId);
    const client=this.client,scope=this.scope;
    try {
      const result=await client.request('POST', `/pet/v1/${operation}`, { ...args, scope });
      // A stopped/replaced connection cannot return a late result as the new
      // Bank, including A→B→A where the logical Bank name is equal again.
      if(!this.connected() || this.client!==client || this.scope!==scope)
        throw Object.assign(new Error('Memory connection changed during request'),{code:'STALE_BINDING'});
      if (requiresEligibility) this.assertEligibility(expectedBankId);
      return result;
    }
    catch (error) {
      const detail = (error as { data?: { detail?: unknown } })?.data?.detail;
      if (error instanceof Error && typeof detail === 'string') error.message = `Memory ${operation}: ${detail}`;
      throw error;
    }
  }
  async validate(dependencies: Dependencies, expectedBankId?: string): Promise<Decision> {
    try { return (await this.call<{ decision: Decision }>('validate', { ...dependencies }, expectedBankId)).decision; }
    catch { return 'unknown'; }
  }
  async validateEach(items: readonly ValidationItem[], expectedBankId?: string): Promise<Record<string, Decision>> {
    if (!items.length) return {};
    const response = await this.call<{ decisions: Record<string, Decision> }>('validate', { items }, expectedBankId)
      .catch(() => undefined);
    return Object.fromEntries(items.map(({ key }): [string, Decision] => {
      const decision = response?.decisions?.[key];
      return [key, decision === 'eligible' || decision === 'ineligible' ? decision : 'unknown'];
    }));
  }
  async close(): Promise<void> {
    const next = this.transition.then(() => this.stop());
    this.transition = next.catch(() => {});
    return next;
  }
  private async stop(): Promise<void> {
    this.withdrawalReady = false;
    this.withdrawalError = undefined;
    this.withdrawalMessages = [];
    this.client = undefined;
    if (this.host && (await this.host.stop()).state !== 'stopped') throw new Error('Memory owned child remains unresolved');
    this.host = undefined;
  }
}
