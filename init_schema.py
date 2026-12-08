"""Run schema initialization deliberately with database migration credentials."""
try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

import database

if __name__ == "__main__":
    database.init_db()
    print(f"AgriSmart schema initialized using: {database.get_active_driver()}")
