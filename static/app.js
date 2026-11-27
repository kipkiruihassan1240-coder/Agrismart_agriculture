// Automatically detect backend API server host:
// - If loaded directly on port 5000 (Flask) or 8000, use relative paths ("").
// - If loaded via VS Code Live Server (port 5500, etc.) or file://, route to http://127.0.0.1:5000.
const API_BASE = (() => {
  if (window.location.protocol === "http:" || window.location.protocol === "https:") {
    if (window.location.port === "5000" || window.location.port === "8000") {
      return "";
    }
  }
  return "http://127.0.0.1:5000";
})();

let state = {
  commodities: [],
  listings: [],
  buyers: [],
  orders: [],
  activePricingCrop: "Wheat",
  activeTab: "hub",
  dbDescription: "Database Online",
  selectedMatchListingId: null,
  pendingContract: null,
  chartInstance: null,
  currentUser: null,
  userLat: null,
  userLng: null,
  userLocationName: "",
  lastPublishedListingId: null
};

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
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401 && state.currentUser) {
    logoutUser(true);
    showToast("Session expired. Please sign in with your username and password.", true);
  }
  return res;
}

// ── Phone Number Sanitization & Validation (no letters allowed) ───────────
function sanitizePhoneInput(input) {
  if (!input) return;
  const cleaned = input.value.replace(/[^\d+\-\s()]/g, "");
  if (input.value !== cleaned) {
    input.value = cleaned;
  }
}

function validatePhoneNumber(raw, required = false) {
  const s = String(raw || "").trim();
  if (!s) {
    return required ? "Phone number is required." : null;
  }
  if (/[A-Za-z]/.test(s)) {
    return "Phone number must not include letters.";
  }
  if (/[^\d\s+\-()]/.test(s)) {
    return "Phone number contains invalid characters. Use digits only (e.g. 0712345678 or +254712345678).";
  }
  const digits = s.replace(/\D/g, "");
  if (digits.length < 9 || digits.length > 15) {
    return "Phone number must have between 9 and 15 digits (no letters).";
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
  ["regLocationName", "flLocationName", "brLocationName"].forEach(id => {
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

// ── Haversine distance (km) between two lat/lng pairs ─────────────────────
function haversineKm(lat1, lon1, lat2, lon2) {
  if (!lat1 || !lon1 || !lat2 || !lon2) return null;
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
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
  const savedUser = localStorage.getItem("agri_current_user");
  if (savedUser) {
    state.currentUser = JSON.parse(savedUser);
  }
} catch (e) {
  state.currentUser = null;
}

// --- INITIALIZATION ---
document.addEventListener("DOMContentLoaded", () => {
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

  lucide.createIcons();
});

let isContinuousView = false;

function toggleHubModulesDetails() {
  const grid = document.getElementById("hubExpandedModulesGrid");
  const btn = document.getElementById("btnToggleHubModules");
  if (!grid) return;
  const nowHidden = grid.classList.toggle("hidden");
  if (btn) btn.textContent = nowHidden ? "Expand Details" : "Minimize Details";
  lucide.createIcons();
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
  lucide.createIcons();
  if (state.chartInstance) {
    setTimeout(() => state.chartInstance.resize(), 150);
  }
}

async function checkSystemStatus(notify = false) {
  try {
    const res = await fetch(`${API_BASE}/api/system/status`);
    if (res.ok) {
      const data = await res.json();
      state.dbDescription = data.database_description || "Database Connected";
      const statusPill = document.getElementById("dbStatusPill");
      if (statusPill) {
        statusPill.innerHTML = `
          <span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
          <span class="font-bold text-emerald-300">${escapeHtml(data.database_description)}</span>
        `;
      }
      const hubDbBadge = document.getElementById("hubDbBadge");
      if (hubDbBadge) {
        hubDbBadge.innerHTML = `<span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 text-emerald-400 font-semibold text-xs border border-emerald-500/30"><span class="w-2 h-2 rounded-full bg-emerald-400 animate-ping"></span> ${escapeHtml(data.database_description)}</span>`;
      }
      const driverEl = document.getElementById("hubDbDriverValue");
      const hostEl = document.getElementById("hubDbHostValue");
      if (driverEl) {
        driverEl.textContent = data.database_driver === "mysql" ? "MySQL (PyMySQL)" : "SQLite 3 (Local Fallback)";
      }
      if (hostEl) {
        hostEl.textContent = data.database_driver === "mysql" ? "localhost:3306 / agrismart_db" : "agri_marketplace.db";
      }
      if (notify) {
        showToast(`Database connection verified: ${data.database_description}`);
      }
    }
  } catch (e) {
    console.warn("DB check error:", e);
    if (notify) showToast("Could not verify database status", true);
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
        restrictedMsg.textContent = "Please sign in or register as a Farmer to publish produce listings and use the AI Fair-Price Advisor.";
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
  lucide.createIcons();
  if (tabId === "pricing" && state.chartInstance) {
    state.chartInstance.resize();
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
    if (phoneInput && user.phone) phoneInput.value = user.phone;
  }
  if (user.role === "buyer" || user.role === "admin") {
    const bnInput = document.getElementById("brBuyerName");
    const blocInput = document.getElementById("brLocationName");
    const bphoneInput = document.getElementById("brPhone");
    if (bnInput && (user.entity_name || user.full_name)) bnInput.value = user.entity_name || user.full_name;
    if (blocInput) blocInput.value = state.userLocationName || user.location_name || "";
    if (bphoneInput && user.phone) bphoneInput.value = user.phone;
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
    if (mainNav) { mainNav.classList.remove("hidden"); mainNav.classList.add("md:flex"); }
    if (mobNav) { mobNav.classList.remove("hidden"); mobNav.classList.add("flex"); }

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
      loadMyFarmerListings();
    } else {
      document.getElementById("myFarmerListingsPanel")?.classList.add("hidden");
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
    if (mainNav) { mainNav.classList.remove("md:flex"); mainNav.classList.add("hidden"); }
    if (mobNav) { mobNav.classList.remove("flex"); mobNav.classList.add("hidden"); }

    document.getElementById("myFarmerListingsPanel")?.classList.add("hidden");
    document.getElementById("myBuyerTendersPanel")?.classList.add("hidden");
  }

  lucide.createIcons();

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
  lucide.createIcons();
}

function openAuthModal(mode = 'login') {
  clearLoginError();
  clearRegisterError();
  applyLiveLocationToEmptyInputs();
  const modal = document.getElementById("authModal");
  if (modal) {
    switchAuthTab(mode);
    modal.showModal();
    lucide.createIcons();
  }
}

function switchAuthTab(mode) {
  clearLoginError();
  const loginBtn = document.getElementById("authTabLoginBtn");
  const regBtn = document.getElementById("authTabRegisterBtn");
  const loginPane = document.getElementById("authPaneLogin");
  const regPane = document.getElementById("authPaneRegister");
  const title = document.getElementById("authModalTitle");

  if (mode === 'login') {
    if (loginBtn) loginBtn.className = "py-1.5 rounded-lg bg-brand-600 text-white font-bold transition";
    if (regBtn) regBtn.className = "py-1.5 rounded-lg text-slate-400 hover:text-white transition";
    if (loginPane) loginPane.classList.remove("hidden");
    if (regPane) regPane.classList.add("hidden");
    if (title) title.textContent = "Sign In to AgriSmart";
  } else {
    if (regBtn) regBtn.className = "py-1.5 rounded-lg bg-brand-600 text-white font-bold transition";
    if (loginBtn) loginBtn.className = "py-1.5 rounded-lg text-slate-400 hover:text-white transition";
    if (loginPane) loginPane.classList.add("hidden");
    if (regPane) regPane.classList.remove("hidden");
    if (title) title.textContent = "Register AgriSmart Account";
  }
  lucide.createIcons();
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
  lucide.createIcons();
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
    state.currentUser = user;
    localStorage.setItem("agri_current_user", JSON.stringify(user));

    clearLoginError();
    document.getElementById("authModal")?.close();
    updateAuthUI();
    await loadInitialData();
    showToast(`Welcome back, ${user.full_name} (${user.role.toUpperCase()})!`);

    if (user.role === 'farmer') {
      switchTab('farmer');
    } else if (user.role === 'buyer') {
      switchTab('marketplace');
    } else {
      switchTab('hub');
    }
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
  lucide.createIcons();
}

async function handleAuthRegister(e) {
  if (e && e.preventDefault) e.preventDefault();
  clearRegisterError();
  const role = document.getElementById("regRole").value;
  const fullName = document.getElementById("regFullName").value.trim();
  const entityName = document.getElementById("regEntityName").value.trim();
  const locationName = document.getElementById("regLocationName").value.trim();
  const phone = document.getElementById("regPhone").value.trim();
  const username = document.getElementById("regUsername").value.trim();
  const password = document.getElementById("regPassword").value.trim();

  if (!username || !password || !fullName || !entityName || !locationName) {
    showRegisterError("Missing Fields", "Please fill in all required fields marked with *.");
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
        location_name: locationName,
        phone,
        username,
        password
      })
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || "Registration failed");
    }

    const user = await res.json();
    state.currentUser = user;
    localStorage.setItem("agri_current_user", JSON.stringify(user));

    document.getElementById("authModal")?.close();
    updateAuthUI();
    await loadInitialData();
    showToast(`Account created! Welcome, ${user.full_name}!`);

    if (user.role === 'farmer') {
      switchTab('farmer');
    } else {
      switchTab('marketplace');
    }
  } catch (err) {
    console.error("Registration error:", err);
    showRegisterError("Registration Failed", err.message);
    showToast(err.message, true);
  }
}

function logoutUser(silent = false) {
  state.currentUser = null;
  state.listings = [];
  state.buyers = [];
  state.orders = [];
  state.commodities = [];
  localStorage.removeItem("agri_current_user");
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
      <div style="font-weight:700;color:#34d399">AgriSmart Server Starting${dots}</div>
      <div style="font-size:11px;color:#6ee7b7;margin-top:2px">Attempt ${attempt}/${maxAttempts} — Flask + XAMPP MySQL loading, please wait</div>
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
  // Wait for server to be ready (handles the case where Flask is still starting up)
  const serverReady = await waitForServer(20);
  if (!serverReady) {
    showToast("Cannot reach AgriSmart server. Please double-click 'start_app.bat' to start it.", true);
    // Show a persistent error card on the hub tab
    const hub = document.getElementById("tab-hub");
    if (hub) {
      const errCard = document.createElement("div");
      errCard.style.cssText = "padding:20px;border-radius:12px;background:#1a0505;border:1px solid #ef4444;color:#fff;margin-bottom:16px;";
      errCard.innerHTML = `
        <div style="font-size:15px;font-weight:700;color:#f87171;margin-bottom:6px">⚠️ Flask Server Not Running</div>
        <div style="font-size:13px;color:#fca5a5;margin-bottom:10px">
          The backend server needs to be running. Please:
        </div>
        <ol style="font-size:12px;color:#fecaca;padding-left:18px;line-height:1.7;">
          <li>Open the folder: <strong>C:\Users\User\OneDrive\Desktop\My Projects\smart_agriculture</strong></li>
          <li>Double-click <strong>start_app.bat</strong> (or <strong>start_silent.vbs</strong> for no window)</li>
          <li>Wait a few seconds, then <strong><a href="javascript:location.reload()" style="color:#34d399;">reload this page</a></strong></li>
        </ol>
        <div style="margin-top:10px;">
          <button onclick="location.reload()" style="background:#10b981;color:#000;border:none;border-radius:8px;padding:8px 16px;font-weight:700;cursor:pointer;">
            🔄 Reload &amp; Retry
          </button>
        </div>
      `;
      hub.prepend(errCard);
    }
    return;
  }

  try {
    const [commoditiesRes, listingsRes, buyersRes, ordersRes] = await Promise.all([
      authFetch(`${API_BASE}/api/commodities`),
      authFetch(`${API_BASE}/api/listings`),
      authFetch(`${API_BASE}/api/buyers`),
      authFetch(`${API_BASE}/api/orders`)
    ]);

    if (!commoditiesRes.ok || !listingsRes.ok || !buyersRes.ok || !ordersRes.ok) {
      return;
    }

    state.commodities = await commoditiesRes.json();
    state.listings = await listingsRes.json();
    state.buyers = await buyersRes.json();
    state.orders = await ordersRes.json();

    populateCommodityDropdowns();
    updateKPISummaries();
    renderListings();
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

    lucide.createIcons();
    showToast(`AgriSmart loaded successfully — ${state.dbDescription}!`);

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
    grid.innerHTML = `
      <div class="col-span-full py-16 text-center text-slate-400">
        <i data-lucide="package-search" class="w-10 h-10 mx-auto text-slate-600 mb-2"></i>
        <p class="text-sm font-semibold text-slate-300">No produce matches your active filters.</p>
        <p class="text-xs text-slate-500 mt-1">Try clearing search terms or category filters.</p>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  grid.innerHTML = filtered.map(item => {
    const isPerishable = ["Fresh Tomato","Red Onion","Alphonso Mango"].includes(item.crop_name);
    const isJustPublished = state.lastPublishedListingId && Number(item.id) === Number(state.lastPublishedListingId);

    // Real distance badge
    let distBadge = "";
    if (state.userLat && state.userLng && item.latitude && item.longitude) {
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

  lucide.createIcons();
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
  if (state.userLat && state.userLng && item.latitude && item.longitude) {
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
  lucide.createIcons();
}

// --- TAB 2: SMART BUYER MATCHMAKER
// --- TAB 2: SMART BUYER MATCHMAKER ---
function renderMatchListingSelector() {
  const container = document.getElementById("matchListingSelector");
  if (!container) return;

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
    summaryLabel.textContent = "Autonomous AI scan of highest-confidence trading pairs across the entire marketplace.";
  }

  container.innerHTML = `
    <div class="p-8 text-center text-slate-400 space-y-2">
      <div class="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-emerald-500"></div>
      <p class="text-xs">Scanning market-wide logistics graph & price equilibrium...</p>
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
    lucide.createIcons();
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
              ${b.location_name} &bull; <strong class="text-emerald-300">${bd.distance_km} km away</strong>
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
            <div class="font-bold text-white text-xs">$${bd.estimated_freight_cost.toFixed(2)}</div>
            <div class="text-[10px] text-emerald-400">Score: ${bd.distance_score}/15</div>
          </div>
        </div>

        <!-- Explainable AI Insights -->
        <div class="p-3 rounded-lg bg-emerald-950/30 border border-emerald-900/40 text-xs space-y-1.5">
          <div class="text-[11px] font-bold text-emerald-300 flex items-center gap-1.5">
            <i data-lucide="check-check" class="w-3.5 h-3.5 text-harvest-400"></i>
            Matching Engine Breakdown:
          </div>
          <ul class="space-y-1 text-slate-300 text-[11px] pl-4 list-disc">
            ${bd.insights.map(i => `<li>${i}</li>`).join("")}
          </ul>
        </div>

        <!-- Execute Contract Action -->
        <div class="flex items-center justify-end gap-3 pt-2">
          <button onclick="openContractModalById(${listing.id}, ${b.id}, ${listing.quantity_kg}, ${listing.unit_price}, ${bd.distance_km})"
            class="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold text-xs flex items-center gap-1.5 shadow-md shadow-emerald-900/40 transition">
            <i data-lucide="handshake" class="w-4 h-4"></i>
            Initiate Trade Contract
          </button>
        </div>
      </div>
    `;
  }).join("");

  lucide.createIcons();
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
            <span class="text-xs text-slate-400">${bd.distance_km} km distance</span>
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
          <span class="text-[11px] text-slate-400 italic">${escapeHtml(bd.insights[0] || 'High mutual compatibility')}</span>
          <button onclick="openContractModalById(${l.id}, ${b.id}, ${Math.min(l.quantity_kg, b.target_quantity_kg)}, ${l.unit_price}, ${bd.distance_km})"
            class="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold text-xs flex items-center gap-1 transition">
            <i data-lucide="handshake" class="w-3.5 h-3.5"></i> Connect & Trade
          </button>
        </div>
      </div>
    `;
  }).join("");

  lucide.createIcons();
}

// --- TAB 3: PRICE INTELLIGENCE & CHART.JS ---
async function loadPricingData(cropName) {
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
  const flPhoneErr = validatePhoneNumber(phone, false);
  if (flPhoneErr) {
    showToast(flPhoneErr, true);
    document.getElementById("flPhone")?.focus();
    return;
  }
  // Upload photo if one was selected
  const photoUrl = await uploadPhotoFile("flPhoto");

  // Use actual GPS location if available, else random fallback
  const lat = state.userLat || (38.5 + (Math.random() * 4 - 2));
  const lng = state.userLng || (-95.0 + (Math.random() * 10 - 5));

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

async function deleteMyListing(listingId) {
  try {
    const res = await authFetch(`${API_BASE}/api/listings/${listingId}`, { method: "DELETE" });
    if (!res.ok) throw new Error("Failed to remove listing");
    state.listings = state.listings.filter(l => l.id !== listingId);
    renderListings();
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
  const brPhoneErr = validatePhoneNumber(brPhone, false);
  if (brPhoneErr) {
    showToast(brPhoneErr, true);
    document.getElementById("brPhone")?.focus();
    return;
  }
  const brPhotoUrl = await uploadPhotoFile("brPhoto");

  const bLat = state.userLat || (39.0 + (Math.random() * 4 - 2));
  const bLng = state.userLng || (-94.0 + (Math.random() * 10 - 5));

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
  if (!panel || !listEl || !state.currentUser) return;
  if (state.currentUser.role !== "buyer" && state.currentUser.role !== "admin") {
    panel.classList.add("hidden");
    return;
  }
  try {
    const res = await authFetch(`${API_BASE}/api/users/${state.currentUser.id}/buyers`);
    if (!res.ok) return;
    const mine = (await res.json()).filter(b => b.status === "open");
    panel.classList.remove("hidden");
    if (countEl) countEl.textContent = `${mine.length} open tender${mine.length === 1 ? "" : "s"}`;
    if (mine.length === 0) {
      listEl.innerHTML = `<div class="text-slate-500 py-3">You haven't posted any open procurement tenders yet.</div>`;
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
  } catch (e) {
    console.warn("Load my tenders error:", e);
  }
}

async function deleteMyTender(buyerId) {
  try {
    const res = await authFetch(`${API_BASE}/api/buyers/${buyerId}`, { method: "DELETE" });
    if (!res.ok) throw new Error("Failed to close tender");
    state.buyers = state.buyers.filter(b => b.id !== buyerId);
    updateKPISummaries();
    loadMyBuyerTenders();
    showToast("Procurement tender closed.");
  } catch (err) {
    showToast(err.message, true);
  }
}

// --- CONTRACT EXECUTION MODAL ---
function quickOrderFromListing(listingId) {
  const listing = state.listings.find(l => l.id === listingId);
  if (!listing) return;
  const loggedBuyerName = (state.currentUser && state.currentUser.role === "buyer")
    ? (state.currentUser.entity_name || state.currentUser.full_name)
    : null;
  const matchedBuyer = state.buyers.find(b => b.crop_name.toLowerCase() === listing.crop_name.toLowerCase()) || {
    id: 1,
    buyer_name: loggedBuyerName || "Continental Grain & Food Processing Corp",
    location_name: "Central Milling Terminal"
  };

  let distKm = 65.0;
  if (listing.latitude && listing.longitude && matchedBuyer.latitude && matchedBuyer.longitude) {
    const d = haversineKm(listing.latitude, listing.longitude, matchedBuyer.latitude, matchedBuyer.longitude);
    if (d !== null) distKm = d;
  }

  openContractModal(
    listing.id,
    matchedBuyer.id,
    listing.quantity_kg,
    listing.unit_price,
    listing.crop_name,
    listing.farmer_name,
    loggedBuyerName || matchedBuyer.buyer_name,
    distKm,
    loggedBuyerName
  );
}

function openContractModalById(listingId, buyerId, qty, price, distanceKm) {
  const listing = state.listings.find(l => l.id === listingId) || {};
  const buyer = state.buyers.find(b => b.id === buyerId) || {};
  openContractModal(
    listingId,
    buyerId,
    qty,
    price,
    listing.crop_name || "Commodity",
    listing.farmer_name || "Producer",
    buyer.buyer_name || "Enterprise Buyer",
    distanceKm || 50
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
  lucide.createIcons();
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

  let sumValue = 0;
  tbody.innerHTML = state.orders.map(o => {
    const val = Number(o.total_value || 0);
    sumValue += val;
    const st = statusStyles[o.status] || statusStyles.contract_confirmed;
    return `
      <tr class="hover:bg-slate-900/90 transition text-xs">
        <td class="px-4 py-3 font-mono font-bold text-emerald-400">#AG-${o.id}</td>
        <td class="px-4 py-3 font-semibold text-white">${escapeHtml(o.crop_name)}</td>
        <td class="px-4 py-3 text-slate-300">${escapeHtml(o.farmer_name)}</td>
        <td class="px-4 py-3 text-harvest-400 font-medium">${escapeHtml(o.buyer_name)}</td>
        <td class="px-4 py-3 text-right font-mono">${Number(o.agreed_quantity_kg || 0).toLocaleString()} kg</td>
        <td class="px-4 py-3 text-right font-mono">$${Number(o.agreed_price_per_kg || 0).toFixed(2)}</td>
        <td class="px-4 py-3 text-right font-mono font-bold text-emerald-400">$${val.toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
        <td class="px-4 py-3 text-slate-400">${Number(o.distance_km || 0)} km</td>
        <td class="px-4 py-3 text-center">
          <select onchange="updateOrderStatus(${o.id}, this.value)"
            class="px-2 py-0.5 rounded-full text-[10px] font-bold border bg-slate-950 focus:outline-none cursor-pointer ${st.cls}">
            <option value="contract_confirmed" ${o.status === 'contract_confirmed' ? 'selected' : ''}>Confirmed</option>
            <option value="in_transit" ${o.status === 'in_transit' ? 'selected' : ''}>In Transit</option>
            <option value="delivered" ${o.status === 'delivered' ? 'selected' : ''}>Delivered</option>
            <option value="cancelled" ${o.status === 'cancelled' ? 'selected' : ''}>Cancelled</option>
          </select>
        </td>
        <td class="px-4 py-3 text-center">
          <button onclick="openReviewModal(${o.id})" class="px-2 py-1 rounded-lg bg-harvest-500/10 hover:bg-harvest-500/20 text-harvest-400 border border-harvest-500/30 text-[10px] font-semibold inline-flex items-center gap-1 transition">
            <i data-lucide="star" class="w-3 h-3"></i>Review
          </button>
        </td>
      </tr>
    `;
  }).join("");

  if (totalValEl) {
    totalValEl.textContent = `$${sumValue.toLocaleString(undefined, { minimumFractionDigits: 2 })}`;
  }
  lucide.createIcons();
}

async function updateOrderStatus(orderId, newStatus) {
  try {
    const res = await authFetch(`${API_BASE}/api/orders/${orderId}/status`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: newStatus })
    });
    if (!res.ok) throw new Error("Failed to update order status");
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

function openChatWithSeller(sellerId, sellerName, listingId) {
  if (!state.currentUser) {
    showToast("Please log in to send messages", true);
    openAuthModal("login");
    return;
  }
  if (!sellerId) {
    showToast("Seller account unavailable for messaging", true);
    return;
  }
  if (sellerId === state.currentUser.id) {
    showToast("This is your own listing — cannot message yourself", true);
    return;
  }
  activeChatPartner = { id: sellerId, name: sellerName, listing_id: listingId };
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
  activeChatPartner = { id: partnerId, name: partnerName, listing_id: activeChatPartner?.listing_id || null };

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
        listing_id: activeChatPartner.listing_id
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
  lucide.createIcons();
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
    if (!res.ok) throw new Error("Review failed");
    showToast(`${rating}★ review submitted! Thank you.`);
    const modal = document.getElementById("reviewModal");
    if (modal) { modal.close(); modal.remove(); }
    loadMyReviews();
  } catch (e) {
    showToast("Failed to submit review", true);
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
    lucide.createIcons();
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
