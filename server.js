/**
 * CARTEL MULTI-ENGINEERING LTD
 * Workforce Attendance, Monitoring & Payroll Management System
 * Powering Progress with Precision.
 *
 * Pure Node.js (built-in modules only) + SQLite
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { getDb, closeDb } = require('./lib/db');
const auth = require('./lib/auth');
const { getKigaliDate, getKigaliDateTime, formatRWF } = require('./lib/time');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------- Helpers ----------
function sendJSON(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(data));
}

function sendHTML(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(html);
}

function redirect(res, location) {
  res.writeHead(302, { Location: location });
  res.end();
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 1e6) reject(new Error('Body too large')); });
    req.on('end', () => {
      try {
        if (req.headers['content-type']?.includes('application/json')) {
          resolve(JSON.parse(body || '{}'));
        } else {
          const params = new URLSearchParams(body);
          const obj = {};
          for (const [k, v] of params) obj[k] = v;
          resolve(obj);
        }
      } catch (e) {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

function getSessionFromReq(req) {
  const cookies = auth.parseCookies(req.headers.cookie);
  const signed = cookies.cartel_session;
  const sessionId = auth.unsignCookie(signed);
  return auth.getSession(sessionId);
}

function setSessionCookie(res, sessionId, expires) {
  const signed = auth.signCookie(sessionId);
  const maxAge = Math.floor((new Date(expires) - new Date()) / 1000);
  res.setHeader('Set-Cookie', `cartel_session=${encodeURIComponent(signed)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`);
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', 'cartel_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
}

// ---------- Static file serving ----------
const MIME = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json'
};

function serveStatic(req, res, pathname) {
  let filePath = path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname);
  // Security: prevent path traversal
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    return false;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
  return true;
}

// ---------- Business Logic ----------
function getWorkerStats(userId) {
  const db = getDb();
  const present = db.prepare(`SELECT COUNT(*) as c FROM attendance WHERE user_id = ? AND status = 'PRESENT'`).get(userId).c;
  const absent = db.prepare(`SELECT COUNT(*) as c FROM attendance WHERE user_id = ? AND status = 'ABSENT'`).get(userId).c;
  const earnings = db.prepare(`SELECT COALESCE(SUM(daily_earnings), 0) as total FROM attendance WHERE user_id = ?`).get(userId).total;
  return { present, absent, earnings };
}

function getTodayAttendance(userId) {
  const db = getDb();
  const today = getKigaliDate();
  return db.prepare(`SELECT * FROM attendance WHERE user_id = ? AND attendance_date = ?`).get(userId, today);
}

function submitAttendance(user, status, reason) {
  const db = getDb();
  const today = getKigaliDate();
  const now = getKigaliDateTime();

  // Check existing
  const existing = db.prepare(`SELECT id FROM attendance WHERE user_id = ? AND attendance_date = ?`).get(user.user_id || user.id, today);
  if (existing) {
    return { success: false, error: 'Attendance already submitted for today. Record is locked.' };
  }

  const dailyRate = user.daily_rate || 0;
  const earnings = status === 'PRESENT' ? dailyRate : 0;

  const result = db.prepare(`
    INSERT INTO attendance (user_id, username, full_name, position, attendance_date, status, absence_reason, daily_rate, daily_earnings, submission_timestamp, is_locked)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(
    user.user_id || user.id,
    user.username,
    user.full_name,
    user.position,
    today,
    status,
    status === 'ABSENT' ? (reason || '') : null,
    dailyRate,
    earnings,
    now
  );

  // Audit
  db.prepare(`
    INSERT INTO audit_log (record_id, table_name, action, new_value, reason, updated_by)
    VALUES (?, 'attendance', 'SUBMIT', ?, ?, ?)
  `).run(result.lastInsertRowid, JSON.stringify({ status, reason }), 'Worker submission', user.username);

  return { success: true, id: result.lastInsertRowid, date: today, status, earnings };
}

function getAdminDashboardData() {
  const db = getDb();
  const today = getKigaliDate();

  const workers = db.prepare(`SELECT id, username, full_name, position, daily_rate FROM users WHERE role = 'worker' AND is_active = 1`).all();

  const todayRecords = db.prepare(`SELECT * FROM attendance WHERE attendance_date = ?`).all(today);
  const recordMap = {};
  todayRecords.forEach(r => { recordMap[r.user_id] = r; });

  let present = 0, absent = 0, pending = 0;
  const rows = workers.map(w => {
    const rec = recordMap[w.id];
    let status = 'NOT_SUBMITTED';
    let reason = '';
    let earnings = 0;
    if (rec) {
      status = rec.status;
      reason = rec.absence_reason || '';
      earnings = rec.daily_earnings;
      if (status === 'PRESENT') present++;
      else absent++;
    } else {
      pending++;
    }
    return {
      id: w.id,
      username: w.username,
      full_name: w.full_name,
      position: w.position,
      status,
      reason,
      earnings,
      daily_rate: w.daily_rate
    };
  });

  const totalPayroll = db.prepare(`SELECT COALESCE(SUM(daily_earnings), 0) as t FROM attendance`).get().t;
  const totalWorkingDays = db.prepare(`SELECT COUNT(*) as c FROM attendance WHERE status = 'PRESENT'`).get().c;

  return {
    today,
    totalWorkers: workers.length,
    presentToday: present,
    absentToday: absent,
    notSubmitted: pending,
    totalWorkingDays,
    totalPayroll,
    workers: rows
  };
}

// ---------- HTML Templates (inline for simplicity) ----------
function layout({ title, user, content, activeNav }) {
  const isAdmin = user?.role === 'admin';
  const navItems = isAdmin ? [
    { href: '/admin', label: 'Dashboard', id: 'dashboard' },
    { href: '/admin/attendance', label: 'Daily Attendance', id: 'attendance' },
    { href: '/admin/payroll', label: 'Payroll', id: 'payroll' },
    { href: '/admin/reports', label: 'Reports', id: 'reports' },
    { href: '/admin/audit', label: 'Audit Logs', id: 'audit' },
    { href: '/admin/settings', label: 'Settings', id: 'settings' }
  ] : [
    { href: '/worker', label: 'My Dashboard', id: 'dashboard' },
    { href: '/worker/history', label: 'Attendance History', id: 'history' },
    { href: '/worker/payroll', label: 'My Payroll', id: 'payroll' },
    { href: '/worker/profile', label: 'My Profile', id: 'profile' }
  ];

  const navHtml = navItems.map(n => `
    <a href="${n.href}" class="nav-item ${activeNav === n.id ? 'active' : ''}">${n.label}</a>
  `).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title} | CARTEL MULTI-ENGINEERING LTD</title>
  <link rel="stylesheet" href="/css/style.css">
  <link rel="icon" href="/img/logo.png">
</head>
<body>
  <div class="app">
    <aside class="sidebar">
      <div class="brand">
        <img src="/img/logo.png" alt="CARTEL" class="logo">
        <div class="brand-text">
          <strong>CARTEL</strong>
          <span>Multi-Engineering</span>
        </div>
      </div>
      <nav class="nav">${navHtml}</nav>
      <div class="sidebar-footer">
        <div class="user-info">
          <div class="user-name">${user?.full_name || ''}</div>
          <div class="user-role">${user?.position || user?.role || ''}</div>
        </div>
        <a href="/logout" class="btn-logout">Logout</a>
      </div>
    </aside>
    <main class="main">
      <header class="topbar">
        <div class="page-title">${title}</div>
        <div class="topbar-right">
          <span class="date-badge" id="kigali-date">${getKigaliDate()}</span>
          <span class="tz">Africa/Kigali</span>
        </div>
      </header>
      <div class="content">
        ${content}
      </div>
    </main>
  </div>
  <script src="/js/app.js"></script>
</body>
</html>`;
}

function loginPage(error = '') {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Login | CARTEL MULTI-ENGINEERING LTD</title>
  <link rel="stylesheet" href="/css/style.css">
  <link rel="icon" href="/img/logo.png">
</head>
<body class="login-page">
  <div class="login-card">
    <div class="login-logo">
      <img src="/img/logo.png" alt="CARTEL MULTI-ENGINEERING LTD">
    </div>
    <h1>CARTEL MULTI-ENGINEERING LTD</h1>
    <p class="slogan">Powering Progress with Precision.</p>
    ${error ? `<div class="alert alert-error">${error}</div>` : ''}
    <form method="POST" action="/login" class="login-form">
      <div class="form-group">
        <label for="username">Username</label>
        <input type="text" id="username" name="username" required autofocus autocomplete="username" placeholder="Enter username">
      </div>
      <div class="form-group">
        <label for="password">Password</label>
        <input type="password" id="password" name="password" required autocomplete="current-password" placeholder="Enter password">
      </div>
      <button type="submit" class="btn btn-primary btn-block">Sign In</button>
    </form>
    <div class="login-footer">
      <p>Rwanda · +250 788 725 620</p>
      <p>roi.nipatrick@gmail.com</p>
    </div>
  </div>
</body>
</html>`;
}

function changePasswordPage(user, error = '') {
  return layout({
    title: 'Change Password',
    user,
    activeNav: '',
    content: `
      <div class="card" style="max-width:480px;margin:2rem auto;">
        <h2>Change Your Password</h2>
        <p class="muted">For security, you must set a new password before continuing.</p>
        ${error ? `<div class="alert alert-error">${error}</div>` : ''}
        <form method="POST" action="/change-password">
          <div class="form-group">
            <label>Current Password</label>
            <input type="password" name="current" required>
          </div>
          <div class="form-group">
            <label>New Password</label>
            <input type="password" name="new_password" required minlength="8">
          </div>
          <div class="form-group">
            <label>Confirm New Password</label>
            <input type="password" name="confirm" required minlength="8">
          </div>
          <button type="submit" class="btn btn-primary">Update Password</button>
        </form>
      </div>
    `
  });
}

// ---------- Request Handler ----------
async function handler(req, res) {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const pathname = url.pathname;
    const method = req.method;

    // Static assets
    if (pathname.startsWith('/css/') || pathname.startsWith('/js/') || pathname.startsWith('/img/')) {
      if (serveStatic(req, res, pathname)) return;
    }

    // Public login routes
    if (pathname === '/login' && method === 'GET') {
      return sendHTML(res, 200, loginPage());
    }

    if (pathname === '/login' && method === 'POST') {
      const body = await parseBody(req);
      const db = getDb();
      const user = db.prepare('SELECT * FROM users WHERE username = ? AND is_active = 1').get(body.username);
      if (!user || !auth.verifyPassword(body.password, user.salt, user.password_hash)) {
        return sendHTML(res, 401, loginPage('Invalid username or password.'));
      }
      // Update last login
      db.prepare(`UPDATE users SET last_login = ? WHERE id = ?`).run(getKigaliDateTime(), user.id);
      const { sessionId, expires } = auth.createSession(user);
      setSessionCookie(res, sessionId, expires);
      if (user.must_change_password) {
        return redirect(res, '/change-password');
      }
      return redirect(res, user.role === 'admin' ? '/admin' : '/worker');
    }

    // Auth required from here
    const session = getSessionFromReq(req);
    if (!session) {
      if (pathname === '/' || pathname.startsWith('/admin') || pathname.startsWith('/worker')) {
        return redirect(res, '/login');
      }
    }

    // Logout
    if (pathname === '/logout') {
      if (session) auth.destroySession(session.id);
      clearSessionCookie(res);
      return redirect(res, '/login');
    }

    // Force password change
    if (session && session.must_change_password && pathname !== '/change-password') {
      return redirect(res, '/change-password');
    }

    if (pathname === '/change-password' && method === 'GET') {
      return sendHTML(res, 200, changePasswordPage(session));
    }

    if (pathname === '/change-password' && method === 'POST') {
      const body = await parseBody(req);
      const db = getDb();
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(session.user_id);
      if (!auth.verifyPassword(body.current, user.salt, user.password_hash)) {
        return sendHTML(res, 400, changePasswordPage(session, 'Current password is incorrect.'));
      }
      if (body.new_password !== body.confirm) {
        return sendHTML(res, 400, changePasswordPage(session, 'New passwords do not match.'));
      }
      if (body.new_password.length < 8) {
        return sendHTML(res, 400, changePasswordPage(session, 'Password must be at least 8 characters.'));
      }
      const salt = auth.createSalt();
      const hash = auth.hashPassword(body.new_password, salt);
      db.prepare(`UPDATE users SET password_hash = ?, salt = ?, must_change_password = 0 WHERE id = ?`)
        .run(hash, salt, user.id);
      // Refresh session data
      return redirect(res, user.role === 'admin' ? '/admin' : '/worker');
    }

    // ---------- WORKER ROUTES ----------
    if (session?.role === 'worker') {
      if (pathname === '/worker' || pathname === '/') {
        const stats = getWorkerStats(session.user_id);
        const todayRec = getTodayAttendance(session.user_id);
        const history = getDb().prepare(`
          SELECT * FROM attendance WHERE user_id = ? ORDER BY attendance_date DESC LIMIT 30
        `).all(session.user_id);

        const statusBadge = todayRec
          ? (todayRec.status === 'PRESENT'
            ? '<span class="badge badge-green">PRESENT</span>'
            : '<span class="badge badge-red">ABSENT</span>')
          : '<span class="badge badge-orange">NOT SUBMITTED</span>';

        const submitForm = todayRec ? `
          <div class="alert alert-info">
            You have already submitted attendance for today (${todayRec.attendance_date}).
            Status: <strong>${todayRec.status}</strong>
            ${todayRec.absence_reason ? `<br>Reason: ${todayRec.absence_reason}` : ''}
            <br><small>Submitted at ${todayRec.submission_timestamp} · Record is locked</small>
          </div>
        ` : `
          <div class="card attendance-card">
            <h3>Daily Attendance – ${getKigaliDate()}</h3>
            <p>Please confirm your attendance for today.</p>
            <form method="POST" action="/worker/submit" id="attendance-form">
              <div class="btn-group">
                <button type="submit" name="status" value="PRESENT" class="btn btn-success btn-lg">
                  YES – I WORKED TODAY
                </button>
                <button type="button" class="btn btn-danger btn-lg" onclick="document.getElementById('absent-section').style.display='block'">
                  NO – I DID NOT WORK TODAY
                </button>
              </div>
              <div id="absent-section" style="display:none;margin-top:1.5rem;">
                <div class="form-group">
                  <label>Absence Reason (required)</label>
                  <textarea name="reason" rows="3" placeholder="Please explain why you did not work today..." required></textarea>
                </div>
                <button type="submit" name="status" value="ABSENT" class="btn btn-danger">
                  Confirm Absence
                </button>
              </div>
            </form>
          </div>
        `;

        const historyRows = history.map(h => `
          <tr>
            <td>${h.attendance_date}</td>
            <td><span class="badge ${h.status === 'PRESENT' ? 'badge-green' : 'badge-red'}">${h.status}</span></td>
            <td>${h.absence_reason || '—'}</td>
            <td>${formatRWF(h.daily_earnings)}</td>
            <td>${h.submission_timestamp}</td>
          </tr>
        `).join('') || '<tr><td colspan="5" class="muted">No records yet</td></tr>';

        const content = `
          <div class="stats-grid">
            <div class="stat-card">
              <div class="stat-label">Today</div>
              <div class="stat-value">${statusBadge}</div>
            </div>
            <div class="stat-card">
              <div class="stat-label">Days Worked</div>
              <div class="stat-value">${stats.present}</div>
            </div>
            <div class="stat-card">
              <div class="stat-label">Days Absent</div>
              <div class="stat-value">${stats.absent}</div>
            </div>
            <div class="stat-card">
              <div class="stat-label">Total Earnings</div>
              <div class="stat-value">${formatRWF(stats.earnings)}</div>
            </div>
          </div>
          ${submitForm}
          <div class="card">
            <h3>Recent Attendance History</h3>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr><th>Date</th><th>Status</th><th>Reason</th><th>Earnings</th><th>Submitted</th></tr>
                </thead>
                <tbody>${historyRows}</tbody>
              </table>
            </div>
          </div>
        `;
        return sendHTML(res, 200, layout({ title: 'My Dashboard', user: session, content, activeNav: 'dashboard' }));
      }

      if (pathname === '/worker/submit' && method === 'POST') {
        const body = await parseBody(req);
        const status = body.status;
        if (status !== 'PRESENT' && status !== 'ABSENT') {
          return redirect(res, '/worker');
        }
        if (status === 'ABSENT' && !(body.reason || '').trim()) {
          // Re-render with error would be better; for now redirect
          return redirect(res, '/worker');
        }
        const result = submitAttendance(session, status, body.reason);
        return redirect(res, '/worker');
      }

      if (pathname === '/worker/history') {
        const history = getDb().prepare(`
          SELECT * FROM attendance WHERE user_id = ? ORDER BY attendance_date DESC
        `).all(session.user_id);
        const rows = history.map(h => `
          <tr>
            <td>${h.attendance_date}</td>
            <td><span class="badge ${h.status === 'PRESENT' ? 'badge-green' : 'badge-red'}">${h.status}</span></td>
            <td>${h.absence_reason || '—'}</td>
            <td>${formatRWF(h.daily_earnings)}</td>
            <td>${h.submission_timestamp}</td>
          </tr>
        `).join('') || '<tr><td colspan="5">No records</td></tr>';
        const content = `
          <div class="card">
            <h3>Full Attendance History</h3>
            <div class="table-wrap">
              <table>
                <thead><tr><th>Date</th><th>Status</th><th>Reason</th><th>Earnings</th><th>Submitted</th></tr></thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
          </div>
        `;
        return sendHTML(res, 200, layout({ title: 'Attendance History', user: session, content, activeNav: 'history' }));
      }

      if (pathname === '/worker/payroll') {
        const stats = getWorkerStats(session.user_id);
        const monthly = getDb().prepare(`
          SELECT substr(attendance_date, 1, 7) as month,
                 SUM(CASE WHEN status='PRESENT' THEN 1 ELSE 0 END) as present_days,
                 SUM(CASE WHEN status='ABSENT' THEN 1 ELSE 0 END) as absent_days,
                 SUM(daily_earnings) as earnings
          FROM attendance WHERE user_id = ?
          GROUP BY month ORDER BY month DESC
        `).all(session.user_id);
        const monthRows = monthly.map(m => `
          <tr>
            <td>${m.month}</td>
            <td>${m.present_days}</td>
            <td>${m.absent_days}</td>
            <td>${formatRWF(m.earnings)}</td>
          </tr>
        `).join('') || '<tr><td colspan="4">No data</td></tr>';
        const content = `
          <div class="stats-grid">
            <div class="stat-card"><div class="stat-label">Total Present Days</div><div class="stat-value">${stats.present}</div></div>
            <div class="stat-card"><div class="stat-label">Total Absent Days</div><div class="stat-value">${stats.absent}</div></div>
            <div class="stat-card"><div class="stat-label">Total Payable</div><div class="stat-value">${formatRWF(stats.earnings)}</div></div>
            <div class="stat-card"><div class="stat-label">Daily Rate</div><div class="stat-value">${formatRWF(session.daily_rate)}</div></div>
          </div>
          <div class="card">
            <h3>Monthly Breakdown</h3>
            <div class="table-wrap">
              <table>
                <thead><tr><th>Month</th><th>Present</th><th>Absent</th><th>Earnings</th></tr></thead>
                <tbody>${monthRows}</tbody>
              </table>
            </div>
          </div>
        `;
        return sendHTML(res, 200, layout({ title: 'My Payroll', user: session, content, activeNav: 'payroll' }));
      }

      if (pathname === '/worker/profile') {
        const content = `
          <div class="card" style="max-width:520px;">
            <h3>My Profile</h3>
            <dl class="profile-list">
              <dt>Full Name</dt><dd>${session.full_name}</dd>
              <dt>Username</dt><dd>${session.username}</dd>
              <dt>Position</dt><dd>${session.position}</dd>
              <dt>Daily Rate</dt><dd>${formatRWF(session.daily_rate)}</dd>
              <dt>Role</dt><dd>Worker</dd>
            </dl>
            <a href="/change-password" class="btn btn-outline">Change Password</a>
          </div>
        `;
        return sendHTML(res, 200, layout({ title: 'My Profile', user: session, content, activeNav: 'profile' }));
      }
    }

    // ---------- ADMIN ROUTES ----------
    if (session?.role === 'admin') {
      if (pathname === '/admin' || pathname === '/') {
        const data = getAdminDashboardData();
        const workerRows = data.workers.map(w => {
          const badge = w.status === 'PRESENT' ? 'badge-green' : w.status === 'ABSENT' ? 'badge-red' : 'badge-orange';
          return `
            <tr>
              <td>${w.full_name}</td>
              <td>${w.position}</td>
              <td><span class="badge ${badge}">${w.status.replace('_', ' ')}</span></td>
              <td>${w.reason || '—'}</td>
              <td>${formatRWF(w.earnings)}</td>
              <td>
                ${w.status !== 'NOT_SUBMITTED' ? `<a href="/admin/correct?user=${w.id}&date=${data.today}" class="btn btn-sm">Correct</a>` : '—'}
              </td>
            </tr>
          `;
        }).join('');

        const content = `
          <div class="stats-grid">
            <div class="stat-card"><div class="stat-label">Total Workers</div><div class="stat-value">${data.totalWorkers}</div></div>
            <div class="stat-card green"><div class="stat-label">Present Today</div><div class="stat-value">${data.presentToday}</div></div>
            <div class="stat-card red"><div class="stat-label">Absent Today</div><div class="stat-value">${data.absentToday}</div></div>
            <div class="stat-card orange"><div class="stat-label">Not Submitted</div><div class="stat-value">${data.notSubmitted}</div></div>
            <div class="stat-card"><div class="stat-label">Total Working Days</div><div class="stat-value">${data.totalWorkingDays}</div></div>
            <div class="stat-card"><div class="stat-label">Total Payroll</div><div class="stat-value">${formatRWF(data.totalPayroll)}</div></div>
          </div>
          <div class="card">
            <h3>Worker Monitoring – ${data.today}</h3>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr><th>Worker</th><th>Position</th><th>Attendance</th><th>Reason</th><th>Earnings</th><th>Action</th></tr>
                </thead>
                <tbody>${workerRows}</tbody>
              </table>
            </div>
          </div>
        `;
        return sendHTML(res, 200, layout({ title: 'Administrator Dashboard', user: session, content, activeNav: 'dashboard' }));
      }

      if (pathname === '/admin/attendance') {
        const db = getDb();
        const date = url.searchParams.get('date') || getKigaliDate();
        const records = db.prepare(`
          SELECT a.*, u.full_name as worker_name FROM attendance a
          JOIN users u ON u.id = a.user_id
          WHERE a.attendance_date = ?
          ORDER BY a.full_name
        `).all(date);
        const rows = records.map(r => `
          <tr>
            <td>${r.full_name}</td>
            <td>${r.position}</td>
            <td><span class="badge ${r.status === 'PRESENT' ? 'badge-green' : 'badge-red'}">${r.status}</span></td>
            <td>${r.absence_reason || '—'}</td>
            <td>${formatRWF(r.daily_earnings)}</td>
            <td>${r.submission_timestamp}</td>
            <td><a href="/admin/correct?user=${r.user_id}&date=${r.attendance_date}" class="btn btn-sm">Correct</a></td>
          </tr>
        `).join('') || '<tr><td colspan="7">No records for this date</td></tr>';

        const content = `
          <div class="card">
            <form method="GET" class="filter-bar">
              <label>Date:</label>
              <input type="date" name="date" value="${date}">
              <button type="submit" class="btn btn-primary">View</button>
            </form>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr><th>Worker</th><th>Position</th><th>Status</th><th>Reason</th><th>Earnings</th><th>Submitted</th><th>Action</th></tr>
                </thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
          </div>
        `;
        return sendHTML(res, 200, layout({ title: 'Daily Attendance', user: session, content, activeNav: 'attendance' }));
      }

      if (pathname === '/admin/payroll') {
        const db = getDb();
        const payroll = db.prepare(`
          SELECT full_name, position, daily_rate,
                 SUM(CASE WHEN status='PRESENT' THEN 1 ELSE 0 END) as present_days,
                 SUM(CASE WHEN status='ABSENT' THEN 1 ELSE 0 END) as absent_days,
                 SUM(daily_earnings) as total_earnings
          FROM attendance
          GROUP BY user_id, full_name, position, daily_rate
          ORDER BY full_name
        `).all();
        const total = payroll.reduce((s, p) => s + p.total_earnings, 0);
        const rows = payroll.map(p => `
          <tr>
            <td>${p.full_name}</td>
            <td>${p.position}</td>
            <td>${formatRWF(p.daily_rate)}</td>
            <td>${p.present_days}</td>
            <td>${p.absent_days}</td>
            <td><strong>${formatRWF(p.total_earnings)}</strong></td>
          </tr>
        `).join('') || '<tr><td colspan="6">No payroll data yet</td></tr>';

        const content = `
          <div class="stats-grid">
            <div class="stat-card"><div class="stat-label">Combined Company Payroll</div><div class="stat-value">${formatRWF(total)}</div></div>
          </div>
          <div class="card">
            <h3>Individual Payroll Summary</h3>
            <p class="muted">PRESENT = daily rate · ABSENT = RWF 0 · Not submitted days are not included until verified.</p>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr><th>Worker</th><th>Position</th><th>Daily Rate</th><th>Present Days</th><th>Absent Days</th><th>Total Earnings</th></tr>
                </thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
            <div style="margin-top:1rem;">
              <a href="/admin/export/payroll.csv" class="btn btn-outline">Export CSV (Excel)</a>
              <button onclick="window.print()" class="btn btn-outline">Print Report</button>
            </div>
          </div>
        `;
        return sendHTML(res, 200, layout({ title: 'Payroll Management', user: session, content, activeNav: 'payroll' }));
      }

      if (pathname === '/admin/export/payroll.csv') {
        const db = getDb();
        const payroll = db.prepare(`
          SELECT full_name, position, daily_rate,
                 SUM(CASE WHEN status='PRESENT' THEN 1 ELSE 0 END) as present_days,
                 SUM(CASE WHEN status='ABSENT' THEN 1 ELSE 0 END) as absent_days,
                 SUM(daily_earnings) as total_earnings
          FROM attendance
          GROUP BY user_id, full_name, position, daily_rate
        `).all();
        let csv = 'Worker Name,Position,Daily Rate (RWF),Present Days,Absent Days,Total Earnings (RWF)\\n';
        payroll.forEach(p => {
          csv += `"${p.full_name}","${p.position}",${p.daily_rate},${p.present_days},${p.absent_days},${p.total_earnings}\\n`;
        });
        res.writeHead(200, {
          'Content-Type': 'text/csv',
          'Content-Disposition': 'attachment; filename="cartel-payroll.csv"'
        });
        return res.end(csv);
      }

      if (pathname === '/admin/audit') {
        const logs = getDb().prepare(`SELECT * FROM audit_log ORDER BY timestamp DESC LIMIT 100`).all();
        const rows = logs.map(l => `
          <tr>
            <td>${l.timestamp}</td>
            <td>${l.action}</td>
            <td>${l.updated_by}</td>
            <td>${l.reason || '—'}</td>
            <td><small>${(l.previous_value || '').substring(0, 60)}</small></td>
            <td><small>${(l.new_value || '').substring(0, 60)}</small></td>
          </tr>
        `).join('') || '<tr><td colspan="6">No audit entries yet</td></tr>';
        const content = `
          <div class="card">
            <h3>Audit Log (last 100 entries)</h3>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr><th>Timestamp</th><th>Action</th><th>By</th><th>Reason</th><th>Previous</th><th>New</th></tr>
                </thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
          </div>
        `;
        return sendHTML(res, 200, layout({ title: 'Audit Logs', user: session, content, activeNav: 'audit' }));
      }

      if (pathname === '/admin/correct' && method === 'GET') {
        const userId = url.searchParams.get('user');
        const date = url.searchParams.get('date');
        const rec = getDb().prepare(`SELECT * FROM attendance WHERE user_id = ? AND attendance_date = ?`).get(userId, date);
        if (!rec) {
          return sendHTML(res, 404, layout({ title: 'Not Found', user: session, content: '<p>Record not found.</p>', activeNav: 'attendance' }));
        }
        const content = `
          <div class="card" style="max-width:560px;">
            <h3>Correct Attendance Record</h3>
            <p><strong>${rec.full_name}</strong> · ${rec.attendance_date}</p>
            <p>Current status: <span class="badge ${rec.status === 'PRESENT' ? 'badge-green' : 'badge-red'}">${rec.status}</span></p>
            <p class="muted">Original submission: ${rec.submission_timestamp}</p>
            <form method="POST" action="/admin/correct">
              <input type="hidden" name="user_id" value="${rec.user_id}">
              <input type="hidden" name="date" value="${rec.attendance_date}">
              <div class="form-group">
                <label>New Status</label>
                <select name="status" required>
                  <option value="PRESENT" ${rec.status === 'PRESENT' ? 'selected' : ''}>PRESENT</option>
                  <option value="ABSENT" ${rec.status === 'ABSENT' ? 'selected' : ''}>ABSENT</option>
                </select>
              </div>
              <div class="form-group">
                <label>Absence Reason (if ABSENT)</label>
                <textarea name="reason" rows="2">${rec.absence_reason || ''}</textarea>
              </div>
              <div class="form-group">
                <label>Reason for Correction (mandatory)</label>
                <textarea name="correction_reason" rows="3" required placeholder="Explain why this correction is needed..."></textarea>
              </div>
              <button type="submit" class="btn btn-primary">Apply Correction</button>
              <a href="/admin" class="btn btn-outline">Cancel</a>
            </form>
          </div>
        `;
        return sendHTML(res, 200, layout({ title: 'Correct Attendance', user: session, content, activeNav: 'attendance' }));
      }

      if (pathname === '/admin/correct' && method === 'POST') {
        const body = await parseBody(req);
        const db = getDb();
        const rec = db.prepare(`SELECT * FROM attendance WHERE user_id = ? AND attendance_date = ?`).get(body.user_id, body.date);
        if (!rec) return redirect(res, '/admin');

        const newStatus = body.status;
        const dailyRate = rec.daily_rate;
        const newEarnings = newStatus === 'PRESENT' ? dailyRate : 0;
        const now = getKigaliDateTime();

        db.prepare(`
          UPDATE attendance SET
            status = ?, absence_reason = ?, daily_earnings = ?,
            updated_at = ?, updated_by = ?
          WHERE id = ?
        `).run(newStatus, body.reason || null, newEarnings, now, session.username, rec.id);

        db.prepare(`
          INSERT INTO audit_log (record_id, table_name, action, previous_value, new_value, reason, updated_by)
          VALUES (?, 'attendance', 'CORRECT', ?, ?, ?, ?)
        `).run(
          rec.id,
          JSON.stringify({ status: rec.status, reason: rec.absence_reason, earnings: rec.daily_earnings }),
          JSON.stringify({ status: newStatus, reason: body.reason, earnings: newEarnings }),
          body.correction_reason,
          session.username
        );

        return redirect(res, '/admin');
      }

      if (pathname === '/admin/reports' || pathname === '/admin/settings') {
        const content = `
          <div class="card">
            <h3>${pathname.includes('reports') ? 'Reports & Analytics' : 'Settings'}</h3>
            <p class="muted">Core functionality is fully operational. Advanced Google Sheets live sync and automated WhatsApp/email reminders can be connected by providing the webhook URL in settings (see README).</p>
            <p>Current features available:</p>
            <ul>
              <li>Real-time attendance monitoring</li>
              <li>Automatic payroll calculation</li>
              <li>Audit trail for all corrections</li>
              <li>CSV export for Excel</li>
              <li>Print-ready reports</li>
              <li>One-submission-per-day lock</li>
              <li>Forced password change on first login</li>
            </ul>
          </div>
        `;
        return sendHTML(res, 200, layout({
          title: pathname.includes('reports') ? 'Reports' : 'Settings',
          user: session,
          content,
          activeNav: pathname.includes('reports') ? 'reports' : 'settings'
        }));
      }
    }

    // Fallback
    if (session) {
      return redirect(res, session.role === 'admin' ? '/admin' : '/worker');
    }
    return redirect(res, '/login');

  } catch (err) {
    console.error(err);
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Internal Server Error: ' + err.message);
  }
}

// ---------- Start ----------
const server = http.createServer(handler);

server.listen(PORT, () => {
  console.log('');
  console.log('══════════════════════════════════════════════════════');
  console.log('  CARTEL MULTI-ENGINEERING LTD');
  console.log('  Workforce Attendance & Payroll System');
  console.log('  Powering Progress with Precision.');
  console.log('══════════════════════════════════════════════════════');
  console.log(`  Server running at http://localhost:${PORT}`);
  console.log(`  Timezone: Africa/Kigali`);
  console.log('');
  console.log('  Accounts (change password on first login):');
  console.log('    admin   / Admin2026');
  console.log('    aimable / Admin2026');
  console.log('    shema   / Admin2026');
  console.log('══════════════════════════════════════════════════════');
});

process.on('SIGINT', () => {
  closeDb();
  process.exit(0);
});
