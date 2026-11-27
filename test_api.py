import urllib.request, json

BASE = "http://127.0.0.1:5000"
TOKEN = ""

def post(path, data, token=None):
    body = json.dumps(data).encode()
    headers = {"Content-Type": "application/json"}
    tok = token or TOKEN
    if tok:
        headers["Authorization"] = f"Bearer {tok}"
    req = urllib.request.Request(f"{BASE}{path}", data=body, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=5) as r:
        return json.loads(r.read())

def get(path, token=None):
    headers = {}
    tok = token or TOKEN
    if tok:
        headers["Authorization"] = f"Bearer {tok}"
    req = urllib.request.Request(f"{BASE}{path}", headers=headers, method="GET")
    with urllib.request.urlopen(req, timeout=5) as r:
        return json.loads(r.read())

print("=" * 55)
print("  AgriSmart Backend — Full API Test")
print("=" * 55)

# 1. System status (public)
s = get("/api/system/status")
print(f"[1] Status  : {s['status']} | DB: {s['database_description']}")

# 2. Network info (public)
n = get("/api/network-info")
print(f"[2] Network : {n['network_url']}")

# 3. Login farmer & buyer
u = post("/api/auth/login", {"username":"farmer","password":"farmer123"})
TOKEN = u.get("token", "")
print(f"[3] Farmer Login: {u.get('full_name','')} ({u.get('role','')}) token={TOKEN[:20]}...")

u2 = post("/api/auth/login", {"username":"buyer","password":"buyer123"})
print(f"[4] Buyer Login : {u2.get('full_name','')} ({u2.get('role','')})")

# 4. Stats (authenticated)
st = get("/api/stats")
print(f"[5] Stats   : {st['total_listings']} listings, {st['total_buyers']} buyers, {st['total_orders']} orders")

# 6. Listings
lst = get("/api/listings?limit=3")
print(f"[6] Listings: {len(lst)} returned — first: {lst[0]['crop_name']} @ ${lst[0]['unit_price']}/kg")

# 7. Buyers
byr = get("/api/buyers")
print(f"[7] Buyers  : {len(byr)} open tenders — first: {byr[0]['buyer_name']}")

# 8. Orders
ord_ = get("/api/orders")
print(f"[8] Orders  : {len(ord_)} total")

# 9. Matchmaker
top = get("/api/matchmaker/top-matches")
print(f"[9] Matches : {len(top)} pairs — top score: {top[0]['score']} ({top[0]['listing']['crop_name']})")

# 10. Commodities
c = get("/api/commodities")
print(f"[10] Commodities: {len(c)} types")

print("=" * 55)
print("  ALL TESTS PASSED! Backend is working perfectly.")
print("=" * 55)
