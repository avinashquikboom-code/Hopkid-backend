/** The HR dashboard, the stores and their performance, as the old HRM app reads them. */
const express = require('express');
const { crm } = require('../../database');
const { handle } = require('../../common/http/respond');
const { notFound, forbidden } = require('../../common/http/errors');
const { ACTIVE, PERSON, STAFF, branchOf, nameOf, staffWhere, can } = require('../hr/shared/access');
const commission = require('../hr/commission/commission.service');
const { addDays, dayOf, monthRange } = require('../hr/shared/day');
const { defaultShiftOf, getSettings } = require('../hr/shared/settings');
const attendance = require('../hr/attendance/attendance.service');
const { hrOnly, isHr, moment, monthOf, pageOf, pagination, signedIn, iso } = require('./shared');

/** Stores are for HR and for the people who run one. Anybody else sees no staff or sales of a store. */
const storeReader = (req, _res, next) => (isHr(req.crmUser) || branchOf(req.crmUser) ? next() : next(forbidden('Only HR and store managers can see the stores.')));

const router = express.Router();
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const COLORS = ['#3BA38B', '#2563EB', '#F59E0B', '#E11D48', '#7C3AED', '#0891B2', '#64748B'];
const percent = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);

/** The shift of the old app: its days are named Mon to Sun. */
const shiftOf = (shift) => ({
  id: shift.id, name: shift.name, startTime: shift.start_time, endTime: shift.end_time, graceMinutes: shift.grace_minutes, breakMinutes: shift.break_minutes,
  workingDays: [...shift.working_days].map(Number).sort((a, b) => a - b).map((day) => WEEK[day - 1]),
});

// HR dashboard ----------------------------------------------------------------------------------

router.get('/hr/stats', signedIn, hrOnly, handle(async (req, res) => {
  const user = req.crmUser;
  const today = dayOf(Date.now());
  const picked = monthOf(req.query);
  const { from, to } = monthRange(picked.year, picked.month);
  const people = staffWhere(user, req.query);
  const active = { AND: [people, STAFF, { status: ACTIVE }] };
  // Six months up to the picked one, so that the growth chart always has its bars.
  const since = new Date(Date.UTC(picked.year, picked.month - 6, 1));
  const [total, live, present, leaves, tasks, hires, byDepartment, admins, devices, profiles] = await Promise.all([
    crm.crmEmployee.count({ where: { AND: [people, STAFF] } }),
    crm.crmEmployee.count({ where: active }),
    crm.hrAttendance.count({ where: { day: today, check_in: { not: null }, employee: people } }),
    crm.hrLeaveRequest.count({ where: { status: 'PENDING', employee: people } }),
    crm.hrTask.count({ where: { status: { notIn: ['DONE', 'CANCELLED'] }, employee: people } }),
    crm.crmEmployee.findMany({ where: { AND: [people, STAFF, { joiningDate: { gte: since, lt: new Date(Date.UTC(picked.year, picked.month, 1)) } }] }, select: { joiningDate: true } }),
    crm.crmEmployee.groupBy({ by: ['department'], where: active, _count: { _all: true } }),
    crm.crmUser.findMany({ where: { active: 1 }, select: { role: { select: { name: true, permissions: true } } } }),
    crm.hrDevice.count(),
    crm.hrProfile.count({ where: { employee: active } }),
  ]);
  const admin = admins.filter(({ role }) => role?.name === 'Super Admin' || Object.entries(role?.permissions || {}).some(([area, rights]) => area.startsWith('hr_') && rights?.canView === true)).length;
  const byMonth = new Map(Array.from({ length: 6 }, (_, i) => {
    const at = new Date(Date.UTC(picked.year, picked.month - 6 + i, 1));
    return [at.toISOString().slice(0, 7), 0];
  }));
  for (const { joiningDate } of hires) {
    const key = joiningDate.toISOString().slice(0, 7);
    if (byMonth.has(key)) byMonth.set(key, byMonth.get(key) + 1);
  }
  const counts = byDepartment.map((row) => ({ name: row.department || 'Unassigned', value: row._count._all }));
  const newHires = hires.filter(({ joiningDate }) => joiningDate >= new Date(from) && joiningDate < new Date(Date.UTC(picked.year, picked.month, 1))).length;
  return res.json({
    success: true,
    data: {
      totalEmployees: total, activeEmployees: live, presentToday: present, pendingLeaves: leaves, newHires, openTasks: tasks, departments: counts.length, attendanceRate: percent(present, live), totalAttendanceToday: present,
      totalHRAdmins: admin, activeSessions: devices, onboardingRate: `${percent(profiles, live)}%`,
      hiringGrowth: [...byMonth].map(([month, hires]) => ({ name: MONTHS[Number(month.slice(5)) - 1], hires })),
      hrDistribution: counts.map((row, i) => ({ ...row, color: COLORS[i % COLORS.length] })),
      today,
    },
  });
}));

/** The employees with their shift. The shift screen reads them, so they are not cut off. */
router.get('/hr/employees', signedIn, can('staff'), handle(async (req, res) => {
  const day = dayOf(Date.now());
  const paging = pageOf(req.query, { limit: 500, max: 500 });
  const where = staffWhere(req.crmUser, req.query);
  const [rows, total, settings] = await Promise.all([
    crm.crmEmployee.findMany({ where: { AND: [where, STAFF, { status: ACTIVE }] }, select: { ...PERSON, joiningDate: true, id: true }, orderBy: [{ firstName: 'asc' }, { id: 'asc' }], skip: paging.skip, take: paging.take }),
    crm.crmEmployee.count({ where: { AND: [where, STAFF, { status: ACTIVE }] } }),
    getSettings(),
  ]);
  const assignments = await crm.hrShiftAssignment.findMany({ where: { employee_id: { in: rows.map((r) => r.id) }, from_day: { lte: day }, OR: [{ to_day: null }, { to_day: { gte: day } }] }, include: { shift: true }, orderBy: [{ from_day: 'desc' }, { id: 'desc' }] });
  const shiftOf_ = new Map();
  for (const row of assignments) if (!shiftOf_.has(row.employee_id)) shiftOf_.set(row.employee_id, row.shift);
  const fallback = defaultShiftOf(settings);
  return res.json({
    success: true,
    employees: rows.map((row) => ({ id: String(row.id), fullName: nameOf(row), department: row.department || 'Unassigned', joinedAt: iso(row.joiningDate), shift: shiftOf(shiftOf_.get(row.id) || { id: 0, name: fallback.name, start_time: fallback.start_time, end_time: fallback.end_time, grace_minutes: fallback.grace_minutes, break_minutes: fallback.break_minutes, working_days: fallback.working_days }) })),
    pagination: pagination(paging, total),
  });
}));

// Stores ----------------------------------------------------------------------------------------

const storeOf = (branch) => ({
  id: String(branch.id), storeCode: branch.code, name: branch.name, address: branch.address || '', city: branch.city || '', state: branch.state || '', pincode: branch.pincode || '', phone: branch.phone || '', email: branch.email || '',
  managerId: '', managerName: branch.manager_name || '', geofenceLatitude: branch.latitude, geofenceLongitude: branch.longitude, geofenceRadius: null, status: branch.active ? 'active' : 'inactive', createdAt: iso(branch.createdAt), updatedAt: iso(branch.updatedAt),
});
/** The stores of the old app: a manager sees their own, HR and the owner see all of them. */
const storesFor = (user) => ({ active: 1, ...(branchOf(user) ? { id: branchOf(user) } : {}) });

router.get('/mobile/store/all', signedIn, storeReader, handle(async (req, res) => {
  const stores = await crm.crmBranch.findMany({ where: storesFor(req.crmUser), orderBy: { name: 'asc' }, take: 200 });
  return res.json({ success: true, stores: stores.map(storeOf) });
}));

/** The branch a dashboard is for: asked for, or the own one. Nobody sees a store that is not theirs. */
async function branchFor(user, id) {
  const own = branchOf(user);
  const wanted = Number(id) || own || (await crm.crmBranch.findFirst({ where: { active: 1 }, orderBy: { id: 'asc' }, select: { id: true } }))?.id;
  if (own && wanted !== own) throw forbidden('You can only see your own store.');
  const branch = wanted && (await crm.crmBranch.findUnique({ where: { id: wanted } }));
  if (!branch) throw notFound('Store not found');
  return branch;
}

router.get('/mobile/store/dashboard', signedIn, storeReader, handle(async (req, res) => {
  const branch = await branchFor(req.crmUser, req.query.storeId);
  const today = dayOf(Date.now());
  const month = monthRange(Number(today.slice(0, 4)), Number(today.slice(5, 7)));
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));
  const sales = (from, to) => crm.crmInvoice.aggregate({ where: { branch_id: branch.id, status: 'COMPLETED', invoice_date: { gte: from, lte: to } }, _sum: { total_amount: true, paid_amount: true }, _count: { _all: true } });
  const [todaySales, monthSales, daySales, people, attended, leaves, expenses] = await Promise.all([
    sales(today, today), sales(month.from, today),
    Promise.all(days.map((day) => sales(day, day))),
    crm.crmEmployee.count({ where: { AND: [{ branchId: branch.id }, STAFF, { status: ACTIVE }] } }),
    crm.hrAttendance.findMany({ where: { day: { in: days }, branch_id: branch.id }, select: { day: true, is_late: true, check_in: true } }),
    crm.hrLeaveRequest.count({ where: { status: 'PENDING', employee: { branchId: branch.id } } }),
    crm.hrExpense.count({ where: { status: 'PENDING', employee: { branchId: branch.id } } }),
  ]);
  const presentToday = attended.filter((r) => r.day === today && r.check_in).length;
  const lateToday = attended.filter((r) => r.day === today && r.is_late).length;
  const attendanceSummary = days.map((day) => {
    const rows = attended.filter((r) => r.day === day);
    const present = rows.filter((r) => r.check_in).length;
    return { date: day, present, absent: Math.max(0, people - present), late: rows.filter((r) => r.is_late).length, total: people };
  });
  const dailySalesSummary = days.map((day, i) => ({ date: day, sales: Number(daySales[i]._sum.total_amount || 0), revenue: Number(daySales[i]._sum.paid_amount || 0), billsGenerated: daySales[i]._count._all }));
  const score = percent(presentToday, people);
  return res.json({
    success: true,
    data: {
      storeId: String(branch.id), storeName: branch.name,
      todaySales: Number(todaySales._sum.total_amount || 0), todayRevenue: Number(todaySales._sum.paid_amount || 0),
      presentEmployees: presentToday, absentEmployees: Math.max(0, people - presentToday), lateEmployees: lateToday, totalEmployees: people,
      pendingLeaves: leaves, pendingExpenses: expenses,
      // The share of the staff who checked in today, as the app shows it.
      storePerformance: score,
      monthlySales: Number(monthSales._sum.total_amount || 0), monthlyRevenue: Number(monthSales._sum.paid_amount || 0),
      dailySalesSummary, attendanceSummary,
    },
  });
}));

/** The people of a store and whether they checked in today. Filters in the database; pages of the app. */
router.get('/mobile/store/employees', signedIn, storeReader, handle(async (req, res) => {
  const branch = await branchFor(req.crmUser, req.query.storeId);
  const day = dayOf(Date.now());
  const paging = pageOf(req.query, { limit: 20, max: 100 });
  const search = String(req.query.search || '').trim().slice(0, 100);
  const where = { AND: [{ branchId: branch.id }, STAFF, { status: ACTIVE }, search ? { OR: [{ firstName: { contains: search, mode: 'insensitive' } }, { lastName: { contains: search, mode: 'insensitive' } }, { employeeCode: { contains: search, mode: 'insensitive' } }] } : {}] };
  const [rows, total] = await Promise.all([
    crm.crmEmployee.findMany({ where, select: { ...PERSON, mobileNumber: true, hrProfile: { select: { work_mode: true } } }, orderBy: [{ firstName: 'asc' }, { id: 'asc' }], skip: paging.skip, take: paging.take }),
    crm.crmEmployee.count({ where }),
  ]);
  const records = await crm.hrAttendance.findMany({ where: { day, employee_id: { in: rows.map((r) => r.id) } } });
  const recordOf = new Map(records.map((r) => [r.employee_id, r]));
  const employees = rows.map((row) => {
    const record = recordOf.get(row.id);
    const status = !record?.check_in ? 'not_punched' : record.is_late ? 'late' : 'present';
    return {
      id: String(row.id), employeeCode: row.employeeCode, name: nameOf(row), role: row.designation || '', designation: row.designation || '', department: row.department || '', phone: row.mobileNumber || '', storeId: String(branch.id), storeName: branch.name,
      attendanceStatus: status, checkInTime: record?.check_in ? moment(record.check_in) : null, checkOutTime: record?.check_out ? moment(record.check_out) : null, status: row.status?.toLowerCase() || 'active',
    };
  });
  return res.json({ success: true, employees, totalCount: total, currentPage: Math.floor(paging.offset / paging.limit) + 1, totalPages: Math.max(1, Math.ceil(total / paging.limit)) });
}));

/** How each store did in a month: sales, commission and the share of staff who came in. */
router.get('/store/performance', signedIn, storeReader, handle(async (req, res) => {
  const picked = monthOf(req.query);
  const own = branchOf(req.crmUser);
  const only = Number(req.query.storeId) > 0 ? { id: Number(req.query.storeId) } : {};
  const branches = await crm.crmBranch.findMany({ where: { ...storesFor(req.crmUser), ...only }, select: { id: true, name: true }, orderBy: { id: 'asc' }, take: 100 });
  const data = await Promise.all(branches.map(async (branch) => {
    const months = Array.from({ length: 6 }, (_, i) => {
      const at = new Date(Date.UTC(picked.year, picked.month - 1 - i, 1));
      return { year: at.getUTCFullYear(), month: at.getUTCMonth() + 1 };
    });
    const monthly = await Promise.all(months.map(async ({ year, month }) => {
      const { from, to } = monthRange(year, month);
      const scope = { branch_id: String(branch.id) };
      const [sold, earned, present, staff] = await Promise.all([
        crm.crmInvoice.aggregate({ where: { branch_id: branch.id, status: 'COMPLETED', invoice_date: { gte: from, lte: to } }, _sum: { total_amount: true, paid_amount: true } }),
        commission.report(req.crmUser, scope, { from, to }),
        crm.hrAttendance.count({ where: { branch_id: branch.id, day: { gte: from, lte: to }, check_in: { not: null } } }),
        crm.crmEmployee.count({ where: { AND: [{ branchId: branch.id }, STAFF, { status: ACTIVE }] } }),
      ]);
      const days = monthRange(year, month).length;
      return { month: MONTHS[month - 1], year: String(year), sales: Number(sold._sum.total_amount || 0), revenue: Number(sold._sum.paid_amount || 0), commission: earned.totals.commission, attendanceRate: percent(present, staff * days) };
    }));
    const [current] = monthly;
    const rate = current.attendanceRate;
    const score = Math.round(((current.sales > 0 ? 50 : 0) + rate / 2) * 10) / 10;
    const ranking = score >= 80 ? 'A' : score >= 60 ? 'B' : score >= 40 ? 'C' : 'D';
    return {
      storeId: String(branch.id), storeName: branch.name, monthlySales: current.sales, monthlyRevenue: current.revenue, monthlyCommission: current.commission,
      totalEmployees: await crm.crmEmployee.count({ where: { AND: [{ branchId: branch.id }, STAFF, { status: ACTIVE }] } }), averageAttendance: rate, performanceScore: score, ranking, monthlyPerformance: monthly.reverse(),
    };
  }));
  return res.json({ success: true, data: own ? data.filter((row) => Number(row.storeId) === own) : data });
}));

module.exports = router;
