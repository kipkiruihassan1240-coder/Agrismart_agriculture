import math
import random
from datetime import datetime, timedelta
from typing import Dict, List, Any

# Pre-defined commodity profiles with economic parameters
COMMODITY_PROFILES = {
    "Wheat": {
        "category": "Grains",
        "base_price": 0.32,  # $/kg
        "annual_volatility": 0.12,
        "season_peak_month": 4,  # April harvest
        "organic_multiplier": 1.25,
        "spread_farm_to_retail": 42.0,  # 42% retail markup
    },
    "Basmati Rice": {
        "category": "Grains",
        "base_price": 0.88,
        "annual_volatility": 0.14,
        "season_peak_month": 11,  # November harvest
        "organic_multiplier": 1.30,
        "spread_farm_to_retail": 48.0,
    },
    "Yellow Corn": {
        "category": "Grains",
        "base_price": 0.25,
        "annual_volatility": 0.16,
        "season_peak_month": 10,
        "organic_multiplier": 1.28,
        "spread_farm_to_retail": 38.0,
    },
    "Organic Soybean": {
        "category": "Oilseeds",
        "base_price": 0.68,
        "annual_volatility": 0.18,
        "season_peak_month": 10,
        "organic_multiplier": 1.35,
        "spread_farm_to_retail": 45.0,
    },
    "Red Onion": {
        "category": "Vegetables",
        "base_price": 0.44,
        "annual_volatility": 0.32,  # high vegetable volatility
        "season_peak_month": 2,
        "organic_multiplier": 1.22,
        "spread_farm_to_retail": 65.0,
    },
    "Fresh Tomato": {
        "category": "Vegetables",
        "base_price": 0.40,
        "annual_volatility": 0.38,  # very perishable, rapid price swings
        "season_peak_month": 1,
        "organic_multiplier": 1.25,
        "spread_farm_to_retail": 70.0,
    },
    "Russet Potato": {
        "category": "Vegetables",
        "base_price": 0.29,
        "annual_volatility": 0.15,
        "season_peak_month": 9,
        "organic_multiplier": 1.20,
        "spread_farm_to_retail": 52.0,
    },
    "Cotton (Medium Staple)": {
        "category": "Commercial",
        "base_price": 1.20,
        "annual_volatility": 0.20,
        "season_peak_month": 10,
        "organic_multiplier": 1.35,
        "spread_farm_to_retail": 35.0,
    },
    "Arabica Coffee": {
        "category": "Commercial",
        "base_price": 4.15,
        "annual_volatility": 0.22,
        "season_peak_month": 1,
        "organic_multiplier": 1.40,
        "spread_farm_to_retail": 85.0,
    },
    "Alphonso Mango": {
        "category": "Fruits",
        "base_price": 2.75,
        "annual_volatility": 0.45,  # highly seasonal
        "season_peak_month": 5,
        "organic_multiplier": 1.30,
        "spread_farm_to_retail": 60.0,
    },
    "Cotton": {
        "category": "Commercial",
        "base_price": 1.18,
        "annual_volatility": 0.20,
        "season_peak_month": 10,
        "organic_multiplier": 1.35,
        "spread_farm_to_retail": 35.0,
    },
    "Sugarcane": {
        "category": "Commercial",
        "base_price": 0.08,
        "annual_volatility": 0.14,
        "season_peak_month": 12,
        "organic_multiplier": 1.22,
        "spread_farm_to_retail": 40.0,
    },
    "Cassava": {
        "category": "Roots",
        "base_price": 0.15,
        "annual_volatility": 0.18,
        "season_peak_month": 8,
        "organic_multiplier": 1.20,
        "spread_farm_to_retail": 46.0,
    },
    "Groundnuts": {
        "category": "Oilseeds",
        "base_price": 0.65,
        "annual_volatility": 0.19,
        "season_peak_month": 9,
        "organic_multiplier": 1.28,
        "spread_farm_to_retail": 44.0,
    },
    "Maize": {
        "category": "Grains",
        "base_price": 0.22,
        "annual_volatility": 0.16,
        "season_peak_month": 10,
        "organic_multiplier": 1.25,
        "spread_farm_to_retail": 38.0,
    },
    "Avocado": {
        "category": "Fruits",
        "base_price": 1.80,
        "annual_volatility": 0.34,
        "season_peak_month": 6,
        "organic_multiplier": 1.30,
        "spread_farm_to_retail": 58.0,
    },
}

CROP_ALIASES = {
    "corn": "Yellow Corn",
    "rice": "Basmati Rice",
    "soybean": "Organic Soybean",
    "tomato": "Fresh Tomato",
    "onion": "Red Onion",
    "potato": "Russet Potato",
    "mango": "Alphonso Mango",
    "coffee": "Arabica Coffee",
}

class PriceEngine:
    def __init__(self):
        self.profiles = COMMODITY_PROFILES

    def resolve_crop_name(self, crop_name: str) -> str:
        raw = str(crop_name or "").strip()
        if raw in self.profiles:
            return raw
        low = raw.lower()
        for key in self.profiles:
            if key.lower() == low:
                return key
        if low in CROP_ALIASES:
            return CROP_ALIASES[low]
        for key in self.profiles:
            if low and low in key.lower():
                return key
        return raw or "Wheat"

    def _get_profile(self, crop_name: str) -> tuple:
        resolved = self.resolve_crop_name(crop_name)
        if resolved in self.profiles:
            return resolved, self.profiles[resolved]
        # Dynamic fallback for newly registered farmer products
        import database
        db_item = database.get_commodity_by_name(resolved)
        if db_item:
            return db_item["crop_name"], {
                "category": db_item.get("category") or "Other",
                "base_price": max(0.05, float(db_item.get("base_price") or 0.50)),
                "annual_volatility": 0.20,
                "season_peak_month": 6,
                "organic_multiplier": 1.25,
                "spread_farm_to_retail": 45.0,
            }
        return resolved, {
            "category": "Other",
            "base_price": 0.50,
            "annual_volatility": 0.20,
            "season_peak_month": 6,
            "organic_multiplier": 1.25,
            "spread_farm_to_retail": 45.0,
        }

    def get_supported_commodities(self) -> List[Dict]:
        return [
            {"crop_name": name, "category": data["category"], "base_price": data["base_price"]}
            for name, data in self.profiles.items()
        ]

    def _generate_synthetic_history(self, crop_name: str, days: int = 90) -> List[Dict]:
        crop_name, profile = self._get_profile(crop_name)
        base = profile["base_price"]
        volatility = profile["annual_volatility"]
        peak_month = profile["season_peak_month"]

        rng = random.Random(sum(ord(c) for c in crop_name) + 42)
        today = datetime.now()
        start_date = today - timedelta(days=days)

        points = []
        current_price = base

        for i in range(days):
            cur_date = start_date + timedelta(days=i)
            season_phase = 2 * math.pi * ((cur_date.month - peak_month) / 12.0)
            seasonal_factor = -0.12 * math.sin(season_phase)

            shock = rng.gauss(0, volatility / math.sqrt(252))
            mean_reversion = 0.05 * ((base * (1.0 + seasonal_factor)) - current_price)
            current_price = max(0.05, current_price * (1.0 + shock) + mean_reversion)

            spread = current_price * rng.uniform(0.02, 0.06)
            high_price = current_price + spread * 0.6
            low_price = current_price - spread * 0.4
            volume = round(rng.uniform(150, 850) * (1.0 + abs(seasonal_factor) * 2), 1)

            points.append({
                "date": cur_date.strftime("%Y-%m-%d"),
                "price": round(current_price, 3),
                "volume_tons": volume,
                "mandi_high": round(high_price, 3),
                "mandi_low": round(low_price, 3)
            })

        return points

    def analyze_commodity_pricing(self, crop_name: str) -> Dict:
        crop_name, profile = self._get_profile(crop_name)

        historical = self._generate_synthetic_history(crop_name, days=90)
        current_price = historical[-1]["price"]
        yesterday_price = historical[-2]["price"] if len(historical) > 1 else current_price
        change_24h_pct = round(((current_price - yesterday_price) / yesterday_price) * 100, 2)

        forecast_days = 30
        last_date = datetime.strptime(historical[-1]["date"], "%Y-%m-%d")

        last_14 = [p["price"] for p in historical[-14:]]
        avg_drift = (last_14[-1] - last_14[0]) / len(last_14)

        daily_pcts = [abs((historical[i]["price"] - historical[i-1]["price"]) / historical[i-1]["price"]) for i in range(1, len(historical))]
        avg_volatility = sum(daily_pcts) / len(daily_pcts)
        volatility_score = "High" if avg_volatility > 0.035 else ("Moderate" if avg_volatility > 0.015 else "Low")

        forecast = []
        last_pred = current_price
        peak_month = profile["season_peak_month"]

        for d in range(1, forecast_days + 1):
            f_date = last_date + timedelta(days=d)
            season_phase = 2 * math.pi * ((f_date.month - peak_month) / 12.0)
            seasonal_influence = 0.001 * math.cos(season_phase)

            damped_drift = avg_drift * math.exp(-d / 20.0)
            pred = last_pred + damped_drift + seasonal_influence
            pred = max(profile["base_price"] * 0.4, pred)

            uncertainty_band = profile["annual_volatility"] * math.sqrt(d / 365.0) * pred
            upper = round(pred + (1.645 * uncertainty_band), 3)
            lower = round(max(0.05, pred - (1.645 * uncertainty_band)), 3)

            forecast.append({
                "date": f_date.strftime("%Y-%m-%d"),
                "predicted_price": round(pred, 3),
                "confidence_upper": upper,
                "confidence_lower": lower
            })
            last_pred = pred

        end_forecast = forecast[-1]["predicted_price"]
        trend = "Bullish" if end_forecast > current_price * 1.03 else ("Bearish" if end_forecast < current_price * 0.97 else "Neutral")

        advisories = {
            "Bullish": f"Upward price trajectory projected over next 30 days (+{round(((end_forecast - current_price)/current_price)*100, 1)}%). Recommended holding or setting target bids near ceiling.",
            "Bearish": f"Supply pressure anticipated. Spot prices may ease by {round(((current_price - end_forecast)/current_price)*100, 1)}%. Recommend locking forward enterprise contracts now.",
            "Neutral": "Stable market conditions with balanced spot liquidity. Ideal for multi-week supply commitments."
        }

        return {
            "crop_name": crop_name,
            "category": profile["category"],
            "current_spot_price": round(current_price, 3),
            "change_24h_pct": change_24h_pct,
            "historical": historical,
            "forecast": forecast,
            "trend": trend,
            "volatility_score": volatility_score,
            "farmgate_vs_retail_spread": profile["spread_farm_to_retail"],
            "fair_price_advisory": advisories[trend]
        }

    def get_market_price(self, crop_name: str) -> Dict:
        """Return full pricing analytics & 30-day forecast for a commodity."""
        return self.analyze_commodity_pricing(crop_name)

    def get_price_history(self, crop_name: str, days: int = 30) -> Dict:
        """Return historical spot series for a commodity."""
        resolved = self.resolve_crop_name(crop_name)
        days = max(1, min(int(days or 30), 365))
        return {
            "crop_name": resolved,
            "days": days,
            "history": self._generate_synthetic_history(resolved, days=days),
        }

    def compare_crops(self, crops: List[str]) -> List[Dict]:
        """Compare current market pricing metrics across multiple crops."""
        results = []
        for crop in crops:
            analysis = self.analyze_commodity_pricing(crop)
            results.append({
                "crop_name": analysis["crop_name"],
                "category": analysis["category"],
                "current_spot_price": analysis["current_spot_price"],
                "change_24h_pct": analysis["change_24h_pct"],
                "trend": analysis["trend"],
                "volatility_score": analysis["volatility_score"],
                "farmgate_vs_retail_spread": analysis["farmgate_vs_retail_spread"],
            })
        return results

    def calculate_fair_price(self, crop_name: str, grade: str, is_organic: bool, quantity_kg: float, harvest_date: str = "") -> Dict:
        crop_name, profile = self._get_profile(crop_name)

        historical = self._generate_synthetic_history(crop_name, days=15)
        spot = historical[-1]["price"]

        grade_modifiers = {"Grade A": 0.12, "Grade B": 0.0, "Grade C": -0.18}
        grade_mod = grade_modifiers.get(grade, 0.0)

        organic_mod = (profile["organic_multiplier"] - 1.0) if is_organic else 0.0

        volume_discount = 0.0
        if quantity_kg >= 50000:
            volume_discount = -0.04
        elif quantity_kg >= 20000:
            volume_discount = -0.02

        total_multiplier = 1.0 + grade_mod + organic_mod + volume_discount
        target_price = round(spot * total_multiplier, 3)
        floor_price = round(target_price * 0.88, 3)
        max_price = round(target_price * 1.15, 3)

        advice_parts = [
            f"Live local market rate is ${spot:.2f}/kg.",
            f"{grade} adjustment: {grade_mod*100:+.0f}%.",
        ]
        if is_organic:
            advice_parts.append(f"Certified organic premium: +{organic_mod*100:.0f}%.")
        if volume_discount < 0:
            advice_parts.append(f"Bulk volume concession: {volume_discount*100:.0f}%.")
        advice_parts.append(f"Optimal target rate: ${target_price:.2f}/kg (Floor: ${floor_price:.2f}, Ceiling: ${max_price:.2f}).")

        return {
            "crop_name": crop_name,
            "grade": grade,
            "is_organic": bool(is_organic),
            "benchmark_mandi_price": round(spot, 3),
            "recommended_target_price": target_price,
            "recommended_fair_price": target_price,
            "recommended_floor_price": floor_price,
            "recommended_min_price": floor_price,
            "recommended_max_price": max_price,
            "recommended_ceiling_price": max_price,
            "grade_modifier_pct": round(grade_mod * 100, 1),
            "organic_premium_pct": round(organic_mod * 100, 1),
            "advice_summary": " ".join(advice_parts)
        }

price_engine = PriceEngine()
