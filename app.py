"""
AgriSmart Marketplace — Complete Flask Backend
==============================================
- Runs on 0.0.0.0:5000 (accessible on WiFi to classmates & lecturers)
- Connects to XAMPP MySQL (agrismart_db) with SQLite auto-fallback
- Full REST API: auth, listings, buyers, orders, matchmaker, pricing
- Auto-starts MySQL if XAMPP is installed
- Works 100% without Antigravity open
"""

import os, re, sys, socket, time, subprocess, uuid, hmac, hashlib, secrets, smtplib, json, base64, urllib.request, urllib.parse, urllib.error
from email.message import EmailMessage
from email.utils import formataddr, parseaddr
from functools import wraps
from datetime import datetime, timedelta
from itsdangerous import URLSafeTimedSerializer, BadSignature, SignatureExpired
try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass
from flask_limiter import Limiter
from flask_limiter.util import get_remote_address
from PIL import Image
from io import BytesIO
from flask import Flask, request, jsonify, send_from_directory, Response
from flask_cors import CORS
from werkzeug.utils import secure_filename
from werkzeug.middleware.proxy_fix import ProxyFix


import database, price_engine, matching_engine, seed_data

# ── Windows UTF-8 fix ──────────────────────────────────────────────────────
if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

# ── App setup ─────────────────────────────────────────────────────────────
BASE_DIR    = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR  = os.path.join(BASE_DIR, "static")
UPLOAD_DIR  = os.path.join(STATIC_DIR, "uploads")
ALLOWED_EXT = {"jpg", "jpeg", "png", "gif", "webp"}
os.makedirs(UPLOAD_DIR, exist_ok=True)

app = Flask(__name__, static_folder=STATIC_DIR)
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)
APP_ENV = os.getenv("APP_ENV", "development").lower()
IS_PRODUCTION = APP_ENV == "production"
app.config["MAX_CONTENT_LENGTH"] = 5 * 1024 * 1024  # 5 MB upload cap

# A stable secret is required for token signing. Production must set it explicitly.
_AUTH_SECRET = os.getenv("AGRI_SECRET_KEY", "").strip()
if not _AUTH_SECRET:
    if IS_PRODUCTION:
        raise RuntimeError("AGRI_SECRET_KEY must be set in production.")
    _secret_file = os.path.join(BASE_DIR, ".auth_secret")
    if os.path.exists(_secret_file):
        with open(_secret_file, "r", encoding="utf-8") as _sf:
            _AUTH_SECRET = _sf.read().strip()
    if not _AUTH_SECRET:
        _AUTH_SECRET = secrets.token_urlsafe(48)
        with open(_secret_file, "w", encoding="utf-8") as _sf:
            _sf.write(_AUTH_SECRET)
        try:
            os.chmod(_secret_file, 0o600)
        except OSError:
            pass

_default_origins = "http://127.0.0.1:5000,http://localhost:5000"
_allowed_origins = [x.strip() for x in os.getenv("CORS_ORIGINS", _default_origins).split(",") if x.strip()]
_render_url = os.getenv("RENDER_EXTERNAL_URL", "").strip().rstrip("/")
if _render_url and _render_url not in _allowed_origins:
    _allowed_origins.append(_render_url)
CORS(app, resources={r"/api/*": {"origins": _allowed_origins}},
     supports_credentials=False, allow_headers=["Content-Type", "Authorization"],
     methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"])

limiter = Limiter(get_remote_address, app=app, default_limits=[],
                  storage_uri=os.getenv("RATELIMIT_STORAGE_URI", "memory://"))



@app.after_request
def add_security_headers(response):
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(self)")
    if IS_PRODUCTION:
        response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    return response

@app.errorhandler(413)
def request_entity_too_large(_err):
    return jsonify({"detail": "Uploaded file is too large (max 5 MB)."}), 413

@app.errorhandler(429)
def rate_limit_exceeded(_err):
    return jsonify({"detail": "Too many requests. Please wait a few minutes and try again."}), 429
# ── Helper: get local WiFi IP ─────────────────────────────────────────────
def get_local_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"

# ── Auto-start XAMPP MySQL if installed and not running ───────────────────
def ensure_mysql_running():
    mysqld = r"C:\xampp\mysql\bin\mysqld.exe"
    if not os.path.exists(mysqld):
        return
    try:
        s = socket.socket()
        s.settimeout(1)
        s.connect(("127.0.0.1", 3306))
        s.close()
        return  # already up
    except Exception:
        pass
    try:
        subprocess.Popen([mysqld, "--standalone"],
                         creationflags=0x00000008,  # DETACHED_PROCESS
                         stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL)
        time.sleep(3)
        print("[DB] XAMPP MySQL started automatically.")
    except Exception as e:
        print(f"[DB] Could not start MySQL: {e}")

if not IS_PRODUCTION and os.getenv("AUTO_START_XAMPP", "true").lower() == "true":
    ensure_mysql_running()

# Local development can initialize schema and demo data. Production database
# schema must be provisioned deliberately; demo accounts/data are never seeded.
if os.getenv("DB_AUTO_INIT", "true" if not IS_PRODUCTION else "false").lower() == "true":
    database.init_db()
if not IS_PRODUCTION and os.getenv("SEED_DEMO_DATA", "true").lower() == "true":
    seed_data.seed_database_if_empty()

# ==========================================================================
#  STATIC FILE ROUTES
# ==========================================================================

@app.route("/")
def root():
    return send_from_directory(STATIC_DIR, "portal.html")

@app.route("/portal")
def portal():
    return send_from_directory(STATIC_DIR, "portal.html")

@app.route("/index")
def index_page():
    return send_from_directory(STATIC_DIR, "index.html")

@app.route("/marketplace")
def marketplace():
    return send_from_directory(STATIC_DIR, "marketplace.html")

@app.route("/livestock")
def livestock_page():
    return send_from_directory(STATIC_DIR, "livestock.html")

@app.route("/prices")
def prices():
    return send_from_directory(STATIC_DIR, "prices.html")

@app.route("/matching")
def matching():
    return send_from_directory(STATIC_DIR, "matching.html")

@app.route("/farmer")
def farmer():
    return send_from_directory(STATIC_DIR, "farmer.html")

@app.route("/buyer")
def buyer():
    return send_from_directory(STATIC_DIR, "buyer.html")

@app.route("/orders")
def orders_page():
    return send_from_directory(STATIC_DIR, "orders.html")

@app.route("/favicon.ico")
def favicon():
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
        '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">'
        '<stop offset="0%" stop-color="#064e3b"/><stop offset="100%" stop-color="#022c22"/>'
        '</linearGradient></defs>'
        '<rect width="64" height="64" rx="16" fill="url(#bg)"/>'
        '<path d="M20 26a15 15 0 0 1 25-4" fill="none" stroke="#fbbf24" stroke-width="4" stroke-linecap="round"/>'
        '<path d="M18 33c7-2 15 3 16 14-9 0-16-6-16-14z" fill="#34d399"/>'
        '<path d="M35 47c1-9 6-16 13-20-1 8-5 15-13 20z" fill="#f59e0b"/>'
        '</svg>'
    )
    return Response(svg, mimetype="image/svg+xml")

@app.route("/static/<path:filename>")
def serve_static(filename):
    return send_from_directory(STATIC_DIR, filename)

# ==========================================================================
#  PHOTO UPLOAD
# ==========================================================================

@app.route("/api/upload", methods=["POST"])
def upload_photo():
    user, err = _check_auth()
    if err:
        return err
    """Accept multipart file upload, save to static/uploads/, return URL."""
    if "file" not in request.files:
        return jsonify({"detail": "No file part in request"}), 400
    f = request.files["file"]
    if not f or f.filename == "":
        return jsonify({"detail": "No file selected"}), 400
    safe_name = secure_filename(f.filename)
    ext = safe_name.rsplit(".", 1)[-1].lower() if "." in safe_name else ""
    if ext not in ALLOWED_EXT:
        return jsonify({"detail": "Only JPG, PNG, WebP and GIF images are allowed."}), 400
    raw = f.stream.read(5 * 1024 * 1024 + 1)
    if len(raw) > 5 * 1024 * 1024:
        return jsonify({"detail": "Image exceeds the 5 MB upload limit."}), 413
    try:
        img = Image.open(BytesIO(raw))
        fmt = (img.format or "").lower()
        if fmt not in {"jpeg", "png", "webp", "gif"}:
            raise ValueError("Unsupported image content")
        img.verify()
        if (ext in {"jpg", "jpeg"} and fmt != "jpeg") or (ext == "png" and fmt != "png") or (ext == "webp" and fmt != "webp") or (ext == "gif" and fmt != "gif"):
            raise ValueError("File extension does not match image content")
    except Exception:
        return jsonify({"detail": "The uploaded file is not a valid image or its extension does not match its content."}), 400
    fname = f"{uuid.uuid4().hex}.{ext}"
    mime_map = {
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "png": "image/png",
        "webp": "image/webp",
        "gif": "image/gif",
    }
    mime_type = mime_map.get(ext, "image/jpeg")
    try:
        database.save_uploaded_image(fname, mime_type, raw)
    except Exception as exc:
        print(f"[UPLOAD] Could not persist image to database: {exc}")
    save_path = os.path.join(UPLOAD_DIR, fname)
    try:
        with open(save_path, "wb") as out:
            out.write(raw)
    except OSError:
        pass
    url = f"/api/uploads/{fname}"
    return jsonify({"url": url, "filename": fname}), 200

@app.route("/api/uploads/<path:filename>")
def serve_uploaded_photo(filename):
    """Serve uploaded photos from DB first (persists on Render), then local disk."""
    safe = secure_filename(os.path.basename(str(filename or "")))
    if not safe:
        return jsonify({"detail": "Image not found"}), 404
    try:
        img_rec = database.get_uploaded_image(safe)
        if img_rec and img_rec.get("image_data"):
            resp = Response(img_rec["image_data"], mimetype=img_rec.get("mime_type") or "image/jpeg")
            resp.headers["Cache-Control"] = "public, max-age=86400"
            return resp
    except Exception as exc:
        print(f"[UPLOAD] DB read error for {safe}: {exc}")
    local_path = os.path.join(UPLOAD_DIR, safe)
    if os.path.isfile(local_path):
        return send_from_directory(UPLOAD_DIR, safe)
    return jsonify({"detail": "Image not found"}), 404

@app.route("/<path:filename>")
def serve_root_static(filename):
    """Serve any file from static dir at root path."""
    filepath = os.path.join(STATIC_DIR, filename)
    if os.path.isfile(filepath):
        return send_from_directory(STATIC_DIR, filename)
    return jsonify({"error": "Not found"}), 404

# ==========================================================================
#  SYSTEM STATUS & NETWORK INFO
# ==========================================================================

@app.route("/api/system/status")
def system_status():
    driver = database.get_active_driver()
    if driver == "mysql":
        db_desc = "Cloud MySQL / TiDB (agrismart_db)" if IS_PRODUCTION else "MySQL (agrismart_db)"
    else:
        db_desc = "Local SQLite (agri_marketplace.db)"
    return jsonify({
        "status": "online",
        "framework": "Flask 3.x",
        "database_driver": driver,
        "database_description": db_desc,
        "timestamp": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "version": "2.0"
    })

@app.route("/api/network-info")
def network_info():
    ip = get_local_ip()
    port = 5000
    return jsonify({
        "local_url":    f"http://127.0.0.1:{port}",
        "network_url":  f"http://{ip}:{port}",
        "network_ip":   ip,
        "port":         port,
        "share_link":   f"http://{ip}:{port}/portal"
    })

# ==========================================================================
#  AUTHENTICATION & SIGNED SESSION TOKENS
# ==========================================================================

TOKEN_SALT = "agrismart-access-v2"
TOKEN_MAX_AGE = int(os.getenv("TOKEN_MAX_AGE_SECONDS", "43200"))  # 12 hours
_token_serializer = URLSafeTimedSerializer(_AUTH_SECRET, salt=TOKEN_SALT)

def create_auth_token(user):
    return _token_serializer.dumps({
        "id": int(user["id"]),
        "username": str(user["username"]),
        "role": str(user["role"]),
    })

def verify_auth_token(token):
    if not token:
        return None
    try:
        payload = _token_serializer.loads(token, max_age=TOKEN_MAX_AGE)
    except (BadSignature, SignatureExpired, TypeError):
        return None
    user = database.get_user_by_id(payload.get("id"))
    if not user:
        return None
    if (user.get("username") != payload.get("username")
            or user.get("role") != payload.get("role")):
        return None
    return user

def _extract_token():
    auth_hdr = request.headers.get("Authorization", "").strip()
    if auth_hdr.lower().startswith("bearer "):
        return auth_hdr[7:].strip()
    return request.headers.get("X-Auth-Token", "").strip()

def _check_auth():
    user = verify_auth_token(_extract_token())
    if not user:
        return None, (jsonify({"detail": "Authentication required. Please sign in or register an account."}), 401)
    return user, None

def require_auth(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        user, err = _check_auth()
        if err:
            return err
        request.current_user = user
        return fn(*args, **kwargs)
    return wrapper

def validate_email_input(raw, required=True):
    s = str(raw or "").strip().lower()
    if not s:
        return "A Gmail address is required." if required else None
    if len(s) > 100:
        return "Email address must not exceed 100 characters."
    if not re.fullmatch(r"[A-Za-z0-9._%+\-]+@gmail\.com", s, flags=re.IGNORECASE):
        return "Please enter a valid Gmail address ending exactly with @gmail.com."
    return None

def validate_phone_input(raw, required=False, allow_e164=False):
    s = str(raw or "").strip()
    if not s:
        return "Phone number is required." if required else None
    if allow_e164:
        compact = re.sub(r"[\s\-()]", "", s)
        if re.fullmatch(r"(?:\+?254|0)(?:7|1)\d{8}", compact):
            return None
        return "Enter a valid Kenyan mobile number (e.g. 0712345678 or +254712345678)."
    if not re.fullmatch(r"(?:07|01)\d{8}", s):
        return "Enter a valid Kenyan mobile number: exactly 10 digits starting with 07 or 01. Do not use spaces, +254, or letters."
    return None

def _mask_email(email):
    s = str(email or "").strip()
    if "@" not in s:
        return "***"
    local, domain = s.split("@", 1)
    vis = local[:2] if len(local) > 2 else local[:1]
    return f"{vis}***@{domain}"

def _mask_phone(phone):
    s = str(phone or "").strip()
    if len(s) <= 5:
        return "***"
    return f"{s[:5]}***{s[-3:]}"

def _hash_reset_code(user_id, code):
    msg = f"{int(user_id)}:{str(code).strip()}".encode("utf-8")
    return hmac.new(_AUTH_SECRET.encode("utf-8"), msg, hashlib.sha256).hexdigest()

def _send_smtp_email(subject, to_email, text_body):
    """Send email through Brevo HTTPS API when configured; otherwise use SMTP."""
    brevo_api_key = os.getenv("BREVO_API_KEY", "").strip()
    if brevo_api_key:
        # Brevo's HTTPS API works on Render, where outbound SMTP ports are blocked.
        smtp_from = os.getenv("BREVO_SENDER_EMAIL", "").strip()
        if not smtp_from:
            configured_from = os.getenv("SMTP_FROM", os.getenv("SMTP_USER", "")).strip()
            _parsed_name, smtp_from = parseaddr(configured_from)
            smtp_from = smtp_from or configured_from

        if not smtp_from or "@" not in smtp_from:
            raise RuntimeError(
                "BREVO_SENDER_EMAIL must be set to the verified sender email address."
            )

        sender_name = (
            os.getenv("BREVO_SENDER_NAME", "").strip()
            or os.getenv("SMTP_FROM_NAME", "AgriSmart").strip()
            or "AgriSmart"
        )
        payload = {
            "sender": {"name": sender_name, "email": smtp_from},
            "to": [{"email": to_email}],
            "subject": subject,
            "textContent": text_body,
        }
        req = urllib.request.Request(
            "https://api.brevo.com/v3/smtp/email",
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "api-key": brevo_api_key,
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as response:
                if response.status not in (200, 201, 202):
                    raise RuntimeError(
                        f"Brevo email API returned HTTP {response.status}."
                    )
        except urllib.error.HTTPError as exc:
            detail = exc.read(1000).decode("utf-8", errors="replace")
            raise RuntimeError(
                f"Brevo email API returned HTTP {exc.code}: {detail}"
            ) from exc
        return True

    # Keep SMTP available for local development or deployments without Brevo.
    smtp_host = os.getenv("SMTP_HOST", "").strip()
    smtp_user = os.getenv("SMTP_USER", "").strip()
    smtp_pass = os.getenv("SMTP_PASSWORD", "").strip()
    smtp_from = os.getenv("SMTP_FROM", smtp_user or "no-reply@agrismart.local").strip()
    smtp_port = int(os.getenv("SMTP_PORT", "587") or 587)
    if not (smtp_host and smtp_user and smtp_pass):
        return False

    msg = EmailMessage()
    msg["Subject"] = subject
    parsed_name, parsed_addr = parseaddr(smtp_from)
    sender_name = os.getenv("SMTP_FROM_NAME", parsed_name or "AgriSmart").strip()
    msg["From"] = formataddr((sender_name, parsed_addr or smtp_from))
    msg["To"] = to_email
    msg.set_content(text_body)

    try:
        if smtp_port == 465:
            with smtplib.SMTP_SSL(smtp_host, smtp_port, timeout=10) as server:
                server.login(smtp_user, smtp_pass)
                server.send_message(msg)
        else:
            with smtplib.SMTP(smtp_host, smtp_port, timeout=10) as server:
                server.starttls()
                server.login(smtp_user, smtp_pass)
                server.send_message(msg)
        return True
    except Exception as first_err:
        if smtp_port != 465:
            try:
                with smtplib.SMTP_SSL(smtp_host, 465, timeout=10) as server:
                    server.login(smtp_user, smtp_pass)
                    server.send_message(msg)
                return True
            except Exception:
                pass
        raise first_err

def _send_sms_message(to_phone, text_body, code=""):
    """Send SMS via configured HTTPS gateway (Africa's Talking, Twilio, Brevo SMS, or webhook)."""
    norm_phone = database.normalize_phone(to_phone)
    if not norm_phone:
        return False

    # 1. Generic JSON SMS webhook (custom gateway / relay)
    sms_webhook = os.getenv("SMS_WEBHOOK_URL", "").strip()
    sms_token = os.getenv("SMS_WEBHOOK_TOKEN", "").strip()
    if sms_webhook:
        headers = {"Content-Type": "application/json"}
        if sms_token:
            headers["Authorization"] = f"Bearer {sms_token}"
        payload = json.dumps({"to": norm_phone, "message": text_body, "code": code}).encode("utf-8")
        req = urllib.request.Request(sms_webhook, data=payload, headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=15) as resp:
            if resp.status >= 400:
                raise RuntimeError(f"SMS webhook returned HTTP {resp.status}.")
        return True

    # 2. Africa's Talking REST API (ideal for Kenyan +254 mobile numbers)
    at_api_key = os.getenv("AT_API_KEY", "").strip()
    at_username = os.getenv("AT_USERNAME", "").strip()
    at_sender = os.getenv("AT_SENDER_ID", "").strip()
    if at_api_key and at_username:
        endpoint = (
            "https://api.sandbox.africastalking.com/version1/messaging"
            if at_username.lower() == "sandbox"
            else "https://api.africastalking.com/version1/messaging"
        )
        form = {"username": at_username, "to": norm_phone, "message": text_body}
        if at_sender:
            form["from"] = at_sender
        data = urllib.parse.urlencode(form).encode("utf-8")
        req = urllib.request.Request(
            endpoint,
            data=data,
            headers={
                "apiKey": at_api_key,
                "Accept": "application/json",
                "Content-Type": "application/x-www-form-urlencoded",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                if resp.status >= 400:
                    raise RuntimeError(f"Africa's Talking SMS returned HTTP {resp.status}.")
        except urllib.error.HTTPError as exc:
            detail = exc.read(500).decode("utf-8", errors="replace")
            raise RuntimeError(f"Africa's Talking SMS error HTTP {exc.code}: {detail}") from exc
        return True

    # 3. Twilio REST API
    tw_sid = os.getenv("TWILIO_ACCOUNT_SID", "").strip()
    tw_token = os.getenv("TWILIO_AUTH_TOKEN", "").strip()
    tw_from = os.getenv("TWILIO_FROM_NUMBER", "").strip()
    if tw_sid and tw_token and tw_from:
        auth_b64 = base64.b64encode(f"{tw_sid}:{tw_token}".encode("utf-8")).decode("ascii")
        data = urllib.parse.urlencode({"To": norm_phone, "From": tw_from, "Body": text_body}).encode("utf-8")
        req = urllib.request.Request(
            f"https://api.twilio.com/2010-04-01/Accounts/{urllib.parse.quote(tw_sid)}/Messages.json",
            data=data,
            headers={
                "Authorization": f"Basic {auth_b64}",
                "Content-Type": "application/x-www-form-urlencoded",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                if resp.status >= 400:
                    raise RuntimeError(f"Twilio SMS returned HTTP {resp.status}.")
        except urllib.error.HTTPError as exc:
            detail = exc.read(500).decode("utf-8", errors="replace")
            raise RuntimeError(f"Twilio SMS error HTTP {exc.code}: {detail}") from exc
        return True

    # 4. Brevo Transactional SMS API (only when explicitly enabled with SMS sender/flag)
    brevo_api_key = os.getenv("BREVO_API_KEY", "").strip()
    brevo_sms_sender = os.getenv("BREVO_SMS_SENDER", "").strip()
    brevo_sms_enabled = os.getenv("BREVO_SMS_ENABLED", "false").strip().lower() in ("1", "true", "yes")
    if brevo_api_key and (brevo_sms_sender or brevo_sms_enabled):
        sender_tag = re.sub(r"[^A-Za-z0-9]", "", brevo_sms_sender or "AgriSmart")[:11] or "AgriSmart"
        payload = json.dumps({
            "sender": sender_tag,
            "recipient": norm_phone,
            "content": text_body,
            "type": "transactional",
        }).encode("utf-8")
        req = urllib.request.Request(
            "https://api.brevo.com/v3/transactionalSMS/sms",
            data=payload,
            headers={
                "api-key": brevo_api_key,
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                if resp.status not in (200, 201, 202):
                    raise RuntimeError(f"Brevo SMS API returned HTTP {resp.status}.")
        except urllib.error.HTTPError as exc:
            detail = exc.read(500).decode("utf-8", errors="replace")
            raise RuntimeError(f"Brevo SMS API error HTTP {exc.code}: {detail}") from exc
        return True

    return False


def _deliver_reset_code(user, channel, destination, code):
    """Send 6-digit password reset code via configured email/SMS gateway, or local dev preview."""
    subject = "AgriSmart Password Reset Verification Code"
    text_body = (
        f"Hello {user.get('full_name') or user.get('username')},\n\n"
        f"Your AgriSmart password verification code is: {code}\n"
        f"This code expires in 10 minutes. If you did not request this, ignore this message.\n"
    )
    sms_text = f"AgriSmart code: {code}. Valid for 10 minutes. Do not share."
    smtp_warning = None
    if channel == "email":
        try:
            if _send_smtp_email(subject, destination, text_body):
                return {"delivery_mode": "email"}
        except Exception as exc:
            if IS_PRODUCTION:
                raise
            smtp_warning = f"Email delivery failed ({type(exc).__name__}). Using local verification preview."
            print(f"[AUTH-OTP] {smtp_warning} Details: {exc}")
    elif channel == "phone":
        try:
            if _send_sms_message(destination, sms_text, code=code):
                return {"delivery_mode": "sms"}
        except Exception as exc:
            if IS_PRODUCTION:
                raise
            smtp_warning = f"SMS delivery failed ({type(exc).__name__}). Using local verification preview."
            print(f"[AUTH-OTP] {smtp_warning} Details: {exc}")

    if IS_PRODUCTION:
        raise RuntimeError(f"Password reset {channel} delivery service is not configured.")

    print(f"[AUTH-OTP] Verification code for '{user.get('username')}' via {channel} ({destination}): {code}")
    out = {"delivery_mode": "local_preview", "dev_code": code}
    if smtp_warning:
        out["smtp_warning"] = smtp_warning
    return out


def _deliver_signup_verification_code(user, channel, destination, code):
    """Deliver a signup verification code via Email (Brevo/SMTP) or Phone (SMS), with dev preview fallback."""
    channel = "phone" if channel == "phone" else "email"
    smtp_warning = None
    if channel == "phone":
        sms_text = f"AgriSmart verification code: {code}. Valid for 10 minutes."
        try:
            if _send_sms_message(destination, sms_text, code=code):
                return {"delivery_mode": "sms"}
        except Exception as exc:
            if IS_PRODUCTION:
                raise
            smtp_warning = (
                "SMS gateway is not configured or could not deliver to your phone. "
                "Use the 6-digit code shown below or switch to Email verification."
            )
            print(f"[AUTH-VERIFY] SMS failed ({exc}); falling back to local preview for {destination}: {code}")
        if IS_PRODUCTION:
            raise RuntimeError(
                "SMS verification is not configured on the server yet (set AT_API_KEY/AT_USERNAME, TWILIO_*, BREVO_SMS_SENDER, or SMS_WEBHOOK_URL). Please choose Email verification instead."
            )
    else:
        subject = "Verify your AgriSmart account"
        body = (
            f"Hello {user.get('full_name') or user.get('username')},\n\n"
            f"Your AgriSmart verification code is: {code}\n"
            "This code expires in 10 minutes and can be used once.\n"
            "If you did not create this account, you can ignore this email.\n"
        )
        try:
            if _send_smtp_email(subject, destination, body):
                return {"delivery_mode": "email"}
        except Exception as exc:
            if IS_PRODUCTION:
                raise
            smtp_warning = (
                "Email server could not send to your inbox (check SMTP_PASSWORD in .env or BREVO_API_KEY). "
                "Use the 6-digit code shown below to verify your account."
            )
            print(f"[AUTH-VERIFY] SMTP failed ({exc}); falling back to local preview for {destination}: {code}")
        if IS_PRODUCTION:
            raise RuntimeError("Email verification service is not configured.")

    print(f"[AUTH-VERIFY] Code for '{user.get('username')}' via {channel} ({destination}): {code}")
    out = {"delivery_mode": "local_preview", "dev_code": code}
    if smtp_warning:
        out["smtp_warning"] = smtp_warning
    return out


def _issue_signup_verification_code(user, channel="email", enforce_limits=False):
    channel = "phone" if str(channel or "").strip().lower() == "phone" else "email"
    if channel == "phone":
        destination = str(user.get("phone") or "").strip()
        if not destination:
            return None, (jsonify({"detail": "This account has no phone number to verify."}), 400)
    else:
        destination = str(user.get("email") or "").strip().lower()
        if not destination:
            return None, (jsonify({"detail": "This account has no email address to verify."}), 400)

    db_channel = "verify_phone" if channel == "phone" else "verify_email"
    if enforce_limits:
        status = database.email_verification_resend_status(user["id"])
        if int(status.get("total") or 0) >= 6:
            return None, (jsonify({"detail": "You have reached the verification-code limit. Try again after one hour."}), 429)
        latest = status.get("latest")
        latest_channel = status.get("latest_channel")
        if latest and latest_channel == db_channel:
            try:
                last_sent = datetime.strptime(str(latest), "%Y-%m-%d %H:%M:%S")
                if datetime.now() - last_sent < timedelta(seconds=30):
                    return None, (jsonify({"detail": "Please wait at least 30 seconds before requesting another code on this channel."}), 429)
            except ValueError:
                pass

    code = f"{secrets.randbelow(900000) + 100000}"
    expires_at = (datetime.now() + timedelta(minutes=10)).strftime("%Y-%m-%d %H:%M:%S")
    code_hash = _hash_reset_code(user["id"], code)
    code_id = database.create_signup_verification_code(user["id"], destination, code_hash, expires_at, channel=db_channel)
    try:
        delivery = _deliver_signup_verification_code(user, channel, destination, code)
    except Exception as exc:
        database.delete_email_verification_code(code_id)
        print(f"[AUTH-VERIFY] {channel} delivery failed: {exc}")
        detail = str(exc) if "SMS verification is not configured" in str(exc) else (
            f"Could not send the verification code via {channel}. Check your settings or try the other verification option."
        )
        return None, (jsonify({"detail": detail}), 503)

    email_val = str(user.get("email") or "").strip().lower()
    phone_val = str(user.get("phone") or "").strip()
    masked_dest = _mask_phone(destination) if channel == "phone" else _mask_email(destination)
    channel_label = "phone number (SMS)" if channel == "phone" else "Gmail address"
    result = {
        "ok": True,
        "verification_required": True,
        "channel": channel,
        "destination_masked": masked_dest,
        "email_masked": _mask_email(email_val) if email_val else "",
        "phone_masked": _mask_phone(phone_val) if phone_val else "",
        "expires_in_minutes": 10,
        "delivery_mode": delivery.get("delivery_mode", "sms" if channel == "phone" else "email"),
        "message": f"A 6-digit verification code was sent to your {channel_label} ({masked_dest})."
    }
    if not IS_PRODUCTION and delivery.get("dev_code"):
        result["dev_code"] = delivery["dev_code"]
    if not IS_PRODUCTION and delivery.get("smtp_warning"):
        result["smtp_warning"] = delivery["smtp_warning"]
    return result, None


def _issue_email_verification_code(user, enforce_limits=False):
    return _issue_signup_verification_code(user, channel="email", enforce_limits=enforce_limits)


def _resolve_signup_user_from_payload(data):
    identifier = str(data.get("identifier", "")).strip()
    email = str(data.get("email", "")).strip().lower()
    phone = str(data.get("phone", "")).strip()

    if email:
        err = validate_email_input(email, required=True)
        if err:
            return None, err
        return database.get_user_by_email(email), None
    if phone:
        return database.get_user_by_phone(phone), None
    if identifier:
        if "@" in identifier:
            err = validate_email_input(identifier, required=True)
            if err:
                return None, err
            return database.get_user_by_email(identifier.lower()), None
        return database.get_user_by_phone(identifier) or database.get_user_by_username(identifier), None
    return None, "Provide your registered email address or phone number."


@app.route("/api/auth/verify-email", methods=["POST"])
@app.route("/api/auth/verify-account", methods=["POST"])
@limiter.limit("10 per 15 minutes")
def auth_verify_email():
    data = request.get_json(force=True, silent=True) or {}
    code = re.sub(r"\D", "", str(data.get("code", "")).strip())
    channel = str(data.get("channel", "")).strip().lower() or None
    user, err_msg = _resolve_signup_user_from_payload(data)
    if err_msg:
        return jsonify({"detail": err_msg}), 400
    if not re.fullmatch(r"\d{6}", code):
        return jsonify({"detail": "Enter the 6-digit verification code sent to your email or phone."}), 400

    if not user:
        return jsonify({"detail": "Invalid account details or verification code."}), 400
    if int(user.get("email_verified", 1) or 0) == 1:
        return jsonify({"detail": "This account is already verified. Please sign in normally."}), 400

    rec = database.get_latest_active_signup_code(user["id"], channel=channel)
    if not rec and channel:
        rec = database.get_latest_active_signup_code(user["id"])
    if not rec:
        return jsonify({"detail": "No active code found. Please request a new verification code."}), 400
    try:
        expires_dt = datetime.strptime(rec["expires_at"], "%Y-%m-%d %H:%M:%S")
    except (ValueError, TypeError):
        expires_dt = datetime.min
    if datetime.now() > expires_dt:
        database.mark_reset_code_used(rec["id"])
        return jsonify({"detail": "This code has expired. Please request a new one."}), 400
    attempts = int(rec.get("attempts") or 0)
    if attempts >= 5:
        database.mark_reset_code_used(rec["id"])
        return jsonify({"detail": "Too many incorrect attempts. Request a new code."}), 400

    expected_hash = _hash_reset_code(user["id"], code)
    if not hmac.compare_digest(str(rec["code_hash"]), expected_hash):
        database.increment_reset_code_attempts(rec["id"])
        remaining = max(0, 4 - attempts)
        if remaining == 0:
            database.mark_reset_code_used(rec["id"])
            return jsonify({"detail": "Code invalidated after too many incorrect attempts. Request a new one."}), 400
        return jsonify({"detail": f"Incorrect code. {remaining} attempt(s) remaining."}), 400

    database.mark_reset_code_used(rec["id"])
    verified_user = database.set_user_email_verified(user["id"], True)
    resp = dict(verified_user)
    resp.pop("password_hash", None)
    resp["token"] = create_auth_token(verified_user)
    return jsonify(resp), 200


@app.route("/api/auth/resend-verification", methods=["POST"])
@limiter.limit("6 per hour")
def auth_resend_email_verification():
    data = request.get_json(force=True, silent=True) or {}
    channel = str(data.get("channel", "")).strip().lower()
    if channel not in ("email", "phone"):
        channel = "phone" if (not data.get("email") and data.get("phone")) else "email"
    user, err_msg = _resolve_signup_user_from_payload(data)
    if err_msg:
        return jsonify({"detail": err_msg}), 400
    if not user:
        return jsonify({"ok": True, "message": "If the account exists and needs verification, a code will be sent."}), 200
    if int(user.get("email_verified", 1) or 0) == 1:
        return jsonify({"ok": True, "already_verified": True, "message": "This account is already verified."}), 200
    payload, err = _issue_signup_verification_code(user, channel=channel, enforce_limits=True)
    if err:
        return err
    return jsonify(payload), 200


@app.route("/api/auth/register", methods=["POST"])
@limiter.limit("20 per hour" if not IS_PRODUCTION else "5 per hour")
def auth_register():
    data = request.get_json(force=True, silent=True) or {}
    username    = str(data.get("username",    "")).strip()
    password    = str(data.get("password",    "")).strip()
    full_name   = str(data.get("full_name",   "")).strip()
    role        = str(data.get("role",        "farmer")).strip().lower()
    entity_name = str(data.get("entity_name", "")).strip()
    location    = str(data.get("location_name","")).strip()
    phone_raw   = str(data.get("phone",       "")).strip()
    email_raw   = str(data.get("email",       "")).strip().lower()
    verification_channel = str(data.get("verification_channel") or data.get("channel") or "email").strip().lower()
    if verification_channel not in ("email", "phone"):
        verification_channel = "email"

    if not username or not password or not full_name:
        return jsonify({"detail": "username, password, and full_name are required."}), 400
    if len(password) < 10:
        return jsonify({"detail": "Password must be at least 10 characters."}), 400
    if len(password) > 128:
        return jsonify({"detail": "Password must not exceed 128 characters."}), 400
    email_err = validate_email_input(email_raw, required=True)
    if email_err:
        return jsonify({"detail": email_err}), 400
    phone_err = validate_phone_input(phone_raw, required=True)
    if phone_err:
        return jsonify({"detail": phone_err}), 400
    if role not in ("farmer", "buyer"):
        role = "farmer"

    norm_phone = database.normalize_phone(phone_raw)
    existing_user = database.get_user_by_username(username)
    if existing_user:
        if int(existing_user.get("email_verified", 1) or 0) == 0:
            database.delete_unverified_user(existing_user["id"])
        else:
            return jsonify({"detail": f"Username '{username}' already taken."}), 400

    existing_email = database.get_user_by_email(email_raw)
    if existing_email:
        if int(existing_email.get("email_verified", 1) or 0) == 0:
            database.delete_unverified_user(existing_email["id"])
        else:
            return jsonify({"detail": "An account with this email address already exists. Sign in or use Reset / Change if you forgot your password."}), 400

    existing_phone = database.get_user_by_phone(norm_phone)
    if existing_phone:
        if int(existing_phone.get("email_verified", 1) or 0) == 0:
            database.delete_unverified_user(existing_phone["id"])
        else:
            return jsonify({"detail": "An account with this phone number already exists."}), 400

    user = database.create_user(
        username=username, password=password, full_name=full_name,
        role=role, entity_name=entity_name, location_name=location,
        phone=norm_phone,
        email=email_raw
    )
    payload, err = _issue_signup_verification_code(user, channel=verification_channel, enforce_limits=False)
    if err:
        database.delete_unverified_user(user["id"])
        return err
    return jsonify(payload), 202

@app.route("/api/auth/login", methods=["POST"])
@limiter.limit("10 per 15 minutes")
def auth_login():
    data     = request.get_json(force=True, silent=True) or {}
    username = str(data.get("username", "")).strip()
    password = str(data.get("password", "")).strip()

    if not username:
        return jsonify({"detail": "Username is required."}), 400
    if not password:
        return jsonify({"detail": "Password is required."}), 400

    user = database.get_user_by_username(username)
    if not user:
        return jsonify({"detail": "Invalid username or password."}), 401
    if not database.verify_password(password, user["password_hash"]):
        return jsonify({"detail": "Invalid username or password."}), 401
    if int(user.get("email_verified", 1) or 0) != 1:
        return jsonify({
            "detail": "Please verify your account via Email or Phone before signing in.",
            "verification_required": True,
            "email": user.get("email", ""),
            "phone": user.get("phone", "")
        }), 403

    # Upgrade legacy unsalted SHA-256 hashes after a successful login.
    if not str(user.get("password_hash", "")).startswith(("pbkdf2:", "scrypt:")):
        database.update_user_password_hash(user["id"], database.hash_password(password))
        user["password_hash"] = database.hash_password(password)

    resp = dict(user)
    resp.pop("password_hash", None)
    resp["token"] = create_auth_token(user)
    return jsonify(resp), 200

@app.route("/api/auth/me", methods=["GET"])
@require_auth
def auth_me():
    resp = dict(request.current_user)
    resp.pop("password_hash", None)
    resp["token"] = _extract_token()
    return jsonify(resp), 200

@app.route("/api/auth/me/contact", methods=["PUT"])
@require_auth
def auth_update_contact():
    data = request.get_json(force=True, silent=True) or {}
    email_raw = str(data.get("email", "")).strip().lower()
    phone_raw = str(data.get("phone", "")).strip()

    email_err = validate_email_input(email_raw, required=True)
    if email_err:
        return jsonify({"detail": email_err}), 400
    phone_err = validate_phone_input(phone_raw, required=True)
    if phone_err:
        return jsonify({"detail": phone_err}), 400

    norm_phone = database.normalize_phone(phone_raw)
    uid = int(request.current_user["id"])
    existing_email = database.get_user_by_email(email_raw)
    if existing_email and int(existing_email["id"]) != uid:
        return jsonify({"detail": "That email address is already linked to another account."}), 400
    existing_phone = database.get_user_by_phone(norm_phone)
    if existing_phone and int(existing_phone["id"]) != uid:
        return jsonify({"detail": "That phone number is already linked to another account."}), 400

    updated = database.update_user_contact(uid, email=email_raw, phone=norm_phone)
    resp = dict(updated)
    resp.pop("password_hash", None)
    resp["token"] = _extract_token()
    return jsonify(resp), 200

def _issue_reset_code_for_user(user, channel):
    if channel not in ("email", "phone"):
        channel = "email"
    dest = str(user.get("email", "") if channel == "email" else user.get("phone", "")).strip()
    if not dest:
        other = "phone" if channel == "email" else "email"
        other_dest = str(user.get("phone", "") if other == "phone" else user.get("email", "")).strip()
        if other_dest:
            return None, (jsonify({
                "detail": f"No {channel} is registered on this account. Please select '{other}' instead."
            }), 400)
        return None, (jsonify({
            "detail": "No verified email or phone number is registered on this account."
        }), 400)

    code = f"{secrets.randbelow(900000) + 100000}"
    expires_at = (datetime.now() + timedelta(minutes=10)).strftime("%Y-%m-%d %H:%M:%S")
    code_hash = _hash_reset_code(user["id"], code)
    database.create_password_reset_code(user["id"], channel, dest, code_hash, expires_at)

    try:
        delivery = _deliver_reset_code(user, channel, dest, code)
    except Exception as exc:
        print(f"[AUTH-OTP] Delivery failed: {exc}")
        return None, (jsonify({"detail": "Could not send verification code right now. Please try again shortly."}), 503)

    masked = _mask_email(dest) if channel == "email" else _mask_phone(dest)
    res = {
        "ok": True,
        "channel": channel,
        "destination_masked": masked,
        "expires_in_minutes": 10,
        "delivery_mode": delivery.get("delivery_mode", "email"),
        "message": f"Verification code sent to your registered {channel} ({masked})."
    }
    if not IS_PRODUCTION and delivery.get("dev_code"):
        res["dev_code"] = delivery["dev_code"]
    if not IS_PRODUCTION and delivery.get("smtp_warning"):
        res["smtp_warning"] = delivery["smtp_warning"]
    return res, None

@app.route("/api/auth/forgot-password", methods=["POST"])
@limiter.limit("6 per 15 minutes")
def auth_forgot_password():
    data = request.get_json(force=True, silent=True) or {}
    identifier = str(data.get("identifier", "")).strip()
    channel = str(data.get("channel", "")).strip().lower()
    if not identifier:
        return jsonify({"detail": "Enter your registered email address, phone number, or username."}), 400

    if channel not in ("email", "phone"):
        channel = "email" if "@" in identifier else "phone"

    user = database.get_user_by_recovery_identifier(identifier)
    if not user:
        if IS_PRODUCTION:
            return jsonify({
                "ok": True,
                "channel": channel,
                "destination_masked": "***",
                "expires_in_minutes": 10,
                "message": "If an account matches those details, a 6-digit verification code has been sent."
            }), 200
        return jsonify({"detail": "No account found matching that email, phone number, or username."}), 404

    payload, err = _issue_reset_code_for_user(user, channel)
    if err:
        return err
    return jsonify(payload), 200

@app.route("/api/auth/change-password/request-code", methods=["POST"])
@require_auth
@limiter.limit("6 per 15 minutes")
def auth_request_change_code():
    data = request.get_json(force=True, silent=True) or {}
    channel = str(data.get("channel", "email")).strip().lower()
    user = database.get_user_by_id(int(request.current_user["id"]))
    if not user:
        return jsonify({"detail": "User account not found."}), 404
    payload, err = _issue_reset_code_for_user(user, channel)
    if err:
        return err
    return jsonify(payload), 200

@app.route("/api/auth/reset-password", methods=["POST"])
@limiter.limit("10 per 15 minutes")
def auth_reset_password():
    data = request.get_json(force=True, silent=True) or {}
    identifier = str(data.get("identifier", "")).strip()
    channel = str(data.get("channel", "")).strip().lower() or None
    code = re.sub(r"\D", "", str(data.get("code", "")).strip())
    new_password = str(data.get("new_password", "")).strip()

    # Allow logged-in users to omit identifier
    auth_user = verify_auth_token(_extract_token())
    user = database.get_user_by_recovery_identifier(identifier) if identifier else auth_user

    if not code or len(code) != 6:
        return jsonify({"detail": "Please enter the 6-digit verification code."}), 400
    if len(new_password) < 10:
        return jsonify({"detail": "New password must be at least 10 characters."}), 400
    if len(new_password) > 128:
        return jsonify({"detail": "New password must not exceed 128 characters."}), 400
    if not user:
        return jsonify({"detail": "Invalid verification code or account details."}), 400

    rec = database.get_latest_active_reset_code(user["id"], channel=channel)
    if not rec:
        return jsonify({"detail": "No active verification code found. Please request a new code."}), 400

    try:
        expires_dt = datetime.strptime(rec["expires_at"], "%Y-%m-%d %H:%M:%S")
    except ValueError:
        expires_dt = datetime.min
    if datetime.now() > expires_dt:
        database.mark_reset_code_used(rec["id"])
        return jsonify({"detail": "Verification code has expired. Please request a new code."}), 400

    attempts = int(rec.get("attempts") or 0)
    if attempts >= 5:
        database.mark_reset_code_used(rec["id"])
        return jsonify({"detail": "Too many incorrect attempts. Please request a new verification code."}), 400

    expected_hash = _hash_reset_code(user["id"], code)
    if not hmac.compare_digest(str(rec["code_hash"]), expected_hash):
        database.increment_reset_code_attempts(rec["id"])
        remaining = max(0, 4 - attempts)
        if remaining == 0:
            database.mark_reset_code_used(rec["id"])
            return jsonify({"detail": "Verification code invalidated after too many wrong attempts. Request a new code."}), 400
        return jsonify({"detail": f"Incorrect verification code ({remaining} attempt(s) remaining)."}), 400

    database.update_user_password_hash(user["id"], database.hash_password(new_password))
    database.mark_reset_code_used(rec["id"])
    return jsonify({
        "ok": True,
        "message": "Your password has been updated successfully. You can now sign in with your new password."
    }), 200

# ==========================================================================
#  COMMODITY CATEGORIES
# ==========================================================================

COMMODITY_CATALOG = [
    {"id":1, "crop_name":"Wheat",          "name":"Wheat",          "category":"Grains",      "unit":"kg","avg_price":0.32,"base_price":0.32},
    {"id":2, "crop_name":"Basmati Rice",   "name":"Basmati Rice",   "category":"Grains",      "unit":"kg","avg_price":0.95,"base_price":0.95},
    {"id":3, "crop_name":"Yellow Corn",    "name":"Yellow Corn",    "category":"Grains",      "unit":"kg","avg_price":0.24,"base_price":0.24},
    {"id":4, "crop_name":"Organic Soybean","name":"Organic Soybean","category":"Oilseeds",    "unit":"kg","avg_price":0.72,"base_price":0.72},
    {"id":5, "crop_name":"Fresh Tomato",   "name":"Fresh Tomato",   "category":"Vegetables",  "unit":"kg","avg_price":0.42,"base_price":0.42},
    {"id":6, "crop_name":"Red Onion",      "name":"Red Onion",      "category":"Vegetables",  "unit":"kg","avg_price":0.38,"base_price":0.38},
    {"id":7, "crop_name":"Russet Potato",  "name":"Russet Potato",  "category":"Vegetables",  "unit":"kg","avg_price":0.28,"base_price":0.28},
    {"id":8, "crop_name":"Alphonso Mango", "name":"Alphonso Mango", "category":"Fruits",      "unit":"kg","avg_price":2.85,"base_price":2.85},
    {"id":9, "crop_name":"Arabica Coffee", "name":"Arabica Coffee", "category":"Commercial",  "unit":"kg","avg_price":4.35,"base_price":4.35},
    {"id":10,"crop_name":"Cotton",         "name":"Cotton",         "category":"Commercial",  "unit":"kg","avg_price":1.18,"base_price":1.18},
    {"id":11,"crop_name":"Sugarcane",      "name":"Sugarcane",      "category":"Commercial",  "unit":"kg","avg_price":0.08,"base_price":0.08},
    {"id":12,"crop_name":"Cassava",        "name":"Cassava",        "category":"Roots",       "unit":"kg","avg_price":0.15,"base_price":0.15},
    {"id":13,"crop_name":"Groundnuts",     "name":"Groundnuts",     "category":"Oilseeds",    "unit":"kg","avg_price":0.65,"base_price":0.65},
    {"id":14,"crop_name":"Maize",          "name":"Maize",          "category":"Grains",      "unit":"kg","avg_price":0.22,"base_price":0.22},
    {"id":15,"crop_name":"Avocado",        "name":"Avocado",        "category":"Fruits",      "unit":"kg","avg_price":1.80,"base_price":1.80},
]

CROP_CATEGORY_MAP = {c["crop_name"].lower(): c["category"] for c in COMMODITY_CATALOG}

_DEFAULT_USER_CACHE = {}

def _default_user_id(username, fallback):
    if username in _DEFAULT_USER_CACHE:
        return _DEFAULT_USER_CACHE[username]
    u = database.get_user_by_username(username)
    uid = u["id"] if u else fallback
    _DEFAULT_USER_CACHE[username] = uid
    return uid

def _enrich_listing(item):
    if not item:
        return item
    if not item.get("user_id"):
        item["chat_user_id"] = _default_user_id("farmer", 1)
    else:
        item["chat_user_id"] = item["user_id"]
    return item

def _enrich_livestock(item):
    if not item:
        return item
    if not item.get("user_id"):
        item["chat_user_id"] = _default_user_id("farmer", 1)
    else:
        item["chat_user_id"] = item["user_id"]
    if not item.get("unit_label"):
        species_lower = str(item.get("species", "")).strip().lower()
        item["unit_label"] = "birds" if species_lower in ("poultry", "chickens", "ducks", "turkeys", "geese", "quails") else "head"
    return item

def _enrich_order(order):
    if not order:
        return order
    if not order.get("farmer_user_id"):
        order["farmer_user_id"] = _default_user_id("farmer", 1)
    if not order.get("buyer_user_id"):
        order["buyer_user_id"] = _default_user_id("buyer", 2)
    return order

def _public_buyer(buyer, viewer_id=None):
    """Hide a buyer's direct contact details and precise coordinates from other users."""
    if not buyer:
        return buyer
    result = dict(buyer)
    is_owner = (
        viewer_id is not None
        and str(result.get("user_id")) == str(viewer_id)
    )
    if not is_owner:
        result["phone"] = None
        result["latitude"] = None
        result["longitude"] = None
    return result

def _redact_buyer_data(value, viewer_id=None):
    """Recursively redact buyer contact/GPS fields in matching-engine responses."""
    if isinstance(value, list):
        return [_redact_buyer_data(item, viewer_id) for item in value]
    if isinstance(value, dict):
        result = {key: _redact_buyer_data(item, viewer_id) for key, item in value.items()}
        if isinstance(result.get("buyer"), dict):
            result["buyer"] = _public_buyer(result["buyer"], viewer_id)
        # Some matching-engine versions return the buyer record directly.
        if "target_quantity_kg" in result or "buyer_name" in result:
            result = _public_buyer(result, viewer_id)
        return result
    return value

@app.route("/api/commodities", methods=["GET", "POST"])
@require_auth
def get_commodities():
    if request.method == "POST":
        if request.current_user["role"] not in ("farmer", "admin"):
            return jsonify({"detail": "Only registered farmers can register new products."}), 403
        data = request.get_json(force=True, silent=True) or {}
        crop_name = str(data.get("crop_name", "")).strip()
        category = str(data.get("category", "Grains")).strip() or "Grains"
        try:
            base_price = float(data.get("base_price", 0.50))
        except (TypeError, ValueError):
            base_price = 0.50
        if not crop_name or len(crop_name) < 2:
            return jsonify({"detail": "Valid product name is required."}), 400
        if base_price <= 0:
            base_price = 0.50
        created = database.register_commodity(
            crop_name=crop_name,
            category=category,
            base_price=base_price,
            created_by=request.current_user["id"],
        )
        return jsonify(created), 201

    items = database.get_all_commodities()
    if len(items) < len(COMMODITY_CATALOG):
        try:
            database.ensure_default_commodities()
            items = database.get_all_commodities()
        except Exception:
            pass
    return jsonify(items if items else COMMODITY_CATALOG)

# ==========================================================================
#  LISTINGS (Farmer Produce Posts)
# ==========================================================================

@app.route("/api/listings", methods=["GET", "POST"])
@require_auth
def listings_endpoint():
    if request.method == "POST":
        if request.current_user["role"] not in ("farmer", "admin"):
            return jsonify({"detail": "Only registered farmers can publish produce listings."}), 403
        data = request.get_json(force=True, silent=True) or {}
        crop = str(data.get("crop_name", "")).strip()
        if not crop or crop.lower() == "undefined":
            return jsonify({"detail": "Valid crop_name is required."}), 400
        try:
            qty = float(data.get("quantity_kg", 0))
            price = float(data.get("unit_price", 0))
        except (TypeError, ValueError):
            return jsonify({"detail": "quantity_kg and unit_price must be valid numbers."}), 400
        if qty <= 0 or price <= 0:
            return jsonify({"detail": "quantity_kg and unit_price must be greater than zero."}), 400
        phone_err = validate_phone_input(data.get("phone", ""), required=False, allow_e164=True)
        if phone_err:
            return jsonify({"detail": phone_err}), 400
        if not data.get("category"):
            existing_comm = database.get_commodity_by_name(crop)
            data["category"] = (existing_comm["category"] if existing_comm else CROP_CATEGORY_MAP.get(crop.lower(), "Grains"))
        data["user_id"] = request.current_user["id"]
        data["farmer_name"] = request.current_user.get("full_name") or data.get("farmer_name", "Producer")
        data["phone"] = str(data.get("phone", "")).strip() or request.current_user.get("phone", "")
        # Auto-register newly published product into commodities catalog
        database.register_commodity(
            crop_name=crop,
            category=data["category"],
            base_price=price,
            created_by=request.current_user["id"],
        )
        created = database.create_listing(data)
        return jsonify(_enrich_listing(created)), 201

    # GET with optional filters
    crop     = request.args.get("crop")
    category = request.args.get("category")
    grade    = request.args.get("grade")
    organic  = request.args.get("organic")
    search   = request.args.get("search", "").strip() or None
    limit    = request.args.get("limit", type=int)

    items = database.get_all_listings(crop=crop, category=category,
                                       grade=grade, organic=organic,
                                       search=search)
    if limit:
        items = items[:limit]
    return jsonify([_enrich_listing(x) for x in items])

@app.route("/api/listings/<int:listing_id>", methods=["GET", "PUT", "DELETE"])
@require_auth
def listing_detail(listing_id):
    listing = database.get_listing_by_id(listing_id)
    if not listing:
        return jsonify({"detail": f"Listing #{listing_id} not found."}), 404

    if request.method in ("PUT", "DELETE") and str(listing.get("user_id")) != str(request.current_user["id"]):
        return jsonify({"detail": "You can only manage your own listings."}), 403

    if request.method == "DELETE":
        database.delete_listing(listing_id)
        return jsonify({"detail": "Listing deleted.", "id": listing_id}), 200

    if request.method == "PUT":
        data = request.get_json(force=True, silent=True) or {}
        if not isinstance(data, dict) or not data:
            return jsonify({"detail": "Provide at least one field to update."}), 400

        # Validate editable numeric fields on the server; never rely on browser validation.
        for field in ("quantity_kg", "unit_price"):
            if field in data:
                try:
                    number = float(data[field])
                except (TypeError, ValueError):
                    return jsonify({"detail": f"{field} must be a valid number."}), 400
                if number <= 0:
                    return jsonify({"detail": f"{field} must be greater than zero."}), 400
                data[field] = number

        if "grade" in data:
            grade = str(data["grade"]).strip()
            if grade not in ("Grade A", "Grade B", "Grade C"):
                return jsonify({"detail": "Grade must be Grade A, Grade B, or Grade C."}), 400
            data["grade"] = grade

        if "location_name" in data:
            location = str(data["location_name"]).strip()
            if not location:
                return jsonify({"detail": "Location cannot be empty."}), 400
            data["location_name"] = location

        updated = database.update_listing(listing_id, data)
        return jsonify(_enrich_listing(updated)), 200

    return jsonify(_enrich_listing(listing))

# ==========================================================================
#  LIVESTOCK MARKETPLACE (Cattle, Goats, Sheep, Poultry in KSh)
# ==========================================================================

ALLOWED_LIVESTOCK_SPECIES = {
    "cattle": "Cattle",
    "cow": "Cattle",
    "cows": "Cattle",
    "goats": "Goats",
    "goat": "Goats",
    "sheep": "Sheep",
    "poultry": "Poultry",
    "chicken": "Poultry",
    "chickens": "Poultry",
}
LIVESTOCK_DEFAULT_PHOTOS = {
    "Cattle": "/static/images/livestock-cattle.jpg",
    "Goats": "/static/images/livestock-goats.jpg",
    "Sheep": "/static/images/livestock-sheep.jpg",
    "Poultry": "/static/images/livestock-poultry.jpg",
}

def _normalize_livestock_species(raw):
    cleaned = re.sub(r"\s+", " ", str(raw or "").strip())
    if not cleaned or len(cleaned) < 2 or len(cleaned) > 50 or cleaned.lower() in ("undefined", "__new__"):
        return None
    canonical = ALLOWED_LIVESTOCK_SPECIES.get(cleaned.lower())
    if canonical:
        return canonical
    return " ".join(part.capitalize() for part in cleaned.split(" "))

def _default_livestock_unit(species):
    s = str(species or "").strip().lower()
    if s in ("poultry", "chickens", "ducks", "turkeys", "geese", "quails", "guinea fowl"):
        return "birds"
    if s in ("bees", "beehives", "honeybees"):
        return "hives"
    if s in ("fish", "tilapia", "catfish", "aquaculture"):
        return "fish"
    return "head"

def _safe_photo_url(raw):
    val = str(raw or "").strip()
    if not val:
        return ""
    if val.startswith(("/api/uploads/", "/static/uploads/", "/static/images/")):
        return val
    return ""

def _valid_coords(lat_raw, lng_raw):
    try:
        lat = float(lat_raw)
        lng = float(lng_raw)
    except (TypeError, ValueError):
        return None
    if not (-90 <= lat <= 90 and -180 <= lng <= 180):
        return None
    if lat == 0.0 and lng == 0.0:
        return None
    return lat, lng

@app.route("/api/livestock", methods=["GET", "POST"])
@require_auth
def livestock_endpoint():
    if request.method == "POST":
        if request.current_user["role"] not in ("farmer", "admin"):
            return jsonify({"detail": "Only registered farmers/producers can list livestock for sale."}), 403
        data = request.get_json(force=True, silent=True) or {}
        species = _normalize_livestock_species(data.get("species", ""))
        if not species:
            return jsonify({"detail": "Please enter a valid livestock species or type (at least 2 characters)."}), 400
        breed = str(data.get("breed", "")).strip()
        if not breed or len(breed) < 2:
            return jsonify({"detail": "Animal breed or type is required."}), 400
        location_name = str(data.get("location_name", "")).strip()
        if not location_name:
            return jsonify({"detail": "Seller location is required."}), 400
        try:
            qty = int(float(data.get("quantity_head", 0)))
            price_kes = float(data.get("price_kes", 0))
        except (TypeError, ValueError):
            return jsonify({"detail": "quantity_head and price_kes must be valid numbers."}), 400
        if qty < 1 or price_kes <= 0:
            return jsonify({"detail": "Quantity must be at least 1 and price (KSh) must be greater than zero."}), 400
        try:
            weight_kg = float(data.get("weight_kg", 0) or 0)
        except (TypeError, ValueError):
            return jsonify({"detail": "weight_kg must be a valid number."}), 400
        if weight_kg < 0:
            return jsonify({"detail": "weight_kg cannot be negative."}), 400

        phone_input = str(data.get("phone", "")).strip()
        phone_err = validate_phone_input(phone_input, required=False, allow_e164=True)
        if phone_err:
            return jsonify({"detail": phone_err}), 400

        sex = str(data.get("sex", "Mixed")).strip() or "Mixed"
        if sex not in ("Female", "Male", "Mixed"):
            sex = "Mixed"

        unit_label = str(data.get("unit_label", "")).strip().lower() or _default_livestock_unit(species)
        if len(unit_label) > 25:
            unit_label = unit_label[:25]

        photo_url = _safe_photo_url(data.get("photo_url", "")) or LIVESTOCK_DEFAULT_PHOTOS.get(species, "")
        coords = _valid_coords(data.get("latitude"), data.get("longitude"))

        payload = {
            "seller_name": request.current_user.get("full_name") or str(data.get("seller_name", "Producer")).strip(),
            "farm_name": str(data.get("farm_name", "")).strip() or request.current_user.get("entity_name") or "Livestock Farm",
            "species": species,
            "breed": breed,
            "title": str(data.get("title", "")).strip() or f"{breed} ({species})",
            "age_label": str(data.get("age_label", "")).strip() or "12 months",
            "sex": sex,
            "weight_kg": weight_kg,
            "purpose": str(data.get("purpose", "")).strip() or "Dual Purpose",
            "health_status": str(data.get("health_status", "")).strip() or "Vaccinated & Healthy",
            "vaccination_details": str(data.get("vaccination_details", "")).strip(),
            "quantity_head": qty,
            "price_kes": round(price_kes, 2),
            "unit_label": unit_label,
            "location_name": location_name,
            "latitude": coords[0] if coords else 0.0,
            "longitude": coords[1] if coords else 0.0,
            "description": str(data.get("description", "")).strip(),
            "photo_url": photo_url,
            "phone": phone_input or request.current_user.get("phone", ""),
            "user_id": request.current_user["id"],
        }
        created = database.create_livestock(payload)
        return jsonify(_enrich_livestock(created)), 201

    species = request.args.get("species")
    purpose = request.args.get("purpose")
    search  = request.args.get("search", "").strip() or None
    limit   = request.args.get("limit", type=int)

    items = database.get_all_livestock(species=species, purpose=purpose, search=search)
    if limit:
        items = items[:limit]
    return jsonify([_enrich_livestock(x) for x in items])

@app.route("/api/livestock/<int:livestock_id>", methods=["GET", "PUT", "DELETE"])
@require_auth
def livestock_detail(livestock_id):
    item = database.get_livestock_by_id(livestock_id)
    if not item:
        return jsonify({"detail": f"Livestock listing #{livestock_id} not found."}), 404

    if request.method in ("PUT", "DELETE"):
        is_owner = str(item.get("user_id")) == str(request.current_user["id"])
        if not is_owner and request.current_user["role"] != "admin":
            return jsonify({"detail": "You can only manage your own livestock listings."}), 403

    if request.method == "DELETE":
        database.delete_livestock(livestock_id)
        return jsonify({"detail": "Livestock listing removed.", "id": livestock_id}), 200

    if request.method == "PUT":
        data = request.get_json(force=True, silent=True) or {}
        if not isinstance(data, dict) or not data:
            return jsonify({"detail": "Provide at least one field to update."}), 400

        updates = {}
        if "quantity_head" in data:
            try:
                qty = int(float(data["quantity_head"]))
            except (TypeError, ValueError):
                return jsonify({"detail": "quantity_head must be a valid integer."}), 400
            if qty < 1:
                return jsonify({"detail": "quantity_head must be at least 1."}), 400
            updates["quantity_head"] = qty

        if "price_kes" in data:
            try:
                price_kes = float(data["price_kes"])
            except (TypeError, ValueError):
                return jsonify({"detail": "price_kes must be a valid number."}), 400
            if price_kes <= 0:
                return jsonify({"detail": "price_kes must be greater than zero."}), 400
            updates["price_kes"] = round(price_kes, 2)

        if "weight_kg" in data:
            try:
                wt = float(data["weight_kg"])
            except (TypeError, ValueError):
                return jsonify({"detail": "weight_kg must be a valid number."}), 400
            if wt < 0:
                return jsonify({"detail": "weight_kg cannot be negative."}), 400
            updates["weight_kg"] = wt

        if "species" in data:
            sp = _normalize_livestock_species(data["species"])
            if not sp:
                return jsonify({"detail": "Please enter a valid livestock species."}), 400
            updates["species"] = sp

        if "unit_label" in data:
            ul = str(data["unit_label"]).strip().lower()
            if ul:
                updates["unit_label"] = ul[:25]

        if "location_name" in data:
            loc = str(data["location_name"]).strip()
            if not loc:
                return jsonify({"detail": "Location cannot be empty."}), 400
            updates["location_name"] = loc

        for str_field in ("breed", "title", "age_label", "sex", "purpose", "health_status", "vaccination_details", "description"):
            if str_field in data:
                updates[str_field] = str(data[str_field]).strip()

        if "phone" in data:
            p_err = validate_phone_input(data["phone"], required=False, allow_e164=True)
            if p_err:
                return jsonify({"detail": p_err}), 400
            updates["phone"] = str(data["phone"]).strip()

        if "photo_url" in data:
            safe_p = _safe_photo_url(data["photo_url"])
            if safe_p:
                updates["photo_url"] = safe_p

        updated = database.update_livestock(livestock_id, updates)
        return jsonify(_enrich_livestock(updated)), 200

    return jsonify(_enrich_livestock(item))

@app.route("/api/livestock/<int:livestock_id>/order", methods=["POST"])
@require_auth
def order_livestock(livestock_id):
    lv = database.get_livestock_by_id(livestock_id)
    if not lv:
        return jsonify({"detail": f"Livestock listing #{livestock_id} not found."}), 404
    if request.current_user["role"] != "buyer":
        return jsonify({"detail": "Only buyer accounts can place livestock purchase orders."}), 403
    if str(lv.get("user_id")) == str(request.current_user["id"]):
        return jsonify({"detail": "You cannot place an order against your own livestock listing."}), 403
    if lv.get("status") != "available" or int(lv.get("quantity_head") or 0) <= 0:
        return jsonify({"detail": "This livestock lot is no longer available."}), 400

    data = request.get_json(force=True, silent=True) or {}
    avail_head = int(lv.get("quantity_head") or 0)
    try:
        qty_head = int(float(data.get("quantity_head", 1) or 1))
    except (TypeError, ValueError):
        return jsonify({"detail": "quantity_head must be a whole number."}), 400
    if qty_head < 1:
        return jsonify({"detail": "Please order at least 1 animal/bird."}), 400
    if qty_head > avail_head:
        return jsonify({"detail": f"Requested quantity ({qty_head}) exceeds available stock ({avail_head})."}), 400

    price_kes = float(lv.get("price_kes") or 0)
    if price_kes <= 0:
        return jsonify({"detail": "Invalid livestock unit price."}), 400

    # Calculate Haversine GPS distance when both buyer and seller coordinates are valid
    dist_km = 0.0
    seller_coords = _valid_coords(lv.get("latitude"), lv.get("longitude"))
    buyer_coords = _valid_coords(data.get("buyer_latitude"), data.get("buyer_longitude"))
    if not buyer_coords:
        own_tenders = database.get_buyers_by_user(request.current_user["id"])
        for t in own_tenders:
            buyer_coords = _valid_coords(t.get("latitude"), t.get("longitude"))
            if buyer_coords:
                break
    if seller_coords and buyer_coords:
        dist_km = matching_engine.haversine_distance_km(*seller_coords, *buyer_coords)

    buyer_name = (
        request.current_user.get("entity_name")
        or request.current_user.get("full_name")
        or request.current_user.get("username")
        or "Verified Buyer"
    )
    seller_uid = lv.get("user_id") or _default_user_id("farmer", 1)
    unit_label = lv.get("unit_label") or _default_livestock_unit(lv.get("species"))
    animal_label = f"{lv.get('breed', '')} ({lv.get('species', 'Livestock')})".strip()

    order = database.create_livestock_order(
        livestock_id=lv["id"],
        seller_user_id=seller_uid,
        seller_name=lv.get("seller_name") or lv.get("farm_name") or "Livestock Seller",
        buyer_name=buyer_name,
        animal_label=animal_label,
        quantity_head=qty_head,
        price_kes=price_kes,
        distance_km=dist_km,
        user_id=request.current_user["id"],
        unit_label=unit_label,
    )

    remaining_head = max(0, avail_head - qty_head)
    update_fields = {"quantity_head": remaining_head}
    if remaining_head <= 0:
        update_fields["status"] = "sold"
    database.update_livestock(lv["id"], update_fields)

    order = _enrich_order(order)
    total_kes = qty_head * price_kes
    try:
        if seller_uid:
            database.create_notification(
                int(seller_uid), "order",
                f"Livestock Order #AG-{order['id']} Confirmed",
                f"{animal_label} ({qty_head} {unit_label} @ KSh {price_kes:,.0f} = KSh {total_kes:,.0f}) from {buyer_name}",
                "orders"
            )
        buyer_uid = request.current_user["id"]
        if str(buyer_uid) != str(seller_uid):
            database.create_notification(
                int(buyer_uid), "order",
                f"Livestock Order #AG-{order['id']} Placed",
                f"{animal_label} ({qty_head} {unit_label} @ KSh {price_kes:,.0f} = KSh {total_kes:,.0f})",
                "orders"
            )
    except Exception:
        pass
    return jsonify(order), 201

@app.route("/api/listings/<int:listing_id>/matches")
@require_auth
def listing_matches(listing_id):
    listing = database.get_listing_by_id(listing_id)
    if not listing:
        return jsonify({"detail": "Listing not found"}), 404
    buyers  = database.get_all_buyers(crop=listing.get("crop_name"))
    matches = matching_engine.matching_engine.find_matches_for_listing(listing, buyers)
    return jsonify(_redact_buyer_data(matches, request.current_user["id"]))

# ==========================================================================
#  BUYERS (Procurement Tenders)
# ==========================================================================

@app.route("/api/buyers", methods=["GET", "POST"])
@require_auth
def buyers_endpoint():
    if request.method == "POST":
        if request.current_user["role"] not in ("buyer", "admin"):
            return jsonify({"detail": "Only registered buyers can post procurement tenders."}), 403
        data = request.get_json(force=True, silent=True) or {}
        crop = str(data.get("crop_name", "")).strip()
        if not crop or crop.lower() == "undefined":
            return jsonify({"detail": "Valid crop_name is required."}), 400
        try:
            qty = float(data.get("target_quantity_kg", 0))
            budget = float(data.get("max_budget_per_kg", 0))
        except (TypeError, ValueError):
            return jsonify({"detail": "target_quantity_kg and max_budget_per_kg must be valid numbers."}), 400
        if qty <= 0 or budget <= 0:
            return jsonify({"detail": "target_quantity_kg and max_budget_per_kg must be greater than zero."}), 400
        phone_err = validate_phone_input(data.get("phone", ""), required=False, allow_e164=True)
        if phone_err:
            return jsonify({"detail": phone_err}), 400
        data["user_id"] = request.current_user["id"]
        data["buyer_name"] = request.current_user.get("entity_name") or request.current_user.get("full_name") or data.get("buyer_name", "Buyer")
        data["phone"] = str(data.get("phone", "")).strip() or request.current_user.get("phone", "")
        created = database.create_buyer(data)
        return jsonify(created), 201

    crop  = request.args.get("crop")
    items = database.get_all_buyers(crop=crop)
    viewer_id = request.current_user["id"]
    return jsonify([_public_buyer(item, viewer_id) for item in items])

@app.route("/api/buyers/<int:buyer_id>", methods=["GET", "PUT", "DELETE"])
@require_auth
def buyer_detail(buyer_id):
    buyer = database.get_buyer_by_id(buyer_id)
    if not buyer:
        return jsonify({"detail": f"Buyer #{buyer_id} not found."}), 404

    if request.method in ("PUT", "DELETE") and str(buyer.get("user_id")) != str(request.current_user["id"]):
        return jsonify({"detail": "You can only manage your own buyer tenders."}), 403

    if request.method == "DELETE":
        database.delete_buyer(buyer_id)
        return jsonify({"detail": "Buyer tender deleted.", "id": buyer_id}), 200

    if request.method == "PUT":
        data    = request.get_json(force=True, silent=True) or {}
        updated = database.update_buyer(buyer_id, data)
        return jsonify(updated), 200

    return jsonify(_public_buyer(buyer, request.current_user["id"]))

@app.route("/api/buyers/<int:buyer_id>/matches")
@require_auth
def buyer_matches(buyer_id):
    buyer = database.get_buyer_by_id(buyer_id)
    if not buyer:
        return jsonify({"detail": "Buyer not found"}), 404
    listings = database.get_all_listings(crop=buyer.get("crop_name"))
    matches  = matching_engine.matching_engine.find_matches_for_buyer(buyer, listings)
    return jsonify(_redact_buyer_data(matches, request.current_user["id"]))

# ==========================================================================
#  MATCHMAKER
# ==========================================================================

@app.route("/api/matchmaker/top-matches")
@require_auth
def top_matches():
    listings = database.get_all_listings()
    buyers   = database.get_all_buyers()
    matches  = []
    seen     = set()

    for lst in listings:
        for byr in buyers:
            if str(lst.get("crop_name","")).lower() != str(byr.get("crop_name","")).lower():
                continue
            key = (lst["id"], byr["id"])
            if key in seen:
                continue
            seen.add(key)
            score, breakdown = matching_engine.matching_engine.evaluate_pair(lst, byr)
            if score >= 40.0:
                matches.append({
                    "listing":   lst,
                    "buyer":     _public_buyer(byr, request.current_user["id"]),
                    "score":     round(score, 1),
                    "breakdown": breakdown
                })

    matches.sort(key=lambda m: m["score"], reverse=True)
    return jsonify(matches[:20])

@app.route("/api/matchmaker/score", methods=["POST"])
@require_auth
def score_pair():
    """Score a specific listing ↔ buyer pair."""
    data       = request.get_json(force=True, silent=True) or {}
    listing_id = data.get("listing_id")
    buyer_id   = data.get("buyer_id")

    if not listing_id or not buyer_id:
        return jsonify({"detail": "listing_id and buyer_id required"}), 400

    listing = database.get_listing_by_id(int(listing_id))
    buyer   = database.get_buyer_by_id(int(buyer_id))

    if not listing:
        return jsonify({"detail": f"Listing #{listing_id} not found"}), 404
    if not buyer:
        return jsonify({"detail": f"Buyer #{buyer_id} not found"}), 404

    score, breakdown = matching_engine.matching_engine.evaluate_pair(listing, buyer)
    return jsonify({"score": round(score, 1), "breakdown": breakdown,
                    "listing": listing,
                    "buyer": _public_buyer(buyer, request.current_user["id"])})

# ==========================================================================
#  ORDERS & CONTRACTS
# ==========================================================================

@app.route("/api/orders", methods=["GET"])
@require_auth
def orders_list():
    user_id = request.current_user["id"]
    orders  = database.get_all_orders(user_id=user_id)
    return jsonify([_enrich_order(o) for o in orders])

@app.route("/api/orders/<int:order_id>", methods=["GET"])
@require_auth
def order_detail(order_id):
    order = database.get_order_by_id(order_id)
    if not order:
        return jsonify({"detail": f"Order #{order_id} not found"}), 404
    allowed = {str(order.get("user_id")), str(order.get("farmer_user_id")), str(order.get("buyer_user_id"))}
    if str(request.current_user["id"]) not in allowed:
        return jsonify({"detail": "You are not authorized to view this order."}), 403
    return jsonify(_enrich_order(order))

@app.route("/api/orders/confirm", methods=["POST"])
@require_auth
def confirm_order():
    data       = request.get_json(force=True, silent=True) or {}
    listing_id = data.get("listing_id") or request.args.get("listing_id")
    buyer_id   = data.get("buyer_id")   or request.args.get("buyer_id")
    qty        = data.get("agreed_quantity_kg")
    price      = data.get("agreed_price_per_kg")
    user_id    = request.current_user["id"]
    custom_buyer_name = str(data.get("buyer_name", "")).strip()

    if not listing_id:
        return jsonify({"detail": "listing_id is required"}), 400

    listing = database.get_listing_by_id(int(listing_id))
    if not listing:
        return jsonify({"detail": f"Listing #{listing_id} not found"}), 404
    if request.current_user["role"] != "buyer":
        return jsonify({"detail": "Only buyer accounts can place orders."}), 403
    if str(listing.get("user_id")) == str(request.current_user["id"]):
        return jsonify({"detail": "You cannot place an order against your own listing."}), 403
    if listing.get("status") != "available" or float(listing.get("quantity_kg", 0)) <= 0:
        return jsonify({"detail": "This produce batch is no longer available."}), 400

    # Resolve optional matching buyer tender owned by the signed-in buyer
    buyer = None
    if buyer_id:
        candidate = database.get_buyer_by_id(int(buyer_id))
        if candidate:
            if str(candidate.get("user_id")) != str(request.current_user["id"]):
                return jsonify({"detail": "You can only order using your own buyer tender."}), 403
            buyer = candidate
    if not buyer:
        candidates = database.get_all_buyers(crop=listing.get("crop_name"))
        own_candidates = [b for b in candidates if str(b.get("user_id")) == str(request.current_user["id"])]
        if own_candidates:
            buyer = own_candidates[0]
        else:
            own_any = database.get_buyers_by_user(request.current_user["id"])
            buyer = own_any[0] if own_any else None

    b_id = int(buyer["id"]) if buyer else 0
    buyer_name = (
        (buyer["buyer_name"] if buyer else None)
        or request.current_user.get("entity_name")
        or request.current_user.get("full_name")
        or request.current_user.get("username")
        or "Verified Buyer"
    )
    dist_km = 0.0
    if buyer:
        _, breakdown = matching_engine.matching_engine.evaluate_pair(listing, buyer)
        if breakdown.get("distance_km") is not None:
            dist_km = float(breakdown["distance_km"])
    if dist_km == 0.0:
        farmer_coords = _valid_coords(listing.get("latitude"), listing.get("longitude"))
        buyer_coords = _valid_coords(data.get("buyer_latitude"), data.get("buyer_longitude"))
        if farmer_coords and buyer_coords:
            dist_km = matching_engine.haversine_distance_km(*farmer_coords, *buyer_coords)

    avail_qty   = float(listing.get("quantity_kg", 5000))
    final_qty   = float(qty)   if qty   and float(qty)   > 0 else avail_qty
    final_price = float(price) if price and float(price) > 0 else float(listing.get("unit_price", 0.35))

    if final_qty > avail_qty:
        return jsonify({"detail": f"Requested quantity ({final_qty:,.0f} kg) exceeds available batch ({avail_qty:,.0f} kg)."}), 400

    order = database.create_order(
        listing_id=listing["id"],
        buyer_id=b_id,
        farmer_name=listing.get("farmer_name", "Producer"),
        buyer_name=buyer_name,
        crop_name=listing.get("crop_name", "Commodity"),
        agreed_quantity_kg=final_qty,
        agreed_price_per_kg=final_price,
        distance_km=dist_km,
        user_id=user_id
    )

    # Deduct ordered volume from listing inventory (or mark sold when depleted)
    remaining_qty = round(max(0.0, avail_qty - final_qty), 2)
    update_fields = {"quantity_kg": remaining_qty}
    if remaining_qty <= 0:
        update_fields["status"] = "sold"
    database.update_listing(listing["id"], update_fields)

    order = _enrich_order(order)
    try:
        farmer_uid = order.get("farmer_user_id")
        if farmer_uid:
            database.create_notification(
                int(farmer_uid), "order",
                f"Contract #AG-{order['id']} Confirmed",
                f"{order['crop_name']} ({final_qty:,.0f} kg @ ${final_price:.2f}/kg) with {buyer_name}",
                "orders"
            )
        buyer_uid = user_id or order.get("buyer_user_id")
        if buyer_uid and str(buyer_uid) != str(farmer_uid):
            database.create_notification(
                int(buyer_uid), "order",
                f"Contract #AG-{order['id']} Placed",
                f"{order['crop_name']} ({final_qty:,.0f} kg @ ${final_price:.2f}/kg) from {listing.get('farmer_name', 'Producer')}",
                "orders"
            )
    except Exception:
        pass
    return jsonify(order), 201

@app.route("/api/orders/<int:order_id>/status", methods=["PUT"])
@require_auth
def update_order_status(order_id):
    data   = request.get_json(force=True, silent=True) or {}
    status = data.get("status", "")
    valid  = ["contract_confirmed","in_transit","delivered","cancelled"]
    if status not in valid:
        return jsonify({"detail": f"Status must be one of: {valid}"}), 400
    existing = database.get_order_by_id(order_id)
    if not existing:
        return jsonify({"detail": f"Order #{order_id} not found"}), 404
    allowed_ids = {str(existing.get("user_id")), str(existing.get("farmer_user_id")), str(existing.get("buyer_user_id"))}
    if str(request.current_user["id"]) not in allowed_ids:
        return jsonify({"detail": "You are not authorized to update this order."}), 403
    # Farmers may confirm dispatch/delivery; buyers may confirm or cancel.
    if request.current_user["role"] == "farmer" and status not in ("in_transit", "delivered"):
        return jsonify({"detail": "Farmers may only update dispatch and delivery statuses."}), 403
    if request.current_user["role"] == "buyer" and status not in ("contract_confirmed", "cancelled"):
        return jsonify({"detail": "Buyers may confirm or cancel orders."}), 403
    order = database.update_order_status(order_id, status)
    if not order:
        return jsonify({"detail": f"Order #{order_id} not found"}), 404
    return jsonify(_enrich_order(order))

# ==========================================================================
#  PRICING INTELLIGENCE
# ==========================================================================

@app.route("/api/pricing/fair-price", methods=["POST"])
@require_auth
def calculate_fair_price():
    data = request.get_json(force=True, silent=True) or {}
    crop_name = str(data.get("crop_name", "Wheat")).strip() or "Wheat"
    grade = str(data.get("grade", "Grade A")).strip() or "Grade A"
    is_organic = bool(data.get("is_organic", False))
    try:
        quantity_kg = float(data.get("quantity_kg", 5000))
    except (TypeError, ValueError):
        quantity_kg = 5000.0
    harvest_date = str(data.get("harvest_date", "")).strip()
    try:
        result = price_engine.price_engine.calculate_fair_price(
            crop_name=crop_name,
            grade=grade,
            is_organic=is_organic,
            quantity_kg=quantity_kg,
            harvest_date=harvest_date,
        )
        return jsonify(result)
    except Exception as e:
        return jsonify({"detail": str(e)}), 500

@app.route("/api/pricing/compare")
@require_auth
def compare_prices():
    crops = request.args.getlist("crops") or ["Wheat","Yellow Corn","Basmati Rice"]
    try:
        result = price_engine.price_engine.compare_crops(crops)
        return jsonify(result)
    except Exception as e:
        return jsonify({"detail": str(e)}), 500

@app.route("/api/pricing/history/<crop_name>")
@require_auth
def get_price_history(crop_name):
    days = request.args.get("days", 30, type=int)
    try:
        result = price_engine.price_engine.get_price_history(crop_name, days=days)
        return jsonify(result)
    except Exception as e:
        return jsonify({"detail": str(e)}), 500

@app.route("/api/pricing/<crop_name>")
@require_auth
def get_pricing(crop_name):
    try:
        result = price_engine.price_engine.get_market_price(crop_name)
        return jsonify(result)
    except Exception as e:
        return jsonify({"detail": str(e), "crop": crop_name}), 500

# ==========================================================================
#  USER PROFILE
# ==========================================================================

@app.route("/api/users/<int:user_id>", methods=["GET"])
@require_auth
def get_user(user_id):
    user = database.get_user_by_id(user_id)
    if not user:
        return jsonify({"detail": "User not found"}), 404
    public_fields = ("id", "username", "full_name", "role", "entity_name", "location_name", "created_at")
    return jsonify({key: user.get(key) for key in public_fields})

@app.route("/api/users/<int:user_id>/listings")
@require_auth
def user_listings(user_id):
    items = database.get_listings_by_user(user_id)
    return jsonify([_enrich_listing(x) for x in items])

@app.route("/api/users/<int:user_id>/livestock")
@require_auth
def user_livestock(user_id):
    items = database.get_livestock_by_user(user_id)
    return jsonify([_enrich_livestock(x) for x in items])

@app.route("/api/users/<int:user_id>/buyers")
@require_auth
def user_buyers(user_id):
    if int(user_id) != int(request.current_user["id"]):
        return jsonify({"detail": "You can only access your own account records."}), 403
    items = database.get_buyers_by_user(user_id)
    return jsonify(items)

@app.route("/api/users/<int:user_id>/orders")
@require_auth
def user_orders(user_id):
    if int(user_id) != int(request.current_user["id"]):
        return jsonify({"detail": "You can only access your own account records."}), 403
    orders = database.get_all_orders(user_id=user_id)
    return jsonify([_enrich_order(o) for o in orders])

# ==========================================================================
#  DASHBOARD STATS
# ==========================================================================

@app.route("/api/stats")
@require_auth
def dashboard_stats():
    current_id = int(request.current_user["id"])
    listings = database.get_listings_by_user(current_id)
    livestock = database.get_livestock_by_user(current_id)
    buyers   = database.get_buyers_by_user(current_id)
    orders   = database.get_all_orders(user_id=current_id)

    total_value      = sum(float(o.get("total_value", 0)) for o in orders)
    total_volume     = sum(float(l.get("quantity_kg", 0)) for l in listings)
    active_contracts = len([o for o in orders if o.get("status") == "contract_confirmed"])
    crops_set        = set(l.get("crop_name","") for l in listings)

    return jsonify({
        "total_listings":     len(listings),
        "total_livestock":    len(livestock),
        "total_livestock_head": sum(int(lv.get("quantity_head", 0)) for lv in livestock),
        "total_buyers":       len(buyers),
        "total_orders":       len(orders),
        "active_contracts":   active_contracts,
        "total_volume_kg":    round(total_volume, 2),
        "total_value_usd":    round(total_value, 2),
        "unique_crops":       len(crops_set),
        "top_crops":          list(crops_set)[:5],
    })


# ==========================================================================
#  MESSAGING / CHAT
# ==========================================================================

@app.route("/api/messages", methods=["GET"])
@require_auth
def messages_list():
    user_id = int(request.current_user["id"])
    other_id = request.args.get("other_id", type=int)
    listing_id = request.args.get("listing_id", type=int)
    msgs = database.get_messages(user_id, other_id=other_id, listing_id=listing_id)
    return jsonify(msgs)

@app.route("/api/messages/conversations", methods=["GET"])
@require_auth
def conversations_list():
    user_id = int(request.current_user["id"])
    convos = database.get_conversations(user_id)
    return jsonify(convos)

@app.route("/api/messages", methods=["POST"])
@require_auth
def send_message_endpoint():
    data = request.get_json(force=True, silent=True) or {}
    sender_id = int(request.current_user["id"])
    receiver_id = data.get("receiver_id")
    body = str(data.get("body", "")).strip()
    if not receiver_id or not body or len(body) > 5000:
        return jsonify({"detail": "receiver_id and a message of at most 5000 characters are required."}), 400
    if int(receiver_id) == sender_id:
        return jsonify({"detail": "You cannot send a message to yourself."}), 400
    sender = database.get_user_by_id(int(sender_id))
    receiver = database.get_user_by_id(int(receiver_id))
    if not receiver:
        return jsonify({"detail": "Recipient account was not found."}), 404
    sender_name = sender["full_name"] if sender else "User"
    receiver_name = receiver["full_name"] if receiver else "User"
    msg = database.create_message(
        int(sender_id), int(receiver_id), body,
        listing_id=data.get("listing_id"),
        livestock_id=data.get("livestock_id"),
        sender_name=sender_name, receiver_name=receiver_name
    )
    # Create notification for receiver
    database.create_notification(
        int(receiver_id), "message",
        f"New message from {sender_name}",
        body[:100], "messages"
    )
    return jsonify(msg), 201

@app.route("/api/messages/read", methods=["POST"])
@require_auth
def mark_read():
    data = request.get_json(force=True, silent=True) or {}
    user_id = int(request.current_user["id"])
    sender_id = data.get("sender_id")
    if sender_id:
        database.mark_messages_read(user_id, int(sender_id))
    return jsonify({"ok": True})

@app.route("/api/messages/unread-count", methods=["GET"])
@require_auth
def unread_count():
    user_id = int(request.current_user["id"])
    return jsonify({"count": database.count_unread_messages(user_id)})

# ==========================================================================
#  REVIEWS / RATINGS
# ==========================================================================

@app.route("/api/reviews", methods=["GET"])
@require_auth
def reviews_list():
    user_id = request.args.get("user_id", type=int) or int(request.current_user["id"])
    return jsonify(database.get_reviews_for_user(user_id))

@app.route("/api/reviews", methods=["POST"])
@require_auth
def create_review():
    data = request.get_json(force=True, silent=True) or {}
    reviewer_id = int(request.current_user["id"])
    reviewee_id = data.get("reviewee_id")
    rating = data.get("rating", 5)
    comment = str(data.get("comment", "")).strip()
    order_id = data.get("order_id")
    if not reviewer_id or not reviewee_id or not order_id:
        return jsonify({"detail": "A completed order, reviewee_id and rating are required."}), 400
    related_order = database.get_order_by_id(int(order_id))
    if not related_order:
        return jsonify({"detail": "Order not found."}), 404
    participants = {str(related_order.get("user_id")), str(related_order.get("farmer_user_id")), str(related_order.get("buyer_user_id"))}
    if str(reviewer_id) not in participants or str(reviewee_id) not in participants or str(reviewer_id) == str(reviewee_id):
        return jsonify({"detail": "Only participants in this order can review one another."}), 403
    if related_order.get("status") != "delivered":
        return jsonify({"detail": "Reviews are available after an order is marked delivered."}), 400
    try:
        rating_int = max(1, min(5, int(rating)))
    except (TypeError, ValueError):
        rating_int = 5
    reviewer = database.get_user_by_id(int(reviewer_id))
    reviewee = database.get_user_by_id(int(reviewee_id))
    review = database.create_review(
        int(reviewer_id), int(reviewee_id), rating_int, comment,
        order_id=order_id,
        reviewer_name=reviewer["full_name"] if reviewer else "User",
        reviewee_name=reviewee["full_name"] if reviewee else "User"
    )
    # Notify reviewee
    database.create_notification(
        int(reviewee_id), "review",
        f"New {rating_int}★ review from {reviewer['full_name'] if reviewer else 'a user'}",
        comment[:100], "messages"
    )
    return jsonify(review), 201

@app.route("/api/reviews/rating/<int:user_id>", methods=["GET"])
@require_auth
def get_rating(user_id):
    return jsonify(database.get_avg_rating(user_id))

# ==========================================================================
#  NOTIFICATIONS
# ==========================================================================

@app.route("/api/notifications", methods=["GET"])
@require_auth
def notifications_list():
    user_id = int(request.current_user["id"])
    unread = request.args.get("unread_only", "false").lower() in ("1","true","yes")
    return jsonify(database.get_notifications(user_id, unread_only=unread))

@app.route("/api/notifications/read", methods=["POST"])
@require_auth
def mark_notifs_read():
    data = request.get_json(force=True, silent=True) or {}
    user_id = int(request.current_user["id"])
    database.mark_notifications_read(user_id)
    return jsonify({"ok": True})

@app.route("/api/notifications/count", methods=["GET"])
@require_auth
def notif_count():
    user_id = int(request.current_user["id"])
    return jsonify({"count": database.count_unread_notifications(user_id)})

# ==========================================================================
#  MAIN ENTRY POINT
# ==========================================================================

if __name__ == "__main__":
    PORT   = int(os.environ.get("PORT", 5000))
    HOST   = os.getenv("HOST", "0.0.0.0" if IS_PRODUCTION else "127.0.0.1")
    local_ip = get_local_ip()
    driver   = database.get_active_driver()
    db_name  = "XAMPP MySQL (agrismart_db)" if driver == "mysql" else "SQLite (agri_marketplace.db)"

    print("=" * 62)
    print("  AgriSmart Marketplace  |  Flask Backend v2.0")
    print("=" * 62)
    print(f"  Database    : {db_name}")
    print(f"  Local URL   : http://127.0.0.1:{PORT}/portal")
    print(f"  Network URL : http://{local_ip}:{PORT}/portal")
    print(f"  Share link  : http://{local_ip}:{PORT}/portal")
    print("=" * 62)
    print("  Classmates/lecturers on same WiFi can open:")
    print(f"  http://{local_ip}:{PORT}/portal")
    print("=" * 62)

    app.run(host=HOST, port=PORT, debug=False, threaded=True)
