// Automatically detect backend API server host.
// Works whether accessed from:
//   - This PC:              http://127.0.0.1:5000
//   - Classmate/Lecturer:   http://10.0.15.217:5000  (same WiFi)
//   - VS Code Live Server:  http://127.0.0.1:5500
const API_BASE = (() => {
  const proto = window.location.protocol;
  const host  = window.location.hostname;
  const port  = window.location.port;

  // Already served by Flask on port 5000 (any host) → use relative paths
  if ((proto === "http:" || proto === "https:") && (port === "5000" || port === "8000")) {
    return "";
  }

  // Accessed via Live Server or file:// on the same machine → use localhost Flask
  if (host === "127.0.0.1" || host === "localhost" || proto === "file:") {
    return "http://127.0.0.1:5000";
  }

  // Accessed from another device on the network → use the same host, port 5000
  return `http://${host}:5000`;
})();

let state = {
  commodities: [],
  listings: [],
  buyers: [],
  orders: [],
  activePricingCrop: "Wheat",
  selectedMatchListingId: null,
  pendingContract: null,
  chartInstance: null,
  currentUser: null
};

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
  loadInitialData();
  checkSystemStatus();

  // Check URL query param for default tab (defaults to 'hub')
  const urlParams = new URLSearchParams(window.location.search);
  const requestedTab = urlParams.get("tab") || "hub";
  switchTab(requestedTab);

  lucide.createIcons();
});

let isContinuousView = false;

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
    panes.forEach(pane => pane.classList.add("hidden"));
    const hub = document.getElementById("tab-hub");
    if (hub) hub.classList.remove("hidden");
    if (btn) {
      btn.innerHTML = `<i data-lucide="layers" class="w-4 h-4"></i><span>View All Modules on One Page</span>`;
    }
  }
  lucide.createIcons();
  if (state.chartInstance) {
    setTimeout(() => state.chartInstance.resize(), 150);
  }
}

async function checkSystemStatus() {
  try {
    const res = await fetch(`${API_BASE}/api/system/status`);
    if (res.ok) {
      const data = await res.json();
      const statusPill = document.getElementById("dbStatusPill");
      if (statusPill) {
        statusPill.innerHTML = `
          <span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
          <span class="font-bold text-emerald-300">${data.database_description}</span>
        `;
      }
      const hubDbBadge = document.getElementById("hubDbBadge");
      if (hubDbBadge) {
        hubDbBadge.innerHTML = `<span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 text-emerald-400 font-semibold text-xs border border-emerald-500/30"><span class="w-2 h-2 rounded-full bg-emerald-400 animate-ping"></span> ${data.database_description}</span>`;
      }
    }
  } catch (e) {
    console.warn("DB check error:", e);
  }

  // Also fetch and display WiFi share info
  try {
    const netRes = await fetch(`${API_BASE}/api/network-info`);
    if (netRes.ok) {
      const net = await netRes.json();
      if (net.network_ip && net.network_ip !== "127.0.0.1") {
        // Show WiFi banner inside hub tab if present
        let hubWifi = document.getElementById("hubWifiBanner");
        if (!hubWifi) {
          hubWifi = document.createElement("div");
          hubWifi.id = "hubWifiBanner";
          hubWifi.className = "p-4 rounded-xl bg-gradient-to-r from-blue-950/80 to-indigo-950/60 border border-blue-700/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3";
          hubWifi.innerHTML = `
            <div class="flex items-center gap-3">
              <div class="p-2 rounded-lg bg-blue-500/20 text-blue-400 shrink-0"><i data-lucide="wifi" class="w-5 h-5"></i></div>
              <div>
                <div class="text-sm font-bold text-white">Network Access Active — Share with Classmates &amp; Lecturers</div>
                <div class="text-xs text-slate-300 mt-0.5">Anyone on the same WiFi can open your app:</div>
              </div>
            </div>
            <div class="flex items-center gap-2">
              <code class="px-3 py-2 rounded-xl bg-slate-950 border border-blue-700/60 text-blue-300 font-mono text-sm font-bold select-all">${net.share_link}</code>
              <button onclick="navigator.clipboard.writeText('${net.share_link}').then(()=>this.textContent='Copied!')" class="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs transition">Copy</button>
            </div>
          `;
          // Insert it at the top of the hub tab
          const hubTab = document.getElementById("tab-hub");
          if (hubTab) hubTab.prepend(hubWifi);
          lucide.createIcons();
        }
      }
    }
  } catch (e) {
    // Network info optional — ignore silently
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
    const res = await fetch(`${API_BASE}/api/pricing/fair-price`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        crop_name: cropName,
        grade: grade,
        is_organic: isOrganic,
        quantity_kg: 5000
      })
    });
    if (res.ok) {
      const d = await res.json();
      resContainer.innerHTML = `
        <div class="grid grid-cols-3 gap-2 text-center mt-2">
          <div class="p-2 rounded-lg bg-slate-950/60 border border-slate-800">
            <div class="text-[10px] text-slate-400 uppercase font-bold">Floor Price</div>
            <div class="text-xs font-mono font-bold text-rose-400">$${d.recommended_floor_price?.toFixed(2) || '0.30'}/kg</div>
          </div>
          <div class="p-2 rounded-lg bg-emerald-950/40 border border-emerald-800/80">
            <div class="text-[10px] text-emerald-400 uppercase font-bold">Target Fair Price</div>
            <div class="text-sm font-mono font-bold text-emerald-300">$${d.recommended_fair_price?.toFixed(2) || '0.38'}/kg</div>
          </div>
          <div class="p-2 rounded-lg bg-slate-950/60 border border-slate-800">
            <div class="text-[10px] text-slate-400 uppercase font-bold">Ceiling Price</div>
            <div class="text-xs font-mono font-bold text-harvest-400">$${d.recommended_ceiling_price?.toFixed(2) || '0.45'}/kg</div>
          </div>
        </div>
      `;
    }
  } catch (err) {
    resContainer.innerHTML = '<span class="text-rose-400">Calculation error</span>';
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
  const user = state.currentUser;

  // Enforce role-based access control
  if (tabId === "farmer") {
    const restrictedBanner = document.getElementById("farmerAccessRestricted");
    const grantedContainer = document.getElementById("farmerAccessGranted");
    const restrictedMsg = document.getElementById("farmerRestrictedMsg");

    if (user && user.role === "buyer") {
      if (restrictedBanner) restrictedBanner.classList.remove("hidden");
      if (grantedContainer) grantedContainer.classList.add("hidden");
      if (restrictedMsg) {
        restrictedMsg.textContent = `Access Restricted: You are currently logged in as Commercial Enterprise Buyer (${user.full_name || user.username}). Only registered Farmers can list produce batches and access the Fair-Price Advisor.`;
      }
      showToast("Access Restricted: Only registered Farmers can list produce.", true);
    } else if (!user) {
      if (restrictedBanner) restrictedBanner.classList.remove("hidden");
      if (grantedContainer) grantedContainer.classList.add("hidden");
      if (restrictedMsg) {
        restrictedMsg.textContent = "Please sign in or register as a Farmer to publish produce listings and use the AI Fair-Price Advisor.";
      }
    } else {
      // Farmer access granted
      if (restrictedBanner) restrictedBanner.classList.add("hidden");
      if (grantedContainer) grantedContainer.classList.remove("hidden");
    }
  }

  if (tabId === "buyer") {
    const restrictedBanner = document.getElementById("buyerAccessRestricted");
    const grantedContainer = document.getElementById("buyerAccessGranted");
    const restrictedMsg = document.getElementById("buyerRestrictedMsg");

    if (user && user.role === "farmer") {
      if (restrictedBanner) restrictedBanner.classList.remove("hidden");
      if (grantedContainer) grantedContainer.classList.add("hidden");
      if (restrictedMsg) {
        restrictedMsg.textContent = `Access Restricted: You are currently logged in as Farmer (${user.full_name || user.username}). Only verified Commercial Enterprise Buyers can issue procurement purchase tenders.`;
      }
      showToast("Access Restricted: Only Commercial Buyers can post procurement tenders.", true);
    } else if (!user) {
      if (restrictedBanner) restrictedBanner.classList.remove("hidden");
      if (grantedContainer) grantedContainer.classList.add("hidden");
      if (restrictedMsg) {
        restrictedMsg.textContent = "Please sign in or register as a Commercial Enterprise Buyer to submit procurement tenders.";
      }
    } else {
      // Buyer access granted
      if (restrictedBanner) restrictedBanner.classList.add("hidden");
      if (grantedContainer) grantedContainer.classList.remove("hidden");
    }
  }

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

function updateAuthUI() {
  const loggedOut = document.getElementById("authLoggedOut");
  const loggedIn = document.getElementById("authLoggedIn");
  const user = state.currentUser;

  const navFarmer = document.getElementById("navTabFarmer");
  const navBuyer = document.getElementById("navTabBuyer");

  if (user) {
    if (loggedOut) loggedOut.classList.add("hidden");
    if (loggedIn) loggedIn.classList.remove("hidden");

    const nameEl = document.getElementById("userNameDisplay");
    const entityEl = document.getElementById("userEntityDisplay");
    const badgeEl = document.getElementById("userRoleBadge");
    const iconEl = document.getElementById("userRoleIconBadge");

    if (nameEl) nameEl.textContent = user.full_name || user.username;
    if (entityEl) entityEl.textContent = user.entity_name || user.location_name;

    const isFarmer = user.role === "farmer";
    if (badgeEl) {
      badgeEl.textContent = isFarmer ? "Farmer" : "Enterprise Buyer";
      badgeEl.className = `text-[9px] uppercase px-1.5 py-0.2 rounded font-bold border ${isFarmer ? 'bg-emerald-950 text-emerald-300 border-emerald-800' : 'bg-amber-950 text-amber-300 border-amber-800'}`;
    }
    if (iconEl) {
      iconEl.innerHTML = `<i data-lucide="${isFarmer ? 'tractor' : 'building-2'}" class="w-4 h-4 text-${isFarmer ? 'emerald' : 'harvest'}-400"></i>`;
    }

    // Role-based navigation tab visibility:
    // Farmer only sees Farmer tab; Buyer only sees Buyer tab.
    if (navFarmer) navFarmer.classList.toggle("hidden", !isFarmer);
    if (navBuyer) navBuyer.classList.toggle("hidden", isFarmer);

    // If currently on unauthorized tab, redirect to appropriate role portal
    const currentActiveTab = document.querySelector(".nav-tab.active")?.getAttribute("data-tab");
    if (isFarmer && currentActiveTab === "buyer") {
      switchTab("farmer");
    } else if (!isFarmer && currentActiveTab === "farmer") {
      switchTab("buyer");
    }

    // Role-specific auto-fill and permissions
    if (isFarmer) {
      const fnInput = document.getElementById("flFarmerName");
      const farmInput = document.getElementById("flFarmName");
      const locInput = document.getElementById("flLocationName");
      if (fnInput && user.full_name) fnInput.value = user.full_name;
      if (farmInput && user.entity_name) farmInput.value = user.entity_name;
      if (locInput && user.location_name) locInput.value = user.location_name;

      const farmerBanner = document.getElementById("farmerAccessRestricted");
      const farmerGranted = document.getElementById("farmerAccessGranted");
      if (farmerBanner) farmerBanner.classList.add("hidden");
      if (farmerGranted) farmerGranted.classList.remove("hidden");
    } else {
      const bnInput = document.getElementById("brBuyerName");
      const blocInput = document.getElementById("brLocationName");
      if (bnInput && user.entity_name) bnInput.value = user.entity_name || user.full_name;
      if (blocInput && user.location_name) blocInput.value = user.location_name;

      const buyerBanner = document.getElementById("buyerAccessRestricted");
      const buyerGranted = document.getElementById("buyerAccessGranted");
      if (buyerBanner) buyerBanner.classList.add("hidden");
      if (buyerGranted) buyerGranted.classList.remove("hidden");
    }
  } else {
    if (loggedOut) loggedOut.classList.remove("hidden");
    if (loggedIn) loggedIn.classList.add("hidden");

    // When logged out, both tabs can be visible in nav so guests can explore or trigger login
    if (navFarmer) navFarmer.classList.remove("hidden");
    if (navBuyer) navBuyer.classList.remove("hidden");
  }

  lucide.createIcons();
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
    showToast(`Welcome back, ${user.full_name} (${user.role.toUpperCase()})!`);

    if (user.role === 'farmer') {
      switchTab('farmer');
    } else {
      switchTab('buyer');
    }
  } catch (err) {
    console.error("Login failed:", err);
    showLoginError("Network Error", err.message || "Failed to contact AgriSmart server.", "loginPassword");
    showToast(err.message, true);
  }
}

async function loginAsDemo(role) {
  clearLoginError();
  const credentials = {
    farmer: { username: "farmer", password: "farmer123" },
    buyer: { username: "buyer", password: "buyer123" }
  };

  const cred = credentials[role];
  if (!cred) return;

  try {
    const res = await fetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cred)
    });

    if (!res.ok) throw new Error("Demo login failed");
    const user = await res.json();
    state.currentUser = user;
    localStorage.setItem("agri_current_user", JSON.stringify(user));

    const modal = document.getElementById("authModal");
    if (modal) modal.close();
    const dropdown = document.getElementById("userDropdownMenu");
    if (dropdown) dropdown.classList.add("hidden");

    updateAuthUI();
    showToast(`Logged in as Demo ${user.role === 'farmer' ? 'Farmer (Samuel Bennett)' : 'Enterprise Buyer (Apex Milling)'}!`);

    if (user.role === 'farmer') {
      switchTab('farmer');
    } else {
      switchTab('buyer');
    }
  } catch (err) {
    console.error("Demo login error:", err);
    showToast("Failed to login as demo user", true);
  }
}

async function handleAuthRegister(e) {
  if (e && e.preventDefault) e.preventDefault();
  const role = document.getElementById("regRole").value;
  const fullName = document.getElementById("regFullName").value.trim();
  const entityName = document.getElementById("regEntityName").value.trim();
  const locationName = document.getElementById("regLocationName").value.trim();
  const phone = document.getElementById("regPhone").value.trim();
  const username = document.getElementById("regUsername").value.trim();
  const password = document.getElementById("regPassword").value.trim();

  if (!username || !password || !fullName || !entityName || !locationName) {
    showToast("Please fill in all required fields.", true);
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
    showToast(`Account created! Welcome, ${user.full_name}!`);

    if (user.role === 'farmer') {
      switchTab('farmer');
    } else {
      switchTab('buyer');
    }
  } catch (err) {
    console.error("Registration error:", err);
    showToast(err.message, true);
  }
}

function logoutUser() {
  state.currentUser = null;
  localStorage.removeItem("agri_current_user");
  const dropdown = document.getElementById("userDropdownMenu");
  if (dropdown) dropdown.classList.add("hidden");
  updateAuthUI();
  showToast("You have been signed out.");
  switchTab("marketplace");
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
          <li>Open the folder: <strong>C:\Users\User\Desktop\AgriSmart</strong></li>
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
      fetch(`${API_BASE}/api/commodities`),
      fetch(`${API_BASE}/api/listings`),
      fetch(`${API_BASE}/api/buyers`),
      fetch(`${API_BASE}/api/orders`)
    ]);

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
    showToast("AgriSmart loaded successfully — Connected to XAMPP MySQL!");
  } catch (err) {
    console.error("Failed to load initial marketplace data:", err);
    showToast("Data load error. Please reload the page.", true);
  }
}

function populateCommodityDropdowns() {
  const selects = [
    document.getElementById("pricingCropSelect"),
    document.getElementById("flCropName"),
    document.getElementById("brCropName")
  ];

  selects.forEach(select => {
    if (!select) return;
    select.innerHTML = "";
    state.commodities.forEach(c => {
      const opt = document.createElement("option");
      opt.value = c.crop_name;
      opt.textContent = `${c.crop_name} (${c.category})`;
      select.appendChild(opt);
    });
  });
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
  const catFilter = document.getElementById("filterCategory")?.value || "";
  const organicOnly = document.getElementById("filterOrganic")?.checked || false;
  const sortBy = document.getElementById("sortListings")?.value || "newest";

  let filtered = state.listings.filter(item => {
    if (catFilter && item.category !== catFilter) return false;
    if (organicOnly && !item.is_organic) return false;
    if (searchQuery) {
      const haystack = `${item.crop_name} ${item.variety} ${item.farmer_name} ${item.farm_name} ${item.location_name}`.toLowerCase();
      if (!haystack.includes(searchQuery)) return false;
    }
    return true;
  });

  // Sorting
  if (sortBy === "price_low") {
    filtered.sort((a, b) => a.unit_price - b.unit_price);
  } else if (sortBy === "price_high") {
    filtered.sort((a, b) => b.unit_price - a.unit_price);
  } else if (sortBy === "volume_high") {
    filtered.sort((a, b) => b.quantity_kg - a.quantity_kg);
  } else {
    filtered.sort((a, b) => b.id - a.id);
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
    const isPerishable = ["Fresh Tomato", "Red Onion", "Alphonso Mango"].includes(item.crop_name);
    return `
      <div class="produce-card p-5 rounded-xl bg-slate-900/80 border border-emerald-900/40 flex flex-col justify-between">
        <div class="space-y-3">
          <!-- Top Row: Category + Quality Pills -->
          <div class="flex items-center justify-between text-xs">
            <span class="px-2 py-0.5 rounded-md bg-slate-950 text-slate-400 border border-emerald-950 font-medium">
              ${item.category}
            </span>
            <div class="flex items-center gap-1.5">
              ${item.is_organic ? `
                <span class="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 font-bold flex items-center gap-1">
                  <i data-lucide="leaf" class="w-3 h-3"></i> Organic
                </span>
              ` : ''}
              <span class="px-2 py-0.5 rounded-md bg-emerald-950 text-emerald-300 border border-emerald-800/60 font-semibold">
                ${item.grade}
              </span>
            </div>
          </div>

          <!-- Title & Variety -->
          <div>
            <h3 class="text-base font-bold text-white tracking-tight">${item.crop_name}</h3>
            <p class="text-xs text-emerald-400 font-medium">${item.variety}</p>
          </div>

          <!-- Farm & Location -->
          <div class="space-y-1 text-xs text-slate-400 border-t border-emerald-950 pt-2.5">
            <div class="flex items-center gap-1.5 text-slate-300 font-medium">
              <i data-lucide="map-pin" class="w-3.5 h-3.5 text-slate-500"></i>
              ${item.location_name}
            </div>
            <div class="flex items-center gap-1.5 text-slate-400 text-[11px]">
              <i data-lucide="user" class="w-3.5 h-3.5 text-slate-500"></i>
              ${item.farm_name} (${item.farmer_name})
            </div>
          </div>

          <!-- Pricing & Quantity Stats Box -->
          <div class="grid grid-cols-2 gap-2 p-2.5 rounded-lg bg-slate-950/70 border border-emerald-900/30 text-xs">
            <div>
              <span class="text-[10px] text-slate-500 uppercase font-semibold">Available Batch</span>
              <div class="font-bold text-white text-sm">${(item.quantity_kg).toLocaleString()} kg</div>
              <span class="text-[10px] text-slate-400">(${ (item.quantity_kg / 1000).toFixed(1) } tons)</span>
            </div>
            <div class="text-right">
              <span class="text-[10px] text-slate-500 uppercase font-semibold">Asking Rate</span>
              <div class="font-bold text-emerald-400 text-sm">$${item.unit_price.toFixed(2)} / kg</div>
              <span class="text-[10px] text-slate-400">$${(item.unit_price * 1000).toFixed(0)} / ton</span>
            </div>
          </div>

          <!-- Freshness / Shelf Life Indicator -->
          <div class="flex items-center justify-between text-[11px] text-slate-400">
            <span class="flex items-center gap-1">
              <i data-lucide="calendar" class="w-3 h-3 text-slate-500"></i>
              Harvest: ${item.harvest_date}
            </span>
            <span class="font-medium ${isPerishable ? 'text-amber-400' : 'text-slate-400'}">
              ${item.shelf_life_days}d shelf life
            </span>
          </div>

          ${item.description ? `
            <p class="text-xs text-slate-400 line-clamp-2 leading-relaxed italic bg-slate-950/40 p-2 rounded">
              "${item.description}"
            </p>
          ` : ''}
        </div>

        <!-- Action Buttons -->
        <div class="grid grid-cols-2 gap-2 mt-4 pt-3 border-t border-emerald-950">
          <button onclick="triggerMatchForListing(${item.id})" class="px-2.5 py-1.5 rounded-lg bg-emerald-950 hover:bg-emerald-900 text-emerald-300 border border-emerald-700/60 text-xs font-semibold flex items-center justify-center gap-1.5 transition">
            <i data-lucide="zap" class="w-3.5 h-3.5 text-harvest-400"></i>
            Find Buyers
          </button>
          <button onclick="quickOrderFromListing(${item.id})" class="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-slate-950 text-xs font-bold flex items-center justify-center gap-1 shadow-sm transition">
            <i data-lucide="shopping-cart" class="w-3.5 h-3.5"></i>
            Direct Order
          </button>
        </div>
      </div>
    `;
  }).join("");

  lucide.createIcons();
}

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
    const res = await fetch(`${API_BASE}/api/listings/${listingId}/matches`);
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
    const res = await fetch(`${API_BASE}/api/matchmaker/top-matches`);
    const topMatches = await res.json();
    renderMarketwideMatches(topMatches);
  } catch (err) {
    console.error("Failed top matches:", err);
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
          <button onclick="openContractModal(${listing.id}, ${b.id}, ${listing.quantity_kg}, ${listing.unit_price}, '${listing.crop_name}', '${listing.farmer_name}', '${b.buyer_name}', ${bd.distance_km})"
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
          <span class="text-[11px] text-slate-400 italic">${bd.insights[0] || 'High mutual compatibility'}</span>
          <button onclick="openContractModal(${l.id}, ${b.id}, ${Math.min(l.quantity_kg, b.target_quantity_kg)}, ${l.unit_price}, '${l.crop_name}', '${l.farmer_name}', '${b.buyer_name}', ${bd.distance_km})"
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
    const res = await fetch(`${API_BASE}/api/pricing/${encodeURIComponent(cropName)}`);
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

    if (statusEl) statusEl.textContent = `${cropName}: 90-Day Mandi Spot + 30-Day Forward Forecast`;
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

// --- TAB 4: FARMER FAIR PRICE ADVISORY ---
let fairPriceTimer = null;
function triggerFairPriceRecalculation() {
  clearTimeout(fairPriceTimer);
  fairPriceTimer = setTimeout(async () => {
    const crop = document.getElementById("flCropName")?.value || "Wheat";
    const grade = document.getElementById("flGrade")?.value || "Grade A";
    const organic = document.getElementById("flOrganic")?.checked || false;
    const qty = parseFloat(document.getElementById("flQuantity")?.value) || 10000;

    try {
      const res = await fetch(`${API_BASE}/api/pricing/fair-price`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          crop_name: crop,
          grade: grade,
          is_organic: organic,
          quantity_kg: qty
        })
      });

      const rec = await res.json();
      document.getElementById("recFloorPrice").textContent = `$${rec.recommended_min_price.toFixed(2)}`;
      document.getElementById("recTargetPrice").textContent = `$${rec.recommended_target_price.toFixed(2)}`;
      document.getElementById("recCeilingPrice").textContent = `$${rec.recommended_max_price.toFixed(2)}`;
      document.getElementById("recMandiBenchmark").textContent = `$${rec.benchmark_mandi_price.toFixed(2)} / kg`;
      document.getElementById("recGradeAdjustment").textContent = `${rec.grade_modifier_pct >= 0 ? '+' : ''}${rec.grade_modifier_pct}%`;
      document.getElementById("recOrganicPremium").textContent = `+${rec.organic_premium_pct}%`;
      document.getElementById("recExplanationText").textContent = rec.advice_summary;

      // Auto-populate price input if user hasn't explicitly entered one
      const priceInput = document.getElementById("flUnitPrice");
      if (priceInput && (!priceInput.value || parseFloat(priceInput.value) <= 0)) {
        priceInput.value = rec.recommended_target_price.toFixed(2);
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

  const farmerName = document.getElementById("flFarmerName")?.value.trim() || "Independent Producer";
  const farmName = document.getElementById("flFarmName")?.value.trim() || "Valley Farm Collective";
  const cropName = document.getElementById("flCropName")?.value || "Wheat";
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

  const listingData = {
    farmer_name: farmerName,
    farm_name: farmName,
    crop_name: cropName,
    variety: variety,
    grade: grade,
    quantity_kg: quantityKg,
    unit_price: unitPrice,
    harvest_date: harvestDate,
    shelf_life_days: shelfLife,
    is_organic: isOrganic,
    location_name: locationName,
    latitude: 38.5 + (Math.random() * 4 - 2),
    longitude: -95.0 + (Math.random() * 10 - 5),
    description: description
  };

  try {
    const res = await fetch(`${API_BASE}/api/listings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(listingData)
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `Server error: ${res.status}`);
    }
    const created = await res.json();

    state.listings.unshift(created);
    renderListings();
    renderMatchListingSelector();
    updateKPISummaries();

    showToast(`Listing for ${created.crop_name} published successfully!`);
    const form = document.getElementById("createListingForm");
    if (form) form.reset();

    // Reset date and target price
    if (document.getElementById("flHarvestDate")) {
      document.getElementById("flHarvestDate").value = new Date().toISOString().split("T")[0];
    }
    triggerFairPriceRecalculation();

    // Trigger match for new listing
    triggerMatchForListing(created.id);
  } catch (err) {
    console.error("Failed to post listing:", err);
    showToast(`Error creating listing: ${err.message}`, true);
  }
}


// --- TAB 5: BUYER REQUIREMENTS ---
async function handleCreateBuyer(e) {
  e.preventDefault();
  const buyerData = {
    buyer_name: document.getElementById("brBuyerName").value.trim(),
    company_type: document.getElementById("brCompanyType").value,
    crop_name: document.getElementById("brCropName").value,
    min_grade: document.getElementById("brMinGrade").value,
    target_quantity_kg: parseFloat(document.getElementById("brQuantity").value),
    max_budget_per_kg: parseFloat(document.getElementById("brMaxBudget").value),
    location_name: document.getElementById("brLocationName").value.trim(),
    latitude: 39.0 + (Math.random() * 4 - 2),
    longitude: -94.0 + (Math.random() * 10 - 5),
    max_distance_km: parseFloat(document.getElementById("brMaxDistance").value) || 250,
    need_by_date: document.getElementById("brNeedByDate").value,
    is_organic_required: document.getElementById("brOrganicReq").checked
  };

  try {
    const res = await fetch(`${API_BASE}/api/buyers`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buyerData)
    });

    if (!res.ok) throw new Error("Failed to post tender");
    const created = await res.json();

    state.buyers.unshift(created);
    updateKPISummaries();

    showToast(`Procurement tender for ${created.crop_name} posted!`);
    document.getElementById("createBuyerForm").reset();

    // Switch to matchmaker to view matching farmer batches
    switchTab("matchmaker");
    loadTopMarketplaceMatches();
  } catch (err) {
    console.error("Failed posting buyer tender:", err);
    showToast("Error posting tender requirement", true);
  }
}

// --- CONTRACT EXECUTION MODAL ---
function quickOrderFromListing(listingId) {
  const listing = state.listings.find(l => l.id === listingId);
  if (!listing) return;
  // Match with first buyer of same crop or default enterprise
  const matchedBuyer = state.buyers.find(b => b.crop_name.toLowerCase() === listing.crop_name.toLowerCase()) || {
    id: 1,
    buyer_name: "Continental Grain & Food Processing Corp",
    location_name: "Central Milling Terminal"
  };

  openContractModal(
    listing.id,
    matchedBuyer.id,
    listing.quantity_kg,
    listing.unit_price,
    listing.crop_name,
    listing.farmer_name,
    matchedBuyer.buyer_name,
    65.0
  );
}

function openContractModal(listingId, buyerId, qty, price, crop, farmer, buyer, distanceKm) {
  state.pendingContract = { listingId, buyerId, price };

  document.getElementById("modalCrop").textContent = crop;
  document.getElementById("modalFarmer").textContent = farmer;
  document.getElementById("modalBuyer").textContent = buyer;
  document.getElementById("modalDistance").textContent = `${distanceKm.toFixed(1)} km`;

  const qtyInput = document.getElementById("modalQuantity");
  qtyInput.value = qty;
  qtyInput.max = qty;

  document.getElementById("modalPrice").value = price.toFixed(2);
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
  if (!state.pendingContract) {
    showToast("No active contract selected.", true);
    return;
  }

  let qty = parseFloat(document.getElementById("modalQuantity")?.value);
  if (isNaN(qty) || qty <= 0) {
    qty = 1000;
  }

  const price = state.pendingContract.price || parseFloat(document.getElementById("modalPrice")?.value) || 0.35;
  const modal = document.getElementById("contractModal");

  const requestPayload = {
    listing_id: parseInt(state.pendingContract.listingId),
    buyer_id: state.pendingContract.buyerId ? parseInt(state.pendingContract.buyerId) : null,
    agreed_quantity_kg: qty,
    agreed_price_per_kg: price
  };

  try {
    const res = await fetch(`${API_BASE}/api/orders/confirm`, {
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
    renderOrders();
    updateKPISummaries();

    if (modal) modal.close();
    showToast(`Contract #AG-${order.id} confirmed and bound successfully!`);
    switchTab("orders");
  } catch (err) {
    console.error("Order confirmation failed:", err);
    showToast(`Contract confirmation failed: ${err.message}`, true);
  }
}


function renderOrders() {
  const tbody = document.getElementById("ordersTableBody");
  const totalValEl = document.getElementById("totalContractValue");
  if (!tbody) return;

  let sumValue = 0;
  tbody.innerHTML = state.orders.map(o => {
    sumValue += o.total_value;
    return `
      <tr class="hover:bg-slate-900/90 transition text-xs">
        <td class="px-4 py-3 font-mono font-bold text-emerald-400">#AG-${o.id}</td>
        <td class="px-4 py-3 font-semibold text-white">${o.crop_name}</td>
        <td class="px-4 py-3 text-slate-300">${o.farmer_name}</td>
        <td class="px-4 py-3 text-harvest-400 font-medium">${o.buyer_name}</td>
        <td class="px-4 py-3 text-right font-mono">${(o.agreed_quantity_kg).toLocaleString()} kg</td>
        <td class="px-4 py-3 text-right font-mono">$${o.agreed_price_per_kg.toFixed(2)}</td>
        <td class="px-4 py-3 text-right font-mono font-bold text-emerald-400">$${o.total_value.toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
        <td class="px-4 py-3 text-slate-400">${o.distance_km} km</td>
        <td class="px-4 py-3 text-center">
          <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
            Confirmed & Secured
          </span>
        </td>
      </tr>
    `;
  }).join("");

  if (totalValEl) {
    totalValEl.textContent = `$${sumValue.toLocaleString(undefined, { minimumFractionDigits: 2 })}`;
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
