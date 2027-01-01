# Old HRM app: API routes to rebuild in Hopkid-backend

Source: QuickBoom-HRM-App (lib/), latest commit 81db43b. Each route is used by the old Flutter app.
## /api/Employee

- [ ] `/api/Employee/GetEmployeeList` — served, awaiting phone test

## /api/access-requests

- [ ] `/api/access-requests` — served, awaiting phone test
- [ ] `/api/access-requests/:id/${status` — served, awaiting phone test

## /api/admin

- [ ] `/api/admin/bank-edit-requests` — served, awaiting phone test
- [ ] `/api/admin/bank-edit-requests/:id/action` — served, awaiting phone test

## /api/auth

- [ ] `/api/auth/hr/login` — served, awaiting phone test

## /api/breaks

- [ ] `/api/breaks/end` — served, awaiting phone test
- [ ] `/api/breaks/start` — served, awaiting phone test
- [ ] `/api/breaks/today` — served, awaiting phone test

## /api/commission

- [ ] `/api/commission/report` — served, awaiting phone test

## /api/devices

- [ ] `/api/devices/register` — served, awaiting phone test
- [ ] `/api/devices/unregister` — served, awaiting phone test

## /api/employee

- [ ] `/api/employee/commission/dashboard-widget` — served, awaiting phone test
- [ ] `/api/employee/commission/details` — served, awaiting phone test
- [ ] `/api/employee/commission/history` — served, awaiting phone test
- [ ] `/api/employee/commission/wallet` — served, awaiting phone test
- [ ] `/api/employee/dashboard/stats` — served, awaiting phone test
- [ ] `/api/employee/documents` — served, awaiting phone test
- [ ] `/api/employee/expenses` — served, awaiting phone test
- [ ] `/api/employee/holidays` — served, awaiting phone test
- [ ] `/api/employee/leaves` — served, awaiting phone test
- [ ] `/api/employee/rkd` — served, awaiting phone test
- [ ] `/api/employee/rkd/:id` — served, awaiting phone test
- [ ] `/api/employee/rkd/calculate` — served, awaiting phone test
- [ ] `/api/employee/shifts` — served, awaiting phone test
- [ ] `/api/employee/tasks` — served, awaiting phone test
- [ ] `/api/employee/tasks/:id` — served, awaiting phone test
- [ ] `/api/employee/wallet` — served, awaiting phone test
- [ ] `/api/employee/wallet/advance` — served, awaiting phone test
- [ ] `/api/employee/wallet/bank-details` — served, awaiting phone test
- [ ] `/api/employee/wallet/bank-details/request` — served, awaiting phone test

## /api/holidays

- [ ] `/api/holidays` — served, awaiting phone test

## /api/hr

- [ ] `/api/hr/attendance-trend` — served, awaiting phone test
- [ ] `/api/hr/attendance/correction-requests${queryParams.isNotEmpty` — served, awaiting phone test
- [ ] `/api/hr/attendance/correction-requests/${req` — served, awaiting phone test
- [ ] `/api/hr/attendance/correction-requests/bulk-review` — served, awaiting phone test
- [ ] `/api/hr/attendance/correction-requests/export` — served, awaiting phone test
- [ ] `/api/hr/employees` — served, awaiting phone test
- [ ] `/api/hr/expenses` — served, awaiting phone test
- [ ] `/api/hr/expenses/:id/approve` — served, awaiting phone test
- [ ] `/api/hr/expenses/:id/reject` — served, awaiting phone test
- [ ] `/api/hr/payroll/runs` — served, awaiting phone test
- [ ] `/api/hr/payroll/stats` — served, awaiting phone test
- [ ] `/api/hr/remote-work/:id` — served, awaiting phone test
- [ ] `/api/hr/remote-work/requests` — served, awaiting phone test
- [ ] `/api/hr/stats` — served, awaiting phone test
- [ ] `/api/hr/tasks` — served, awaiting phone test

## /api/mobile

- [ ] `/api/mobile/attendance/all` — served, awaiting phone test
- [ ] `/api/mobile/attendance/break/end` — served, awaiting phone test
- [ ] `/api/mobile/attendance/break/start` — served, awaiting phone test
- [ ] `/api/mobile/attendance/correction-request` — served, awaiting phone test
- [ ] `/api/mobile/attendance/correction-request/resubmit/:id` — served, awaiting phone test
- [ ] `/api/mobile/attendance/history` — served, awaiting phone test
- [ ] `/api/mobile/attendance/my-corrections` — served, awaiting phone test
- [ ] `/api/mobile/attendance/my-report/download` — served, awaiting phone test
- [ ] `/api/mobile/attendance/punch-in` — served, awaiting phone test
- [ ] `/api/mobile/attendance/punch-out` — served, awaiting phone test
- [ ] `/api/mobile/attendance/report/download` — served, awaiting phone test
- [ ] `/api/mobile/attendance/schedule/monthly` — served, awaiting phone test
- [ ] `/api/mobile/attendance/today` — served, awaiting phone test
- [ ] `/api/mobile/auth/change-password` — served, awaiting phone test
- [ ] `/api/mobile/auth/departments` — served, awaiting phone test
- [ ] `/api/mobile/auth/forgot-password` — served, awaiting phone test
- [ ] `/api/mobile/auth/login` — served, awaiting phone test
- [ ] `/api/mobile/auth/logout` — served, awaiting phone test
- [ ] `/api/mobile/auth/profile` — served, awaiting phone test
- [ ] `/api/mobile/auth/profile/avatar` — served, awaiting phone test
- [ ] `/api/mobile/auth/refresh` — served, awaiting phone test
- [ ] `/api/mobile/auth/register` — served, awaiting phone test
- [ ] `/api/mobile/auth/verify-identifier` — served, awaiting phone test
- [ ] `/api/mobile/auth/verify-mobile` — served, awaiting phone test
- [ ] `/api/mobile/commission/bill/:id` — served, awaiting phone test
- [ ] `/api/mobile/commission/transactions` — served, awaiting phone test
- [ ] `/api/mobile/commission/webhook-logs` — served, awaiting phone test
- [ ] `/api/mobile/dashboard/upcoming` — served, awaiting phone test
- [ ] `/api/mobile/distance/current` — served, awaiting phone test
- [ ] `/api/mobile/distance/history` — served, awaiting phone test
- [ ] `/api/mobile/distance/office-info` — served, awaiting phone test
- [ ] `/api/mobile/features/access` — served, awaiting phone test
- [ ] `/api/mobile/geofence/check` — served, awaiting phone test
- [ ] `/api/mobile/geofence/offices` — served, awaiting phone test
- [ ] `/api/mobile/leave/hr/:id/approve` — served, awaiting phone test
- [ ] `/api/mobile/leave/hr/:id/reject` — served, awaiting phone test
- [ ] `/api/mobile/leave/hr/requests` — served, awaiting phone test
- [ ] `/api/mobile/leave/my-leaves` — served, awaiting phone test
- [ ] `/api/mobile/leave/my-report/download` — served, awaiting phone test
- [ ] `/api/mobile/leave/report/download` — served, awaiting phone test
- [ ] `/api/mobile/location/ping` — served, awaiting phone test
- [ ] `/api/mobile/notifications` — served, awaiting phone test
- [ ] `/api/mobile/notifications/:id/ack` — served, awaiting phone test
- [ ] `/api/mobile/notifications/:id/read` — served, awaiting phone test
- [ ] `/api/mobile/notifications/read-all` — served, awaiting phone test
- [ ] `/api/mobile/overtime/history` — served, awaiting phone test
- [ ] `/api/mobile/overtime/request` — served, awaiting phone test
- [ ] `/api/mobile/overtime/summary` — served, awaiting phone test
- [ ] `/api/mobile/overtime/today` — served, awaiting phone test
- [ ] `/api/mobile/payroll/date-wise` — served, awaiting phone test
- [ ] `/api/mobile/payroll/slips` — served, awaiting phone test
- [ ] `/api/mobile/payroll/slips/:id/download` — served, awaiting phone test
- [ ] `/api/mobile/payroll/slips/download` — served, awaiting phone test
- [ ] `/api/mobile/policies` — served, awaiting phone test
- [ ] `/api/mobile/remote-work/apply` — served, awaiting phone test
- [ ] `/api/mobile/remote-work/my-requests` — served, awaiting phone test
- [ ] `/api/mobile/shift-rules` — served, awaiting phone test
- [ ] `/api/mobile/store/all` — served, awaiting phone test
- [ ] `/api/mobile/store/dashboard:id` — served, awaiting phone test
- [ ] `/api/mobile/store/employees` — served, awaiting phone test
- [ ] `/api/mobile/tracking/live` — served, awaiting phone test

## /api/payroll

- [ ] `/api/payroll/admin/advances` — served, awaiting phone test
- [ ] `/api/payroll/admin/advances/:id/review` — served, awaiting phone test

## /api/permissions

- [ ] `/api/permissions/my-permissions` — served, awaiting phone test
- [ ] `/api/permissions/request` — served, awaiting phone test

## /api/salary

- [ ] `/api/salary/date-wise:id` — served, awaiting phone test
- [ ] `/api/salary/slip:id` — served, awaiting phone test

## /api/shift-requests

- [ ] `/api/shift-requests` — served, awaiting phone test
- [ ] `/api/shift-requests/my` — served, awaiting phone test

## /api/shifts

- [ ] `/api/shifts` — served, awaiting phone test

## Removed

Not called by any screen the HRM app keeps, or outside HRM scope. Each was checked against the old app's code.

**Sales (point of sale, not HRM):**
- `/api/Sales/AddCreditNote`
- `/api/Sales/AddSales`
- `/api/Sales/AddSalesExchange`
- `/api/Sales/Sync`
- `/api/Sales/UpdateSales`

**Stores and reports (not HRM):**
- `/api/mobile/store`
- `/api/mobile/store/reports`
- `/api/store/:id`
- `/api/store/performance`
- `/api/store/reports/attendance`
- `/api/store/reports/sales`
- `/api/v1/admin/hopkid-reports`

**Not called by a screen the new app keeps:**
- `/api/employee/avatar`
- `/api/employee/commission/salary-slip/:id`
- `/api/employee/notifications`
- `/api/employee/notifications/:id/read`
- `/api/employee/notifications/read-all`
- `/api/employee/wallet/advance/:id/repay`
- `/api/mobile/attendance/comprehensive/comprehensive-report`
- `/api/mobile/auth/reset-password`
- `/api/mobile/commission/bills`
- `/api/mobile/commission/daily`
- `/api/mobile/commission/dashboard`
- `/api/mobile/commission/settlements`
- `/api/mobile/commission/summary`
- `/api/mobile/commission/targets`
- `/api/mobile/documents`
- `/api/mobile/geofence/nearby`
- `/api/mobile/geofence/status`
- `/api/mobile/holidays`
- `/api/mobile/leave/apply`
- `/api/mobile/notifications/fcm-token`
- `/api/mobile/reset/my-data`
- `/api/mobile/tasks`
- `/api/mobile/tasks/:id`
- `/api/mobile/tracking/history`
- `/api/mobile/tracking/location`
- `/api/mobile/tracking/sessions`
- `/api/mobile/tracking/start`
- `/api/mobile/tracking/stop`
- `/api/permissions/me`
