import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Camera, RefreshCw, ShieldCheck, UserPlus } from 'lucide-react';
import { apiFetch, faceGateway, faceLoginAvailable, employeeLoginAvailable } from '@cloud-client';
import { assignableRoles, roleLabels, type Role } from '../../shared/access.mjs';
import type { Actor } from '../lib/bootstrap';
import FaceCapture from './face-capture';

type FaceStatus = 'off' | 'ready' | 'bound';
type ScopeOption = { key: string; label: string; kind: 'line' | 'rack'; rackId?: number };
type MemberForm = { uid: string; username: string; label: string; role: Role; enabled: boolean; rackScopes: string[] };
type Member = Omit<MemberForm, 'rackScopes'> & { rackScopes: string[] | null; faceStatus: FaceStatus; enrolledAt: string; protected: boolean; employee?: boolean };
type Directory = { revision: number; faceConfigured: boolean; scopeOptions?: ScopeOption[]; employeeRoles?: Role[]; employeeGroupStatus?: 'ready' | 'missing' | 'invalid'; employeeGroupBindings?: Partial<Record<Role, string>>; adminUids?: string[]; invalidLineConfig?: boolean; members: Member[]; changes: { actorUid: string; uid: string; previousUid?: string; action: string; at: string }[] };
type Profile = {
  uid: string; username: string; label: string; status: FaceStatus; enrolledAt: string;
  canEnroll: boolean; faceConfigured: boolean; notice: string; noticeVersion: string; noticeChanged: boolean;
};

const defaultScopeOptions: ScopeOption[] = ['M4', 'M5'].map(key => ({ key, label: key, kind: 'rack' }));
const faceLabels: Record<FaceStatus, string> = { off: '未开通', ready: '待本人录入', bound: '已绑定' };
const newMember: MemberForm = { uid: '', username: '', label: '', role: 'worker', enabled: true, rackScopes: [] };
const date = (value: string) => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '—';
const groupOptions = Object.entries(assignableRoles) as [Role, string][];
const businessGroupOptions = groupOptions.filter(([role]) => role !== 'admin');
const failure = (value: unknown) => value instanceof Error ? value.message : '操作未完成，请重试。';

async function accessApi<T>(path: string, body?: object): Promise<T> {
  const response = await apiFetch(path, body ? { method: 'POST', body: JSON.stringify(body) } : undefined);
  const result = await response.json();
  if (!response.ok) throw new Error(result?.error || '操作未完成，请重试。');
  return result;
}

const importHeader = 'UID\t登录用户名\t姓名\t权限组\t货架\t启用状态';
type ImportPlan = { revision: number; errors: { row: number; message: string }[]; entries: (MemberForm & { action: string })[] };

function importRows(text: string) {
  const [header, ...lines] = text.replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
  if (header !== importHeader) throw new Error('请将示例表头和数据一起从 Excel 复制。UID 列请设为文本。');
  if (!lines.length || lines.length > 25) throw new Error('每批导入 1–25 位人员。');
  return lines.map((line, index) => {
    const fields = line.split('\t').map(value => value.trim());
    const [uid, username, label, roleLabel, rackList, status] = fields;
    const role = groupOptions.find(([key, name]) => name === roleLabel || key === roleLabel)?.[0];
    if (fields.length !== 6 || !role || !['启用', '停用'].includes(status)) {
      throw new Error(`第 ${index + 2} 行的列数、权限组或启用状态无效。`);
    }
    return { uid, username, label, role, rackScopes: rackList ? rackList.split(/[、,，\s]+/) : [], enabled: status === '启用' };
  });
}

function MemberImport({ onSaved }: { onSaved(directory: Directory): void }) {
  const [text, setText] = useState('');
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  async function run(step: 'preview' | 'commit') {
    setBusy(true);
    setSaved(false);
    setError('');
    try {
      const rows = importRows(text);
      if (step === 'preview') setPlan(await accessApi<ImportPlan>('/api/access/import', { step, rows }));
      else {
        if (!plan || plan.errors.length) return;
        onSaved(await accessApi<Directory>('/api/access/import', { step, rows, revision: plan.revision }));
        setPlan(null);
        setText('');
        setSaved(true);
      }
    } catch (e) { setError(failure(e)); setPlan(null); }
    finally { setBusy(false); }
  }
  return <details className="surface">
    <summary className="access-message access-import-summary">批量导入已开通人员</summary>
    <div className="access-form">
      <p>从 Excel 连同表头复制，每次最多 25 人。先在 CloudBase 开通账号，UID 列请设为文本。货架列可填 M4、M5、rack:45 或 line:一线，多个范围用逗号分隔。留空表示没有货架权限。</p>
      <pre className="access-import-template">{importHeader}</pre>
      <label>粘贴 Excel 表格<textarea className="access-import-input" rows={4} value={text} disabled={busy} onChange={e => { setText(e.target.value); setPlan(null); setSaved(false); }} /></label>
      <div className="face-actions">
        <button type="button" className="secondary-button" disabled={busy || !text} onClick={() => run('preview')}>预检</button>
        <button type="button" className="primary-button" disabled={busy || !plan?.entries.length || !!plan.errors.length} onClick={() => run('commit')}>确认导入</button>
      </div>
      {error && <p className="access-message login-error" role="alert">{error}</p>}
      {saved && <p role="status">批量授权已保存。</p>}
      {plan?.errors.map(item => <p key={item.row} role="alert">第 {item.row} 行 · {item.message}</p>)}
      {plan && <div className="table-scroll"><table>
        <thead><tr><th>变更</th><th>姓名与 UID</th><th>角色</th><th>货架</th><th>状态</th></tr></thead>
        <tbody>{plan.entries.map(entry => <tr key={entry.uid}><td>{entry.action}</td><td>{entry.label} · {entry.uid}</td>
          <td>{roleLabels[entry.role]}</td><td>{entry.rackScopes.join('、') || '无货架权限'}</td><td>{entry.enabled ? '启用' : '停用'}</td></tr>)}</tbody>
      </table></div>}
    </div>
  </details>;
}

function EmployeeGroupSettings({ bindings, canSave, busy, onSave }: {
  bindings: Partial<Record<Role, string>>;
  canSave: boolean;
  busy: boolean;
  onSave(bindings: Partial<Record<Role, string>>): void;
}) {
  const [values, setValues] = useState(bindings);
  const trimmed = Object.fromEntries(businessGroupOptions.map(([role]) => [role, values[role]?.trim() ?? '']).filter(([, uid]) => uid));
  const changed = businessGroupOptions.some(([role]) => (trimmed[role] || '') !== (bindings[role] || ''));
  return <details className="surface" open={Object.keys(bindings).length === 0 || undefined}>
    <summary className="access-message access-import-summary">配置六个业务权限组的 CloudBase UID</summary>
    <form className="access-form" onSubmit={event => { event.preventDefault(); if (canSave && changed && !busy) onSave(trimmed); }}>
      <p className="access-muted">每个业务权限组绑定一个 UID。最高管理员自动沿用云函数中的管理员账号。</p>
      <div className="access-fields">{businessGroupOptions.map(([role, title]) => <label key={role}>{title}
        <input value={values[role] || ''} disabled={!canSave || busy} autoComplete="off" spellCheck={false} maxLength={128}
          onChange={event => setValues(current => ({ ...current, [role]: event.target.value }))} />
      </label>)}</div>
      {canSave ? <>
        <p className="access-muted">修改或清除已绑定的 UID 会让该组员工重新登录。清除后，该组暂停员工登录。</p>
        <div className="face-actions"><button type="submit" className="primary-button" disabled={busy || !changed}>保存权限组绑定</button></div>
      </> : <p className="access-muted">使用基础 CloudBase 管理员账号登录后即可修改绑定。</p>}
    </form>
  </details>;
}

export function AccessSettings({ actor }: { actor: Actor }) {
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [form, setForm] = useState<MemberForm>(newMember);
  const [createMode, setCreateMode] = useState<'employee' | 'cloudbase'>('employee');
  const [staffPassword, setStaffPassword] = useState('');
  const [editTarget, setEditTarget] = useState<{ uid: string; revision: number } | null>(null);
  const [removing, setRemoving] = useState<Member | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const editForm = useRef<HTMLFormElement>(null);
  const uidField = useRef<HTMLInputElement>(null);
  const usernameField = useRef<HTMLInputElement>(null);
  const removeDialog = useRef<HTMLDialogElement>(null);
  const editing = directory?.members.find(member => member.uid === editTarget?.uid);
  const availableEmployeeRoles = (directory?.employeeRoles ?? []).filter(role => role !== 'admin');
  const employeeRoleOptions = editing?.employee && editing.role === 'admin' ? [...availableEmployeeRoles, 'admin'] : availableEmployeeRoles;
  const employeeMode = editing ? Boolean(editing.employee) : createMode === 'employee';
  const employeeRole = employeeRoleOptions.includes(form.role) ? form.role : editing ? undefined : availableEmployeeRoles[0];
  const selectedRole = employeeMode ? employeeRole : form.role;
  const uidChanged = !employeeMode && editTarget !== null && editTarget.uid !== form.uid.trim();

  async function refresh() {
    const updated = await accessApi<Directory>('/api/access');
    setDirectory(updated);
    if (editTarget && editTarget.revision !== updated.revision) {
      edit(null);
      setNotice('人员名单已更新，请重新选择要编辑的人员。');
    }
  }

  useEffect(() => { void refresh().catch(e => setError(failure(e))); }, []);

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setNotice('');
    setError('');
    try { await operation(); } catch (e) { setError(failure(e)); }
    finally { setBusy(false); }
  }

  function edit(member: Member | null) {
    setStaffPassword('');
    setEditTarget(member && directory ? { uid: member.uid, revision: directory.revision } : null);
    setForm(member ? { uid: member.uid, label: member.label, username: member.username, role: member.role, enabled: member.enabled, rackScopes: member.rackScopes ?? [] } : newMember);
  }

  function startEdit(member: Member) {
    setError('');
    setNotice('');
    edit(member);
    editForm.current?.scrollIntoView({ block: 'nearest' });
    (member.protected || member.employee ? usernameField : uidField).current?.focus({ preventScroll: true });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !directory) return;
    await run(async () => {
      const updated = await accessApi<Directory>(employeeMode ? '/api/access/employee/save' : '/api/access/member/save', {
        ...form, role: selectedRole, ...(employeeMode ? { password: staffPassword } : {}),
        originalUid: editTarget?.uid ?? null, revision: editTarget?.revision ?? directory.revision
      });
      setDirectory(updated);
      edit(null);
      setNotice(uidChanged ? 'UID 已更正。' : '人员权限已保存。');
    });
  }

  async function remove(event: FormEvent) {
    event.preventDefault();
    if (busy || !directory || !removing) return;
    await run(async () => {
      const updated = await accessApi<Directory>('/api/access/member/remove', { uid: removing.uid, revision: directory.revision });
      setDirectory(updated);
      if (editTarget?.uid === removing.uid) edit(null);
      else if (editTarget?.revision === directory.revision) setEditTarget({ ...editTarget, revision: updated.revision });
      setNotice(`已删除 ${removing.label} 的人员记录。`);
      removeDialog.current?.close();
    });
  }

  function changeFace(member: Member, action: 'allow' | 'reset' | 'disable') {
    if (!directory) return;
    void run(async () => {
      await accessApi('/api/access/face', { uid: member.uid, action, revision: directory.revision });
      await refresh();
      setNotice(action === 'disable' ? '已停用刷脸并移除参考图。' : '已开放录入，请员工用账号密码登录后操作。');
    });
  }

  const scopeOptions = directory?.scopeOptions ?? defaultScopeOptions;
  const concreteRacks = new Map(scopeOptions.filter(option => option.rackId && option.key.startsWith('rack:'))
    .map(option => [option.rackId, option]));
  const visibleScopes = scopeOptions.filter(option => !concreteRacks.has(option.rackId) || option.key.startsWith('rack:'));
  const scopeByKey = new Map(scopeOptions.map(option => [option.key, concreteRacks.get(option.rackId) ?? option]));
  const inactiveScopes = form.rackScopes.filter(key => !scopeByKey.has(key));
  const scopeLabelsFor = (scopes: string[]) => [...new Set(scopes.map(key => scopeByKey.get(key)?.label ?? `${key}（当前未配置）`))].join('、');
  function scopeCheck({ key, label }: Pick<ScopeOption, 'key' | 'label'>) {
    const matches = (scope: string) => (scopeByKey.get(scope)?.key ?? scope) === key;
    return <label className="access-check" key={key}>
      <input type="checkbox" checked={form.rackScopes.some(matches)} disabled={busy}
        onChange={e => {
          const checked = e.target.checked;
          setForm(current => ({ ...current, rackScopes: [...current.rackScopes.filter(scope => !matches(scope)), ...(checked ? [key] : [])] }));
        }} />
      {label}
    </label>;
  }

  function saveGroupBindings(bindings: Partial<Record<Role, string>>) {
    if (!directory) return;
    void run(async () => {
      const updated = await accessApi<Directory>('/api/access/employee/groups', { bindings, revision: directory.revision });
      setDirectory(updated);
      edit(null);
      setCreateMode('employee');
      setNotice('权限组 UID 已保存，现在可以新增员工账号。');
    });
  }

  return <div className="access-settings">
    {directory?.employeeGroupBindings && <EmployeeGroupSettings key={JSON.stringify(directory.employeeGroupBindings)}
      bindings={directory.employeeGroupBindings} canSave={actor.authMethod === 'password' && directory.members.some(member => member.uid === actor.uid && member.protected)}
      busy={busy} onSave={saveGroupBindings} />}
    <section className="surface">
      <div className="section-top"><h2><ShieldCheck size={18} />权限组成员</h2>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => run(refresh)}><RefreshCw size={14} />刷新</button>
      </div>
      {error && <p className="access-message login-error" role="alert">{error}</p>}
      {notice && <p className="access-message" role="status">{notice}</p>}
      {directory?.employeeGroupBindings && <div className="table-scroll"><table>
        <thead><tr><th>权限组</th><th>CloudBase UID</th><th>绑定状态</th></tr></thead>
        <tbody>{groupOptions.map(([role, title]) => {
          const uid = role === 'admin' ? directory.adminUids?.join('、') : directory.employeeGroupBindings?.[role];
          return <tr key={role}><td><b>{title}</b></td><td>{uid ? <code>{uid}</code> : '—'}</td>
            <td>{uid ? role === 'admin' ? '系统自动绑定' : '已绑定' : '待配置'}</td></tr>;
        })}</tbody>
      </table></div>}
    </section>
    {directory && <section className="surface">
      <div className="section-top"><h2><UserPlus size={18} />人员账号与个人权限</h2></div>
      <div className="table-scroll"><table>
        <thead><tr><th>姓名与账号</th><th>CloudBase 用户 UID</th><th>权限组</th><th>线体与货架权限</th><th>账号状态</th><th>人脸登录</th><th>操作</th></tr></thead>
        <tbody>{directory.members.map(member => <tr key={member.uid}>
          <td><b>{member.label}</b>{member.username && <div className="access-muted">{member.username}</div>}</td>
          <td>{member.employee ? '看板员工账号' : <code>{member.uid}</code>}</td>
          <td>{roleLabels[member.role]}</td>
          <td>{member.protected || member.role === 'admin' ? '全部货架' : member.rackScopes === null ? '旧版权限 · 待配置' : scopeLabelsFor(member.rackScopes) || '无货架权限'}</td>
          <td>{member.enabled ? '启用' : '停用'}</td>
          <td><span>{faceLabels[member.faceStatus]}</span>{member.enrolledAt && <div className="access-muted">{date(member.enrolledAt)}</div>}</td>
          <td><div className="access-row-actions">
            <button type="button" className="text-button" disabled={busy} aria-label={`编辑人员 ${member.label}`} onClick={() => startEdit(member)}>编辑人员</button>
            {directory.faceConfigured && member.enabled && member.username && member.faceStatus === 'off' &&
              <button type="button" className="text-button" disabled={busy} onClick={() => changeFace(member, 'allow')}>开放录入</button>}
            {directory.faceConfigured && member.faceStatus === 'bound' &&
              <button type="button" className="text-button" disabled={busy} onClick={() => changeFace(member, 'reset')}>重置并允许重录</button>}
            {member.faceStatus !== 'off' &&
              <button type="button" className="text-button" disabled={busy} onClick={() => changeFace(member, 'disable')}>停用并移除人脸</button>}
            {member.protected ? <span className="access-muted">后台配置</span> :
              <button type="button" className="text-button access-danger" disabled={busy}
                aria-label={`删除人员 ${member.label}`} onClick={() => {
                  setError('');
                  setNotice('');
                  setRemoving(member);
                  removeDialog.current?.showModal();
                }}>删除人员</button>}
          </div></td>
        </tr>)}</tbody>
      </table></div>
    </section>}
    <section className="surface">
      <div className="section-top"><h2><UserPlus size={18} />{editTarget ? `编辑人员${editing ? ' · ' + editing.label : ''}` : employeeMode ? '新增员工账号' : '关联已有 CloudBase 账号'}</h2></div>
      <form ref={editForm} className="access-form" onSubmit={save}>
        {!editing && <div className="face-actions">
          <button type="button" className="secondary-button" aria-pressed={employeeMode} disabled={busy} onClick={() => { setCreateMode('employee'); setForm(newMember); setStaffPassword(''); }}>新增员工账号</button>
          <button type="button" className="secondary-button" aria-pressed={!employeeMode} disabled={busy} onClick={() => { setCreateMode('cloudbase'); setForm(newMember); setStaffPassword(''); }}>关联已有 CloudBase 账号</button>
        </div>}
        <p className="access-muted">{employeeMode ? '员工可用个人账号或工号和密码登录。权限组由服务器关联到 CloudBase UID。' : '先在 CloudBase 开通账号，再填写 UID 和登录用户名。'}</p>
        {employeeMode && directory && !availableEmployeeRoles.length && <p className="access-warning" role="status">{
          directory.employeeGroupStatus === 'invalid'
            ? '原有权限组配置格式无效。请在「配置六个业务权限组的 CloudBase UID」中重新保存。'
            : directory.employeeGroupStatus === 'missing'
              ? '请先在「配置六个业务权限组的 CloudBase UID」绑定已有权限组。'
              : '业务云函数没有返回员工权限组。请检查函数是否已升级到 v1.7.3，并确认权限组配置。'
        }</p>}
        {employeeMode && !directory && <p className="access-muted">请等待权限组读取完成。若连接异常，恢复连接后点「刷新」。</p>}
        {employeeMode && availableEmployeeRoles.length > 0 && !employeeLoginAvailable() && <p className="access-warning" role="status">可保存员工账号。员工登录前，需在网站 config.json 中配置登录云函数的 HTTPS 网关地址（employeeLoginUrl 或现有 faceLoginUrl）。</p>}
        <div className="access-fields">
          {!employeeMode && <label>CloudBase 用户 UID<input ref={uidField} required value={form.uid} readOnly={editing?.protected} disabled={busy} maxLength={128}
            autoComplete="off" spellCheck={false}
            onChange={e => setForm({ ...form, uid: e.target.value })} /></label>}
          <label>{employeeMode ? '个人账号或工号' : '登录用户名'}<input ref={usernameField} required value={form.username} disabled={busy} maxLength={employeeMode ? 64 : 128}
            onChange={e => setForm({ ...form, username: e.target.value })} /></label>
          <label>员工姓名<input required value={form.label} disabled={busy} maxLength={60} onChange={e => setForm({ ...form, label: e.target.value })} /></label>
          {employeeMode && <label>{editing ? '重设密码（可留空）' : '初始密码'}<input type="password" autoComplete="new-password" required={!editing} minLength={10} maxLength={256} value={staffPassword} disabled={busy} onChange={event => setStaffPassword(event.target.value)} /></label>}
          <label>权限组<select value={selectedRole ?? ''} disabled={busy || editing?.protected} onChange={e => setForm({ ...form, role: e.target.value as Role })}>
            {employeeMode && !selectedRole && <option value="" disabled>请选择已绑定的权限组</option>}
            {!employeeMode && !Object.hasOwn(assignableRoles, form.role) && <option value={form.role}>{roleLabels[form.role]}</option>}
            {groupOptions.filter(([key]) => employeeMode ? employeeRoleOptions.includes(key) : key !== 'admin' || form.role === 'admin').map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
        </div>
        {selectedRole !== 'admin' && <>
          {directory?.invalidLineConfig && <p className="access-warning" role="alert">线体配置无效。请在业务云函数中核对 APP_LINE_RACKS。</p>}
          {scopeOptions.some(option => option.kind === 'line') && <fieldset><legend>整条线体</legend>
            {scopeOptions.filter(option => option.kind === 'line').map(scopeCheck)}
          </fieldset>}
          <fieldset><legend>单个货架</legend>
            {visibleScopes.filter(option => option.kind === 'rack').map(scopeCheck)}
            {inactiveScopes.map(key => scopeCheck({ key, label: `${key}（当前未配置）` }))}
          </fieldset>
          <p className="access-muted">线体与单个货架授权可以叠加。未选范围的账号没有货架业务权限。</p>
        </>}
        <label className="access-check"><input type="checkbox" checked={form.enabled} disabled={busy || editing?.protected}
          onChange={e => setForm({ ...form, enabled: e.target.checked })} />启用该人员的看板权限</label>
        {editing?.protected && <p className="access-muted">基础管理员的 UID 和权限由云函数配置管理。</p>}
        {uidChanged && <p className="access-warning">保存后，权限将关联到新 UID，原 UID 的人脸绑定会清除。请核对新 UID 对应的 CloudBase 账号。</p>}
        <div className="face-actions"><button className="primary-button" disabled={busy || !directory || (employeeMode && !selectedRole)} type="submit">保存权限</button>
          {editTarget && <button type="button" className="secondary-button" disabled={busy} onClick={() => edit(null)}>取消编辑</button>}
        </div>
      </form>
    </section>
    {createMode === 'cloudbase' && <MemberImport onSaved={updated => { setDirectory(updated); edit(null); }} />}
    {directory && directory.changes.length > 0 && <section className="surface">
      <div className="section-top"><h2>权限变更记录</h2></div>
      <div className="table-scroll"><table><thead><tr><th>时间</th><th>操作人 UID</th><th>成员 UID</th><th>操作</th></tr></thead>
        <tbody>{directory.changes.map((change, index) => <tr key={change.at + index}>
          <td>{date(change.at)}</td><td>{change.actorUid}</td>
          <td>{change.previousUid && <><code>{change.previousUid}</code> → </>}<code>{change.uid}</code></td><td>{change.action}</td>
        </tr>)}</tbody></table></div>
    </section>}
    <dialog ref={removeDialog} className="access-confirm" aria-labelledby="access-remove-title"
      onClose={() => setRemoving(null)} onCancel={event => { if (busy) event.preventDefault(); }}>
      {removing && <form onSubmit={remove}>
        <h2 id="access-remove-title">删除人员</h2>
        <p>删除 <strong>{removing.label}</strong>（{removing.username ? `${removing.username}，` : ''}UID <code>{removing.uid}</code>）的看板权限和人脸绑定。已有业务记录会保留。</p>
        {error && <p className="login-error" role="alert">{error}</p>}
        <div className="face-actions">
          <button type="button" className="secondary-button" disabled={busy} autoFocus onClick={() => removeDialog.current?.close()}>取消</button>
          <button type="submit" className="primary-button access-danger-button" disabled={busy}>{busy ? '正在删除…' : '确认删除'}</button>
        </div>
      </form>}
    </dialog>
  </div>;
}

export function FaceProfile({ actor, onLogout }: { actor: Actor; onLogout: () => void }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);
  async function reload() { setProfile(await accessApi<Profile>('/api/face/profile')); }
  useEffect(() => { void reload().catch(e => setError(failure(e))); }, []);

  async function withdraw() {
    setWithdrawing(true); setError('');
    try {
      await accessApi('/api/face/withdraw', {});
      if (actor.authMethod === 'face') { onLogout(); return; }
      setConsent(false);
      await reload();
      setNotice('已撤回刷脸授权并移除参考图。');
    } catch (e) { setError(failure(e)); }
    finally { setWithdrawing(false); }
  }

  return <section className="surface">
    <div className="section-top"><h2><Camera size={18} />我的登录方式</h2></div>
    <div className="access-form face-profile">
      {error && <p className="login-error" role="alert">{error}</p>}
      {notice && <p className="access-message" role="status">{notice}</p>}
      {profile && <>
        <dl className="face-profile-summary">
          <div><dt>本人账号</dt><dd>{profile.label} · {profile.username || profile.uid}</dd></div>
          <div><dt>权限组</dt><dd>{roleLabels[actor.role]}</dd></div>
          <div><dt>人脸绑定</dt><dd>{faceLabels[profile.status]} {profile.enrolledAt && date(profile.enrolledAt)}</dd></div>
        </dl>
        {profile.canEnroll && faceLoginAvailable() && <>
          <div className="face-notice"><b>人脸信息处理说明</b><p>{profile.notice}</p></div>
          <label className="access-check"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
            我已阅读说明，并单独同意按上述方式处理本人的人脸信息。</label>
          {consent && <FaceCapture enrollment start={async signal => {
            const { grant } = await accessApi<{ grant: string }>('/api/face/enroll', { consent, noticeVersion: profile.noticeVersion });
            return faceGateway({ action: 'beginEnrollment', grant }, signal);
          }} complete={async result => {
            if (!result.enrolled) throw new Error('人脸未绑定，请重试。');
            await reload();
            setConsent(false);
            setNotice('人脸已绑定，可以退出后用刷脸登录验证。');
          }} />}
        </>}
        {profile.status === 'off' && <p className="access-muted">请联系管理员开放录入。你可以继续使用账号密码登录。</p>}
        {profile.status === 'ready' && (!profile.faceConfigured || !faceLoginAvailable()) &&
          <p className="access-muted">人脸核验入口尚未配置。请联系管理员。</p>}
        {profile.noticeChanged && <p className="access-muted">人脸信息处理说明有更新。请联系管理员重置后重新确认并录入。</p>}
        {profile.status === 'bound' && <button type="button" className="secondary-button" disabled={withdrawing} onClick={withdraw}>撤回授权并移除人脸</button>}
      </>}
    </div>
  </section>;
}
