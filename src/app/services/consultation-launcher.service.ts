import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { Observable, of, throwError } from 'rxjs';
import { catchError, map, switchMap, tap } from 'rxjs/operators';
import { AppointmentsService, Appointment } from '@/services/appointments.service';
import { ConsultationService } from '@/services/consultation.service';

/**
 * Start or resume the consultation of an appointment, then open it.
 * Shared by the Appointments page and the Patient profile (2026-11-30).
 *
 * Before: the Appointments page only set status "in-progress" (nothing opened,
 * and the button disappeared), and the Patient profile used the SIGNED-IN
 * user's doctorId, which is empty for an admin, so the consultation was refused.
 * The doctor always comes from the appointment itself.
 */
@Injectable({ providedIn: 'root' })
export class ConsultationLauncherService {
    private appointments = inject(AppointmentsService);
    private consultations = inject(ConsultationService);
    private router = inject(Router);

    /** Emits the consultation id after navigating to it. */
    open(appt: Appointment): Observable<string> {
        // Already linked → resume, never create a duplicate.
        if (appt.encounterId) {
            this.router.navigate(['/consultation', appt.encounterId]);
            return of(appt.encounterId);
        }
        if (!appt.doctorId) return throwError(() => new Error('This appointment has no doctor.'));

        const markInProgress$ = appt.status === 'in-progress'
            ? of(null)
            : this.appointments.startConsultation(appt.appointmentId).pipe(catchError(() => of(null)));

        return markInProgress$.pipe(
            switchMap(() => this.consultations.createConsultation({
                patientId: String(appt.patientId).replace(/^PATIENT#/, ''),
                patientName: appt.patientName,
                doctorId: appt.doctorId,
                doctorName: appt.doctorName,
                appointmentId: appt.appointmentId
            })),
            map((c: any) => c?.consultationId || c?.examId || String(c?.PK || '').replace(/^EXAM#/, '')),
            tap((id) => {
                if (!id) return;
                appt.encounterId = id;
                appt.status = 'in-progress';
                this.appointments.linkEncounter(appt.appointmentId, id).subscribe({ error: () => {} });
                this.router.navigate(['/consultation', id]);
            })
        );
    }
}
