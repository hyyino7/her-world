import { formatLocalTime } from '#dsh-world/timeContext';
import { digest } from '../core/storage.js';
const kind = 'appointment-reminder';
export const appointmentTime = (at, zone) => formatLocalTime(new Date(at), zone).slice(0, 19).replace('T', ' ');
export const appointmentKey = ({ rootId, when }) => digest([rootId, when]);
export function appointmentSettled(store, appointment) {
    return store.get(kind, appointmentKey(appointment)) !== undefined;
}
export function recordAppointment(store, appointment, state) {
    const { rootId, when } = appointment;
    store.transaction(() => {
        if (!appointmentSettled(store, appointment))
            store.put(kind, appointmentKey(appointment), { rootId, when, state, at: Date.now() });
    });
}
//# sourceMappingURL=appointment-reminders.js.map