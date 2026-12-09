# CARTEL MULTI-ENGINEERING LTD
## Workforce Attendance, Monitoring & Payroll Management System

**Powering Progress with Precision.**

Location: Rwanda  
Telephone: +250 788 725 620  
Email: roi.nipatrick@gmail.com

---

### Features Implemented

- **Secure authentication** with scrypt password hashing
- **Forced password change** on first login
- **Role-based access** (Admin / Worker)
- **Worker dashboard** – submit YES/NO attendance, history, payroll summary
- **One submission per calendar day** (Africa/Kigali) with automatic lock
- **Mandatory absence reason** when selecting NO
- **Administrator dashboard** with real-time status cards (Present / Absent / Not Submitted)
- **Attendance correction** by admin with mandatory reason + full audit trail
- **Automatic daily payroll calculation** (PRESENT = daily rate, ABSENT = 0)
- **Individual & combined payroll** reports
- **CSV export** (Excel-compatible) and print support
- **Audit log** of all submissions and corrections
- **Mobile-responsive** premium dark theme (navy + electric blue + silver)
- **CARTEL logo** used throughout (original unchanged)

### Accounts (initial password for all: `Admin2026`)

| Username | Name                        | Role   | Daily Rate |
|----------|-----------------------------|--------|------------|
| admin    | System Administrator        | Admin  | —          |
| aimable  | IRADUHA HIMBAZWA AIMABLE    | Worker | RWF 7,000  |
| shema    | SHEMA SAMUEL                | Worker | RWF 3,500  |

You **must** change the password on first login.

---

### How to Run

Requirements: **Node.js 20+** (uses built-in `node:sqlite` – no external packages needed).

```bash
cd cartel-system

# Initialize (or re-initialize) the database
node scripts/init-db.js

# Start the server (default port 3000)
node server.js

# Or choose a port
PORT=3055 node server.js
```

Then open: **http://localhost:3000** (or the port you chose)

Database file location (default): `/tmp/cartel-attendance.db`  
You can override with environment variable: `CARTEL_DB=/path/to/your.db`

---

### Google Sheets Integration

The system is designed so that a lightweight **Google Apps Script** web app can act as a secure bridge.

1. Open the provided spreadsheet:  
   https://docs.google.com/spreadsheets/d/1tdn4nee8o13DRhl9R48En9p7eGP5zH4zUhIt3iEs6Ag

2. Create the worksheets: `WORKERS_ATTENDANCE`, `PAYROLL`, `REMINDER_LOG`, `AUDIT_LOG` (columns as specified in the requirements).

3. In the sheet go to **Extensions → Apps Script** and deploy a simple `doPost` endpoint that receives JSON and appends rows.

4. Copy the web-app URL and store it in the `settings` table (`google_sheets_webhook` key) or extend the server to POST after each attendance/correction.

Because private Google credentials must never be placed in frontend or source code, the Apps Script approach is the recommended secure method.

---

### Automatic Reminders

- **In-app** reminders are ready (dashboard shows “NOT SUBMITTED” status).
- For WhatsApp / Email delivery, configure a provider (Twilio, Africa’s Talking, or nodemailer) and call it from a scheduled job (cron or the server’s timer) that checks workers who have not submitted by the configured times (`08:00` and `14:00` Africa/Kigali by default).

---

### Project Structure

```
cartel-system/
├── server.js              # Main application
├── package.json
├── lib/
│   ├── db.js              # SQLite connection
│   ├── auth.js            # Password hashing + sessions
│   └── time.js            # Africa/Kigali helpers + RWF formatting
├── scripts/
│   └── init-db.js         # Creates tables + seeds accounts
├── public/
│   ├── css/style.css      # Premium corporate theme
│   ├── js/app.js
│   └── img/logo.png       # Original CARTEL logo
└── README.md
```

---

### Security Notes

- Passwords are hashed with `crypto.scrypt` + unique salt.
- Sessions are stored in the database and signed with HMAC.
- Cookies are `HttpOnly` + `SameSite=Strict`.
- Workers can only see and submit their own records.
- Once submitted, attendance is locked; only an administrator can correct it (with mandatory reason and audit entry).

---

**CARTEL MULTI-ENGINEERING LTD**  
Powering Progress with Precision.
