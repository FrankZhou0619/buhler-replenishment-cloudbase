export type AssignedRole = 'worker' | 'lead' | 'customer_admin' | 'resident' | 'os' | 'qe' | 'admin';
export type Role = AssignedRole | 'refill' | 'inspector' | 'operator';
export const assignableRoles: Readonly<Record<AssignedRole, string>>;
export const roleLabels: Readonly<Record<Role, string>>;
export function permits(role: Role, action: 'report' | 'cancelOthers' | 'dispatch' | 'sendMail' | 'refill' | 'manage' | 'importInventory' | 'recordFiveS' | 'inspectFiveS'): boolean;
