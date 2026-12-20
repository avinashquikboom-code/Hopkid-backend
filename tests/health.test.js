const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const app = require('../src/app');

const request = (server, method, path) =>
  new Promise((resolve, reject) => {
    const addr = server.address();
    const req = http.request(
      { hostname: '127.0.0.1', port: addr.port, path, method },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          resolve({ status: res.statusCode, body: JSON.parse(raw || '{}') });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });

test('GET /api/v1/health returns UP', async () => {
  const server = app.listen(0);
  try {
    const res = await request(server, 'GET', '/api/v1/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.service, 'Hopkid-backend');
    assert.equal(res.body.status, 'UP');
  } finally {
    server.close();
  }
});

test('All modular domain health endpoints return UP (without HRM)', async () => {
  const server = app.listen(0);
  try {
    for (const domain of ['ecommerce', 'delivery-agent', 'pos', 'crm', 'auth']) {
      const res = await request(server, 'GET', `/api/v1/${domain}/health`);
      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.status, 'UP');
    }
    const hrmRes = await request(server, 'GET', '/api/v1/hrm/health');
    assert.equal(hrmRes.status, 404);
  } finally {
    server.close();
  }
});

test('Unknown route returns 404 JSON', async () => {
  const server = app.listen(0);
  try {
    const res = await request(server, 'GET', '/api/v1/does-not-exist');
    assert.equal(res.status, 404);
    assert.equal(res.body.success, false);
  } finally {
    server.close();
  }
});
