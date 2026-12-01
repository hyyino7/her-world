import {formatLocalTime} from '#dsh-world/timeContext';
import {digest, type CoreStore} from '../core/storage.js';

const kind = 'appointment-reminder';
export interface AppointmentReference {rootId: string; when: string}
type AppointmentReminder = AppointmentReference & {state: 'delivered' | 'missed'; at: number};

export const appointmentTime = (at: string, zone: string) => formatLocalTime(new Date(at), zone).slice(0,19).replace('T', ' ');
export const appointmentKey = ({rootId, when}: AppointmentReference) => digest([rootId, when]);

export function appointmentSettled(store: CoreStore, appointment: AppointmentReference): boolean {
  return store.get(kind, appointmentKey(appointment)) !== undefined;
}

export function recordAppointment(store: CoreStore, appointment: AppointmentReference, state: AppointmentReminder['state']) {
  const {rootId, when} = appointment;
  store.transaction(() => {
    if (!appointmentSettled(store, appointment))
      store.put(kind, appointmentKey(appointment), {rootId, when, state, at:Date.now()} satisfies AppointmentReminder);
  });
}
