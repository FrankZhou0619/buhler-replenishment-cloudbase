import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync } from 'node:crypto';
import cloudbase from '@cloudbase/node-sdk';
import { createAccess } from '../functions/replenishmentApi/access.mjs';
import { createFaceGateway } from '../functions/replenishmentApi/face-gateway.mjs';
import { createService } from '../functions/replenishmentApi/service.mjs';
import { memoryStore } from './memory-store.mjs';

const config = { APP_ADMIN_UIDS: 'owner-test', APP_RACK_M4: '1', APP_RACK_M5: '2', APP_ALLOWED_UIDS: 'group-worker',
  APP_EMPLOYEE_GROUP_UIDS: '{"worker":"group-worker","admin":"owner-test"}', APP_FACE_ORIGIN: 'https://site.example.test' };
const owner = { uid: 'owner-test' };
const initialPassword = 'synthetic-test-password-1';
const catalog = [{ BX: '1/1', L: 'SAMPLE', BI: '10' }];
const layout = [{ rack: 1, cells: [{ location: '1/1' }] }];

test('single-step employee login binds to the group and retains each employee identity', async () => {
  const store = memoryStore();
  const access = createAccess({ store, config });
  const api = createService({ store, config, catalog, layout });
  const request = (path, body, identity = owner) => api({ path, method: body ? 'POST' : 'GET', body }, identity);
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const signer = cloudbase.init({ env: 'auth-test-abc', credentials: { env_id: 'auth-test-abc', private_key: privateKey, private_key_id: 'test' } }).auth();
  const gateway = createFaceGateway(() => { throw new Error('Face initialization should not run'); }, config,
    body => access.employeeLogin(body, id => signer.createTicket(id)));
  const login = (username, password = initialPassword) => gateway({ httpMethod: 'POST', path: '/face-login', headers: { origin: config.APP_FACE_ORIGIN }, body: JSON.stringify({ action: 'employeeLogin', username, password }) });
  const employee = { originalUid: null, username: 'E001', label: '张三', role: 'worker', enabled: true, rackScopes: ['M4'], password: initialPassword, revision: 0 };
  const directory = (await request('/api/access')).data;
  assert.deepEqual(directory.employeeRoles, ['worker']);
  assert.deepEqual(directory.employeeGroupBindings, { worker: 'group-worker' });
  assert.deepEqual(directory.adminUids, ['owner-test']);
  const first = await request('/api/access/employee/save', employee);
  assert.equal(first.status, 200);
  const firstMember = first.data.members.find(row => row.employee);
  assert.ok(!JSON.stringify(first.data).includes('digest'));
  assert.equal((await request('/api/access/employee/save', { ...employee, username: 'ｅ００１', revision: 1 })).status, 409);
  assert.equal((await request('/api/access/employee/save', { ...employee, username: 'E002', label: '李四', revision: 1 })).status, 200);
  assert.equal((await request('/api/bootstrap', undefined, { uid: 'group-worker' })).status, 403);
  assert.equal((await login('E001', 'wrong-password')).statusCode, 401);
  const one = await login('Ｅ００１');
  const two = await login('e002');
  assert.equal(one.statusCode, 200);
  assert.equal(two.statusCode, 200);
  const identity = (response, uid) => {
    const token = JSON.parse(response.body).ticket.split('/@@/')[1];
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
    return { uid, customUserId: claims.uid };
  };
  const zhang = identity(one, 'cloud-zhang');
  const li = identity(two, 'cloud-li');
  const board = await request('/api/bootstrap', undefined, zhang);
  assert.equal(board.data.actor.label, '张三');
  assert.equal(board.data.actor.uid, firstMember.uid);
  assert.equal(board.data.actor.role, 'worker');
  assert.equal((await request('/api/access/employee/save', { ...employee, revision: 2 }, zhang)).status, 403);
  const operation = { location: '1/1', target: 'pending', expectedRevision: 0, operationId: 'employee-report-test' };
  assert.equal((await request('/api/bin', operation, zhang)).status, 200);
  assert.equal((await request('/api/bin', { ...operation, target: 'cancel', expectedRevision: 1, operationId: 'employee-cancel-test' }, li)).status, 403);
  assert.equal((await request('/api/state', undefined, zhang)).data.events[0].operator, '张三');
  assert.equal((await request('/api/access/employee/save', { ...employee, originalUid: firstMember.uid, revision: 2, password: 'synthetic-test-password-2' })).status, 200);
  assert.equal((await request('/api/bootstrap', undefined, zhang)).status, 401);
  const renewed = await login('E001', 'synthetic-test-password-2');
  assert.equal(renewed.statusCode, 200);
  assert.equal((await request('/api/bootstrap', undefined, identity(renewed, 'cloud-zhang-new'))).data.actor.uid, firstMember.uid);
  assert.equal((await request('/api/access/employee/save', { ...employee, originalUid: firstMember.uid, revision: 3, password: '', enabled: false })).status, 200);
  assert.equal((await request('/api/bootstrap', undefined, identity(renewed, 'cloud-zhang-new'))).status, 401);
});


test('the administrator can save a shared UID mapping once and use it from both functions', async () => {
  const settings = { ...config, APP_EMPLOYEE_GROUP_UIDS: undefined };
  const store = memoryStore();
  const api = createService({ store, config: settings, catalog, layout });
  const loginAccess = createAccess({ store, config: settings });
  const request = (path, body, identity = owner) => api({ path, method: body ? 'POST' : 'GET', body }, identity);
  const bindingsPath = '/api/access/employee/groups';
  const employeePath = '/api/access/employee/save';
  assert.equal((await request('/api/access')).data.employeeGroupStatus, 'missing');
  assert.equal((await request(bindingsPath, { bindings: { worker: 'group-worker', lead: 'group-worker' }, revision: 0 })).status, 400);
  assert.equal((await request(bindingsPath, { bindings: { admin: 'other-admin' }, revision: 0 })).status, 400);
  assert.equal((await request(bindingsPath, { bindings: { worker: owner.uid }, revision: 0 })).status, 400);
  const bound = await request(bindingsPath, { bindings: { worker: 'group-worker' }, revision: 0 });
  assert.equal(bound.status, 200);
  assert.deepEqual(bound.data.employeeRoles, ['worker']);
  assert.deepEqual(bound.data.employeeGroupBindings, { worker: 'group-worker' });
  assert.deepEqual(bound.data.adminUids, ['owner-test']);
  assert.equal((await request(employeePath, { originalUid: null, username: 'E100', label: '测试人员', role: 'admin',
    enabled: true, rackScopes: [], password: initialPassword, revision: 1 })).status, 403);
  assert.equal((await request(bindingsPath, { bindings: {}, revision: 0 })).status, 409);
  assert.equal((await request(employeePath, { originalUid: null, username: 'E101', label: '测试人员', role: 'worker',
    enabled: true, rackScopes: ['M4'], password: initialPassword, revision: 1 })).status, 200);
  const login = () => loginAccess.employeeLogin({ username: 'E101', password: initialPassword }, async id => id);
  const { ticket: original } = await login();
  const actor = await loginAccess.authorize({ uid: 'first-login', customUserId: original });
  assert.equal(actor.role, 'worker');
  assert.equal((await request(bindingsPath, { bindings: {}, revision: 2 }, { uid: 'first-login', customUserId: original })).status, 403);
  assert.equal((await request(bindingsPath, { bindings: { worker: 'new-worker-group' }, revision: 2 })).status, 200);
  await assert.rejects(loginAccess.authorize({ uid: 'first-login', customUserId: original }), { status: 401 });
  const { ticket: renewed } = await login();
  const newActor = await loginAccess.authorize({ uid: 'second-login', customUserId: renewed });
  assert.equal(newActor.uid, actor.uid);
  assert.equal((await request(bindingsPath, { bindings: {}, revision: 3 })).status, 200);
  await assert.rejects(login(), { status: 503 });
});
