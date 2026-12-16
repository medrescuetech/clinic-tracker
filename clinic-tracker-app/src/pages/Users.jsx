import React, { useState, useEffect } from 'react';
import { Users, UserPlus, Loader2, X, Edit2, Trash2, Download, Upload } from 'lucide-react';
import { useApp } from '../context/AppContext';
import api from '../services/api';
import { CsvImportModal } from './Employers';

const isAdminRole = (name) => /admin|super/i.test(name || '');

const UsersPage = () => {
  const { currentUser } = useApp();
  // No signed-in user means secure login is off — treat as admin
  const isAdmin = !currentUser || isAdminRole(currentUser.role || currentUser.RoleName);

  const [users, setUsers]                         = useState([]);
  const [roles, setRoles]                         = useState([]);
  const [loading, setLoading]                     = useState(true);
  const [showUserModal, setShowUserModal]         = useState(false);
  const [editingUser, setEditingUser]             = useState(null);
  const [showInactiveUsers, setShowInactiveUsers] = useState(false);
  const [userFilter, setUserFilter]               = useState('all');
  const [showClinicianImportModal, setShowClinicianImportModal] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const params = showInactiveUsers ? { includeInactive: 'true' } : {};
      const [usersData, rolesData] = await Promise.all([api.getUsers(params), api.getUserRoles()]);
      setUsers(usersData);
      setRoles(rolesData);
    } catch (err) { console.error(err); }
    finally { setLoading(false); }
  };

  useEffect(() => { load(); }, [showInactiveUsers]);

  const handleDeactivateUser = async (u) => {
    const label = u.FullName || u.Username;
    if (!confirm(`Deactivate "${label}"? They will be hidden from all dropdowns.`)) return;
    try { await api.deleteUser(u.UserID); load(); }
    catch (err) { alert('Failed: ' + err.message); }
  };

  const handleReactivateUser = async (u) => {
    try { await api.updateUser(u.UserID, { isActive: true }); load(); }
    catch (err) { alert('Failed: ' + err.message); }
  };

  const filtered = users.filter(u => {
    if (userFilter === 'clinicians') return !!u.IsClinician;
    if (userFilter === 'non-clinicians') return !u.IsClinician;
    return true;
  });

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Users &amp; Clinicians</h1>
        <p className="text-gray-500">Manage user accounts, passwords, roles and clinicians</p>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
        <div className="flex flex-wrap justify-between items-center mb-4 gap-3">
          <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
            <Users className="w-5 h-5" /> All Users
          </h2>
          <div className="flex items-center gap-2 flex-wrap">
            {['all','clinicians','non-clinicians'].map(f => (
              <button key={f} onClick={() => setUserFilter(f)}
                className={`px-3 py-1 rounded-full text-xs font-medium ${
                  userFilter === f ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}>
                {f === 'all' ? 'All' : f === 'clinicians' ? 'Clinicians only' : 'Non-clinicians'}
              </button>
            ))}
            <label className="flex items-center gap-1.5 text-sm text-gray-600 cursor-pointer ml-1">
              <input type="checkbox" checked={showInactiveUsers}
                onChange={e => setShowInactiveUsers(e.target.checked)} className="rounded border-gray-300" />
              Show inactive
            </label>
            <a href="/api/clinicians/export/csv" download
              className="flex items-center gap-1.5 px-3 py-1.5 border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50">
              <Download className="w-3.5 h-3.5" /> Export CSV
            </a>
            <button onClick={() => setShowClinicianImportModal(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50">
              <Upload className="w-3.5 h-3.5" /> Import CSV
            </button>
            <button onClick={() => { setEditingUser(null); setShowUserModal(true); }}
              className="flex items-center gap-2 px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm">
              <UserPlus className="w-4 h-4" /> Add User
            </button>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center h-48"><Loader2 className="w-8 h-8 animate-spin text-blue-600" /></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-xs text-gray-500 uppercase tracking-wide">
                <tr>
                  <th className="text-left px-3 py-2">Name</th>
                  <th className="text-left px-3 py-2">Username</th>
                  <th className="text-left px-3 py-2">Unique ID</th>
                  <th className="text-left px-3 py-2">Role</th>
                  <th className="text-left px-3 py-2">Clinician</th>
                  <th className="text-left px-3 py-2">Credentials</th>
                  <th className="text-left px-3 py-2">Status</th>
                  <th className="px-3 py-2"></th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {filtered.map(u => (
                  <tr key={u.UserID} className={`hover:bg-gray-50 ${!u.IsActive ? 'opacity-50' : ''}`}>
                    <td className="px-3 py-2">
                      <div className="font-medium text-gray-900">
                        {u.DisplayName || (u.FirstName && u.LastName
                          ? `${u.FirstName.charAt(0)} ${u.LastName}`
                          : u.FullName)}
                      </div>
                      {u.Email && <div className="text-xs text-gray-400">{u.Email}</div>}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-gray-600">{u.Username}</td>
                    <td className="px-3 py-2 text-gray-600">{u.UniqueID || <span className="text-gray-300">—</span>}</td>
                    <td className="px-3 py-2">
                      <span className={`px-2 py-0.5 rounded text-xs font-medium ${
                        (u.Role||'').includes('admin') ? 'bg-red-100 text-red-700' :
                        (u.Role||'').includes('super') ? 'bg-orange-100 text-orange-700' :
                        'bg-blue-100 text-blue-700'
                      }`}>{u.RoleName || '—'}</span>
                    </td>
                    <td className="px-3 py-2">
                      {u.IsClinician
                        ? <span className="px-2 py-0.5 bg-green-100 text-green-700 rounded text-xs">Yes</span>
                        : <span className="text-gray-300 text-xs">No</span>}
                    </td>
                    <td className="px-3 py-2 text-gray-500 text-xs">{u.Credentials || '—'}</td>
                    <td className="px-3 py-2">
                      <span className={`px-2 py-0.5 rounded text-xs ${u.IsActive ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                        {u.IsActive ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-1 justify-end">
                        {u.IsActive ? (
                          <>
                            <button onClick={() => { setEditingUser(u); setShowUserModal(true); }}
                              className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded" title="Edit / reset password">
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            {u.Username !== 'admin' && (
                              <button onClick={() => handleDeactivateUser(u)}
                                className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded" title="Deactivate">
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </>
                        ) : (
                          <button onClick={() => handleReactivateUser(u)}
                            className="px-2 py-1 text-xs bg-green-100 text-green-700 rounded hover:bg-green-200">
                            Reactivate
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
                {filtered.length === 0 && (
                  <tr><td colSpan={8} className="text-center py-6 text-gray-400 text-sm">No users found</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showClinicianImportModal && (
        <CsvImportModal
          title="Import Clinicians"
          tooltip={[
            'Required: Name',
            'Optional: EmployeeNumber, Credentials, Email',
            'Existing clinicians matched by name (case-insensitive).',
            'DOB is not applicable for clinicians.',
          ]}
          columns={['Name','EmployeeNumber','Credentials','Email']}
          exampleRow={['Jane Smith','C001','RN, FACEM','jane@clinic.com']}
          onImport={api.importCliniciansCsv.bind(api)}
          onClose={() => setShowClinicianImportModal(false)}
          onImported={load}
        />
      )}
      {showUserModal && (
        <UserModal
          user={editingUser}
          roles={roles}
          isAdmin={isAdmin}
          onClose={() => { setShowUserModal(false); setEditingUser(null); }}
          onSave={() => { load(); setShowUserModal(false); setEditingUser(null); }}
        />
      )}
    </div>
  );
};

const UserModal = ({ user, roles, isAdmin, onClose, onSave }) => {
  const isEditing = !!user;
  const inp = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500';
  const [form, setForm] = useState({
    firstName:   user?.FirstName   || '',
    lastName:    user?.LastName    || '',
    username:    user?.Username    || '',
    password:    '',
    email:       user?.Email       || '',
    uniqueId:    user?.UniqueID    || '',
    roleId:      user?.RoleID      ? String(user.RoleID) : '',
    isClinician: user ? !!user.IsClinician : false,
    credentials: user?.Credentials || '',
    isActive:    user ? !!user.IsActive : true,
    displayName: user?.DisplayName || '',
  });
  const [saving, setSaving] = useState(false);
  const f = (k) => (e) => setForm(p => ({ ...p, [k]: e.target.value }));
  const chk = (k) => (e) => setForm(p => ({ ...p, [k]: e.target.checked }));

  // Non-admins cannot assign or retain an admin role
  const selectableRoles = isAdmin ? roles : roles.filter(r => !isAdminRole(r.Name));
  const currentRoleIsAdmin = isEditing && isAdminRole(roles.find(r => String(r.RoleID) === String(user?.RoleID))?.Name);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!isEditing && !form.password) { alert('Password is required for new users.'); return; }
    if (!isAdmin && isAdminRole(roles.find(r => String(r.RoleID) === String(form.roleId))?.Name)) {
      alert('Only administrators can grant an admin role.'); return;
    }
    setSaving(true);
    try {
      const payload = {
        firstName:   form.firstName,
        lastName:    form.lastName,
        email:       form.email,
        uniqueId:    form.uniqueId,
        roleId:      form.roleId ? parseInt(form.roleId) : null,
        isClinician: form.isClinician,
        credentials: form.credentials,
        isActive:    form.isActive,
        displayName: form.displayName || null,
      };
      if (form.password) payload.password = form.password;
      if (!isEditing) payload.username = form.username;
      if (isEditing) {
        await api.updateUser(user.UserID, payload);
      } else {
        await api.createUser(payload);
      }
      onSave();
    } catch (err) {
      alert(`Failed to ${isEditing ? 'update' : 'create'} user: ` + err.message);
    } finally { setSaving(false); }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-screen overflow-y-auto">
        <div className="flex justify-between items-center p-4 border-b sticky top-0 bg-white">
          <h2 className="text-lg font-semibold">{isEditing ? 'Edit User' : 'Add User'}</h2>
          <button onClick={onClose}><X className="w-5 h-5 text-gray-400" /></button>
        </div>
        <form onSubmit={handleSubmit} className="p-4 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">First Name *</label>
              <input type="text" value={form.firstName} onChange={f('firstName')} className={inp} required />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Last Name *</label>
              <input type="text" value={form.lastName} onChange={f('lastName')} className={inp} required />
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Display Name</label>
            <input type="text" value={form.displayName} onChange={f('displayName')} className={inp}
              placeholder={`Auto: ${form.firstName.charAt(0) || 'J'} ${form.lastName || 'Smith'}`} />
            <p className="text-xs text-gray-400 mt-0.5">Shown on tests and records. Leave blank for auto-generated.</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Username *</label>
              <input type="text" value={form.username} onChange={f('username')} className={inp}
                required={!isEditing} disabled={isEditing}
                placeholder={isEditing ? '(cannot change)' : ''} />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                {isEditing ? 'New Password (leave blank to keep)' : 'Password *'}
              </label>
              <input type="password" value={form.password} onChange={f('password')} className={inp}
                required={!isEditing} placeholder={isEditing ? '••••••••' : ''} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Unique ID / Employee #</label>
              <input type="text" value={form.uniqueId} onChange={f('uniqueId')} className={inp} placeholder="e.g. C001" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Email</label>
              <input type="email" value={form.email} onChange={f('email')} className={inp} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Role *</label>
              <select value={form.roleId} onChange={f('roleId')} className={inp} required disabled={!isAdmin && currentRoleIsAdmin}>
                <option value="">Select role…</option>
                {selectableRoles.map(r => <option key={r.RoleID} value={r.RoleID}>{r.Name}</option>)}
              </select>
              {!isAdmin && <p className="text-xs text-gray-400 mt-0.5">Only admins can grant admin roles.</p>}
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Credentials</label>
              <input type="text" value={form.credentials} onChange={f('credentials')} className={inp} placeholder="e.g. RN, BAT Certified" />
            </div>
          </div>
          <div className="flex items-center gap-6 pt-1">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={form.isClinician} onChange={chk('isClinician')} className="w-4 h-4 rounded accent-blue-600" />
              <span className="text-sm font-medium text-gray-700">Clinician / Tester</span>
              <span className="text-xs text-gray-400">(appears in test dropdown)</span>
            </label>
            {isEditing && (
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={form.isActive} onChange={chk('isActive')} className="w-4 h-4 rounded accent-blue-600" />
                <span className="text-sm font-medium text-gray-700">Active</span>
              </label>
            )}
          </div>
          <div className="flex gap-3 pt-2">
            <button type="button" onClick={onClose} className="flex-1 px-4 py-2 border border-gray-200 rounded-lg text-sm">Cancel</button>
            <button type="submit" disabled={saving} className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm disabled:bg-blue-400">
              {saving ? 'Saving…' : isEditing ? 'Save Changes' : 'Add User'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default UsersPage;
