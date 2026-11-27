import math
from typing import List, Tuple, Dict, Any

def haversine_distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Computes great-circle distance between two GPS coordinates in kilometers."""
    R = 6371.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    delta_phi = math.radians(lat2 - lat1)
    delta_lambda = math.radians(lon2 - lon1)

    a = (
        math.sin(delta_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(delta_lambda / 2.0) ** 2
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))
    return round(R * c, 1)

class MatchingEngine:
    GRADE_RANK = {
        "Grade A": 3,
        "Grade B": 2,
        "Grade C": 1
    }

    PERISHABLE_CROPS = {"Fresh Tomato", "Red Onion", "Alphonso Mango", "Strawberries", "Spinach", "Avocado"}

    def evaluate_pair(self, listing: Dict, buyer: Dict) -> Tuple[float, Dict]:
        """
        Evaluates a single Listing and Buyer Requirement pair and returns a total score (0-100)
        and an explainable breakdown dictionary.
        """
        insights = []

        # 1. Crop Match (Weight: 30)
        crop_match_score = 0.0
        listing_crop = str(listing.get("crop_name", "")).strip().lower()
        buyer_crop = str(buyer.get("crop_name", "")).strip().lower()

        if listing_crop == buyer_crop:
            crop_match_score = 30.0
        else:
            insights.append(f"Crop mismatch: Listing is {listing.get('crop_name')}, Buyer requested {buyer.get('crop_name')}.")
            return 0.0, {
                "crop_match_score": 0.0,
                "grade_score": 0.0,
                "price_score": 0.0,
                "volume_score": 0.0,
                "distance_score": 0.0,
                "total_score": 0.0,
                "distance_km": 0.0,
                "estimated_freight_cost": 0.0,
                "insights": insights
            }

        # 2. Quality Grade & Organic compliance (Weight: 15)
        grade_score = 15.0
        farmer_rank = self.GRADE_RANK.get(listing.get("grade", "Grade A"), 2)
        min_rank = self.GRADE_RANK.get(buyer.get("min_grade", "Grade B"), 2)

        if farmer_rank < min_rank:
            grade_score = 0.0
            insights.append(f"Produce grade ({listing.get('grade')}) is below buyer minimum specification ({buyer.get('min_grade')}).")
        elif farmer_rank > min_rank:
            insights.append(f"Exceeds minimum quality requirements ({listing.get('grade')} vs minimum {buyer.get('min_grade')}).")

        # Organic check
        if buyer.get("is_organic_required") and not listing.get("is_organic"):
            grade_score *= 0.3
            insights.append("Buyer requires certified organic produce; this listing is conventional.")
        elif listing.get("is_organic"):
            insights.append("Certified Organic produce provides high market premium.")

        # 3. Price Competitiveness (Weight: 25)
        price_score = 25.0
        asking_price = float(listing.get("unit_price", 0))
        max_budget = float(buyer.get("max_budget_per_kg", 0))

        if asking_price <= max_budget:
            savings_pct = (max_budget - asking_price) / max(0.01, max_budget)
            if savings_pct > 0.15:
                insights.append(f"Highly competitive pricing: {savings_pct*100:.1f}% below buyer maximum budget.")
            else:
                insights.append(f"Within budget: Asking ${asking_price:.2f}/kg vs max budget ${max_budget:.2f}/kg.")
        else:
            diff_pct = (asking_price - max_budget) / max(0.01, max_budget)
            penalty = min(25.0, diff_pct * 100.0)
            price_score = max(0.0, 25.0 - penalty)
            insights.append(f"Asking price is {diff_pct*100:.1f}% above buyer budget ceiling.")

        # 4. Volume / Batch Fulfillment (Weight: 15)
        volume_score = 15.0
        avail_qty = float(listing.get("quantity_kg", 0))
        target_qty = float(buyer.get("target_quantity_kg", 0))

        if avail_qty >= target_qty:
            insights.append(f"Full volume fulfillment: {avail_qty:,.0f} kg available covers full {target_qty:,.0f} kg requirement.")
        else:
            fulfill_ratio = avail_qty / max(1.0, target_qty)
            volume_score = round(15.0 * fulfill_ratio, 1)
            insights.append(f"Partial fulfillment: Covers {fulfill_ratio*100:.1f}% of order ({avail_qty:,.0f} of {target_qty:,.0f} kg).")

        # 5. Geographic Proximity & Freight (Weight: 15)
        lat1 = float(listing.get("latitude") or 38.5)
        lon1 = float(listing.get("longitude") or -95.0)
        lat2 = float(buyer.get("latitude") or 39.0)
        lon2 = float(buyer.get("longitude") or -94.0)

        dist_km = haversine_distance_km(lat1, lon1, lat2, lon2)
        max_dist = float(buyer.get("max_distance_km", 300.0))

        if dist_km <= 50.0:
            distance_score = 15.0
            insights.append(f"Local transit: Farm is only {dist_km:.1f} km away, minimizing carbon and logistics overhead.")
        elif dist_km <= max_dist:
            decay = (dist_km - 50.0) / max(1.0, (max_dist - 50.0))
            distance_score = max(2.0, round(15.0 - (decay * 12.0), 1))
            insights.append(f"Transit radius acceptable: {dist_km:.1f} km distance (within max {max_dist:.0f} km limit).")
        else:
            distance_score = 0.0
            insights.append(f"Exceeds buyer radius: {dist_km:.1f} km distance exceeds {max_dist:.0f} km threshold.")

        # Perishable distance penalty
        if listing.get("crop_name") in self.PERISHABLE_CROPS and dist_km > 200.0:
            distance_score *= 0.6
            insights.append(f"Transit caution: Perishable crop transported over {dist_km:.0f} km requires reefer cold chain.")

        # Freight estimation: $0.12 per ton-km
        min_qty_tons = min(avail_qty, target_qty) / 1000.0
        freight_cost = round(dist_km * min_qty_tons * 0.12, 2)

        total_score = round(crop_match_score + grade_score + price_score + volume_score + distance_score, 1)

        breakdown = {
            "crop_match_score": crop_match_score,
            "grade_score": grade_score,
            "price_score": price_score,
            "volume_score": volume_score,
            "distance_score": distance_score,
            "total_score": total_score,
            "distance_km": dist_km,
            "estimated_freight_cost": freight_cost,
            "insights": insights
        }

        return total_score, breakdown

    def find_matches_for_listing(self, listing: Dict, buyers: List[Dict]) -> List[Dict]:
        matches = []
        for b in buyers:
            score, breakdown = self.evaluate_pair(listing, b)
            if score >= 40.0:
                matches.append({
                    "buyer": b,
                    "score": score,
                    "breakdown": breakdown
                })
        matches.sort(key=lambda m: m["score"], reverse=True)
        return matches

    def find_matches_for_buyer(self, buyer: Dict, listings: List[Dict]) -> List[Dict]:
        matches = []
        for l in listings:
            score, breakdown = self.evaluate_pair(l, buyer)
            if score >= 40.0:
                matches.append({
                    "listing": l,
                    "score": score,
                    "breakdown": breakdown
                })
        matches.sort(key=lambda m: m["score"], reverse=True)
        return matches

matching_engine = MatchingEngine()
