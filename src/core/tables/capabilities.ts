import type { CapabilityId, ModuleId } from '../../contracts/common.js';
import type { CapabilityRegistration, TableRegistration } from '../../contracts/tables.js';
import { RegistrationTable } from './registry.js';

const capabilityIds = {
  'core.conversation': true,
  'memory.lifecycle': true,
  'memory.records': true,
  'memory.withdrawals': true,
  'life.pursuits': true,
  'life.economy': true,
  'emotion.expression': true,
  'desktop.presentation': true,
  'desktop.body': true,
  'desktop.room': true,
  'content.bilibili': true,
  'voice.speech': true,
  'console.operations': true,
} satisfies Record<CapabilityId, true>;

const moduleIds = {
  core: true,
  emotion: true,
  memory: true,
  life: true,
  desktop: true,
  bilibili: true,
  voice: true,
  console: true,
} satisfies Record<ModuleId, true>;

export class CapabilityTable {
  private readonly table = new RegistrationTable<CapabilityRegistration>({ order: row => row.order });

  register(row: CapabilityRegistration): TableRegistration {
    if (!Object.hasOwn(capabilityIds, row.id)) throw new Error(`Unknown capability id: ${row.id}`);
    if (!Object.hasOwn(moduleIds, row.owner)) throw new Error(`Unknown capability owner: ${row.owner}`);
    return this.table.register(row.id, { ...row, status: row.status.bind(row) });
  }

  list(): CapabilityRegistration[] {
    return this.table.entries().map(({ value, lease }) => ({
      ...value,
      status: lease.guard(() => {
        const status = value.status();
        lease.assertCurrent();
        return status;
      }),
    }));
  }
}
