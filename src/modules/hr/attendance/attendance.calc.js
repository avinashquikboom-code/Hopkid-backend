/** The rules of attendance, without the database. */
const { eachDay, monthRange, momentOf, weekdayOf } = require('../shared/day');

const ALL_WEEK_BUT_SUNDAY = [1, 2, 3, 4, 5, 6];
const DEFAULT_SHIFT = { start_time: '10:00', end_time: '19:00', working_days: ALL_WEEK_BUT_SUNDAY, grace_minutes: 15, break_minutes: 60 };

/** Metres between two points on the earth. */
function distanceMetres(a, b) {
  const rad = (deg) => (deg * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return Math.round(2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h))));
}

/** The shift that counts on a day. The assignment that began last wins. */
function shiftOn(assignments, day, fallback = DEFAULT_SHIFT) {
  const current = (assignments || [])
    .filter((a) => a.from_day <= day && (!a.to_day || a.to_day >= day))
    .sort((a, b) => (a.from_day === b.from_day ? b.id - a.id : a.from_day < b.from_day ? 1 : -1))[0];
  return current?.shift || fallback;
}

/** Start and end of a shift on a day. A shift that ends before it starts runs into the next morning. */
function shiftWindow(day, shift) {
  const overnight = shift.end_time <= shift.start_time;
  return { start: momentOf(day, shift.start_time), end: momentOf(day, shift.end_time, overnight ? 1 : 0) };
}

const isLate = (checkIn, day, shift) => new Date(checkIn).getTime() > shiftWindow(day, shift).start.getTime() + (shift.grace_minutes || 0) * 60000;

/** Seconds of the breaks that lie inside a window. An open break counts up to the end of the window. */
const breakSeconds = (breaks, from, to) =>
  (breaks || []).reduce((sum, b) => {
    const start = Math.max(new Date(b.start_at).getTime(), from);
    const end = Math.min(b.end_at ? new Date(b.end_at).getTime() : to, to);
    return sum + Math.max(0, Math.floor((end - start) / 1000));
  }, 0);

function workedSeconds({ checkIn, checkOut, breaks }) {
  if (!checkIn || !checkOut) return 0;
  const [from, to] = [new Date(checkIn).getTime(), new Date(checkOut).getTime()];
  return Math.max(0, Math.floor((to - from) / 1000) - breakSeconds(breaks, from, to));
}

/** What a day counts as once the person has left. */
function statusAfter(seconds, { full_day_hours: full, half_day_hours: half }) {
  if (seconds < half * 3600) return 'ABSENT';
  return seconds < full * 3600 ? 'HALF_DAY' : 'PRESENT';
}

/** Work before the shift began and after it ended, without the breaks taken then. */
function overtimeOf({ day, checkIn, checkOut, breaks, shift }) {
  if (!checkIn || !checkOut) return { before: 0, after: 0, total: 0 };
  const { start, end } = shiftWindow(day, shift);
  const [came, left] = [new Date(checkIn).getTime(), new Date(checkOut).getTime()];
  const minutes = (from, to) => (to > from ? Math.max(0, Math.floor((to - from - breakSeconds(breaks, from, to) * 1000) / 60000)) : 0);
  const before = minutes(came, Math.min(left, start.getTime()));
  const after = minutes(Math.max(came, end.getTime()), left);
  return { before, after, total: before + after };
}

const WORKED = new Set(['PRESENT', 'HALF_DAY']);
const UNPAID_TYPES = new Set(['UNPAID']);
/** Paid on every day, whatever the limit of paid days in a month is. */
const FULLY_PAID_TYPES = new Set(['MATERNITY', 'PATERNITY']);

/**
 * Puts every day of a month into exactly one group, so that nothing is paid or deducted twice.
 * units is the part of a day's pay that is earned. A holiday comes before a weekly off, and
 * neither is ever an absence.
 */
function classifyMonth({ year, month, today, joiningDay, records = [], leaves = [], holidays = [], assignments = [], defaultShift = DEFAULT_SHIFT, paidLeaveCap = 4 }) {
  const { from, to, length } = monthRange(year, month);
  const byDay = new Map(records.map((r) => [r.day, r]));
  const holidayNames = new Map(holidays.map((h) => [h.day, h.name]));
  const approved = leaves.filter((l) => l.status === 'APPROVED');
  const totals = {
    calendar_days: length, working_days: 0, present: 0, half_days: 0, absent: 0, paid_leave: 0, unpaid_leave: 0, holidays: 0, weekly_offs: 0,
    holidays_worked: 0, weekly_offs_worked: 0, not_joined: 0, upcoming: 0, late: 0, half_days_unpaid: 0, unpaid_days: 0,
  };
  let paidLeft = paidLeaveCap;

  const days = eachDay(from, to).map((day) => {
    const record = byDay.get(day);
    const shift = shiftOn(assignments, day, defaultShift);
    const holiday = holidayNames.get(day);
    const weeklyOff = !(shift.working_days || ALL_WEEK_BUT_SUNDAY).includes(weekdayOf(day));
    const open = Boolean(record?.check_in && !record.check_out && day === today);
    const worked = Boolean(record) && (WORKED.has(record.status) || open);
    const leave = approved.find((l) => l.from_day <= day && day <= l.to_day);
    const seconds = record?.check_in && record.check_out ? Math.max(0, Math.round((new Date(record.check_out) - new Date(record.check_in)) / 1000) - (record.break_seconds || 0)) : 0;
    const base = { day, check_in: record?.check_in ?? null, check_out: record?.check_out ?? null, worked_seconds: seconds, is_late: Boolean(record?.is_late), is_remote: Boolean(record?.is_remote) };
    const put = (status, units, extra = {}) => ({ ...base, status, units, ...extra });

    if (joiningDay && day < joiningDay && !worked) {
      totals.not_joined += 1;
      return put('NOT_JOINED', 0);
    }
    if (holiday || weeklyOff) {
      const key = holiday ? 'holidays' : 'weekly_offs';
      if (worked) totals[`${key}_worked`] += 1;
      else totals[key] += 1;
      return put(`${holiday ? 'HOLIDAY' : 'WEEKLY_OFF'}${worked ? '_WORKED' : ''}`, 1, { label: holiday });
    }

    totals.working_days += 1;
    if (worked && record.is_late) totals.late += 1;
    const takeLeave = (size) => {
      const isFull = FULLY_PAID_TYPES.has(leave.type);
      const paid = UNPAID_TYPES.has(leave.type) ? 0 : isFull ? size : Math.min(size, paidLeft);
      if (!isFull) paidLeft -= paid;
      totals.paid_leave += paid;
      totals.unpaid_leave += size - paid;
      totals.unpaid_days += size - paid;
      return paid;
    };

    if (leave?.half_day) {
      const paid = takeLeave(0.5);
      if (worked) {
        totals.half_days += 1;
        return put('HALF_DAY_LEAVE', paid + 0.5, { leave_type: leave.type });
      }
      if (day > today) {
        totals.upcoming += 0.5;
        totals.unpaid_days += 0.5;
        return put('HALF_DAY_LEAVE', paid, { leave_type: leave.type });
      }
      totals.absent += 0.5;
      totals.unpaid_days += 0.5;
      return put('HALF_DAY_LEAVE', paid, { leave_type: leave.type });
    }
    if (worked && (record.status === 'PRESENT' || open)) {
      totals.present += 1;
      return put('PRESENT', 1);
    }
    if (worked) {
      totals.half_days += 1;
      totals.half_days_unpaid += 1;
      totals.unpaid_days += 0.5;
      return put('HALF_DAY', 0.5);
    }
    if (leave) {
      const paid = takeLeave(1);
      return put(paid === 1 ? 'PAID_LEAVE' : paid > 0 ? 'PART_PAID_LEAVE' : 'UNPAID_LEAVE', paid, { leave_type: leave.type });
    }
    if (day > today || (day === today && !record)) {
      totals.upcoming += 1;
      totals.unpaid_days += 1;
      return put('UPCOMING', 0);
    }
    totals.absent += 1;
    totals.unpaid_days += 1;
    return put('ABSENT', 0);
  });

  return { from, to, days, totals };
}

module.exports = { DEFAULT_SHIFT, distanceMetres, shiftOn, shiftWindow, isLate, breakSeconds, workedSeconds, statusAfter, overtimeOf, classifyMonth };
