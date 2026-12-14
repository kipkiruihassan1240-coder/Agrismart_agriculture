"""
AgriSmart — Database Layer
==========================
Connects to XAMPP MySQL (agrismart_db) first.
If MySQL is unavailable, automatically falls back to local SQLite.
All functions work identically regardless of which database is used.
"""

import os
import re
import ssl
import queue
import hashlib
import sqlite3
from werkzeug.security import generate_password_hash, check_password_hash
from datetime import datetime

try:
    import pymysql
    import pymysql.cursors
    PYMYSQL_OK = True
except ImportError:
    PYMYSQL_OK = False

# ── Paths & config ────────────────────────────────────────────────────────
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH  = os.path.join(BASE_DIR, "agri_marketplace.db")

MYSQL_CONFIG = {
    "host":     os.getenv("DB_HOST", "127.0.0.1"),
    "port":     int(os.getenv("DB_PORT", "3306")),
    "user":     os.getenv("DB_USER", "root"),
    "password": os.getenv("DB_PASSWORD", ""),
    "database": os.getenv("DB_NAME", "agrismart_db"),
    "charset":  "utf8mb4",
}
IS_PRODUCTION = os.getenv("APP_ENV", "development").lower() == "production"
ALLOW_SQLITE_FALLBACK = os.getenv("ALLOW_SQLITE_FALLBACK", "true" if not IS_PRODUCTION else "false").lower() == "true"
DB_SSL = os.getenv("DB_SSL", "false").strip().lower() in ("1", "true", "yes", "required")
DB_SSL_CA = os.getenv("DB_SSL_CA", "").strip()

def _mysql_connect_kwargs(include_database=True):
    kwargs = {
        "host": MYSQL_CONFIG["host"],
        "port": MYSQL_CONFIG["port"],
        "user": MYSQL_CONFIG["user"],
        "password": MYSQL_CONFIG["password"],
        "charset": MYSQL_CONFIG["charset"],
        "cursorclass": pymysql.cursors.DictCursor,
        "autocommit": True,
        "connect_timeout": int(os.getenv("DB_CONNECT_TIMEOUT", "10")),
    }
    if include_database:
        kwargs["database"] = MYSQL_CONFIG["database"]
    if DB_SSL:
        if DB_SSL_CA and os.path.exists(DB_SSL_CA):
            kwargs["ssl"] = {"ca": DB_SSL_CA}
        else:
            kwargs["ssl"] = ssl.create_default_context()
    return kwargs

_active_driver = None   # cached after first connect
_mysql_pool = queue.Queue(maxsize=12)

class _PooledMySQLConnection:
    """Thin wrapper whose close() returns the warm MySQL socket to the pool."""
    def __init__(self, raw_conn):
        self._raw = raw_conn
    def cursor(self, *args, **kwargs):
        return self._raw.cursor(*args, **kwargs)
    def commit(self):
        return self._raw.commit()
    def rollback(self):
        return self._raw.rollback()
    def close(self):
        if self._raw is None:
            return
        raw = self._raw
        self._raw = None
        try:
            _mysql_pool.put_nowait(raw)
        except queue.Full:
            try:
                raw.close()
            except Exception:
                pass
    def __getattr__(self, name):
        return getattr(self._raw, name)

# ==========================================================================
#  CONNECTION & HELPERS
# ==========================================================================

def hash_password(password: str) -> str:
    """Store passwords with Werkzeug's memory-hard scrypt password KDF."""
    return generate_password_hash(password, method="scrypt")

def verify_password(plain: str, hashed: str) -> bool:
    """Verify modern hashes and legacy AgriSmart SHA-256 hashes."""
    if not hashed:
        return False
    try:
        if hashed.startswith(("pbkdf2:", "scrypt:")):
            return check_password_hash(hashed, plain)
        legacy = hashlib.sha256(f"agrismart_2026_{plain}".encode()).hexdigest()
        return hmac_compare_digest(legacy, hashed)
    except (ValueError, TypeError):
        return False

def hmac_compare_digest(a, b):
    import hmac
    return hmac.compare_digest(str(a), str(b))

def update_user_password_hash(user_id, password_hash):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(f"UPDATE users SET password_hash = {ph(driver)} WHERE id = {ph(driver)}",
                (password_hash, user_id))
    if driver == "sqlite":
        conn.commit()
    conn.close()

def normalize_phone(raw: str, country_code: str = "254") -> str:
    """Normalize any phone number to E.164 format (+254XXXXXXXXX for Kenya)."""
    digits = re.sub(r"\D", "", raw or "")
    if not digits:
        return ""
    # 07XXXXXXXX  → +2547XXXXXXXX
    if digits.startswith("0") and len(digits) == 10:
        return f"+{country_code}{digits[1:]}"
    # Already has country code without +
    if digits.startswith(country_code) and len(digits) >= 11:
        return f"+{digits}"
    # International format already with +
    if len(digits) >= 10:
        return f"+{digits}"
    return digits

def get_connection():
    global _active_driver

    if PYMYSQL_OK:
        # Try reusing a warm pooled MySQL connection first
        while True:
            try:
                raw = _mysql_pool.get_nowait()
            except queue.Empty:
                break
            try:
                raw.ping(reconnect=True)
                _active_driver = "mysql"
                return _PooledMySQLConnection(raw), "mysql"
            except Exception:
                try:
                    raw.close()
                except Exception:
                    pass

        try:
            conn = pymysql.connect(**_mysql_connect_kwargs(include_database=True))
            _active_driver = "mysql"
            return _PooledMySQLConnection(conn), "mysql"
        except Exception:
            pass

    # SQLite is a development fallback only. Never silently start a second
    # production database when the configured MySQL service is unavailable.
    if not ALLOW_SQLITE_FALLBACK:
        raise RuntimeError("Configured MySQL database is unavailable; SQLite fallback is disabled.")
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    _active_driver = "sqlite"
    return conn, "sqlite"

def get_active_driver():
    global _active_driver
    if _active_driver is None:
        conn, _ = get_connection()
        conn.close()
    return _active_driver or "sqlite"

def ph(driver):
    """Return the correct placeholder for the given driver."""
    return "%s" if driver == "mysql" else "?"

# ==========================================================================
#  SCHEMA CREATION
# ==========================================================================

def init_db():
    """Create all tables in MySQL (or SQLite fallback)."""
    global _active_driver

    # Ensure MySQL database exists (handles managed cloud DBs without CREATE DATABASE privileges)
    if PYMYSQL_OK:
        db_name = str(MYSQL_CONFIG.get("database") or "agrismart_db").strip()
        if not re.fullmatch(r"[A-Za-z0-9_]+", db_name):
            raise ValueError("Invalid DB_NAME identifier.")
        try:
            tmp = pymysql.connect(**_mysql_connect_kwargs(include_database=False))
            tmp.cursor().execute(
                f"CREATE DATABASE IF NOT EXISTS `{db_name}` "
                "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
            )
            tmp.close()
            _active_driver = "mysql"
        except Exception:
            # Managed MySQL providers often pre-create the database and restrict CREATE DATABASE.
            try:
                direct = pymysql.connect(**_mysql_connect_kwargs(include_database=True))
                direct.close()
                _active_driver = "mysql"
            except Exception:
                _active_driver = "sqlite"

    conn, driver = get_connection()
    cur = conn.cursor()

    if driver == "mysql":
        AI = "INT AUTO_INCREMENT PRIMARY KEY"
        TEXT = "TEXT"
        BOOL = "TINYINT(1)"
        FLOAT = "DOUBLE"
        ENGINE = " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;"
    else:
        AI = "INTEGER PRIMARY KEY AUTOINCREMENT"
        TEXT = "TEXT"
        BOOL = "INTEGER"
        FLOAT = "REAL"
        ENGINE = ";"

    cur.execute(f"""
    CREATE TABLE IF NOT EXISTS users (
        id              {AI},
        username        VARCHAR(100) UNIQUE NOT NULL,
        password_hash   VARCHAR(255) NOT NULL,
        full_name       VARCHAR(255) NOT NULL,
        role            VARCHAR(50)  NOT NULL DEFAULT 'farmer',
        entity_name     VARCHAR(255) NOT NULL DEFAULT '',
        location_name   VARCHAR(255) NOT NULL DEFAULT '',
        phone           VARCHAR(50)  DEFAULT '',
        email           VARCHAR(100) DEFAULT '',
        email_verified  {BOOL}       NOT NULL DEFAULT 1,
        created_at      VARCHAR(50)  NOT NULL
    ){ENGINE}""")

    cur.execute(f"""
    CREATE TABLE IF NOT EXISTS listings (
        id              {AI},
        farmer_name     VARCHAR(255) NOT NULL,
        farm_name       VARCHAR(255) NOT NULL DEFAULT '',
        crop_name       VARCHAR(100) NOT NULL,
        category        VARCHAR(100) NOT NULL DEFAULT 'Grains',
        variety         VARCHAR(100) NOT NULL DEFAULT 'Standard',
        grade           VARCHAR(50)  NOT NULL DEFAULT 'Grade A',
        quantity_kg     {FLOAT}      NOT NULL DEFAULT 0,
        unit_price      {FLOAT}      NOT NULL DEFAULT 0,
        harvest_date    VARCHAR(50)  NOT NULL DEFAULT '',
        shelf_life_days INTEGER      NOT NULL DEFAULT 30,
        is_organic      {BOOL}       NOT NULL DEFAULT 0,
        location_name   VARCHAR(255) NOT NULL DEFAULT '',
        latitude        {FLOAT}      NOT NULL DEFAULT 0,
        longitude       {FLOAT}      NOT NULL DEFAULT 0,
        description     {TEXT},
        status          VARCHAR(50)  NOT NULL DEFAULT 'available',
        created_at      VARCHAR(50)  NOT NULL,
        user_id         INTEGER      DEFAULT NULL,
        photo_url       VARCHAR(500) DEFAULT '',
        phone           VARCHAR(50)  DEFAULT ''
    ){ENGINE}""")

    cur.execute(f"""
    CREATE TABLE IF NOT EXISTS buyers (
        id                  {AI},
        buyer_name          VARCHAR(255) NOT NULL,
        company_type        VARCHAR(100) NOT NULL DEFAULT 'Food Processor',
        crop_name           VARCHAR(100) NOT NULL,
        min_grade           VARCHAR(50)  NOT NULL DEFAULT 'Grade B',
        target_quantity_kg  {FLOAT}      NOT NULL DEFAULT 10000,
        max_budget_per_kg   {FLOAT}      NOT NULL DEFAULT 0.40,
        location_name       VARCHAR(255) NOT NULL DEFAULT '',
        latitude            {FLOAT}      NOT NULL DEFAULT 0,
        longitude           {FLOAT}      NOT NULL DEFAULT 0,
        max_distance_km     {FLOAT}      NOT NULL DEFAULT 500,
        need_by_date        VARCHAR(50)  NOT NULL DEFAULT '',
        is_organic_required {BOOL}       NOT NULL DEFAULT 0,
        status              VARCHAR(50)  NOT NULL DEFAULT 'open',
        created_at          VARCHAR(50)  NOT NULL,
        user_id             INTEGER      DEFAULT NULL,
        photo_url           VARCHAR(500) DEFAULT '',
        phone               VARCHAR(50)  DEFAULT ''
    ){ENGINE}""")

    cur.execute(f"""
    CREATE TABLE IF NOT EXISTS orders (
        id                  {AI},
        listing_id          INTEGER  NOT NULL,
        buyer_id            INTEGER  NOT NULL,
        farmer_name         VARCHAR(255) NOT NULL DEFAULT '',
        buyer_name          VARCHAR(255) NOT NULL DEFAULT '',
        crop_name           VARCHAR(100) NOT NULL DEFAULT '',
        agreed_quantity_kg  {FLOAT}  NOT NULL DEFAULT 0,
        agreed_price_per_kg {FLOAT}  NOT NULL DEFAULT 0,
        total_value         {FLOAT}  NOT NULL DEFAULT 0,
        distance_km         {FLOAT}  NOT NULL DEFAULT 0,
        status              VARCHAR(50) NOT NULL DEFAULT 'contract_confirmed',
        created_at          VARCHAR(50) NOT NULL,
        user_id             INTEGER  DEFAULT NULL
    ){ENGINE}""")


    # ── Messages / Chat ─────────────────────────────────────────────────────
    cur.execute(f"""
    CREATE TABLE IF NOT EXISTS messages (
        id              {AI},
        sender_id       INTEGER  NOT NULL,
        receiver_id     INTEGER  NOT NULL,
        listing_id      INTEGER  DEFAULT NULL,
        sender_name     VARCHAR(255) NOT NULL DEFAULT '',
        receiver_name   VARCHAR(255) NOT NULL DEFAULT '',
        body            {TEXT}   NOT NULL,
        is_read         {BOOL}  NOT NULL DEFAULT 0,
        created_at      VARCHAR(50) NOT NULL
    ){ENGINE}""")

    # ── Reviews / Ratings ────────────────────────────────────────────────────
    cur.execute(f"""
    CREATE TABLE IF NOT EXISTS reviews (
        id              {AI},
        reviewer_id     INTEGER  NOT NULL,
        reviewee_id     INTEGER  NOT NULL,
        order_id        INTEGER  DEFAULT NULL,
        rating          INTEGER  NOT NULL DEFAULT 5,
        comment         {TEXT},
        reviewer_name   VARCHAR(255) NOT NULL DEFAULT '',
        reviewee_name   VARCHAR(255) NOT NULL DEFAULT '',
        created_at      VARCHAR(50) NOT NULL
    ){ENGINE}""")

    # ── Notifications ────────────────────────────────────────────────────────
    cur.execute(f"""
    CREATE TABLE IF NOT EXISTS notifications (
        id              {AI},
        user_id         INTEGER  NOT NULL,
        kind            VARCHAR(50) NOT NULL DEFAULT 'info',
        title           VARCHAR(255) NOT NULL DEFAULT '',
        body            {TEXT},
        link_tab        VARCHAR(50) DEFAULT '',
        is_read         {BOOL}  NOT NULL DEFAULT 0,
        created_at      VARCHAR(50) NOT NULL
    ){ENGINE}""")

    # ── Registered Commodities / Products ────────────────────────────────────
    cur.execute(f"""
    CREATE TABLE IF NOT EXISTS commodities (
        id              {AI},
        crop_name       VARCHAR(120) UNIQUE NOT NULL,
        category        VARCHAR(100) NOT NULL DEFAULT 'Grains',
        unit            VARCHAR(20)  NOT NULL DEFAULT 'kg',
        base_price      {FLOAT}      NOT NULL DEFAULT 0.50,
        created_by      INTEGER      DEFAULT NULL,
        created_at      VARCHAR(50)  NOT NULL
    ){ENGINE}""")

    # ── Livestock Listings ───────────────────────────────────────────────────
    cur.execute(f"""
    CREATE TABLE IF NOT EXISTS livestock_listings (
        id                  {AI},
        seller_name         VARCHAR(255) NOT NULL,
        farm_name           VARCHAR(255) NOT NULL DEFAULT '',
        species             VARCHAR(50)  NOT NULL,
        breed               VARCHAR(120) NOT NULL DEFAULT '',
        title               VARCHAR(255) NOT NULL DEFAULT '',
        age_label           VARCHAR(80)  NOT NULL DEFAULT '',
        sex                 VARCHAR(30)  NOT NULL DEFAULT 'Mixed',
        weight_kg           {FLOAT}      NOT NULL DEFAULT 0,
        purpose             VARCHAR(80)  NOT NULL DEFAULT 'Dual Purpose',
        health_status       VARCHAR(120) NOT NULL DEFAULT 'Vaccinated & Healthy',
        vaccination_details VARCHAR(255) DEFAULT '',
        quantity_head       INTEGER      NOT NULL DEFAULT 1,
        price_kes           {FLOAT}      NOT NULL DEFAULT 0,
        unit_label          VARCHAR(30)  NOT NULL DEFAULT 'head',
        location_name       VARCHAR(255) NOT NULL DEFAULT '',
        latitude            {FLOAT}      NOT NULL DEFAULT 0,
        longitude           {FLOAT}      NOT NULL DEFAULT 0,
        description         {TEXT},
        status              VARCHAR(50)  NOT NULL DEFAULT 'available',
        created_at          VARCHAR(50)  NOT NULL,
        user_id             INTEGER      DEFAULT NULL,
        photo_url           VARCHAR(500) DEFAULT '',
        phone               VARCHAR(50)  DEFAULT ''
    ){ENGINE}""")

    # ── Password Reset / Change Verification Codes ───────────────────────────
    cur.execute(f"""
    CREATE TABLE IF NOT EXISTS password_reset_codes (
        id          {AI},
        user_id     INTEGER      NOT NULL,
        channel     VARCHAR(20)  NOT NULL DEFAULT 'email',
        destination VARCHAR(255) NOT NULL DEFAULT '',
        code_hash   VARCHAR(128) NOT NULL,
        attempts    INTEGER      NOT NULL DEFAULT 0,
        expires_at  VARCHAR(50)  NOT NULL,
        used        {BOOL}       NOT NULL DEFAULT 0,
        created_at  VARCHAR(50)  NOT NULL
    ){ENGINE}""")

    # ── Persistent Uploaded Images (survives Render ephemeral disk restarts) ─
    blob_col = "LONGBLOB" if driver == "mysql" else "BLOB"
    cur.execute(f"""
    CREATE TABLE IF NOT EXISTS uploaded_images (
        id          {AI},
        filename    VARCHAR(160) UNIQUE NOT NULL,
        mime_type   VARCHAR(80)  NOT NULL DEFAULT 'image/jpeg',
        image_data  {blob_col}   NOT NULL,
        created_at  VARCHAR(50)  NOT NULL
    ){ENGINE}""")

    # ── Migrations: add new columns to existing tables ───────────────────────
    new_cols = [
        ("users",    "email_verified", "TINYINT(1) NOT NULL DEFAULT 1" if driver == "mysql" else "INTEGER NOT NULL DEFAULT 1"),
        ("listings", "photo_url",      "VARCHAR(500) DEFAULT ''"),
        ("listings", "phone",          "VARCHAR(50)  DEFAULT ''"),
        ("buyers",   "photo_url",      "VARCHAR(500) DEFAULT ''"),
        ("buyers",   "phone",          "VARCHAR(50)  DEFAULT ''"),
        ("orders",   "order_type",     "VARCHAR(30)  DEFAULT 'crop'"),
        ("orders",   "livestock_id",   "INTEGER      DEFAULT NULL"),
        ("orders",   "seller_user_id", "INTEGER      DEFAULT NULL"),
        ("orders",   "currency",       "VARCHAR(10)  DEFAULT 'USD'"),
        ("orders",   "unit_label",     "VARCHAR(20)  DEFAULT 'kg'"),
        ("messages", "livestock_id",   "INTEGER      DEFAULT NULL"),
        ("livestock_listings", "unit_label", "VARCHAR(30) DEFAULT 'head'"),
    ]
    for tbl, col, coldef in new_cols:
        try:
            cur.execute(f"ALTER TABLE {tbl} ADD COLUMN {col} {coldef}")
        except Exception:
            pass  # column already exists

    if driver == "sqlite":
        conn.commit()
    conn.close()
    ensure_default_commodities()
    print(f"[DB] Tables ready on {driver.upper()}.")

# ==========================================================================
#  USERS
# ==========================================================================

def create_user(username, password, full_name, role="farmer",
                entity_name="", location_name="", phone="", email=""):
    conn, driver = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    p = ph(driver)
    cur.execute(f"""
        INSERT INTO users (username, password_hash, full_name, role,
                           entity_name, location_name, phone, email, email_verified, created_at)
        VALUES ({p},{p},{p},{p},{p},{p},{p},{p},0,{p})
    """, (username, hash_password(password), full_name, role,
          entity_name, location_name, phone, email, now))
    if driver == "sqlite":
        conn.commit()
    uid = cur.lastrowid
    conn.close()
    return get_user_by_id(uid)

def get_user_by_id(user_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(f"SELECT * FROM users WHERE id = {ph(driver)}", (user_id,))
    row = cur.fetchone()
    conn.close()
    return dict(row) if row else None

def get_user_by_username(username):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(f"SELECT * FROM users WHERE username = {ph(driver)}", (username,))
    row = cur.fetchone()
    conn.close()
    return dict(row) if row else None

def get_user_by_email(email):
    cleaned = str(email or "").strip().lower()
    if not cleaned:
        return None
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(f"SELECT * FROM users WHERE LOWER(email) = {ph(driver)}", (cleaned,))
    row = cur.fetchone()
    conn.close()
    return dict(row) if row else None

def get_user_by_phone(phone):
    norm = normalize_phone(phone)
    if not norm:
        return None
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    cur.execute(f"SELECT * FROM users WHERE phone = {p}", (norm,))
    row = cur.fetchone()
    if not row:
        digits = re.sub(r"\D", "", str(phone or ""))
        if digits:
            cur.execute(f"SELECT * FROM users WHERE phone = {p} OR phone LIKE {p}", (digits, f"%{digits[-9:]}"))
            row = cur.fetchone()
    conn.close()
    return dict(row) if row else None

def get_user_by_recovery_identifier(identifier):
    raw = str(identifier or "").strip()
    if not raw:
        return None
    if "@" in raw:
        return get_user_by_email(raw)
    u = get_user_by_username(raw)
    if u:
        return u
    return get_user_by_phone(raw)

def update_user_contact(user_id, email=None, phone=None):
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    fields = []
    values = []
    if email is not None:
        fields.append(f"email = {p}")
        values.append(str(email).strip().lower())
    if phone is not None:
        fields.append(f"phone = {p}")
        values.append(normalize_phone(phone))
    if fields:
        values.append(user_id)
        cur.execute(f"UPDATE users SET {', '.join(fields)} WHERE id = {p}", values)
        if driver == "sqlite":
            conn.commit()
    conn.close()
    return get_user_by_id(user_id)

def set_user_email_verified(user_id, verified=True):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(
        f"UPDATE users SET email_verified = {ph(driver)} WHERE id = {ph(driver)}",
        (1 if verified else 0, int(user_id))
    )
    if driver == "sqlite":
        conn.commit()
    conn.close()
    return get_user_by_id(user_id)

def delete_unverified_user(user_id):
    """Remove an unverified user record (email_verified = 0) and its verification codes."""
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    cur.execute(
        f"DELETE FROM password_reset_codes WHERE user_id = {p} AND channel IN ('verify_email', 'verify_phone')",
        (int(user_id),)
    )
    cur.execute(
        f"DELETE FROM users WHERE id = {p} AND email_verified = 0",
        (int(user_id),)
    )
    if driver == "sqlite":
        conn.commit()
    conn.close()


def create_signup_verification_code(user_id, destination, code_hash, expires_at, channel="verify_email"):
    """Store a signup verification code ('verify_email' or 'verify_phone') separately from password resets."""
    db_channel = "verify_phone" if channel in ("phone", "verify_phone") else "verify_email"
    conn, driver = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    p = ph(driver)
    cur.execute(
        f"UPDATE password_reset_codes SET used = 1 WHERE user_id = {p} AND channel IN ('verify_email', 'verify_phone') AND used = 0",
        (int(user_id),)
    )
    cur.execute(f"""
        INSERT INTO password_reset_codes
        (user_id, channel, destination, code_hash, attempts, expires_at, used, created_at)
        VALUES ({p}, {p}, {p}, {p}, 0, {p}, 0, {p})
    """, (int(user_id), db_channel, str(destination), str(code_hash), str(expires_at), now))
    if driver == "sqlite":
        conn.commit()
    code_id = cur.lastrowid
    conn.close()
    return code_id


def create_email_verification_code(user_id, destination, code_hash, expires_at):
    """Backward-compatible wrapper for creating an email signup verification code."""
    return create_signup_verification_code(user_id, destination, code_hash, expires_at, channel="verify_email")


def delete_email_verification_code(code_id):
    """Remove a signup verification code when delivery fails, so retries are not rate-limited."""
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    cur.execute(
        f"DELETE FROM password_reset_codes WHERE id = {p} AND channel IN ('verify_email', 'verify_phone')",
        (int(code_id),)
    )
    if driver == "sqlite":
        conn.commit()
    conn.close()


def email_verification_resend_status(user_id):
    """Return count issued in the last hour plus timestamp and channel of the latest signup code."""
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    since = (datetime.now() - __import__("datetime").timedelta(hours=1)).strftime("%Y-%m-%d %H:%M:%S")
    cur.execute(
        f"SELECT COUNT(*) AS total, MAX(created_at) AS latest FROM password_reset_codes "
        f"WHERE user_id = {p} AND channel IN ('verify_email', 'verify_phone') AND created_at >= {p}",
        (int(user_id), since)
    )
    row = cur.fetchone()
    cur.execute(
        f"SELECT channel, created_at FROM password_reset_codes "
        f"WHERE user_id = {p} AND channel IN ('verify_email', 'verify_phone') ORDER BY id DESC LIMIT 1",
        (int(user_id),)
    )
    latest_row = cur.fetchone()
    conn.close()
    res = dict(row) if row else {"total": 0, "latest": None}
    res["latest_channel"] = latest_row["channel"] if latest_row else None
    if latest_row and latest_row.get("created_at"):
        res["latest"] = latest_row["created_at"]
    return res


def create_password_reset_code(user_id, channel, destination, code_hash, expires_at):
    conn, driver = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    p = ph(driver)
    cur.execute(
        f"UPDATE password_reset_codes SET used = 1 WHERE user_id = {p} AND channel = {p} AND used = 0",
        (user_id, str(channel))
    )
    cur.execute(f"""
        INSERT INTO password_reset_codes (user_id, channel, destination, code_hash, attempts, expires_at, used, created_at)
        VALUES ({p},{p},{p},{p},0,{p},0,{p})
    """, (int(user_id), str(channel), str(destination), str(code_hash), str(expires_at), now))
    if driver == "sqlite":
        conn.commit()
    cid = cur.lastrowid
    conn.close()
    return cid

def get_latest_active_signup_code(user_id, channel=None):
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    if channel in ("email", "verify_email"):
        cur.execute(f"""
            SELECT * FROM password_reset_codes
            WHERE user_id = {p} AND channel = 'verify_email' AND used = 0
            ORDER BY id DESC LIMIT 1
        """, (int(user_id),))
    elif channel in ("phone", "verify_phone"):
        cur.execute(f"""
            SELECT * FROM password_reset_codes
            WHERE user_id = {p} AND channel = 'verify_phone' AND used = 0
            ORDER BY id DESC LIMIT 1
        """, (int(user_id),))
    else:
        cur.execute(f"""
            SELECT * FROM password_reset_codes
            WHERE user_id = {p} AND channel IN ('verify_email', 'verify_phone') AND used = 0
            ORDER BY id DESC LIMIT 1
        """, (int(user_id),))
    row = cur.fetchone()
    conn.close()
    return dict(row) if row else None


def get_latest_active_reset_code(user_id, channel=None):
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    if channel:
        cur.execute(f"""
            SELECT * FROM password_reset_codes
            WHERE user_id = {p} AND channel = {p} AND used = 0
            ORDER BY id DESC LIMIT 1
        """, (int(user_id), str(channel)))
    else:
        cur.execute(f"""
            SELECT * FROM password_reset_codes
            WHERE user_id = {p} AND used = 0
            ORDER BY id DESC LIMIT 1
        """, (int(user_id),))
    row = cur.fetchone()
    conn.close()
    return dict(row) if row else None

def increment_reset_code_attempts(code_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(
        f"UPDATE password_reset_codes SET attempts = attempts + 1 WHERE id = {ph(driver)}",
        (int(code_id),)
    )
    if driver == "sqlite":
        conn.commit()
    conn.close()

def mark_reset_code_used(code_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(
        f"UPDATE password_reset_codes SET used = 1 WHERE id = {ph(driver)}",
        (int(code_id),)
    )
    if driver == "sqlite":
        conn.commit()
    conn.close()

# ==========================================================================
#  LISTINGS
# ==========================================================================

def get_all_listings(crop=None, category=None, grade=None, organic=None, search=None):
    conn, driver = get_connection()
    cur = conn.cursor()
    q  = "SELECT * FROM listings WHERE status = 'available'"
    params = []
    p = ph(driver)
    if crop:
        q += f" AND LOWER(crop_name) LIKE LOWER({p})"
        params.append(f"%{crop.strip()}%")
    if category:
        q += f" AND LOWER(category) = LOWER({p})"
        params.append(category.strip())
    if grade:
        q += f" AND grade = {p}"
        params.append(grade.strip())
    if organic is not None:
        q += f" AND is_organic = {p}"
        params.append(1 if str(organic).lower() in ("1","true","yes") else 0)
    if search:
        term = f"%{search.strip()}%"
        q += (f" AND (LOWER(crop_name) LIKE LOWER({p})"
              f" OR LOWER(farmer_name) LIKE LOWER({p})"
              f" OR LOWER(farm_name) LIKE LOWER({p})"
              f" OR LOWER(location_name) LIKE LOWER({p})"
              f" OR LOWER(description) LIKE LOWER({p})"
              f" OR LOWER(variety) LIKE LOWER({p}))")
        params.extend([term, term, term, term, term, term])
    q += " ORDER BY id DESC"
    cur.execute(q, params)
    rows = cur.fetchall()
    conn.close()
    return [dict(r) for r in rows]

def get_listing_by_id(listing_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(f"SELECT * FROM listings WHERE id = {ph(driver)}", (listing_id,))
    row = cur.fetchone()
    conn.close()
    return dict(row) if row else None

def get_listings_by_user(user_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(f"SELECT * FROM listings WHERE user_id = {ph(driver)} ORDER BY id DESC",
                (user_id,))
    rows = cur.fetchall()
    conn.close()
    return [dict(r) for r in rows]

def create_listing(data):
    conn, driver = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    p = ph(driver)
    cur.execute(f"""
        INSERT INTO listings (
            farmer_name, farm_name, crop_name, category, variety, grade,
            quantity_kg, unit_price, harvest_date, shelf_life_days,
            is_organic, location_name, latitude, longitude,
            description, status, created_at, user_id, photo_url, phone
        ) VALUES ({p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p})
    """, (
        data.get("farmer_name",   "Producer"),
        data.get("farm_name",     "Farm"),
        data.get("crop_name",     "Wheat"),
        data.get("category",      "Grains"),
        data.get("variety",       "Standard"),
        data.get("grade",         "Grade A"),
        float(data.get("quantity_kg",   5000)),
        float(data.get("unit_price",    0.35)),
        data.get("harvest_date",  now[:10]),
        int(data.get("shelf_life_days", 30)),
        1 if data.get("is_organic") else 0,
        data.get("location_name", ""),
        float(data.get("latitude",  0.0)),
        float(data.get("longitude", 0.0)),
        data.get("description",   ""),
        "available",
        now,
        data.get("user_id"),
        data.get("photo_url",     ""),
        normalize_phone(data.get("phone", "")),
    ))
    if driver == "sqlite":
        conn.commit()
    lid = cur.lastrowid
    conn.close()
    return get_listing_by_id(lid)

def update_listing(listing_id, data):
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    fields = []
    values = []
    allowed = ["farmer_name","farm_name","crop_name","category","variety","grade",
               "quantity_kg","unit_price","harvest_date","shelf_life_days",
               "is_organic","location_name","latitude","longitude","description","status",
               "photo_url","phone"]
    for k in allowed:
        if k in data:
            val = data[k]
            if k == "phone":
                val = normalize_phone(val)
            elif k == "is_organic":
                val = 1 if val else 0
            fields.append(f"{k} = {p}")
            values.append(val)
    if not fields:
        conn.close()
        return get_listing_by_id(listing_id)
    values.append(listing_id)
    cur.execute(f"UPDATE listings SET {', '.join(fields)} WHERE id = {p}", values)
    if driver == "sqlite":
        conn.commit()
    conn.close()
    return get_listing_by_id(listing_id)

def delete_listing(listing_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(f"UPDATE listings SET status='sold' WHERE id = {ph(driver)}", (listing_id,))
    if driver == "sqlite":
        conn.commit()
    conn.close()

# ==========================================================================
#  BUYERS
# ==========================================================================

def get_all_buyers(crop=None):
    conn, driver = get_connection()
    cur = conn.cursor()
    q = "SELECT * FROM buyers WHERE status = 'open'"
    params = []
    if crop:
        q += f" AND LOWER(crop_name) LIKE LOWER({ph(driver)})"
        params.append(f"%{crop.strip()}%")
    q += " ORDER BY id DESC"
    cur.execute(q, params)
    rows = cur.fetchall()
    conn.close()
    return [dict(r) for r in rows]

def get_buyer_by_id(buyer_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(f"SELECT * FROM buyers WHERE id = {ph(driver)}", (buyer_id,))
    row = cur.fetchone()
    conn.close()
    return dict(row) if row else None

def get_buyers_by_user(user_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(f"SELECT * FROM buyers WHERE user_id = {ph(driver)} ORDER BY id DESC", (user_id,))
    rows = cur.fetchall()
    conn.close()
    return [dict(r) for r in rows]

def create_buyer(data):
    conn, driver = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    p = ph(driver)
    cur.execute(f"""
        INSERT INTO buyers (
            buyer_name, company_type, crop_name, min_grade,
            target_quantity_kg, max_budget_per_kg, location_name,
            latitude, longitude, max_distance_km,
            need_by_date, is_organic_required, status, created_at, user_id,
            photo_url, phone
        ) VALUES ({p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p})
    """, (
        data.get("buyer_name",          "Enterprise Buyer"),
        data.get("company_type",        "Food Processor"),
        data.get("crop_name",           "Wheat"),
        data.get("min_grade",           "Grade B"),
        float(data.get("target_quantity_kg", 10000)),
        float(data.get("max_budget_per_kg",  0.40)),
        data.get("location_name",       ""),
        float(data.get("latitude",  0.0)),
        float(data.get("longitude", 0.0)),
        float(data.get("max_distance_km", 500)),
        data.get("need_by_date",  now[:10]),
        1 if data.get("is_organic_required") else 0,
        "open",
        now,
        data.get("user_id"),
        data.get("photo_url",     ""),
        normalize_phone(data.get("phone", "")),
    ))
    if driver == "sqlite":
        conn.commit()
    bid = cur.lastrowid
    conn.close()
    return get_buyer_by_id(bid)

def update_buyer(buyer_id, data):
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    fields = []
    values = []
    allowed = ["buyer_name","company_type","crop_name","min_grade",
               "target_quantity_kg","max_budget_per_kg","location_name",
               "latitude","longitude","max_distance_km",
               "need_by_date","is_organic_required","status",
               "photo_url","phone"]
    for k in allowed:
        if k in data:
            val = data[k]
            if k == "phone":
                val = normalize_phone(val)
            elif k == "is_organic_required":
                val = 1 if val else 0
            fields.append(f"{k} = {p}")
            values.append(val)
    if not fields:
        conn.close()
        return get_buyer_by_id(buyer_id)
    values.append(buyer_id)
    cur.execute(f"UPDATE buyers SET {', '.join(fields)} WHERE id = {p}", values)
    if driver == "sqlite":
        conn.commit()
    conn.close()
    return get_buyer_by_id(buyer_id)

def delete_buyer(buyer_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(f"UPDATE buyers SET status='closed' WHERE id = {ph(driver)}", (buyer_id,))
    if driver == "sqlite":
        conn.commit()
    conn.close()

# ==========================================================================
#  ORDERS
# ==========================================================================

def get_all_orders(user_id=None):
    conn, driver = get_connection()
    cur = conn.cursor()
    base_sql = """
        SELECT o.*,
               COALESCE(o.seller_user_id, lv.user_id, l.user_id) AS farmer_user_id,
               CASE WHEN o.order_type = 'livestock' THEN o.user_id ELSE COALESCE(b.user_id, o.user_id) END AS buyer_user_id
        FROM orders o
        LEFT JOIN listings l ON (o.order_type IS NULL OR o.order_type = '' OR o.order_type = 'crop') AND o.listing_id = l.id
        LEFT JOIN livestock_listings lv ON o.order_type = 'livestock' AND o.livestock_id = lv.id
        LEFT JOIN buyers b ON o.buyer_id > 0 AND o.buyer_id = b.id
    """
    if user_id:
        p = ph(driver)
        cur.execute(
            base_sql + f" WHERE o.user_id = {p} OR l.user_id = {p} OR b.user_id = {p} OR lv.user_id = {p} OR o.seller_user_id = {p} ORDER BY o.id DESC",
            (user_id, user_id, user_id, user_id, user_id)
        )
    else:
        cur.execute(base_sql + " ORDER BY o.id DESC")
    rows = cur.fetchall()
    conn.close()
    return [dict(r) for r in rows]

def get_order_by_id(order_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(f"""
        SELECT o.*,
               COALESCE(o.seller_user_id, lv.user_id, l.user_id) AS farmer_user_id,
               CASE WHEN o.order_type = 'livestock' THEN o.user_id ELSE COALESCE(b.user_id, o.user_id) END AS buyer_user_id
        FROM orders o
        LEFT JOIN listings l ON (o.order_type IS NULL OR o.order_type = '' OR o.order_type = 'crop') AND o.listing_id = l.id
        LEFT JOIN livestock_listings lv ON o.order_type = 'livestock' AND o.livestock_id = lv.id
        LEFT JOIN buyers b ON o.buyer_id > 0 AND o.buyer_id = b.id
        WHERE o.id = {ph(driver)}
    """, (order_id,))
    row = cur.fetchone()
    conn.close()
    return dict(row) if row else None

def create_order(listing_id, buyer_id, farmer_name, buyer_name, crop_name,
                 agreed_quantity_kg, agreed_price_per_kg,
                 distance_km=0.0, user_id=None):
    conn, driver = get_connection()
    cur = conn.cursor()
    now       = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    total_val = round(float(agreed_quantity_kg) * float(agreed_price_per_kg), 2)
    p = ph(driver)
    cur.execute(f"""
        INSERT INTO orders (
            listing_id, buyer_id, farmer_name, buyer_name, crop_name,
            agreed_quantity_kg, agreed_price_per_kg, total_value,
            distance_km, status, created_at, user_id,
            order_type, currency, unit_label
        ) VALUES ({p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p})
    """, (
        int(listing_id), int(buyer_id),
        farmer_name, buyer_name, crop_name,
        float(agreed_quantity_kg), float(agreed_price_per_kg),
        total_val, float(distance_km),
        "contract_confirmed", now, user_id,
        "crop", "USD", "kg",
    ))
    if driver == "sqlite":
        conn.commit()
    oid = cur.lastrowid
    conn.close()
    return get_order_by_id(oid)

def create_livestock_order(livestock_id, seller_user_id, seller_name, buyer_name, animal_label,
                           quantity_head, price_kes, distance_km=0.0, user_id=None, unit_label="head"):
    conn, driver = get_connection()
    cur = conn.cursor()
    now       = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    total_val = round(float(quantity_head) * float(price_kes), 2)
    p = ph(driver)
    cur.execute(f"""
        INSERT INTO orders (
            listing_id, buyer_id, farmer_name, buyer_name, crop_name,
            agreed_quantity_kg, agreed_price_per_kg, total_value,
            distance_km, status, created_at, user_id,
            order_type, livestock_id, seller_user_id, currency, unit_label
        ) VALUES ({p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p})
    """, (
        0, 0,
        seller_name, buyer_name, animal_label,
        float(quantity_head), float(price_kes),
        total_val, float(distance_km),
        "contract_confirmed", now, user_id,
        "livestock", int(livestock_id), seller_user_id, "KES", unit_label,
    ))
    if driver == "sqlite":
        conn.commit()
    oid = cur.lastrowid
    conn.close()
    return get_order_by_id(oid)

def update_order_status(order_id, status):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(
        f"UPDATE orders SET status = {ph(driver)} WHERE id = {ph(driver)}",
        (status, order_id)
    )
    if driver == "sqlite":
        conn.commit()
    conn.close()
    return get_order_by_id(order_id)


# ==========================================================================
#  MESSAGES / CHAT
# ==========================================================================

def get_messages(user_id, other_id=None, listing_id=None):
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    if other_id:
        cur.execute(f"""
            SELECT * FROM messages
            WHERE ((sender_id={p} AND receiver_id={p}) OR (sender_id={p} AND receiver_id={p}))
            ORDER BY id ASC
        """, (user_id, other_id, other_id, user_id))
    elif listing_id:
        cur.execute(f"""
            SELECT * FROM messages
            WHERE listing_id={p} AND (sender_id={p} OR receiver_id={p})
            ORDER BY id ASC
        """, (listing_id, user_id, user_id))
    else:
        cur.execute(f"""
            SELECT * FROM messages
            WHERE sender_id={p} OR receiver_id={p}
            ORDER BY id DESC
        """, (user_id, user_id))
    rows = cur.fetchall()
    conn.close()
    return [dict(r) for r in rows]

def get_conversations(user_id):
    """Get list of unique conversation partners with last message."""
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    cur.execute(f"""
        SELECT * FROM messages
        WHERE sender_id={p} OR receiver_id={p}
        ORDER BY id DESC
    """, (user_id, user_id))
    rows = cur.fetchall()
    conn.close()
    all_msgs = [dict(r) for r in rows]
    seen = {}
    convos = []
    for m in all_msgs:
        partner_id = m["receiver_id"] if m["sender_id"] == user_id else m["sender_id"]
        if partner_id not in seen:
            seen[partner_id] = True
            m["partner_id"] = partner_id
            m["partner_name"] = m["receiver_name"] if m["sender_id"] == user_id else m["sender_name"]
            unread = len([x for x in all_msgs if x["sender_id"] == partner_id and not x["is_read"]])
            m["unread_count"] = unread
            convos.append(m)
    return convos

def create_message(sender_id, receiver_id, body, listing_id=None, sender_name="", receiver_name="", livestock_id=None):
    conn, driver = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    p = ph(driver)
    cur.execute(f"""
        INSERT INTO messages (sender_id, receiver_id, listing_id, livestock_id, sender_name, receiver_name, body, is_read, created_at)
        VALUES ({p},{p},{p},{p},{p},{p},{p},0,{p})
    """, (sender_id, receiver_id, listing_id, livestock_id, sender_name, receiver_name, body, now))
    if driver == "sqlite":
        conn.commit()
    mid = cur.lastrowid
    conn.close()
    return get_message_by_id(mid)

def get_message_by_id(msg_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(f"SELECT * FROM messages WHERE id = {ph(driver)}", (msg_id,))
    row = cur.fetchone()
    conn.close()
    return dict(row) if row else None

def mark_messages_read(user_id, sender_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    cur.execute(f"UPDATE messages SET is_read=1 WHERE receiver_id={p} AND sender_id={p} AND is_read=0",
                (user_id, sender_id))
    if driver == "sqlite":
        conn.commit()
    conn.close()

def count_unread_messages(user_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    cur.execute(f"SELECT COUNT(*) as cnt FROM messages WHERE receiver_id={p} AND is_read=0", (user_id,))
    row = cur.fetchone()
    conn.close()
    return dict(row)["cnt"] if row else 0

# ==========================================================================
#  REVIEWS / RATINGS
# ==========================================================================

def get_reviews_for_user(user_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(f"SELECT * FROM reviews WHERE reviewee_id = {ph(driver)} ORDER BY id DESC", (user_id,))
    rows = cur.fetchall()
    conn.close()
    return [dict(r) for r in rows]

def get_avg_rating(user_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    cur.execute(f"SELECT AVG(rating) as avg_r, COUNT(*) as cnt FROM reviews WHERE reviewee_id={p}", (user_id,))
    row = cur.fetchone()
    conn.close()
    d = dict(row) if row else {"avg_r": 0, "cnt": 0}
    return {"average": round(float(d["avg_r"] or 0), 1), "count": int(d["cnt"] or 0)}

def create_review(reviewer_id, reviewee_id, rating, comment="", order_id=None, reviewer_name="", reviewee_name=""):
    conn, driver = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    p = ph(driver)
    cur.execute(f"""
        INSERT INTO reviews (reviewer_id, reviewee_id, order_id, rating, comment, reviewer_name, reviewee_name, created_at)
        VALUES ({p},{p},{p},{p},{p},{p},{p},{p})
    """, (reviewer_id, reviewee_id, order_id, int(rating), comment, reviewer_name, reviewee_name, now))
    if driver == "sqlite":
        conn.commit()
    rid = cur.lastrowid
    conn.close()
    cur2_conn, cur2_driver = get_connection()
    cur2 = cur2_conn.cursor()
    cur2.execute(f"SELECT * FROM reviews WHERE id = {ph(cur2_driver)}", (rid,))
    row = cur2.fetchone()
    cur2_conn.close()
    return dict(row) if row else None

# ==========================================================================
#  NOTIFICATIONS
# ==========================================================================

def get_notifications(user_id, unread_only=False):
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    q = f"SELECT * FROM notifications WHERE user_id={p}"
    params = [user_id]
    if unread_only:
        q += f" AND is_read=0"
    q += " ORDER BY id DESC LIMIT 50"
    cur.execute(q, params)
    rows = cur.fetchall()
    conn.close()
    return [dict(r) for r in rows]

def create_notification(user_id, kind, title, body="", link_tab=""):
    conn, driver = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    p = ph(driver)
    cur.execute(f"""
        INSERT INTO notifications (user_id, kind, title, body, link_tab, is_read, created_at)
        VALUES ({p},{p},{p},{p},{p},0,{p})
    """, (user_id, kind, title, body, link_tab, now))
    if driver == "sqlite":
        conn.commit()
    nid = cur.lastrowid
    conn.close()
    return nid

def mark_notifications_read(user_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    cur.execute(f"UPDATE notifications SET is_read=1 WHERE user_id={p} AND is_read=0", (user_id,))
    if driver == "sqlite":
        conn.commit()
    conn.close()

def count_unread_notifications(user_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    cur.execute(f"SELECT COUNT(*) as cnt FROM notifications WHERE user_id={p} AND is_read=0", (user_id,))
    row = cur.fetchone()
    conn.close()
    return dict(row)["cnt"] if row else 0

# ==========================================================================
#  COMMODITIES / REGISTERED PRODUCTS
# ==========================================================================

DEFAULT_COMMODITIES_CATALOG = [
    ("Wheat",           "Grains",     0.32),
    ("Basmati Rice",    "Grains",     0.95),
    ("Yellow Corn",    "Grains",     0.24),
    ("Organic Soybean", "Oilseeds",   0.72),
    ("Fresh Tomato",    "Vegetables", 0.42),
    ("Red Onion",       "Vegetables", 0.38),
    ("Russet Potato",   "Vegetables", 0.28),
    ("Alphonso Mango",  "Fruits",     2.85),
    ("Arabica Coffee",  "Commercial", 4.35),
    ("Cotton",          "Commercial", 1.18),
    ("Sugarcane",       "Commercial", 0.08),
    ("Cassava",         "Roots",      0.15),
    ("Groundnuts",      "Oilseeds",   0.65),
    ("Maize",           "Grains",     0.22),
    ("Avocado",         "Fruits",     1.80),
]

def ensure_default_commodities():
    """Ensure baseline market commodities exist in DB even when demo seeding is off."""
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute("SELECT LOWER(crop_name) AS low_name FROM commodities")
    existing = {dict(row).get("low_name") for row in cur.fetchall() if dict(row).get("low_name")}
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    p = ph(driver)
    inserted = False
    for name, cat, price in DEFAULT_COMMODITIES_CATALOG:
        if name.lower() in existing:
            continue
        try:
            cur.execute(
                f"INSERT INTO commodities (crop_name, category, unit, base_price, created_by, created_at) "
                f"VALUES ({p},{p},{p},{p},NULL,{p})",
                (name, cat, "kg", float(price), now)
            )
            inserted = True
        except Exception:
            pass
    if inserted and driver == "sqlite":
        conn.commit()
    conn.close()

def save_uploaded_image(filename, mime_type, raw_bytes):
    """Store an uploaded photo in the database so it persists across cloud restarts."""
    conn, driver = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    p = ph(driver)
    payload = raw_bytes if driver == "mysql" else sqlite3.Binary(raw_bytes)
    cur.execute(
        f"INSERT INTO uploaded_images (filename, mime_type, image_data, created_at) VALUES ({p},{p},{p},{p})",
        (str(filename), str(mime_type), payload, now)
    )
    if driver == "sqlite":
        conn.commit()
    conn.close()

def get_uploaded_image(filename):
    """Retrieve a stored photo blob from the database."""
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(
        f"SELECT filename, mime_type, image_data FROM uploaded_images WHERE filename = {ph(driver)}",
        (str(filename),)
    )
    row = cur.fetchone()
    conn.close()
    if not row:
        return None
    d = dict(row)
    if isinstance(d.get("image_data"), memoryview):
        d["image_data"] = bytes(d["image_data"])
    return d

def get_all_commodities():
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute("SELECT id, crop_name, crop_name AS name, category, unit, base_price AS avg_price, base_price, created_by, created_at FROM commodities ORDER BY id ASC")
    rows = cur.fetchall()
    conn.close()
    return [dict(r) for r in rows]

def get_commodity_by_name(crop_name):
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    cur.execute(
        f"SELECT id, crop_name, crop_name AS name, category, unit, base_price AS avg_price, base_price, created_by, created_at "
        f"FROM commodities WHERE LOWER(crop_name) = LOWER({p})",
        (str(crop_name or "").strip(),)
    )
    row = cur.fetchone()
    conn.close()
    return dict(row) if row else None

def register_commodity(crop_name, category="Grains", base_price=0.50, unit="kg", created_by=None):
    name = str(crop_name or "").strip()
    if not name:
        return None
    existing = get_commodity_by_name(name)
    if existing:
        return existing
    conn, driver = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    p = ph(driver)
    cur.execute(f"""
        INSERT INTO commodities (crop_name, category, unit, base_price, created_by, created_at)
        VALUES ({p},{p},{p},{p},{p},{p})
    """, (name, category or "Grains", unit or "kg", float(base_price or 0.50), created_by, now))
    if driver == "sqlite":
        conn.commit()
    conn.close()
    return get_commodity_by_name(name)


# ==========================================================================
#  LIVESTOCK LISTINGS (Cattle, Goats, Sheep, Poultry)
# ==========================================================================

def get_all_livestock(species=None, purpose=None, search=None):
    conn, driver = get_connection()
    cur = conn.cursor()
    q = "SELECT * FROM livestock_listings WHERE status = 'available'"
    params = []
    p = ph(driver)
    if species:
        q += f" AND LOWER(species) = LOWER({p})"
        params.append(species.strip())
    if purpose:
        q += f" AND LOWER(purpose) LIKE LOWER({p})"
        params.append(f"%{purpose.strip()}%")
    if search:
        term = f"%{search.strip()}%"
        q += (f" AND (LOWER(species) LIKE LOWER({p})"
              f" OR LOWER(breed) LIKE LOWER({p})"
              f" OR LOWER(title) LIKE LOWER({p})"
              f" OR LOWER(seller_name) LIKE LOWER({p})"
              f" OR LOWER(farm_name) LIKE LOWER({p})"
              f" OR LOWER(location_name) LIKE LOWER({p})"
              f" OR LOWER(purpose) LIKE LOWER({p})"
              f" OR LOWER(health_status) LIKE LOWER({p})"
              f" OR LOWER(description) LIKE LOWER({p}))")
        params.extend([term] * 9)
    q += " ORDER BY id DESC"
    cur.execute(q, params)
    rows = cur.fetchall()
    conn.close()
    return [dict(r) for r in rows]

def get_livestock_by_id(livestock_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(f"SELECT * FROM livestock_listings WHERE id = {ph(driver)}", (livestock_id,))
    row = cur.fetchone()
    conn.close()
    return dict(row) if row else None

def get_livestock_by_user(user_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(f"SELECT * FROM livestock_listings WHERE user_id = {ph(driver)} ORDER BY id DESC", (user_id,))
    rows = cur.fetchall()
    conn.close()
    return [dict(r) for r in rows]

def create_livestock(data):
    conn, driver = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    p = ph(driver)
    species = str(data.get("species", "Cattle")).strip()
    breed = str(data.get("breed", "Local Breed")).strip()
    title = str(data.get("title", "")).strip() or f"{breed} {species}"
    default_unit = "birds" if species.lower() in ("poultry", "chickens", "ducks", "turkeys", "geese", "quails") else "head"
    unit_label = str(data.get("unit_label", "")).strip() or default_unit
    cur.execute(f"""
        INSERT INTO livestock_listings (
            seller_name, farm_name, species, breed, title, age_label, sex,
            weight_kg, purpose, health_status, vaccination_details,
            quantity_head, price_kes, unit_label, location_name, latitude, longitude,
            description, status, created_at, user_id, photo_url, phone
        ) VALUES ({p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p},{p})
    """, (
        data.get("seller_name", "Producer"),
        data.get("farm_name", "Ranch / Farm"),
        species,
        breed,
        title,
        data.get("age_label", "12 months"),
        data.get("sex", "Mixed"),
        float(data.get("weight_kg", 0) or 0),
        data.get("purpose", "Dual Purpose"),
        data.get("health_status", "Vaccinated & Healthy"),
        data.get("vaccination_details", ""),
        int(data.get("quantity_head", 1) or 1),
        float(data.get("price_kes", 0) or 0),
        unit_label,
        data.get("location_name", ""),
        float(data.get("latitude", 0.0) or 0.0),
        float(data.get("longitude", 0.0) or 0.0),
        data.get("description", ""),
        "available",
        now,
        data.get("user_id"),
        data.get("photo_url", ""),
        normalize_phone(data.get("phone", "")),
    ))
    if driver == "sqlite":
        conn.commit()
    lid = cur.lastrowid
    conn.close()
    return get_livestock_by_id(lid)

def update_livestock(livestock_id, data):
    conn, driver = get_connection()
    cur = conn.cursor()
    p = ph(driver)
    fields = []
    values = []
    allowed = [
        "seller_name", "farm_name", "species", "breed", "title", "age_label",
        "sex", "weight_kg", "purpose", "health_status", "vaccination_details",
        "quantity_head", "price_kes", "unit_label", "location_name", "latitude", "longitude",
        "description", "status", "photo_url", "phone"
    ]
    for k in allowed:
        if k in data:
            val = data[k]
            if k == "phone":
                val = normalize_phone(val)
            elif k == "quantity_head":
                val = int(val)
            elif k in ("price_kes", "weight_kg", "latitude", "longitude"):
                val = float(val)
            fields.append(f"{k} = {p}")
            values.append(val)
    if not fields:
        conn.close()
        return get_livestock_by_id(livestock_id)
    values.append(livestock_id)
    cur.execute(f"UPDATE livestock_listings SET {', '.join(fields)} WHERE id = {p}", values)
    if driver == "sqlite":
        conn.commit()
    conn.close()
    return get_livestock_by_id(livestock_id)

def delete_livestock(livestock_id):
    conn, driver = get_connection()
    cur = conn.cursor()
    cur.execute(f"UPDATE livestock_listings SET status='sold' WHERE id = {ph(driver)}", (livestock_id,))
    if driver == "sqlite":
        conn.commit()
    conn.close()
