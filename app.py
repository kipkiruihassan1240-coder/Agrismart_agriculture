"""
AgriSmart Marketplace — Complete Flask Backend
==============================================
- Runs on 0.0.0.0:5000 (accessible on WiFi to classmates & lecturers)
- Connects to XAMPP MySQL (agrismart_db) with SQLite auto-fallback
- Full REST API: auth, listings, buyers, orders, matchmaker, pricing
- Auto-starts MySQL if XAMPP is installed
- Works 100% without Antigravity open
"""

import os, re, sys, socket, time, subprocess, uuid, hmac, hashlib, secrets
from functools import wraps
from datetime import datetime
from flask import Flask, request, jsonify, send_from_directory, Response
from flask_cors import CORS
from werkzeug.utils import secure_filename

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
app.config["MAX_CONTENT_LENGTH"] = 10 * 1024 * 1024  # 10 MB upload cap
CORS(app, resources={r"/*": {"origins": "*"}})

@app.errorhandler(413)
def request_entity_too_large(_err):
    return jsonify({"detail": "Uploaded file is too large (max 10 MB)."}), 413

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

ensure_mysql_running()

# ── Init database & seed demo data ────────────────────────────────────────
database.init_db()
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
        '<rect width="64" height="64" rx="14" fill="#059669"/>'
        '<path d="M32 14c-8 4-14 12-14 22 0 7 5 13 14 14 9-1 14-7 14-14 0-10-6-18-14-22z" fill="#d1fae5"/>'
        '<path d="M32 22v26" stroke="#065f46" stroke-width="3" stroke-linecap="round"/>'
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
    ext = f.filename.rsplit(".", 1)[-1].lower() if "." in f.filename else ""
    if ext not in ALLOWED_EXT:
        return jsonify({"detail": f"File type '.{ext}' not allowed. Use JPG, PNG, WebP or GIF."}), 400
    fname = f"{uuid.uuid4().hex}.{ext}"
    save_path = os.path.join(UPLOAD_DIR, fname)
    f.save(save_path)
    url = f"/static/uploads/{fname}"
    return jsonify({"url": url, "filename": fname}), 200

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
    db_desc = ("XAMPP MySQL (agrismart_db)"
               if driver == "mysql"
               else "Local SQLite (agri_marketplace.db)")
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

_SECRET_FILE = os.path.join(BASE_DIR, ".auth_secret")
if os.path.exists(_SECRET_FILE):
    with open(_SECRET_FILE, "r", encoding="utf-8") as _sf:
        _AUTH_SECRET = _sf.read().strip()
else:
    _AUTH_SECRET = secrets.token_hex(32)
    with open(_SECRET_FILE, "w", encoding="utf-8") as _sf:
        _sf.write(_AUTH_SECRET)

def create_auth_token(user):
    payload = f"{user['id']}:{user['username']}:{user['role']}"
    sig = hmac.new(_AUTH_SECRET.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()[:32]
    return f"agri_{user['id']}_{user['role']}_{sig}"

def verify_auth_token(token):
    if not token or not token.startswith("agri_"):
        return None
    parts = token.split("_", 3)
    if len(parts) != 4:
        return None
    _, uid_str, _role, sig = parts
    try:
        uid = int(uid_str)
    except ValueError:
        return None
    user = database.get_user_by_id(uid)
    if not user:
        return None
    payload = f"{user['id']}:{user['username']}:{user['role']}"
    expected = hmac.new(_AUTH_SECRET.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()[:32]
    if not hmac.compare_digest(sig, expected):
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

def validate_phone_input(raw, required=False):
    s = str(raw or "").strip()
    if not s:
        return "Phone number is required." if required else None
    if re.search(r"[A-Za-z]", s):
        return "Phone number must not include letters."
    if re.search(r"[^\d\s+\-()]", s):
        return "Phone number contains invalid characters. Use digits only (e.g. 0712345678 or +254712345678)."
    digits = re.sub(r"\D", "", s)
    if len(digits) < 9 or len(digits) > 15:
        return "Phone number must be between 9 and 15 digits."
    return None

@app.route("/api/auth/register", methods=["POST"])
def auth_register():
    data = request.get_json(force=True, silent=True) or {}
    username    = str(data.get("username",    "")).strip()
    password    = str(data.get("password",    "")).strip()
    full_name   = str(data.get("full_name",   "")).strip()
    role        = str(data.get("role",        "farmer")).strip().lower()
    entity_name = str(data.get("entity_name", "")).strip()
    location    = str(data.get("location_name","")).strip()
    phone_raw   = str(data.get("phone",       "")).strip()

    if not username or not password or not full_name:
        return jsonify({"detail": "username, password, and full_name are required."}), 400
    if len(password) < 4:
        return jsonify({"detail": "Password must be at least 4 characters."}), 400
    phone_err = validate_phone_input(phone_raw, required=False)
    if phone_err:
        return jsonify({"detail": phone_err}), 400
    if role not in ("farmer", "buyer"):
        role = "farmer"

    if database.get_user_by_username(username):
        return jsonify({"detail": f"Username '{username}' already taken."}), 400

    user = database.create_user(
        username=username, password=password, full_name=full_name,
        role=role, entity_name=entity_name, location_name=location,
        phone=database.normalize_phone(phone_raw),
        email=data.get("email", "")
    )
    resp = dict(user)
    resp.pop("password_hash", None)
    resp["token"] = create_auth_token(user)
    return jsonify(resp), 201

@app.route("/api/auth/login", methods=["POST"])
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
        return jsonify({"detail": f"User '{username}' not found. Please register first."}), 404
    if not database.verify_password(password, user["password_hash"]):
        return jsonify({"detail": "Incorrect password."}), 401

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

def _enrich_order(order):
    if not order:
        return order
    if not order.get("farmer_user_id"):
        order["farmer_user_id"] = _default_user_id("farmer", 1)
    if not order.get("buyer_user_id"):
        order["buyer_user_id"] = _default_user_id("buyer", 2)
    return order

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
        phone_err = validate_phone_input(data.get("phone", ""), required=False)
        if phone_err:
            return jsonify({"detail": phone_err}), 400
        if not data.get("category"):
            existing_comm = database.get_commodity_by_name(crop)
            data["category"] = (existing_comm["category"] if existing_comm else CROP_CATEGORY_MAP.get(crop.lower(), "Grains"))
        if not data.get("user_id"):
            data["user_id"] = request.current_user["id"]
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

    if request.method == "DELETE":
        database.delete_listing(listing_id)
        return jsonify({"detail": "Listing deleted.", "id": listing_id}), 200

    if request.method == "PUT":
        data    = request.get_json(force=True, silent=True) or {}
        updated = database.update_listing(listing_id, data)
        return jsonify(_enrich_listing(updated)), 200

    return jsonify(_enrich_listing(listing))

@app.route("/api/listings/<int:listing_id>/matches")
@require_auth
def listing_matches(listing_id):
    listing = database.get_listing_by_id(listing_id)
    if not listing:
        return jsonify({"detail": "Listing not found"}), 404
    buyers  = database.get_all_buyers(crop=listing.get("crop_name"))
    matches = matching_engine.matching_engine.find_matches_for_listing(listing, buyers)
    return jsonify(matches)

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
        phone_err = validate_phone_input(data.get("phone", ""), required=False)
        if phone_err:
            return jsonify({"detail": phone_err}), 400
        if not data.get("user_id"):
            data["user_id"] = request.current_user["id"]
        created = database.create_buyer(data)
        return jsonify(created), 201

    crop  = request.args.get("crop")
    items = database.get_all_buyers(crop=crop)
    return jsonify(items)

@app.route("/api/buyers/<int:buyer_id>", methods=["GET", "PUT", "DELETE"])
@require_auth
def buyer_detail(buyer_id):
    buyer = database.get_buyer_by_id(buyer_id)
    if not buyer:
        return jsonify({"detail": f"Buyer #{buyer_id} not found."}), 404

    if request.method == "DELETE":
        database.delete_buyer(buyer_id)
        return jsonify({"detail": "Buyer tender deleted.", "id": buyer_id}), 200

    if request.method == "PUT":
        data    = request.get_json(force=True, silent=True) or {}
        updated = database.update_buyer(buyer_id, data)
        return jsonify(updated), 200

    return jsonify(buyer)

@app.route("/api/buyers/<int:buyer_id>/matches")
@require_auth
def buyer_matches(buyer_id):
    buyer = database.get_buyer_by_id(buyer_id)
    if not buyer:
        return jsonify({"detail": "Buyer not found"}), 404
    listings = database.get_all_listings(crop=buyer.get("crop_name"))
    matches  = matching_engine.matching_engine.find_matches_for_buyer(buyer, listings)
    return jsonify(matches)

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
                    "buyer":     byr,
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
                    "listing": listing, "buyer": buyer})

# ==========================================================================
#  ORDERS & CONTRACTS
# ==========================================================================

@app.route("/api/orders", methods=["GET"])
@require_auth
def orders_list():
    user_id = request.args.get("user_id", type=int)
    orders  = database.get_all_orders(user_id=user_id)
    return jsonify([_enrich_order(o) for o in orders])

@app.route("/api/orders/<int:order_id>", methods=["GET"])
@require_auth
def order_detail(order_id):
    order = database.get_order_by_id(order_id)
    if not order:
        return jsonify({"detail": f"Order #{order_id} not found"}), 404
    return jsonify(_enrich_order(order))

@app.route("/api/orders/confirm", methods=["POST"])
@require_auth
def confirm_order():
    data       = request.get_json(force=True, silent=True) or {}
    listing_id = data.get("listing_id") or request.args.get("listing_id")
    buyer_id   = data.get("buyer_id")   or request.args.get("buyer_id")
    qty        = data.get("agreed_quantity_kg")
    price      = data.get("agreed_price_per_kg")
    user_id    = data.get("user_id")
    custom_buyer_name = str(data.get("buyer_name", "")).strip()

    if not listing_id:
        return jsonify({"detail": "listing_id is required"}), 400

    listing = database.get_listing_by_id(int(listing_id))
    if not listing:
        return jsonify({"detail": f"Listing #{listing_id} not found"}), 404
    if listing.get("status") != "available" or float(listing.get("quantity_kg", 0)) <= 0:
        return jsonify({"detail": "This produce batch is no longer available."}), 400

    # Resolve buyer
    buyer = None
    if buyer_id:
        buyer = database.get_buyer_by_id(int(buyer_id))
    if not buyer:
        candidates = database.get_all_buyers(crop=listing.get("crop_name"))
        buyer = candidates[0] if candidates else None

    b_id       = buyer["id"]          if buyer else 1
    buyer_name = custom_buyer_name or (buyer["buyer_name"] if buyer else "Open Market Buyer")
    dist_km    = 50.0

    if buyer:
        _, breakdown = matching_engine.matching_engine.evaluate_pair(listing, buyer)
        dist_km = breakdown.get("distance_km", 50.0)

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
    resp = dict(user)
    resp.pop("password_hash", None)
    return jsonify(resp)

@app.route("/api/users/<int:user_id>/listings")
@require_auth
def user_listings(user_id):
    items = database.get_listings_by_user(user_id)
    return jsonify([_enrich_listing(x) for x in items])

@app.route("/api/users/<int:user_id>/buyers")
@require_auth
def user_buyers(user_id):
    items = database.get_buyers_by_user(user_id)
    return jsonify(items)

@app.route("/api/users/<int:user_id>/orders")
@require_auth
def user_orders(user_id):
    orders = database.get_all_orders(user_id=user_id)
    return jsonify([_enrich_order(o) for o in orders])

# ==========================================================================
#  DASHBOARD STATS
# ==========================================================================

@app.route("/api/stats")
@require_auth
def dashboard_stats():
    listings = database.get_all_listings()
    buyers   = database.get_all_buyers()
    orders   = database.get_all_orders()

    total_value      = sum(float(o.get("total_value", 0)) for o in orders)
    total_volume     = sum(float(l.get("quantity_kg", 0)) for l in listings)
    active_contracts = len([o for o in orders if o.get("status") == "contract_confirmed"])
    crops_set        = set(l.get("crop_name","") for l in listings)

    return jsonify({
        "total_listings":     len(listings),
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
    user_id = request.args.get("user_id", type=int)
    other_id = request.args.get("other_id", type=int)
    listing_id = request.args.get("listing_id", type=int)
    if not user_id:
        return jsonify({"detail": "user_id is required"}), 400
    msgs = database.get_messages(user_id, other_id=other_id, listing_id=listing_id)
    return jsonify(msgs)

@app.route("/api/messages/conversations", methods=["GET"])
@require_auth
def conversations_list():
    user_id = request.args.get("user_id", type=int)
    if not user_id:
        return jsonify({"detail": "user_id required"}), 400
    convos = database.get_conversations(user_id)
    return jsonify(convos)

@app.route("/api/messages", methods=["POST"])
@require_auth
def send_message_endpoint():
    data = request.get_json(force=True, silent=True) or {}
    sender_id = data.get("sender_id")
    receiver_id = data.get("receiver_id")
    body = str(data.get("body", "")).strip()
    if not sender_id or not receiver_id or not body:
        return jsonify({"detail": "sender_id, receiver_id, and body required"}), 400
    sender = database.get_user_by_id(int(sender_id))
    receiver = database.get_user_by_id(int(receiver_id))
    sender_name = sender["full_name"] if sender else "User"
    receiver_name = receiver["full_name"] if receiver else "User"
    msg = database.create_message(
        int(sender_id), int(receiver_id), body,
        listing_id=data.get("listing_id"),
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
    user_id = data.get("user_id")
    sender_id = data.get("sender_id")
    if user_id and sender_id:
        database.mark_messages_read(int(user_id), int(sender_id))
    return jsonify({"ok": True})

@app.route("/api/messages/unread-count", methods=["GET"])
@require_auth
def unread_count():
    user_id = request.args.get("user_id", type=int)
    if not user_id:
        return jsonify({"count": 0})
    return jsonify({"count": database.count_unread_messages(user_id)})

# ==========================================================================
#  REVIEWS / RATINGS
# ==========================================================================

@app.route("/api/reviews", methods=["GET"])
@require_auth
def reviews_list():
    user_id = request.args.get("user_id", type=int)
    if not user_id:
        return jsonify([])
    return jsonify(database.get_reviews_for_user(user_id))

@app.route("/api/reviews", methods=["POST"])
@require_auth
def create_review():
    data = request.get_json(force=True, silent=True) or {}
    reviewer_id = data.get("reviewer_id")
    reviewee_id = data.get("reviewee_id")
    rating = data.get("rating", 5)
    comment = str(data.get("comment", "")).strip()
    order_id = data.get("order_id")
    if not reviewer_id or not reviewee_id:
        return jsonify({"detail": "reviewer_id and reviewee_id required"}), 400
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
    user_id = request.args.get("user_id", type=int)
    unread = request.args.get("unread_only", "false").lower() in ("1","true","yes")
    if not user_id:
        return jsonify([])
    return jsonify(database.get_notifications(user_id, unread_only=unread))

@app.route("/api/notifications/read", methods=["POST"])
@require_auth
def mark_notifs_read():
    data = request.get_json(force=True, silent=True) or {}
    user_id = data.get("user_id")
    if user_id:
        database.mark_notifications_read(int(user_id))
    return jsonify({"ok": True})

@app.route("/api/notifications/count", methods=["GET"])
@require_auth
def notif_count():
    user_id = request.args.get("user_id", type=int)
    if not user_id:
        return jsonify({"count": 0})
    return jsonify({"count": database.count_unread_notifications(user_id)})

# ==========================================================================
#  MAIN ENTRY POINT
# ==========================================================================

if __name__ == "__main__":
    PORT   = int(os.environ.get("PORT", 5000))
    HOST   = "0.0.0.0"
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
