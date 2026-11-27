# AgriSmart — Smart Agricultural Marketplace with Price Analysis & Buyer Matching

**AgriSmart** is a modern agricultural commodity platform that empowers smallholders and large-scale farmers to bypass intermediary markups, obtain fair market valuation through predictive price intelligence, and automatically match with institutional enterprise buyers (food processors, supermarket chains, exporters, and wholesale aggregators).

---

## 🌟 Key Features

### 1. 📊 Predictive Commodity Price Intelligence
- **90-Day Historical Mandi & Spot Benchmarks**: Statistical time-series prices incorporating seasonal cycles, day-to-day volatility, and harvest peak supply dynamics.
- **30-Day Forward Forecast Model**: Exponential smoothing, momentum drift, and Fourier seasonal decomposition with widening confidence bands.
- **Farm-Gate to Retail Spread Monitoring**: Highlights middleman extraction margins (35% to 85%) to ensure farmers capture true market value.
- **AI Market Advisory**: Evaluates market sentiment (Bullish / Bearish / Equilibrium) and provides actionable inventory release advice.

### 2. 💡 Real-Time Fair-Price Advisor
- Evaluates producer listings on the fly using baseline spot rates, quality grades (**Grade A** +12%, **Grade B** base, **Grade C** -18%), and certified organic status (+20% to +35% premium).
- Provides immediate **Floor Price** (minimum bid), **Target Price** (optimal margin), and **Ceiling Price** (premium export benchmark) with 1-click form auto-fill.

### 3. 🎯 Multi-Variable Smart Buyer Matchmaking Engine
Evaluates every buyer-seller pairing across 5 critical dimensions (0–100 total score):
1. **Crop & Variety Alignment (30 pts)**: Exact commodity taxonomy compatibility.
2. **Price Competitiveness & Budget Fit (25 pts)**: Farmer asking price vs. buyer maximum budget tolerance.
3. **Logistics & Geographic Proximity (15 pts)**: Haversine great-circle distance, freight cost calculation ($0.12/ton-km), and transit freshness penalties.
4. **Quality Grade Compliance (15 pts)**: Produce grade meets or exceeds commercial buyer standards.
5. **Volume Fulfillment (15 pts)**: Capacity ratio fulfillment and micro-batch aggregation.

### 4. 🗄️ XAMPP MySQL & SQLite Dual Database Support
- Connects automatically to **XAMPP MySQL** (`localhost:3306`, user: `root`, password: ``, database: `agrismart_db`).
- Seamless automatic fallback to local SQLite (`agri_marketplace.db`) if MySQL is offline.

---

## 🏗️ Project Structure

```
agri-smart-marketplace/
├── .vscode/               # VS Code tasks, debugging configs & extensions
├── static/
│   ├── app.js             # Frontend JavaScript (API client, charts, interactive state)
│   ├── index.html         # Responsive Single Page Application UI
│   ├── styles.css         # Styling & visual enhancements
│   └── AgriSmart_User_Guide.pdf
├── app.py                 # Flask 3.x web application & REST API
├── database.py            # Unified Database driver (XAMPP MySQL + SQLite fallback)
├── matching_engine.py     # 5-factor scoring & freight calculations
├── price_engine.py        # Time-series simulation & fair-price model
├── seed_data.py           # Seed dataset (10 listings & 8 enterprise buyers)
├── requirements.txt       # Clean dependencies (flask, flask-cors, pymysql)
├── start_app.bat          # Standalone 1-click Windows launcher
└── README.md
```

---

## 🚀 How to Run the App (No Antigravity Needed)

### Option 1: Double-Click from Desktop or Folder
1. Double-click the **`Start AgriSmart.bat`** file on your Desktop or in the project directory:
   `C:\Users\User\.gemini\antigravity\scratch\agri-smart-marketplace\start_app.bat`
2. It automatically checks and starts XAMPP MySQL, launches the Flask server, and opens your browser to:
   **`http://127.0.0.1:5000`**

### Option 2: Run in Visual Studio Code
1. Open the project folder in VS Code:
   `C:\Users\User\.gemini\antigravity\scratch\agri-smart-marketplace`
2. Press **`F5`** (or click **Run & Debug** > **🚀 Run AgriSmart (Flask)**).
3. The server starts immediately in your integrated terminal on port 5000.

### Option 3: Command Line
```powershell
cd "C:\Users\User\.gemini\antigravity\scratch\agri-smart-marketplace"
.\.venv\Scripts\python.exe app.py
```

---

## 🔐 Demo Credentials

| Role | Username | Password | Access Details |
| :--- | :--- | :--- | :--- |
| **Farmer** | `farmer` | `farmer123` | Producer Portal, Commodity Price Intel, Fair-Price Advisor |
| **Buyer** | `buyer` | `buyer123` | Enterprise Procurement, Supply Tender, Matching Engine |

---

## 🛠️ VS Code Recommended Extensions
- **Python** (`ms-python.python`)
- **Pylance** (`ms-python.vscode-pylance`)
- **Live Server** (`ritwickdey.liveserver`)
- **Database Client** (`cweijan.vscode-database-client2`) — for direct MySQL & SQLite inspection
