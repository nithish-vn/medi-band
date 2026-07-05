// --- MediApp Core SPA & Simulation Controller ---

// Global State
let currentUser = null;
let currentVitals = { heartRate: 72, spo2: 98, bpSystolic: 118, bpDiastolic: 76, temp: 98.6, respRate: 16 };
let baselineVitals = { heartRate: 72, spo2: 98, bpSystolic: 118, bpDiastolic: 76, temp: 98.6, respRate: 16 };
let currentLocation = { lat: 37.7749, lng: -122.4194 };
let safeZone = { lat: 37.7749, lng: -122.4194, radius: 500, enabled: true };
let pendingOTP = null;
let currentAlerts = [];
let voiceRemindersCheck = {}; // Track spoken medication alerts to prevent spamming
let medicationsCache = []; // Local cache of medications list to prevent 1-sec API poll lag

// Inner App Map State
let appMap = null;
let appMapMarker = null;
let appMarkers = [];
let appRoutePolyline = null;
let mockFacilities = [];

// Audio Synth & Voice Settings
let audioCtx = null;
let alarmOscillator = null;
let sirenInterval = null;
let countdownTimer = null;
let countdownVal = 3;

// Map & Graph Instances
let map = null;
let mapMarker = null;
let mapSafeZoneCircle = null;
let vitalsChart = null;
let qrCodeInstance = null;

// API Base Url (fallback to localhost:3000 if not served directly from it)
const API_BASE = (window.location.protocol === 'file:' || window.location.port !== '3000') 
  ? 'http://localhost:3000' 
  : '';

// DOM Elements
const sysClock = document.getElementById('sys-clock');
const phoneTime = document.getElementById('phone-time');
const terminalLogs = document.getElementById('terminal-logs');

// Init application on load
window.addEventListener('DOMContentLoaded', () => {
  initClock();
  initSimulatorControls();
  initNavigation();
  initAuthFlow();
  initAudioEvents();
  initAISymptomChecker();
  
  // Try to load initial profile if exists (even before login for dashboard seeding)
  fetchProfile();
  fetchHealthData();
  fetchMedications();
  
  // Query actual location of device immediately on load
  requestActualGPSLocation();
  
  // Setup geolocation map in Caregiver view
  initMap();

  // Start live physiological fluctuations
  startPhysiologicalFluctuations();
  
  // Terminal log
  logTerminal("MediApp Virtual Workspace initialized.", "success");
  logTerminal("Use the Left Panel sliders to mock wristband vital sensors.", "info");
});

// --- UTILITY: CLOCK ---
function initClock() {
  function updateClocks() {
    const now = new Date();
    const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const phoneTimeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    
    if (sysClock) sysClock.innerText = timeStr;
    if (phoneTime) phoneTime.innerText = phoneTimeStr;
    
    // Check medication reminders schedule every second
    checkMedicationSchedules(now);
  }
  setInterval(updateClocks, 1000);
  updateClocks();
}

// --- UTILITY: TERMINAL LOGGER ---
function logTerminal(text, type = 'normal') {
  if (!terminalLogs) return;
  const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const item = document.createElement('div');
  item.className = `log-item ${type}`;
  item.innerText = `[${time}] ${text}`;
  
  terminalLogs.appendChild(item);
  terminalLogs.scrollTop = terminalLogs.scrollHeight;
}

// --- API HELPER FUNCTIONS ---
async function apiRequest(endpoint, method = 'GET', body = null) {
  try {
    const options = {
      method,
      headers: { 'Content-Type': 'application/json' }
    };
    if (body) options.body = JSON.stringify(body);
    
    const res = await fetch(`${API_BASE}${endpoint}`, options);
    if (!res.ok) {
      const errData = await res.json();
      throw new Error(errData.error || `HTTP error! Status: ${res.status}`);
    }
    return await res.json();
  } catch (err) {
    console.error(`API Error (${endpoint}):`, err);
    logTerminal(`API Error: ${err.message}`, "alert");
    return null;
  }
}

// --- INITIALIZE GEO MAP (LEAFLET) ---
function initMap() {
  const mapLoader = document.getElementById('map-loader');
  try {
    // San Francisco coords default
    map = L.map('caregiver-map', {
      zoomControl: true,
      scrollWheelZoom: false
    }).setView([currentLocation.lat, currentLocation.lng], 15);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© OpenStreetMap contributors'
    }).addTo(map);

    // Add Patient Marker
    mapMarker = L.marker([currentLocation.lat, currentLocation.lng], {
      draggable: true
    }).addTo(map);
    
    mapMarker.bindPopup("<b>Patient Current Location</b><br>Draggable").openPopup();

    // Add Safe Zone Circle
    mapSafeZoneCircle = L.circle([safeZone.lat, safeZone.lng], {
      color: '#10b981',
      fillColor: '#10b981',
      fillOpacity: 0.1,
      radius: safeZone.radius
    }).addTo(map);

    // Sync position on marker drag
    mapMarker.on('dragend', function (e) {
      const position = mapMarker.getLatLng();
      updateSimulatedLocation(position.lat, position.lng);
    });

    if (mapLoader) mapLoader.style.display = 'none';
  } catch (e) {
    console.error("Map initialization failed", e);
    if (mapLoader) mapLoader.innerHTML = `<span style="color:var(--alert)"><i class="fa-solid fa-triangle-exclamation"></i> Map Loading Blocked (Offline)</span>`;
  }
}

// Update maps and locations
async function updateSimulatedLocation(lat, lng) {
  currentLocation.lat = parseFloat(lat).toFixed(4);
  currentLocation.lng = parseFloat(lng).toFixed(4);
  
  // Update sliders to match
  document.getElementById('slider-lat').value = currentLocation.lat;
  document.getElementById('val-lat').innerText = currentLocation.lat;
  document.getElementById('slider-lng').value = currentLocation.lng;
  document.getElementById('val-lng').innerText = currentLocation.lng;

  // Update map marker visually and pan map to follow patient
  if (mapMarker && map) {
    mapMarker.setLatLng([lat, lng]);
    map.panTo([lat, lng]);
  }

  // Calculate safe zone boundary checks
  const distance = getDistanceInMeters(lat, lng, safeZone.lat, safeZone.lng);
  
  // Sync to database API
  const locRes = await apiRequest('/api/location', 'POST', { lat, lng });
  
  if (locRes && safeZone.enabled) {
    if (distance > safeZone.radius) {
      logTerminal(`[SAFE ZONE BREACH] Patient is ${Math.round(distance)}m outside safe radius!`, "alert");
      document.getElementById('caregiver-panel').classList.add('sos-alert-active');
      triggerVibrationAlert();
    } else {
      document.getElementById('caregiver-panel').classList.remove('sos-alert-active');
    }
  }

  // If SOS mode is active, display coords
  const sosCoordsDisp = document.getElementById('app-sos-coords');
  if (sosCoordsDisp) {
    sosCoordsDisp.innerText = `Lat: ${currentLocation.lat}, Lng: ${currentLocation.lng}`;
  }
}

// Distance solver
function getDistanceInMeters(lat1, lon1, lat2, lon2) {
  const R = 6371e3; // meters
  const phi1 = lat1 * Math.PI / 180;
  const phi2 = lat2 * Math.PI / 180;
  const deltaPhi = (lat2 - lat1) * Math.PI / 180;
  const deltaLambda = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
            Math.cos(phi1) * Math.cos(phi2) *
            Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
  return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

// --- INITIALIZE SIMULATION SLIDERS (LEFT PANEL) ---
function initSimulatorControls() {
  const sliderHr = document.getElementById('slider-hr');
  const sliderSpo2 = document.getElementById('slider-spo2');
  const sliderBp = document.getElementById('slider-bpsystolic');
  const sliderTemp = document.getElementById('slider-temp');
  const sliderResprate = document.getElementById('slider-resprate');
  const sliderLat = document.getElementById('slider-lat');
  const sliderLng = document.getElementById('slider-lng');
  
  // Set initial slider values to healthy default state
  if (sliderHr) sliderHr.value = 72;
  if (sliderSpo2) sliderSpo2.value = 98;
  if (sliderBp) sliderBp.value = 118;
  if (sliderTemp) sliderTemp.value = 98.6;
  if (sliderResprate) sliderResprate.value = 16;

  // Sliders Change Events
  sliderHr.addEventListener('input', (e) => {
    baselineVitals.heartRate = parseInt(e.target.value);
    currentVitals.heartRate = baselineVitals.heartRate;
    document.getElementById('val-hr').innerText = currentVitals.heartRate;
    unlockAudioContext();
    syncVitals();
  });
  sliderSpo2.addEventListener('input', (e) => {
    baselineVitals.spo2 = parseInt(e.target.value);
    currentVitals.spo2 = baselineVitals.spo2;
    document.getElementById('val-spo2').innerText = currentVitals.spo2;
    unlockAudioContext();
    syncVitals();
  });
  sliderBp.addEventListener('input', (e) => {
    baselineVitals.bpSystolic = parseInt(e.target.value);
    currentVitals.bpSystolic = baselineVitals.bpSystolic;
    document.getElementById('val-bpsystolic').innerText = currentVitals.bpSystolic;
    unlockAudioContext();
    syncVitals();
  });
  sliderTemp.addEventListener('input', (e) => {
    baselineVitals.temp = parseFloat(e.target.value).toFixed(1);
    currentVitals.temp = baselineVitals.temp;
    document.getElementById('val-temp').innerText = currentVitals.temp;
    unlockAudioContext();
    syncVitals();
  });
  if (sliderResprate) {
    sliderResprate.addEventListener('input', (e) => {
      baselineVitals.respRate = parseInt(e.target.value);
      currentVitals.respRate = baselineVitals.respRate;
      document.getElementById('val-resprate').innerText = currentVitals.respRate;
      unlockAudioContext();
      syncVitals();
    });
  }
  sliderLat.addEventListener('input', (e) => {
    updateSimulatedLocation(e.target.value, currentLocation.lng);
  });
  sliderLng.addEventListener('input', (e) => {
    updateSimulatedLocation(currentLocation.lat, e.target.value);
  });
 
  // Simulator Action Buttons
  document.getElementById('btn-trigger-anomaly').addEventListener('click', () => {
    logTerminal("[MOCK] Simulating cardiovascular crisis state...", "alert");
    
    baselineVitals.heartRate = 148;
    currentVitals.heartRate = 148;
    sliderHr.value = 148;
    document.getElementById('val-hr').innerText = 148;
    
    baselineVitals.spo2 = 84;
    currentVitals.spo2 = 84;
    sliderSpo2.value = 84;
    document.getElementById('val-spo2').innerText = 84;
    
    baselineVitals.bpSystolic = 165;
    currentVitals.bpSystolic = 165;
    sliderBp.value = 165;
    document.getElementById('val-bpsystolic').innerText = 165;

    baselineVitals.respRate = 28;
    currentVitals.respRate = 28;
    if (sliderResprate) {
      sliderResprate.value = 28;
      document.getElementById('val-resprate').innerText = 28;
    }

    baselineVitals.temp = 98.4;
    currentVitals.temp = 98.4;
    sliderTemp.value = 98.4;
    document.getElementById('val-temp').innerText = 98.4;
 
    syncVitals();
  });
 
  document.getElementById('btn-mock-home').addEventListener('click', () => {
    logTerminal("[MOCK] Teleporting patient home.", "info");
    updateSimulatedLocation(safeZone.lat, safeZone.lng);
  });
 
  document.getElementById('btn-mock-walk').addEventListener('click', () => {
    logTerminal("[MOCK] Patient wandering outside safe zone boundaries...", "info");
    // Move outside the safe zone radius (roughly ~800 meters away)
    updateSimulatedLocation((safeZone.lat + 0.007).toFixed(4), (safeZone.lng + 0.007).toFixed(4));
  });
 
  const btnSyncGps = document.getElementById('btn-sync-gps');
  if (btnSyncGps) {
    btnSyncGps.addEventListener('click', () => {
      requestActualGPSLocation();
    });
  }

  const btnSetHome = document.getElementById('btn-set-home');
  if (btnSetHome) {
    btnSetHome.addEventListener('click', async () => {
      safeZone.lat = parseFloat(currentLocation.lat);
      safeZone.lng = parseFloat(currentLocation.lng);
      
      // Update visual safe zone circle
      if (mapSafeZoneCircle) {
        mapSafeZoneCircle.setLatLng([safeZone.lat, safeZone.lng]);
      }
      
      // POST update to backend
      const res = await apiRequest('/api/location', 'POST', {
        safeZone: {
          lat: safeZone.lat,
          lng: safeZone.lng,
          radius: safeZone.radius,
          enabled: safeZone.enabled
        }
      });
      
      if (res && res.success) {
        logTerminal(`[GPS] Saved current coordinates as Home Safe Zone: ${safeZone.lat}, ${safeZone.lng}`, "success");
        alert("Home Location Saved!");
      }
    });
  }
}

// Throttle vital sync to API
let syncVitalsTimeout = null;
function syncVitals() {
  // Update Patient UI elements immediately
  updateVitalsUI();

  // Throttled API delivery to avoid clogging
  if (syncVitalsTimeout) clearTimeout(syncVitalsTimeout);
  syncVitalsTimeout = setTimeout(async () => {
    const data = await apiRequest('/api/health-data', 'POST', {
      heartRate: currentVitals.heartRate,
      spo2: currentVitals.spo2,
      bpSystolic: currentVitals.bpSystolic,
      bpDiastolic: currentVitals.bpDiastolic,
      temperature: parseFloat(currentVitals.temp),
      respRate: currentVitals.respRate
    });
    if (data) {
      checkVitalsThresholds();
    }
  }, 1000);
}

// Threshold status checkers
function checkVitalsThresholds() {
  let inEmergency = false;
  let anomalyReason = "";

  if (currentVitals.spo2 < 90) {
    inEmergency = true;
    anomalyReason = `Critical SpO₂: ${currentVitals.spo2}%`;
  } else if (currentVitals.heartRate > 120) {
    inEmergency = true;
    anomalyReason = `Critical Tachycardia: ${currentVitals.heartRate} bpm`;
  } else if (currentVitals.heartRate < 50) {
    inEmergency = true;
    anomalyReason = `Critical Bradycardia: ${currentVitals.heartRate} bpm`;
  } else if (currentVitals.respRate > 24 || currentVitals.respRate < 10) {
    inEmergency = true;
    anomalyReason = `Critical Respiratory Rate: ${currentVitals.respRate} breaths/min`;
  }

  if (inEmergency) {
    logTerminal(`[CRITICAL VITAL ALERT] ${anomalyReason}! Initiating emergency triggers...`, "alert");
    triggerEmergencySOS("BIOMETRIC_ANOMALY");
  }
}

// Update Front End Display for Patient App and Caregiver Dashboard Vitals
function updateVitalsUI() {
  // Patient App
  document.getElementById('app-val-hr').innerText = currentVitals.heartRate;
  document.getElementById('app-val-spo2').innerText = currentVitals.spo2;
  document.getElementById('app-val-bp').innerText = `${currentVitals.bpSystolic}/${currentVitals.bpDiastolic}`;
  document.getElementById('app-val-temp').innerText = currentVitals.temp;
  const appResp = document.getElementById('app-val-resprate');
  if (appResp) appResp.innerText = currentVitals.respRate;

  // Caregiver App
  document.getElementById('cg-val-hr').innerText = currentVitals.heartRate;
  document.getElementById('cg-val-spo2').innerText = currentVitals.spo2;
  document.getElementById('cg-val-bp').innerText = `${currentVitals.bpSystolic}/${currentVitals.bpDiastolic}`;
  document.getElementById('cg-val-temp').innerText = currentVitals.temp;
  const cgResp = document.getElementById('cg-val-resprate');
  if (cgResp) cgResp.innerText = currentVitals.respRate;

  // Styles formatting (Warn/Critical colors)
  toggleVitalStyleClasses('app-stat-hr', 'cg-card-hr', currentVitals.heartRate, 50, 120);
  toggleVitalStyleClasses('app-stat-spo2', 'cg-card-spo2', currentVitals.spo2, 90, 101, true); // inverted
  toggleVitalStyleClasses('app-stat-temp', 'cg-card-temp', parseFloat(currentVitals.temp), 96, 100.4);
  toggleVitalStyleClasses('app-stat-resprate', 'cg-card-resprate', currentVitals.respRate, 12, 20);

  // Update overall AI health stats
  updateAIHealthInsights();
}

function toggleVitalStyleClasses(appId, cgId, value, minVal, maxVal, inverted = false) {
  const isBad = inverted ? (value < minVal) : (value < minVal || value > maxVal);
  const appEl = document.getElementById(appId);
  const cgEl = document.getElementById(cgId);

  if (isBad) {
    if (appEl) appEl.classList.add('alert');
    if (cgEl) cgEl.classList.add('alert');
  } else {
    if (appEl) appEl.classList.remove('alert');
    if (cgEl) cgEl.classList.remove('alert');
  }
}

// --- NAVIGATION: SPA SWITCHES ---
function initNavigation() {
  const navHome = document.getElementById('nav-btn-home');
  const navMeds = document.getElementById('nav-btn-meds');
  const navProfile = document.getElementById('nav-btn-profile');
  const navQr = document.getElementById('nav-btn-qr');
  const avatarHeader = document.getElementById('btn-nav-profile-avatar');
  const quickCardBad = document.getElementById('btn-nav-qr-card');
  const btnAiDiagnose = document.getElementById('btn-nav-ai-diagnose');
  const btnAiBack = document.getElementById('btn-ai-back');
  const btnNearby = document.getElementById('btn-nav-nearby');
  const btnNearbyBack = document.getElementById('btn-nearby-back');
  const navItems = [navHome, navMeds, navProfile, navQr];

  function deactivateAll() {
    document.querySelectorAll('.app-screen').forEach(scr => scr.classList.remove('active'));
    navItems.forEach(item => item.classList.remove('active'));
  }

  function switchScreen(screenId, navItem = null) {
    deactivateAll();
    const targetScreen = document.getElementById(screenId);
    if (targetScreen) targetScreen.classList.add('active');
    if (navItem) navItem.classList.add('active');
    
    // Auto sync profile values if entering profile screen
    if (screenId === 'scr-profile') {
      fetchProfile();
    }
    // Auto generate QR code if entering QR card screen
    if (screenId === 'scr-qrcode') {
      generatePatientQR();
    }
  }

  // Nav Item click hooks
  if (navHome) navHome.addEventListener('click', () => switchScreen('scr-home', navHome));
  if (navMeds) navMeds.addEventListener('click', () => switchScreen('scr-meds', navMeds));
  if (navProfile) navProfile.addEventListener('click', () => switchScreen('scr-profile', navProfile));
  if (navQr) navQr.addEventListener('click', () => switchScreen('scr-qrcode', navQr));
  if (avatarHeader) avatarHeader.addEventListener('click', () => switchScreen('scr-profile', navProfile));
  if (quickCardBad) quickCardBad.addEventListener('click', () => switchScreen('scr-qrcode', navQr));
  if (btnAiDiagnose) btnAiDiagnose.addEventListener('click', () => {
    switchScreen('scr-ai-diagnose');
    // Pre-populate time picker to current time + 1 min for easy testing
    const now = new Date();
    now.setMinutes(now.getMinutes() + 1);
    const timeVal = now.toTimeString().substring(0, 5);
    document.getElementById('ai-sched-time').value = timeVal;
  });
  if (btnAiBack) btnAiBack.addEventListener('click', () => switchScreen('scr-home', navHome));
  if (btnNearby) btnNearby.addEventListener('click', () => {
    switchScreen('scr-nearby');
    // Give rendering loop a moment before loading inner Leaflet Map
    setTimeout(initAppFacilitiesMap, 100);
  });
  if (btnNearbyBack) btnNearbyBack.addEventListener('click', () => switchScreen('scr-home', navHome));

  // Splash screen transition
  document.getElementById('btn-splash-start').addEventListener('click', () => {
    unlockAudioContext();
    switchScreen('scr-auth');
  });
}

// --- AUTHENTICATION FLOW ---
function initAuthFlow() {
  const formLogin = document.getElementById('form-login');
  const formRegister = document.getElementById('form-register');
  const formOtp = document.getElementById('form-otp');
  const authTitle = document.getElementById('auth-title');
  const authSubtitle = document.getElementById('auth-subtitle');

  // Password Visibility Toggles
  const btnTogglePassword = document.getElementById('btn-toggle-password');
  const loginPasswordInput = document.getElementById('login-password');
  const passwordToggleIcon = document.getElementById('password-toggle-icon');
  
  if (btnTogglePassword && loginPasswordInput && passwordToggleIcon) {
    btnTogglePassword.addEventListener('click', () => {
      if (loginPasswordInput.type === 'password') {
        loginPasswordInput.type = 'text';
        passwordToggleIcon.classList.remove('fa-eye');
        passwordToggleIcon.classList.add('fa-eye-slash');
      } else {
        loginPasswordInput.type = 'password';
        passwordToggleIcon.classList.remove('fa-eye-slash');
        passwordToggleIcon.classList.add('fa-eye');
      }
    });
  }

  const btnToggleRegPassword = document.getElementById('btn-toggle-reg-password');
  const regPasswordInput = document.getElementById('reg-password');
  const regPasswordToggleIcon = document.getElementById('reg-password-toggle-icon');
  
  if (btnToggleRegPassword && regPasswordInput && regPasswordToggleIcon) {
    btnToggleRegPassword.addEventListener('click', () => {
      if (regPasswordInput.type === 'password') {
        regPasswordInput.type = 'text';
        regPasswordToggleIcon.classList.remove('fa-eye');
        regPasswordToggleIcon.classList.add('fa-eye-slash');
      } else {
        regPasswordInput.type = 'password';
        regPasswordToggleIcon.classList.remove('fa-eye-slash');
        regPasswordToggleIcon.classList.add('fa-eye');
      }
    });
  }
  
  // Sign-in routing
  formLogin.addEventListener('submit', async (e) => {
    e.preventDefault();
    const user = document.getElementById('login-username').value;
    const pass = document.getElementById('login-password').value;
    
    logTerminal(`[AUTH] Attempting login for user: ${user}`, "info");
    const data = await apiRequest('/api/auth/login', 'POST', { username: user, password: pass });
    
    if (data && data.success) {
      currentUser = user;
      logTerminal("[AUTH] Session authorized.", "success");
      completeSignIn();
    } else {
      logTerminal("[AUTH] Access denied. Invalid credentials.", "alert");
      alert("Invalid login details.");
    }
  });

  // Registration routing
  formRegister.addEventListener('submit', async (e) => {
    e.preventDefault();
    const user = document.getElementById('reg-username').value;
    const email = document.getElementById('reg-email').value;
    const phone = document.getElementById('reg-phone').value;
    const pass = document.getElementById('reg-password').value;

    logTerminal(`[AUTH] Registering user: ${user}`, "info");
    const data = await apiRequest('/api/auth/register', 'POST', {
      username: user,
      email,
      phone,
      password: pass
    });

    if (data && data.otp) {
      pendingOTP = data.otp;
      logTerminal(`[AUTH] Verification SMS queued. Check console logs!`, "info");
      
      // Reveal OTP Form
      formRegister.style.display = 'none';
      formOtp.style.display = 'block';
      authTitle.innerText = "Security OTP";
      authSubtitle.innerText = `Simulated text code sent to: ${phone}`;
    } else {
      alert("Registration failed. Choose another username.");
    }
  });

  // OTP Verification Submission
  formOtp.addEventListener('submit', (e) => {
    e.preventDefault();
    const entered = document.getElementById('otp-code').value;
    if (entered === pendingOTP) {
      logTerminal("[AUTH] Mobile verified. Creating account...", "success");
      currentUser = document.getElementById('reg-username').value;
      
      // Auto populate name from username
      document.getElementById('prof-name').value = currentUser;
      apiRequest('/api/profile', 'POST', { name: currentUser });
      
      completeSignIn();
    } else {
      logTerminal("[AUTH] Verification failed. Incorrect token.", "alert");
      alert("Incorrect OTP code. Look in the Simulator logs terminal!");
    }
  });

  // Screen Toggles
  document.getElementById('link-goto-register').addEventListener('click', (e) => {
    e.preventDefault();
    formLogin.style.display = 'none';
    formRegister.style.display = 'block';
    authTitle.innerText = "Register Account";
    authSubtitle.innerText = "Set up your medical guardian profile";
  });

  document.getElementById('link-goto-login').addEventListener('click', (e) => {
    e.preventDefault();
    formRegister.style.display = 'none';
    formLogin.style.display = 'block';
    authTitle.innerText = "Welcome Back";
    authSubtitle.innerText = "Please log in to your account";
  });

  document.getElementById('link-forgot-pass').addEventListener('click', (e) => {
    e.preventDefault();
    logTerminal("[AUTH] Reset credentials simulator triggered.", "info");
    alert("Simulation: Password reset link has been dispatched to recovery contact.");
  });
}

function completeSignIn() {
  document.getElementById('scr-auth').classList.remove('active');
  document.getElementById('scr-home').classList.add('active');
  document.getElementById('app-nav-bar').style.display = 'grid';

  // Seed client widgets
  fetchProfile();
  fetchHealthData();
  fetchMedications();
  syncVitals();
  requestActualGPSLocation();
}

// --- PROFILE FORM SAVE/LOAD ---
async function fetchProfile() {
  const profile = await apiRequest('/api/profile');
  if (profile) {
    document.getElementById('app-profile-name').innerText = profile.name || "User Patient";
    
    // Inputs populate
    const pName = document.getElementById('prof-name');
    if (pName) pName.value = profile.name || "";
    
    const pAge = document.getElementById('prof-age');
    if (pAge) pAge.value = profile.age || "";
    
    const pGender = document.getElementById('prof-gender');
    if (pGender) pGender.value = profile.gender || "Male";
    
    const pBlood = document.getElementById('prof-blood');
    if (pBlood) pBlood.value = profile.bloodGroup || "O+";
    
    const pAllergies = document.getElementById('prof-allergies');
    if (pAllergies) pAllergies.value = profile.allergies || "";
    
    const pDiseases = document.getElementById('prof-diseases');
    if (pDiseases) pDiseases.value = profile.diseases || "";
    
    const pDoctor = document.getElementById('prof-doctor');
    if (pDoctor) pDoctor.value = profile.doctorDetails || "";

    const contactName = profile.emergencyContacts && profile.emergencyContacts[0] ? profile.emergencyContacts[0].name : "";
    const contactPhone = profile.emergencyContacts && profile.emergencyContacts[0] ? profile.emergencyContacts[0].phone : "";
    
    const pCName = document.getElementById('prof-contact-name');
    if (pCName) pCName.value = contactName;
    const pCPhone = document.getElementById('prof-contact-phone');
    if (pCPhone) pCPhone.value = contactPhone;
  }
}

document.getElementById('btn-profile-save').addEventListener('click', async (e) => {
  e.preventDefault();
  const profileData = {
    name: document.getElementById('prof-name').value,
    age: parseInt(document.getElementById('prof-age').value),
    gender: document.getElementById('prof-gender').value,
    bloodGroup: document.getElementById('prof-blood').value,
    allergies: document.getElementById('prof-allergies').value,
    diseases: document.getElementById('prof-diseases').value,
    doctorDetails: document.getElementById('prof-doctor').value,
    emergencyContacts: [
      {
        name: document.getElementById('prof-contact-name').value,
        phone: document.getElementById('prof-contact-phone').value
      }
    ]
  };

  logTerminal("[DB] Updating patient medical profile details...", "info");
  const saveRes = await apiRequest('/api/profile', 'POST', profileData);
  if (saveRes && saveRes.success) {
    logTerminal("[DB] Patient profile updated successfully.", "success");
    document.getElementById('app-profile-name').innerText = profileData.name;
    alert("Profile Saved!");
  }
});

// --- MEDICATIONS REMINDERS & MANAGER ---
async function fetchMedications() {
  const meds = await apiRequest('/api/medications');
  if (meds) {
    medicationsCache = meds;
    renderMedications(meds);
  }
}

function renderMedications(meds) {
  const homeMedsList = document.getElementById('app-home-meds-list');
  const listContainer = document.getElementById('meds-list-container');
  
  if (homeMedsList) homeMedsList.innerHTML = '';
  if (listContainer) listContainer.innerHTML = '';

  const today = new Date().toISOString().split('T')[0];

  let completedCount = 0;
  meds.forEach(med => {
    const isTakenToday = med.tracker && med.tracker[today] === true;
    if (isTakenToday) completedCount++;

    // 1. Home Dashboard Row element
    if (homeMedsList) {
      const medRow = document.createElement('div');
      medRow.className = 'med-row';
      medRow.innerHTML = `
        <div class="med-meta">
          <span class="med-name">${med.name} (${med.dosage})</span>
          <span class="med-time"><i class="fa-regular fa-clock"></i> Scheduled: ${med.schedule}</span>
        </div>
        <div class="med-checkbox ${isTakenToday ? 'checked' : ''}" data-med-id="${med.id}">
          <i class="fa-solid fa-check"></i>
        </div>
      `;
      // Event listener for taking pill
      medRow.querySelector('.med-checkbox').addEventListener('click', (e) => {
        const checkbox = e.currentTarget;
        const medId = checkbox.getAttribute('data-med-id');
        const newState = !checkbox.classList.contains('checked');
        toggleMedicationDose(medId, today, newState);
      });

      homeMedsList.appendChild(medRow);
    }

    // 2. Meds Screen List item
    if (listContainer) {
      const medCard = document.createElement('div');
      medCard.className = 'control-group';
      medCard.style.marginBottom = '12px';
      medCard.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <strong style="color:var(--primary); font-size:0.95rem;"><i class="fa-solid fa-prescription-bottle-medical"></i> ${med.name}</strong>
          <span class="status-badge" style="font-size:0.65rem;">${med.schedule}</span>
        </div>
        <div style="font-size:0.75rem; color:var(--text-muted); margin-top:5px; display:flex; justify-content:space-between;">
          <span>Dosage: ${med.dosage}</span>
          <span>Voice Alerts: ${med.voiceReminder ? 'ON' : 'OFF'}</span>
        </div>
      `;
      listContainer.appendChild(medCard);
    }
  });

  // Calculate compliance label
  const pct = meds.length > 0 ? Math.round((completedCount / meds.length) * 100) : 100;
  const compLabel = document.getElementById('app-med-compliance');
  if (compLabel) compLabel.innerText = `${pct}% compliance today`;
}

async function toggleMedicationDose(medId, date, taken) {
  const result = await apiRequest('/api/medications/log', 'POST', { medId, date, taken });
  if (result && result.success) {
    logTerminal(`[MEDS] Medication checked off. Synced compliance database.`, "success");
    fetchMedications();
  }
}

// Check medicine schedule to play simulated voice Synthesis alerts
function checkMedicationSchedules(currentTime) {
  const hours = String(currentTime.getHours()).padStart(2, '0');
  const minutes = String(currentTime.getMinutes()).padStart(2, '0');
  const currentHourMin = `${hours}:${minutes}`;
  const today = currentTime.toISOString().split('T')[0];
  
  // Use a secondary key to prevent speech repeating multiple times in the same minute
  const spokenKey = `${today}_${currentHourMin}`;

  if (voiceRemindersCheck[spokenKey]) return; // already announced this minute

  // Query cached list in-memory (runs in under 0.01ms with 0 network calls!)
  medicationsCache.forEach(med => {
    if (med.schedule === currentHourMin && med.voiceReminder) {
      // If medication not checked off yet
      if (!med.tracker || !med.tracker[today]) {
        voiceRemindersCheck[spokenKey] = true;
        triggerVoiceMedReminder(med.name, med.dosage);
      }
    }
  });
}

function triggerVoiceMedReminder(name, dosage) {
  logTerminal(`[ALERT] Voice Reminder activated for: ${name}`, "info");
  
  // Text-To-Speech API Integration
  if ('speechSynthesis' in window) {
    const speech = new SpeechSynthesisUtterance();
    speech.text = `Attention John Doe, it is time to take your medication: ${name}, dosage: ${dosage}. Please confirm once completed.`;
    speech.volume = 1;
    speech.rate = 0.9;
    speech.pitch = 1;
    window.speechSynthesis.speak(speech);
  }

  // Web Notification API
  if ('Notification' in window) {
    if (Notification.permission === 'granted') {
      new Notification("MediApp Reminder", {
        body: `It is time to take your scheduled medication: ${name} (${dosage})`
      });
    } else if (Notification.permission !== 'denied') {
      Notification.requestPermission().then(permission => {
        if (permission === 'granted') {
          new Notification("MediApp Reminder", {
            body: `It is time to take your scheduled medication: ${name} (${dosage})`
          });
        }
      });
    }
  }
  
  // Display a flash notification in logs
  logTerminal(`[VOICE SYNTHESIS] "Attention. Time to take ${name} (${dosage})"`, "success");
}

// Add Medication routing
document.getElementById('btn-meds-add-toggle').addEventListener('click', () => {
  document.getElementById('meds-add-form-container').style.display = 'flex';
});

document.getElementById('btn-meds-add-cancel').addEventListener('click', () => {
  document.getElementById('meds-add-form-container').style.display = 'none';
});

document.getElementById('form-add-med').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('med-new-name').value;
  const dosage = document.getElementById('med-new-dosage').value;
  const time = document.getElementById('med-new-time').value;
  const voice = document.getElementById('med-new-voice').checked;

  const res = await apiRequest('/api/medications', 'POST', {
    name,
    dosage,
    schedule: time,
    voiceReminder: voice
  });

  if (res && res.success) {
    logTerminal(`[PRESCRIPTION] Prescribed new drug: ${name}`, "success");
    document.getElementById('meds-add-form-container').style.display = 'none';
    
    // Clear form
    document.getElementById('med-new-name').value = '';
    document.getElementById('med-new-dosage').value = '';
    
    fetchMedications();
  }
});

// --- EMERGENCY SOS FLOW (MODULE 6 & 7) ---
function initAudioEvents() {
  const sosBtn = document.getElementById('app-btn-sos');
  const abortBtn = document.getElementById('btn-countdown-abort');
  const resolveBtn = document.getElementById('btn-sos-resolve');
  const dismissCgAlertBtn = document.getElementById('btn-caregiver-dismiss-alert');

  sosBtn.addEventListener('click', () => {
    // Reveal abort screen
    const scrCountdown = document.getElementById('scr-countdown');
    scrCountdown.classList.add('active');
    
    countdownVal = 3;
    document.getElementById('countdown-num').innerText = countdownVal;
    
    // Play counting audio click
    beep(440, 100);

    countdownTimer = setInterval(() => {
      countdownVal--;
      if (countdownVal > 0) {
        document.getElementById('countdown-num').innerText = countdownVal;
        beep(440, 100);
      } else {
        clearInterval(countdownTimer);
        beep(880, 400);
        scrCountdown.classList.remove('active');
        triggerEmergencySOS("SOS_BUTTON_PRESSED");
      }
    }, 1000);
  });

  abortBtn.addEventListener('click', () => {
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
    document.getElementById('scr-countdown').classList.remove('active');
    logTerminal("[SOS] Emergency request aborted by patient.", "info");
  });

  resolveBtn.addEventListener('click', resolveEmergency);
  dismissCgAlertBtn.addEventListener('click', resolveEmergency);
}

// Audio beep using Web Audio Synth
function beep(freq, duration) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    
    osc.connect(gain);
    gain.connect(ctx.destination);
    
    osc.start();
    setTimeout(() => {
      osc.stop();
      ctx.close();
    }, duration);
  } catch (e) {}
}

// Siren sound for SOS active alert
function startAlarmSiren() {
  if (alarmOscillator) return;
  try {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }
    
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(550, audioCtx.currentTime);
    gain.gain.setValueAtTime(0.12, audioCtx.currentTime);
    
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    
    alarmOscillator = osc;
    
    let toggle = false;
    sirenInterval = setInterval(() => {
      if (alarmOscillator) {
        alarmOscillator.frequency.setValueAtTime(toggle ? 550 : 850, audioCtx.currentTime);
        toggle = !toggle;
      }
    }, 350);
  } catch (e) {
    console.error("Failed to start alarm siren", e);
  }
}

function stopAlarmSiren() {
  if (sirenInterval) clearInterval(sirenInterval);
  if (alarmOscillator) {
    try { alarmOscillator.stop(); } catch(e){}
    alarmOscillator = null;
  }
}

// Synchronously unlock AudioContext on user gesture
function unlockAudioContext() {
  if (!audioCtx) {
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    } catch (e) {}
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(err => console.log("Failed to resume AudioContext", err));
  }
}

// Trigger emergency
async function triggerEmergencySOS(type) {
  // Sync to database
  const alertRes = await apiRequest('/api/alerts', 'POST', {
    type,
    vitals: currentVitals
  });

  if (alertRes && alertRes.success) {
    logTerminal(`🚨 ALERT STATUS: SOS BROADCAST SENT TO SATELLITE 🚨`, "alert");
    
    const lat = parseFloat(currentLocation.lat);
    const lng = parseFloat(currentLocation.lng);

    // 1. Simulate SMS to Emergency Contacts
    const contactName = document.getElementById('prof-contact-name') ? document.getElementById('prof-contact-name').value : "Sarah Doe (Daughter)";
    const contactPhone = document.getElementById('prof-contact-phone') ? document.getElementById('prof-contact-phone').value : "+1 (555) 019-2834";
    
    logTerminal(`[SMS SENT] To Contact ${contactName} (${contactPhone}): "MediApp ALERT: John Doe is in Critical Health Risk! Vitals: HR=${currentVitals.heartRate}bpm, SpO2=${currentVitals.spo2}%. Location: Lat ${lat}, Lng ${lng} - https://maps.google.com/?q=${lat},${lng}"`, "alert");

    // 2. Query and dispatch alert to nearby hospitals within 10km
    if (mockFacilities.length === 0) {
      seedMockFacilities(lat, lng);
    }

    const hospitals = mockFacilities.filter(f => f.type === 'hospital');
    hospitals.forEach(hosp => {
      const dist = getDistanceInMeters(lat, lng, hosp.lat, hosp.lng);
      const distKm = (dist / 1000).toFixed(1);
      
      // Send alerts to nearby hospitals (hospitals within 10km radius)
      if (dist <= 10000) {
        logTerminal(`[SMS ALERT SENT] To ${hosp.name} (${distKm}km away): "CRITICAL DISPATCH REQUEST: Patient John Doe at Lat: ${lat}, Lng: ${lng}. Vitals: HR=${currentVitals.heartRate}bpm, SpO2=${currentVitals.spo2}%. Distance: ${distKm}km. Ambulance dispatched."`, "alert");
      }
    });

    // Client App View update
    document.querySelectorAll('.app-screen').forEach(scr => scr.classList.remove('active'));
    document.getElementById('scr-sos-active').classList.add('active');
    document.getElementById('app-sos-coords').innerText = `Lat: ${currentLocation.lat}, Lng: ${currentLocation.lng}`;
    
    // Caregiver App View update
    document.getElementById('caregiver-alert-banner').style.display = 'flex';
    document.getElementById('caregiver-panel').classList.add('sos-alert-active');
    
    // Start sirens sound
    startAlarmSiren();
  }
}

async function resolveEmergency() {
  const clearRes = await apiRequest('/api/alerts', 'DELETE');
  if (clearRes && clearRes.success) {
    logTerminal("[SOS] Emergency state resolved. System normalized.", "success");
    
    // Client UI reset
    stopAlarmSiren();
    document.getElementById('caregiver-alert-banner').style.display = 'none';
    document.getElementById('caregiver-panel').classList.remove('sos-alert-active');
    
    // Reroute patient home
    document.querySelectorAll('.app-screen').forEach(scr => scr.classList.remove('active'));
    document.getElementById('scr-home').classList.add('active');
    document.getElementById('nav-btn-home').classList.add('active');
  }
}

function triggerVibrationAlert() {
  // Simulate smartphone vibration motor feedback
  if ('vibrate' in navigator) {
    navigator.vibrate([150, 100, 150]);
  }
}

// --- QR MEDICAL PROFILE ENCODER & DECODER ---
function generatePatientQR() {
  const qrTarget = document.getElementById('qrcode-target');
  if (!qrTarget) return;

  // Clear previous code
  qrTarget.innerHTML = '';

  // Retrieve current database contents directly via endpoint link
  // The QR code contains the patient identifier URL that the Hospital Scans
  const mockScanURL = `${window.location.origin}/api/profile`;

  try {
    qrCodeInstance = new QRCode(qrTarget, {
      text: mockScanURL,
      width: 160,
      height: 160,
      colorDark: "#000000",
      colorLight: "#ffffff",
      correctLevel: QRCode.CorrectLevel.H
    });
    logTerminal("[QR] Generated dynamic secure e-Health badge.", "success");
  } catch (e) {
    console.error("QR Code library generation failed", e);
    qrTarget.innerHTML = `<div style="padding:15px; color:#ff3366; font-size:0.75rem;">QR Generator Offline</div>`;
  }
}

// Hospital Portal QR Scan simulation
document.getElementById('btn-hospital-scan').addEventListener('click', async () => {
  logTerminal("[HOSPITAL] Initiated QR badge scanner...", "info");
  
  // Read patient profile
  const profile = await apiRequest('/api/profile');
  const meds = await apiRequest('/api/medications');
  
  if (profile) {
    // Populate hospital chart
    document.getElementById('hr-rec-name').innerText = profile.name || "N/A";
    document.getElementById('hr-rec-age').innerText = profile.age || "N/A";
    document.getElementById('hr-rec-gender').innerText = profile.gender || "N/A";
    document.getElementById('hr-rec-blood').innerText = profile.bloodGroup || "N/A";
    document.getElementById('hr-rec-allergies').innerText = profile.allergies || "None";
    document.getElementById('hr-rec-diseases').innerText = profile.diseases || "None";
    
    // Format medications lists
    const medNames = meds && meds.length > 0 ? meds.map(m => `${m.name} (${m.dosage})`).join(', ') : "None";
    document.getElementById('hr-rec-meds').innerText = medNames;

    // Emergency contacts
    let contactsStr = "None";
    if (profile.emergencyContacts && profile.emergencyContacts.length > 0) {
      contactsStr = profile.emergencyContacts.map(c => `${c.name}: ${c.phone}`).join(' | ');
    }
    document.getElementById('hr-rec-contacts').innerText = contactsStr;

    // View toggles
    document.getElementById('hospital-scan-prompt').style.display = 'none';
    document.getElementById('hospital-records-display').style.display = 'flex';
    
    logTerminal("[HOSPITAL] Health badge scanned. Verified electronic medical record decrypted.", "success");
  } else {
    alert("Scan failed. Ensure profile is completed!");
  }
});

document.getElementById('btn-hospital-clear-scan').addEventListener('click', () => {
  document.getElementById('hospital-records-display').style.display = 'none';
  document.getElementById('hospital-scan-prompt').style.display = 'block';
  logTerminal("[HOSPITAL] Scan portal reset.", "info");
});

// --- ANALYTICS CHARTS (CHART.JS) ---
async function fetchHealthData() {
  const readings = await apiRequest('/api/health-data');
  if (readings) {
    renderVitalsChart(readings);
  }
}

function renderVitalsChart(readings) {
  const ctx = document.getElementById('chart-vitals');
  if (!ctx) return;

  // Extract values
  const labels = readings.map(r => {
    // Simple date parse e.g. "07-04"
    if (!r.date) return "";
    const parts = r.date.split('-');
    return parts.length > 2 ? `${parts[1]}-${parts[2]}` : r.date;
  });
  const heartRates = readings.map(r => r.heartRate);
  const oxygenLevels = readings.map(r => r.spo2);

  if (vitalsChart) {
    // Update chart
    vitalsChart.data.labels = labels;
    vitalsChart.data.datasets[0].data = heartRates;
    vitalsChart.data.datasets[1].data = oxygenLevels;
    vitalsChart.update();
    return;
  }

  // Create chart
  try {
    vitalsChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: labels,
        datasets: [
          {
            label: 'Heart Rate (bpm)',
            data: heartRates,
            borderColor: '#ff3366',
            backgroundColor: 'rgba(255, 51, 102, 0.05)',
            borderWidth: 2,
            tension: 0.3,
            yAxisID: 'y'
          },
          {
            label: 'Oxygen SpO₂ (%)',
            data: oxygenLevels,
            borderColor: '#00e5ff',
            backgroundColor: 'rgba(0, 229, 255, 0.05)',
            borderWidth: 2,
            tension: 0.3,
            yAxisID: 'y1'
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            labels: {
              color: '#94a3b8',
              boxWidth: 10,
              font: { size: 10 }
            }
          }
        },
        scales: {
          x: {
            grid: { color: 'rgba(255,255,255,0.03)' },
            ticks: { color: '#94a3b8', font: { size: 9 } }
          },
          y: {
            position: 'left',
            min: 40,
            max: 180,
            grid: { color: 'rgba(255,255,255,0.03)' },
            ticks: { color: '#94a3b8', font: { size: 9 } }
          },
          y1: {
            position: 'right',
            min: 70,
            max: 100,
            grid: { drawOnChartArea: false },
            ticks: { color: '#94a3b8', font: { size: 9 } }
          }
        }
      }
    });
  } catch (e) {
    console.error("Failed to render Chart.js graphics", e);
  }
}

// --- AI SYMPTOM CHECKER & SCHEDULER ---
function initAISymptomChecker() {
  const btnRunDiagnosis = document.getElementById('btn-run-diagnosis');
  const btnAiSchedYes = document.getElementById('btn-ai-sched-yes');
  const btnAiSchedNo = document.getElementById('btn-ai-sched-no');
  const resultPanel = document.getElementById('ai-result-panel');

  let activeRecommendation = null;

  if (btnRunDiagnosis) {
    btnRunDiagnosis.addEventListener('click', async () => {
      // Gather checked symptoms
      const checkedBoxes = document.querySelectorAll('.symptom-cb:checked');
      if (checkedBoxes.length === 0) {
        logTerminal("[AI DIAGNOSIS] Failed: No symptoms selected.", "alert");
        alert("Please select at least one symptom to analyze.");
        return;
      }

      const symptoms = Array.from(checkedBoxes).map(cb => cb.value);
      logTerminal(`[AI DIAGNOSTIC] Sending symptoms checklist to Naive Bayes ML model on server: ${symptoms.join(', ')}...`, "info");

      // API request to the backend ML model
      const res = await apiRequest('/api/diagnose', 'POST', { symptoms });

      if (res && res.success) {
        const condition = res.condition;
        const confidence = res.confidence;
        const medication = res.medication;
        const dosage = res.dosage;

        activeRecommendation = {
          name: medication,
          dosage: dosage,
          condition: condition
        };

        // Display results
        document.getElementById('ai-pred-condition').innerText = condition;
        document.getElementById('ai-pred-conf').innerText = confidence;
        document.getElementById('ai-pred-rx').innerText = `${medication} (${dosage})`;
        
        resultPanel.style.display = 'block';
        logTerminal(`[AI DIAGNOSTIC] ML Classifier Response: predicted '${condition}' with ${confidence} confidence. Recommended treatment: ${medication}.`, "success");
        
        // Show warnings for critical conditions
        if (condition.toLowerCase().includes('heart') || condition.toLowerCase().includes('angina')) {
          logTerminal("⚠️ [AI ML CRITICAL THREAT] Cardiovascular emergency symptoms mapped. Immediate care required!", "alert");
        }
      } else {
        logTerminal("[AI DIAGNOSIS] Server diagnostics API failed.", "alert");
      }
    });
  }

  if (btnAiSchedYes) {
    btnAiSchedYes.addEventListener('click', async () => {
      if (!activeRecommendation) return;

      const scheduleTime = document.getElementById('ai-sched-time').value;
      
      logTerminal(`[MEDS] Adding AI-recommended prescription to database...`, "info");
      const res = await apiRequest('/api/medications', 'POST', {
        name: activeRecommendation.name,
        dosage: activeRecommendation.dosage,
        schedule: scheduleTime,
        voiceReminder: true
      });

      if (res && res.success) {
        logTerminal(`[PRESCRIPTION] Auto-scheduled medication: ${activeRecommendation.name} (${activeRecommendation.dosage}) at ${scheduleTime}`, "success");
        
        // Request notification permission and set timer logs
        setupLocalNotificationTimer(activeRecommendation.name, activeRecommendation.dosage, scheduleTime);
        
        // Reset checker UI
        resetSymptomChecker();
        
        // Refresh medication lists
        fetchMedications();
        
        // Go back to home
        const navHome = document.getElementById('nav-btn-home');
        document.querySelectorAll('.app-screen').forEach(scr => scr.classList.remove('active'));
        document.getElementById('scr-home').classList.add('active');
        if (navHome) navHome.classList.add('active');
        
        alert("Medication successfully scheduled!");
      }
    });
  }

  if (btnAiSchedNo) {
    btnAiSchedNo.addEventListener('click', () => {
      logTerminal("[AI DIAGNOSTIC] Recommended prescription discarded.", "info");
      resetSymptomChecker();
      
      const navHome = document.getElementById('nav-btn-home');
      document.querySelectorAll('.app-screen').forEach(scr => scr.classList.remove('active'));
      document.getElementById('scr-home').classList.add('active');
      if (navHome) navHome.classList.add('active');
    });
  }

  function resetSymptomChecker() {
    document.querySelectorAll('.symptom-cb').forEach(cb => cb.checked = false);
    resultPanel.style.display = 'none';
    activeRecommendation = null;
  }
}

// Client-side notification scheduler helper
function setupLocalNotificationTimer(medName, dosage, timeStr) {
  if ('Notification' in window) {
    if (Notification.permission !== 'granted' && Notification.permission !== 'denied') {
      Notification.requestPermission();
    }
  }
  logTerminal(`[NOTIFIER] Notification timer armed for ${medName} (${dosage}) at ${timeStr}.`, "success");
}

// Request actual GPS coordinates from browser Geolocation API
function requestActualGPSLocation() {
  if (navigator.geolocation) {
    logTerminal("[GPS] Requesting system location permissions...", "info");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const lat = parseFloat(position.coords.latitude).toFixed(4);
        const lng = parseFloat(position.coords.longitude).toFixed(4);
        logTerminal(`[GPS] Location coordinates received: ${lat}, ${lng}`, "success");
        
        // Sync center zone coordinates
        safeZone.lat = parseFloat(lat);
        safeZone.lng = parseFloat(lng);
        if (mapSafeZoneCircle) {
          mapSafeZoneCircle.setLatLng([lat, lng]);
        }
        
        updateSimulatedLocation(lat, lng);
        
        if (map) {
          map.setView([lat, lng], 15);
        }
      },
      (error) => {
        logTerminal(`[GPS] System GPS location access error: ${error.message}. Using default mock parameters.`, "info");
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 }
    );
  } else {
    logTerminal("[GPS] Geolocation features not supported in this browser.", "info");
  }
}

// --- AI HEALTH INSIGHTS GENERATOR (MODULE 1) ---
async function updateAIHealthInsights() {
  const scoreVal = document.getElementById('app-health-score-val');
  const riskBadge = document.getElementById('app-health-risk-badge');
  const scoreCircle = document.getElementById('app-health-score-circle');
  const heartVal = document.getElementById('app-health-heart-val');
  const heartBar = document.getElementById('app-health-heart-bar');
  const sugarVal = document.getElementById('app-health-sugar-val');
  const sugarBar = document.getElementById('app-health-sugar-bar');
  const stressVal = document.getElementById('app-health-stress-val');
  const recsList = document.getElementById('app-health-recs-list');

  if (!scoreVal) return; // not logged in / visible yet

  // Vitals Parameters
  const hr = currentVitals.heartRate;
  const spo2 = currentVitals.spo2;
  const bp = currentVitals.bpSystolic;
  const temp = parseFloat(currentVitals.temp);
  const rr = currentVitals.respRate || 16;

  // 1. Calculate & Display Stress Level
  let stress = "Low";
  let stressColor = "#10b981";
  if (hr > 95 || hr < 55) {
    stress = "High";
    stressColor = "#ff3366";
  } else if (hr > 80 || hr < 60) {
    stress = "Moderate";
    stressColor = "#f59e0b";
  }
  stressVal.innerText = stress;
  stressVal.style.color = stressColor;

  // 2. Calculate & Display Diabetes Risk %
  let diabetesRisk = 8; // base for healthy vitals
  if (bp > 120) diabetesRisk += 4;
  if (bp > 140) diabetesRisk += 6;
  if (hr > 90) diabetesRisk += 5;
  diabetesRisk = Math.min(diabetesRisk, 100);
  sugarVal.innerText = `${diabetesRisk}%`;
  sugarBar.style.width = `${diabetesRisk}%`;
  
  if (diabetesRisk > 25) {
    sugarBar.style.backgroundColor = "var(--alert)";
  } else if (diabetesRisk > 15) {
    sugarBar.style.backgroundColor = "var(--warning)";
  } else {
    sugarBar.style.backgroundColor = "var(--primary)";
  }

  // 3. Display Blood Pressure, SpO2, and Temp Statuses
  const bpStatusVal = document.getElementById('app-health-bp-status');
  if (bpStatusVal) {
    let bpText = "Normal";
    let bpColor = "var(--success)";
    if (bp >= 140) {
      bpText = "High BP Stage 2";
      bpColor = "var(--alert)";
    } else if (bp >= 130) {
      bpText = "High BP Stage 1";
      bpColor = "var(--warning)";
    } else if (bp >= 120) {
      bpText = "Prehypertension";
      bpColor = "var(--warning)";
    }
    bpStatusVal.innerText = bpText;
    bpStatusVal.style.color = bpColor;
  }

  const spo2StatusVal = document.getElementById('app-health-spo2-status');
  if (spo2StatusVal) {
    let spo2Text = "Excellent";
    let spo2Color = "var(--primary)";
    if (spo2 < 90) {
      spo2Text = "Critical";
      spo2Color = "var(--alert)";
    } else if (spo2 < 95) {
      spo2Text = "Low";
      spo2Color = "var(--warning)";
    } else if (spo2 < 97) {
      spo2Text = "Normal";
      spo2Color = "var(--success)";
    }
    spo2StatusVal.innerText = spo2Text;
    spo2StatusVal.style.color = spo2Color;
  }

  const tempStatusVal = document.getElementById('app-health-temp-status');
  if (tempStatusVal) {
    let tempText = "Normal";
    let tempColor = "var(--success)";
    if (temp > 99.1) {
      tempText = "Fever / High";
      tempColor = "var(--alert)";
    } else if (temp < 97.7) {
      tempText = "Low";
      tempColor = "var(--warning)";
    }
    tempStatusVal.innerText = tempText;
    tempStatusVal.style.color = tempColor;
  }

  // 4. Calculate Heart Health % using GBDT endpoint
  let heartHealth = 96; // base for healthy
  const isChestPainChecked = document.querySelector('.symptom-cb[value="chestpain"]:checked') !== null;
  
  // Estimate thalach (maximum heart rate achieved) based on resting heart rate
  // A healthy resting HR of ~72 maps to a high maximum capacity of ~170 bpm.
  // A crisis resting HR of ~148 maps to a severely compromised maximum capacity of ~94 bpm.
  const estimatedThalach = Math.max(70, Math.min(200, 170 - (hr - 72)));

  try {
    const res = await apiRequest('/api/heart-risk', 'POST', {
      age: 45, // default John Doe age
      sex: 1,  // default John Doe male
      cp: isChestPainChecked ? 0.0 : 3.0, // 0 = typical angina (risk), 3 = asymptomatic (normal)
      trestbps: bp,
      thalach: estimatedThalach,
      exang: isChestPainChecked ? 1.0 : 0.0
    });

    if (res && res.success) {
      const risk = res.heart_disease_risk;
      heartHealth = Math.round((1 - risk) * 100);
      console.log(`[ML EVAL] Heart Health calculated via: ${res.algorithm} (Risk: ${Math.round(risk * 100)}%)`);
    } else {
      throw new Error("API call failed");
    }
  } catch (e) {
    // Fallback heuristic rules
    if (hr > 90) heartHealth -= (hr - 90) * 0.8;
    if (hr < 60) heartHealth -= (60 - hr) * 1.5;
    if (bp > 120) heartHealth -= (bp - 120) * 0.4;
    if (spo2 < 95) heartHealth -= (95 - spo2) * 5;
  }

  heartHealth = Math.max(Math.min(Math.round(heartHealth), 100), 30);
  heartVal.innerText = `${heartHealth}%`;
  heartBar.style.width = `${heartHealth}%`;

  if (heartHealth < 60) {
    heartBar.style.backgroundColor = "var(--alert)";
  } else if (heartHealth < 80) {
    heartBar.style.backgroundColor = "var(--warning)";
  } else {
    heartBar.style.backgroundColor = "var(--success)";
  }

  // 5. Calculate Overall Health Score (Healthy defaults yield exactly 94)
  let score = 98;
  if (spo2 < 98) score -= (98 - spo2) * 5;
  score -= (100 - heartHealth) * 1.0; // GBDT score impact
  if (temp > 99.1) score -= (temp - 99.1) * 8;
  if (temp < 97.7) score -= (97.7 - temp) * 6;
  if (rr > 20) score -= (rr - 20) * 3;
  if (rr < 12) score -= (12 - rr) * 4;
  
  score = Math.max(Math.min(Math.round(score), 100), 10);
  scoreVal.innerText = score;

  // 6. Update Risk Level badges and Circle borders
  let riskText = "🟢 Low Risk";
  let themeColor = "var(--success)";
  let themeBg = "rgba(16, 185, 129, 0.15)";

  if (score < 60 || spo2 < 90 || hr > 120 || hr < 50 || rr > 24 || rr < 10) {
    riskText = "🔴 Critical Risk";
    themeColor = "var(--alert)";
    themeBg = "rgba(255, 51, 102, 0.15)";
    
    // Auto trigger Emergency SOS if not already active or counting down
    const isSosScreenActive = document.getElementById('scr-sos-active').classList.contains('active');
    const isCountdownActive = document.getElementById('scr-countdown').classList.contains('active');
    if (!isSosScreenActive && !isCountdownActive) {
      logTerminal("[AUTO-SOS] Critical health risk detected. Auto-triggering emergency response!", "alert");
      triggerEmergencySOS("AUTO_HEALTH_CRISIS");
    }
  } else if (score < 82 || hr > 95 || bp > 140 || rr > 20 || rr < 12) {
    riskText = "🟡 Medium Risk";
    themeColor = "var(--warning)";
    themeBg = "rgba(245, 158, 11, 0.15)";
  }

  riskBadge.innerText = riskText;
  riskBadge.style.color = themeColor;
  riskBadge.style.borderColor = themeColor;
  riskBadge.style.background = themeBg;
  
  scoreCircle.style.borderColor = themeColor;
  scoreCircle.style.boxShadow = `0 0 12px ${themeColor}`;

  // 7. Generate Dynamic Recommendations (exact spec matches)
  recsList.innerHTML = '';
  if (score >= 82) {
    recsList.innerHTML += `<li><i class="fa-solid fa-circle-check" style="color: var(--success); margin-right: 5px;"></i> Walk 30 minutes today</li>`;
    recsList.innerHTML += `<li><i class="fa-solid fa-circle-check" style="color: var(--success); margin-right: 5px;"></i> Drink 2–3 liters of water</li>`;
    recsList.innerHTML += `<li><i class="fa-solid fa-circle-check" style="color: var(--success); margin-right: 5px;"></i> Sleep 7–9 hours tonight</li>`;
    recsList.innerHTML += `<li><i class="fa-solid fa-circle-check" style="color: var(--success); margin-right: 5px;"></i> Maintain a balanced diet</li>`;
    recsList.innerHTML += `<li><i class="fa-solid fa-circle-check" style="color: var(--success); margin-right: 5px;"></i> Continue regular physical activity</li>`;
  } else if (score >= 60) {
    recsList.innerHTML += `<li><i class="fa-solid fa-circle-exclamation" style="color: var(--warning); margin-right: 5px;"></i> Rest and limit physical activity</li>`;
    recsList.innerHTML += `<li><i class="fa-solid fa-circle-exclamation" style="color: var(--warning); margin-right: 5px;"></i> Monitor Blood Pressure hourly</li>`;
    recsList.innerHTML += `<li><i class="fa-solid fa-circle-exclamation" style="color: var(--warning); margin-right: 5px;"></i> Avoid salty or high-sugar meals</li>`;
  } else {
    recsList.innerHTML += `<li style="color: var(--alert); font-weight: bold;"><i class="fa-solid fa-triangle-exclamation fa-beat" style="color: var(--alert); margin-right: 5px;"></i> Vitals Abnormal: Sit/Lie down!</li>`;
    recsList.innerHTML += `<li style="color: var(--alert);"><i class="fa-solid fa-phone" style="color: var(--alert); margin-right: 5px;"></i> Contact emergency caregivers</li>`;
    recsList.innerHTML += `<li style="color: var(--alert);"><i class="fa-solid fa-truck-medical" style="color: var(--alert); margin-right: 5px;"></i> Dispatch Ambulance if breathing hard</li>`;
  }
}

// --- NEARBY CLINICS & EMERGENCY MAPS (MODULE 4) ---
function initAppFacilitiesMap() {
  const mapLoader = document.getElementById('app-map-loader');
  const mapEl = document.getElementById('app-facilities-map');
  if (!mapEl) return;

  const lat = parseFloat(currentLocation.lat);
  const lng = parseFloat(currentLocation.lng);

  // Clear previous polyline
  if (appRoutePolyline) {
    appRoutePolyline.remove();
    appRoutePolyline = null;
  }

  // Hide selected details card
  document.getElementById('facility-detail-card').style.display = 'none';

  // Seed coordinates for hospitals, blood banks, pharmacies, and ambulances within 10km
  seedMockFacilities(lat, lng);

  try {
    if (appMap) {
      // Re-center map container to match patient current location
      appMap.setView([lat, lng], 14);
      if (appMapMarker) {
        appMapMarker.setLatLng([lat, lng]);
      }
      renderFacilityMarkers('all');
      setupFacilityTabs();
      if (mapLoader) mapLoader.style.display = 'none';
      return;
    }

    // Initialize Leaflet map inside phone frame
    appMap = L.map('app-facilities-map', {
      zoomControl: false,
      scrollWheelZoom: true,
      attributionControl: false
    }).setView([lat, lng], 14);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png').addTo(appMap);

    // Patient position marker (blue pulsing dot)
    const patientIcon = L.divIcon({
      html: '<div style="background:#00e5ff; width:16px; height:16px; border-radius:50%; display:flex; align-items:center; justify-content:center; border:2.5px solid #fff; box-shadow:0 0 10px #00e5ff;"><div class="pulse-dot" style="width:10px; height:10px; box-shadow:none;"></div></div>',
      className: 'patient-leaflet-icon',
      iconSize: [16, 16],
      iconAnchor: [8, 8]
    });
    
    appMapMarker = L.marker([lat, lng], { icon: patientIcon }).addTo(appMap);
    appMapMarker.bindPopup("<b>My Location</b>");

    renderFacilityMarkers('all');
    setupFacilityTabs();
    
    if (mapLoader) mapLoader.style.display = 'none';
  } catch (e) {
    console.error("Inner phone map loading error", e);
    if (mapLoader) mapLoader.innerHTML = `<span style="color:var(--alert); font-size:0.75rem;"><i class="fa-solid fa-triangle-exclamation"></i> Map Offline</span>`;
  }
}

function renderFacilityMarkers(filterType = 'all') {
  // Clear previous markers
  appMarkers.forEach(m => m.remove());
  appMarkers = [];

  mockFacilities.forEach(f => {
    if (filterType !== 'all' && f.type !== filterType) return;

    // Premium HTML based map markers with FontAwesome icons
    const iconHtml = `
      <div style="background:${f.color}; width:28px; height:28px; border-radius:50%; display:flex; align-items:center; justify-content:center; color:#ffffff; border:2px solid #ffffff; box-shadow:0 3px 6px rgba(0,0,0,0.3); transition: transform 0.2s;">
        <i class="fa-solid ${f.icon}" style="font-size:11px;"></i>
      </div>
    `;

    const markerIcon = L.divIcon({
      html: iconHtml,
      className: 'facility-leaflet-icon',
      iconSize: [28, 28],
      iconAnchor: [14, 14]
    });

    const lat = parseFloat(currentLocation.lat);
    const lng = parseFloat(currentLocation.lng);
    const dist = Math.round(getDistanceInMeters(lat, lng, f.lat, f.lng));

    const marker = L.marker([f.lat, f.lng], { icon: markerIcon }).addTo(appMap);
    
    // Clicking marker displays details card
    marker.on('click', () => {
      // Clear previous path
      if (appRoutePolyline) {
        appRoutePolyline.remove();
        appRoutePolyline = null;
      }

      const detailsCard = document.getElementById('facility-detail-card');
      document.getElementById('f-detail-name').innerText = f.name;
      document.getElementById('f-detail-type').innerText = f.type;
      document.getElementById('f-detail-dist').innerText = `${dist}m away`;
      document.getElementById('f-detail-desc').innerText = f.desc;

      detailsCard.style.display = 'block';

      // Call button binding
      const callBtn = document.getElementById('btn-f-call');
      callBtn.onclick = () => {
        logTerminal(`[PHONE] Mock Call dialed to ${f.name}: ${f.phone}`, "info");
        alert(`Dialing ${f.name}...\nPhone: ${f.phone}`);
      };

      // Route button binding
      const routeBtn = document.getElementById('btn-f-nav');
      routeBtn.onclick = () => {
        drawRouteSimulation(f.lat, f.lng, f.name, dist);
      };
    });

    appMarkers.push(marker);
  });
}

function setupFacilityTabs() {
  const tabs = [
    { id: 'tab-facility-all', type: 'all' },
    { id: 'tab-facility-hosp', type: 'hospital' },
    { id: 'tab-facility-pharm', type: 'pharmacy' },
    { id: 'tab-facility-blood', type: 'blood' },
    { id: 'tab-facility-amb', type: 'ambulance' }
  ];

  tabs.forEach(t => {
    const tabEl = document.getElementById(t.id);
    if (!tabEl) return;
    
    // Re-bind to clear previous listeners
    tabEl.replaceWith(tabEl.cloneNode(true));
    const newTabEl = document.getElementById(t.id);

    newTabEl.addEventListener('click', () => {
      tabs.forEach(x => {
        const el = document.getElementById(x.id);
        if (el) el.classList.remove('active');
      });
      newTabEl.classList.add('active');
      
      // Hide detail card
      document.getElementById('facility-detail-card').style.display = 'none';
      if (appRoutePolyline) {
        appRoutePolyline.remove();
        appRoutePolyline = null;
      }

      renderFacilityMarkers(t.type);
    });
  });
}

function drawRouteSimulation(fLat, fLng, fName, dist) {
  if (!appMap) return;

  // Clear previous route
  if (appRoutePolyline) {
    appRoutePolyline.remove();
  }

  const pLat = parseFloat(currentLocation.lat);
  const pLng = parseFloat(currentLocation.lng);

  // Draw dotted red route polyline
  appRoutePolyline = L.polyline([[pLat, pLng], [fLat, fLng]], {
    color: '#ff3366',
    weight: 3.5,
    dashArray: '5, 8',
    opacity: 0.85
  }).addTo(appMap);

  // Pan map view to fit both bounds nicely
  appMap.fitBounds([[pLat, pLng], [fLat, fLng]], { padding: [40, 40] });

  logTerminal(`[NAV] Direct emergency routing path drawn to ${fName} (${dist}m)`, "success");
  beep(660, 200);
}

// Helper to seed nearby clinics relative to patient coordinates (up to 10km away)
function seedMockFacilities(lat, lng) {
  mockFacilities = [
    {
      id: 'f-1',
      name: 'Mercy Trauma Center',
      type: 'hospital',
      lat: lat + 0.0028,
      lng: lng + 0.0019,
      phone: '+1 (555) 019-9900',
      desc: '24/7 emergency critical care unit, surgical theaters, and specialized cardiology department.',
      icon: 'fa-hospital',
      color: '#ff3366'
    },
    {
      id: 'f-2',
      name: 'St. Jude General Hospital',
      type: 'hospital',
      lat: lat - 0.0052,
      lng: lng - 0.0041,
      phone: '+1 (555) 019-5500',
      desc: 'Full-service municipal care center, acute triage ward, and pediatric emergency diagnostics.',
      icon: 'fa-hospital',
      color: '#ff3366'
    },
    {
      id: 'f-3',
      name: 'CVS Wellness Pharmacy',
      type: 'pharmacy',
      lat: lat - 0.0035,
      lng: lng + 0.0031,
      phone: '+1 (555) 019-3388',
      desc: 'Prescriptions dispensing, immunization center, and standard OTC medical supplies.',
      icon: 'fa-prescription-bottle-medical',
      color: '#00e5ff'
    },
    {
      id: 'f-4',
      name: 'Walgreens 24/7 Pharmacy',
      type: 'pharmacy',
      lat: lat + 0.0045,
      lng: lng - 0.0028,
      phone: '+1 (555) 019-7711',
      desc: 'Late-night pharmacy services and home care diagnostics supplies.',
      icon: 'fa-prescription-bottle-medical',
      color: '#00e5ff'
    },
    {
      id: 'f-5',
      name: 'Red Cross Blood Bank',
      type: 'blood',
      lat: lat + 0.0015,
      lng: lng - 0.0055,
      phone: '+1 (555) 019-2211',
      desc: 'Authorized regional blood reserve. Rare negative antigen types supply station.',
      icon: 'fa-droplet',
      color: '#f59e0b'
    },
    {
      id: 'f-6',
      name: 'Paramedic Ambulance Hub #4',
      type: 'ambulance',
      lat: lat - 0.0019,
      lng: lng - 0.0015,
      phone: '+1 (555) 019-4400',
      desc: 'Rapid paramedic dispatch depot. Pre-positioned advanced cardiac support ambulance trucks.',
      icon: 'fa-truck-medical',
      color: '#10b981'
    },
    {
      id: 'f-7',
      name: 'Sacred Heart Medical Center (Mid-Range)',
      type: 'hospital',
      lat: lat + 0.0450,
      lng: lng + 0.0380, // ~6km away
      phone: '+1 (555) 014-8800',
      desc: 'Regional base medical facilities with advanced helicopter emergency dispatch services.',
      icon: 'fa-hospital',
      color: '#ff3366'
    },
    {
      id: 'f-8',
      name: 'County Memorial Hospital (Far)',
      type: 'hospital',
      lat: lat - 0.0720,
      lng: lng - 0.0480, // ~8.5km away
      phone: '+1 (555) 012-7711',
      desc: 'County trauma facilities and blood transfusion laboratory.',
      icon: 'fa-hospital',
      color: '#ff3366'
    }
  ];
}

// Run live physiological fluctuations
function startPhysiologicalFluctuations() {
  setInterval(() => {
    // Only fluctuate if we are not in emergency SOS state
    const isSosScreenActive = document.getElementById('scr-sos-active').classList.contains('active');
    const isCountdownActive = document.getElementById('scr-countdown').classList.contains('active');
    if (isSosScreenActive || isCountdownActive) return;

    // Heart Rate: 68-75 bpm offset around baseline
    const hrOffset = Math.floor(Math.random() * 3) - 1; // -1, 0, 1
    currentVitals.heartRate = Math.max(40, Math.min(180, baselineVitals.heartRate + hrOffset));
    const sliderHr = document.getElementById('slider-hr');
    if (sliderHr) sliderHr.value = currentVitals.heartRate;
    const valHr = document.getElementById('val-hr');
    if (valHr) valHr.innerText = currentVitals.heartRate;

    // SpO2: 97-99% offset around baseline
    const spo2Offset = Math.floor(Math.random() * 3) - 1; // -1, 0, 1
    currentVitals.spo2 = Math.max(70, Math.min(100, baselineVitals.spo2 + spo2Offset));
    const sliderSpo2 = document.getElementById('slider-spo2');
    if (sliderSpo2) sliderSpo2.value = currentVitals.spo2;
    const valSpo2 = document.getElementById('val-spo2');
    if (valSpo2) valSpo2.innerText = currentVitals.spo2;

    // BP: Systolic offset around baseline
    const bpSysOffset = Math.floor(Math.random() * 5) - 2; // -2 to 2
    currentVitals.bpSystolic = Math.max(90, Math.min(180, baselineVitals.bpSystolic + bpSysOffset));
    const sliderBp = document.getElementById('slider-bpsystolic');
    if (sliderBp) sliderBp.value = currentVitals.bpSystolic;
    const valBp = document.getElementById('val-bpsystolic');
    if (valBp) valBp.innerText = currentVitals.bpSystolic;

    // BP: Diastolic offset around baseline
    const bpDiaOffset = Math.floor(Math.random() * 3) - 1; // -1 to 1
    currentVitals.bpDiastolic = Math.max(60, Math.min(110, baselineVitals.bpDiastolic + bpDiaOffset));

    // Temp: +/- 0.2 offset around baseline
    const tempOffset = (Math.random() * 0.4 - 0.2);
    currentVitals.temp = parseFloat(Math.max(95, Math.min(105, parseFloat(baselineVitals.temp) + tempOffset))).toFixed(1);
    const sliderTemp = document.getElementById('slider-temp');
    if (sliderTemp) sliderTemp.value = currentVitals.temp;
    const valTemp = document.getElementById('val-temp');
    if (valTemp) valTemp.innerText = currentVitals.temp;

    // Respiratory Rate: +/- 1 offset around baseline
    const rrOffset = Math.floor(Math.random() * 3) - 1;
    currentVitals.respRate = Math.max(8, Math.min(30, baselineVitals.respRate + rrOffset));
    const sliderResprate = document.getElementById('slider-resprate');
    if (sliderResprate) sliderResprate.value = currentVitals.respRate;
    const valResprate = document.getElementById('val-resprate');
    if (valResprate) valResprate.innerText = currentVitals.respRate;

    // Refresh UI & Sync
    updateVitalsUI();
    syncVitals();
  }, 4000);
}
