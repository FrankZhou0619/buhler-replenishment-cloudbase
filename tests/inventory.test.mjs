import assert from 'node:assert/strict';
import test from 'node:test';
import { parseInventoryRows } from '../shared/inventory.mjs';
import { createService } from '../functions/replenishmentApi/service.mjs';
import { memoryStore } from './memory-store.mjs';

test('inventory parser uses VMI G and Shanghai C, sums Shanghai repeats, and reports an incomplete export', () => {
  assert.deepEqual(parseInventoryRows([['新料号', 'VMI在库数'], [' unn -001 ', '0']], 'vmi'), {
    items: [['UNN-001', 0]], incomplete: false
  });
  const head = ['客户料号', '库存', 'Item Number', 'Warehouse', 'Inventory ...'];
  assert.deepEqual(parseInventoryRows([
    head, ['unn-001', '154999.99999999997', '1', 'SHA', 'PCS'],
    ['UNN -001', '10', '2', 'SHA', 'PCS'], ['', '', 'Some data may have been omitted.', '', '']
  ], 'shanghai'), { items: [['UNN-001', 155010]], incomplete: true });
  assert.throws(() => parseInventoryRows([head, ['X', '2', '1', 'SHA', 'BOX']], 'shanghai'), /库存单位/);
  assert.throws(() => parseInventoryRows([['新料号', 'VMI在库数'], ['X', '']], 'vmi'), /库存数量无效/);
  assert.throws(() => parseInventoryRows([['新料号', 'VMI在库数'], ['X', '5'], [' x ', '5']], 'vmi'), /料号重复/);
});

test('inventory snapshots are independent, values are scoped by rack, and a rejected import leaves the last version intact', async () => {
  const store = memoryStore();
  const catalog = [{ BX: '43/1', L: 'UXN -001' }, { BX: '44/1', L: 'UXN-002' }];
  const layout = [{ rack: 43, cells: [{ location: '43/1' }] }, { rack: 44, cells: [{ location: '44/1' }] }];
  let now = '2026-12-02T03:04:05Z';
  const api = createService({ store, catalog, layout, config: { APP_ADMIN_UIDS: 'admin' }, clock: () => now });
  const call = (path, body = {}, uid = 'admin', method = 'GET') => api({ method, path, body }, { uid });
  const warehouse = (body, uid) => call('/api/inventory', body, uid, 'POST');
  const detail = (location, uid) => call('/api/inventory/vmi', { location }, uid);
  assert.equal((await call('/api/access/member/save', {
    originalUid: null, uid: 'worker1', role: 'worker', username: 'worker1', label: '测试人员',
    enabled: true, revision: 0, rackScopes: ['M4']
  }, 'admin', 'POST')).status, 200);

  assert.equal((await call('/api/access/member/save', {
    originalUid: null, uid: 'resident1', role: 'resident', username: 'resident1', label: '驻厂人员',
    enabled: true, revision: 1, rackScopes: ['M4']
  }, 'admin', 'POST')).status, 200);
  const upload = { source: 'vmi', items: [['UXN-001', 0], ['UXN-002', 12]], incomplete: false };
  assert.equal((await warehouse(upload, 'worker1')).status, 403);
  assert.deepEqual(await detail('43/1', 'worker1'), { status: 200, data: null });
  assert.deepEqual((await warehouse(upload)).data, { importedAt: now, count: 2, incomplete: false });
  assert.equal((await warehouse({ source: 'shanghai', items: [['UXN-001', 666]], incomplete: true })).status, 200);
  assert.deepEqual((await detail('43/1', 'worker1')).data, { importedAt: now, quantity: 0 });
  assert.equal((await detail('44/1', 'worker1')).status, 403);
  assert.equal((await call('/api/inventory', {}, 'worker1')).status, 403);
  assert.deepEqual((await store.get('state', 'warehouse-inventory-shanghai')).items, [['UXN-001', 666]]);
  assert.equal((await call('/api/inventory')).data.shanghai.items, undefined);
  assert.equal((await call('/api/inventory', { detail: 'shanghai' }, 'worker1')).status, 403);
  for (const uid of ['admin', 'resident1']) {
    const stock = await call('/api/inventory', { detail: 'shanghai' }, uid);
    assert.deepEqual(stock, { status: 200, data: { importedAt: now, count: 1, incomplete: true, items: [['UXN-001', 666]] } });
  }
  assert.equal((await call('/api/state')).data.shanghai, undefined);

  assert.equal((await warehouse({ ...upload, items: [[42, 1]] })).status, 400);
  assert.equal((await warehouse({ ...upload, items: [['UXN-001', -5]] })).status, 400);
  assert.equal((await detail('43/1', 'worker1')).data.quantity, 0);
  now = '2026-12-02T04:00:00Z';
  assert.equal((await call('/api/inventory', {}, 'resident1')).status, 200);
  assert.equal((await warehouse({ ...upload, items: [['UXN-001', 20]] }, 'resident1')).status, 200);
  assert.equal((await store.get('state', 'warehouse-inventory-vmi')).importedBy, 'resident1');
  assert.deepEqual((await detail('43/1', 'worker1')).data, { importedAt: now, quantity: 20 });
  assert.equal((await detail('44/1')).data, null);
});

test('called bins and order lines use warehouse availability, and completed lines stay completed after a new call', async () => {
  const store = memoryStore();
  const catalog = [
    { BX: '1/1', L: 'VMI-PART', BI: '10' }, { BX: '1/2', L: 'SHA-PART', BI: '10' },
    { BX: '1/3', L: 'LOW-PART', BI: '10' }, { BX: '1/4', L: 'UNKNOWN-PART', BI: '10' }
  ];
  const api = createService({ store, catalog, layout: [], config: { APP_ADMIN_UIDS: 'admin' } });
  const send = (path, body) => api({ method: 'POST', path, body }, { uid: 'admin' });
  const state = async () => (await api({ method: 'GET', path: '/api/state' }, { uid: 'admin' })).data;
  const importStock = (source, items) => send('/api/inventory', { source, items, incomplete: false });
  assert.equal((await importStock('vmi', [['VMI-PART', 10], ['SHA-PART', 9], ['LOW-PART', 9], ['UNKNOWN-PART', 0]])).status, 200);
  assert.equal((await importStock('shanghai', [['SHA-PART', 10], ['LOW-PART', 9]])).status, 200);
  let counter = 0;
  const update = (location, revision, target) => send('/api/bin', {
    target, location, expectedRevision: revision, operationId: `inventory-call-000${++counter}`
  });
  for (const item of catalog) assert.equal((await update(item.BX, 0, 'pending')).status, 200);
  let snapshot = await state();
  assert.deepEqual(snapshot.bins.map(bin => bin.replenishment_state), ['vmi', 'shanghai', 'shortage', 'unknown']);
  assert.equal((await send('/api/requests', {
    locations: catalog.map(item => item.BX), operationId: 'inventory-order-00001'
  })).status, 200);
  snapshot = await state();
  assert.deepEqual(snapshot.orders[0].items.map(item => item.replenishment_state), ['vmi', 'shanghai', 'shortage', 'unknown']);
  assert.equal((await update('1/1', 2, 'full')).status, 200);
  assert.equal((await state()).bins[0].replenishment_state, 'idle');
  assert.equal((await update('1/1', 3, 'pending')).status, 200);
  assert.equal((await importStock('vmi', [['VMI-PART', 0], ['SHA-PART', 9], ['LOW-PART', 0]])).status, 200);
  assert.equal((await importStock('shanghai', [['VMI-PART', 0], ['SHA-PART', 10], ['LOW-PART', 0]])).status, 200);
  snapshot = await state();
  assert.equal(snapshot.bins[0].replenishment_state, 'shortage');
  assert.equal(snapshot.orders[0].items[0].replenishment_state, 'completed');
});
