import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { assignableRoles } from '../../shared/access.mjs';
import { fail } from './app-error.mjs';

const derive = promisify(scrypt);
const dummy = { salt: 'unregistered-account', digest: '0'.repeat(64) };
export const validEmployeePassword = value => typeof value === 'string' && value.length >= 10 && Buffer.byteLength(value) <= 256;
export const newEmployeeLoginId = () => 'employee_' + randomBytes(16).toString('base64url');

export function employeeGroups(config) {
  const raw = config.APP_EMPLOYEE_GROUP_UIDS?.trim();
  if (!raw) return { status: 'missing', bindings: new Map() };
  try {
    const values = JSON.parse(raw);
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('Expected a role mapping');
    const entries = Object.entries(values);
    if (entries.some(([role, uid]) => !Object.hasOwn(assignableRoles, role) ||
      typeof uid !== 'string' || !/^[\w.-]{4,128}$/.test(uid)) || new Set(entries.map(([, uid]) => uid)).size !== entries.length) {
      throw new Error('Invalid role or UID');
    }
    return { status: entries.length ? 'ready' : 'missing', bindings: new Map(entries) };
  } catch {
    return { status: 'invalid', bindings: new Map() };
  }
}

export async function hashEmployeePassword(password) {
  fail(!validEmployeePassword(password), '员工密码至少需要 10 个字符，且不能超过 256 字节。');
  const salt = randomBytes(16).toString('hex');
  return { salt, digest: (await derive(password, salt, 32)).toString('hex') };
}

export async function verifyEmployeePassword(password, credential = dummy) {
  const digest = await derive(password, credential.salt, 32);
  return timingSafeEqual(digest, Buffer.from(credential.digest, 'hex'));
}
