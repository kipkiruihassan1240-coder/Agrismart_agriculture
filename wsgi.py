"""Production WSGI entry point. Configure environment variables before import."""
from app import app

if __name__ == "__main__":
    app.run()
