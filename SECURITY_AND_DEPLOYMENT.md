# AgriSmart — Security-hardened project package

This package contains a security-focused update of the AgriSmart Flask application.
It is a **pre-deployment hardening build**, not a certification that the system is
ready for unrestricted public use. Review the deployment checklist and test it before
real customers use it.

## Changes implemented

- Passwords are now stored with Werkzeug PBKDF2-SHA256 (600,000 iterations).
- Existing AgriSmart SHA-256 password hashes are verified on successful login and
  upgraded to the new hash format automatically.
- New registrations require passwords of at least 10 characters (maximum 128).
- Login and registration have rate limits.
- Authentication tokens are signed, expire after 12 hours by default, and are rejected
  if the account identity/role no longer matches.
- Old token format is no longer accepted. Users must sign in again after installing
  this update.
- Listing and buyer-tender updates/deletes are restricted to their owners.
- Listing creation and tender creation assign the logged-in account as owner, ignoring
  any user ID supplied by the browser.
- Order reads, status changes, order creation, messaging, notifications and profile
  access now use the authenticated account identity.
- Public profile responses omit email, phone and password hash.
- CORS is restricted to configured browser origins.
- Image uploads are limited to 5 MB and validated using the actual image contents,
  not just the filename extension.
- Security response headers are added.
- Authentication state is stored in `sessionStorage` rather than persistent
  `localStorage`.
- Production mode requires an explicit secret key, disables SQLite fallback by
  default, skips demo-data seeding and does not auto-start local XAMPP.
- `.venv`, local databases, `.env`, `.auth_secret`, and uploaded runtime images are
  excluded from this package.

## 1. Install locally on Windows / VS Code

1. Back up your existing AgriSmart folder and export your MySQL database from
   phpMyAdmin before replacing any code.
2. Extract this package to a new folder, for example `smart_agriculture_secured`.
3. Copy `.env.example` to `.env`.
4. Open the folder in VS Code and run:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

5. For local XAMPP development, edit `.env` and set the actual MySQL username and
   password you use. The example uses a dedicated `agrismart_app` user; create it in
   phpMyAdmin/MySQL and grant it access to `agrismart_db`, or use your existing local
   account for development only.
6. Generate a new development secret in PowerShell:

```powershell
python -c "import secrets; print(secrets.token_urlsafe(48))"
```

Copy the output into `AGRI_SECRET_KEY=` in `.env`. Do not share it.
7. For a fresh local development database, keep `DB_AUTO_INIT=true` and
   `ALLOW_SQLITE_FALLBACK=true`. Set `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`,
   and `DB_PASSWORD` to match your XAMPP setup.
8. Run:

```powershell
.\.venv\Scripts\python.exe app.py
```

Open `http://127.0.0.1:5000/index` and check
`http://127.0.0.1:5000/api/system/status`.

### Existing database migration

- Keep a verified backup of `agrismart_db` before using the new code.
- Existing accounts with the old AgriSmart password hashes should be able to sign in.
  On their next successful login, the hash is upgraded automatically.
- Existing users may need to sign in again because all previous session tokens are
  invalidated by the new token format.
- New registrations must use passwords of at least 10 characters.
- Test with a farmer account and a buyer account before switching the live app.

## 2. Production deployment (Kenya-wide access)

Do **not** expose XAMPP or the Windows development server directly to the internet.
Use a managed Linux host or cloud application platform, a managed MySQL service,
a domain name, and HTTPS.

Set the following environment variables in the hosting provider's secret/configuration
panel (do not upload a real `.env` file):

```text
APP_ENV=production
HOST=0.0.0.0
PORT=8000
AGRI_SECRET_KEY=<a new long random secret>
DB_HOST=<managed-mysql-host>
DB_PORT=3306
DB_NAME=agrismart_db
DB_USER=<least-privilege-app-user>
DB_PASSWORD=<strong-unique-database-password>
DB_AUTO_INIT=false
ALLOW_SQLITE_FALLBACK=false
AUTO_START_XAMPP=false
SEED_DEMO_DATA=false
CORS_ORIGINS=https://your-real-domain.example
TOKEN_MAX_AGE_SECONDS=43200
RATELIMIT_STORAGE_URI=<redis-url-for-shared-rate-limits>
```

Replace the example origin with the exact HTTPS origin that serves the frontend.
If the frontend and API are on different subdomains, include the frontend origin only.
Do not use `*`.

Create the database and tables deliberately before deployment. The application uses
`database.init_db()` for local development; production schema initialization is
disabled by default so the app does not attempt to create databases at startup.
If you need a one-time schema setup, run it in a controlled deployment/migration
process with a database account that has the required DDL permissions, then use a
runtime database account with only the permissions it needs.

Start the production WSGI app with:

```bash
gunicorn --workers 2 --bind 0.0.0.0:${PORT:-8000} wsgi:app
```

Configure the hosting platform's HTTPS termination, automatic certificate renewal,
health checks, backups and log collection. Do not expose MySQL port 3306 publicly.
Allow database connections only from the application host/network.

### MySQL permissions

Use a dedicated application user, not `root`. Grant it access only to the
`agrismart_db` database. For normal runtime operations, prefer SELECT, INSERT,
UPDATE and DELETE. Apply schema changes using a separate migration/admin account.

## 3. Important remaining work before real public launch

This build improves core protections, but the following must still be completed and
tested before onboarding real farmers and buyers:

1. **Payment integration:** no payment gateway or escrow workflow is included here.
   Do not claim that payments are protected or handled by AgriSmart.
2. **Identity and trust:** add phone/email verification, account recovery and a
   moderation/reporting process. Do not label accounts as verified without a real
   verification process.
3. **Privacy and Kenyan compliance:** prepare a privacy notice, terms of use, data
   retention rules and an incident response process. Review applicable Kenya Data
   Protection Act obligations and obtain qualified legal/compliance advice.
4. **Messaging and XSS audit:** review every HTML template and dynamic `innerHTML`
   assignment; safely escape all user-controlled values. `sessionStorage` reduces
   persistence but does not prevent JavaScript-based token theft if an XSS bug exists.
5. **Order integrity:** add database transactions/row locking for inventory deduction
   so two simultaneous buyers cannot reserve the same stock.
6. **Rate-limit storage:** use Redis or another shared store in production. The
   in-memory default is only suitable for local testing and does not coordinate
   multiple application workers.
7. **Automated tests:** add unit and integration tests for role permissions, record
   ownership, token expiry, password migration, upload validation and concurrent orders.
8. **Operations:** enable monitoring, backups with restore tests, error logging,
   vulnerability updates and an incident response contact.

## 4. Security smoke-test checklist

- Register a new farmer using a 10+ character password.
- Register a buyer and confirm the two roles cannot create each other's records.
- Sign in and verify `/api/auth/me` succeeds.
- Sign out, then confirm the previous token is no longer used by the frontend.
- As Farmer A, create a listing. As Farmer B, attempt to edit/delete it: expect HTTP 403.
- As Buyer A, create a tender. As Buyer B, attempt to edit/delete it: expect HTTP 403.
- Confirm a buyer can view a farmer's listing but cannot modify it.
- Confirm a farmer can view a buyer's tender but cannot modify it.
- Confirm users can only read their own notifications and messages.
- Upload a real image under 5 MB; then try a renamed text file and an oversized file.
  The invalid uploads should be rejected.
- Wait 12 hours (or use a short test `TOKEN_MAX_AGE_SECONDS`) and verify expired
  tokens are rejected.
- Test a disallowed `Origin` header and confirm it does not receive permissive CORS
  headers.
- Verify the app still connects to the intended MySQL database and does not silently
  fall back to SQLite in production.

## Notes

- The API still requires authentication for marketplace API calls. Users can browse
  after registering/signing in; if anonymous browsing is desired, it should be designed
  deliberately with separate public read-only endpoints.
- This code package does not include your database contents, virtual environment,
  private secret or runtime uploads. Keep those in your local environment and back
  them up separately.
