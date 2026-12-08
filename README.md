# AgriSmart — Smart Agricultural Marketplace

AgriSmart is a Flask-powered agricultural marketplace with farmer produce listings,
buyer procurement tenders, buyer/seller matching, commodity price tools, orders,
messaging and reviews.

## Local setup (Windows / VS Code)

1. Install Python 3.11+ and XAMPP.
2. Start MySQL from the XAMPP Control Panel.
3. Copy `.env.example` to `.env` and set your local MySQL credentials.
4. In VS Code Terminal, run:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe app.py
```

5. Open `http://127.0.0.1:5000/index`.
6. Check the API at `http://127.0.0.1:5000/api/system/status`.

Use the Flask server URL above; do not open `static/index.html` directly with Live Server
as the API is served by Flask.

## Security update

See [SECURITY_AND_DEPLOYMENT.md](SECURITY_AND_DEPLOYMENT.md) for the implemented
protections, database migration notes, production environment settings, and pre-launch
test checklist.

**Do not publish the development server or XAMPP directly to the internet.** Public
Kenya-wide access requires a production host, managed MySQL, HTTPS, a domain, backups,
monitoring and a reviewed privacy/security process.

## Important

- Back up the current MySQL database before replacing the old code.
- The old authentication token format is invalidated; all users need to sign in again.
- Existing passwords are upgraded to the new hash format after a successful login.
- New accounts need passwords of at least 10 characters.
- Never upload `.env`, `.auth_secret`, database dumps or real user uploads to GitHub.

## AgriSmart homepage images

The homepage now includes two locally stored AgriSmart visual assets:
- `static/images/agrismart-farmer-hero.png` — farmer-focused hero image on the sign-in / registration landing screen.
- `static/images/agrismart-kenya-banner.png` — AgriSmart promotional banner below the landing content.

The images are served from the Flask static directory, so they do not depend on third-party image hosting. Keep the `static/images/` directory when copying or deploying the project.

## Environment file safety

The distributable project intentionally does not include a real `.env` file. Copy `.env.example` to `.env`, then set a fresh `AGRI_SECRET_KEY` and your own database credentials. Never upload or share `.env`.
