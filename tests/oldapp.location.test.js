/** Distance to the store and the position while at work in the old HRM app. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { skip } = require('./support/api');
const { startOldApp, STORE } = require('./support/oldApp');

let app;
test.before(async () => {
  if (!skip) app = await startOldApp();
});
test.after(() => app?.stop());
const AWAY = { latitude: 19.07, longitude: 72.83 };

test('the distance to the store follows the rule of the punch', { skip }, async () => {
  const { asha, stores } = app;
  const near = (await asha.post('/mobile/geofence/check', STORE)).result;
  assert.deepEqual([near.isWithinGeofence, near.distance, near.maxRadius, near.officeName], [true, 0, 50, stores[0].name]);
  const far = (await asha.post('/mobile/geofence/check', AWAY)).result;
  assert.equal(far.isWithinGeofence, false);
  assert.ok(far.distance > 1000 && far.distance < 1200);
  const { data } = await asha.get(`/mobile/distance/current?latitude=${AWAY.latitude}&longitude=${AWAY.longitude}`);
  assert.equal(data.distance, 1.11);
  assert.equal((await asha.try('POST', '/mobile/geofence/check', {})).status, 400);
  assert.equal((await asha.get('/mobile/distance/office-info')).data.office.radius, 50);
  // The test database keeps every branch, so her office may not be on the first page of the list.
  const { office } = (await asha.get('/mobile/distance/office-info')).data;
  let found;
  for (let offset = 0; !found; offset += 100) {
    const { geofences, pagination } = await asha.get(`/mobile/geofence/offices?limit=100&offset=${offset}`);
    found = geofences.find((row) => row.id === office.id);
    if (!pagination.hasMore) break;
  }
  assert.equal(found?.maxPunchRadiusMeters, 50);
  await asha.post('/mobile/attendance/punch-in', STORE);
  const { history, summary } = (await asha.get('/mobile/distance/history?limit=30')).data;
  assert.deepEqual([history[0].distance, history[0].locationStatus, summary.totalRecords], [0, 'IN_OFFICE', 1]);
});

test('positions are kept only at work, and late ones only for the way', { skip }, async () => {
  const { asha, ravi, hr, crm } = app;
  const ping = (who, place, at = Date.now()) => who.post('/mobile/location/ping', { lat: place.latitude, lon: place.longitude, status: 'IN_BOUNDS', timestamp: new Date(at).toISOString() });
  assert.equal((await ping(ravi, STORE)).data.tracking, false);
  assert.equal(await crm.hrLocationPoint.count({ where: { employee_id: ravi.id } }), 0);
  // The server measures by itself whether somebody is outside.
  assert.equal((await ping(asha, AWAY)).data.isOutside, true);
  await ping(asha, STORE, Date.now() - 3 * 3600000);
  assert.equal(await crm.hrLocationPoint.count({ where: { employee_id: asha.id } }), 1);
  await crm.hrAttendance.updateMany({ where: { employee_id: asha.id }, data: { check_in: new Date(Date.now() - 5 * 3600000) } });
  await ping(asha, STORE, Date.now() - 3 * 3600000);
  assert.equal(await crm.hrLocationPoint.count({ where: { employee_id: asha.id } }), 2);
  const { locations } = await hr.get('/mobile/tracking/live');
  assert.equal(locations.find((row) => row.employeeId === asha.id).currentLocation.latitude, AWAY.latitude);
  assert.equal((await asha.try('GET', '/mobile/tracking/live')).status, 403);
});
