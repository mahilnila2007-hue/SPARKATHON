/* =========================================================
   SPARKATHON Attendance Register — script.js
   =========================================================
   Backend: Firebase Authentication + Cloud Firestore
   Real-time sync via onSnapshot listeners.

   Login accounts (create in Firebase Console):
     admin@sparkathon.app  /  admin123  → Admin role
     staff@sparkathon.app  /  staff123  → Staff role
   ========================================================= */

'use strict';

/* =========================================================
   FIREBASE INITIALIZATION
   ========================================================= */
const firebaseConfig = {
  apiKey:            "AIzaSyCwptc3feYx9A729kAvytWCr_5nf8WALX8",
  authDomain:        "sparkathon-fe508.firebaseapp.com",
  projectId:         "sparkathon-fe508",
  storageBucket:     "sparkathon-fe508.firebasestorage.app",
  messagingSenderId: "110136989587",
  appId:             "1:110136989587:web:05d191cecafaffba99ba66",
  measurementId:     "G-FM358C81YZ",
};

firebase.initializeApp(firebaseConfig);
const auth = firebase.auth();
const db   = firebase.firestore();

// Offline persistence — great for spotty hackathon WiFi
db.enablePersistence({ synchronizeTabs: true })
  .catch(err => {
    if (err.code === 'failed-precondition') console.warn('Firestore persistence: multiple tabs open.');
    else if (err.code === 'unimplemented')  console.warn('Firestore persistence not supported.');
  });

/* =========================================================
   APP STATE  —  populated by Firestore onSnapshot listeners
   All rendering reads from here, never directly from Firestore.
   ========================================================= */
const AppState = {
  teams:          [],   // [{id, name, nameLower, present, createdAt}]
  checklistItems: [],   // [{id, name, nameLower, createdAt}]
  checklistData:  {},   // { "T001": { "itemId1": true, ... } }
  currentRole:    null, // 'admin' | 'staff'
  activeTab:      { admin: 'attendance', staff: 'attendance' },
};

// Per-view filter & search state
const adminState          = { filter: 'all', query: '' };
const staffState          = { filter: 'all', query: '' };
const adminChecklistState = { query: '' };
const staffChecklistState = { query: '' };

/* =========================================================
   FIRESTORE REAL-TIME LISTENERS
   ========================================================= */
let _unsubTeams   = null;
let _unsubClItems = null;
let _unsubClData  = null;

function startListeners(role) {
  stopListeners();

  // Teams collection — ordered by name for consistent display
  _unsubTeams = db.collection('teams').orderBy('name')
    .onSnapshot(snap => {
      AppState.teams = snap.docs.map(d => d.data());
      renderStats(role);
      if (AppState.activeTab[role] === 'attendance') {
        role === 'admin' ? renderAdminTable() : renderStaffTable();
      }
    }, err => showListenerError(role, 'teams', err));

  // Checklist items
  _unsubClItems = db.collection('checklistItems').orderBy('createdAt')
    .onSnapshot(snap => {
      AppState.checklistItems = snap.docs.map(d => ({ ...d.data(), id: d.id }));
      if (AppState.activeTab[role] === 'checklist') {
        role === 'admin' ? renderAdminChecklist() : renderStaffChecklist();
      }
    }, err => showListenerError(role, 'checklist items', err));

  // Checklist completion data
  _unsubClData = db.collection('checklistData')
    .onSnapshot(snap => {
      AppState.checklistData = {};
      snap.docs.forEach(d => {
        const { teamId, itemId, done } = d.data();
        if (!AppState.checklistData[teamId]) AppState.checklistData[teamId] = {};
        AppState.checklistData[teamId][itemId] = done;
      });
      if (AppState.activeTab[role] === 'checklist') {
        role === 'admin' ? renderAdminChecklist() : renderStaffChecklist();
      }
    }, err => showListenerError(role, 'checklist data', err));
}

function stopListeners() {
  if (_unsubTeams)   { _unsubTeams();   _unsubTeams   = null; }
  if (_unsubClItems) { _unsubClItems(); _unsubClItems = null; }
  if (_unsubClData)  { _unsubClData();  _unsubClData  = null; }
}

function showListenerError(role, resource, err) {
  const id  = role === 'admin' ? 'admin-alert' : 'staff-alert';
  const el  = document.getElementById(id);
  if (el) showAlert(el, `Firestore error (${resource}): ${err.message}`, 'error', 8000);
}

/* =========================================================
   FIRESTORE DATA STORE
   All mutations are async. onSnapshot auto-re-renders after writes.
   ========================================================= */
const DataStore = {

  /* ---- Teams ---- */
  async addTeam(id, name) {
    const idUp  = id.trim().toUpperCase();
    const nameT = name.trim();
    if (!idUp || !nameT) return { ok: false, error: 'Team ID and Name are required.' };

    const doc = await db.collection('teams').doc(idUp).get();
    if (doc.exists) return { ok: false, error: `Team ID "${idUp}" already exists.` };

    const nameQ = await db.collection('teams').where('nameLower', '==', nameT.toLowerCase()).get();
    if (!nameQ.empty) return { ok: false, error: `Team name "${nameT}" already exists.` };

    await db.collection('teams').doc(idUp).set({
      id: idUp, name: nameT, nameLower: nameT.toLowerCase(),
      present: false, createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    return { ok: true };
  },

  async updateTeam(originalId, newId, newName) {
    const origUp   = originalId.toUpperCase();
    const newIdUp  = newId.trim().toUpperCase();
    const newNameT = newName.trim();
    if (!newIdUp || !newNameT) return { ok: false, error: 'Team ID and Name are required.' };

    if (newIdUp !== origUp) {
      const doc = await db.collection('teams').doc(newIdUp).get();
      if (doc.exists) return { ok: false, error: `Team ID "${newIdUp}" already exists.` };
    }

    const nameQ = await db.collection('teams').where('nameLower', '==', newNameT.toLowerCase()).get();
    if (!nameQ.empty && nameQ.docs[0].id !== origUp)
      return { ok: false, error: `Team name "${newNameT}" already exists.` };

    if (newIdUp !== origUp) {
      // Different ID: copy + delete old doc
      const origDoc = await db.collection('teams').doc(origUp).get();
      const batch   = db.batch();
      batch.set(db.collection('teams').doc(newIdUp), {
        ...origDoc.data(), id: newIdUp, name: newNameT, nameLower: newNameT.toLowerCase(),
      });
      batch.delete(db.collection('teams').doc(origUp));
      await batch.commit();
    } else {
      await db.collection('teams').doc(origUp).update({
        name: newNameT, nameLower: newNameT.toLowerCase(),
      });
    }
    return { ok: true };
  },

  async deleteTeam(id) {
    const idUp  = id.toUpperCase();
    const batch = db.batch();
    batch.delete(db.collection('teams').doc(idUp));
    // Also remove all checklist data for this team
    const clSnap = await db.collection('checklistData').where('teamId', '==', idUp).get();
    clSnap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
  },

  async setAttendance(id, present) {
    await db.collection('teams').doc(id.toUpperCase()).update({ present });
  },

  async setAllAttendance(teams, present) {
    if (!teams.length) return;
    const batch = db.batch();
    teams.forEach(t => {
      batch.update(db.collection('teams').doc(t.id.toUpperCase()), { present });
    });
    await batch.commit();
  },

  async resetAttendance() {
    const snap  = await db.collection('teams').get();
    const batch = db.batch();
    snap.docs.forEach(d => batch.update(d.ref, { present: false }));
    await batch.commit();
  },

  async importTeams(rows) {
    const existingIds   = AppState.teams.map(t => t.id.toUpperCase());
    const existingNames = AppState.teams.map(t => t.nameLower || t.name.toLowerCase());
    let added = 0, skipped = 0;
    const errors = [];
    const batch  = db.batch();

    rows.forEach((row, i) => {
      const idUp = (row.id   || '').trim().toUpperCase();
      const name = (row.name || '').trim();
      if (!idUp || !name)  { errors.push(`Row ${i + 2}: Missing ID or Name.`); return; }
      if (existingIds.includes(idUp)) { skipped++; return; }
      if (existingNames.includes(name.toLowerCase())) {
        errors.push(`Row ${i + 2}: Name "${name}" already exists.`);
        skipped++; return;
      }
      const ref = db.collection('teams').doc(idUp);
      batch.set(ref, {
        id: idUp, name, nameLower: name.toLowerCase(),
        present: false, createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
      existingIds.push(idUp);
      existingNames.push(name.toLowerCase());
      added++;
    });

    await batch.commit();
    return { added, skipped, errors };
  },

  /* ---- Checklist Items ---- */
  async addChecklistItem(name) {
    const nameT = name.trim();
    if (!nameT) return { ok: false, error: 'Item name is required.' };

    const dup = AppState.checklistItems.find(i => i.name.toLowerCase() === nameT.toLowerCase());
    if (dup) return { ok: false, error: `Item "${nameT}" already exists.` };

    const ref = await db.collection('checklistItems').add({
      name: nameT, nameLower: nameT.toLowerCase(),
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    return { ok: true, id: ref.id };
  },

  async deleteChecklistItem(id) {
    const batch = db.batch();
    batch.delete(db.collection('checklistItems').doc(id));
    const snap = await db.collection('checklistData').where('itemId', '==', id).get();
    snap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
  },

  /* ---- Checklist Data ---- */
  async setChecklistEntry(teamId, itemId, done) {
    const docId = `${teamId.toUpperCase()}_${itemId}`;
    await db.collection('checklistData').doc(docId).set(
      { teamId: teamId.toUpperCase(), itemId, done }, { merge: true }
    );
  },

  async setColumnChecklistEntries(teams, itemId, done) {
    if (!teams.length) return;
    const batch = db.batch();
    teams.forEach(t => {
      const docId = `${t.id.toUpperCase()}_${itemId}`;
      batch.set(db.collection('checklistData').doc(docId),
        { teamId: t.id.toUpperCase(), itemId, done }, { merge: true });
    });
    await batch.commit();
  },

  getChecklistEntry(teamId, itemId) {
    const key = teamId.toUpperCase();
    return !!(AppState.checklistData[key] && AppState.checklistData[key][itemId]);
  },
};

/* =========================================================
   FIREBASE AUTHENTICATION
   ========================================================= */

/** Map login input → Firebase Auth email.
 *  If the user typed a full email, use it directly.
 *  If they typed a short name (admin/staff), append @sparkathon.app
 */
function usernameToEmail(username) {
  const u = username.toLowerCase().trim();
  if (u.includes('@')) return u;          // already a full email
  return `${u}@sparkathon.app`;           // short username → email
}

/** Look up role from Firestore /users/{uid}.
 *  Returns 'admin', 'staff', or null.
 */
async function getUserRole(uid) {
  try {
    const doc = await db.collection('users').doc(uid).get();
    if (doc.exists && doc.data().role) return doc.data().role;
  } catch (e) { console.warn('Role lookup failed:', e); }
  return null;
}

// Track whether tab event listeners are already attached
const _tabsInitialized = { admin: false, staff: false };

// Central auth state → routing
auth.onAuthStateChanged(async user => {
  if (!user) {
    stopListeners();
    AppState.currentRole = null;
    showScreen('login-screen');
    return;
  }

  // Look up role from Firestore /users/{uid}
  const role = await getUserRole(user.uid);

  if (!role) {
    // No role document found — show helpful error and sign out
    stopListeners();
    auth.signOut();
    const errEl = document.getElementById('login-error');
    showAlert(errEl,
      'Your account has no role assigned. Ask admin to add your UID to Firestore /users collection.',
      'error', 0);
    showScreen('login-screen');
    return;
  }

  AppState.currentRole = role;

  if (role === 'admin') {
    document.getElementById('admin-username-display').textContent = user.email.split('@')[0];
    showScreen('admin-screen');
  } else {
    document.getElementById('staff-username-display').textContent = user.email.split('@')[0];
    showScreen('staff-screen');
  }

  startListeners(role);

  if (!_tabsInitialized[role]) {
    _tabsInitialized[role] = true;
    setupTabs(role);
  }
});

/* ---- Login Form ---- */
document.getElementById('login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const username = document.getElementById('login-username').value.trim();
  const password = document.getElementById('login-password').value;
  const errEl    = document.getElementById('login-error');
  const btn      = document.getElementById('login-btn');

  if (!username || !password) {
    showAlert(errEl, 'Please enter your username and password.', 'error', 0);
    return;
  }

  btn.disabled    = true;
  btn.textContent = 'Logging in…';
  setVisible(errEl, false);

  try {
    await auth.signInWithEmailAndPassword(usernameToEmail(username), password);
    // Routing is handled by onAuthStateChanged above
  } catch (err) {
    let msg = 'Invalid username or password.';
    if (err.code === 'auth/too-many-requests')       msg = 'Too many failed attempts. Try again later.';
    if (err.code === 'auth/network-request-failed')  msg = 'Network error. Check your internet connection.';
    showAlert(errEl, msg, 'error', 0);
  } finally {
    btn.disabled    = false;
    btn.textContent = 'Login';
  }
});

/* ---- Password visibility toggle ---- */
document.getElementById('toggle-password').addEventListener('click', () => {
  const pwd = document.getElementById('login-password');
  pwd.type  = pwd.type === 'password' ? 'text' : 'password';
});

/* ---- Logout ---- */
function logout() {
  stopListeners();
  auth.signOut();
  document.getElementById('login-username').value = '';
  document.getElementById('login-password').value = '';
  setVisible(document.getElementById('login-error'), false);
  adminState.filter = 'all';  adminState.query  = '';
  staffState.filter = 'all';  staffState.query  = '';
}

document.getElementById('admin-logout-btn').addEventListener('click', logout);
document.getElementById('staff-logout-btn').addEventListener('click', logout);

/* =========================================================
   UTILITIES
   ========================================================= */
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

function setVisible(el, visible) {
  if (visible) el.classList.remove('hidden');
  else         el.classList.add('hidden');
}

function showAlert(el, message, type = 'success', ms = 4000) {
  el.textContent = message;
  el.className   = `alert alert-${type}`;
  setVisible(el, true);
  if (ms > 0) setTimeout(() => setVisible(el, false), ms);
}

function pad2(n) { return String(n).padStart(2, '0'); }

function escHtml(str) {
  return String(str)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

function escAttr(str) { return String(str).replace(/"/g, '&quot;'); }

function computeStats(teams) {
  const total   = teams.length;
  const present = teams.filter(t => t.present).length;
  const absent  = total - present;
  const pct     = total === 0 ? 0 : Math.round((present / total) * 100);
  return { total, present, absent, pct };
}

function renderStats(role) {
  const stats = computeStats(AppState.teams);
  const map   = { total: stats.total, present: stats.present, absent: stats.absent, percent: stats.pct + '%' };
  Object.entries(map).forEach(([k, v]) => {
    const el = document.getElementById(`${role}-${k}`);
    if (el) el.textContent = v;
  });
  const bar   = document.getElementById(`${role}-progress-bar`);
  const label = document.getElementById(`${role}-progress-label`);
  if (bar)   bar.style.width    = stats.pct + '%';
  if (label) label.textContent  = `${stats.pct}% Present`;
}

/* =========================================================
   CONFIRM DIALOG
   ========================================================= */
let _confirmResolve = null;

function showConfirm(message, title = 'Confirm Action') {
  return new Promise(resolve => {
    _confirmResolve = resolve;
    document.getElementById('confirm-title').textContent   = title;
    document.getElementById('confirm-message').textContent = message;
    setVisible(document.getElementById('confirm-dialog'), true);
  });
}

document.getElementById('confirm-ok').addEventListener('click', () => {
  setVisible(document.getElementById('confirm-dialog'), false);
  if (_confirmResolve) { _confirmResolve(true); _confirmResolve = null; }
});

document.getElementById('confirm-cancel').addEventListener('click', () => {
  setVisible(document.getElementById('confirm-dialog'), false);
  if (_confirmResolve) { _confirmResolve(false); _confirmResolve = null; }
});

/* =========================================================
   TAB SWITCHING
   ========================================================= */
function setupTabs(prefix) {
  const tabs  = {
    attendance: document.getElementById(`${prefix}-tab-attendance`),
    checklist:  document.getElementById(`${prefix}-tab-checklist`),
  };
  const views = {
    attendance: document.getElementById(`${prefix}-attendance-view`),
    checklist:  document.getElementById(`${prefix}-checklist-view`),
  };

  function switchTab(view) {
    Object.keys(tabs).forEach(k => {
      tabs[k].classList.toggle('active', k === view);
      tabs[k].setAttribute('aria-selected', k === view ? 'true' : 'false');
      setVisible(views[k], k === view);
    });
    AppState.activeTab[prefix] = view;
    if (view === 'checklist') {
      prefix === 'admin' ? renderAdminChecklist() : renderStaffChecklist();
    }
  }

  tabs.attendance.addEventListener('click', () => switchTab('attendance'));
  tabs.checklist.addEventListener('click',  () => switchTab('checklist'));
}

/* =========================================================
   EXCEL HELPERS  (SheetJS)
   ========================================================= */
function parseExcel(arrayBuffer) {
  try {
    const workbook  = XLSX.read(arrayBuffer, { type: 'array' });
    const sheetName = workbook.SheetNames[0];
    if (!sheetName) return { rows: [], headerError: 'Excel file has no sheets.' };

    const sheet   = workbook.Sheets[sheetName];
    const rawRows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
    if (rawRows.length < 2) return { rows: [], headerError: 'Excel file is empty or has no data rows.' };

    const headers = rawRows[0].map(h => String(h).trim().toLowerCase());
    const idIdx   = headers.indexOf('team id');
    const nameIdx = headers.indexOf('team name');
    if (idIdx === -1 || nameIdx === -1)
      return { rows: [], headerError: 'Excel must have columns: "Team ID" and "Team Name".' };

    const rows = [];
    for (let i = 1; i < rawRows.length; i++) {
      const cols = rawRows[i];
      const id   = String(cols[idIdx]   || '').trim();
      const name = String(cols[nameIdx] || '').trim();
      if (id || name) rows.push({ id, name });
    }
    return { rows, headerError: null };
  } catch (err) {
    return { rows: [], headerError: 'Could not read Excel file: ' + err.message };
  }
}

function generateExportExcel(teams) {
  const wsData = [['Team ID', 'Team Name', 'Attendance']];
  teams.forEach(t => wsData.push([t.id, t.name, t.present ? 'Present' : 'Absent']));
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(wsData);
  ws['!cols'] = [{ wch: 12 }, { wch: 28 }, { wch: 12 }];
  XLSX.utils.book_append_sheet(wb, ws, 'Attendance');
  XLSX.writeFile(wb, `sparkathon-attendance-${new Date().toISOString().slice(0, 10)}.xlsx`);
}

function generateChecklistExcel() {
  const teams = AppState.teams;
  const items = AppState.checklistItems;
  if (!teams.length || !items.length) return false;

  const wsData = [['Team ID', 'Team Name', ...items.map(i => i.name)]];
  teams.forEach(t => {
    const row = [t.id, t.name];
    items.forEach(item => row.push(DataStore.getChecklistEntry(t.id, item.id) ? 'Done' : 'Pending'));
    wsData.push(row);
  });

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(wsData);
  ws['!cols'] = [{ wch: 12 }, { wch: 28 }, ...items.map(() => ({ wch: 14 }))];
  XLSX.utils.book_append_sheet(wb, ws, 'Checklist');
  XLSX.writeFile(wb, `sparkathon-checklist-${new Date().toISOString().slice(0, 10)}.xlsx`);
  return true;
}

function downloadExcelTemplate() {
  const wsData = [
    ['Team ID', 'Team Name'],
    ['T001', 'Team Alpha'], ['T002', 'Team Beta'], ['T003', 'Team Gamma'],
    ['T004', 'Team Delta'], ['T005', 'Team Epsilon'],
  ];
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(wsData);
  ws['!cols'] = [{ wch: 12 }, { wch: 28 }];
  XLSX.utils.book_append_sheet(wb, ws, 'Teams');
  XLSX.writeFile(wb, 'sparkathon-teams-template.xlsx');
}

/* =========================================================
   ADMIN: ATTENDANCE TABLE
   ========================================================= */
function getFilteredAdminTeams() {
  let teams = [...AppState.teams];
  if (adminState.filter === 'present') teams = teams.filter(t =>  t.present);
  if (adminState.filter === 'absent')  teams = teams.filter(t => !t.present);
  if (adminState.query) {
    const q = adminState.query.toLowerCase();
    teams = teams.filter(t => t.id.toLowerCase().includes(q) || t.name.toLowerCase().includes(q));
  }
  return teams;
}

function updateAdminSelectAll() {
  const sa    = document.getElementById('admin-select-all');
  if (!sa) return;
  const teams = getFilteredAdminTeams();
  if (!teams.length) { sa.checked = false; sa.indeterminate = false; return; }
  const allPres  = teams.every(t =>  t.present);
  const nonePres = teams.every(t => !t.present);
  sa.checked       = allPres;
  sa.indeterminate = !allPres && !nonePres;
}

function renderAdminTable() {
  renderStats('admin');
  const teams    = getFilteredAdminTeams();
  const allTeams = AppState.teams;
  const tbody    = document.getElementById('admin-table-body');
  const empty    = document.getElementById('admin-empty-state');
  const table    = document.getElementById('admin-table');

  tbody.innerHTML = '';

  if (!teams.length) {
    setVisible(table, false); setVisible(empty, true);
    updateAdminSelectAll(); return;
  }

  setVisible(table, true); setVisible(empty, false);

  teams.forEach(team => {
    const origIdx  = allTeams.findIndex(t => t.id === team.id);
    const num      = pad2(origIdx + 1);
    const badgeCls = team.present ? 'badge-present' : 'badge-absent';
    const badgeTxt = team.present ? '&#10003; Present' : '&#9744; Absent';

    const tr = document.createElement('tr');
    tr.dataset.id = team.id;
    tr.innerHTML = `
      <td class="team-num">${num}</td>
      <td>${escHtml(team.name)}</td>
      <td>
        <div class="attendance-checkbox-wrap">
          <input type="checkbox" class="attend-check" id="chk-a-${escAttr(team.id)}"
            ${team.present ? 'checked' : ''} aria-label="Mark ${escAttr(team.name)} present" />
          <span class="attendance-badge ${badgeCls}">${badgeTxt}</span>
        </div>
      </td>
      <td class="td-actions">
        <button class="btn btn-sm btn-outline edit-btn"   data-id="${escAttr(team.id)}">Edit</button>
        <button class="btn btn-sm btn-danger-outline delete-btn" data-id="${escAttr(team.id)}">Delete</button>
      </td>`;

    tr.querySelector('.attend-check').addEventListener('change', async e => {
      try { await DataStore.setAttendance(team.id, e.target.checked); }
      catch (err) { showAlert(document.getElementById('admin-alert'), 'Update failed: ' + err.message, 'error'); }
    });
    tr.querySelector('.edit-btn').addEventListener('click',   () => openEditModal(team.id));
    tr.querySelector('.delete-btn').addEventListener('click', () => handleDeleteTeam(team.id, team.name));
    tbody.appendChild(tr);
  });

  updateAdminSelectAll();
}

// Select All — Admin
document.getElementById('admin-select-all').addEventListener('change', async e => {
  try   { await DataStore.setAllAttendance(getFilteredAdminTeams(), e.target.checked); }
  catch (err) { showAlert(document.getElementById('admin-alert'), 'Failed: ' + err.message, 'error'); }
});

// Filters
['all', 'present', 'absent'].forEach(f => {
  document.getElementById(`admin-filter-${f}`).addEventListener('click', () => {
    adminState.filter = f;
    document.querySelectorAll('#admin-screen .filter-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.filter === f)
    );
    renderAdminTable();
  });
});

document.getElementById('admin-search').addEventListener('input', e => {
  adminState.query = e.target.value.trim();
  renderAdminTable();
});

/* =========================================================
   STAFF: ATTENDANCE TABLE
   ========================================================= */
function getFilteredStaffTeams() {
  let teams = [...AppState.teams];
  if (staffState.filter === 'present') teams = teams.filter(t =>  t.present);
  if (staffState.filter === 'absent')  teams = teams.filter(t => !t.present);
  if (staffState.query) {
    const q = staffState.query.toLowerCase();
    teams = teams.filter(t => t.id.toLowerCase().includes(q) || t.name.toLowerCase().includes(q));
  }
  return teams;
}

function updateStaffSelectAll() {
  const sa    = document.getElementById('staff-select-all');
  if (!sa) return;
  const teams = getFilteredStaffTeams();
  if (!teams.length) { sa.checked = false; sa.indeterminate = false; return; }
  const allPres  = teams.every(t =>  t.present);
  const nonePres = teams.every(t => !t.present);
  sa.checked       = allPres;
  sa.indeterminate = !allPres && !nonePres;
}

function renderStaffTable() {
  renderStats('staff');
  const teams    = getFilteredStaffTeams();
  const allTeams = AppState.teams;
  const tbody    = document.getElementById('staff-table-body');
  const empty    = document.getElementById('staff-empty-state');
  const table    = document.getElementById('staff-table');

  tbody.innerHTML = '';

  if (!teams.length) {
    setVisible(table, false); setVisible(empty, true);
    updateStaffSelectAll(); return;
  }

  setVisible(table, true); setVisible(empty, false);

  teams.forEach(team => {
    const origIdx  = allTeams.findIndex(t => t.id === team.id);
    const num      = pad2(origIdx + 1);
    const badgeCls = team.present ? 'badge-present' : 'badge-absent';
    const badgeTxt = team.present ? '&#10003; Present' : '&#9744; Absent';

    const tr = document.createElement('tr');
    tr.dataset.id = team.id;
    tr.innerHTML = `
      <td class="team-num">${num}</td>
      <td>${escHtml(team.name)}</td>
      <td>
        <div class="attendance-checkbox-wrap">
          <input type="checkbox" class="attend-check" id="chk-s-${escAttr(team.id)}"
            ${team.present ? 'checked' : ''} aria-label="Mark ${escAttr(team.name)} present" />
          <span class="attendance-badge ${badgeCls}">${badgeTxt}</span>
        </div>
      </td>`;

    tr.querySelector('.attend-check').addEventListener('change', async e => {
      try {
        await DataStore.setAttendance(team.id, e.target.checked);
        showAlert(document.getElementById('staff-alert'),
          `${team.name} marked ${e.target.checked ? 'Present' : 'Absent'}.`,
          e.target.checked ? 'success' : 'warning', 2500);
      } catch (err) {
        showAlert(document.getElementById('staff-alert'), 'Update failed: ' + err.message, 'error');
      }
    });
    tbody.appendChild(tr);
  });

  updateStaffSelectAll();
}

// Select All — Staff
document.getElementById('staff-select-all').addEventListener('change', async e => {
  try   { await DataStore.setAllAttendance(getFilteredStaffTeams(), e.target.checked); }
  catch (err) { showAlert(document.getElementById('staff-alert'), 'Failed: ' + err.message, 'error'); }
});

// Filters
['all', 'present', 'absent'].forEach(f => {
  document.getElementById(`staff-filter-${f}`).addEventListener('click', () => {
    staffState.filter = f;
    document.querySelectorAll('#staff-screen .filter-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.filter === f)
    );
    renderStaffTable();
  });
});

document.getElementById('staff-search').addEventListener('input', e => {
  staffState.query = e.target.value.trim();
  renderStaffTable();
});

/* =========================================================
   ADMIN: CHECKLIST VIEW
   ========================================================= */
function renderAdminChecklist() {
  const teams     = AppState.teams;
  const items     = AppState.checklistItems;
  const wrap      = document.getElementById('admin-checklist-wrap');
  const emptyItem = document.getElementById('admin-checklist-empty');
  const emptyTeam = document.getElementById('admin-no-teams-checklist');

  setVisible(emptyItem, false); setVisible(emptyTeam, false);
  wrap.innerHTML = '';

  if (!teams.length) { setVisible(emptyTeam, true); return; }
  if (!items.length) { setVisible(emptyItem, true); return; }

  let filtered = teams;
  if (adminChecklistState.query) {
    const q = adminChecklistState.query.toLowerCase();
    filtered = teams.filter(t => t.id.toLowerCase().includes(q) || t.name.toLowerCase().includes(q));
  }

  const colAllChecked = items.map(item =>
    filtered.length > 0 && filtered.every(t => DataStore.getChecklistEntry(t.id, item.id))
  );

  const table = document.createElement('table');
  table.className = 'teams-table checklist-table';

  // --- THEAD ---
  let thRow = '<tr><th scope="col">Team No.</th><th scope="col">Team Name</th>';
  items.forEach((item, ci) => {
    thRow += `
      <th scope="col" class="cl-col">
        <div class="cl-th-wrap">
          <span class="cl-item-name">${escHtml(item.name)}</span>
          <div class="cl-th-actions">
            <label class="cl-select-all-label" title="Select all for ${escAttr(item.name)}">
              <input type="checkbox" class="attend-check cl-col-all"
                data-item-id="${escAttr(item.id)}" ${colAllChecked[ci] ? 'checked' : ''} />
              <span class="cl-all-text">All</span>
            </label>
            <button class="btn btn-sm btn-danger-outline cl-delete-item"
              data-item-id="${escAttr(item.id)}" data-item-name="${escAttr(item.name)}"
              title="Delete this item">&#128465;</button>
          </div>
        </div>
      </th>`;
  });
  thRow += '</tr>';
  const thead = document.createElement('thead');
  thead.innerHTML = thRow;
  table.appendChild(thead);

  // --- TBODY ---
  const tbody = document.createElement('tbody');
  if (!filtered.length) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td colspan="${items.length + 2}" style="text-align:center;padding:24px;color:var(--clr-text-muted);">No teams match your search.</td>`;
    tbody.appendChild(tr);
  } else {
    filtered.forEach(team => {
      const origIdx = teams.findIndex(t => t.id === team.id);
      const tr      = document.createElement('tr');
      let tds = `<td class="team-num">${pad2(origIdx + 1)}</td><td>${escHtml(team.name)}</td>`;
      items.forEach(item => {
        const done = DataStore.getChecklistEntry(team.id, item.id);
        tds += `
          <td class="cl-cell ${done ? 'cl-cell-done' : ''}">
            <label class="cl-label">
              <input type="checkbox" class="attend-check cl-check"
                data-team-id="${escAttr(team.id)}" data-item-id="${escAttr(item.id)}"
                ${done ? 'checked' : ''} />
              <span class="cl-status">${done ? 'Done' : 'Pending'}</span>
            </label>
          </td>`;
      });
      tr.innerHTML = tds;
      tbody.appendChild(tr);
    });
  }

  table.appendChild(tbody);

  const scrollWrap = document.createElement('div');
  scrollWrap.className = 'table-section checklist-scroll';
  scrollWrap.appendChild(table);
  wrap.appendChild(scrollWrap);

  // Events: individual cell
  wrap.querySelectorAll('.cl-check').forEach(cb => {
    cb.addEventListener('change', async e => {
      try { await DataStore.setChecklistEntry(e.target.dataset.teamId, e.target.dataset.itemId, e.target.checked); }
      catch (err) { showAlert(document.getElementById('admin-checklist-alert'), 'Failed: ' + err.message, 'error'); }
    });
  });

  // Events: column select-all
  wrap.querySelectorAll('.cl-col-all').forEach(cb => {
    cb.addEventListener('change', async e => {
      try { await DataStore.setColumnChecklistEntries(filtered, e.target.dataset.itemId, e.target.checked); }
      catch (err) { showAlert(document.getElementById('admin-checklist-alert'), 'Failed: ' + err.message, 'error'); }
    });
  });

  // Events: delete item
  wrap.querySelectorAll('.cl-delete-item').forEach(btn => {
    btn.addEventListener('click', async () => {
      const ok = await showConfirm(
        `Delete checklist item "${btn.dataset.itemName}"? All team data for this item will be lost.`,
        'Delete Checklist Item'
      );
      if (!ok) return;
      try {
        await DataStore.deleteChecklistItem(btn.dataset.itemId);
        showAlert(document.getElementById('admin-checklist-alert'), `"${btn.dataset.itemName}" deleted.`, 'warning');
      } catch (err) {
        showAlert(document.getElementById('admin-checklist-alert'), 'Delete failed: ' + err.message, 'error');
      }
    });
  });
}

document.getElementById('admin-checklist-search').addEventListener('input', e => {
  adminChecklistState.query = e.target.value.trim();
  renderAdminChecklist();
});

/* =========================================================
   STAFF: CHECKLIST VIEW
   ========================================================= */
function renderStaffChecklist() {
  const teams     = AppState.teams;
  const items     = AppState.checklistItems;
  const wrap      = document.getElementById('staff-checklist-wrap');
  const emptyItem = document.getElementById('staff-checklist-empty');
  const emptyTeam = document.getElementById('staff-no-teams-checklist');

  setVisible(emptyItem, false); setVisible(emptyTeam, false);
  wrap.innerHTML = '';

  if (!teams.length) { setVisible(emptyTeam, true); return; }
  if (!items.length) { setVisible(emptyItem, true); return; }

  let filtered = teams;
  if (staffChecklistState.query) {
    const q = staffChecklistState.query.toLowerCase();
    filtered = teams.filter(t => t.id.toLowerCase().includes(q) || t.name.toLowerCase().includes(q));
  }

  const table = document.createElement('table');
  table.className = 'teams-table checklist-table';

  let thRow = '<tr><th scope="col">Team No.</th><th scope="col">Team Name</th>';
  items.forEach(item => {
    thRow += `<th scope="col" class="cl-col"><span class="cl-item-name">${escHtml(item.name)}</span></th>`;
  });
  thRow += '</tr>';
  const thead = document.createElement('thead');
  thead.innerHTML = thRow;
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  filtered.forEach(team => {
    const origIdx = teams.findIndex(t => t.id === team.id);
    const tr      = document.createElement('tr');
    let tds = `<td class="team-num">${pad2(origIdx + 1)}</td><td>${escHtml(team.name)}</td>`;
    items.forEach(item => {
      const done = DataStore.getChecklistEntry(team.id, item.id);
      tds += `
        <td class="cl-cell ${done ? 'cl-cell-done' : ''}">
          <label class="cl-label">
            <input type="checkbox" class="attend-check cl-check"
              data-team-id="${escAttr(team.id)}" data-item-id="${escAttr(item.id)}"
              ${done ? 'checked' : ''} />
            <span class="cl-status">${done ? 'Done' : 'Pending'}</span>
          </label>
        </td>`;
    });
    tr.innerHTML = tds;
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);

  const scrollWrap = document.createElement('div');
  scrollWrap.className = 'table-section checklist-scroll';
  scrollWrap.appendChild(table);
  wrap.appendChild(scrollWrap);

  wrap.querySelectorAll('.cl-check').forEach(cb => {
    cb.addEventListener('change', async e => {
      try {
        await DataStore.setChecklistEntry(e.target.dataset.teamId, e.target.dataset.itemId, e.target.checked);
        showAlert(document.getElementById('staff-checklist-alert'), 'Saved.', 'success', 1500);
      } catch (err) {
        showAlert(document.getElementById('staff-checklist-alert'), 'Failed: ' + err.message, 'error');
      }
    });
  });
}

document.getElementById('staff-checklist-search').addEventListener('input', e => {
  staffChecklistState.query = e.target.value.trim();
  renderStaffChecklist();
});

/* =========================================================
   ADD CHECKLIST ITEM MODAL
   ========================================================= */
function openChecklistItemModal() {
  document.getElementById('cl-item-name').value = '';
  setVisible(document.getElementById('cl-form-error'), false);
  setVisible(document.getElementById('checklist-item-modal'), true);
  document.getElementById('cl-item-name').focus();
}

function closeChecklistItemModal() {
  setVisible(document.getElementById('checklist-item-modal'), false);
}

document.getElementById('add-checklist-item-btn').addEventListener('click', openChecklistItemModal);
document.getElementById('cl-modal-close').addEventListener('click',   closeChecklistItemModal);
document.getElementById('cl-modal-cancel').addEventListener('click',  closeChecklistItemModal);
document.getElementById('checklist-item-modal').addEventListener('click', e => {
  if (e.target === e.currentTarget) closeChecklistItemModal();
});

document.getElementById('checklist-item-form').addEventListener('submit', async e => {
  e.preventDefault();
  const name  = document.getElementById('cl-item-name').value.trim();
  const errEl = document.getElementById('cl-form-error');
  try {
    const result = await DataStore.addChecklistItem(name);
    if (!result.ok) { showAlert(errEl, result.error, 'error', 0); return; }
    closeChecklistItemModal();
    showAlert(document.getElementById('admin-checklist-alert'), `"${name}" added to checklist.`, 'success');
  } catch (err) {
    showAlert(errEl, 'Error: ' + err.message, 'error', 0);
  }
});

/* =========================================================
   EXPORT CHECKLIST
   ========================================================= */
document.getElementById('export-checklist-btn').addEventListener('click', () => {
  const alertEl = document.getElementById('admin-checklist-alert');
  generateChecklistExcel()
    ? showAlert(alertEl, 'Checklist exported as Excel.', 'success')
    : showAlert(alertEl, 'Need at least one team and one checklist item to export.', 'warning');
});

/* =========================================================
   ADD / EDIT TEAM MODAL
   ========================================================= */
let editingTeamId = null;

function openAddModal() {
  editingTeamId = null;
  document.getElementById('modal-title').textContent    = 'Add New Team';
  document.getElementById('modal-save-btn').textContent = 'Add Team';
  document.getElementById('team-id-input').value        = '';
  document.getElementById('team-name-input').value      = '';
  document.getElementById('team-id-input').readOnly     = false;
  setVisible(document.getElementById('team-form-error'), false);
  setVisible(document.getElementById('team-modal'), true);
  document.getElementById('team-id-input').focus();
}

function openEditModal(id) {
  const team = AppState.teams.find(t => t.id === id);
  if (!team) return;
  editingTeamId = team.id;
  document.getElementById('modal-title').textContent    = 'Edit Team';
  document.getElementById('modal-save-btn').textContent = 'Save Changes';
  document.getElementById('team-id-input').value        = team.id;
  document.getElementById('team-name-input').value      = team.name;
  document.getElementById('team-id-input').readOnly     = false;
  setVisible(document.getElementById('team-form-error'), false);
  setVisible(document.getElementById('team-modal'), true);
  document.getElementById('team-name-input').focus();
}

function closeTeamModal() {
  setVisible(document.getElementById('team-modal'), false);
  editingTeamId = null;
}

document.getElementById('add-team-btn').addEventListener('click', openAddModal);
document.getElementById('modal-close-btn').addEventListener('click', closeTeamModal);
document.getElementById('modal-cancel-btn').addEventListener('click', closeTeamModal);
document.getElementById('team-modal').addEventListener('click', e => {
  if (e.target === e.currentTarget) closeTeamModal();
});

document.getElementById('team-form').addEventListener('submit', async e => {
  e.preventDefault();
  const id      = document.getElementById('team-id-input').value.trim();
  const name    = document.getElementById('team-name-input').value.trim();
  const errEl   = document.getElementById('team-form-error');
  const saveBtn = document.getElementById('modal-save-btn');

  saveBtn.disabled    = true;
  saveBtn.textContent = 'Saving…';

  try {
    const result = editingTeamId
      ? await DataStore.updateTeam(editingTeamId, id, name)
      : await DataStore.addTeam(id, name);

    if (!result.ok) { showAlert(errEl, result.error, 'error', 0); return; }

    closeTeamModal();
    showAlert(document.getElementById('admin-alert'),
      editingTeamId ? `Team "${name}" updated.` : `Team "${name}" added.`, 'success');
  } catch (err) {
    showAlert(errEl, 'Error: ' + err.message, 'error', 0);
  } finally {
    saveBtn.disabled    = false;
    saveBtn.textContent = editingTeamId ? 'Save Changes' : 'Add Team';
  }
});

/* =========================================================
   DELETE TEAM
   ========================================================= */
async function handleDeleteTeam(id, name) {
  const ok = await showConfirm(`Delete "${name}" (${id})? This cannot be undone.`, 'Delete Team');
  if (!ok) return;
  try {
    await DataStore.deleteTeam(id);
    showAlert(document.getElementById('admin-alert'), `Team "${name}" deleted.`, 'warning');
  } catch (err) {
    showAlert(document.getElementById('admin-alert'), 'Delete failed: ' + err.message, 'error');
  }
}

/* =========================================================
   RESET ATTENDANCE
   ========================================================= */
document.getElementById('reset-attendance-btn').addEventListener('click', async () => {
  const ok = await showConfirm('Mark ALL teams as Absent? This cannot be undone.', 'Reset Attendance');
  if (!ok) return;
  try {
    await DataStore.resetAttendance();
    showAlert(document.getElementById('admin-alert'), 'All teams reset to Absent.', 'warning');
  } catch (err) {
    showAlert(document.getElementById('admin-alert'), 'Reset failed: ' + err.message, 'error');
  }
});

/* =========================================================
   EXPORT ATTENDANCE
   ========================================================= */
document.getElementById('export-btn').addEventListener('click', () => {
  if (!AppState.teams.length) {
    showAlert(document.getElementById('admin-alert'), 'No teams to export.', 'warning');
    return;
  }
  generateExportExcel(AppState.teams);
  showAlert(document.getElementById('admin-alert'), 'Attendance exported as Excel.', 'success');
});

/* =========================================================
   DOWNLOAD EXCEL TEMPLATE
   ========================================================= */
document.getElementById('download-template-btn').addEventListener('click', downloadExcelTemplate);

/* =========================================================
   EXCEL UPLOAD MODAL
   ========================================================= */
let parsedExcelRows = [];

function openCsvModal() {
  parsedExcelRows = [];
  setVisible(document.getElementById('csv-preview'), false);
  setVisible(document.getElementById('csv-import-btn'), false);
  setVisible(document.getElementById('csv-modal-alert'), false);
  document.getElementById('csv-preview-content').innerHTML = '';
  document.getElementById('csv-file-input').value = '';
  setVisible(document.getElementById('csv-modal'), true);
}

function closeCsvModal() {
  setVisible(document.getElementById('csv-modal'), false);
  parsedExcelRows = [];
}

document.getElementById('upload-csv-btn').addEventListener('click', openCsvModal);
document.getElementById('csv-modal-close').addEventListener('click', closeCsvModal);
document.getElementById('csv-modal-cancel').addEventListener('click', closeCsvModal);
document.getElementById('csv-modal').addEventListener('click', e => {
  if (e.target === e.currentTarget) closeCsvModal();
});
document.getElementById('csv-browse-btn').addEventListener('click', () =>
  document.getElementById('csv-file-input').click()
);
document.getElementById('csv-file-input').addEventListener('change', e => {
  const f = e.target.files[0];
  if (f) handleExcelFile(f);
});

const dropZone = document.getElementById('csv-drop-zone');
dropZone.addEventListener('dragover',  e => { e.preventDefault(); dropZone.classList.add('drag-over'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
dropZone.addEventListener('drop', e => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  const file = e.dataTransfer.files[0];
  if (file && (file.name.endsWith('.xlsx') || file.name.endsWith('.xls'))) {
    handleExcelFile(file);
  } else {
    showAlert(document.getElementById('csv-modal-alert'), 'Please drop an Excel (.xlsx or .xls) file.', 'error');
  }
});

function handleExcelFile(file) {
  const reader  = new FileReader();
  reader.onload = e => processExcelBuffer(e.target.result);
  reader.readAsArrayBuffer(file);
}

function processExcelBuffer(arrayBuffer) {
  const alertEl   = document.getElementById('csv-modal-alert');
  const previewW  = document.getElementById('csv-preview');
  const previewC  = document.getElementById('csv-preview-content');
  const importBtn = document.getElementById('csv-import-btn');

  const { rows, headerError } = parseExcel(arrayBuffer);

  if (headerError) {
    showAlert(alertEl, headerError, 'error', 0);
    setVisible(previewW, false); setVisible(importBtn, false);
    parsedExcelRows = []; return;
  }

  parsedExcelRows = rows;
  const existingIds   = AppState.teams.map(t => t.id.toUpperCase());
  const existingNames = AppState.teams.map(t => t.nameLower || t.name.toLowerCase());

  let tableHtml = '<table class="csv-preview-table"><thead><tr><th>#</th><th>Team ID</th><th>Team Name</th><th>Status</th></tr></thead><tbody>';
  rows.forEach((row, i) => {
    const idUp = (row.id   || '').toUpperCase();
    const name = (row.name || '').trim();
    let status = 'Will import', cls = '';
    if (!idUp || !name)                                    { status = 'Error: Missing ID or Name'; cls = 'row-error'; }
    else if (existingIds.includes(idUp))                   { status = 'Skip: ID exists';           cls = 'row-error'; }
    else if (existingNames.includes(name.toLowerCase()))   { status = 'Skip: Name exists';         cls = 'row-error'; }
    tableHtml += `<tr class="${cls}"><td>${i + 2}</td><td>${escHtml(idUp)}</td><td>${escHtml(name)}</td><td>${escHtml(status)}</td></tr>`;
  });
  tableHtml += '</tbody></table>';
  previewC.innerHTML = tableHtml;
  setVisible(previewW, true); setVisible(alertEl, false); setVisible(importBtn, true);
}

document.getElementById('csv-import-btn').addEventListener('click', async () => {
  if (!parsedExcelRows.length) {
    showAlert(document.getElementById('csv-modal-alert'), 'No rows to import.', 'warning', 0);
    return;
  }
  const btn = document.getElementById('csv-import-btn');
  btn.disabled    = true;
  btn.textContent = 'Importing…';
  try {
    const result = await DataStore.importTeams(parsedExcelRows);
    closeCsvModal();
    let msg = `Import complete. ${result.added} team(s) added.`;
    if (result.skipped > 0)       msg += ` ${result.skipped} skipped (duplicate).`;
    if (result.errors.length > 0) msg += ` Errors: ${result.errors.join(' | ')}`;
    showAlert(document.getElementById('admin-alert'), msg, result.errors.length > 0 ? 'warning' : 'success', 7000);
  } catch (err) {
    showAlert(document.getElementById('csv-modal-alert'), 'Import failed: ' + err.message, 'error', 0);
  } finally {
    btn.disabled    = false;
    btn.textContent = 'Import Teams';
  }
});
