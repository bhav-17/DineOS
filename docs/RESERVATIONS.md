# Reservations and waitlist

Open **Reservations** in the admin or floor portal. Staff with the floor order-update permission can manage the selected restaurant's schedule. The date filter uses the restaurant's configured timezone. Contact details and notes are visible to these staff in the booking editor and are never included in public dining responses.

## Allocation and seating

- Reservations require one active table with sufficient capacity. Table combinations are not supported.
- Pending, confirmed and seated reservations hold the table for their requested duration. Windows are half-open, so adjacent bookings are allowed. Cancelled and no-show bookings release their holds.
- Walk-ins enter the waitlist at the current time. They do not hold a table until staff seat them. Staff select one table and a dining session is opened. Existing active sessions prevent seating.
- A walk-in's estimated duration is checked against upcoming reservations when seating. Active sessions have no reliable end time, so future bookings can be made while a table is occupied. Staff must close the session before seating another party. Existing QR dining sessions can still be opened through the normal dining workflow.
- Reservation windows must fit within configured opening hours. Overnight hours are supported when the closing time is earlier than the opening time. Equal times and invalid hours are treated as closed. Local times in daylight-saving gaps are rejected. Ambiguous times use PostgreSQL's timezone conversion choice.
- Reservations progress from pending to confirmed, then seated or no-show. Waiting parties can be seated, cancelled or marked no-show. Terminal bookings cannot be edited.

## Attendance and no-shows

Owners, managers and waiters can record three attendance decisions. Each one saves the staff member and time on the booking and adds a `BOOKING_ARRIVED`, `BOOKING_NO_SHOW` or `BOOKING_CANCELLED` entry to the staff audit log, without guest details.

| Decision | Allowed from | Not allowed |
| --- | --- | --- |
| Arrived | Confirmed reservations, from 12 hours before the start time | Pending reservations, walk-ins, a party that already arrived |
| No-show | Confirmed reservations after their start time, waiting walk-ins | Pending, arrived, seated, cancelled or already no-show bookings |
| Cancelled | Pending or confirmed reservations, including arrived ones, and waiting walk-ins | Seated, cancelled or no-show bookings |

- An arrived reservation stays confirmed and keeps its table hold until it is seated. Its time can no longer be changed.
- The booking row is locked for each decision. When two staff members act on one booking at the same time, the second request is checked against the first one's result.
- **No-show history** on the reservations page lists no-shows for all dates. Bookings closed before this feature show "Not recorded" because the staff member is unknown.
- **Analytics** shows reservation attendance by booked date. The no-show rate is no-shows divided by no-shows plus parties that arrived or were seated.
- Recording attendance never changes orders or payments. Penalties and deductions are not supported.

## Deployment and verification

Apply `supabase/migrations/00008_reservations_waitlist.sql` before deploying the application. Attendance tracking also needs `docs/pending-migrations/reservation_attendance.sql`, which has no version yet (see issue #85). The booking transaction locks the destination table and checks overlapping holds before writing. The existing unique active-session index protects seating against concurrent session creation.

Run `npm test` for booking route and in-process PostgreSQL transaction tests. The transaction tests use a minimal schema fixture; apply the migration to a staging Supabase project to verify deployment against the full schema.
