"""Re-seed demo accounts and verify they work."""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import database

database.init_db()

DEMO_USERS = [
    {"username":"farmer","password":"farmer123","full_name":"Demo Farmer","role":"farmer","entity_name":"Demo Farm","location_name":"Nairobi, Kenya"},
    {"username":"buyer", "password":"buyer123", "full_name":"Demo Buyer", "role":"buyer", "entity_name":"Demo Procurement Ltd","location_name":"Mombasa, Kenya"},
    {"username":"admin", "password":"admin123", "full_name":"Admin User", "role":"admin", "entity_name":"AgriSmart HQ","location_name":"Nairobi, Kenya"},
    {"username":"lecturer","password":"lecture123","full_name":"Lecturer Account","role":"buyer","entity_name":"University","location_name":"Nairobi, Kenya"},
]

for u in DEMO_USERS:
    existing = database.get_user_by_username(u["username"])
    if existing:
        # Verify password works
        ok = database.verify_password(u["password"], existing["password_hash"])
        print(f"  User '{u['username']}' already exists. Password OK: {ok}")
        if not ok:
            # Fix: update password hash
            conn, driver = database.get_connection()
            cur = conn.cursor()
            p = database.ph(driver)
            new_hash = database.hash_password(u["password"])
            cur.execute(f"UPDATE users SET password_hash={p} WHERE username={p}", (new_hash, u["username"]))
            if driver == "sqlite": conn.commit()
            conn.close()
            print(f"    -> Password hash updated for '{u['username']}'")
    else:
        created = database.create_user(**u)
        print(f"  Created: {u['username']} (id={created['id']})")

print()
print("Verifying logins:")
for u in DEMO_USERS:
    user = database.get_user_by_username(u["username"])
    ok = database.verify_password(u["password"], user["password_hash"]) if user else False
    print(f"  {u['username']:12} / {u['password']:12}  -> {'OK' if ok else 'FAIL'}")
