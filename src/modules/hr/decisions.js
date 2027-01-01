/** What happens when HR decides on a request: the rules, the message to the person and the audit line, by kind of request. */
const { crm } = require('../../database');
const { encrypt } = require('../../common/security/secretBox');
const { audit } = require('./shared/access');
const { review } = require('./shared/review');
const { notifyEmployee, decided } = require('./shared/notify');
const { readBox } = require('./staff/staff.service');
const attendance = require('./attendance/attendance.service');
const leave = require('./leave/leave.service');
const claims = require('./claims/claims.service');

async function applyBank(tx, request) {
  const profile = await tx.hrProfile.findUnique({ where: { employee_id: request.employee_id } });
  const box = encrypt(JSON.stringify({ ...readBox(profile?.private_box), ...readBox(request.details_box) }));
  await tx.hrProfile.upsert({ where: { employee_id: request.employee_id }, create: { employee_id: request.employee_id, private_box: box }, update: { private_box: box } });
}
const openFeature = (tx, { employee_id, feature, from_day, to_day }) =>
  tx.hrFeatureAccess.upsert({ where: { employee_id_feature: { employee_id, feature } }, create: { employee_id, feature, enabled: false, from_day, to_day }, update: { from_day, to_day } });

const KINDS = {
  correction: { model: 'hrAttendanceCorrection', onApprove: attendance.applyCorrection, title: 'Attendance correction', category: 'ATTENDANCE', type: 'attendance', line: (r) => `the correction of ${r.employee.name} for ${r.day}` },
  // Remote work that was approved can still be taken back.
  remote: { model: 'hrRemoteWorkRequest', from: (body) => (body?.decision === 'REJECTED' ? ['PENDING', 'APPROVED'] : ['PENDING']), title: 'Remote work', category: 'REMOTE_WORK', type: 'remote_work', line: (r) => `remote work of ${r.employee.name}` },
  leave: { model: 'hrLeaveRequest', name: 'Leave request', onApprove: leave.onApprove, title: 'Leave', category: 'LEAVE', type: 'leave', line: (r) => `${r.days} days of ${r.type.toLowerCase()} leave of ${r.employee.name}` },
  bank: { model: 'hrBankChangeRequest', onApprove: applyBank, title: 'Bank change', category: 'PROFILE', line: (r) => `the bank change of ${r.employee.name}` },
  expense: { model: 'hrExpense', name: 'Expense claim', title: 'Expense claim', category: 'WALLET', type: 'expense', line: (r) => `the expense claim of ${r.employee.name}: ${r.amount}` },
  advance: { model: 'hrAdvance', name: 'Salary advance', onApprove: claims.approveAdvance, title: 'Salary advance', category: 'WALLET', type: 'advance', line: (r) => `the salary advance of ${r.employee.name}: ${r.amount}` },
  rkd: { model: 'hrRkdRequest', name: 'RKD commission', onApprove: claims.approveRkd, title: 'RKD commission', category: 'WALLET', type: 'rkd', line: (r) => `the RKD commission of ${r.employee.name}: ${r.commission_amount}` },
  access: { model: 'hrAccessRequest', onApprove: openFeature, title: 'Access request', category: 'ACCESS', line: (r) => `access to ${r.feature} for ${r.employee.name}` },
};

async function decide(req, kind, id, body) {
  const { model, name, onApprove, from, title, category, type, line } = KINDS[kind];
  const row = await review({ model, id, user: req.crmUser, body, name, from: from?.(body), onApprove: onApprove && ((tx, request) => onApprove(tx, request, body)) });
  await notifyEmployee(crm, row.employee_id, { ...decided(row, title), category, ...(type ? { type, id: row.id } : {}) });
  await audit(req, row.status, model[0].toUpperCase() + model.slice(1), row.id, `${row.status} ${line(row)}`);
  return row;
}

module.exports = { decide };
