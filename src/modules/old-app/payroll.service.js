/** Salaries in the shapes of the old app. The sums are those of modules/hr/payroll. */
const { crm } = require('../../database');
const { money } = require('../../common/utils/documentNumber');
const { dayWise } = require('../hr/payroll/payroll.service');
const { PARTS, rupeesInWords } = require('../hr/payroll/payroll.calc');
const { dayOf, monthRange, timeOf } = require('../hr/shared/day');
const { iso } = require('./shared');

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const amountOf = (lines, ...codes) => money((lines || []).filter((line) => codes.includes(line.code)).reduce((sum, line) => sum + line.amount, 0));
const isFinal = (slip) => Boolean(slip);

/** The claims and RKD inside some months: those booked in the payslips, or those an open month would pay. */
async function extrasOf(employeeId, months) {
  const slips = months.filter((m) => m.slip).map((m) => m.slip.id);
  const open = months.find((m) => !m.slip);
  const ids = (model, list) => crm[model].findMany({ where: { employee_id: employeeId, OR: [{ payslip_id: { in: slips } }, { id: { in: list || [] } }] }, orderBy: { id: 'asc' } });
  const [claims, rkd] = await Promise.all([ids('hrExpense', open?.detail.claim_ids), ids('hrRkdRequest', open?.detail.rkd_ids)]);
  return ({ slip }) => ({ claims: claims.filter((row) => row.payslip_id === (slip?.id ?? null)), rkd: rkd.filter((row) => row.payslip_id === (slip?.id ?? null)) });
}

const CATEGORY = { STAY: 'accommodation', SUPPLIES: 'stationery' };
const categoryOf = (code) => CATEGORY[code] || code.toLowerCase();
const label = (word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();

/** The whole slip. The app adds the parts up again, so they always have to give the totals. */
function presentSlip({ slip, detail: d, person }, { year, month }, { claims, rkd }) {
  const { earnings, deductions: taken, additions, attendance: at, extra_days: extra } = d;
  const part = Object.fromEntries(PARTS.map((code) => [code, amountOf(earnings, code)]));
  const each = extra.count ? extra.amount / extra.count : 0;
  const extraHolidayPayout = money(each * at.holidays_worked);
  const extraWeeklyOffPayout = money(extra.amount - extraHolidayPayout);
  const overtimeAmount = amountOf(earnings, 'overtime');
  const commissionEarned = amountOf(additions, 'commission', 'commission_adjustment', 'target_bonus');
  const rkdIncentive = amountOf(additions, 'rkd');
  const expenseReimbursement = amountOf(additions, 'claims');
  const totalReimbursements = money(rkdIncentive + expenseReimbursement);
  const { from, to } = monthRange(year, month);
  const status = slip?.status || 'PENDING';
  const payPeriod = `${MONTHS[month - 1]} ${year}`;
  const allowance = money(part.hra + part.medical + part.travel + part.special);
  const pay = { baseSalary: part.basic, basicSalary: part.basic, hra: part.hra, medicalAllowance: part.medical, travelAllowance: part.travel, travelMedicalAllowance: money(part.medical + part.travel), specialAllowance: part.special, bonus: part.bonus, incentive: part.incentive, allowance, fixedGrossSalary: d.gross, monthlySalary: d.gross, grossEarnings: d.gross, grossSalary: d.gross, extraHolidayPayout, extraWeeklyOffPayout, overtimeAmount, overtimeHours: d.overtime.hours };
  const off = {
    halfDayDeduction: amountOf(taken, 'half_days'), leaveDeduction: amountOf(taken, 'unpaid_leave'), absentDeduction: amountOf(taken, 'absence'), pf: amountOf(taken, 'pf'), esic: amountOf(taken, 'esic'), professionalTax: amountOf(taken, 'professional_tax'), tds: amountOf(taken, 'tds'),
    policyDeductions: amountOf(taken, 'policy'), otherDeductions: amountOf(taken, 'professional_tax', 'tds', 'policy'), advanceDeduction: amountOf(taken, 'advance'), totalDeductions: d.total_deductions,
  };
  const attendance = {
    presentDays: at.present, absentDays: at.absent, halfDays: at.half_days, leaveDays: at.paid_leave + at.unpaid_leave, paidLeaveDays: at.paid_leave, unpaidLeaveDays: at.unpaid_leave, holidayCount: at.holidays, weeklyOffCount: at.weekly_offs, holidayWorkedCount: at.holidays_worked, weeklyOffWorkedCount: at.weekly_offs_worked,
    workingDays: at.working_days, totalCalendarDays: at.calendar_days, dailySalary: d.daily_salary,
  };
  const rkdReferences = rkd.map((row) => row.sale_reference || `RKD-${row.id}`);
  const reimbursements = {
    expenses: claims.map((row) => ({ id: row.id, category: label(categoryOf(row.category)), amount: row.amount, description: row.description })), expenseReimbursement, rkdIncentive, rkdReferences, totalReimbursements,
    rkdRequests: rkd.map((row) => ({ id: row.id, reference: row.sale_reference || `RKD-${row.id}`, amount: row.commission_amount, status: slip?.status === 'PAID' ? 'Credited in Payroll' : 'Approved' })),
  };
  const net = { netSalary: d.net, commission: commissionEarned, totalTakeHomePay: d.take_home, netInWords: rupeesInWords(d.take_home) };
  const rows = [['Total Calendar Days', at.calendar_days], ['Total Scheduled Working Days', at.working_days], ['Weekly Off Days', at.weekly_offs + at.weekly_offs_worked], ['Holidays', at.holidays + at.holidays_worked], ['Days Before Joining', at.not_joined], ['Present Days', at.present], ['Absent Days', at.absent], ['Half Days', at.half_days], ['Paid Leave Days', at.paid_leave], ['Unpaid Leave Days', at.unpaid_leave], ['Remaining Working Days', at.upcoming], ['Overtime Hours', d.overtime.hours]];
  return {
    id: slip?.id ?? 0, employeeId: person.id, employeeCode: person.code, employeeName: person.name, designation: person.designation || 'Staff', department: person.department || 'General', departmentName: person.department || 'General', officeName: person.branch_name || 'Main Office', office: person.branch_name || 'Main Office',
    employee: { id: person.id, employeeCode: person.code, name: person.name, designation: person.designation, department: person.department, office: person.branch_name },
    month, year, payPeriod, period: { month, year, payPeriod, totalDays: at.calendar_days }, totalDays: at.calendar_days, documentId: `HOP-PAY-${person.code}-${from.slice(0, 7).replace('-', '')}`, status, paymentStatus: status, createdAt: iso(slip?.createdAt) || '',
    ...pay, ...off, ...attendance, ...net, deductions: d.total_deductions, deductionsObj: off, earnings: { ...pay, commission: commissionEarned }, summary: { ...net, grossEarnings: d.gross, totalDeductions: d.total_deductions },
    holidayWeeklyOffPay: extra.amount, additionalEarnings: money(extra.amount + overtimeAmount), totalEarnings: d.total_earnings, commissionEarned, isCommissionEligible: commissionEarned !== 0 || /sales/i.test(person.designation || ''),
    expenseReimbursement, rkdIncentive, rkdReferences, rkdRequests: reimbursements.rkdRequests, totalReimbursements, reimbursements, pendingRkdAdjustments: [],
    attendanceSummary: { periodStart: from, periodEnd: to, totalCalendarDays: at.calendar_days, totalWorkingDays: at.working_days, joiningDate: person.joining_day, rows: rows.map(([name, value]) => ({ label: name, value: String(value) })) },
  };
}

// Day by day ------------------------------------------------------------------------------------

const clock = (moment) => {
  const time = timeOf(moment);
  if (!time) return null;
  const hour = Number(time.slice(0, 2));
  return `${String(hour % 12 || 12).padStart(2, '0')}${time.slice(2)} ${hour < 12 ? 'AM' : 'PM'}`;
};
const LABELS = {
  NOT_JOINED: 'Not Joined', HOLIDAY_WORKED: 'Holiday (Worked)', HOLIDAY: 'Holiday', WEEKLY_OFF_WORKED: 'Weekly Off (Worked)', WEEKLY_OFF: 'Weekly Off', HALF_DAY: 'Half Day', LATE: 'Late Present', PRESENT: 'Present', PAID_LEAVE: 'Paid Leave', UNPAID_LEAVE: 'Unpaid Leave', ABSENT: 'Absent', PENDING: 'Pending',
};
function statusOf({ status, is_late: late, check_in: came, units }) {
  if (status === 'UPCOMING') return 'PENDING';
  if (status === 'PRESENT') return late ? 'LATE' : 'PRESENT';
  if (status === 'PART_PAID_LEAVE') return 'PAID_LEAVE';
  if (status === 'HALF_DAY_LEAVE') return came ? 'HALF_DAY' : units > 0 ? 'PAID_LEAVE' : 'UNPAID_LEAVE';
  return status;
}
function explain(status, { units, credited, deduction, extraPayout }) {
  const rupees = (value) => `₹${value.toFixed(2)}`;
  if (status === 'NOT_JOINED') return 'Before the joining date';
  if (status === 'PENDING') return 'Upcoming date: awaiting attendance record';
  if (status.endsWith('_WORKED')) return `Worked on a day off: 1 day payable (${rupees(credited)}) + extra payout (${rupees(extraPayout)})`;
  if (status === 'HOLIDAY' || status === 'WEEKLY_OFF') return `${LABELS[status]}: covered under the 30-day salary basis (credited ${rupees(credited)})`;
  return `${LABELS[status]}: ${units} day payable (credited ${rupees(credited)}${deduction ? `, deducted ${rupees(deduction)}` : ''})`;
}

function presentDays(month, view, { year, month: number }) {
  const { slip, detail: d } = month;
  const { daily_salary: dailySalary, days, adjustment } = dayWise(d);
  const dates = days.map((day) => {
    const status = statusOf(day);
    const date = new Date(`${day.day}T00:00:00Z`);
    const named = (options) => date.toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' });
    const credited = money(dailySalary * day.units);
    const extraPayout = money(day.amount - credited) > 0.05 ? money(day.amount - credited) : 0;
    const deduction = ['NOT_JOINED', 'PENDING'].includes(status) ? 0 : money(dailySalary * (1 - day.units));
    return {
      date: day.day, dayOfWeek: named({ weekday: 'long' }), dayNumber: date.getUTCDate(), dateFormatted: named({ day: '2-digit', month: 'short', year: 'numeric' }), status, statusLabel: LABELS[status], dailySalary, payableUnits: day.units, deduction, extraPayout, earnedAmount: day.amount,
      explanation: explain(status, { units: day.units, credited, deduction, extraPayout }), isPaidLeave: status === 'PAID_LEAVE', isUnpaid: day.units === 0 && deduction > 0, isHoliday: status.startsWith('HOLIDAY'), isWeeklyOff: status.startsWith('WEEKLY_OFF'), isWorked: Boolean(day.check_in), isHalfDay: status === 'HALF_DAY',
      checkIn: clock(day.check_in), checkOut: clock(day.check_out), notes: day.label || (day.leave_type ? `${label(day.leave_type)} leave` : null), leaveType: day.leave_type, leaveReason: null, holidayName: status.startsWith('HOLIDAY') ? day.label : null,
    };
  });
  const at = d.attendance;
  const attendanceDeductions = money(view.halfDayDeduction + view.leaveDeduction + view.absentDeduction);
  const earned = money(d.gross - attendanceDeductions);
  const summary = {
    month: number, year, monthName: MONTHS[number - 1], payPeriod: view.payPeriod, employeeId: view.employeeId, employeeCode: view.employeeCode, employeeName: view.employeeName, designation: view.designation, department: view.department, officeName: view.officeName,
    monthlySalary: d.gross, dailySalary, salaryBasisDays: d.salary_days, totalCalendarDays: at.calendar_days, monthWorkingDays: at.working_days, presentDays: at.present, halfDays: at.half_days, paidLeaveDays: at.paid_leave, paidLeavesUsed: at.paid_leave, unpaidLeaveDays: at.unpaid_leave, unpaidAbsences: money(d.salary_days - d.payable_days),
    absentDays: at.absent, weeklyOffDays: at.weekly_offs, weeklyOffWorkedDays: at.weekly_offs_worked, holidays: at.holidays, holidayWorkedDays: at.holidays_worked, notJoinedDays: at.not_joined, pendingDays: at.upcoming, totalCreditedDays: money(days.reduce((sum, day) => sum + day.units, 0)), standardPayableDays: d.payable_days,
    baseSalary: earned, unpaidDeductions: attendanceDeductions, totalEarnedFromDates: earned, totalDateWiseBaseEarned: money(dates.reduce((sum, day) => sum + day.earnedAmount - day.extraPayout, 0)), extraAttendancePayout: view.holidayWeeklyOffPay, calendarAdjustment: adjustment, attendanceDeductions, statutoryDeductions: money(view.pf + view.esic),
    pf: view.pf, esic: view.esic, professionalTax: view.professionalTax, tds: view.tds, advanceDeduction: view.advanceDeduction, policyDeductions: view.policyDeductions, totalDeductions: view.totalDeductions, expenseReimbursement: view.expenseReimbursement, commissionEarned: view.commissionEarned, bonus: view.bonus, overtime: view.overtimeAmount,
    totalEarnings: view.totalEarnings, netSalary: view.netSalary, totalTakeHomePay: view.totalTakeHomePay, paymentStatus: view.paymentStatus, reconciled: true, isFinalized: isFinal(slip), statusLabel: isFinal(slip) ? 'Finalized Payroll' : 'Estimated Salary (Live Attendance)', minAttendanceRequirement: d.min_present_days, minAttendanceMet: d.min_present_met,
  };
  return { summary, dates };
}

/** The slip as a page to print. */
function slipReport(view) {
  const rupees = (value) => `₹${Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const table = (title, lines, total) => ({ heading: title, columns: [['', 3], ['Amount', 1, 'right']], rows: [...lines.filter(([, value]) => value).map(([name, value]) => [name, rupees(value)]), ...(total ? [{ ...[total[0], rupees(total[1])], bold: true }] : [])] });
  const isOpen = !view.id;
  return {
    title: 'Salary slip', lines: [`${view.employeeName}  |  ${view.payPeriod}`, [view.employeeCode, view.designation, view.officeName].filter(Boolean).join('  |  ')],
    sections: [
      { note: isOpen ? `This month is not final yet. The figures follow the attendance until ${dayOf(Date.now())}.` : `Document ${view.documentId}  |  ${view.status === 'PAID' ? 'Paid' : 'Approved, not paid yet'}`, figures: [['Gross salary', rupees(view.fixedGrossSalary)], ['Net salary', rupees(view.netSalary)], ['Take home', rupees(view.totalTakeHomePay)]] },
      table('Earnings', [['Basic', view.basicSalary], ['House rent', view.hra], ['Medical', view.medicalAllowance], ['Travel', view.travelAllowance], ['Special', view.specialAllowance], ['Incentive', view.incentive], ['Bonus', view.bonus], ['Work on days off', view.holidayWeeklyOffPay], ['Overtime', view.overtimeAmount]], ['Total earnings', view.totalEarnings]),
      table('Deductions', [['Absence', view.absentDeduction], ['Half days', view.halfDayDeduction], ['Unpaid leave', view.leaveDeduction], ['Provident fund', view.pf], ['ESIC', view.esic], ['Professional tax', view.professionalTax], ['TDS', view.tds], ['Other', view.policyDeductions], ['Salary advance', view.advanceDeduction]], ['Total deductions', view.totalDeductions]),
      table('Added to the net salary', [['Commission', view.commissionEarned], ['RKD incentive', view.rkdIncentive], ['Expense claims', view.expenseReimbursement]], ['Take home', view.totalTakeHomePay]),
      { note: view.netInWords },
      { heading: 'Attendance', columns: [['', 3], ['Days', 1, 'right']], rows: view.attendanceSummary.rows.map((row) => [row.label, row.value]) },
    ],
  };
}

module.exports = { MONTHS, extrasOf, categoryOf, label, presentSlip, presentDays, slipReport };
