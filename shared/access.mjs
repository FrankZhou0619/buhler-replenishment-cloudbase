export const assignableRoles = Object.freeze({
  worker: '布勒操作员',
  lead: '布勒线长',
  customer_admin: '布勒管理员',
  resident: 'Bossard 驻场',
  os: 'Bossard 5S',
  qe: 'Bossard QE',
  admin: '最高管理员'
});

export const roleLabels = Object.freeze({
  ...assignableRoles, refill: '补料员（旧版）', inspector: '巡检员（旧版）', operator: '通用操作员（旧版）'
});

const supervisor = ['report', 'cancelOthers', 'dispatch', 'sendMail'];
const permissions = {
  worker: ['report', 'dispatch'],
  lead: supervisor,
  customer_admin: supervisor,
  resident: ['report', 'dispatch', 'refill', 'importInventory'],
  os: [],
  qe: [],
  admin: [...supervisor, 'refill', 'manage', 'importInventory', 'recordFiveS', 'inspectFiveS'],
  // Retain historical grants so existing environments can migrate staff individually.
  refill: ['refill'],
  inspector: [...supervisor, 'inspectFiveS'],
  operator: ['report', 'dispatch', 'recordFiveS']
};

export function permits(role, action) {
  return Object.hasOwn(permissions, role) && permissions[role].includes(action);
}
