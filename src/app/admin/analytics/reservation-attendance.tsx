'use client';

import { Card } from '@/components/ui/primitives';
import { formatDateOnlyLabel } from '@/services/analytics/logic';
import type { aggregateReservationAttendance } from '@/services/analytics/reservation-attendance';

const percent = (rate: number | null) => rate === null ? '—' : (rate * 100).toFixed(1) + '%';

export function ReservationAttendance({ report }: { report: ReturnType<typeof aggregateReservationAttendance> }) {
  return (
    <Card className="space-y-4 p-6">
      <div>
        <h2 className="text-sm font-semibold text-[#171717]">Reservation attendance</h2>
        <p className="mt-1 text-xs text-[#525252]">
          Reservations by their booked date; walk-ins are not included. The no-show rate compares no-shows
          with parties that came, and leaves out cancelled and undecided reservations.
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {[
          ['Reservations', report.total], ['Arrived or seated', report.attended], ['No-shows', report.noShows],
          ['Cancelled', report.cancelled], ['Undecided', report.open], ['No-show rate', percent(report.noShowRate)],
        ].map(([label, value]) => <div key={label} className="rounded-lg bg-[#f4f4f5] p-3">
          <p className="text-xs text-[#525252]">{label}</p>
          <p className="mt-1 text-lg font-medium tabular-nums">{value}</p>
        </div>)}
      </div>
      {!report.total && <p className="text-sm text-[#525252]">No reservations in this range.</p>}
      {report.total > 0 && <details className="rounded-lg border border-[#171717]/10 p-3">
        <summary className="cursor-pointer text-sm font-medium">By reservation date</summary>
        <div className="overflow-x-auto">
          <table className="mt-3 w-full text-left text-xs">
            <caption className="sr-only">Reservation attendance by date</caption>
            <thead><tr>{['Date', 'Reservations', 'Arrived or seated', 'No-shows', 'Cancelled', 'No-show rate'].map(h =>
              <th key={h} scope="col" className="py-2 pr-3">{h}</th>)}</tr></thead>
            <tbody>{report.byDate.map(day => <tr key={day.date} className="border-t border-[#171717]/8">
              <th scope="row" className="py-2 pr-3 font-medium">{formatDateOnlyLabel(day.date)}</th>
              <td>{day.total}</td><td>{day.attended}</td><td>{day.noShows}</td><td>{day.cancelled}</td>
              <td>{percent(day.noShowRate)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </details>}
    </Card>
  );
}
