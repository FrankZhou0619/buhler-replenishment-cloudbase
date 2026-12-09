import { createHash, randomBytes } from 'node:crypto';
import { assignableRoles, permits, roleLabels } from '../../shared/access.mjs';
import { employeeGroups, hashEmployeePassword, newEmployeeLoginId, validEmployeePassword, verifyEmployeePassword } from './employee-credentials.mjs';
import { fail } from './app-error.mjs';

const groupKeys = [
  ['APP_ADMIN_UIDS', 'admin'], ['APP_INSPECTOR_UIDS', 'inspector'],
  ['APP_REFILL_UIDS', 'refill'], ['APP_ALLOWED_UIDS', 'operator']
];
const legacyScopes = ['M4', 'M5'];
const directoryId = 'access-directory';
const newFaceAuthId = () => 'face_' + randomBytes(12).toString('hex');
const faceReferenceId = uid => 'face-reference-' + createHash('sha256').update(uid).digest('hex');
const uidText = value => typeof value === 'string' ? value.trim() : '';
export const normalizeUsername = value => typeof value === 'string' ? value.trim().normalize('NFKC').toLowerCase() : '';
const freshFace = (allowed = false) => ({
  allowed, enrollmentId: allowed ? randomBytes(12).toString('hex') : '',
  authId: '', enrolledAt: '', consentVersion: '', consentAt: ''
});
const faceTicketId = member => member.employee
  ? 'face_' + createHash('sha256').update(member.face.authId + ':' + member.employee.loginId).digest('base64url')
  : member.face.authId;
const getMember = (directory, uid) => directory.members.find(member => member.uid === uid);
const publicMember = member => ({
  uid: member.uid, username: member.username, label: member.label, role: member.role, enabled: member.enabled,
  rackScopes: member.rackScopes ?? null, employee: Boolean(member.employee),
  faceStatus: member.face.authId ? 'bound' : member.face.allowed ? 'ready' : 'off', enrolledAt: member.face.enrolledAt
});

export function createAccess({ store, config = {}, clock = () => new Date().toISOString(), getScopes = async () => ({ scopeOptions: legacyScopes.map(key => ({ key, label: key, kind: 'rack' })) }) }) {
  const rescueAdmins = new Set();
  const legacy = new Map();
  let labels = {};
  try { labels = JSON.parse(config.APP_USER_LABELS || '{}') || {}; } catch { /* UID is the fallback label. */ }
  for (const [key, role] of groupKeys) {
    for (const uid of String(config[key] || '').split(/[;,，；\s]+/).filter(Boolean)) {
      if (role === 'admin') rescueAdmins.add(uid);
      if (legacy.has(uid)) continue;
      legacy.set(uid, {
        uid, username: '', label: typeof labels[uid] === 'string' ? labels[uid].slice(0, 60) : uid,
        role, enabled: true, face: freshFace()
      });
    }
  }
  const configured = rescueAdmins.size > 0;
  const getEmployeeGroups = directory => {
    const groups = directory.employeeGroupBindings === undefined ? employeeGroups(config)
      : employeeGroups({ APP_EMPLOYEE_GROUP_UIDS: JSON.stringify(directory.employeeGroupBindings) });
    for (const [role, uid] of groups.bindings) {
      if ((role === 'admin') !== rescueAdmins.has(uid)) groups.bindings.delete(role);
    }
    return { bindings: groups.bindings, status: groups.status === 'invalid' ? 'invalid' : groups.bindings.size ? 'ready' : 'missing' };
  };
  const enabledEmployee = (member, groups) => Boolean(member?.enabled && member.employee &&
    groups.has(member.role) && groups.get(member.role) === member.employee.groupUid);
  const activeMember = (directory, member) => member?.enabled &&
    (!member.employee || enabledEmployee(member, getEmployeeGroups(directory).bindings));
  const faceEnabled = config.APP_FACE_ENABLED === '1';
  const notice = config.APP_FACE_NOTICE?.trim().slice(0, 3500) || '';
  const noticeVersion = config.APP_FACE_NOTICE_VERSION?.trim().slice(0, 60) || '';
  const faceConfigured = faceEnabled && Boolean(notice && noticeVersion);
  const read = async (target = store) => await target?.get('state', directoryId) || { revision: 0, members: [], changes: [] };
  const legacyMember = (directory, uid) =>
    !rescueAdmins.has(uid) && directory.revokedLegacyUids?.includes(uid) ? undefined : legacy.get(uid);
  const effectiveMember = (directory, uid) => getMember(directory, uid) || legacyMember(directory, uid);
  const effectiveRole = member => rescueAdmins.has(member.uid) ? 'admin' : member.role;

  function recordChange(directory, actorUid, uid, action, previousUid) {
    directory.revision++;
    const change = { actorUid, uid, action, at: clock(), ...(previousUid ? { previousUid } : {}) };
    directory.changes = [change, ...directory.changes].slice(0, 100);
  }

  async function revokeMembership(tx, directory, member) {
    // A deleted legacy member must not fall back to an environment-variable grant.
    if (legacy.has(member.uid) && !directory.revokedLegacyUids?.includes(member.uid)) {
      directory.revokedLegacyUids = [...(directory.revokedLegacyUids || []), member.uid];
    }
    if (member.face.authId) await tx.set('state', faceReferenceId(member.uid), { erasedAt: clock() });
  }

  function requireAdmin(directory, actor) {
    const member = effectiveMember(directory, actor.uid);
    fail(!member?.enabled || !permits(effectiveRole(member), 'manage'), '只有管理员可以修改人员与权限。', 403);
    fail(member.employee && (!activeMember(directory, member) ||
      (actor.authMethod !== 'face' && member.employee.loginId !== actor.employeeLoginId)), '员工登录已失效，请重新登录。', 401);
    fail(actor.authMethod === 'face' && faceTicketId(member) !== actor.faceAuthId, '刷脸登录已失效，请使用账号密码重新登录。', 401);
  }

  async function authorize(identity) {
    fail(!identity?.uid || identity.anonymous, '请先登录。', 401);
    fail(!configured, '后台尚未配置APP_ADMIN_UIDS。请管理员在云函数环境变量填写首个管理员UID。', 503);
    const directory = await read();
    const { bindings } = getEmployeeGroups(directory);
    const custom = typeof identity.customUserId === 'string' ? identity.customUserId : '';
    if (custom.startsWith('employee_')) {
      const member = directory.members.find(row => row.employee?.loginId === custom);
      fail(!enabledEmployee(member, bindings), '员工登录已失效，请重新登录。', 401);
      return { uid: member.uid, role: member.role, label: member.label, authMethod: 'employee', employeeLoginId: custom, rackScopes: member.rackScopes ?? [] };
    }
    const face = custom.startsWith('face_');
    if (face) {
      const member = faceConfigured && directory.members.find(row => row.face.allowed && row.face.authId && faceTicketId(row) === custom &&
        row.face.consentVersion === noticeVersion && activeMember(directory, row));
      fail(!member, '刷脸登录已失效，请使用账号密码重新登录。', 401);
      return { uid: member.uid, role: effectiveRole(member), label: member.label, authMethod: 'face', faceAuthId: custom, rackScopes: member.rackScopes ?? (member.employee ? [] : null) };
    }
    fail([...bindings.values()].includes(String(identity.uid)) && !rescueAdmins.has(String(identity.uid)), '请使用已开通的员工个人账号登录。', 403);
    const member = effectiveMember(directory, String(identity.uid));
    fail(!member?.enabled || member.employee, '此账号未加入权限组或已停用，请联系管理员。', 403);
    return { uid: member.uid, role: effectiveRole(member), label: member.label, authMethod: 'password', rackScopes: member.rackScopes ?? null };
  }

  async function directoryView(directory, target = store) {
    const { status: employeeGroupStatus, bindings } = getEmployeeGroups(directory);
    const members = new Map([...legacy].filter(([uid]) => legacyMember(directory, uid)));
    for (const member of directory.members) members.set(member.uid, member);
    const businessBindings = [...bindings].filter(([role]) => role !== 'admin');
    return {
      revision: directory.revision, faceConfigured, employeeGroupStatus,
      employeeRoles: businessBindings.map(([role]) => role), employeeGroupBindings: Object.fromEntries(businessBindings),
      adminUids: [...rescueAdmins], ...await getScopes(target),
      members: [...members.values()].map(member => ({
        ...publicMember(member), role: effectiveRole(member), protected: rescueAdmins.has(member.uid)
      })),
      changes: directory.changes
    };
  }

  async function overview(actor) {
    const directory = await read();
    requireAdmin(directory, actor);
    return directoryView(directory);
  }

  function prepareMember(directory, input, upsert, scopeKeys) {
    const uid = uidText(input.uid);
    const originalUid = upsert ? uid : input.originalUid === null ? null : uidText(input.originalUid);
    const username = typeof input.username === 'string' ? input.username.trim() : '';
    const usernameKey = normalizeUsername(username);
    const label = typeof input.label === 'string' ? input.label.trim() : '';
    fail(!/^[a-zA-Z0-9_.-]{4,128}$/.test(uid) || !usernameKey || usernameKey.length > 128 || /[\p{C}\s]/u.test(usernameKey) || !label || label.length > 60, '请填写完整用户 UID、CloudBase 登录账号与姓名。');
    fail(!Object.hasOwn(roleLabels, input.role) || typeof input.enabled !== 'boolean', '请填写有效的权限组与启用状态。');
    const scopes = input.rackScopes;
    fail(originalUid === '', '请选择要编辑的人员。');
    const uidChanged = originalUid !== null && originalUid !== uid;
    fail(uidChanged && rescueAdmins.has(originalUid), '由 APP_ADMIN_UIDS 授权的管理员 UID 须在云函数配置中管理。', 403);
    const stored = getMember(directory, originalUid);
    const current = stored || legacyMember(directory, originalUid);
    fail(current?.employee, '请通过员工账号表单管理该人员。', 409);
    const allowedScopes = new Set([...scopeKeys, ...(current?.rackScopes ?? [])]);
    fail(scopes !== undefined && (!Array.isArray(scopes) || new Set(scopes).size !== scopes.length ||
      scopes.some(key => typeof key !== 'string' || !allowedScopes.has(key))), '请选择有效的线体或货架范围。');
    fail(!Object.hasOwn(assignableRoles, input.role) && current?.role !== input.role, '请选择新版权限组。');
    fail(input.role === 'admin' && (current?.role !== 'admin' || uidChanged) && !rescueAdmins.has(uid),
      '新增最高管理员请使用 APP_ADMIN_UIDS。', 403);
    fail(!upsert && originalUid !== null && !current, '该人员已移除，请刷新名单。', 404);
    fail(originalUid !== uid && effectiveMember(directory, uid), '该 UID 已关联其他人员。请核对后重新输入。', 409);
    fail(rescueAdmins.has(uid) && (!input.enabled || input.role !== 'admin'), '由 APP_ADMIN_UIDS 授权的管理员须在云函数配置中管理。');
    fail(directory.members.some(row => row.uid !== originalUid && normalizeUsername(row.username) === usernameKey), '登录账号已关联到其他人员。', 409);

    const member = {
      uid, username, label, role: input.role, enabled: input.enabled,
      ...(scopes !== undefined ? { rackScopes: scopes } : current?.rackScopes ? { rackScopes: current.rackScopes } : !current ? { rackScopes: [] } : {}),
      face: input.enabled && !uidChanged ? current?.face || freshFace() : freshFace()
    };
    return { uid, originalUid, uidChanged, stored, current, member };
  }

  async function applyMember(tx, directory, actor, update, upsert) {
    const { uid, originalUid, uidChanged, stored, current, member } = update;
    if (uidChanged) await revokeMembership(tx, directory, current);
    else if (!member.enabled && current?.face.authId) await tx.set('state', faceReferenceId(uid), { erasedAt: clock() });
    directory.members = stored
      ? directory.members.map(row => row.uid === originalUid ? member : row)
      : [...directory.members, member];
    const action = uidChanged ? '更正 UID' : (upsert ? stored : current) ? '更新人员权限' : '加入权限组';
    recordChange(directory, actor.uid, uid, action, uidChanged ? originalUid : undefined);
  }

  async function editMember(actor, input, { upsert = false } = {}) {
    return store.transaction(async tx => {
      const directory = await read(tx);
      requireAdmin(directory, actor);
      fail(input.revision !== directory.revision, '人员设置已更新，请刷新后再保存。', 409);
      const { scopeOptions } = await getScopes(tx);
      const update = prepareMember(directory, input, upsert, scopeOptions.map(option => option.key));
      await applyMember(tx, directory, actor, update, upsert);
      await tx.set('state', directoryId, directory);
      return upsert ? { member: publicMember(update.member), revision: directory.revision } : directoryView(directory, tx);
    });
  }

  async function saveEmployeeGroups(actor, input) {
    fail(actor.authMethod !== 'password' || !rescueAdmins.has(actor.uid), '请使用基础 CloudBase 管理员账号配置权限组 UID。', 403);
    const values = input.bindings;
    const { status, bindings } = employeeGroups({ APP_EMPLOYEE_GROUP_UIDS: JSON.stringify(values) });
    fail(!values || status === 'invalid', '请填写有效且相互独立的 CloudBase UID。');
    fail(bindings.has('admin') || [...bindings.values()].some(uid => rescueAdmins.has(uid)),
      '最高管理员由 APP_ADMIN_UIDS 自动绑定。业务权限组请使用独立的 UID。');
    return store.transaction(async tx => {
      const directory = await read(tx);
      requireAdmin(directory, actor);
      fail(input.revision !== directory.revision, '人员设置已更新，请刷新后再保存。', 409);
      // Preserve any previously authorized administrator staff account. New administrator grants are managed in CloudBase.
      const previousAdminUid = getEmployeeGroups(directory).bindings.get('admin');
      directory.employeeGroupBindings = Object.fromEntries(bindings);
      if (previousAdminUid) directory.employeeGroupBindings.admin = previousAdminUid;
      for (const member of directory.members) {
        if (!member.employee || member.role === 'admin') continue;
        const groupUid = bindings.get(member.role) ?? null;
        if (groupUid === member.employee.groupUid) continue;
        member.employee.groupUid = groupUid;
        member.employee.loginId = newEmployeeLoginId();
      }
      recordChange(directory, actor.uid, actor.uid, '更新员工权限组 UID 绑定');
      await tx.set('state', directoryId, directory);
      return directoryView(directory, tx);
    });
  }

  async function saveEmployee(actor, input) {
    // Reject a non-administrator before spending resources on password hashing.
    requireAdmin(await read(), actor);
    const username = normalizeUsername(input.username);
    const label = typeof input.label === 'string' ? input.label.trim() : '';
    fail(!username || username.length > 64 || /[\p{C}\s]/u.test(username) || !label || label.length > 60 || typeof input.enabled !== 'boolean', '请填写唯一员工账号、姓名和已绑定的权限组。');
    fail(input.originalUid !== null && typeof input.originalUid !== 'string', '请选择要编辑的员工。');
    const password = input.password ? await hashEmployeePassword(input.password) : null;
    const nextUid = 'staff-' + randomBytes(16).toString('hex');
    const loginId = newEmployeeLoginId();
    return store.transaction(async tx => {
      const directory = await read(tx);
      requireAdmin(directory, actor);
      fail(input.revision !== directory.revision, '人员设置已更新，请刷新后再保存。', 409);
      const current = input.originalUid === null ? null : getMember(directory, input.originalUid);
      fail(input.role === 'admin' && current?.role !== 'admin', '最高管理员由 APP_ADMIN_UIDS 授权。', 403);
      const groupUid = getEmployeeGroups(directory).bindings.get(input.role);
      fail(!groupUid, '请先绑定该员工的权限组。');
      fail(input.originalUid !== null && !current?.employee, '员工账号不存在。', 404);
      fail(!current && !password, '请设置员工初始密码。');
      fail(directory.members.some(row => row.uid !== current?.uid && normalizeUsername(row.username) === username), '账号已被占用。', 409);
      const { scopeOptions } = await getScopes(tx);
      const allowedScopes = new Set([...scopeOptions.map(option => option.key), ...(current?.rackScopes ?? [])]);
      const scopes = input.rackScopes;
      fail(!Array.isArray(scopes) || new Set(scopes).size !== scopes.length || scopes.some(scope => !allowedScopes.has(scope)), '请选择有效的线体或货架权限。');
      const uid = current?.uid ?? nextUid;
      const member = { uid, username, label, role: input.role, enabled: input.enabled, rackScopes: scopes,
        face: input.enabled ? current?.face ?? freshFace() : freshFace(),
        employee: { groupUid, password: password ?? current.employee.password,
          loginId: !current || password || !input.enabled || current.role !== input.role || current.employee.groupUid !== groupUid ? loginId : current.employee.loginId } };
      if (!input.enabled && current?.face.authId) await tx.set('state', faceReferenceId(uid), { erasedAt: clock() });
      directory.members = current ? directory.members.map(row => row.uid === uid ? member : row) : [...directory.members, member];
      recordChange(directory, actor.uid, uid, current ? '更新员工账号' : '新增员工账号');
      await tx.set('state', directoryId, directory);
      return directoryView(directory, tx);
    });
  }

  async function employeeLogin(input, issueTicket) {
    const directory = await read();
    const { bindings } = getEmployeeGroups(directory);
    fail(!configured || !bindings.size, '员工账号登录尚未配置。', 503);
    const username = normalizeUsername(input.username);
    const password = input.password;
    fail(!username || username.length > 64 || !validEmployeePassword(password), '账号或密码错误。', 401);
    const member = directory.members.find(row => row.employee && normalizeUsername(row.username) === username);
    const attemptId = 'staff-login-rate-' + (member?.uid ?? 'unknown');
    const now = Date.parse(clock());
    await store.transaction(async tx => {
      const previous = await tx.get('state', attemptId);
      const active = previous && now < previous.until;
      fail(active && previous.count >= (member ? 10 : 60), '登录尝试过多，请稍后再试。', 429);
      await tx.set('state', attemptId, active ? { ...previous, count: previous.count + 1 } : { count: 1, until: now + 5 * 60_000 });
    });
    const verified = await verifyEmployeePassword(password, member?.employee.password);
    fail(!verified || !enabledEmployee(member, bindings), '账号或密码错误，或员工账号已停用。', 401);
    return { ticket: await issueTicket(member.employee.loginId) };
  }

  async function importMembers(actor, input) {
    fail(!['preview', 'commit'].includes(input.step) || !Array.isArray(input.rows) || !input.rows.length || input.rows.length > 25,
      '每批请选择 1–25 位人员。');
    const inspect = async (target, commit) => {
      const directory = await read(target);
      requireAdmin(directory, actor);
      if (commit) fail(input.revision !== directory.revision, '人员设置已更新，请重新预检。', 409);
      const { scopeOptions } = await getScopes(target);
      const scopeKeys = scopeOptions.map(option => option.key);
      const uids = new Set(), names = new Set(), entries = [], errors = [];
      for (const [index, row] of input.rows.entries()) {
        try {
          const uid = uidText(row?.uid), name = normalizeUsername(row?.username);
          fail(!row || row.role === 'admin' || effectiveMember(directory, uid)?.role === 'admin',
            '最高管理员通过云函数配置管理。');
          fail(!Object.hasOwn(assignableRoles, row.role) || !Array.isArray(row.rackScopes), '请选择业务角色和货架范围。');
          fail(uids.has(uid) || names.has(name), '本批次出现重复 UID 或登录名。');
          const update = prepareMember(directory, row, true, scopeKeys);
          entries.push(update);
          uids.add(uid);
          names.add(name);
        } catch (error) {
          if (typeof error?.status !== 'number') throw error;
          errors.push({ row: index + 2, message: error.message });
        }
      }
      if (!commit) return {
        revision: directory.revision, errors,
        entries: entries.map(({ current, member }) => ({
          uid: member.uid, label: member.label, username: member.username, role: member.role,
          rackScopes: member.rackScopes, enabled: member.enabled, action: current ? '更新' : '新增'
        }))
      };
      fail(errors.length > 0, '预检有错误，请修改导入内容后重试。', 409);
      for (const entry of entries) await applyMember(target, directory, actor, entry, true);
      await target.set('state', directoryId, directory);
      return directoryView(directory, target);
    };
    return input.step === 'commit' ? store.transaction(tx => inspect(tx, true)) : inspect(store, false);
  }

  async function removeMember(actor, input) {
    const uid = uidText(input.uid);
    fail(!uid, '请选择要删除的人员。');
    return store.transaction(async tx => {
      const directory = await read(tx);
      requireAdmin(directory, actor);
      fail(input.revision !== directory.revision, '人员设置已更新，请刷新后再删除。', 409);
      fail(rescueAdmins.has(uid), '由 APP_ADMIN_UIDS 授权的管理员须在云函数配置中管理。', 403);
      const member = effectiveMember(directory, uid);
      fail(!member, '该人员已移除，请刷新名单。', 404);
      await revokeMembership(tx, directory, member);
      directory.members = directory.members.filter(row => row.uid !== uid);
      recordChange(directory, actor.uid, uid, '删除人员');
      await tx.set('state', directoryId, directory);
      return directoryView(directory, tx);
    });
  }

  async function editFace(actor, input, self = false) {
    const uid = self ? actor.uid : input.uid;
    const action = self ? 'disable' : input.action;
    fail(!['allow', 'reset', 'disable'].includes(action), '人脸设置操作无效。');
    if (action !== 'disable') fail(!faceConfigured, '人脸登录尚未配置。', 503);
    return store.transaction(async tx => {
      const directory = await read(tx);
      if (!self) {
        requireAdmin(directory, actor);
        fail(input.revision !== directory.revision, '人员设置已更新，请刷新后再保存。', 409);
      }
      const member = getMember(directory, uid);
      fail(!member?.enabled || (action !== 'disable' && !activeMember(directory, member)), '请先保存并启用该人员的账号与权限组。', 404);
      fail(action === 'allow' && member.face.authId, '该账号已绑定人脸。', 409);
      if (action !== 'allow') await tx.set('state', faceReferenceId(uid), { erasedAt: clock() });
      member.face = freshFace(action !== 'disable');
      recordChange(directory, actor.uid, uid, { allow: '开放录入', reset: '重置人脸', disable: '停用并移除人脸' }[action]);
      await tx.set('state', directoryId, directory);
      return { member: publicMember(member), revision: directory.revision };
    });
  }

  async function ownFace(actor) {
    const directory = await read();
    const member = getMember(directory, actor.uid);
    return {
      faceConfigured, status: member ? publicMember(member).faceStatus : 'off',
      username: member?.username || '', label: actor.label, uid: actor.uid,
      enrolledAt: member?.face.enrolledAt || '',
      noticeChanged: Boolean(member?.face.authId && member.face.consentVersion !== noticeVersion),
      canEnroll: faceConfigured && actor.authMethod !== 'face' && Boolean(activeMember(directory, member) && member.face.allowed && !member.face.authId),
      notice, noticeVersion
    };
  }

  function enrollmentMember(directory, uid) {
    const member = getMember(directory, uid);
    fail(!faceConfigured || !activeMember(directory, member) || !member.face.allowed || member.face.authId, '当前账号的录入授权已失效。', 403);
    return member;
  }

  async function saveReference(challenge, encrypted) {
    return store.transaction(async tx => {
      const directory = await read(tx);
      const member = enrollmentMember(directory, challenge.uid);
      fail(member.face.enrollmentId !== challenge.enrollmentId || noticeVersion !== challenge.noticeVersion, '录入授权已更新，请重新录入。', 409);
      member.face = {
        allowed: true, enrollmentId: '', authId: newFaceAuthId(), enrolledAt: clock(),
        consentVersion: noticeVersion, consentAt: challenge.consentAt
      };
      await tx.set('state', faceReferenceId(member.uid), { authId: member.face.authId, encrypted });
      recordChange(directory, member.uid, member.uid, '完成人脸录入');
      await tx.set('state', directoryId, directory);
      return { enrolled: true };
    });
  }

  function loginMember(directory, username) {
    return directory.members.find(member => member.face.allowed && member.face.authId &&
      member.face.consentVersion === noticeVersion && normalizeUsername(member.username) === normalizeUsername(username) &&
      activeMember(directory, member));
  }

  return {
    saveEmployee, saveEmployeeGroups, employeeLogin,
    configured, faceConfigured, notice, noticeVersion, read, authorize, overview, editMember, importMembers, removeMember, editFace, ownFace,
    enrollmentMember, saveReference, loginMember, faceReferenceId, faceTicketId
  };
}
