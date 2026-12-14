// Automatically detect backend API server host:
// - If served by Flask on port 5000/8000, use relative paths ("").
// - If served from any other port (e.g. Live Server 5500) or file://, route to same hostname:5000.
const API_BASE = (() => {
  const proto = window.location.protocol;
  const port  = window.location.port;
  const host  = window.location.hostname;

  // Already on Flask — use relative paths
  if ((proto === "http:" || proto === "https:") && (port === "5000" || port === "8000" || port === "")) {
    return "";
  }

  // Dev server (Live Server, Vite, etc.) or file:// — point to Flask on the same host
  const flaskHost = (host && host !== "localhost" && host !== "127.0.0.1") ? host : "127.0.0.1";
  return `http://${flaskHost}:5000`;
})();

// Safe icon refresh: the UI remains functional even if the Lucide CDN is unavailable.
function refreshIcons() {
  if (window.lucide && typeof window.lucide.createIcons === "function") {
    try {
      window.lucide.createIcons();
    } catch (error) {
      console.warn("Lucide icons could not be rendered:", error);
    }
  } else {
    console.warn("Lucide CDN is unavailable; continuing without decorative icons.");
  }
}

let state = {
  commodities: [],
  listings: [],
  livestock: [],
  buyers: [],
  orders: [],
  activePricingCrop: "Wheat",
  activeTab: "hub",
  dbDescription: "Database Online",
  selectedMatchListingId: null,
  pendingContract: null,
  pendingLivestockOrder: null,
  activeLivestockSpecies: "",
  chartInstance: null,
  currentUser: null,
  userLat: null,
  userLng: null,
  userLocationName: "",
  lastPublishedListingId: null,
  lastPublishedLivestockId: null,
  myBuyerTenders: []
};

function formatKes(amount) {
  const n = Number(amount || 0);
  const hasDecimals = Math.abs(n - Math.round(n)) >= 0.01;
  return `KSh ${n.toLocaleString("en-KE", {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: hasDecimals ? 2 : 0
  })}`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ── Authenticated Fetch Wrapper ───────────────────────────────────────────
async function authFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.currentUser && state.currentUser.token) {
    headers.set("Authorization", `Bearer ${state.currentUser.token}`);
  }
  let res;
  try {
    res = await fetch(url, { ...options, headers });
  } catch (error) {
    const apiAddress = API_BASE || window.location.origin;
    const message = `Cannot reach the AgriSmart API at ${apiAddress}. Start the Flask backend (python app.py) and try again.`;
    console.error(message, error);
    throw new Error(message, { cause: error });
  }
  if (res.status === 401 && state.currentUser) {
    logoutUser(true);
    showToast("Session expired. Please sign in with your username and password.", true);
  }
  return res;
}

// ── Phone Number Sanitization & Validation (no letters allowed) ───────────
function sanitizePhoneInput(input) {
  if (!input) return;
  // Kenyan mobile number entry: digits only, maximum 10 characters.
  input.value = input.value.replace(/\D/g, "").slice(0, 10);
}

function sanitizeOptionalContactPhone(input) {
  if (!input) return;
  const raw = String(input.value || "");
  const hasPlus = raw.startsWith("+");
  const digits = raw.replace(/\D/g, "").slice(0, 12);
  input.value = (hasPlus ? "+" : "") + digits;
}

function formatLocalKenyanPhone(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("254") && digits.length === 12) {
    return "0" + digits.slice(3);
  }
  return String(raw || "").trim();
}

function validateEmailAddress(raw, required = true) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) {
    return required ? "A Gmail address is required." : null;
  }
  if (s.length > 100) {
    return "Email address must not exceed 100 characters.";
  }
  if (!/^[A-Za-z0-9._%+\-]+@gmail\.com$/i.test(s)) {
    return "Please enter a valid Gmail address ending exactly with @gmail.com.";
  }
  return null;
}

function validatePhoneNumber(raw, required = false, allowE164 = false) {
  const s = String(raw || "").trim();
  if (!s) {
    return required ? "Phone number is required." : null;
  }
  if (allowE164) {
    const compact = s.replace(/[\s\-()]/g, "");
    if (/^(?:\+?254|0)[17]\d{8}$/.test(compact)) {
      return null;
    }
    return "Enter a valid Kenyan mobile number (e.g. 0712345678 or +254712345678).";
  }
  if (!/^(07|01)\d{8}$/.test(s)) {
    return "Enter a valid Kenyan mobile number: exactly 10 digits starting with 07 or 01. Use digits only, without spaces or +254.";
  }
  return null;
}

// ── Live Geolocation & Reverse Geocoding ──────────────────────────────────
function updateLiveLocationBadge(label) {
  const el = document.getElementById("liveLocationText");
  if (el) el.textContent = label;
}

function applyLiveLocationToEmptyInputs() {
  if (!state.userLocationName) return;
  ["regLocationName", "flLocationName", "brLocationName", "lvLocationName"].forEach(id => {
    const el = document.getElementById(id);
    if (el && !el.value.trim()) {
      el.value = state.userLocationName;
    }
  });
}

function fillInputWithLiveLocation(inputId) {
  const el = document.getElementById(inputId);
  if (state.userLocationName) {
    if (el) el.value = state.userLocationName;
    showToast(`Live location applied: ${state.userLocationName}`);
    return;
  }
  refreshLiveLocation(true, inputId);
}

async function resolveCoordsToCity(lat, lng) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}`,
      { signal: controller.signal, headers: { "Accept": "application/json" } }
    );
    clearTimeout(timer);
    if (res.ok) {
      const geo = await res.json();
      const addr = geo.address || {};
      const city = addr.city || addr.town || addr.village || addr.county || addr.state_district || addr.state || "";
      const country = addr.country || "";
      if (city && country) return `${city}, ${country}`;
      if (city) return city;
      if (geo.display_name) return geo.display_name.split(",").slice(0, 2).join(",").trim();
    }
  } catch (_) { /* reverse geocode optional */ }
  return `${lat.toFixed(3)}, ${lng.toFixed(3)}`;
}

function refreshLiveLocation(userTriggered = false, targetInputId = null) {
  if (!navigator.geolocation) {
    const fallback = state.currentUser?.location_name || "Location unavailable";
    updateLiveLocationBadge(`Live Location: ${fallback}`);
    if (userTriggered) showToast("Browser GPS geolocation is unavailable.", true);
    return;
  }
  updateLiveLocationBadge("Detecting Live Location...");
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      state.userLat = pos.coords.latitude;
      state.userLng = pos.coords.longitude;
      const resolved = await resolveCoordsToCity(state.userLat, state.userLng);
      state.userLocationName = resolved;
      updateLiveLocationBadge(`Live Location: ${resolved}`);
      applyLiveLocationToEmptyInputs();
      if (targetInputId) {
        const el = document.getElementById(targetInputId);
        if (el) el.value = resolved;
      }
      renderListings(); // re-render with live distances
      renderLivestock(); // re-render livestock distances
      if (userTriggered) showToast(`Live GPS location updated: ${resolved}`);
    },
    () => {
      const fallback = state.currentUser?.location_name || "";
      if (fallback) {
        state.userLocationName = fallback;
        updateLiveLocationBadge(`Live Location: ${fallback}`);
        applyLiveLocationToEmptyInputs();
      } else {
        updateLiveLocationBadge("Live Location: Click to Enable GPS");
      }
      if (userTriggered) {
        showToast("Location permission denied. Allow GPS in your browser to use live coordinates.", true);
      }
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
  );
}

function initGeolocation() {
  refreshLiveLocation(false);
}

// Resolve a fresh GPS fix (or fall back to cached coordinates on desktop browsers).
function ensureFreshGPS() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      if (state.userLat != null && state.userLng != null) {
        return resolve({ latitude: state.userLat, longitude: state.userLng, location_name: state.userLocationName });
      }
      return reject(new Error("This browser does not support GPS location."));
    }
    updateLiveLocationBadge("Getting GPS location...");
    navigator.geolocation.getCurrentPosition(async (pos) => {
      state.userLat = pos.coords.latitude;
      state.userLng = pos.coords.longitude;
      state.userLocationName = await resolveCoordsToCity(state.userLat, state.userLng);
      updateLiveLocationBadge(`Live GPS: ${state.userLocationName}`);
      resolve({ latitude: state.userLat, longitude: state.userLng, location_name: state.userLocationName });
    }, (err) => {
      if (state.userLat != null && state.userLng != null) {
        return resolve({ latitude: state.userLat, longitude: state.userLng, location_name: state.userLocationName });
      }
      const msg = err.code === 1
        ? "GPS permission was denied; saving with your entered location name."
        : "Could not lock GPS right now; saving with your entered location name.";
      updateLiveLocationBadge("Live Location: GPS unavailable");
      reject(new Error(msg));
    }, { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 });
  });
}

// ── Haversine distance (km) between two lat/lng pairs ─────────────────────
function haversineKm(lat1, lon1, lat2, lon2) {
  if ([lat1, lon1, lat2, lon2].some(v => v === null || v === undefined || v === "" || !Number.isFinite(Number(v)))) return null;
  lat1 = Number(lat1); lon1 = Number(lon1); lat2 = Number(lat2); lon2 = Number(lon2);
  if (![lat1, lat2].every(v => v >= -90 && v <= 90) || ![lon1, lon2].every(v => v >= -180 && v <= 180)) return null;
  if ((lat1 === 0 && lon1 === 0) || (lat2 === 0 && lon2 === 0)) return null;
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 10) / 10;
}

// ── Upload a photo file and return the URL ────────────────────────────────
async function uploadPhotoFile(inputId) {
  const input = document.getElementById(inputId);
  if (!input || !input.files || !input.files[0]) return "";
  const formData = new FormData();
  formData.append("file", input.files[0]);
  try {
    const res = await authFetch(`${API_BASE}/api/upload`, { method: "POST", body: formData });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || "Photo upload failed", true);
      return "";
    }
    const data = await res.json();
    return data.url || "";
  } catch (e) {
    showToast("Photo upload error: " + e.message, true);
    return "";
  }
}

// ── Preview a selected photo immediately ─────────────────────────────────
function previewPhoto(input, previewId) {
  const img = document.getElementById(previewId);
  if (!img) return;
  if (input.files && input.files[0]) {
    const reader = new FileReader();
    reader.onload = (e) => {
      img.src = e.target.result;
      img.classList.remove("hidden");
    };
    reader.readAsDataURL(input.files[0]);
  }
}

// Check for stored session
try {
  const savedUser = sessionStorage.getItem("agri_current_user");
  if (savedUser) {
    state.currentUser = JSON.parse(savedUser);
  }
} catch (e) {
  state.currentUser = null;
}

// --- INITIALIZATION ---
document.addEventListener("DOMContentLoaded", () => {
  const registrationPhone = document.getElementById("regPhone");
  if (registrationPhone) {
    registrationPhone.setAttribute("inputmode", "numeric");
    registrationPhone.setAttribute("maxlength", "10");
    registrationPhone.setAttribute("autocomplete", "tel-national");
    registrationPhone.addEventListener("input", () => sanitizePhoneInput(registrationPhone));
  }

  setupTabs();
  setupFilters();
  initAuthUI();
  checkSystemStatus();
  initGeolocation();

  // Only load protected marketplace data if authenticated with a valid token
  if (state.currentUser && state.currentUser.token) {
    loadInitialData();
    const urlParams = new URLSearchParams(window.location.search);
    const requestedTab = urlParams.get("tab") || "hub";
    switchTab(requestedTab);
  }

  refreshIcons();
});

let isContinuousView = false;

function toggleHubModulesDetails() {
  const grid = document.getElementById("hubExpandedModulesGrid");
  const btn = document.getElementById("btnToggleHubModules");
  if (!grid) return;
  const nowHidden = grid.classList.toggle("hidden");
  if (btn) btn.textContent = nowHidden ? "Expand Details" : "Minimize Details";
  refreshIcons();
}

function toggleContinuousView() {
  isContinuousView = !isContinuousView;
  const btn = document.getElementById("btnContinuousView");
  const panes = document.querySelectorAll(".tab-pane");

  if (isContinuousView) {
    panes.forEach(pane => pane.classList.remove("hidden"));
    if (btn) {
      btn.innerHTML = `<i data-lucide="layout" class="w-4 h-4"></i><span>Switch to Tab View</span>`;
    }
    showToast("Continuous View Active: All pages & modules connected on one screen!");
  } else {
    switchTab(state.activeTab || "hub");
    if (btn) {
      btn.innerHTML = `<i data-lucide="layers" class="w-4 h-4"></i><span>View All Modules on One Page</span>`;
    }
  }
  refreshIcons();
  if (state.chartInstance) {
    setTimeout(() => state.chartInstance.resize(), 150);
  }
}

async function checkSystemStatus(notify = false) {
  try {
    const res = await fetch(`${API_BASE}/api/system/status`);
    if (res.ok) {
      await res.json().catch(() => ({}));
      state.dbDescription = "Live Trading Active";
      const statusPill = document.getElementById("dbStatusPill");
      if (statusPill) {
        statusPill.innerHTML = `
          <span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
          <span class="font-bold text-emerald-300">Marketplace Online</span>
        `;
      }
      const hubDbBadge = document.getElementById("hubDbBadge");
      if (hubDbBadge) {
        hubDbBadge.innerHTML = `<span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 text-emerald-400 font-semibold text-xs border border-emerald-500/30"><span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span> Live Trading Active</span>`;
      }
      if (notify) {
        showToast("Marketplace connection is active.");
      }
    }
  } catch (e) {
    console.warn("Service status check error:", e);
    if (notify) showToast("Unable to verify service connection", true);
  }
}

async function quickHubCalculatePrice() {
  const cropSelect = document.getElementById("hubQuickCropSelect");
  const gradeSelect = document.getElementById("hubQuickGradeSelect");
  const organicCheck = document.getElementById("hubQuickOrganicCheck");
  const resContainer = document.getElementById("hubQuickPriceResult");

  if (!cropSelect || !resContainer) return;
  const cropName = cropSelect.value;
  const grade = gradeSelect ? gradeSelect.value : "Grade A";
  const isOrganic = organicCheck ? organicCheck.checked : false;

  resContainer.innerHTML = '<span class="text-slate-400 animate-pulse">Calculating fair price...</span>';

  try {
    const res = await authFetch(`${API_BASE}/api/pricing/fair-price`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        crop_name: cropName,
        grade: grade,
        is_organic: isOrganic,
        quantity_kg: 5000
      })
    });
    if (!res.ok) throw new Error("Fair-price calculation failed");
    const d = await res.json();
    const floorVal = Number(d.recommended_floor_price ?? d.recommended_min_price ?? 0);
    const targetVal = Number(d.recommended_target_price ?? d.recommended_fair_price ?? 0);
    const ceilingVal = Number(d.recommended_max_price ?? d.recommended_ceiling_price ?? 0);
    resContainer.innerHTML = `
      <div class="grid grid-cols-3 gap-2 text-center mt-2">
        <div class="p-2 rounded-lg bg-slate-950/60 border border-slate-800">
          <div class="text-[10px] text-slate-400 uppercase font-bold">Floor Price</div>
          <div class="text-xs font-mono font-bold text-rose-400">$${floorVal.toFixed(2)}/kg</div>
        </div>
        <div class="p-2 rounded-lg bg-emerald-950/40 border border-emerald-800/80">
          <div class="text-[10px] text-emerald-400 uppercase font-bold">Target Fair Price</div>
          <div class="text-sm font-mono font-bold text-emerald-300">$${targetVal.toFixed(2)}/kg</div>
        </div>
        <div class="p-2 rounded-lg bg-slate-950/60 border border-slate-800">
          <div class="text-[10px] text-slate-400 uppercase font-bold">Ceiling Price</div>
          <div class="text-xs font-mono font-bold text-harvest-400">$${ceilingVal.toFixed(2)}/kg</div>
        </div>
      </div>
    `;
  } catch (err) {
    resContainer.innerHTML = '<span class="text-rose-400 text-xs">Calculation error — please retry</span>';
  }
}


function setupTabs() {
  document.querySelectorAll(".nav-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      const target = tab.getAttribute("data-tab");
      switchTab(target);
    });
  });
}

function switchTab(tabId) {
  state.activeTab = tabId;
  if (isContinuousView) {
    isContinuousView = false;
    const btn = document.getElementById("btnContinuousView");
    if (btn) {
      btn.innerHTML = `<i data-lucide="layers" class="w-4 h-4"></i><span>View All Modules on One Page</span>`;
    }
  }
  const user = state.currentUser;

  // Enforce role-based access control
  if (tabId === "livestock") {
    renderLivestock();
    loadMyLivestockListings();
  }

  if (tabId === "farmer") {
    const restrictedBanner = document.getElementById("farmerAccessRestricted");
    const grantedContainer = document.getElementById("farmerAccessGranted");
    const restrictedMsg = document.getElementById("farmerRestrictedMsg");

    if (user && user.role === "buyer") {
      if (restrictedBanner) restrictedBanner.classList.remove("hidden");
      if (grantedContainer) grantedContainer.classList.add("hidden");
      document.getElementById("myFarmerListingsPanel")?.classList.add("hidden");
      if (restrictedMsg) {
        restrictedMsg.textContent = `Access Restricted: You are currently logged in as Commercial Enterprise Buyer (${user.full_name || user.username}). Only registered Farmers can list produce batches and access the Fair-Price Advisor.`;
      }
      showToast("Access Restricted: Only registered Farmers can list produce.", true);
    } else if (!user) {
      if (restrictedBanner) restrictedBanner.classList.remove("hidden");
      if (grantedContainer) grantedContainer.classList.add("hidden");
      document.getElementById("myFarmerListingsPanel")?.classList.add("hidden");
      if (restrictedMsg) {
        restrictedMsg.textContent = "Please sign in or register as a Farmer to publish produce listings and access the Fair-Price Market Guide.";
      }
    } else {
      // Farmer or Admin access granted
      if (restrictedBanner) restrictedBanner.classList.add("hidden");
      if (grantedContainer) grantedContainer.classList.remove("hidden");
      loadMyFarmerListings();
    }
  }

  if (tabId === "buyer") {
    const restrictedBanner = document.getElementById("buyerAccessRestricted");
    const grantedContainer = document.getElementById("buyerAccessGranted");
    const restrictedMsg = document.getElementById("buyerRestrictedMsg");

    if (user && user.role === "farmer") {
      if (restrictedBanner) restrictedBanner.classList.remove("hidden");
      if (grantedContainer) grantedContainer.classList.add("hidden");
      document.getElementById("myBuyerTendersPanel")?.classList.add("hidden");
      if (restrictedMsg) {
        restrictedMsg.textContent = `Access Restricted: You are currently logged in as Farmer (${user.full_name || user.username}). Only verified Commercial Enterprise Buyers can issue procurement purchase tenders.`;
      }
      showToast("Access Restricted: Only Commercial Buyers can post procurement tenders.", true);
    } else if (!user) {
      if (restrictedBanner) restrictedBanner.classList.remove("hidden");
      if (grantedContainer) grantedContainer.classList.add("hidden");
      document.getElementById("myBuyerTendersPanel")?.classList.add("hidden");
      if (restrictedMsg) {
        restrictedMsg.textContent = "Please sign in or register as a Commercial Enterprise Buyer to submit procurement tenders.";
      }
    } else {
      // Buyer or Admin access granted
      if (restrictedBanner) restrictedBanner.classList.add("hidden");
      if (grantedContainer) grantedContainer.classList.remove("hidden");
      loadMyBuyerTenders();
    }
  }

  // Update mobile nav
  document.querySelectorAll(".mobile-nav-btn").forEach(btn => {
    const isTarget = btn.getAttribute("data-tab") === tabId;
    btn.classList.toggle("text-emerald-400", isTarget);
    btn.classList.toggle("text-slate-400", !isTarget);
  });

  // Update buttons
  document.querySelectorAll(".nav-tab").forEach(btn => {
    const isTarget = btn.getAttribute("data-tab") === tabId;
    btn.classList.toggle("active", isTarget);
    btn.classList.toggle("bg-brand-600", isTarget);
    btn.classList.toggle("text-white", isTarget);
    btn.classList.toggle("shadow", isTarget);
    if (!isTarget) {
      btn.classList.add("text-slate-300");
    } else {
      btn.classList.remove("text-slate-300");
    }
  });

  // Update sections
  document.querySelectorAll(".tab-pane").forEach(pane => {
    pane.classList.add("hidden");
  });
  const targetPane = document.getElementById(`tab-${tabId}`);
  if (targetPane) {
    targetPane.classList.remove("hidden");
  }

  // Refresh icons and charts if needed
  refreshIcons();
  if (tabId === "pricing") {
    if (state.chartInstance) {
      requestAnimationFrame(() => state.chartInstance.resize());
    } else if (state.commodities && state.commodities.length > 0) {
      loadPricingData(state.activePricingCrop || state.commodities[0].crop_name);
    }
  }
}

// --- AUTHENTICATION & MULTI-ROLE SYSTEM ---
function initAuthUI() {
  updateAuthUI();
  document.addEventListener("click", (e) => {
    const dropdown = document.getElementById("userDropdownMenu");
    const toggleBtn = e.target.closest("button[onclick='toggleUserDropdown()']");
    if (dropdown && !dropdown.contains(e.target) && !toggleBtn) {
      dropdown.classList.add("hidden");
    }
  });
}

function prefillUserForms() {
  const user = state.currentUser;
  if (!user) return;
  if (user.role === "farmer" || user.role === "admin") {
    const fnInput = document.getElementById("flFarmerName");
    const farmInput = document.getElementById("flFarmName");
    const locInput = document.getElementById("flLocationName");
    const phoneInput = document.getElementById("flPhone");
    if (fnInput && user.full_name) fnInput.value = user.full_name;
    if (farmInput && user.entity_name) farmInput.value = user.entity_name;
    if (locInput) locInput.value = state.userLocationName || user.location_name || "";
    if (phoneInput && user.phone) phoneInput.value = formatLocalKenyanPhone(user.phone);

    const lvSeller = document.getElementById("lvSellerName");
    const lvFarm = document.getElementById("lvFarmName");
    const lvLoc = document.getElementById("lvLocationName");
    const lvPhone = document.getElementById("lvPhone");
    if (lvSeller && user.full_name) lvSeller.value = user.full_name;
    if (lvFarm && user.entity_name) lvFarm.value = user.entity_name;
    if (lvLoc && !lvLoc.value.trim()) lvLoc.value = state.userLocationName || user.location_name || "";
    if (lvPhone && user.phone && !lvPhone.value.trim()) lvPhone.value = formatLocalKenyanPhone(user.phone);
  }
  if (user.role === "buyer" || user.role === "admin") {
    const bnInput = document.getElementById("brBuyerName");
    const blocInput = document.getElementById("brLocationName");
    const bphoneInput = document.getElementById("brPhone");
    if (bnInput && (user.entity_name || user.full_name)) bnInput.value = user.entity_name || user.full_name;
    if (blocInput) blocInput.value = state.userLocationName || user.location_name || "";
    if (bphoneInput && user.phone) bphoneInput.value = formatLocalKenyanPhone(user.phone);
  }
  if (!state.userLat && user.location_name) {
    updateLiveLocationBadge(`Live Location: ${user.location_name}`);
  }
}

function updateAuthUI() {
  const loggedOut = document.getElementById("authLoggedOut");
  const loggedIn = document.getElementById("authLoggedIn");
  const authGate = document.getElementById("authGateScreen");
  const mainApp = document.getElementById("mainAppContainer");
  const mainNav = document.getElementById("mainNavTabs");
  const mobNav = document.getElementById("mobileBottomNav");
  const user = state.currentUser;

  const navFarmer = document.getElementById("navTabFarmer");
  const navBuyer = document.getElementById("navTabBuyer");
  const mobFarmer = document.getElementById("mobileTabFarmer");
  const mobBuyer = document.getElementById("mobileTabBuyer");

  if (user && user.token) {
    if (loggedOut) loggedOut.classList.add("hidden");
    if (loggedIn) loggedIn.classList.remove("hidden");
    if (authGate) authGate.classList.add("hidden");
    if (mainApp) mainApp.classList.remove("hidden");
    if (mainNav) { mainNav.classList.remove("hidden"); mainNav.classList.add("md:flex", "nav-visible"); }
    if (mobNav) { mobNav.classList.remove("hidden"); mobNav.classList.add("flex", "nav-visible"); }

    const nameEl = document.getElementById("userNameDisplay");
    const entityEl = document.getElementById("userEntityDisplay");
    const badgeEl = document.getElementById("userRoleBadge");
    const iconEl = document.getElementById("userRoleIconBadge");

    if (nameEl) nameEl.textContent = user.full_name || user.username;
    if (entityEl) entityEl.textContent = user.entity_name || user.location_name;

    const isFarmer = user.role === "farmer";
    const isAdmin = user.role === "admin";
    const canSell = isFarmer || isAdmin;
    const canBuy = !isFarmer || isAdmin;

    if (badgeEl) {
      badgeEl.textContent = isAdmin ? "Admin" : (isFarmer ? "Farmer" : "Enterprise Buyer");
      badgeEl.className = `text-[9px] uppercase px-1.5 py-0.2 rounded font-bold border ${isAdmin ? 'bg-blue-950 text-blue-300 border-blue-800' : (isFarmer ? 'bg-emerald-950 text-emerald-300 border-emerald-800' : 'bg-amber-950 text-amber-300 border-amber-800')}`;
    }
    if (iconEl) {
      iconEl.innerHTML = `<i data-lucide="${isAdmin ? 'shield-check' : (isFarmer ? 'tractor' : 'building-2')}" class="w-4 h-4 text-${isAdmin ? 'blue' : (isFarmer ? 'emerald' : 'harvest')}-400"></i>`;
    }

    if (navFarmer) navFarmer.classList.toggle("hidden", !canSell);
    if (navBuyer) navBuyer.classList.toggle("hidden", !canBuy);
    if (mobFarmer) mobFarmer.classList.toggle("hidden", !canSell);
    if (mobBuyer) mobBuyer.classList.toggle("hidden", !canBuy);
    document.getElementById("hubPillFarmer")?.classList.toggle("hidden", !canSell);
    document.getElementById("hubPillBuyer")?.classList.toggle("hidden", !canBuy);
    document.getElementById("hubQuickSellProduce")?.classList.toggle("hidden", !canSell);
    document.getElementById("hubQuickSellLivestock")?.classList.toggle("hidden", !canSell);
    document.getElementById("hubQuickPostTender")?.classList.toggle("hidden", !canBuy);
    document.getElementById("hubQuickBrowseCrops")?.classList.toggle("hidden", !canBuy);

    const rolePill = document.getElementById("hubWorkspaceRolePill");
    if (rolePill) rolePill.textContent = isAdmin ? "Admin" : (isFarmer ? "Farmer" : "Buyer");
    const wsSummary = document.getElementById("hubWorkspaceSummary");
    if (wsSummary) {
      wsSummary.textContent = isFarmer
        ? "Publish your crops and livestock (KSh), check fair market prices, and connect directly with verified buyers."
        : "Browse verified crop and livestock listings, post procurement tenders, and manage contracts directly with farmers.";
    }

    const currentActiveTab = document.querySelector(".nav-tab.active")?.getAttribute("data-tab");
    if (!canBuy && currentActiveTab === "buyer") {
      switchTab("farmer");
    } else if (!canSell && currentActiveTab === "farmer") {
      switchTab("buyer");
    }

    prefillUserForms();

    if (canSell) {
      document.getElementById("farmerAccessRestricted")?.classList.add("hidden");
      document.getElementById("farmerAccessGranted")?.classList.remove("hidden");
      document.getElementById("btnOpenLivestockSell")?.classList.remove("hidden");
      loadMyFarmerListings();
      loadMyLivestockListings();
    } else {
      document.getElementById("myFarmerListingsPanel")?.classList.add("hidden");
      document.getElementById("myLivestockPanel")?.classList.add("hidden");
      document.getElementById("btnOpenLivestockSell")?.classList.add("hidden");
    }
    if (canBuy) {
      document.getElementById("buyerAccessRestricted")?.classList.add("hidden");
      document.getElementById("buyerAccessGranted")?.classList.remove("hidden");
      loadMyBuyerTenders();
    } else {
      document.getElementById("myBuyerTendersPanel")?.classList.add("hidden");
    }
  } else {
    if (loggedOut) loggedOut.classList.remove("hidden");
    if (loggedIn) loggedIn.classList.add("hidden");
    if (authGate) authGate.classList.remove("hidden");
    if (mainApp) mainApp.classList.add("hidden");
    if (mainNav) { mainNav.classList.remove("md:flex", "nav-visible"); mainNav.classList.add("hidden"); }
    if (mobNav) { mobNav.classList.remove("flex", "nav-visible"); mobNav.classList.add("hidden"); }

    document.getElementById("myFarmerListingsPanel")?.classList.add("hidden");
    document.getElementById("myLivestockPanel")?.classList.add("hidden");
    document.getElementById("btnOpenLivestockSell")?.classList.add("hidden");
    document.getElementById("myBuyerTendersPanel")?.classList.add("hidden");
  }

  refreshIcons();

  if (user && user.token) {
    loadConversations();
    loadMyReviews();
    pollNotificationCounts();
  }
}

function toggleUserDropdown() {
  const menu = document.getElementById("userDropdownMenu");
  if (menu) menu.classList.toggle("hidden");
}

function clearLoginError() {
  const alertEl = document.getElementById("loginErrorAlert");
  if (alertEl) alertEl.classList.add("hidden");
  const pwdInput = document.getElementById("loginPassword");
  if (pwdInput) {
    pwdInput.classList.remove("border-rose-500", "bg-rose-950/40", "shake-animation");
  }
  const uInput = document.getElementById("loginUsername");
  if (uInput) {
    uInput.classList.remove("border-rose-500", "bg-rose-950/40", "shake-animation");
  }
}

function showLoginError(heading, message, targetInputId = "loginPassword") {
  const alertEl = document.getElementById("loginErrorAlert");
  const headingEl = document.getElementById("loginErrorHeading");
  const msgEl = document.getElementById("loginErrorMessage");

  if (headingEl) headingEl.textContent = heading;
  if (msgEl) msgEl.textContent = message;
  if (alertEl) alertEl.classList.remove("hidden");

  const targetEl = document.getElementById(targetInputId);
  if (targetEl) {
    targetEl.classList.add("border-rose-500", "bg-rose-950/40", "shake-animation");
    targetEl.focus();
    setTimeout(() => {
      targetEl.classList.remove("shake-animation");
    }, 450);
  }
  refreshIcons();
}

function openAuthModal(mode = 'login') {
  clearLoginError();
  clearRegisterError();
  applyLiveLocationToEmptyInputs();
  const modal = document.getElementById("authModal");
  if (modal) {
    switchAuthTab(mode);
    modal.showModal();
    refreshIcons();
  }
}

function switchAuthTab(mode) {
  clearLoginError();
  clearRegisterError();
  clearResetAlerts();
  document.getElementById("verifyEmailErrorAlert")?.classList.add("hidden");
  const loginBtn = document.getElementById("authTabLoginBtn");
  const regBtn = document.getElementById("authTabRegisterBtn");
  const resetBtn = document.getElementById("authTabResetBtn");
  const loginPane = document.getElementById("authPaneLogin");
  const regPane = document.getElementById("authPaneRegister");
  const resetPane = document.getElementById("authPaneReset");
  const verifyPane = document.getElementById("authPaneVerifyEmail");
  const title = document.getElementById("authModalTitle");

  const activeCls = "py-1.5 rounded-lg bg-brand-600 text-white font-bold transition";
  const idleCls = "py-1.5 rounded-lg text-slate-400 hover:text-white transition";
  if (loginBtn) loginBtn.className = mode === "login" ? activeCls : idleCls;
  if (regBtn) regBtn.className = mode === "register" ? activeCls : idleCls;
  if (resetBtn) resetBtn.className = mode === "reset" ? activeCls : idleCls;

  if (loginPane) loginPane.classList.toggle("hidden", mode !== "login");
  if (regPane) regPane.classList.toggle("hidden", mode !== "register");
  if (resetPane) resetPane.classList.toggle("hidden", mode !== "reset");
  if (verifyPane) verifyPane.classList.toggle("hidden", mode !== "verify");

  if (title) {
    if (mode === "login") title.textContent = "Sign In to AgriSmart";
    else if (mode === "register") title.textContent = "Register AgriSmart Account";
    else if (mode === "verify") title.textContent = "Verify Your Account";
    else title.textContent = (state.currentUser && state.currentUser.token) ? "Change Password via Code" : "Recover Forgotten Password";
  }

  if (mode === "reset") {
    initResetPaneState();
  }
  refreshIcons();
}

function selectRegisterRole(role) {
  const regRoleInput = document.getElementById("regRole");
  if (regRoleInput) regRoleInput.value = role;

  const farmerBtn = document.getElementById("roleBtnFarmer");
  const buyerBtn = document.getElementById("roleBtnBuyer");
  const nameLabel = document.getElementById("regNameLabel");
  const entityLabel = document.getElementById("regEntityLabel");

  if (role === 'farmer') {
    if (farmerBtn) farmerBtn.className = "p-3 rounded-xl border border-emerald-500 bg-emerald-950/60 text-left transition flex items-center gap-2.5";
    if (buyerBtn) buyerBtn.className = "p-3 rounded-xl border border-emerald-950 bg-slate-950 text-left transition flex items-center gap-2.5 opacity-60 hover:opacity-100";
    if (nameLabel) nameLabel.textContent = "Farmer Full Name *";
    if (entityLabel) entityLabel.textContent = "Farm / Estate Name *";
  } else {
    if (buyerBtn) buyerBtn.className = "p-3 rounded-xl border border-harvest-500 bg-amber-950/40 text-left transition flex items-center gap-2.5";
    if (farmerBtn) farmerBtn.className = "p-3 rounded-xl border border-emerald-950 bg-slate-950 text-left transition flex items-center gap-2.5 opacity-60 hover:opacity-100";
    if (nameLabel) nameLabel.textContent = "Procurement Representative *";
    if (entityLabel) entityLabel.textContent = "Company / Enterprise Name *";
  }
  refreshIcons();
}

function selectRegisterVerifyChannel(channel) {
  const ch = channel === "phone" ? "phone" : "email";
  const input = document.getElementById("regVerifyChannel");
  if (input) input.value = ch;
  const emailBtn = document.getElementById("regVerifyChannelEmailBtn");
  const phoneBtn = document.getElementById("regVerifyChannelPhoneBtn");
  const activeEmail = "p-2.5 rounded-xl border border-emerald-500 bg-emerald-950/60 text-left transition flex items-center gap-2";
  const activePhone = "p-2.5 rounded-xl border border-harvest-500 bg-amber-950/40 text-left transition flex items-center gap-2";
  const idleCls = "p-2.5 rounded-xl border border-emerald-950 bg-slate-950 text-left transition flex items-center gap-2 opacity-70 hover:opacity-100";
  if (emailBtn) emailBtn.className = ch === "email" ? activeEmail : idleCls;
  if (phoneBtn) phoneBtn.className = ch === "phone" ? activePhone : idleCls;
  refreshIcons();
}

function openEmailVerificationPane(targetOrContact, deliveryPayload = {}) {
  const errBox = document.getElementById("verifyEmailErrorAlert");
  if (errBox) errBox.classList.add("hidden");

  const contact = (targetOrContact && typeof targetOrContact === "object")
    ? targetOrContact
    : { email: String(targetOrContact || "").includes("@") ? targetOrContact : "", phone: !String(targetOrContact || "").includes("@") ? targetOrContact : "" };

  const email = String(contact.email || document.getElementById("verifyEmailTarget")?.value || "").trim().toLowerCase();
  const phone = String(contact.phone || document.getElementById("verifyPhoneTarget")?.value || "").trim();
  const channel = deliveryPayload.channel === "phone" ? "phone" : (deliveryPayload.channel === "email" ? "email" : (phone && !email ? "phone" : "email"));

  document.getElementById("verifyEmailTarget").value = email;
  const phoneTargetEl = document.getElementById("verifyPhoneTarget");
  if (phoneTargetEl) phoneTargetEl.value = phone;
  const channelEl = document.getElementById("verifyAccountChannel");
  if (channelEl) channelEl.value = channel;
  document.getElementById("verifyEmailCodeInput").value = "";

  const headingEl = document.getElementById("verifyAccountHeading");
  if (headingEl) headingEl.textContent = channel === "phone" ? "Verify Your Phone Number" : "Verify Your Email Address";

  const labelEl = document.getElementById("verifyCodeLabel");
  if (labelEl) labelEl.textContent = channel === "phone" ? "6-Digit SMS Verification Code *" : "6-Digit Email Verification Code *";

  const switchBtn = document.getElementById("btnSwitchVerifyChannel");
  if (switchBtn) {
    const canSwitch = channel === "email" ? Boolean(phone) : Boolean(email);
    switchBtn.classList.toggle("hidden", !canSwitch);
    switchBtn.textContent = channel === "email" ? "Send to Phone instead" : "Send to Gmail instead";
  }

  const sub = document.getElementById("verifyEmailSubtitle");
  if (sub) {
    const destMask = deliveryPayload.destination_masked || (channel === "phone" ? (deliveryPayload.phone_masked || phone) : (deliveryPayload.email_masked || email));
    sub.textContent = deliveryPayload.message || `A 6-digit verification code was sent to ${destMask}. Enter it below (expires in 10 minutes).`;
  }

  const devBox = document.getElementById("verifyEmailDevBox");
  const devCodeEl = document.getElementById("verifyEmailDevCodeVal");
  const smtpNoteEl = document.getElementById("verifyEmailSmtpNote");
  if (deliveryPayload.dev_code && devBox && devCodeEl) {
    devCodeEl.textContent = deliveryPayload.dev_code;
    devBox.classList.remove("hidden");
    if (smtpNoteEl) {
      if (deliveryPayload.smtp_warning) {
        smtpNoteEl.textContent = deliveryPayload.smtp_warning;
        smtpNoteEl.classList.remove("hidden");
      } else {
        smtpNoteEl.classList.add("hidden");
      }
    }
  } else if (devBox) {
    devBox.classList.add("hidden");
  }

  switchAuthTab("verify");
  document.getElementById("verifyEmailCodeInput")?.focus();
}

function switchSignupVerificationChannel() {
  const current = document.getElementById("verifyAccountChannel")?.value || "email";
  const nextChannel = current === "email" ? "phone" : "email";
  resendEmailVerificationCode(nextChannel);
}

async function resendEmailVerificationCode(overrideChannel = null) {
  const email = document.getElementById("verifyEmailTarget")?.value.trim().toLowerCase() || "";
  const phone = document.getElementById("verifyPhoneTarget")?.value.trim() || "";
  const channel = overrideChannel || document.getElementById("verifyAccountChannel")?.value || "email";
  const errBox = document.getElementById("verifyEmailErrorAlert");
  const errMsg = document.getElementById("verifyEmailErrorMessage");
  if (!email && !phone) return;
  if (errBox) errBox.classList.add("hidden");

  try {
    const res = await fetch(`${API_BASE}/api/auth/resend-verification`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel, email, phone })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || "Could not resend the code.");
    if (data.already_verified) {
      showToast("This account is already verified. Please sign in.");
      switchAuthTab("login");
      return;
    }
    openEmailVerificationPane({ email, phone }, data);
    showToast(data.message || "A new verification code was issued.");
  } catch (err) {
    if (errMsg) errMsg.textContent = err.message || "Could not resend verification code.";
    if (errBox) errBox.classList.remove("hidden");
  }
}

async function submitEmailVerificationCode(e) {
  if (e && e.preventDefault) e.preventDefault();
  const email = document.getElementById("verifyEmailTarget")?.value.trim().toLowerCase() || "";
  const phone = document.getElementById("verifyPhoneTarget")?.value.trim() || "";
  const channel = document.getElementById("verifyAccountChannel")?.value || "email";
  const code = document.getElementById("verifyEmailCodeInput")?.value.trim() || "";
  const errBox = document.getElementById("verifyEmailErrorAlert");
  const errMsg = document.getElementById("verifyEmailErrorMessage");
  if (errBox) errBox.classList.add("hidden");

  if (!/^\d{6}$/.test(code)) {
    if (errMsg) errMsg.textContent = "Please enter the exact 6-digit verification code.";
    if (errBox) errBox.classList.remove("hidden");
    return;
  }

  const btn = document.getElementById("btnSubmitEmailVerify");
  if (btn) {
    btn.disabled = true;
    btn.classList.add("opacity-60", "cursor-not-allowed");
  }

  try {
    const response = await fetch(`${API_BASE}/api/auth/verify-account`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel, email, phone, code })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || "Account verification failed.");
    await finishAgriSmartSignIn(data, `Account verified! Welcome to AgriSmart, ${data.full_name}!`);
  } catch (err) {
    if (errMsg) errMsg.textContent = err.message || "Verification failed. Please try again.";
    if (errBox) errBox.classList.remove("hidden");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove("opacity-60", "cursor-not-allowed");
    }
  }
}

async function finishAgriSmartSignIn(user, welcomeMessage) {
  state.currentUser = user;
  sessionStorage.setItem("agri_current_user", JSON.stringify(user));
  document.getElementById("authModal")?.close();
  updateAuthUI();
  await loadInitialData();
  showToast(welcomeMessage || `Welcome, ${user.full_name}!`);
  const requestedTab = new URLSearchParams(window.location.search).get("tab");
  const validTabs = new Set(["hub", "marketplace", "livestock", "matchmaker", "pricing", "farmer", "buyer", "orders", "messages"]);
  if (requestedTab && validTabs.has(requestedTab)) {
    const blockedFarmer = requestedTab === "farmer" && user.role === "buyer";
    const blockedBuyer = requestedTab === "buyer" && user.role === "farmer";
    if (!blockedFarmer && !blockedBuyer) {
      switchTab(requestedTab);
      return;
    }
  }
  if (user.role === "farmer") {
    switchTab("farmer");
  } else if (user.role === "buyer") {
    switchTab("marketplace");
  } else {
    switchTab("hub");
  }
}

async function handleAuthLogin(e) {
  if (e && e.preventDefault) e.preventDefault();
  clearLoginError();

  const username = document.getElementById("loginUsername")?.value.trim();
  const password = document.getElementById("loginPassword")?.value.trim();

  if (!username) {
    showLoginError("Missing Username", "Please enter your username.", "loginUsername");
    return;
  }
  if (!password) {
    showLoginError("Missing Password", "Please enter your account password.", "loginPassword");
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password })
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      if (errData.verification_required && (errData.email || errData.phone)) {
        const channel = errData.email ? "email" : "phone";
        const resend = await fetch(`${API_BASE}/api/auth/resend-verification`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ channel, email: errData.email || "", phone: errData.phone || "" })
        });
        const resendData = await resend.json().catch(() => ({}));
        if (!resend.ok) throw new Error(resendData.detail || "Please request a verification code and try again.");
        clearLoginError();
        openEmailVerificationPane({ email: errData.email || "", phone: errData.phone || "" }, resendData);
        return;
      }

      const detailMsg = errData.detail || "Authentication failed. Please verify your credentials.";
      const isPasswordError = res.status === 401 || detailMsg.toLowerCase().includes("password");
      const isUsernameError = res.status === 404 || detailMsg.toLowerCase().includes("user");
      const heading = isPasswordError ? "Incorrect Password" : (isUsernameError ? "Account Not Found" : "Authentication Error");
      const targetInput = isPasswordError ? "loginPassword" : "loginUsername";
      showLoginError(heading, detailMsg, targetInput);
      showToast(detailMsg, true);
      return;
    }

    const user = await res.json();
    clearLoginError();
    await finishAgriSmartSignIn(user, `Welcome back, ${user.full_name} (${user.role.toUpperCase()})!`);
  } catch (err) {
    console.error("Login failed:", err);
    showLoginError("Network Error", err.message || "Failed to contact AgriSmart server.", "loginPassword");
    showToast(err.message, true);
  }
}

function clearRegisterError() {
  const alertEl = document.getElementById("registerErrorAlert");
  if (alertEl) alertEl.classList.add("hidden");
}

function showRegisterError(heading, message) {
  const alertEl = document.getElementById("registerErrorAlert");
  const headingEl = document.getElementById("registerErrorHeading");
  const msgEl = document.getElementById("registerErrorMessage");
  if (headingEl) headingEl.textContent = heading;
  if (msgEl) msgEl.textContent = message;
  if (alertEl) alertEl.classList.remove("hidden");
  refreshIcons();
}

async function handleAuthRegister(e) {
  if (e && e.preventDefault) e.preventDefault();
  clearRegisterError();
  const role = document.getElementById("regRole").value;
  const fullName = document.getElementById("regFullName").value.trim();
  const entityName = document.getElementById("regEntityName").value.trim();
  const email = document.getElementById("regEmail")?.value.trim().toLowerCase() || "";
  const phone = document.getElementById("regPhone").value.trim();
  const verificationChannel = document.getElementById("regVerifyChannel")?.value || "email";
  const locationName = document.getElementById("regLocationName").value.trim();
  const username = document.getElementById("regUsername").value.trim();
  const password = document.getElementById("regPassword").value.trim();

  if (!username || !password || !fullName || !entityName || !locationName || !email || !phone) {
    showRegisterError("Missing Fields", "Please fill in all required fields including valid email and phone number.");
    return;
  }

  if (password.length < 10) {
    showRegisterError("Weak Password", "Password must be at least 10 characters.");
    document.getElementById("regPassword")?.focus();
    return;
  }

  const emailErr = validateEmailAddress(email, true);
  if (emailErr) {
    showRegisterError("Invalid Email Address", emailErr);
    document.getElementById("regEmail")?.focus();
    return;
  }

  const phoneErr = validatePhoneNumber(phone, true);
  if (phoneErr) {
    showRegisterError("Invalid Phone Number", phoneErr);
    document.getElementById("regPhone")?.focus();
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        role,
        full_name: fullName,
        entity_name: entityName,
        email,
        location_name: locationName,
        phone,
        verification_channel: verificationChannel,
        username,
        password
      })
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || "Registration failed");
    }

    const verification = await res.json();
    openEmailVerificationPane({ email, phone }, verification);
    showToast(verification.message || "Enter the 6-digit verification code to activate your account.");
  } catch (err) {
    console.error("Registration error:", err);
    showRegisterError("Registration Failed", err.message);
    showToast(err.message, true);
  }
}

// ==========================================================================
//  PASSWORD RESET & CHANGE VIA EMAIL / PHONE VERIFICATION CODE
// ==========================================================================

function clearResetAlerts() {
  document.getElementById("resetErrorAlert")?.classList.add("hidden");
  document.getElementById("resetSuccessAlert")?.classList.add("hidden");
}

function showResetError(heading, message) {
  document.getElementById("resetSuccessAlert")?.classList.add("hidden");
  const alertEl = document.getElementById("resetErrorAlert");
  const hEl = document.getElementById("resetErrorHeading");
  const mEl = document.getElementById("resetErrorMessage");
  if (hEl) hEl.textContent = heading;
  if (mEl) mEl.textContent = message;
  if (alertEl) alertEl.classList.remove("hidden");
  refreshIcons();
}

function showResetSuccess(heading, message) {
  document.getElementById("resetErrorAlert")?.classList.add("hidden");
  const alertEl = document.getElementById("resetSuccessAlert");
  const hEl = document.getElementById("resetSuccessHeading");
  const mEl = document.getElementById("resetSuccessMessage");
  if (hEl) hEl.textContent = heading;
  if (mEl) mEl.textContent = message;
  if (alertEl) alertEl.classList.remove("hidden");
  refreshIcons();
}

function showResetStep(step) {
  const step1 = document.getElementById("resetStepRequest");
  const step2 = document.getElementById("resetStepConfirm");
  if (step === 1) {
    step1?.classList.remove("hidden");
    step2?.classList.add("hidden");
    document.getElementById("resetDevCodeBox")?.classList.add("hidden");
  } else {
    step1?.classList.add("hidden");
    step2?.classList.remove("hidden");
    document.getElementById("resetCode")?.focus();
  }
  refreshIcons();
}

function selectResetChannel(channel) {
  const input = document.getElementById("resetChannel");
  if (input) input.value = channel;
  const emailBtn = document.getElementById("resetChannelEmailBtn");
  const phoneBtn = document.getElementById("resetChannelPhoneBtn");
  const activeEmail = "p-2.5 rounded-xl border border-emerald-500 bg-emerald-950/60 text-left transition flex items-center gap-2";
  const activePhone = "p-2.5 rounded-xl border border-harvest-500 bg-amber-950/40 text-left transition flex items-center gap-2";
  const idle = "p-2.5 rounded-xl border border-emerald-950 bg-slate-950 text-left transition flex items-center gap-2 opacity-70 hover:opacity-100";
  if (emailBtn) emailBtn.className = channel === "email" ? activeEmail : idle;
  if (phoneBtn) phoneBtn.className = channel === "phone" ? activePhone : idle;
}

function initResetPaneState() {
  clearResetAlerts();
  showResetStep(1);
  const user = state.currentUser;
  const idWrap = document.getElementById("resetIdentifierWrap");
  const idInput = document.getElementById("resetIdentifier");
  const setupCard = document.getElementById("resetContactSetupCard");
  const emailHint = document.getElementById("resetEmailHint");
  const phoneHint = document.getElementById("resetPhoneHint");
  const intro = document.getElementById("resetIntroText");

  if (user && user.token) {
    if (idWrap) idWrap.classList.add("hidden");
    if (idInput) idInput.value = user.email || user.phone || user.username || "";
    const hasEmail = Boolean((user.email || "").trim());
    const hasPhone = Boolean((user.phone || "").trim());
    if (emailHint) emailHint.textContent = hasEmail ? user.email : "Not saved yet";
    if (phoneHint) phoneHint.textContent = hasPhone ? user.phone : "Not saved yet";

    if (!hasEmail && !hasPhone) {
      setupCard?.classList.remove("hidden");
      document.getElementById("setupRecoveryEmail").value = user.email || "";
      document.getElementById("setupRecoveryPhone").value = user.phone || "";
    } else {
      setupCard?.classList.add("hidden");
    }
    selectResetChannel(hasEmail ? "email" : "phone");
    if (intro) intro.textContent = `Signed in as ${user.full_name || user.username}. Choose where to send your 6-digit password change code.`;
  } else {
    if (idWrap) idWrap.classList.remove("hidden");
    if (idInput) idInput.value = "";
    setupCard?.classList.add("hidden");
    if (emailHint) emailHint.textContent = "Registered email";
    if (phoneHint) phoneHint.textContent = "Registered phone";
    selectResetChannel("email");
    if (intro) intro.textContent = "Enter your registered email, phone number, or username to receive a 6-digit password reset code.";
  }
}

async function saveAccountRecoveryContact() {
  clearResetAlerts();
  const email = document.getElementById("setupRecoveryEmail")?.value.trim().toLowerCase() || "";
  const phone = document.getElementById("setupRecoveryPhone")?.value.trim() || "";

  const emailErr = validateEmailAddress(email, true);
  if (emailErr) {
    showResetError("Invalid Email Address", emailErr);
    return;
  }
  const phoneErr = validatePhoneNumber(phone, true);
  if (phoneErr) {
    showResetError("Invalid Phone Number", phoneErr);
    return;
  }

  try {
    const res = await authFetch(`${API_BASE}/api/auth/me/contact`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, phone })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || "Could not update contact details.");

    state.currentUser = data;
    sessionStorage.setItem("agri_current_user", JSON.stringify(data));
    initResetPaneState();
    showResetSuccess("Recovery Details Saved", "Your email and phone number are saved. Now choose a channel and request your verification code.");
  } catch (err) {
    showResetError("Update Failed", err.message);
  }
}

async function requestPasswordResetCode() {
  clearResetAlerts();
  const user = state.currentUser;
  const channel = document.getElementById("resetChannel")?.value || "email";
  const identifier = document.getElementById("resetIdentifier")?.value.trim() || "";

  if (!user?.token && !identifier) {
    showResetError("Missing Details", "Please enter your registered email address, phone number, or username.");
    document.getElementById("resetIdentifier")?.focus();
    return;
  }

  const btn = document.getElementById("btnRequestResetCode");
  if (btn) {
    btn.disabled = true;
    btn.classList.add("opacity-60", "cursor-not-allowed");
  }

  try {
    let res;
    if (user && user.token) {
      res = await authFetch(`${API_BASE}/api/auth/change-password/request-code`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel })
      });
    } else {
      res = await fetch(`${API_BASE}/api/auth/forgot-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier, channel })
      });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || "Failed to send verification code.");

    showResetStep(2);
    showResetSuccess("Verification Code Sent", data.message || `Code sent to ${data.destination_masked}. Expires in ${data.expires_in_minutes || 10} minutes.`);

    const devBox = document.getElementById("resetDevCodeBox");
    const devVal = document.getElementById("resetDevCodeVal");
    if (data.dev_code && devBox && devVal) {
      devVal.textContent = data.dev_code;
      devBox.classList.remove("hidden");
      if (data.smtp_warning) {
        showResetSuccess("Verification Code Ready", data.smtp_warning);
      }
    } else if (devBox) {
      devBox.classList.add("hidden");
    }
  } catch (err) {
    showResetError("Code Request Failed", err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove("opacity-60", "cursor-not-allowed");
    }
  }
}

async function submitPasswordReset(e) {
  if (e && e.preventDefault) e.preventDefault();
  clearResetAlerts();

  const user = state.currentUser;
  const channel = document.getElementById("resetChannel")?.value || "email";
  const identifier = document.getElementById("resetIdentifier")?.value.trim() || "";
  const code = document.getElementById("resetCode")?.value.trim() || "";
  const newPassword = document.getElementById("resetNewPassword")?.value.trim() || "";
  const confirmPassword = document.getElementById("resetConfirmPassword")?.value.trim() || "";

  if (!/^\d{6}$/.test(code)) {
    showResetError("Invalid Code", "Please enter the 6-digit verification code.");
    document.getElementById("resetCode")?.focus();
    return;
  }
  if (newPassword.length < 10) {
    showResetError("Weak Password", "New password must be at least 10 characters.");
    document.getElementById("resetNewPassword")?.focus();
    return;
  }
  if (newPassword !== confirmPassword) {
    showResetError("Password Mismatch", "New password and confirm password do not match.");
    document.getElementById("resetConfirmPassword")?.focus();
    return;
  }

  const btn = document.getElementById("btnConfirmPasswordReset");
  if (btn) {
    btn.disabled = true;
    btn.classList.add("opacity-60", "cursor-not-allowed");
  }

  try {
    const fetcher = (user && user.token) ? authFetch : fetch;
    const res = await fetcher(`${API_BASE}/api/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: (user && user.token) ? "" : identifier,
        channel,
        code,
        new_password: newPassword
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || "Could not verify code or update password.");

    document.getElementById("resetStepConfirm")?.reset();
    document.getElementById("resetDevCodeBox")?.classList.add("hidden");
    showToast("Password updated successfully! Please sign in with your new password.");

    if (user && user.token) {
      document.getElementById("authModal")?.close();
    } else {
      switchAuthTab("login");
      showResetSuccess("Password Updated", data.message || "You can now sign in with your new password.");
    }
  } catch (err) {
    showResetError("Password Reset Failed", err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove("opacity-60", "cursor-not-allowed");
    }
  }
}

function logoutUser(silent = false) {
  state.currentUser = null;
  state.listings = [];
  state.livestock = [];
  state.buyers = [];
  state.orders = [];
  state.commodities = [];
  sessionStorage.removeItem("agri_current_user");
  const dropdown = document.getElementById("userDropdownMenu");
  if (dropdown) dropdown.classList.add("hidden");
  updateAuthUI();
  if (!silent) showToast("You have been signed out.");
}


function resetMarketplaceFilters() {
  const s = document.getElementById("searchInput");
  const c = document.getElementById("filterCategory");
  const o = document.getElementById("filterOrganic");
  const sort = document.getElementById("sortListings");
  if (s) s.value = "";
  if (c) c.value = "";
  if (o) o.checked = false;
  if (sort) sort.value = "newest";
  renderListings();
}

function setupFilters() {
  const search = document.getElementById("searchInput");
  const cat = document.getElementById("filterCategory");
  const organic = document.getElementById("filterOrganic");
  const sort = document.getElementById("sortListings");

  [search, cat, organic, sort].forEach(el => {
    if (el) {
      el.addEventListener("input", renderListings);
    }
  });

  // Set default dates
  const today = new Date().toISOString().split("T")[0];
  const harvestInput = document.getElementById("flHarvestDate");
  if (harvestInput) harvestInput.value = today;

  const inTwoWeeks = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
  const needByInput = document.getElementById("brNeedByDate");
  if (needByInput) needByInput.value = inTwoWeeks;
}

// --- DATA FETCHING WITH AUTO-RETRY ---
// Show a friendly "Server starting..." banner instead of crashing
function showServerStartingBanner(attempt, maxAttempts) {
  let banner = document.getElementById("serverStartBanner");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "serverStartBanner";
    banner.style.cssText = "position:fixed;top:70px;left:50%;transform:translateX(-50%);z-index:9999;background:#064e3b;border:1px solid #10b981;border-radius:12px;padding:12px 20px;color:#fff;font-size:13px;display:flex;align-items:center;gap:10px;box-shadow:0 8px 32px rgba(0,0,0,0.4);max-width:420px;";
    document.body.appendChild(banner);
  }
  const dots = ".".repeat((attempt % 3) + 1);
  banner.innerHTML = `
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
    <div>
      <div style="font-weight:700;color:#34d399">Connecting to AgriSmart${dots}</div>
      <div style="font-size:11px;color:#6ee7b7;margin-top:2px">Loading marketplace data, please wait...</div>
    </div>
  `;
}

function hideServerStartingBanner() {
  const banner = document.getElementById("serverStartBanner");
  if (banner) banner.remove();
}

async function waitForServer(maxAttempts = 20) {
  for (let i = 1; i <= maxAttempts; i++) {
    try {
      showServerStartingBanner(i, maxAttempts);
      const res = await fetch(`${API_BASE}/api/system/status`, { cache: "no-cache" });
      if (res.ok) {
        hideServerStartingBanner();
        return true;
      }
    } catch (e) {
      // Server not ready yet
    }
    // Wait 1.5 seconds before next attempt
    await new Promise(r => setTimeout(r, 1500));
  }
  hideServerStartingBanner();
  return false;
}

async function loadInitialData() {
  if (!state.currentUser || !state.currentUser.token) {
    return;
  }
  // Wait for server to be ready (handles the case where backend is still starting up)
  const serverReady = await waitForServer(20);
  if (!serverReady) {
    showToast("Unable to connect to AgriSmart right now. Please refresh the page.", true);
    // Show a clean retry card on the home tab
    const hub = document.getElementById("tab-hub");
    if (hub) {
      const errCard = document.createElement("div");
      errCard.style.cssText = "padding:20px;border-radius:12px;background:#1a0505;border:1px solid #ef4444;color:#fff;margin-bottom:16px;";
      errCard.innerHTML = `
        <div style="font-size:15px;font-weight:700;color:#f87171;margin-bottom:6px">Service Temporarily Unavailable</div>
        <div style="font-size:13px;color:#fca5a5;margin-bottom:10px">
          AgriSmart could not reach the marketplace service. Please refresh the page or try again in a moment.
        </div>
        <div style="margin-top:10px;">
          <button onclick="location.reload()" style="background:#10b981;color:#000;border:none;border-radius:8px;padding:8px 16px;font-weight:700;cursor:pointer;">
            Reload Page
          </button>
        </div>
      `;
      hub.prepend(errCard);
    }
    return;
  }

  try {
    const [commoditiesRes, listingsRes, livestockRes, buyersRes, ordersRes] = await Promise.all([
      authFetch(`${API_BASE}/api/commodities`),
      authFetch(`${API_BASE}/api/listings`),
      authFetch(`${API_BASE}/api/livestock`),
      authFetch(`${API_BASE}/api/buyers`),
      authFetch(`${API_BASE}/api/orders`)
    ]);

    if (!commoditiesRes.ok || !listingsRes.ok || !buyersRes.ok || !ordersRes.ok) {
      return;
    }

    state.commodities = await commoditiesRes.json();
    state.listings = await listingsRes.json();
    state.livestock = livestockRes.ok ? await livestockRes.json() : [];
    state.buyers = await buyersRes.json();
    state.orders = await ordersRes.json();

    populateCommodityDropdowns();
    updateKPISummaries();
    renderListings();
    renderBuyerMarketFeed();
    renderLivestock();
    loadMyLivestockListings();
    renderMatchListingSelector();
    renderOrders();
    populateTicker();

    // Default price intelligence view
    if (state.commodities.length > 0) {
      loadPricingData(state.commodities[0].crop_name);
    }

    // Default fair price calculation
    triggerFairPriceRecalculation();

    // Load top marketplace matches as initial view in Matchmaker
    loadTopMarketplaceMatches();

    refreshIcons();
    showToast("Welcome to AgriSmart Marketplace!");

    // Load messaging, reviews, notifications
    if (state.currentUser) {
      loadConversations();
      loadMyReviews();
      pollNotificationCounts();
    }
  } catch (err) {
    console.error("Failed to load initial marketplace data:", err);
    showToast("Data load error. Please reload the page.", true);
  }
}

function populateCommodityDropdowns() {
  const selects = [
    document.getElementById("pricingCropSelect"),
    document.getElementById("flCropName"),
    document.getElementById("hubQuickCropSelect")
  ];

  selects.forEach(select => {
    if (!select) return;
    const prev = select.value;
    select.innerHTML = "";
    state.commodities.forEach(c => {
      const opt = document.createElement("option");
      opt.value = c.crop_name;
      opt.textContent = `${c.crop_name} (${c.category})`;
      select.appendChild(opt);
    });
    if (select.id === "flCropName") {
      const newOpt = document.createElement("option");
      newOpt.value = "__new__";
      newOpt.textContent = "+ Register a New Product...";
      select.appendChild(newOpt);
    }
    if (prev && Array.from(select.options).some(o => o.value === prev)) {
      select.value = prev;
    }
  });

  const datalist = document.getElementById("commodityDatalist");
  if (datalist) {
    datalist.innerHTML = "";
    state.commodities.forEach(c => {
      const opt = document.createElement("option");
      opt.value = c.crop_name;
      datalist.appendChild(opt);
    });
  }
}

function searchProductsFromHub() {
  const q = document.getElementById("hubProductSearchInput")?.value.trim() || "";
  const mSearch = document.getElementById("searchInput");
  if (mSearch) mSearch.value = q;
  switchTab("marketplace");
  renderListings();
}

function updateKPISummaries() {
  const totalSupplyKg = state.listings.reduce((sum, l) => sum + (l.quantity_kg || 0), 0);
  const totalBuyerKg = state.buyers.reduce((sum, b) => sum + (b.target_quantity_kg || 0), 0);

  const supplyEl = document.getElementById("statTotalSupply");
  const demandEl = document.getElementById("statBuyerDemand");
  const ordersCountEl = document.getElementById("ordersCount");

  if (supplyEl) supplyEl.textContent = `${(totalSupplyKg / 1000).toFixed(1)} tons`;
  if (demandEl) demandEl.textContent = `${(totalBuyerKg / 1000).toFixed(1)} tons`;
  if (ordersCountEl) ordersCountEl.textContent = state.orders.length;

  const hubSupply = document.getElementById("hubStatSupply");
  if (hubSupply) hubSupply.textContent = `${(totalSupplyKg / 1000).toFixed(1)} tons`;

  const hubDemand = document.getElementById("hubStatDemand");
  if (hubDemand) hubDemand.textContent = `${(totalBuyerKg / 1000).toFixed(1)} tons`;

  const hubListingsCount = document.getElementById("hubListingsCount");
  if (hubListingsCount) hubListingsCount.textContent = state.listings.length;

  const hubBuyersCount = document.getElementById("hubBuyersCount");
  if (hubBuyersCount) hubBuyersCount.textContent = state.buyers.length;

  const hubOrdersCount = document.getElementById("hubOrdersCount");
  if (hubOrdersCount) hubOrdersCount.textContent = state.orders.length;

  const hubLvCount = document.getElementById("hubLivestockPillCount");
  if (hubLvCount) hubLvCount.textContent = state.livestock.length;

  const hubLvKpi = document.getElementById("hubLivestockKpiCount");
  if (hubLvKpi) hubLvKpi.textContent = state.livestock.length;

  updateLivestockKPIs();
}

function populateTicker() {
  const ticker = document.getElementById("liveTicker");
  if (!ticker) return;

  ticker.innerHTML = state.commodities.slice(0, 7).map(c => {
    const isUp = Math.random() > 0.4;
    const delta = (Math.random() * 2.5 + 0.3).toFixed(1);
    return `
      <div class="flex items-center gap-1.5 cursor-pointer hover:text-emerald-400 transition" onclick="selectCropFromTicker('${c.crop_name}')">
        <span class="font-semibold text-slate-300">${c.crop_name}:</span>
        <span class="font-mono font-bold text-white">$${c.base_price.toFixed(2)}/kg</span>
        <span class="text-[10px] ${isUp ? 'text-emerald-400' : 'text-rose-400'} flex items-center">
          ${isUp ? '▲' : '▼'} ${delta}%
        </span>
      </div>
    `;
  }).join("");
}

function selectCropFromTicker(cropName) {
  const select = document.getElementById("pricingCropSelect");
  if (select) {
    select.value = cropName;
    loadPricingData(cropName);
    switchTab("pricing");
  }
}

// --- TAB 1: RENDER LISTINGS ---
function renderListings() {
  const grid = document.getElementById("listingsGrid");
  if (!grid) return;

  const searchQuery = (document.getElementById("searchInput")?.value || "").toLowerCase().trim();
  const catFilter   = document.getElementById("filterCategory")?.value || "";
  const organicOnly = document.getElementById("filterOrganic")?.checked || false;
  const sortBy      = document.getElementById("sortListings")?.value || "newest";

  // Filter — unlimited, all fields
  let filtered = state.listings.filter(item => {
    if (catFilter && item.category !== catFilter) return false;
    if (organicOnly && !item.is_organic) return false;
    if (searchQuery) {
      const hay = [
        item.crop_name, item.variety, item.farmer_name,
        item.farm_name, item.location_name, item.description,
        item.grade, item.category, item.phone || ""
      ].join(" ").toLowerCase();
      if (!hay.includes(searchQuery)) return false;
    }
    return true;
  });

  // Sort — no slice, show ALL results
  if (sortBy === "nearest" && state.userLat && state.userLng) {
    filtered.sort((a, b) => {
      const da = haversineKm(state.userLat, state.userLng, parseFloat(a.latitude), parseFloat(a.longitude)) ?? 999999;
      const db = haversineKm(state.userLat, state.userLng, parseFloat(b.latitude), parseFloat(b.longitude)) ?? 999999;
      return da - db;
    });
  }
  else if (sortBy === "price_low")   filtered.sort((a,b) => a.unit_price - b.unit_price);
  else if (sortBy === "price_high")  filtered.sort((a,b) => b.unit_price - a.unit_price);
  else if (sortBy === "volume_high") filtered.sort((a,b) => b.quantity_kg - a.quantity_kg);
  else                               filtered.sort((a,b) => b.id - a.id);

  const countBadge = document.getElementById("marketplaceSearchCount");
  if (countBadge) {
    countBadge.textContent = `${filtered.length} product${filtered.length === 1 ? "" : "s"}`;
  }

  if (filtered.length === 0) {
    const noInventory = state.listings.length === 0;
    grid.innerHTML = `
      <div class="col-span-full py-16 text-center text-slate-400">
        <i data-lucide="package-search" class="w-10 h-10 mx-auto text-slate-600 mb-2"></i>
        <p class="text-sm font-semibold text-slate-300">${noInventory ? "No produce batches listed yet." : "No produce matches your active filters."}</p>
        <p class="text-xs text-slate-500 mt-1">${noInventory ? "Farmers can publish harvest batches from the List Produce tab." : "Try clearing search terms or category filters."}</p>
      </div>
    `;
    refreshIcons();
    return;
  }

  grid.innerHTML = filtered.map(item => {
    const isPerishable = ["Fresh Tomato","Red Onion","Alphonso Mango"].includes(item.crop_name);
    const isJustPublished = state.lastPublishedListingId && Number(item.id) === Number(state.lastPublishedListingId);

    // Real distance badge
    let distBadge = "";
    if (state.userLat != null && state.userLng != null && item.latitude != null && item.longitude != null) {
      const km = haversineKm(state.userLat, state.userLng, parseFloat(item.latitude), parseFloat(item.longitude));
      if (km !== null) distBadge = `
        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-500/10 border border-blue-500/30 text-blue-300 text-[10px] font-semibold">
          <i data-lucide="navigation" class="w-2.5 h-2.5"></i>${km} km away
        </span>`;
    }

    const safeCrop = escapeHtml(item.crop_name);
    const safeCat = escapeHtml(item.category || "Produce");
    const safeVariety = escapeHtml(item.variety || "Standard");
    const safeGrade = escapeHtml(item.grade || "Grade A");
    const safeLoc = escapeHtml(item.location_name || "Agricultural Zone");
    const safeFarm = escapeHtml(item.farm_name || "Verified Farm");
    const safeFarmer = escapeHtml(item.farmer_name || "Producer");
    const safeDesc = escapeHtml(item.description || "");
    const safePhone = escapeHtml(item.phone || "");

    const placeholderInner = `<div class="text-center"><i data-lucide="wheat" class="w-10 h-10 text-emerald-600 mx-auto mb-1"></i>
      <span class="text-[11px] text-emerald-400 font-semibold block">${safeCrop}</span></div>`;
    const resolvedPhotoSrc = (item.photo_url && item.photo_url.length > 1)
      ? (item.photo_url.startsWith("http") ? item.photo_url : `${API_BASE}${item.photo_url}`)
      : "";
    const photoMedia = resolvedPhotoSrc
      ? `<img src="${escapeHtml(resolvedPhotoSrc)}" alt="${safeCrop}" loading="lazy"
           onerror="this.style.display='none';this.nextElementSibling.style.display='flex'"
           class="w-full h-full object-cover group-hover:scale-105 transition duration-300" />
         <div style="display:none" class="w-full h-full bg-gradient-to-br from-emerald-950 via-slate-900 to-slate-950 items-center justify-center">
           ${placeholderInner}</div>`
      : `<div class="w-full h-full bg-gradient-to-br from-emerald-950 via-slate-900 to-slate-950 flex items-center justify-center">${placeholderInner}</div>`;

    const photoHtml = `
      <div class="relative w-full h-40 rounded-t-xl border-b border-emerald-900/40 overflow-hidden bg-slate-950">
        ${photoMedia}
        <div class="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-slate-950/90 to-transparent"></div>
        ${isJustPublished ? `<span class="absolute top-2.5 left-2.5 px-2.5 py-0.5 rounded-full bg-emerald-500 text-slate-950 text-[10px] font-extrabold uppercase tracking-wide shadow">Just Published</span>` : ""}
        <span class="pointer-events-none absolute bottom-2 right-2.5 px-2 py-0.5 rounded-md bg-slate-950/85 border border-emerald-800/60 text-[10px] text-emerald-300 font-semibold flex items-center gap-1 opacity-90 group-hover:opacity-100">
          <i data-lucide="eye" class="w-3 h-3"></i> View Details
        </span>
      </div>`;

    // Phone link
    const phoneHtml = safePhone
      ? `<div class="flex items-center gap-1 text-[11px] text-emerald-300 mt-0.5">
           <i data-lucide="phone" class="w-3 h-3 text-emerald-500"></i>
           <a href="tel:${safePhone}" class="hover:underline">${safePhone}</a>
         </div>`
      : "";

    return `
      <div role="button" tabindex="0" onclick="handleProduceCardClick(event, ${item.id})"
        onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openProductDetailModal(${item.id});}"
        class="produce-card group cursor-pointer rounded-xl bg-slate-900/85 border ${isJustPublished ? 'border-emerald-400 shadow-lg shadow-emerald-900/30' : 'border-emerald-900/40'} hover:border-emerald-500/70 flex flex-col overflow-hidden focus:outline-none focus:ring-2 focus:ring-emerald-500">
        ${photoHtml}
        <div class="p-5 space-y-3 flex-1 flex flex-col justify-between">
          <div class="space-y-3">
            <!-- Pills Row -->
            <div class="flex items-center justify-between text-xs flex-wrap gap-1">
              <span class="px-2 py-0.5 rounded-md bg-slate-950 text-slate-400 border border-emerald-950 font-medium">${safeCat}</span>
              <div class="flex items-center gap-1.5 flex-wrap">
                ${item.is_organic ? `<span class="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 font-bold flex items-center gap-1"><i data-lucide="leaf" class="w-3 h-3"></i> Organic</span>` : ""}
                <span class="px-2 py-0.5 rounded-md bg-emerald-950 text-emerald-300 border border-emerald-800/60 font-semibold">${safeGrade}</span>
                ${distBadge}
              </div>
            </div>
            <!-- Title -->
            <div>
              <h3 class="text-base font-bold text-white group-hover:text-emerald-300 transition tracking-tight">${safeCrop}</h3>
              <p class="text-xs text-emerald-400 font-medium">${safeVariety}</p>
            </div>
            <!-- Farm + Location + Phone -->
            <div class="space-y-1 text-xs border-t border-emerald-950 pt-2.5">
              <div class="flex items-center gap-1.5 text-slate-300 font-medium">
                <i data-lucide="map-pin" class="w-3.5 h-3.5 text-slate-500"></i>${safeLoc}
              </div>
              <div class="flex items-center gap-1.5 text-slate-400 text-[11px]">
                <i data-lucide="user" class="w-3.5 h-3.5 text-slate-500"></i>${safeFarm} (${safeFarmer})
              </div>
              ${phoneHtml}
            </div>
            <!-- Price / Qty box -->
            <div class="grid grid-cols-2 gap-2 p-2.5 rounded-lg bg-slate-950/70 border border-emerald-900/30 text-xs">
              <div>
                <span class="text-[10px] text-slate-500 uppercase font-semibold">Available Batch</span>
                <div class="font-bold text-white text-sm">${Number(item.quantity_kg).toLocaleString()} kg</div>
                <span class="text-[10px] text-slate-400">${(Number(item.quantity_kg)/1000).toFixed(1)} tons</span>
              </div>
              <div class="text-right">
                <span class="text-[10px] text-slate-500 uppercase font-semibold">Asking Rate</span>
                <div class="font-bold text-emerald-400 text-sm">$${Number(item.unit_price).toFixed(2)} / kg</div>
                <span class="text-[10px] text-slate-400">$${(Number(item.unit_price)*1000).toFixed(0)} / ton</span>
              </div>
            </div>
            <!-- Shelf life -->
            <div class="flex items-center justify-between text-[11px] text-slate-400">
              <span class="flex items-center gap-1">
                <i data-lucide="calendar" class="w-3 h-3 text-slate-500"></i>Harvest: ${escapeHtml(item.harvest_date || "")}
              </span>
              <span class="font-medium ${isPerishable ? "text-amber-400" : "text-slate-400"}">${item.shelf_life_days}d shelf life</span>
            </div>
            ${safeDesc ? `<p class="text-xs text-slate-400 line-clamp-2 leading-relaxed italic bg-slate-950/40 p-2 rounded">"${safeDesc}"</p>` : ""}
          </div>
          <!-- Actions -->
          <div class="grid grid-cols-3 gap-2 mt-4 pt-3 border-t border-emerald-950">
            <button type="button" onclick="triggerMatchForListing(${item.id})" class="px-2 py-1.5 rounded-lg bg-emerald-950 hover:bg-emerald-900 text-emerald-300 border border-emerald-700/60 text-xs font-semibold flex items-center justify-center gap-1 transition">
              <i data-lucide="zap" class="w-3.5 h-3.5 text-harvest-400"></i>Match
            </button>
            <button type="button" onclick="openChatWithListing(${item.id})" class="px-2 py-1.5 rounded-lg bg-blue-950 hover:bg-blue-900 text-blue-300 border border-blue-700/60 text-xs font-semibold flex items-center justify-center gap-1 transition">
              <i data-lucide="message-circle" class="w-3.5 h-3.5"></i>Chat
            </button>
            <button type="button" onclick="quickOrderFromListing(${item.id})" class="px-2 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-slate-950 text-xs font-bold flex items-center justify-center gap-1 shadow-sm transition">
              <i data-lucide="shopping-cart" class="w-3.5 h-3.5"></i>Order
            </button>
          </div>
        </div>
      </div>
    `;
  }).join("");

  refreshIcons();
}

function handleProduceCardClick(event, listingId) {
  if (event && event.target && event.target.closest("button, a")) return;
  openProductDetailModal(listingId);
}

function openProductDetailModal(listingId) {
  const item = state.listings.find(l => Number(l.id) === Number(listingId));
  const modal = document.getElementById("productDetailModal");
  if (!item || !modal) return;

  const photoImg = document.getElementById("pdPhotoImg");
  const photoPlaceholder = document.getElementById("pdPhotoPlaceholder");
  const photoLabel = document.getElementById("pdPhotoLabel");
  const resolvedPhoto = (item.photo_url && item.photo_url.length > 1)
    ? (item.photo_url.startsWith("http") ? item.photo_url : `${API_BASE}${item.photo_url}`)
    : "";

  if (photoLabel) photoLabel.textContent = item.crop_name || "Verified Produce";
  if (resolvedPhoto && photoImg) {
    photoImg.src = resolvedPhoto;
    photoImg.alt = item.crop_name || "Product photo";
    photoImg.classList.remove("hidden");
    if (photoPlaceholder) photoPlaceholder.classList.add("hidden");
    photoImg.onerror = () => {
      photoImg.classList.add("hidden");
      if (photoPlaceholder) photoPlaceholder.classList.remove("hidden");
    };
  } else {
    if (photoImg) photoImg.classList.add("hidden");
    if (photoPlaceholder) photoPlaceholder.classList.remove("hidden");
  }

  const badges = [];
  badges.push(`<span class="px-2 py-0.5 rounded-md bg-slate-950 text-slate-300 border border-emerald-900 text-[11px] font-medium">${escapeHtml(item.category || "Produce")}</span>`);
  badges.push(`<span class="px-2 py-0.5 rounded-md bg-emerald-950 text-emerald-300 border border-emerald-800/60 text-[11px] font-semibold">${escapeHtml(item.grade || "Grade A")}</span>`);
  if (item.is_organic) {
    badges.push(`<span class="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 text-[11px] font-bold">Organic Certified</span>`);
  }
  const pdBadges = document.getElementById("pdBadges");
  if (pdBadges) pdBadges.innerHTML = badges.join("");

  document.getElementById("pdTitle").textContent = item.crop_name || "Produce";
  document.getElementById("pdVariety").textContent = item.variety || "Standard Prime";
  document.getElementById("pdPrice").textContent = `$${Number(item.unit_price).toFixed(2)} / kg`;
  document.getElementById("pdPriceTon").textContent = `$${(Number(item.unit_price) * 1000).toFixed(0)} / ton`;
  document.getElementById("pdQuantity").textContent = `${Number(item.quantity_kg).toLocaleString()} kg`;
  document.getElementById("pdTons").textContent = `${(Number(item.quantity_kg) / 1000).toFixed(1)} tons`;
  document.getElementById("pdHarvest").textContent = item.harvest_date || "--";
  document.getElementById("pdShelfLife").textContent = `${item.shelf_life_days || 30} days`;

  let distText = item.location_name || "Region Hub";
  if (state.userLat != null && state.userLng != null && item.latitude != null && item.longitude != null) {
    const km = haversineKm(state.userLat, state.userLng, parseFloat(item.latitude), parseFloat(item.longitude));
    if (km !== null) distText = `${km} km away`;
  }
  document.getElementById("pdDistance").textContent = distText;
  document.getElementById("pdFarm").textContent = `${item.farm_name || "Farm"} — Managed by ${item.farmer_name || "Producer"}`;
  document.getElementById("pdLocation").textContent = item.location_name || "--";

  const phoneRow = document.getElementById("pdPhoneRow");
  const phoneLink = document.getElementById("pdPhoneLink");
  if (item.phone && phoneRow && phoneLink) {
    phoneLink.textContent = item.phone;
    phoneLink.href = `tel:${item.phone}`;
    phoneRow.classList.remove("hidden");
  } else if (phoneRow) {
    phoneRow.classList.add("hidden");
  }

  const descWrap = document.getElementById("pdDescriptionWrap");
  const descEl = document.getElementById("pdDescription");
  if (item.description && descWrap && descEl) {
    descEl.textContent = item.description;
    descWrap.classList.remove("hidden");
  } else if (descWrap) {
    descWrap.classList.add("hidden");
  }

  const btnMatch = document.getElementById("pdBtnMatch");
  const btnChat = document.getElementById("pdBtnChat");
  const btnOrder = document.getElementById("pdBtnOrder");
  const btnDelete = document.getElementById("pdBtnDelete");

  if (btnMatch) btnMatch.onclick = () => { modal.close(); triggerMatchForListing(item.id); };
  if (btnChat) btnChat.onclick = () => { modal.close(); openChatWithListing(item.id); };
  if (btnOrder) btnOrder.onclick = () => { modal.close(); quickOrderFromListing(item.id); };

  const canDelete = state.currentUser && (state.currentUser.role === "admin" || Number(state.currentUser.id) === Number(item.user_id));
  if (btnDelete) {
    btnDelete.classList.toggle("hidden", !canDelete);
    btnDelete.onclick = async () => {
      modal.close();
      await deleteMyListing(item.id);
    };
  }

  modal.showModal();
  refreshIcons();
}

// --- TAB 2: SMART BUYER MATCHMAKER
// --- TAB 2: SMART BUYER MATCHMAKER ---
function renderMatchListingSelector() {
  const container = document.getElementById("matchListingSelector");
  if (!container) return;

  if (!state.listings || state.listings.length === 0) {
    container.innerHTML = `<div class="p-4 text-center text-xs text-slate-500 border border-emerald-900/30 rounded-lg bg-slate-950/40">No active produce batches yet. Farmers can list produce from List Produce.</div>`;
    return;
  }

  container.innerHTML = state.listings.map(item => {
    const isSelected = item.id === state.selectedMatchListingId;
    return `
      <div onclick="selectMatchListing(${item.id})"
        class="cursor-pointer p-3 rounded-lg border transition ${isSelected ? 'bg-emerald-950/80 border-emerald-500 text-white' : 'bg-slate-950/60 border-emerald-900/30 text-slate-300 hover:border-emerald-800'}">
        <div class="flex items-center justify-between text-xs">
          <span class="font-bold text-white">${item.crop_name}</span>
          <span class="text-[10px] px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700">${item.grade}</span>
        </div>
        <div class="text-[11px] text-slate-400 mt-1 flex justify-between">
          <span>${item.farm_name}</span>
          <span class="font-mono text-emerald-400">$${item.unit_price.toFixed(2)}/kg</span>
        </div>
        <div class="text-[10px] text-slate-500 mt-0.5 flex justify-between">
          <span>${item.location_name}</span>
          <span>${(item.quantity_kg/1000).toFixed(1)}t available</span>
        </div>
      </div>
    `;
  }).join("");
}

function selectMatchListing(listingId) {
  state.selectedMatchListingId = listingId;
  renderMatchListingSelector();
  runMatchingForListing(listingId);
}

function triggerMatchForListing(listingId) {
  state.selectedMatchListingId = listingId;
  switchTab("matchmaker");
  renderMatchListingSelector();
  runMatchingForListing(listingId);
}

async function runMatchingForListing(listingId) {
  const container = document.getElementById("matchResultsContainer");
  const summaryLabel = document.getElementById("matchSummaryLabel");
  const listing = state.listings.find(l => l.id === listingId);

  if (!listing) return;

  if (summaryLabel) {
    summaryLabel.innerHTML = `Evaluating buyers for <strong class="text-emerald-300">${listing.crop_name}</strong> (${listing.grade}, ${(listing.quantity_kg/1000).toFixed(1)}t) from ${listing.farm_name}...`;
  }

  container.innerHTML = `
    <div class="p-8 text-center text-slate-400 space-y-2">
      <div class="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-emerald-500"></div>
      <p class="text-xs">Evaluating freight distance, price tolerances, and volume fulfillments...</p>
    </div>
  `;

  try {
    const res = await authFetch(`${API_BASE}/api/listings/${listingId}/matches`);
    const matches = await res.json();

    if (summaryLabel) {
      summaryLabel.innerHTML = `Found <strong class="text-white">${matches.length}</strong> qualified institutional buyers for <strong class="text-emerald-300">${listing.crop_name}</strong> (${listing.location_name}).`;
    }

    renderMatchCards(matches, listing);
  } catch (err) {
    console.error("Match calculation error:", err);
    container.innerHTML = `<div class="p-4 rounded-lg bg-rose-950/40 border border-rose-800 text-xs text-rose-300">Failed to calculate matches.</div>`;
  }
}

async function loadTopMarketplaceMatches() {
  const container = document.getElementById("matchResultsContainer");
  const summaryLabel = document.getElementById("matchSummaryLabel");

  if (summaryLabel) {
    summaryLabel.textContent = "Top compatible buyer and farmer matches across the marketplace.";
  }

  container.innerHTML = `
    <div class="p-8 text-center text-slate-400 space-y-2">
      <div class="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-emerald-500"></div>
      <p class="text-xs">Finding top compatible buyers and farmers...</p>
    </div>
  `;

  try {
    const res = await authFetch(`${API_BASE}/api/matchmaker/top-matches`);
    if (!res.ok) throw new Error(`Server error: ${res.status}`);
    const topMatches = await res.json();
    renderMarketwideMatches(topMatches);
  } catch (err) {
    console.error("Failed top matches:", err);
    container.innerHTML = `<div class="p-4 rounded-lg bg-rose-950/40 border border-rose-800 text-xs text-rose-300">Failed to load top marketplace matches. Please try again.</div>`;
  }
}

function renderMatchCards(matches, listing) {
  const container = document.getElementById("matchResultsContainer");
  if (!container) return;

  if (matches.length === 0) {
    container.innerHTML = `
      <div class="p-12 text-center rounded-xl bg-slate-900/60 border border-emerald-900/40 text-slate-400 space-y-2">
        <i data-lucide="shield-alert" class="w-8 h-8 mx-auto text-amber-400"></i>
        <h4 class="text-sm font-bold text-white">No Direct Single-Buyer Matches Found</h4>
        <p class="text-xs text-slate-400 max-w-md mx-auto">
          Current buyers for ${listing.crop_name} either have a lower budget or exceed the maximum delivery distance. Try adjusting your asking price using the Fair-Price Advisor.
        </p>
      </div>
    `;
    refreshIcons();
    return;
  }

  container.innerHTML = matches.map(m => {
    const b = m.buyer;
    const bd = m.breakdown;
    const scoreColor = m.score >= 85 ? 'text-emerald-400 stroke-emerald-500' : (m.score >= 70 ? 'text-teal-400 stroke-teal-500' : 'text-amber-400 stroke-amber-500');

    return `
      <div class="p-5 rounded-xl bg-slate-900/90 border border-emerald-800/40 space-y-4 hover:border-emerald-600/50 transition">
        <!-- Header: Buyer Name & Match Score Circle -->
        <div class="flex items-start justify-between gap-4">
          <div class="space-y-1">
            <div class="flex items-center gap-2">
              <span class="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-950 text-slate-300 border border-slate-800">
                ${b.company_type}
              </span>
              <span class="text-xs text-slate-400">Needs by: <strong>${b.need_by_date}</strong></span>
            </div>
            <h4 class="text-base font-bold text-white">${b.buyer_name}</h4>
            <p class="text-xs text-slate-400 flex items-center gap-1.5">
              <i data-lucide="map-pin" class="w-3.5 h-3.5 text-slate-500"></i>
              ${escapeHtml(b.location_name || "Location not provided")} &bull; <strong class="text-emerald-300">${bd.distance_km == null ? "Distance unavailable" : `${Number(bd.distance_km).toFixed(1)} km away`}</strong>
            </p>
          </div>

          <!-- Circular Score Badge -->
          <div class="flex flex-col items-center">
            <div class="relative w-14 h-14 flex items-center justify-center">
              <svg class="w-14 h-14 -rotate-90">
                <circle cx="28" cy="28" r="22" stroke="currentColor" stroke-width="4" class="text-slate-800" fill="transparent" />
                <circle cx="28" cy="28" r="22" stroke="currentColor" stroke-width="4" class="${scoreColor}" fill="transparent"
                  stroke-dasharray="138.2" stroke-dashoffset="${138.2 - (138.2 * m.score) / 100}" stroke-linecap="round" />
              </svg>
              <span class="absolute text-xs font-black text-white">${Math.round(m.score)}%</span>
            </div>
            <span class="text-[9px] uppercase tracking-wider text-slate-400 font-semibold mt-1">Match Index</span>
          </div>
        </div>

        <!-- Metric Component Bars -->
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-emerald-950 text-xs">
          <div class="p-2 rounded bg-slate-950/60 border border-emerald-950">
            <div class="text-[10px] text-slate-500 font-medium">Buyer Budget</div>
            <div class="font-bold text-white text-xs">$${b.max_budget_per_kg.toFixed(2)}/kg</div>
            <div class="text-[10px] text-emerald-400">Score: ${bd.price_score}/25</div>
          </div>
          <div class="p-2 rounded bg-slate-950/60 border border-emerald-950">
            <div class="text-[10px] text-slate-500 font-medium">Requested Volume</div>
            <div class="font-bold text-white text-xs">${(b.target_quantity_kg).toLocaleString()} kg</div>
            <div class="text-[10px] text-emerald-400">Score: ${bd.volume_score}/15</div>
          </div>
          <div class="p-2 rounded bg-slate-950/60 border border-emerald-950">
            <div class="text-[10px] text-slate-500 font-medium">Min Quality Grade</div>
            <div class="font-bold text-white text-xs">${b.min_grade}</div>
            <div class="text-[10px] text-emerald-400">Score: ${bd.grade_score}/15</div>
          </div>
          <div class="p-2 rounded bg-slate-950/60 border border-emerald-950">
            <div class="text-[10px] text-slate-500 font-medium">Est. Freight Cost</div>
            <div class="font-bold text-white text-xs">${Number.isFinite(Number(bd.estimated_freight_cost)) && bd.estimated_freight_cost !== null ? `$${Number(bd.estimated_freight_cost).toFixed(2)}` : "Unavailable"}</div>
            <div class="text-[10px] text-emerald-400">Score: ${bd.distance_score}/15</div>
          </div>
        </div>

        <!-- Match Breakdown -->
        <div class="p-3 rounded-lg bg-emerald-950/30 border border-emerald-900/40 text-xs space-y-1.5">
          <div class="text-[11px] font-bold text-emerald-300 flex items-center gap-1.5">
            <i data-lucide="check-check" class="w-3.5 h-3.5 text-harvest-400"></i>
            Matching Engine Breakdown:
          </div>
          <ul class="space-y-1 text-slate-300 text-[11px] pl-4 list-disc">
            ${(bd.insights || []).map(i => `<li>${escapeHtml(i)}</li>`).join("")}
          </ul>
        </div>

        <!-- Execute Contract Action -->
        <div class="flex items-center justify-end gap-3 pt-2">
          <button onclick="openContractModalById(${listing.id}, ${b.id}, ${listing.quantity_kg}, ${listing.unit_price}, ${bd.distance_km == null ? 0 : bd.distance_km})"
            class="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold text-xs flex items-center gap-1.5 shadow-md shadow-emerald-900/40 transition">
            <i data-lucide="handshake" class="w-4 h-4"></i>
            Initiate Trade Contract
          </button>
        </div>
      </div>
    `;
  }).join("");

  refreshIcons();
}

function renderMarketwideMatches(topMatches) {
  const container = document.getElementById("matchResultsContainer");
  if (!container) return;

  if (topMatches.length === 0) {
    container.innerHTML = `<div class="p-8 text-center text-slate-400">No active pairs meeting criteria.</div>`;
    return;
  }

  container.innerHTML = topMatches.map(m => {
    const l = m.listing;
    const b = m.buyer;
    const bd = m.breakdown;
    return `
      <div class="p-4 rounded-xl bg-slate-900/80 border border-emerald-900/40 space-y-3">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2">
            <span class="px-2 py-0.5 rounded bg-brand-500/10 text-brand-400 font-bold text-xs">${l.crop_name}</span>
            <span class="text-xs text-slate-400">${bd.distance_km == null ? "Distance unavailable" : `${Number(bd.distance_km).toFixed(1)} km distance`}</span>
          </div>
          <span class="px-2.5 py-0.5 rounded-full bg-emerald-950 text-emerald-300 border border-emerald-700 font-black text-xs">
            ${Math.round(m.score)}% Match
          </span>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-950/60 p-3 rounded-lg border border-emerald-950">
          <div>
            <span class="text-[10px] text-slate-500 uppercase font-semibold">Farmer (Seller)</span>
            <div class="font-bold text-white">${l.farmer_name}</div>
            <div class="text-slate-400 text-[11px]">${l.location_name} &bull; ${(l.quantity_kg/1000).toFixed(1)}t @ $${l.unit_price.toFixed(2)}/kg</div>
          </div>
          <div>
            <span class="text-[10px] text-slate-500 uppercase font-semibold">Enterprise Buyer</span>
            <div class="font-bold text-harvest-400">${b.buyer_name}</div>
            <div class="text-slate-400 text-[11px]">${b.location_name} &bull; Target ${(b.target_quantity_kg/1000).toFixed(1)}t @ max $${b.max_budget_per_kg.toFixed(2)}/kg</div>
          </div>
        </div>

        <div class="flex items-center justify-between text-xs pt-1">
          <span class="text-[11px] text-slate-400 italic">${escapeHtml((bd.insights && bd.insights[0]) || 'High mutual compatibility')}</span>
          <button onclick="openContractModalById(${l.id}, ${b.id}, ${Math.min(l.quantity_kg, b.target_quantity_kg)}, ${l.unit_price}, ${bd.distance_km == null ? 0 : bd.distance_km})"
            class="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold text-xs flex items-center gap-1 transition">
            <i data-lucide="handshake" class="w-3.5 h-3.5"></i> Connect & Trade
          </button>
        </div>
      </div>
    `;
  }).join("");

  refreshIcons();
}

// --- TAB 3: PRICE INTELLIGENCE & CHART.JS ---
async function loadPricingData(cropName) {
  if (!cropName) return;
  state.activePricingCrop = cropName;
  const statusEl = document.getElementById("chartStatusText");
  if (statusEl) statusEl.textContent = `Loading analytics for ${cropName}...`;

  try {
    const res = await authFetch(`${API_BASE}/api/pricing/${encodeURIComponent(cropName)}`);
    if (!res.ok) throw new Error(`Pricing request failed (${res.status})`);
    const data = await res.json();

    // Update KPI metrics
    document.getElementById("priceCurrentSpot").textContent = `$${data.current_spot_price.toFixed(2)} / kg`;
    const changeEl = document.getElementById("price24hChange");
    if (changeEl) {
      const isPositive = data.change_24h_pct >= 0;
      changeEl.textContent = `${isPositive ? '+' : ''}${data.change_24h_pct}% (24h)`;
      changeEl.className = `text-xs font-semibold ${isPositive ? 'text-emerald-400' : 'text-rose-400'}`;
    }

    const forecastTarget = data.forecast[data.forecast.length - 1].predicted_price;
    const projChangePct = (((forecastTarget - data.current_spot_price) / data.current_spot_price) * 100).toFixed(1);
    document.getElementById("price30dProjected").textContent = `$${forecastTarget.toFixed(2)} / kg`;
    document.getElementById("priceForecastChange").textContent = `${projChangePct >= 0 ? '+' : ''}${projChangePct}% 30-day projection`;

    document.getElementById("priceVolatility").textContent = data.volatility_score;
    document.getElementById("priceSpread").textContent = `${data.farmgate_vs_retail_spread}%`;

    // Advisory
    document.getElementById("priceTrendPill").textContent = data.trend;
    document.getElementById("priceAdvisoryText").textContent = data.fair_price_advisory;

    // Render Chart
    renderChart(data);

    if (statusEl) statusEl.textContent = `${cropName}: 90-Day Live Market + 30-Day Forward Forecast`;
  } catch (err) {
    console.error("Price analytics load failed:", err);
  }
}

function renderChart(data) {
  const canvas = document.getElementById("priceAnalyticsChart");
  if (!canvas) return;
  if (typeof window.Chart !== "function") {
    console.warn("Chart.js CDN is unavailable; price data can still be loaded, but the chart cannot be drawn.");
    return;
  }

  const ctx = canvas.getContext("2d");
  if (state.chartInstance) {
    state.chartInstance.destroy();
  }

  // Combine dates
  const histDates = data.historical.map(h => h.date);
  const forecastDates = data.forecast.map(f => f.date);
  const allLabels = [...histDates, ...forecastDates];

  // Historical price series
  const histPrices = data.historical.map(h => h.price);
  const histPadded = [...histPrices, ...Array(forecastDates.length).fill(null)];

  // Forecast price series (starts at the last historical price point for continuous visual)
  const lastHistPrice = histPrices[histPrices.length - 1];
  const forecastPadded = [
    ...Array(histDates.length - 1).fill(null),
    lastHistPrice,
    ...data.forecast.map(f => f.predicted_price)
  ];

  // Confidence bands
  const upperPadded = [
    ...Array(histDates.length - 1).fill(null),
    lastHistPrice,
    ...data.forecast.map(f => f.confidence_upper)
  ];
  const lowerPadded = [
    ...Array(histDates.length - 1).fill(null),
    lastHistPrice,
    ...data.forecast.map(f => f.confidence_lower)
  ];

  state.chartInstance = new Chart(ctx, {
    type: "line",
    data: {
      labels: allLabels,
      datasets: [
        {
          label: "Historical Spot Price ($/kg)",
          data: histPadded,
          borderColor: "#10b981", // Emerald 500
          backgroundColor: "rgba(16, 185, 129, 0.08)",
          borderWidth: 2.5,
          tension: 0.25,
          fill: true,
          pointRadius: 0,
          pointHitRadius: 10
        },
        {
          label: "30-Day Forecast ($/kg)",
          data: forecastPadded,
          borderColor: "#f59e0b", // Amber 500
          borderWidth: 2.5,
          borderDash: [6, 4],
          tension: 0.25,
          fill: false,
          pointRadius: 0,
          pointHitRadius: 10
        },
        {
          label: "Upper 90% Confidence",
          data: upperPadded,
          borderColor: "transparent",
          backgroundColor: "rgba(148, 163, 184, 0.12)",
          fill: "+1",
          pointRadius: 0
        },
        {
          label: "Lower 90% Confidence",
          data: lowerPadded,
          borderColor: "transparent",
          backgroundColor: "transparent",
          fill: false,
          pointRadius: 0
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        mode: "index",
        intersect: false
      },
      plugins: {
        legend: {
          display: false
        },
        tooltip: {
          backgroundColor: "#09100d",
          borderColor: "#065f46",
          borderWidth: 1,
          padding: 10,
          titleColor: "#94a3b8",
          bodyColor: "#f8fafc",
          callbacks: {
            label: function(context) {
              if (context.parsed.y !== null) {
                return `${context.dataset.label}: $${context.parsed.y.toFixed(3)}/kg`;
              }
              return null;
            }
          }
        }
      },
      scales: {
        x: {
          grid: {
            color: "rgba(6, 78, 59, 0.2)"
          },
          ticks: {
            color: "#64748b",
            font: { size: 10 },
            maxTicksLimit: 10
          }
        },
        y: {
          grid: {
            color: "rgba(6, 78, 59, 0.2)"
          },
          ticks: {
            color: "#64748b",
            font: { size: 10 },
            callback: (v) => `$${v.toFixed(2)}`
          }
        }
      }
    }
  });
}

function toggleNewProductMode() {
  const sel = document.getElementById("flCropName");
  const box = document.getElementById("flNewProductFields");
  const btn = document.getElementById("btnToggleNewProduct");
  if (!sel || !box) return;
  const isNew = sel.value !== "__new__";
  if (isNew) {
    sel.value = "__new__";
    box.classList.remove("hidden");
    if (btn) btn.textContent = "Use Existing";
    document.getElementById("flCustomCropName")?.focus();
  } else {
    if (sel.options.length > 0) sel.selectedIndex = 0;
    box.classList.add("hidden");
    if (btn) btn.textContent = "+ New Product";
  }
  triggerFairPriceRecalculation();
}

function onFarmerCropChange() {
  const sel = document.getElementById("flCropName");
  const box = document.getElementById("flNewProductFields");
  const btn = document.getElementById("btnToggleNewProduct");
  if (!sel || !box) return;
  const isNew = sel.value === "__new__";
  box.classList.toggle("hidden", !isNew);
  if (btn) btn.textContent = isNew ? "Use Existing" : "+ New Product";
  triggerFairPriceRecalculation();
}

function getActiveFarmerCropName() {
  const selVal = document.getElementById("flCropName")?.value || "Wheat";
  if (selVal === "__new__") {
    return document.getElementById("flCustomCropName")?.value.trim() || "";
  }
  return selVal;
}

// --- TAB 4: FARMER FAIR PRICE ADVISORY ---
let fairPriceTimer = null;
function triggerFairPriceRecalculation() {
  clearTimeout(fairPriceTimer);
  fairPriceTimer = setTimeout(async () => {
    if (!state.currentUser || !state.currentUser.token) return;
    const crop = getActiveFarmerCropName() || "Wheat";
    const grade = document.getElementById("flGrade")?.value || "Grade A";
    const organic = document.getElementById("flOrganic")?.checked || false;
    const qty = parseFloat(document.getElementById("flQuantity")?.value) || 10000;

    try {
      const res = await authFetch(`${API_BASE}/api/pricing/fair-price`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          crop_name: crop,
          grade: grade,
          is_organic: organic,
          quantity_kg: qty
        })
      });

      if (!res.ok) throw new Error("Fair-price API error");
      const rec = await res.json();
      const floorP = Number(rec.recommended_min_price ?? rec.recommended_floor_price ?? 0);
      const targetP = Number(rec.recommended_target_price ?? rec.recommended_fair_price ?? 0);
      const maxP = Number(rec.recommended_max_price ?? rec.recommended_ceiling_price ?? 0);
      const benchP = Number(rec.benchmark_mandi_price ?? 0);
      document.getElementById("recFloorPrice").textContent = `$${floorP.toFixed(2)}`;
      document.getElementById("recTargetPrice").textContent = `$${targetP.toFixed(2)}`;
      document.getElementById("recCeilingPrice").textContent = `$${maxP.toFixed(2)}`;
      document.getElementById("recMandiBenchmark").textContent = `$${benchP.toFixed(2)} / kg`;
      document.getElementById("recGradeAdjustment").textContent = `${rec.grade_modifier_pct >= 0 ? '+' : ''}${rec.grade_modifier_pct}%`;
      document.getElementById("recOrganicPremium").textContent = `+${rec.organic_premium_pct}%`;
      document.getElementById("recExplanationText").textContent = rec.advice_summary;

      // Auto-populate price input if user hasn't explicitly entered one
      const priceInput = document.getElementById("flUnitPrice");
      if (priceInput && (!priceInput.value || parseFloat(priceInput.value) <= 0)) {
        priceInput.value = targetP.toFixed(2);
      }
    } catch (err) {
      console.error("Fair price recommendation error:", err);
    }
  }, 250);
}

function applyTargetPriceToListing() {
  const targetText = document.getElementById("recTargetPrice")?.textContent.replace("$", "").trim();
  const priceInput = document.getElementById("flUnitPrice");
  if (priceInput && targetText && targetText !== "--") {
    priceInput.value = targetText;
    showToast(`Applied recommended target rate: $${targetText}/kg`);
  }
}

async function handleCreateListing(e) {
  if (e && e.preventDefault) e.preventDefault();

  const farmerName = document.getElementById("flFarmerName")?.value.trim() || (state.currentUser?.full_name || "Producer");
  const farmName = document.getElementById("flFarmName")?.value.trim() || (state.currentUser?.entity_name || "Farm");
  const isNewProduct = document.getElementById("flCropName")?.value === "__new__";
  const cropName = getActiveFarmerCropName();
  if (!cropName) {
    showToast("Please enter your new product name.", true);
    document.getElementById("flCustomCropName")?.focus();
    return;
  }
  const variety = document.getElementById("flVariety")?.value.trim() || "Standard Prime";
  const grade = document.getElementById("flGrade")?.value || "Grade A";

  let quantityKg = parseFloat(document.getElementById("flQuantity")?.value);
  if (isNaN(quantityKg) || quantityKg <= 0) quantityKg = 5000;

  let unitPrice = parseFloat(document.getElementById("flUnitPrice")?.value);
  if (isNaN(unitPrice) || unitPrice <= 0) {
    const targetText = document.getElementById("recTargetPrice")?.textContent.replace("$", "").trim();
    unitPrice = (targetText && !isNaN(parseFloat(targetText))) ? parseFloat(targetText) : 0.35;
  }

  const harvestDate = document.getElementById("flHarvestDate")?.value || new Date().toISOString().split("T")[0];
  let shelfLife = parseInt(document.getElementById("flShelfLife")?.value);
  if (isNaN(shelfLife) || shelfLife <= 0) shelfLife = 30;

  const isOrganic = document.getElementById("flOrganic")?.checked || false;
  const locationName = document.getElementById("flLocationName")?.value.trim() || "Agricultural Zone Hub";
  const description = document.getElementById("flDescription")?.value.trim() || "Harvest batch inspected and certified ready for enterprise pickup.";

  const phone = document.getElementById("flPhone")?.value.trim() || "";
  const flPhoneErr = validatePhoneNumber(phone, false, true);
  if (flPhoneErr) {
    showToast(flPhoneErr, true);
    document.getElementById("flPhone")?.focus();
    return;
  }
  // Upload photo if one was selected
  const photoUrl = await uploadPhotoFile("flPhoto");

  // Prefer live GPS fix; fall back cleanly on desktop or if GPS permission is denied.
  let lat = state.userLat ?? 0.0;
  let lng = state.userLng ?? 0.0;
  try {
    const gps = await ensureFreshGPS();
    lat = gps.latitude;
    lng = gps.longitude;
  } catch (err) {
    if (state.userLat != null && state.userLng != null) {
      lat = state.userLat;
      lng = state.userLng;
    } else {
      showToast(err.message);
    }
  }

  const matchedCommodity = state.commodities.find(
    c => (c.crop_name || "").toLowerCase() === cropName.toLowerCase()
  );
  const category = isNewProduct
    ? (document.getElementById("flCustomCategory")?.value || "Other")
    : (matchedCommodity ? matchedCommodity.category : "Grains");

  const listingData = {
    farmer_name: farmerName,
    farm_name: farmName,
    crop_name: cropName,
    category: category,
    variety: variety,
    grade: grade,
    quantity_kg: quantityKg,
    unit_price: unitPrice,
    harvest_date: harvestDate,
    shelf_life_days: shelfLife,
    is_organic: isOrganic,
    location_name: locationName,
    latitude: lat,
    longitude: lng,
    description: description,
    phone: phone,
    photo_url: photoUrl,
    user_id: state.currentUser?.id || null
  };

  const submitBtn = document.getElementById("btnSubmitListing");
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.classList.add("opacity-60", "cursor-not-allowed");
  }

  try {
    const res = await authFetch(`${API_BASE}/api/listings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(listingData)
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `Server error: ${res.status}`);
    }
    const created = await res.json();
    state.lastPublishedListingId = created.id || null;

    // Reset Marketplace filters so the newly published product always appears right at the top
    const searchEl = document.getElementById("searchInput");
    const catEl = document.getElementById("filterCategory");
    const orgEl = document.getElementById("filterOrganic");
    const sortEl = document.getElementById("sortListings");
    if (searchEl) searchEl.value = "";
    if (catEl) catEl.value = "";
    if (orgEl) orgEl.checked = false;
    if (sortEl) sortEl.value = "newest";

    // Refresh commodities + listings so newly registered products appear everywhere
    try {
      const [commRes, freshRes] = await Promise.all([
        authFetch(`${API_BASE}/api/commodities`),
        authFetch(`${API_BASE}/api/listings`)
      ]);
      if (commRes.ok) {
        state.commodities = await commRes.json();
        populateCommodityDropdowns();
      }
      if (freshRes.ok) state.listings = await freshRes.json();
    } catch (_) { state.listings.unshift(created); }

    renderListings();
    renderBuyerMarketFeed();
    renderMatchListingSelector();
    updateKPISummaries();
    loadMyFarmerListings();

    // ── Switch to marketplace so user sees their listing at the top ──
    switchTab("marketplace");

    // Scroll to top of listings grid to show the new card
    setTimeout(() => {
      const grid = document.getElementById("listingsGrid");
      if (grid) {
        grid.scrollIntoView({ behavior: "smooth", block: "start" });
        const firstCard = grid.querySelector(".produce-card");
        if (firstCard) {
          firstCard.style.transition = "box-shadow 0.3s, border-color 0.3s";
          firstCard.style.boxShadow = "0 0 0 3px #10b981";
          firstCard.style.borderColor = "#10b981";
          setTimeout(() => {
            firstCard.style.boxShadow = "";
            firstCard.style.borderColor = "";
          }, 2500);
        }
      }
    }, 150);

    showToast(`✅ "${created.crop_name}" listed! Now visible in the Marketplace.`);
    const form = document.getElementById("createListingForm");
    if (form) form.reset();
    document.getElementById("flNewProductFields")?.classList.add("hidden");
    const toggleBtn = document.getElementById("btnToggleNewProduct");
    if (toggleBtn) toggleBtn.textContent = "+ New Product";
    prefillUserForms();

    // Reset date and target price
    if (document.getElementById("flHarvestDate")) {
      document.getElementById("flHarvestDate").value = new Date().toISOString().split("T")[0];
    }
    // Clear photo preview
    const flPreview = document.getElementById("flPhotoPreview");
    if (flPreview) { flPreview.src = ""; flPreview.classList.add("hidden"); }

    triggerFairPriceRecalculation();
  } catch (err) {
    console.error("Failed to post listing:", err);
    showToast(`Error creating listing: ${err.message}`, true);
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.classList.remove("opacity-60", "cursor-not-allowed");
    }
  }
}

async function loadMyFarmerListings() {
  const panel = document.getElementById("myFarmerListingsPanel");
  const listEl = document.getElementById("myFarmerListingsList");
  const countEl = document.getElementById("myFarmerListingsCount");
  if (!panel || !listEl || !state.currentUser) return;
  if (state.currentUser.role !== "farmer" && state.currentUser.role !== "admin") {
    panel.classList.add("hidden");
    return;
  }
  try {
    const res = await authFetch(`${API_BASE}/api/users/${state.currentUser.id}/listings`);
    if (!res.ok) return;
    const mine = (await res.json()).filter(l => l.status === "available");
    panel.classList.remove("hidden");
    if (countEl) countEl.textContent = `${mine.length} active batch${mine.length === 1 ? "" : "es"}`;
    if (mine.length === 0) {
      listEl.innerHTML = `<div class="col-span-full text-slate-500 py-3">You haven't published any active batches yet. Use the form above to list your produce.</div>`;
      return;
    }
    listEl.innerHTML = mine.map(l => `
      <div class="p-3 rounded-lg bg-slate-950/70 border border-emerald-900/40 flex flex-col justify-between gap-2">
        <div>
          <div class="flex items-center justify-between">
            <span class="font-bold text-white">${escapeHtml(l.crop_name)}</span>
            <span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-800">${escapeHtml(l.grade)}</span>
          </div>
          <div class="text-[11px] text-slate-400 mt-1">${Number(l.quantity_kg || 0).toLocaleString()} kg &bull; $${Number(l.unit_price || 0).toFixed(2)}/kg</div>
          <div class="text-[10px] text-slate-500">${escapeHtml(l.location_name || "")}</div>
        </div>
        <div class="flex justify-end gap-2 pt-2 border-t border-slate-800">
          <button type="button" onclick="editMyListing(${l.id})" class="px-2.5 py-1 rounded bg-emerald-900/70 hover:bg-emerald-800 text-emerald-200 border border-emerald-700/60 text-[10px] font-semibold transition">
            Edit Listing
          </button>
          <button type="button" onclick="deleteMyListing(${l.id})" class="px-2.5 py-1 rounded bg-rose-950/70 hover:bg-rose-900 text-rose-300 border border-rose-800/60 text-[10px] font-semibold transition">
            Mark Sold / Remove
          </button>
        </div>
      </div>
    `).join("");
  } catch (e) {
    console.warn("Load my listings error:", e);
  }
}

async function editMyListing(listingId) {
  const listing = state.listings.find(item => Number(item.id) === Number(listingId));
  if (!listing) {
    showToast("Listing details could not be found. Refresh the marketplace and try again.", true);
    return;
  }

  // Use simple prompts for this first version; all values are validated again by the API.
  const quantityInput = prompt("Available quantity (kg):", String(listing.quantity_kg ?? ""));
  if (quantityInput === null) return;
  const quantity = Number(quantityInput);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    showToast("Enter a quantity greater than zero.", true);
    return;
  }

  const priceInput = prompt("Price per kg (use the same currency currently shown in your marketplace):", String(listing.unit_price ?? ""));
  if (priceInput === null) return;
  const price = Number(priceInput);
  if (!Number.isFinite(price) || price <= 0) {
    showToast("Enter a price greater than zero.", true);
    return;
  }

  const gradeInput = prompt("Quality grade (Grade A, Grade B, or Grade C):", String(listing.grade || "Grade A"));
  if (gradeInput === null) return;
  const grade = gradeInput.trim();
  if (!["Grade A", "Grade B", "Grade C"].includes(grade)) {
    showToast("Choose Grade A, Grade B, or Grade C.", true);
    return;
  }

  const locationInput = prompt("Farm/location:", String(listing.location_name || ""));
  if (locationInput === null) return;
  const location = locationInput.trim();
  if (!location) {
    showToast("Farm location cannot be empty.", true);
    return;
  }

  try {
    const res = await authFetch(`${API_BASE}/api/listings/${listingId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        quantity_kg: quantity,
        unit_price: price,
        grade,
        location_name: location
      })
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(result.detail || "Failed to update listing.");

    const updated = result;
    state.listings = state.listings.map(item =>
      Number(item.id) === Number(listingId) ? updated : item
    );
    renderListings();
    renderMatchListingSelector();
    updateKPISummaries();
    await loadMyFarmerListings();
    showToast("Your produce listing has been updated successfully.");
  } catch (error) {
    console.error("Update listing error:", error);
    showToast(error.message || "Could not update listing.", true);
  }
}

async function deleteMyListing(listingId) {
  try {
    const res = await authFetch(`${API_BASE}/api/listings/${listingId}`, { method: "DELETE" });
    if (!res.ok) throw new Error("Failed to remove listing");
    state.listings = state.listings.filter(l => l.id !== listingId);
    renderListings();
    renderBuyerMarketFeed();
    renderMatchListingSelector();
    updateKPISummaries();
    loadMyFarmerListings();
    showToast("Listing marked as sold and removed from active marketplace.");
  } catch (err) {
    showToast(err.message, true);
  }
}


// --- TAB 5: BUYER REQUIREMENTS ---
async function handleCreateBuyer(e) {
  e.preventDefault();
  const brPhone  = document.getElementById("brPhone")?.value.trim() || "";
  const brPhoneErr = validatePhoneNumber(brPhone, false, true);
  if (brPhoneErr) {
    showToast(brPhoneErr, true);
    document.getElementById("brPhone")?.focus();
    return;
  }
  const brPhotoUrl = await uploadPhotoFile("brPhoto");

  // Prefer live GPS fix; fall back cleanly on desktop or if GPS permission is denied.
  let bLat = state.userLat ?? 0.0;
  let bLng = state.userLng ?? 0.0;
  try {
    const gps = await ensureFreshGPS();
    bLat = gps.latitude;
    bLng = gps.longitude;
  } catch (err) {
    if (state.userLat != null && state.userLng != null) {
      bLat = state.userLat;
      bLng = state.userLng;
    } else {
      showToast(err.message);
    }
  }

  const buyerData = {
    buyer_name: document.getElementById("brBuyerName").value.trim(),
    company_type: document.getElementById("brCompanyType").value,
    crop_name: document.getElementById("brCropName").value,
    min_grade: document.getElementById("brMinGrade").value,
    target_quantity_kg: parseFloat(document.getElementById("brQuantity").value),
    max_budget_per_kg: parseFloat(document.getElementById("brMaxBudget").value),
    location_name: document.getElementById("brLocationName").value.trim(),
    latitude: bLat,
    longitude: bLng,
    max_distance_km: parseFloat(document.getElementById("brMaxDistance").value) || 250,
    need_by_date: document.getElementById("brNeedByDate").value,
    is_organic_required: document.getElementById("brOrganicReq").checked,
    phone: brPhone,
    photo_url: brPhotoUrl,
    user_id: state.currentUser?.id || null
  };

  const submitBtn = document.getElementById("btnSubmitBuyer");
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.classList.add("opacity-60", "cursor-not-allowed");
  }

  try {
    const res = await authFetch(`${API_BASE}/api/buyers`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buyerData)
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || "Failed to post tender");
    }
    const created = await res.json();

    // Reload fresh buyers list from server
    try {
      const freshRes = await authFetch(`${API_BASE}/api/buyers`);
      if (freshRes.ok) state.buyers = await freshRes.json();
    } catch (_) { state.buyers.unshift(created); }

    updateKPISummaries();
    loadMyBuyerTenders();

    showToast(`✅ Tender for "${created.crop_name}" posted! Finding matching farmers...`);
    document.getElementById("createBuyerForm").reset();
    prefillUserForms();

    const inTwoWeeks = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
    const needByInput = document.getElementById("brNeedByDate");
    if (needByInput) needByInput.value = inTwoWeeks;

    // Clear buyer photo preview
    const brPreview = document.getElementById("brPhotoPreview");
    if (brPreview) { brPreview.src = ""; brPreview.classList.add("hidden"); }

    // Switch to matchmaker to view matching farmer batches
    switchTab("matchmaker");
    loadTopMarketplaceMatches();
  } catch (err) {
    console.error("Failed posting buyer tender:", err);
    showToast(`Error posting tender: ${err.message}`, true);
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.classList.remove("opacity-60", "cursor-not-allowed");
    }
  }
}

async function loadMyBuyerTenders() {
  const panel = document.getElementById("myBuyerTendersPanel");
  const listEl = document.getElementById("myBuyerTendersList");
  const countEl = document.getElementById("myBuyerTendersCount");
  const marketPanel = document.getElementById("buyerMarketProductsPanel");
  if (!panel || !listEl || !state.currentUser) return;
  if (state.currentUser.role !== "buyer" && state.currentUser.role !== "admin") {
    panel.classList.add("hidden");
    if (marketPanel) marketPanel.classList.add("hidden");
    return;
  }
  if (marketPanel) marketPanel.classList.remove("hidden");
  renderBuyerMarketFeed();
  try {
    const res = await authFetch(`${API_BASE}/api/users/${state.currentUser.id}/buyers`);
    if (!res.ok) return;
    const mine = (await res.json()).filter(b => b.status === "open");
    state.myBuyerTenders = mine;
    panel.classList.remove("hidden");
    if (countEl) countEl.textContent = `${mine.length} open tender${mine.length === 1 ? "" : "s"}`;
    if (mine.length === 0) {
      listEl.innerHTML = `<div class="text-slate-500 py-3">You haven't posted any open procurement tenders yet.</div>`;
      renderBuyerMarketFeed();
      return;
    }
    listEl.innerHTML = mine.map(b => `
      <div class="p-3 rounded-lg bg-slate-950/70 border border-emerald-900/40 flex items-center justify-between gap-3">
        <div>
          <div class="font-bold text-white">${escapeHtml(b.crop_name)} <span class="text-[10px] text-harvest-400 font-normal">(${escapeHtml(b.min_grade)})</span></div>
          <div class="text-[11px] text-slate-400">${Number(b.target_quantity_kg || 0).toLocaleString()} kg &bull; max $${Number(b.max_budget_per_kg || 0).toFixed(2)}/kg &bull; Need by ${escapeHtml(b.need_by_date || "")}</div>
        </div>
        <button type="button" onclick="deleteMyTender(${b.id})" class="px-2.5 py-1 rounded bg-rose-950/70 hover:bg-rose-900 text-rose-300 border border-rose-800/60 text-[10px] font-semibold shrink-0 transition">
          Close Tender
        </button>
      </div>
    `).join("");
    renderBuyerMarketFeed();
  } catch (e) {
    console.warn("Load my tenders error:", e);
  }
}

function renderBuyerMarketFeed() {
  const listEl = document.getElementById("buyerMarketProductsList");
  const countEl = document.getElementById("buyerMarketCount");
  if (!listEl) return;

  const query = (document.getElementById("buyerFeedSearchInput")?.value || "").toLowerCase().trim();
  const matchOnly = document.getElementById("buyerFeedMatchOnly")?.checked || false;
  const tenderCrops = new Set((state.myBuyerTenders || []).map(t => String(t.crop_name || "").toLowerCase()).filter(Boolean));

  let items = (state.listings || []).filter(item => {
    if (matchOnly && tenderCrops.size > 0 && !tenderCrops.has(String(item.crop_name || "").toLowerCase())) {
      return false;
    }
    if (query) {
      const hay = [item.crop_name, item.variety, item.farmer_name, item.farm_name, item.location_name, item.grade].join(" ").toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  if (countEl) countEl.textContent = `${items.length} product${items.length === 1 ? "" : "s"}`;

  if (items.length === 0) {
    listEl.innerHTML = `<div class="col-span-full text-center text-slate-500 py-6 bg-slate-950/40 rounded-lg border border-emerald-950">${(state.listings || []).length === 0 ? "No active farm produce batches available yet." : "No posted products match your current filter."}</div>`;
    return;
  }

  listEl.innerHTML = items.slice(0, 12).map(item => {
    const matchesTender = tenderCrops.has(String(item.crop_name || "").toLowerCase());
    return `
      <div class="p-3.5 rounded-lg bg-slate-950/75 border ${matchesTender ? 'border-emerald-500/60' : 'border-emerald-900/40'} flex flex-col justify-between gap-2.5">
        <div class="flex items-start justify-between gap-2">
          <div>
            <div class="font-bold text-white flex items-center gap-1.5">
              <span>${escapeHtml(item.crop_name)}</span>
              ${matchesTender ? `<span class="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[9px] uppercase font-bold">Matches Tender</span>` : ""}
            </div>
            <div class="text-[11px] text-slate-400 mt-0.5">${escapeHtml(item.farm_name || "Farm")} &bull; ${escapeHtml(item.location_name || "Kenya")}</div>
          </div>
          <div class="text-right shrink-0">
            <div class="font-bold text-emerald-400">$${Number(item.unit_price || 0).toFixed(2)}/kg</div>
            <div class="text-[10px] text-slate-400">${Number(item.quantity_kg || 0).toLocaleString()} kg</div>
          </div>
        </div>
        <div class="flex items-center justify-end gap-2 pt-2 border-t border-slate-800/80">
          <button type="button" onclick="openProductDetailModal(${item.id})" class="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold transition">View</button>
          <button type="button" onclick="openChatWithListing(${item.id})" class="px-2.5 py-1 rounded bg-blue-950 hover:bg-blue-900 text-blue-300 border border-blue-800/60 text-[11px] font-semibold transition">Chat</button>
          <button type="button" onclick="quickOrderFromListing(${item.id})" class="px-3 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-slate-950 text-[11px] font-bold transition">Order</button>
        </div>
      </div>
    `;
  }).join("");
}

async function deleteMyTender(buyerId) {
  try {
    const res = await authFetch(`${API_BASE}/api/buyers/${buyerId}`, { method: "DELETE" });
    if (!res.ok) throw new Error("Failed to close tender");
    state.buyers = state.buyers.filter(b => b.id !== buyerId);
    state.myBuyerTenders = (state.myBuyerTenders || []).filter(b => b.id !== buyerId);
    updateKPISummaries();
    loadMyBuyerTenders();
    showToast("Procurement tender closed.");
  } catch (err) {
    showToast(err.message, true);
  }
}

// --- CONTRACT EXECUTION MODAL ---
function quickOrderFromListing(listingId) {
  if (!state.currentUser || !state.currentUser.token) {
    openAuthModal("login");
    return;
  }
  const listing = state.listings.find(l => Number(l.id) === Number(listingId));
  if (!listing) return;
  if (state.currentUser.role !== "buyer") {
    showToast("Only Buyer accounts can place produce orders. Sign in or register as a Buyer to order.", true);
    return;
  }
  if (Number(listing.user_id) === Number(state.currentUser.id)) {
    showToast("You cannot place an order against your own listing.", true);
    return;
  }
  const loggedBuyerName = state.currentUser.entity_name || state.currentUser.full_name || state.currentUser.username;
  const ownTenders = (state.myBuyerTenders && state.myBuyerTenders.length > 0)
    ? state.myBuyerTenders
    : state.buyers.filter(b => Number(b.user_id) === Number(state.currentUser.id));
  const matchedBuyer = ownTenders.find(b => String(b.crop_name || "").toLowerCase() === String(listing.crop_name || "").toLowerCase()) || null;

  let distKm = 0.0;
  const bLat = matchedBuyer?.latitude || state.userLat;
  const bLng = matchedBuyer?.longitude || state.userLng;
  if (listing.latitude && listing.longitude && bLat != null && bLng != null) {
    const d = haversineKm(listing.latitude, listing.longitude, bLat, bLng);
    if (d !== null) distKm = d;
  }

  openContractModal(
    listing.id,
    matchedBuyer ? matchedBuyer.id : null,
    listing.quantity_kg,
    listing.unit_price,
    listing.crop_name,
    listing.farmer_name,
    loggedBuyerName || "Enterprise Buyer",
    distKm,
    loggedBuyerName
  );
}

function openContractModalById(listingId, buyerId, qty, price, distanceKm) {
  if (!state.currentUser || !state.currentUser.token) {
    openAuthModal("login");
    return;
  }
  if (state.currentUser.role !== "buyer") {
    showToast("Only Buyer accounts can initiate produce purchase contracts.", true);
    return;
  }
  const listing = state.listings.find(l => Number(l.id) === Number(listingId)) || {};
  const buyer = state.buyers.find(b => Number(b.id) === Number(buyerId)) || {};
  const isOwnBuyerTender = buyer && buyer.user_id && Number(buyer.user_id) === Number(state.currentUser.id);
  const buyerDisplayName = isOwnBuyerTender
    ? buyer.buyer_name
    : (state.currentUser.entity_name || state.currentUser.full_name || "Enterprise Buyer");
  openContractModal(
    listingId,
    isOwnBuyerTender ? buyerId : null,
    qty,
    price,
    listing.crop_name || "Commodity",
    listing.farmer_name || "Producer",
    buyerDisplayName,
    distanceKm || 0,
    buyerDisplayName
  );
}

function openContractModal(listingId, buyerId, qty, price, crop, farmer, buyer, distanceKm, customBuyerName = null) {
  const listing = state.listings.find(l => l.id === listingId);
  const maxQty = listing ? Number(listing.quantity_kg || qty) : Number(qty);
  state.pendingContract = { listingId, buyerId, price, maxQty, customBuyerName };

  document.getElementById("contractErrorAlert")?.classList.add("hidden");
  document.getElementById("modalCrop").textContent = crop;
  document.getElementById("modalFarmer").textContent = farmer;
  document.getElementById("modalBuyer").textContent = buyer;
  document.getElementById("modalDistance").textContent = `${Number(distanceKm || 0).toFixed(1)} km`;

  const qtyInput = document.getElementById("modalQuantity");
  qtyInput.value = Math.min(Number(qty), maxQty);
  qtyInput.max = maxQty;

  document.getElementById("modalPrice").value = Number(price).toFixed(2);
  updateModalTotal();

  const modal = document.getElementById("contractModal");
  if (modal) modal.showModal();
  refreshIcons();
}

function updateModalTotal() {
  const qty = parseFloat(document.getElementById("modalQuantity").value) || 0;
  const price = parseFloat(document.getElementById("modalPrice").value) || 0;
  const total = qty * price;
  document.getElementById("modalTotalValue").textContent = `$${total.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

async function executeContractSubmission() {
  const errBox = document.getElementById("contractErrorAlert");
  const errMsg = document.getElementById("contractErrorMessage");
  const showModalErr = (msg) => {
    if (errMsg) errMsg.textContent = msg;
    if (errBox) errBox.classList.remove("hidden");
  };
  if (errBox) errBox.classList.add("hidden");

  if (!state.pendingContract) {
    showModalErr("No active contract selected.");
    return;
  }

  const qty = parseFloat(document.getElementById("modalQuantity")?.value);
  const maxQty = state.pendingContract.maxQty || Infinity;
  if (isNaN(qty) || qty <= 0) {
    showModalErr("Please enter a contract volume greater than 0 kg.");
    return;
  }
  if (qty > maxQty) {
    showModalErr(`Requested volume (${qty.toLocaleString()} kg) exceeds available batch (${maxQty.toLocaleString()} kg).`);
    return;
  }

  const price = parseFloat(document.getElementById("modalPrice")?.value) || state.pendingContract.price || 0.35;
  const modal = document.getElementById("contractModal");
  const btn = document.getElementById("btnConfirmContract");

  const requestPayload = {
    listing_id: parseInt(state.pendingContract.listingId),
    buyer_id: state.pendingContract.buyerId ? parseInt(state.pendingContract.buyerId) : null,
    agreed_quantity_kg: qty,
    agreed_price_per_kg: price,
    user_id: state.currentUser?.id || null
  };
  if (state.userLat != null && state.userLng != null) {
    requestPayload.buyer_latitude = state.userLat;
    requestPayload.buyer_longitude = state.userLng;
  }
  if (state.pendingContract.customBuyerName) {
    requestPayload.buyer_name = state.pendingContract.customBuyerName;
  }

  if (btn) {
    btn.disabled = true;
    btn.classList.add("opacity-60", "cursor-not-allowed");
  }

  try {
    const res = await authFetch(`${API_BASE}/api/orders/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestPayload)
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `Server error: ${res.status}`);
    }

    const order = await res.json();
    state.orders.unshift(order);

    // Refresh listings so remaining inventory / sold status updates immediately
    try {
      const lstRes = await authFetch(`${API_BASE}/api/listings`);
      if (lstRes.ok) state.listings = await lstRes.json();
    } catch (_) {}

    renderListings();
    renderBuyerMarketFeed();
    renderMatchListingSelector();
    renderOrders();
    updateKPISummaries();
    if (state.currentUser) pollNotificationCounts();

    if (modal) modal.close();
    showToast(`Contract #AG-${order.id} confirmed and bound successfully!`);
    switchTab("orders");
  } catch (err) {
    console.error("Order confirmation failed:", err);
    showModalErr(err.message);
    showToast(`Contract confirmation failed: ${err.message}`, true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove("opacity-60", "cursor-not-allowed");
    }
  }
}


function renderOrders() {
  const tbody = document.getElementById("ordersTableBody");
  const totalValEl = document.getElementById("totalContractValue");
  if (!tbody) return;

  const statusStyles = {
    contract_confirmed: { label: "Confirmed", cls: "bg-emerald-500/10 text-emerald-400 border-emerald-500/30" },
    in_transit:         { label: "In Transit", cls: "bg-amber-500/10 text-amber-400 border-amber-500/30" },
    delivered:          { label: "Delivered", cls: "bg-blue-500/10 text-blue-400 border-blue-500/30" },
    cancelled:          { label: "Cancelled", cls: "bg-rose-500/10 text-rose-400 border-rose-500/30" },
  };

  let sumUsd = 0;
  let sumKes = 0;
  if (!state.orders || state.orders.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="10" class="px-4 py-10 text-center text-slate-500 text-xs">
          No trade contracts or orders yet. Orders placed from Marketplace or Livestock will appear here.
        </td>
      </tr>
    `;
    if (totalValEl) totalValEl.textContent = "$0.00";
    return;
  }

  const role = state.currentUser?.role || "buyer";
  tbody.innerHTML = state.orders.map(o => {
    const isLivestock = o.order_type === "livestock" || o.currency === "KES";
    const val = Number(o.total_value || 0);
    if (isLivestock) {
      sumKes += val;
    } else {
      sumUsd += val;
    }
    const unitLabel = escapeHtml(o.unit_label || (isLivestock ? "head" : "kg"));
    const qtyText = `${Number(o.agreed_quantity_kg || 0).toLocaleString()} ${unitLabel}`;
    const rateText = isLivestock
      ? formatKes(o.agreed_price_per_kg || 0)
      : `$${Number(o.agreed_price_per_kg || 0).toFixed(2)}`;
    const totalText = isLivestock
      ? formatKes(val)
      : `$${val.toLocaleString(undefined, { minimumFractionDigits: 2 })}`;
    const typeBadge = isLivestock
      ? `<span class="ml-1.5 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[9px] uppercase font-bold">Livestock</span>`
      : `<span class="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 text-[9px] uppercase font-bold">Crop</span>`;
    const st = statusStyles[o.status] || statusStyles.contract_confirmed;
    const canFarmerEdit = role === "farmer" || role === "admin";
    const canBuyerEdit = role === "buyer" || role === "admin";
    return `
      <tr class="hover:bg-slate-900/90 transition text-xs">
        <td class="px-4 py-3 font-mono font-bold text-emerald-400">#AG-${o.id}</td>
        <td class="px-4 py-3 font-semibold text-white">${escapeHtml(o.crop_name)} ${typeBadge}</td>
        <td class="px-4 py-3 text-slate-300">${escapeHtml(o.farmer_name)}</td>
        <td class="px-4 py-3 text-harvest-400 font-medium">${escapeHtml(o.buyer_name)}</td>
        <td class="px-4 py-3 text-right font-mono">${qtyText}</td>
        <td class="px-4 py-3 text-right font-mono">${rateText}</td>
        <td class="px-4 py-3 text-right font-mono font-bold ${isLivestock ? 'text-harvest-400' : 'text-emerald-400'}">${totalText}</td>
        <td class="px-4 py-3 text-slate-400">${Number(o.distance_km || 0)} km</td>
        <td class="px-4 py-3 text-center">
          <select onchange="updateOrderStatus(${o.id}, this.value)"
            class="px-2 py-0.5 rounded-full text-[10px] font-bold border bg-slate-950 focus:outline-none cursor-pointer ${st.cls}">
            <option value="contract_confirmed" ${o.status === 'contract_confirmed' ? 'selected' : ''} ${!canBuyerEdit ? 'disabled' : ''}>Confirmed</option>
            <option value="in_transit" ${o.status === 'in_transit' ? 'selected' : ''} ${!canFarmerEdit ? 'disabled' : ''}>In Transit</option>
            <option value="delivered" ${o.status === 'delivered' ? 'selected' : ''} ${!canFarmerEdit ? 'disabled' : ''}>Delivered</option>
            <option value="cancelled" ${o.status === 'cancelled' ? 'selected' : ''} ${!canBuyerEdit ? 'disabled' : ''}>Cancelled</option>
          </select>
        </td>
        <td class="px-4 py-3 text-center">
          ${o.status === 'delivered'
            ? `<button onclick="openReviewModal(${o.id})" class="px-2 py-1 rounded-lg bg-harvest-500/10 hover:bg-harvest-500/20 text-harvest-400 border border-harvest-500/30 text-[10px] font-semibold inline-flex items-center gap-1 transition"><i data-lucide="star" class="w-3 h-3"></i>Review</button>`
            : `<span class="text-[10px] text-slate-500" title="Available after order is marked Delivered">After delivery</span>`}
        </td>
      </tr>
    `;
  }).join("");

  if (totalValEl) {
    if (sumKes > 0 && sumUsd > 0) {
      totalValEl.textContent = `$${sumUsd.toLocaleString(undefined, { minimumFractionDigits: 2 })} • ${formatKes(sumKes)}`;
    } else if (sumKes > 0) {
      totalValEl.textContent = formatKes(sumKes);
    } else {
      totalValEl.textContent = `$${sumUsd.toLocaleString(undefined, { minimumFractionDigits: 2 })}`;
    }
  }
  refreshIcons();
}

async function updateOrderStatus(orderId, newStatus) {
  try {
    const res = await authFetch(`${API_BASE}/api/orders/${orderId}/status`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: newStatus })
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || "Failed to update order status");
    }
    const updated = await res.json();
    const idx = state.orders.findIndex(o => o.id === orderId);
    if (idx !== -1) state.orders[idx] = updated;
    renderOrders();
    showToast(`Contract #AG-${orderId} status updated to ${newStatus.replace('_', ' ')}`);
  } catch (err) {
    showToast(err.message, true);
    renderOrders();
  }
}

// --- UTILITIES ---
function showToast(message, isError = false) {
  const toast = document.getElementById("toastNotification");
  const msgEl = document.getElementById("toastMessage");
  if (!toast || !msgEl) return;

  msgEl.textContent = message;
  toast.classList.remove("hidden");
  toast.classList.toggle("border-rose-500", isError);
  toast.classList.toggle("border-emerald-500/80", !isError);

  setTimeout(() => {
    toast.classList.add("hidden");
  }, 3500);
}


// ==========================================================================
//  MESSAGING / CHAT SYSTEM
// ==========================================================================

let activeChatPartner = null;
let chatPollTimer = null;

function openChatWithListing(listingId) {
  const item = state.listings.find(l => l.id === listingId);
  if (!item) return;
  const sellerId = item.user_id || item.chat_user_id || 1;
  openChatWithSeller(sellerId, item.farmer_name || "Farmer", item.id);
}

function openChatWithSeller(sellerId, sellerName, listingId, livestockId = null) {
  if (!state.currentUser) {
    showToast("Please log in to send messages", true);
    openAuthModal("login");
    return;
  }
  if (!sellerId) {
    showToast("Seller account unavailable for messaging", true);
    return;
  }
  if (Number(sellerId) === Number(state.currentUser.id)) {
    showToast("This is your own listing — cannot message yourself", true);
    return;
  }
  activeChatPartner = { id: sellerId, name: sellerName, listing_id: listingId, livestock_id: livestockId };
  switchTab("messages");
  loadConversations();
  loadChatWith(sellerId, sellerName);
}

async function loadConversations() {
  if (!state.currentUser) return;
  try {
    const res = await authFetch(`${API_BASE}/api/messages/conversations?user_id=${state.currentUser.id}`);
    const convos = await res.json();
    const list = document.getElementById("convoList");
    if (!list) return;
    if (convos.length === 0) {
      list.innerHTML = '<div class="px-3 py-6 text-center text-slate-500 text-xs">No conversations yet.<br>Send a message from a listing!</div>';
      return;
    }
    list.innerHTML = convos.map(c => {
      const isActive = activeChatPartner && activeChatPartner.id === c.partner_id;
      const unread = c.unread_count > 0 ? `<span class="px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[9px] font-bold">${c.unread_count}</span>` : "";
      const safePartner = escapeHtml(c.partner_name || "User");
      return `
        <div onclick="loadChatWith(${c.partner_id}, this.dataset.partnerName)" data-partner-name="${safePartner}"
          class="px-3 py-3 cursor-pointer hover:bg-slate-900 transition ${isActive ? 'bg-emerald-950/40 border-l-2 border-emerald-500' : ''}">
          <div class="flex items-center justify-between">
            <span class="text-xs font-bold text-white">${safePartner}</span>
            ${unread}
          </div>
          <p class="text-[11px] text-slate-400 mt-0.5 truncate">${escapeHtml(c.body || '')}</p>
          <span class="text-[10px] text-slate-600">${escapeHtml(c.created_at || '')}</span>
        </div>
      `;
    }).join("");
  } catch (e) {
    console.warn("Load conversations error:", e);
  }
}

async function loadChatWith(partnerId, partnerName) {
  if (!state.currentUser) return;
  activeChatPartner = {
    id: partnerId,
    name: partnerName,
    listing_id: activeChatPartner?.listing_id || null,
    livestock_id: activeChatPartner?.livestock_id || null
  };

  document.getElementById("chatPartnerName").textContent = partnerName;
  document.getElementById("chatPartnerMeta").textContent = "Direct message";
  document.getElementById("chatInputArea").classList.remove("hidden");

  // Mark messages as read
  authFetch(`${API_BASE}/api/messages/read`, {
    method: "POST",
    headers: {"Content-Type":"application/json"},
    body: JSON.stringify({user_id: state.currentUser.id, sender_id: partnerId})
  });

  try {
    const res = await authFetch(`${API_BASE}/api/messages?user_id=${state.currentUser.id}&other_id=${partnerId}`);
    const msgs = await res.json();
    const container = document.getElementById("chatMessages");
    if (msgs.length === 0) {
      container.innerHTML = '<div class="text-center text-slate-500 text-xs py-8">No messages yet — say hello!</div>';
    } else {
      container.innerHTML = msgs.map(m => {
        const isMine = m.sender_id === state.currentUser.id;
        return `
          <div class="flex ${isMine ? 'justify-end' : 'justify-start'}">
            <div class="max-w-[75%] px-3 py-2 rounded-xl text-xs ${isMine ? 'bg-emerald-600 text-white rounded-br-sm' : 'bg-slate-800 text-slate-200 rounded-bl-sm'}">
              <p>${escapeHtml(m.body)}</p>
              <span class="text-[9px] ${isMine ? 'text-emerald-200' : 'text-slate-500'} mt-1 block">${escapeHtml(m.created_at)}</span>
            </div>
          </div>
        `;
      }).join("");
      container.scrollTop = container.scrollHeight;
    }
  } catch (e) {
    console.warn("Load chat error:", e);
  }
  loadConversations();
  pollNotificationCounts();
}

async function sendChatMessage() {
  if (!state.currentUser || !activeChatPartner) return;
  const input = document.getElementById("chatMsgInput");
  const body = input.value.trim();
  if (!body) return;
  input.value = "";

  try {
    const res = await authFetch(`${API_BASE}/api/messages`, {
      method: "POST",
      headers: {"Content-Type":"application/json"},
      body: JSON.stringify({
        sender_id: state.currentUser.id,
        receiver_id: activeChatPartner.id,
        body: body,
        listing_id: activeChatPartner.listing_id,
        livestock_id: activeChatPartner.livestock_id || null
      })
    });
    if (!res.ok) throw new Error("Message delivery failed");
    loadChatWith(activeChatPartner.id, activeChatPartner.name);
  } catch (e) {
    input.value = body;
    showToast("Failed to send message", true);
  }
}

// ==========================================================================
//  REVIEWS / RATINGS
// ==========================================================================

function openReviewModal(orderId) {
  if (!state.currentUser) {
    showToast("Please log in to leave a review", true);
    openAuthModal("login");
    return;
  }
  const order = state.orders.find(o => o.id === orderId);
  if (!order) {
    showToast("Order details not found", true);
    return;
  }
  const isFarmer = state.currentUser.role === "farmer";
  const revieweeName = isFarmer ? (order.buyer_name || "Enterprise Buyer") : (order.farmer_name || "Farmer");
  let revieweeId = isFarmer
    ? (order.buyer_user_id || 2)
    : (order.farmer_user_id || 1);
  if (revieweeId === state.currentUser.id) {
    revieweeId = isFarmer ? 2 : 1;
  }

  const html = `
    <dialog id="reviewModal" class="bg-slate-900 border border-emerald-800/80 rounded-2xl shadow-2xl p-6 max-w-md w-full text-white backdrop:bg-black/60">
      <h3 class="text-lg font-bold flex items-center gap-2 mb-4">
        <i data-lucide="star" class="w-5 h-5 text-harvest-400"></i>
        Rate ${escapeHtml(revieweeName)}
      </h3>
      <div class="space-y-4">
        <div>
          <label class="text-xs text-slate-400 font-medium">Rating</label>
          <div class="flex items-center gap-2 mt-1" id="starRating">
            ${[1,2,3,4,5].map(n => `<button onclick="setStarRating(${n})" class="star-btn text-2xl ${n <= 5 ? 'text-harvest-400' : 'text-slate-700'} hover:scale-110 transition">★</button>`).join("")}
          </div>
          <input type="hidden" id="reviewRatingVal" value="5">
        </div>
        <div>
          <label class="text-xs text-slate-400 font-medium">Comment (optional)</label>
          <textarea id="reviewComment" rows="3" class="w-full mt-1 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500" placeholder="Share your experience..."></textarea>
        </div>
        <div class="flex gap-2 justify-end">
          <button onclick="document.getElementById('reviewModal').close();document.getElementById('reviewModal').remove();" class="px-4 py-2 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold transition hover:bg-slate-700">Cancel</button>
          <button onclick="submitReview(${state.currentUser?.id || 0}, ${revieweeId}, ${orderId})" class="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-slate-950 text-xs font-bold transition">Submit Review</button>
        </div>
      </div>
    </dialog>
  `;
  // Remove existing modal if any
  const old = document.getElementById("reviewModal");
  if (old) old.remove();
  document.body.insertAdjacentHTML("beforeend", html);
  document.getElementById("reviewModal").showModal();
  refreshIcons();
}

function setStarRating(n) {
  document.getElementById("reviewRatingVal").value = n;
  document.querySelectorAll(".star-btn").forEach((btn, i) => {
    btn.classList.toggle("text-harvest-400", i < n);
    btn.classList.toggle("text-slate-700", i >= n);
  });
}

async function submitReview(reviewerId, revieweeId, orderId) {
  const rating = parseInt(document.getElementById("reviewRatingVal").value) || 5;
  const comment = document.getElementById("reviewComment").value.trim();
  try {
    const res = await authFetch(`${API_BASE}/api/reviews`, {
      method: "POST",
      headers: {"Content-Type":"application/json"},
      body: JSON.stringify({
        reviewer_id: reviewerId,
        reviewee_id: revieweeId,
        rating: rating,
        comment: comment,
        order_id: orderId
      })
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || "Failed to submit review");
    }
    showToast(`${rating}★ review submitted! Thank you.`);
    const modal = document.getElementById("reviewModal");
    if (modal) { modal.close(); modal.remove(); }
    loadMyReviews();
  } catch (e) {
    showToast(e.message || "Failed to submit review", true);
  }
}

async function loadMyReviews() {
  if (!state.currentUser) return;
  try {
    const [revRes, ratRes] = await Promise.all([
      authFetch(`${API_BASE}/api/reviews?user_id=${state.currentUser.id}`),
      authFetch(`${API_BASE}/api/reviews/rating/${state.currentUser.id}`)
    ]);
    const reviews = await revRes.json();
    const rating = await ratRes.json();

    const avgEl = document.getElementById("myAvgRating");
    if (avgEl) {
      if (rating.count > 0) {
        avgEl.innerHTML = `<span class="text-harvest-400 font-bold">${"★".repeat(Math.round(rating.average))}${"☆".repeat(5-Math.round(rating.average))}</span> <span class="text-white font-bold">${rating.average}</span>/5 <span class="text-slate-500">(${rating.count} reviews)</span>`;
      }
    }

    const list = document.getElementById("reviewsList");
    if (list && reviews.length > 0) {
      list.innerHTML = reviews.map(r => `
        <div class="p-3 rounded-lg bg-slate-950/60 border border-emerald-900/30 text-xs">
          <div class="flex items-center justify-between">
            <span class="font-bold text-white">${escapeHtml(r.reviewer_name)}</span>
            <span class="text-harvest-400 font-bold">${"★".repeat(r.rating)}${"☆".repeat(5-r.rating)}</span>
          </div>
          ${r.comment ? `<p class="text-slate-400 mt-1 italic">"${escapeHtml(r.comment)}"</p>` : ""}
          <span class="text-[10px] text-slate-600">${escapeHtml(r.created_at)}</span>
        </div>
      `).join("");
    } else if (list) {
      list.innerHTML = '<div class="text-center text-slate-500 text-xs py-4">Complete a trade to receive reviews</div>';
    }
  } catch (e) {
    console.warn("Load reviews error:", e);
  }
}

// ==========================================================================
//  NOTIFICATIONS SYSTEM
// ==========================================================================

function toggleNotifPanel() {
  const panel = document.getElementById("notifPanel");
  if (panel) {
    panel.classList.toggle("hidden");
    if (!panel.classList.contains("hidden")) loadNotifications();
  }
}

async function loadNotifications() {
  if (!state.currentUser) return;
  try {
    const res = await authFetch(`${API_BASE}/api/notifications?user_id=${state.currentUser.id}`);
    const notifs = await res.json();
    const list = document.getElementById("notifList");
    if (!list) return;
    if (notifs.length === 0) {
      list.innerHTML = '<div class="px-3 py-4 text-center text-slate-500 text-xs">No notifications yet</div>';
      return;
    }
    list.innerHTML = notifs.slice(0, 20).map(n => {
      const icon = n.kind === "message" ? "message-circle" : (n.kind === "review" ? "star" : (n.kind === "order" ? "handshake" : "bell"));
      const iconColor = n.kind === "message" ? "text-blue-400" : (n.kind === "review" ? "text-harvest-400" : "text-emerald-400");
      return `
        <div class="px-3 py-2.5 hover:bg-slate-800 cursor-pointer transition ${n.is_read ? 'opacity-60' : ''}" onclick="${n.link_tab ? "switchTab('"+escapeHtml(n.link_tab)+"');toggleNotifPanel();" : ''}">
          <div class="flex items-start gap-2">
            <i data-lucide="${icon}" class="w-4 h-4 ${iconColor} mt-0.5 shrink-0"></i>
            <div>
              <div class="font-semibold text-white text-[11px]">${escapeHtml(n.title)}</div>
              <div class="text-[10px] text-slate-400 mt-0.5">${escapeHtml(n.body || '')}</div>
              <div class="text-[9px] text-slate-600 mt-1">${escapeHtml(n.created_at)}</div>
            </div>
          </div>
        </div>
      `;
    }).join("");
    refreshIcons();
  } catch (e) {
    console.warn("Load notifs error:", e);
  }
}

async function markAllNotifsRead() {
  if (!state.currentUser || !state.currentUser.token) return;
  await authFetch(`${API_BASE}/api/notifications/read`, {
    method: "POST",
    headers: {"Content-Type":"application/json"},
    body: JSON.stringify({user_id: state.currentUser.id})
  });
  pollNotificationCounts();
  loadNotifications();
  showToast("All notifications marked as read");
}

async function pollNotificationCounts() {
  if (!state.currentUser || !state.currentUser.token) return;
  try {
    const [nRes, mRes] = await Promise.all([
      authFetch(`${API_BASE}/api/notifications/count?user_id=${state.currentUser.id}`),
      authFetch(`${API_BASE}/api/messages/unread-count?user_id=${state.currentUser.id}`)
    ]);
    const nData = await nRes.json();
    const mData = await mRes.json();

    const totalUnread = (nData.count || 0) + (mData.count || 0);
    const notifBadge = document.getElementById("notifBadge");
    if (notifBadge) {
      notifBadge.textContent = totalUnread;
      notifBadge.classList.toggle("hidden", totalUnread === 0);
    }

    const msgBadge = document.getElementById("msgBadgeNav");
    if (msgBadge) {
      msgBadge.textContent = mData.count || 0;
      msgBadge.classList.toggle("hidden", (mData.count || 0) === 0);
    }

    const mobileMsgBadge = document.getElementById("mobileMsgBadge");
    if (mobileMsgBadge) {
      mobileMsgBadge.textContent = mData.count || 0;
      mobileMsgBadge.classList.toggle("hidden", (mData.count || 0) === 0);
    }
  } catch (e) { /* silent */ }
}

// Poll notifications every 15 seconds & active chat every 5 seconds
setInterval(() => {
  if (state.currentUser) pollNotificationCounts();
}, 15000);

setInterval(() => {
  if (state.currentUser && state.activeTab === "messages" && activeChatPartner) {
    loadChatWith(activeChatPartner.id, activeChatPartner.name);
  }
}, 5000);

// Close notif panel when clicking outside
document.addEventListener("click", (e) => {
  const panel = document.getElementById("notifPanel");
  const btn = document.getElementById("notifBellBtn");
  if (panel && !panel.contains(e.target) && btn && !btn.contains(e.target)) {
    panel.classList.add("hidden");
  }
});

// ==========================================================================
//  LIVESTOCK MARKETPLACE (Cattle, Goats, Sheep, Poultry in KSh)
// ==========================================================================

const LIVESTOCK_BREED_SUGGESTIONS = {
  Cattle: ["Friesian Dairy Cow", "Ayrshire", "Guernsey", "Kenyan Boran", "Sahiwal", "Zebu"],
  Goats: ["Galla Goat", "Boer Goat", "Toggenburg Dairy Goat", "Alpine Dairy Goat", "Small East African Goat"],
  Sheep: ["Dorper Sheep", "Red Maasai Sheep", "Merino", "Hampshire Down"],
  Poultry: ["Improved Kienyeji (Kuroiler)", "KARI Improved Kienyeji", "ISA Brown Layers", "Cobb 500 Broilers", "Sasso Chicken"],
  Pigs: ["Large White", "Landrace", "Duroc", "Hampshire"],
  Rabbits: ["New Zealand White", "Californian White", "Chinchilla", "Flemish Giant"],
  Turkeys: ["Broad Breasted Bronze", "Beltsville Small White", "Kenyan Local Turkey"],
  Ducks: ["Pekin Duck", "Muscovy Duck", "Khaki Campbell"],
  Camels: ["Somali Camel", "Rendille/Gabbra Camel", "Turkana Camel"],
  Bees: ["Langstroth Hive Colony", "Kenya Top Bar Hive Colony"]
};

const LIVESTOCK_DEFAULT_PHOTOS = {
  Cattle: "/static/images/livestock-cattle.jpg",
  Goats: "/static/images/livestock-goats.jpg",
  Sheep: "/static/images/livestock-sheep.jpg",
  Poultry: "/static/images/livestock-poultry.jpg"
};

function getLivestockUnitText(item, plural = true) {
  const raw = String(item?.unit_label || "").trim().toLowerCase();
  if (raw) {
    if (!plural && raw.endsWith("s") && raw !== "fish") return raw.slice(0, -1);
    return raw;
  }
  const sp = String(item?.species || "").trim().toLowerCase();
  if (["poultry", "chickens", "ducks", "turkeys", "geese", "quails"].includes(sp)) {
    return plural ? "birds" : "bird";
  }
  return "head";
}

function updateLivestockKPIs() {
  const items = state.livestock || [];
  const totalHead = items.reduce((sum, x) => sum + Number(x.quantity_head || 0), 0);

  const countEl = document.getElementById("statLivestockCount");
  const headEl = document.getElementById("statLivestockHead");
  if (countEl) countEl.textContent = items.length;
  if (headEl) headEl.textContent = totalHead.toLocaleString();

  const counts = {};
  items.forEach(x => {
    const sp = x.species || "Other";
    counts[sp] = (counts[sp] || 0) + 1;
  });

  const bar = document.getElementById("lvSpeciesFilterBar");
  if (bar) {
    const baseSpecies = ["Cattle", "Goats", "Sheep", "Poultry"];
    const extraSpecies = Object.keys(counts)
      .filter(sp => !baseSpecies.includes(sp))
      .sort((a, b) => a.localeCompare(b));
    const allTabs = ["", ...baseSpecies, ...extraSpecies];

    bar.innerHTML = allTabs.map(sp => {
      const isTarget = (state.activeLivestockSpecies || "") === sp;
      const label = sp === "" ? "All Species" : sp;
      const cnt = sp === "" ? items.length : (counts[sp] || 0);
      const btnCls = isTarget
        ? "lv-species-btn px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 text-slate-950 transition flex items-center gap-1.5"
        : "lv-species-btn px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-950 text-slate-300 border border-emerald-900/50 hover:border-emerald-500/60 transition flex items-center gap-1.5";
      const badgeCls = isTarget
        ? "px-1.5 py-0.2 rounded-full bg-slate-950/20 text-[10px]"
        : "px-1.5 py-0.2 rounded-full bg-slate-800 text-[10px]";
      return `<button type="button" data-species="${escapeHtml(sp)}" onclick="selectLivestockSpecies('${escapeHtml(sp).replace(/'/g, "\\'")}')" class="${btnCls}">
        <span>${escapeHtml(label)}</span>
        <span class="${badgeCls}">${cnt}</span>
      </button>`;
    }).join("");
  }
}

function selectLivestockSpecies(species) {
  state.activeLivestockSpecies = species || "";
  renderLivestock();
}

function resetLivestockFilters() {
  state.activeLivestockSpecies = "";
  const s = document.getElementById("lvSearchInput");
  const p = document.getElementById("lvFilterPurpose");
  const sort = document.getElementById("lvSortSelect");
  if (s) s.value = "";
  if (p) p.value = "";
  if (sort) sort.value = "newest";
  selectLivestockSpecies("");
}

function renderLivestock() {
  updateLivestockKPIs();
  const grid = document.getElementById("livestockGrid");
  if (!grid) return;

  const searchQuery = (document.getElementById("lvSearchInput")?.value || "").toLowerCase().trim();
  const speciesFilter = state.activeLivestockSpecies || "";
  const purposeFilter = document.getElementById("lvFilterPurpose")?.value || "";
  const sortBy = document.getElementById("lvSortSelect")?.value || "newest";

  let filtered = (state.livestock || []).filter(item => {
    if (speciesFilter && item.species !== speciesFilter) return false;
    if (purposeFilter && item.purpose !== purposeFilter) return false;
    if (searchQuery) {
      const hay = [
        item.species, item.breed, item.title, item.purpose,
        item.health_status, item.vaccination_details,
        item.seller_name, item.farm_name, item.location_name,
        item.description, item.phone || ""
      ].join(" ").toLowerCase();
      if (!hay.includes(searchQuery)) return false;
    }
    return true;
  });

  if (sortBy === "nearest" && state.userLat != null && state.userLng != null) {
    filtered.sort((a, b) => {
      const da = haversineKm(state.userLat, state.userLng, a.latitude, a.longitude) ?? 999999;
      const db = haversineKm(state.userLat, state.userLng, b.latitude, b.longitude) ?? 999999;
      return da - db;
    });
  } else if (sortBy === "price_low") {
    filtered.sort((a, b) => Number(a.price_kes) - Number(b.price_kes));
  } else if (sortBy === "price_high") {
    filtered.sort((a, b) => Number(b.price_kes) - Number(a.price_kes));
  } else if (sortBy === "qty_high") {
    filtered.sort((a, b) => Number(b.quantity_head) - Number(a.quantity_head));
  } else {
    filtered.sort((a, b) => Number(b.id) - Number(a.id));
  }

  const countBadge = document.getElementById("livestockSearchCount");
  if (countBadge) {
    countBadge.textContent = `${filtered.length} lot${filtered.length === 1 ? "" : "s"}`;
  }

  if (filtered.length === 0) {
    grid.innerHTML = `
      <div class="col-span-full py-16 text-center text-slate-400">
        <i data-lucide="paw-print" class="w-10 h-10 mx-auto text-slate-600 mb-2"></i>
        <p class="text-sm font-semibold text-slate-300">No livestock lots match your current filters.</p>
        <p class="text-xs text-slate-500 mt-1">Try switching species tabs or clearing your search.</p>
      </div>
    `;
    refreshIcons();
    return;
  }

  grid.innerHTML = filtered.map(item => {
    const isJustPublished = state.lastPublishedLivestockId && Number(item.id) === Number(state.lastPublishedLivestockId);
    const unitNoun = getLivestockUnitText(item, false);
    const unitPlural = getLivestockUnitText(item, true);
    const qtyLabel = `${Number(item.quantity_head).toLocaleString()} ${unitPlural}`;

    let distBadge = "";
    if (state.userLat != null && state.userLng != null) {
      const km = haversineKm(state.userLat, state.userLng, item.latitude, item.longitude);
      if (km !== null) {
        distBadge = `
          <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-500/10 border border-blue-500/30 text-blue-300 text-[10px] font-semibold">
            <i data-lucide="navigation" class="w-2.5 h-2.5"></i>${km} km away
          </span>`;
      }
    }

    const safeTitle = escapeHtml(item.title || `${item.breed} (${item.species})`);
    const safeBreed = escapeHtml(item.breed || item.species);
    const safeSpecies = escapeHtml(item.species || "Livestock");
    const safePurpose = escapeHtml(item.purpose || "Dual Purpose");
    const safeHealth = escapeHtml(item.health_status || "Healthy");
    const safeAge = escapeHtml(item.age_label || "--");
    const safeSex = escapeHtml(item.sex || "Mixed");
    const safeLoc = escapeHtml(item.location_name || "Kenya");
    const safeFarm = escapeHtml(item.farm_name || "Livestock Farm");
    const safeSeller = escapeHtml(item.seller_name || "Seller");
    const safeDesc = escapeHtml(item.description || "");
    const safePhone = escapeHtml(item.phone || "");
    const weightText = Number(item.weight_kg || 0) > 0 ? `${Number(item.weight_kg)} kg` : "Standard";

    const rawPhoto = (item.photo_url && item.photo_url.length > 1)
      ? item.photo_url
      : (LIVESTOCK_DEFAULT_PHOTOS[item.species] || "");
    const resolvedPhoto = rawPhoto
      ? (rawPhoto.startsWith("http") ? rawPhoto : `${API_BASE}${rawPhoto}`)
      : "";

    const placeholderInner = `<div class="text-center"><i data-lucide="paw-print" class="w-10 h-10 text-harvest-400 mx-auto mb-1"></i>
      <span class="text-[11px] text-harvest-400 font-semibold block">${safeBreed}</span></div>`;
    const photoMedia = resolvedPhoto
      ? `<img src="${escapeHtml(resolvedPhoto)}" alt="${safeTitle}" loading="lazy"
           onerror="this.style.display='none';this.nextElementSibling.style.display='flex'"
           class="w-full h-full object-cover group-hover:scale-105 transition duration-300" />
         <div style="display:none" class="w-full h-full bg-gradient-to-br from-amber-950/60 via-slate-900 to-slate-950 items-center justify-center">
           ${placeholderInner}</div>`
      : `<div class="w-full h-full bg-gradient-to-br from-amber-950/60 via-slate-900 to-slate-950 flex items-center justify-center">${placeholderInner}</div>`;

    const phoneHtml = safePhone
      ? `<div class="flex items-center gap-1 text-[11px] text-emerald-300 mt-0.5">
           <i data-lucide="phone" class="w-3 h-3 text-emerald-500"></i>
           <a href="tel:${safePhone}" class="hover:underline">${safePhone}</a>
         </div>`
      : "";

    return `
      <div role="button" tabindex="0" onclick="handleLivestockCardClick(event, ${item.id})"
        onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openLivestockDetailModal(${item.id});}"
        class="produce-card group cursor-pointer rounded-xl bg-slate-900/85 border ${isJustPublished ? 'border-harvest-400 shadow-lg shadow-amber-900/30' : 'border-amber-900/40'} hover:border-harvest-500/70 flex flex-col overflow-hidden focus:outline-none focus:ring-2 focus:ring-harvest-500">
        <div class="relative w-full h-40 rounded-t-xl border-b border-amber-900/40 overflow-hidden bg-slate-950">
          ${photoMedia}
          <div class="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-slate-950/90 to-transparent"></div>
          ${isJustPublished ? `<span class="absolute top-2.5 left-2.5 px-2.5 py-0.5 rounded-full bg-harvest-500 text-slate-950 text-[10px] font-extrabold uppercase tracking-wide shadow">Just Listed</span>` : ""}
          <span class="pointer-events-none absolute bottom-2 right-2.5 px-2 py-0.5 rounded-md bg-slate-950/85 border border-amber-800/60 text-[10px] text-harvest-400 font-semibold flex items-center gap-1 opacity-90 group-hover:opacity-100">
            <i data-lucide="eye" class="w-3 h-3"></i> Animal Details
          </span>
        </div>

        <div class="p-5 space-y-3 flex-1 flex flex-col justify-between">
          <div class="space-y-3">
            <div class="flex items-center justify-between text-xs flex-wrap gap-1">
              <span class="px-2 py-0.5 rounded-md bg-amber-950/80 text-harvest-400 border border-amber-800/60 font-bold">${safeSpecies}</span>
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="px-2 py-0.5 rounded-md bg-emerald-950 text-emerald-300 border border-emerald-800/60 font-semibold">${safePurpose}</span>
                ${distBadge}
              </div>
            </div>

            <div>
              <h3 class="text-base font-bold text-white group-hover:text-harvest-400 transition tracking-tight">${safeTitle}</h3>
              <p class="text-xs text-emerald-400 font-medium">${safeBreed} &bull; ${safeAge} &bull; ${safeSex}</p>
            </div>

            <div class="flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
              <span class="px-2 py-0.5 rounded bg-slate-950 border border-emerald-900/40 text-emerald-300 font-medium">${safeHealth}</span>
              <span class="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-300">Wt: ${escapeHtml(weightText)}</span>
            </div>

            <div class="space-y-1 text-xs border-t border-emerald-950 pt-2.5">
              <div class="flex items-center gap-1.5 text-slate-300 font-medium">
                <i data-lucide="map-pin" class="w-3.5 h-3.5 text-harvest-400"></i>${safeLoc}
              </div>
              <div class="flex items-center gap-1.5 text-slate-400 text-[11px]">
                <i data-lucide="user" class="w-3.5 h-3.5 text-slate-500"></i>${safeFarm} (${safeSeller})
              </div>
              ${phoneHtml}
            </div>

            <div class="grid grid-cols-2 gap-2 p-2.5 rounded-lg bg-slate-950/70 border border-amber-900/30 text-xs">
              <div>
                <span class="text-[10px] text-slate-500 uppercase font-semibold">Available</span>
                <div class="font-bold text-white text-sm">${qtyLabel}</div>
              </div>
              <div class="text-right">
                <span class="text-[10px] text-slate-500 uppercase font-semibold">Price</span>
                <div class="font-bold text-harvest-400 text-sm">${formatKes(item.price_kes)}</div>
                <span class="text-[10px] text-slate-400">per ${unitNoun}</span>
              </div>
            </div>

            ${safeDesc ? `<p class="text-xs text-slate-400 line-clamp-2 leading-relaxed italic bg-slate-950/40 p-2 rounded">"${safeDesc}"</p>` : ""}
          </div>

          <div class="grid grid-cols-3 gap-2 mt-4 pt-3 border-t border-emerald-950">
            <button type="button" onclick="openLivestockDetailModal(${item.id})" class="px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold flex items-center justify-center gap-1 transition">
              <i data-lucide="info" class="w-3.5 h-3.5 text-harvest-400"></i>Details
            </button>
            <button type="button" onclick="openChatWithLivestock(${item.id})" class="px-2 py-1.5 rounded-lg bg-blue-950 hover:bg-blue-900 text-blue-300 border border-blue-700/60 text-xs font-semibold flex items-center justify-center gap-1 transition">
              <i data-lucide="message-circle" class="w-3.5 h-3.5"></i>Chat
            </button>
            <button type="button" onclick="openLivestockOrderModal(${item.id})" class="px-2 py-1.5 rounded-lg bg-harvest-500 hover:bg-harvest-400 text-slate-950 text-xs font-bold flex items-center justify-center gap-1 shadow-sm transition">
              <i data-lucide="shopping-cart" class="w-3.5 h-3.5"></i>Order
            </button>
          </div>
        </div>
      </div>
    `;
  }).join("");

  refreshIcons();
}

function handleLivestockCardClick(event, livestockId) {
  if (event && event.target && event.target.closest("button, a")) return;
  openLivestockDetailModal(livestockId);
}

function openLivestockDetailModal(livestockId) {
  const item = (state.livestock || []).find(l => Number(l.id) === Number(livestockId));
  const modal = document.getElementById("livestockDetailModal");
  if (!item || !modal) return;

  const photoImg = document.getElementById("lvdPhotoImg");
  const photoPlaceholder = document.getElementById("lvdPhotoPlaceholder");
  const photoLabel = document.getElementById("lvdPhotoLabel");
  const rawPhoto = (item.photo_url && item.photo_url.length > 1)
    ? item.photo_url
    : (LIVESTOCK_DEFAULT_PHOTOS[item.species] || "");
  const resolvedPhoto = rawPhoto
    ? (rawPhoto.startsWith("http") ? rawPhoto : `${API_BASE}${rawPhoto}`)
    : "";

  if (photoLabel) photoLabel.textContent = item.title || item.breed || item.species;
  if (resolvedPhoto && photoImg) {
    photoImg.src = resolvedPhoto;
    photoImg.alt = item.title || item.breed || "Livestock photo";
    photoImg.classList.remove("hidden");
    if (photoPlaceholder) photoPlaceholder.classList.add("hidden");
    photoImg.onerror = () => {
      photoImg.classList.add("hidden");
      if (photoPlaceholder) photoPlaceholder.classList.remove("hidden");
    };
  } else {
    if (photoImg) photoImg.classList.add("hidden");
    if (photoPlaceholder) photoPlaceholder.classList.remove("hidden");
  }

  const badges = [
    `<span class="px-2 py-0.5 rounded-md bg-amber-950 text-harvest-400 border border-amber-800/60 text-[11px] font-bold">${escapeHtml(item.species)}</span>`,
    `<span class="px-2 py-0.5 rounded-md bg-emerald-950 text-emerald-300 border border-emerald-800/60 text-[11px] font-semibold">${escapeHtml(item.purpose || "Dual Purpose")}</span>`
  ];
  const lvdBadges = document.getElementById("lvdBadges");
  if (lvdBadges) lvdBadges.innerHTML = badges.join("");

  const unitNoun = getLivestockUnitText(item, false);
  const unitPlural = getLivestockUnitText(item, true);
  const qtyText = `${Number(item.quantity_head || 0).toLocaleString()} ${unitPlural}`;

  document.getElementById("lvdTitle").textContent = item.title || `${item.breed} (${item.species})`;
  document.getElementById("lvdBreed").textContent = `${item.breed || item.species} • ${item.species}`;
  document.getElementById("lvdPriceKes").textContent = formatKes(item.price_kes);
  document.getElementById("lvdUnitSub").textContent = `per ${unitNoun}`;
  document.getElementById("lvdQuantity").textContent = qtyText;
  document.getElementById("lvdAgeSex").textContent = `${item.age_label || "--"} • ${item.sex || "Mixed"}`;
  document.getElementById("lvdWeight").textContent = Number(item.weight_kg || 0) > 0 ? `${Number(item.weight_kg)} kg` : "Standard";

  let distText = item.location_name || "Kenya";
  if (state.userLat != null && state.userLng != null) {
    const km = haversineKm(state.userLat, state.userLng, item.latitude, item.longitude);
    if (km !== null) distText = `${km} km away`;
  }
  document.getElementById("lvdDistance").textContent = distText;
  document.getElementById("lvdHealth").textContent = item.health_status || "Vaccinated & Healthy";

  const vaccRow = document.getElementById("lvdVaccinationRow");
  const vaccEl = document.getElementById("lvdVaccination");
  if (item.vaccination_details && vaccRow && vaccEl) {
    vaccEl.textContent = `Vaccination / Vet notes: ${item.vaccination_details}`;
    vaccRow.classList.remove("hidden");
  } else if (vaccRow) {
    vaccRow.classList.add("hidden");
  }

  document.getElementById("lvdSeller").textContent = `${item.farm_name || "Farm"} — Managed by ${item.seller_name || "Producer"}`;
  document.getElementById("lvdLocation").textContent = item.location_name || "--";

  const phoneRow = document.getElementById("lvdPhoneRow");
  const phoneLink = document.getElementById("lvdPhoneLink");
  if (item.phone && phoneRow && phoneLink) {
    phoneLink.textContent = item.phone;
    phoneLink.href = `tel:${item.phone}`;
    phoneRow.classList.remove("hidden");
  } else if (phoneRow) {
    phoneRow.classList.add("hidden");
  }

  const descWrap = document.getElementById("lvdDescriptionWrap");
  const descEl = document.getElementById("lvdDescription");
  if (item.description && descWrap && descEl) {
    descEl.textContent = item.description;
    descWrap.classList.remove("hidden");
  } else if (descWrap) {
    descWrap.classList.add("hidden");
  }

  const btnChat = document.getElementById("lvdBtnChat");
  const btnOrder = document.getElementById("lvdBtnOrder");
  const btnEdit = document.getElementById("lvdBtnEdit");
  const btnDelete = document.getElementById("lvdBtnDelete");

  if (btnChat) btnChat.onclick = () => { modal.close(); openChatWithLivestock(item.id); };
  if (btnOrder) btnOrder.onclick = () => { modal.close(); openLivestockOrderModal(item.id); };

  const isOwnerOrAdmin = state.currentUser && (state.currentUser.role === "admin" || Number(state.currentUser.id) === Number(item.user_id));
  if (btnEdit) {
    btnEdit.classList.toggle("hidden", !isOwnerOrAdmin);
    btnEdit.onclick = () => { modal.close(); openLivestockSellModal(item.id); };
  }
  if (btnDelete) {
    btnDelete.classList.toggle("hidden", !isOwnerOrAdmin);
    btnDelete.onclick = async () => { modal.close(); await deleteMyLivestock(item.id); };
  }

  modal.showModal();
  refreshIcons();
}

function toggleNewLivestockSpeciesMode() {
  const sel = document.getElementById("lvSpecies");
  const box = document.getElementById("lvNewSpeciesFields");
  const btn = document.getElementById("btnToggleNewLivestock");
  if (!sel || !box) return;
  const goNew = sel.value !== "__new__";
  if (goNew) {
    sel.value = "__new__";
    box.classList.remove("hidden");
    if (btn) btn.textContent = "Use Listed";
    document.getElementById("lvCustomSpecies")?.focus();
  } else {
    sel.selectedIndex = 0;
    box.classList.add("hidden");
    if (btn) btn.textContent = "+ New Livestock";
  }
  onLivestockSpeciesChange();
}

function getActiveLivestockSpecies() {
  const selVal = document.getElementById("lvSpecies")?.value || "Cattle";
  if (selVal === "__new__") {
    return document.getElementById("lvCustomSpecies")?.value.trim() || "";
  }
  return selVal;
}

function getActiveLivestockUnit() {
  const selVal = document.getElementById("lvSpecies")?.value || "Cattle";
  if (selVal === "__new__") {
    return document.getElementById("lvCustomUnit")?.value || "head";
  }
  return selVal === "Poultry" ? "birds" : "head";
}

function onLivestockSpeciesChange() {
  const sel = document.getElementById("lvSpecies");
  const box = document.getElementById("lvNewSpeciesFields");
  const btn = document.getElementById("btnToggleNewLivestock");
  const isNew = sel?.value === "__new__";
  if (box) box.classList.toggle("hidden", !isNew);
  if (btn) btn.textContent = isNew ? "Use Listed" : "+ New Livestock";

  const sp = getActiveLivestockSpecies() || "Cattle";
  const datalist = document.getElementById("lvBreedSuggestions");
  if (datalist) {
    const matchKey = Object.keys(LIVESTOCK_BREED_SUGGESTIONS).find(k => k.toLowerCase() === sp.toLowerCase());
    const breeds = matchKey ? LIVESTOCK_BREED_SUGGESTIONS[matchKey] : [];
    datalist.innerHTML = breeds.map(b => `<option value="${escapeHtml(b)}"></option>`).join("");
  }
  const unit = getActiveLivestockUnit();
  const singularUnit = (unit.endsWith("s") && unit !== "fish") ? unit.slice(0, -1) : unit;
  const qtyLbl = document.getElementById("lvQtyLabel");
  const priceLbl = document.getElementById("lvPriceLabel");
  if (qtyLbl) qtyLbl.textContent = `Quantity (${unit}) *`;
  if (priceLbl) priceLbl.textContent = `Price per ${singularUnit} (KSh) *`;
}

function openLivestockSellModal(editId = null) {
  if (!state.currentUser || !state.currentUser.token) {
    openAuthModal("login");
    return;
  }
  if (state.currentUser.role !== "farmer" && state.currentUser.role !== "admin") {
    showToast("Only registered Farmer accounts can publish livestock listings.", true);
    return;
  }

  const form = document.getElementById("livestockForm");
  if (form) form.reset();
  document.getElementById("lvEditId").value = editId ? String(editId) : "";
  document.getElementById("lvNewSpeciesFields")?.classList.add("hidden");

  const preview = document.getElementById("lvPhotoPreview");
  if (preview) { preview.src = ""; preview.classList.add("hidden"); }

  const heading = document.getElementById("lvModalHeading");
  const btnText = document.getElementById("btnSubmitLivestockText");

  if (editId) {
    const existing = (state.livestock || []).find(l => Number(l.id) === Number(editId));
    if (existing) {
      if (heading) heading.textContent = `Edit Livestock Listing #${existing.id} (KSh)`;
      if (btnText) btnText.textContent = "Save Livestock Changes";
      document.getElementById("lvSellerName").value = existing.seller_name || "";
      document.getElementById("lvFarmName").value = existing.farm_name || "";

      const baseSpecies = ["Cattle", "Goats", "Sheep", "Poultry"];
      if (baseSpecies.includes(existing.species)) {
        document.getElementById("lvSpecies").value = existing.species;
      } else {
        document.getElementById("lvSpecies").value = "__new__";
        document.getElementById("lvCustomSpecies").value = existing.species || "";
        const unitEl = document.getElementById("lvCustomUnit");
        if (unitEl && existing.unit_label) unitEl.value = existing.unit_label;
      }
      onLivestockSpeciesChange();
      document.getElementById("lvBreed").value = existing.breed || "";
      document.getElementById("lvPurpose").value = existing.purpose || "Dual Purpose";
      document.getElementById("lvTitle").value = existing.title || "";
      document.getElementById("lvAgeLabel").value = existing.age_label || "";
      document.getElementById("lvSex").value = existing.sex || "Mixed";
      document.getElementById("lvQuantityHead").value = existing.quantity_head || 1;
      document.getElementById("lvPriceKes").value = existing.price_kes || "";
      document.getElementById("lvWeightKg").value = existing.weight_kg || "";
      document.getElementById("lvHealthStatus").value = existing.health_status || "Vaccinated & Healthy";
      document.getElementById("lvVaccinationDetails").value = existing.vaccination_details || "";
      document.getElementById("lvLocationName").value = existing.location_name || "";
      document.getElementById("lvPhone").value = formatLocalKenyanPhone(existing.phone || "");
      document.getElementById("lvDescription").value = existing.description || "";
    }
  } else {
    if (heading) heading.textContent = "List Livestock for Sale (KSh)";
    if (btnText) btnText.textContent = "Publish Livestock Listing";
    document.getElementById("lvSpecies").value = "Cattle";
    onLivestockSpeciesChange();
    prefillUserForms();
  }

  document.getElementById("livestockSellModal")?.showModal();
  refreshIcons();
}

async function handleSaveLivestock(e) {
  if (e && e.preventDefault) e.preventDefault();

  const editId = document.getElementById("lvEditId")?.value.trim();
  const speciesVal = getActiveLivestockSpecies();
  if (!speciesVal || speciesVal.length < 2) {
    showToast("Please enter the new livestock species or type.", true);
    document.getElementById("lvCustomSpecies")?.focus();
    return;
  }

  const phone = document.getElementById("lvPhone")?.value.trim() || "";
  const phoneErr = validatePhoneNumber(phone, false, true);
  if (phoneErr) {
    showToast(phoneErr, true);
    document.getElementById("lvPhone")?.focus();
    return;
  }

  const uploadedPhotoUrl = await uploadPhotoFile("lvPhoto");

  let lat = null;
  let lng = null;
  if (!editId) {
    try {
      const gps = await ensureFreshGPS();
      lat = gps.latitude;
      lng = gps.longitude;
    } catch (_) {
      if (state.userLat != null && state.userLng != null) {
        lat = state.userLat;
        lng = state.userLng;
      }
    }
  }

  const payload = {
    seller_name: document.getElementById("lvSellerName")?.value.trim(),
    farm_name: document.getElementById("lvFarmName")?.value.trim(),
    species: speciesVal,
    unit_label: getActiveLivestockUnit(),
    breed: document.getElementById("lvBreed")?.value.trim(),
    purpose: document.getElementById("lvPurpose")?.value,
    title: document.getElementById("lvTitle")?.value.trim(),
    age_label: document.getElementById("lvAgeLabel")?.value.trim(),
    sex: document.getElementById("lvSex")?.value,
    quantity_head: parseInt(document.getElementById("lvQuantityHead")?.value, 10),
    price_kes: parseFloat(document.getElementById("lvPriceKes")?.value),
    weight_kg: parseFloat(document.getElementById("lvWeightKg")?.value || "0") || 0,
    health_status: document.getElementById("lvHealthStatus")?.value.trim(),
    vaccination_details: document.getElementById("lvVaccinationDetails")?.value.trim(),
    location_name: document.getElementById("lvLocationName")?.value.trim(),
    phone: phone,
    description: document.getElementById("lvDescription")?.value.trim()
  };

  if (uploadedPhotoUrl) {
    payload.photo_url = uploadedPhotoUrl;
  }
  if (lat !== null && lng !== null) {
    payload.latitude = lat;
    payload.longitude = lng;
  }

  const btn = document.getElementById("btnSubmitLivestock");
  if (btn) {
    btn.disabled = true;
    btn.classList.add("opacity-60", "cursor-not-allowed");
  }

  try {
    const url = editId ? `${API_BASE}/api/livestock/${editId}` : `${API_BASE}/api/livestock`;
    const method = editId ? "PUT" : "POST";
    const res = await authFetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(result.detail || `Server error: ${res.status}`);

    state.lastPublishedLivestockId = result.id || null;
    try {
      const freshRes = await authFetch(`${API_BASE}/api/livestock`);
      if (freshRes.ok) state.livestock = await freshRes.json();
    } catch (_) {}

    document.getElementById("livestockSellModal")?.close();
    resetLivestockFilters();
    renderLivestock();
    loadMyLivestockListings();
    updateKPISummaries();
    switchTab("livestock");
    showToast(editId ? `Updated "${result.title || result.breed}"!` : `Listed "${result.title || result.breed}" at ${formatKes(result.price_kes)}!`);
  } catch (err) {
    console.error("Save livestock error:", err);
    showToast(`Livestock save failed: ${err.message}`, true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove("opacity-60", "cursor-not-allowed");
    }
  }
}

async function loadMyLivestockListings() {
  const panel = document.getElementById("myLivestockPanel");
  const listEl = document.getElementById("myLivestockList");
  const countEl = document.getElementById("myLivestockCount");
  if (!panel || !listEl || !state.currentUser) return;
  if (state.currentUser.role !== "farmer" && state.currentUser.role !== "admin") {
    panel.classList.add("hidden");
    return;
  }
  try {
    const res = await authFetch(`${API_BASE}/api/users/${state.currentUser.id}/livestock`);
    if (!res.ok) return;
    const mine = (await res.json()).filter(l => l.status === "available");
    panel.classList.remove("hidden");
    if (countEl) countEl.textContent = `${mine.length} active lot${mine.length === 1 ? "" : "s"}`;
    if (mine.length === 0) {
      listEl.innerHTML = `<div class="col-span-full text-slate-500 py-3">You haven't listed any livestock yet. Click "List Livestock for Sale" above to post cattle, goats, sheep, or poultry.</div>`;
      return;
    }
    listEl.innerHTML = mine.map(l => {
      const unitLabel = getLivestockUnitText(l, true);
      return `
        <div class="p-3 rounded-lg bg-slate-950/70 border border-amber-900/40 flex flex-col justify-between gap-2">
          <div>
            <div class="flex items-center justify-between gap-2">
              <span class="font-bold text-white truncate">${escapeHtml(l.title || l.breed)}</span>
              <span class="text-[10px] px-1.5 py-0.5 rounded bg-amber-950 text-harvest-400 border border-amber-800 shrink-0">${escapeHtml(l.species)}</span>
            </div>
            <div class="text-[11px] text-slate-300 mt-1">${Number(l.quantity_head || 0).toLocaleString()} ${unitLabel} &bull; <strong class="text-harvest-400">${formatKes(l.price_kes)}</strong></div>
            <div class="text-[10px] text-slate-500">${escapeHtml(l.location_name || "")}</div>
          </div>
          <div class="flex justify-end gap-2 pt-2 border-t border-slate-800">
            <button type="button" onclick="openLivestockSellModal(${l.id})" class="px-2.5 py-1 rounded bg-emerald-900/70 hover:bg-emerald-800 text-emerald-200 border border-emerald-700/60 text-[10px] font-semibold transition">
              Edit
            </button>
            <button type="button" onclick="deleteMyLivestock(${l.id})" class="px-2.5 py-1 rounded bg-rose-950/70 hover:bg-rose-900 text-rose-300 border border-rose-800/60 text-[10px] font-semibold transition">
              Mark Sold
            </button>
          </div>
        </div>
      `;
    }).join("");
  } catch (e) {
    console.warn("Load my livestock error:", e);
  }
}

async function deleteMyLivestock(livestockId) {
  try {
    const res = await authFetch(`${API_BASE}/api/livestock/${livestockId}`, { method: "DELETE" });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || "Failed to remove livestock listing");
    }
    state.livestock = (state.livestock || []).filter(l => Number(l.id) !== Number(livestockId));
    renderLivestock();
    loadMyLivestockListings();
    updateKPISummaries();
    showToast("Livestock lot marked as sold and removed from active marketplace.");
  } catch (err) {
    showToast(err.message, true);
  }
}

function openChatWithLivestock(livestockId) {
  const item = (state.livestock || []).find(l => Number(l.id) === Number(livestockId));
  if (!item) return;
  const sellerId = item.user_id || item.chat_user_id || 1;
  openChatWithSeller(sellerId, item.seller_name || item.farm_name || "Livestock Seller", null, item.id);
}

function openLivestockOrderModal(livestockId) {
  if (!state.currentUser || !state.currentUser.token) {
    openAuthModal("login");
    return;
  }
  const item = (state.livestock || []).find(l => Number(l.id) === Number(livestockId));
  if (!item) return;

  if (state.currentUser.role !== "buyer") {
    showToast("Only Buyer accounts can place livestock orders. Sign in or register as a Buyer to order.", true);
    return;
  }
  if (Number(item.user_id) === Number(state.currentUser.id)) {
    showToast("You cannot order your own livestock listing.", true);
    return;
  }

  const maxHead = Number(item.quantity_head || 1);
  const priceKes = Number(item.price_kes || 0);
  const unitLabel = getLivestockUnitText(item, true);

  let distText = "GPS location pending";
  if (state.userLat != null && state.userLng != null) {
    const km = haversineKm(state.userLat, state.userLng, item.latitude, item.longitude);
    if (km !== null) distText = `${km} km away`;
  }

  state.pendingLivestockOrder = {
    livestockId: item.id,
    maxHead,
    priceKes,
    unitLabel
  };

  document.getElementById("lvOrderErrorAlert")?.classList.add("hidden");
  document.getElementById("lvOrderAnimal").textContent = `${item.title || item.breed} (${item.species})`;
  document.getElementById("lvOrderSeller").textContent = `${item.farm_name || "Farm"} (${item.seller_name || "Seller"})`;
  document.getElementById("lvOrderLocation").textContent = item.location_name || "--";
  document.getElementById("lvOrderDistance").textContent = distText;
  document.getElementById("lvOrderQtyLabel").textContent = `Quantity (${unitLabel}, max ${maxHead})`;

  const qtyInput = document.getElementById("lvOrderQty");
  qtyInput.value = 1;
  qtyInput.max = maxHead;

  document.getElementById("lvOrderUnitPrice").value = formatKes(priceKes);
  updateLivestockOrderTotal();

  document.getElementById("livestockOrderModal")?.showModal();
  refreshIcons();
}

function updateLivestockOrderTotal() {
  const po = state.pendingLivestockOrder;
  if (!po) return;
  const qty = parseInt(document.getElementById("lvOrderQty")?.value || "0", 10) || 0;
  const total = qty * po.priceKes;
  const totalEl = document.getElementById("lvOrderTotalKes");
  if (totalEl) totalEl.textContent = formatKes(total);
}

async function executeLivestockOrder() {
  const errBox = document.getElementById("lvOrderErrorAlert");
  const errMsg = document.getElementById("lvOrderErrorMessage");
  const showErr = (msg) => {
    if (errMsg) errMsg.textContent = msg;
    if (errBox) errBox.classList.remove("hidden");
  };
  if (errBox) errBox.classList.add("hidden");

  const po = state.pendingLivestockOrder;
  if (!po) {
    showErr("No livestock lot selected.");
    return;
  }

  const qty = parseInt(document.getElementById("lvOrderQty")?.value || "0", 10);
  if (!Number.isInteger(qty) || qty < 1) {
    showErr("Please enter a quantity of at least 1.");
    return;
  }
  if (qty > po.maxHead) {
    showErr(`Requested quantity (${qty}) exceeds available stock (${po.maxHead}).`);
    return;
  }

  const btn = document.getElementById("btnConfirmLivestockOrder");
  if (btn) {
    btn.disabled = true;
    btn.classList.add("opacity-60", "cursor-not-allowed");
  }

  try {
    const payload = { quantity_head: qty };
    if (state.userLat != null && state.userLng != null) {
      payload.buyer_latitude = state.userLat;
      payload.buyer_longitude = state.userLng;
    }

    const res = await authFetch(`${API_BASE}/api/livestock/${po.livestockId}/order`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `Server error: ${res.status}`);

    state.orders.unshift(data);
    try {
      const freshLv = await authFetch(`${API_BASE}/api/livestock`);
      if (freshLv.ok) state.livestock = await freshLv.json();
    } catch (_) {}

    renderLivestock();
    renderOrders();
    updateKPISummaries();
    pollNotificationCounts();

    document.getElementById("livestockOrderModal")?.close();
    showToast(`Livestock Order #AG-${data.id} confirmed (${formatKes(data.total_value)})!`);
    switchTab("orders");
  } catch (err) {
    console.error("Livestock order failed:", err);
    showErr(err.message);
    showToast(`Order failed: ${err.message}`, true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove("opacity-60", "cursor-not-allowed");
    }
  }
}
