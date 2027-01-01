/**
 * The salary rules, without the database.
 *
 * A month is always 30 days of pay, whatever its real length: one unpaid day costs one thirtieth of
 * the monthly gross in February as in January, and a full month pays exactly the gross. Claims, RKD
 * and commission are added to what is paid out, after the deductions, and are not part of the net salary.
 */
const { money } = require('../../../common/utils/documentNumber');

const SALARY_DAYS = 30;
const MIN_PRESENT_DAYS = 24;
const SHIFT_HOURS = 8;
const PARTS = ['basic', 'hra', 'medical', 'travel', 'special', 'incentive', 'bonus'];

const n = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const total = (values) => money(values.reduce((sum, value) => sum + n(value), 0));
const grossOf = (structure = {}) => total(PARTS.map((part) => structure[part]));

function payableDays({ calendar_days: length, not_joined: notJoined, unpaid_days: unpaid }) {
  const employed = (SALARY_DAYS * (length - notJoined)) / length;
  return Math.max(0, Math.round((employed - unpaid) * 100) / 100);
}

/** Sums of one deduction policy. Counts up to free_count are forgiven. */
function policyAmount(policy, attendance, gross) {
  const count = { LATE_MARK: attendance.late, HALF_DAY: attendance.half_days, ABSENT: attendance.absent }[policy.type] || 0;
  const counted = Math.max(0, count - n(policy.free_count));
  const each = { FIXED: n(policy.value), PERCENT: (gross * n(policy.value)) / 100, PER_DAY: (gross / SALARY_DAYS) * n(policy.value) }[policy.deduction_type] || 0;
  const amount = counted * each;
  return money(policy.max_amount ? Math.min(amount, policy.max_amount) : amount);
}

/** What is taken off for each advance this month: one instalment, or the rest when that is less. */
const instalmentOf = (advance) => money(Math.min(n(advance.monthly_emi) || n(advance.amount), Math.max(0, n(advance.amount) - n(advance.paid_amount))));

/** What an hour of overtime pays. */
const overtimeRateOf = (structure) => money(n(structure.overtime_rate) > 0 ? structure.overtime_rate : (grossOf(structure) / SALARY_DAYS / SHIFT_HOURS) * (n(structure.overtime_multiplier) || 1));

/**
 * @param structure  salary parts and statutory settings
 * @param attendance totals of classifyMonth
 * @param rules      how a worked holiday or weekly off is paid (HR settings)
 * @param extras     { overtimeMinutes, commission, commissionAdjustment, targetBonus, claims, rkd, advances, policies }
 */
function calculatePayslip({ structure, attendance, extras = {}, rules = {} }) {
  const gross = grossOf(structure);
  const daily = gross / SALARY_DAYS;
  const days = payableDays(attendance);

  const { extra_day_pay: isPaid = true, extra_day_method: method = 'DAILY_RATE', extra_day_value: value = 1, extra_day_min_present: atLeast = 0 } = rules;
  const extraDays = attendance.holidays_worked + attendance.weekly_offs_worked;
  const extraDayPay = isPaid && attendance.present >= atLeast ? money(extraDays * (method === 'FIXED' ? value : daily * value)) : 0;
  const overtimeRate = overtimeRateOf(structure);
  const overtimeHours = Math.round((n(extras.overtimeMinutes) / 60) * 100) / 100;
  const overtime = money(overtimeHours * overtimeRate);

  const earnings = [
    ...PARTS.filter((part) => part === 'basic' || n(structure[part]) > 0).map((part) => ({ code: part, amount: money(structure[part]) })),
    { code: 'extra_days', amount: extraDayPay },
    { code: 'overtime', amount: overtime },
  ].filter((line) => line.code === 'basic' || line.amount > 0);
  const totalEarnings = total(earnings.map((line) => line.amount));

  const unpaid = money(gross - money((gross * days) / SALARY_DAYS));
  const halfDays = money(Math.min(unpaid, daily * 0.5 * attendance.half_days_unpaid));
  const unpaidLeave = money(Math.min(unpaid - halfDays, daily * attendance.unpaid_leave));
  const advances = (extras.advances || []).map((advance) => ({ advance_id: advance.id, amount: instalmentOf(advance) })).filter((a) => a.amount > 0);
  const policies = (extras.policies || []).map((policy) => ({ name: policy.name, amount: policyAmount(policy, attendance, gross) })).filter((p) => p.amount > 0);

  const wanted = [
    { code: 'half_days', amount: halfDays },
    { code: 'unpaid_leave', amount: unpaidLeave },
    { code: 'absence', amount: money(unpaid - halfDays - unpaidLeave) },
    { code: 'pf', amount: structure.pf_enabled ? money((n(structure.basic) * n(structure.pf_rate)) / 100) : 0 },
    { code: 'esic', amount: structure.esic_enabled ? money((gross * n(structure.esic_rate)) / 100) : 0 },
    { code: 'professional_tax', amount: money(structure.professional_tax) },
    { code: 'tds', amount: money(structure.tds) },
    ...policies.map((p) => ({ code: 'policy', label: p.name, amount: p.amount })),
  ].filter((line) => line.amount > 0);

  // Deductions never exceed what was earned. The advance comes last, so what the month could not
  // cover stays owed instead of being written off.
  let room = totalEarnings;
  const take = (amount) => {
    const taken = money(Math.min(amount, room));
    room = money(room - taken);
    return taken;
  };
  const deductions = wanted.map((line) => ({ ...line, amount: take(line.amount) })).filter((line) => line.amount > 0);
  const recovered = advances.map((a) => ({ ...a, amount: take(a.amount) })).filter((a) => a.amount > 0);
  if (recovered.length) deductions.push({ code: 'advance', amount: total(recovered.map((a) => a.amount)) });

  const totalDeductions = total(deductions.map((line) => line.amount));
  const net = money(totalEarnings - totalDeductions);
  const additions = [
    { code: 'commission', amount: money(extras.commission) },
    { code: 'commission_adjustment', amount: money(extras.commissionAdjustment) },
    { code: 'target_bonus', amount: money(extras.targetBonus) },
    { code: 'rkd', amount: money(extras.rkd) },
    { code: 'claims', amount: money(extras.claims) },
  ].filter((line) => line.amount !== 0);

  return {
    gross,
    daily_salary: money(daily),
    salary_days: SALARY_DAYS,
    payable_days: days,
    min_present_days: MIN_PRESENT_DAYS,
    min_present_met: attendance.present >= MIN_PRESENT_DAYS,
    overtime: { hours: overtimeHours, rate: overtimeRate, amount: overtime },
    extra_days: { count: extraDays, amount: extraDayPay },
    earnings,
    total_earnings: totalEarnings,
    deductions,
    total_deductions: totalDeductions,
    net,
    additions,
    commission: money(n(extras.commission) + n(extras.commissionAdjustment)),
    take_home: money(Math.max(0, net + additions.reduce((sum, line) => sum + line.amount, 0))),
    advances: recovered,
  };
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const below100 = (v) => (v < 20 ? ONES[v] : [TENS[Math.floor(v / 10)], ONES[v % 10]].filter(Boolean).join(' '));
const below1000 = (v) => [v >= 100 ? `${ONES[Math.floor(v / 100)]} Hundred` : '', below100(v % 100)].filter(Boolean).join(' ');

/** 125000.5 becomes "One Lakh Twenty Five Thousand Rupees and Fifty Paise Only". */
function rupeesInWords(amount) {
  const paise = Math.round(n(amount) * 100);
  let rest = Math.floor(paise / 100);
  const words = [];
  for (const [size, name] of [[10000000, 'Crore'], [100000, 'Lakh'], [1000, 'Thousand']]) {
    const count = Math.floor(rest / size);
    if (count) words.push(`${count >= 1000 ? rupeesInWords(count).replace(/ Rupees Only$/, '') : below1000(count)} ${name}`);
    rest %= size;
  }
  words.push(below1000(rest));
  const rupees = words.filter(Boolean).join(' ') || 'Zero';
  return `${rupees} Rupees${paise % 100 ? ` and ${below100(paise % 100)} Paise` : ''} Only`;
}

module.exports = { overtimeRateOf, SALARY_DAYS, PARTS, grossOf, payableDays, policyAmount, instalmentOf, calculatePayslip, rupeesInWords };
