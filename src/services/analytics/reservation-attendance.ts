import { dateOnlyInTimeZone } from './logic';

export type ReservationAttendanceRow = { status: string; attendanceStatus: string | null; startsAt: string };

type Counts = { total: number; attended: number; noShows: number; cancelled: number; open: number };
const emptyCounts = (): Counts => ({ total: 0, attended: 0, noShows: 0, cancelled: 0, open: 0 });

function add(counts: Counts, row: ReservationAttendanceRow) {
  counts.total += 1;
  if (row.status === 'NO_SHOW') counts.noShows += 1;
  else if (row.status === 'CANCELLED') counts.cancelled += 1;
  else if (row.status === 'SEATED' || row.attendanceStatus === 'ARRIVED') counts.attended += 1;
  else counts.open += 1;
}

// Cancelled and undecided reservations say nothing about whether guests turn
// up, so the rate only compares no-shows with parties that came.
const withRate = (counts: Counts) => {
  const decided = counts.attended + counts.noShows;
  return { ...counts, noShowRate: decided === 0 ? null : counts.noShows / decided };
};

export function aggregateReservationAttendance(rows: ReservationAttendanceRow[], timeZone: string) {
  const totals = emptyCounts();
  const dates = new Map<string, Counts>();
  for (const row of rows) {
    const date = dateOnlyInTimeZone(new Date(row.startsAt), timeZone);
    const day = dates.get(date) ?? emptyCounts();
    add(totals, row);
    add(day, row);
    dates.set(date, day);
  }
  return {
    ...withRate(totals),
    byDate: [...dates].sort(([a], [b]) => a.localeCompare(b)).map(([date, counts]) => ({ date, ...withRate(counts) })),
  };
}
