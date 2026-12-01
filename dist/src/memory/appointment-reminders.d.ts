import { type CoreStore } from '../core/storage.js';
export interface AppointmentReference {
    rootId: string;
    when: string;
}
type AppointmentReminder = AppointmentReference & {
    state: 'delivered' | 'missed';
    at: number;
};
export declare const appointmentTime: (at: string, zone: string) => string;
export declare const appointmentKey: ({ rootId, when }: AppointmentReference) => string;
export declare function appointmentSettled(store: CoreStore, appointment: AppointmentReference): boolean;
export declare function recordAppointment(store: CoreStore, appointment: AppointmentReference, state: AppointmentReminder['state']): void;
export {};
