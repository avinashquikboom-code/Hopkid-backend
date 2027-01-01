# Old HRM app: API routes to rebuild in Hopkid-backend

Source: QuickBoom-HRM-App (lib/), latest commit 81db43b. Each route is used by the old Flutter app.
## Rules for every route

- The response shape stays the same as the old app reads it. Do not rename or drop fields.
- Every list route pages: `limit` (default 30, max 100) and `offset` or a cursor, and returns the same envelope the old app reads.
- List queries filter in the database with indexed columns (date range, employee, store, status). Nothing loads a whole table and filters in memory.
- A route the app no longer calls is removed, not kept.

Status: all open. Tick a route when the Hopkid backend serves it with the response shape the old app reads, and the screen is tested on a phone.

## /api/Employee

- [ ] `/api/Employee/GetEmployeeList`

## /api/Sales

- [ ] `/api/Sales/AddCreditNote`
- [ ] `/api/Sales/AddSales`
- [ ] `/api/Sales/AddSalesExchange`
- [ ] `/api/Sales/Sync`
- [ ] `/api/Sales/UpdateSales`

## /api/access-requests

- [ ] `/api/access-requests`
- [ ] `/api/access-requests/:id/${status`

## /api/admin

- [ ] `/api/admin/bank-edit-requests`
- [ ] `/api/admin/bank-edit-requests/:id/action`

## /api/auth

- [ ] `/api/auth/hr/login`

## /api/breaks

- [ ] `/api/breaks/end`
- [ ] `/api/breaks/start`
- [ ] `/api/breaks/today`

## /api/commission

- [ ] `/api/commission/report`

## /api/devices

- [ ] `/api/devices/register`
- [ ] `/api/devices/unregister`

## /api/employee

- [ ] `/api/employee/avatar`
- [ ] `/api/employee/commission/dashboard-widget`
- [ ] `/api/employee/commission/details`
- [ ] `/api/employee/commission/history`
- [ ] `/api/employee/commission/salary-slip/:id`
- [ ] `/api/employee/commission/wallet`
- [ ] `/api/employee/dashboard/stats`
- [ ] `/api/employee/documents`
- [ ] `/api/employee/expenses`
- [ ] `/api/employee/holidays`
- [ ] `/api/employee/leaves`
- [ ] `/api/employee/notifications`
- [ ] `/api/employee/notifications/:id/read`
- [ ] `/api/employee/notifications/read-all`
- [ ] `/api/employee/rkd`
- [ ] `/api/employee/rkd/:id`
- [ ] `/api/employee/rkd/calculate`
- [ ] `/api/employee/shifts`
- [ ] `/api/employee/tasks`
- [ ] `/api/employee/tasks/:id`
- [ ] `/api/employee/wallet`
- [ ] `/api/employee/wallet/advance`
- [ ] `/api/employee/wallet/advance/:id/repay`
- [ ] `/api/employee/wallet/bank-details`
- [ ] `/api/employee/wallet/bank-details/request`

## /api/holidays

- [ ] `/api/holidays`

## /api/hr

- [ ] `/api/hr/attendance-trend`
- [ ] `/api/hr/attendance/correction-requests${queryParams.isNotEmpty`
- [ ] `/api/hr/attendance/correction-requests/${req`
- [ ] `/api/hr/attendance/correction-requests/bulk-review`
- [ ] `/api/hr/attendance/correction-requests/export`
- [ ] `/api/hr/employees`
- [ ] `/api/hr/expenses`
- [ ] `/api/hr/expenses/:id/approve`
- [ ] `/api/hr/expenses/:id/reject`
- [ ] `/api/hr/payroll/runs`
- [ ] `/api/hr/payroll/stats`
- [ ] `/api/hr/remote-work/:id`
- [ ] `/api/hr/remote-work/requests`
- [ ] `/api/hr/stats`
- [ ] `/api/hr/tasks`

## /api/mobile

- [ ] `/api/mobile/attendance/all`
- [ ] `/api/mobile/attendance/break/end`
- [ ] `/api/mobile/attendance/break/start`
- [ ] `/api/mobile/attendance/comprehensive/comprehensive-report`
- [ ] `/api/mobile/attendance/correction-request`
- [ ] `/api/mobile/attendance/correction-request/resubmit/:id`
- [ ] `/api/mobile/attendance/history`
- [ ] `/api/mobile/attendance/my-corrections`
- [ ] `/api/mobile/attendance/my-report/download`
- [ ] `/api/mobile/attendance/punch-in`
- [ ] `/api/mobile/attendance/punch-out`
- [ ] `/api/mobile/attendance/report/download`
- [ ] `/api/mobile/attendance/schedule/monthly`
- [ ] `/api/mobile/attendance/today`
- [ ] `/api/mobile/auth/change-password`
- [ ] `/api/mobile/auth/departments`
- [ ] `/api/mobile/auth/forgot-password`
- [ ] `/api/mobile/auth/login`
- [ ] `/api/mobile/auth/logout`
- [ ] `/api/mobile/auth/profile`
- [ ] `/api/mobile/auth/profile/avatar`
- [ ] `/api/mobile/auth/refresh`
- [ ] `/api/mobile/auth/register`
- [ ] `/api/mobile/auth/reset-password`
- [ ] `/api/mobile/auth/verify-identifier`
- [ ] `/api/mobile/auth/verify-mobile`
- [ ] `/api/mobile/commission/bill/:id`
- [ ] `/api/mobile/commission/bills`
- [ ] `/api/mobile/commission/daily`
- [ ] `/api/mobile/commission/dashboard`
- [ ] `/api/mobile/commission/settlements`
- [ ] `/api/mobile/commission/summary`
- [ ] `/api/mobile/commission/targets`
- [ ] `/api/mobile/commission/transactions`
- [ ] `/api/mobile/commission/webhook-logs`
- [ ] `/api/mobile/dashboard/upcoming`
- [ ] `/api/mobile/distance/current`
- [ ] `/api/mobile/distance/history`
- [ ] `/api/mobile/distance/office-info`
- [ ] `/api/mobile/documents`
- [ ] `/api/mobile/features/access`
- [ ] `/api/mobile/geofence/check`
- [ ] `/api/mobile/geofence/nearby`
- [ ] `/api/mobile/geofence/offices`
- [ ] `/api/mobile/geofence/status`
- [ ] `/api/mobile/holidays`
- [ ] `/api/mobile/leave/apply`
- [ ] `/api/mobile/leave/hr/:id/approve`
- [ ] `/api/mobile/leave/hr/:id/reject`
- [ ] `/api/mobile/leave/hr/requests`
- [ ] `/api/mobile/leave/my-leaves`
- [ ] `/api/mobile/leave/my-report/download`
- [ ] `/api/mobile/leave/report/download`
- [ ] `/api/mobile/location/ping`
- [ ] `/api/mobile/notifications`
- [ ] `/api/mobile/notifications/:id/ack`
- [ ] `/api/mobile/notifications/:id/read`
- [ ] `/api/mobile/notifications/fcm-token`
- [ ] `/api/mobile/notifications/read-all`
- [ ] `/api/mobile/overtime/history`
- [ ] `/api/mobile/overtime/request`
- [ ] `/api/mobile/overtime/summary`
- [ ] `/api/mobile/overtime/today`
- [ ] `/api/mobile/payroll/date-wise`
- [ ] `/api/mobile/payroll/slips`
- [ ] `/api/mobile/payroll/slips/:id/download`
- [ ] `/api/mobile/payroll/slips/download`
- [ ] `/api/mobile/policies`
- [ ] `/api/mobile/remote-work/apply`
- [ ] `/api/mobile/remote-work/my-requests`
- [ ] `/api/mobile/reset/my-data`
- [ ] `/api/mobile/shift-rules`
- [ ] `/api/mobile/store`
- [ ] `/api/mobile/store/all`
- [ ] `/api/mobile/store/dashboard:id`
- [ ] `/api/mobile/store/employees`
- [ ] `/api/mobile/store/reports`
- [ ] `/api/mobile/tasks`
- [ ] `/api/mobile/tasks/:id`
- [ ] `/api/mobile/tracking/history`
- [ ] `/api/mobile/tracking/live`
- [ ] `/api/mobile/tracking/location`
- [ ] `/api/mobile/tracking/sessions`
- [ ] `/api/mobile/tracking/start`
- [ ] `/api/mobile/tracking/stop`

## /api/payroll

- [ ] `/api/payroll/admin/advances`
- [ ] `/api/payroll/admin/advances/:id/review`

## /api/permissions

- [ ] `/api/permissions/me`
- [ ] `/api/permissions/my-permissions`
- [ ] `/api/permissions/request`

## /api/salary

- [ ] `/api/salary/date-wise:id`
- [ ] `/api/salary/slip:id`

## /api/shift-requests

- [ ] `/api/shift-requests`
- [ ] `/api/shift-requests/my`

## /api/shifts

- [ ] `/api/shifts`

## /api/store

- [ ] `/api/store/:id`
- [ ] `/api/store/performance`
- [ ] `/api/store/reports/attendance`
- [ ] `/api/store/reports/sales`

## /api/v1

- [ ] `/api/v1/admin/hopkid-reports`

