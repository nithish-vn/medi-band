const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const mlClassifier = require('./ml_classifier');
const gbdtClassifier = require('./gbdt_classifier');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_PATH = path.join(__dirname, 'data', 'database.json');

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Helper to read database
function readDB() {
  try {
    const data = fs.readFileSync(DB_PATH, 'utf8');
    return JSON.parse(data);
  } catch (err) {
    console.error("Error reading database file, using fallback empty template", err);
    return {
      users: {},
      profile: {},
      medications: [],
      healthData: [],
      location: { lat: 37.7749, lng: -122.4194, safeZone: { lat: 37.7749, lng: -122.4194, radius: 500, enabled: true } },
      alerts: []
    };
  }
}

// Helper to write database
function writeDB(data) {
  try {
    fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    console.error("Error writing database file", err);
  }
}

// --- API ENDPOINTS ---

// Auth Register
app.post('/api/auth/register', (req, res) => {
  const { username, password, email, phone } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: "Username and password are required" });
  }

  const db = readDB();
  const trimmedUsername = username.trim();
  const foundUserKey = Object.keys(db.users).find(key => key.toLowerCase() === trimmedUsername.toLowerCase());

  if (foundUserKey) {
    return res.status(400).json({ error: "Username already exists" });
  }

  // Simulate OTP Verification code
  const generatedOTP = Math.floor(100000 + Math.random() * 900000).toString();
  console.log(`[SIMULATED SMS/OTP] Sent to phone ${phone}: "Your MediApp OTP is ${generatedOTP}"`);

  db.users[trimmedUsername] = { username: trimmedUsername, password, email, phone };
  writeDB(db);

  res.json({ message: "Registration successful. OTP sent.", otp: generatedOTP });
});

// Auth Login
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body;
  const db = readDB();

  const trimmedUsername = username ? username.trim() : "";
  const foundUserKey = Object.keys(db.users).find(key => key.toLowerCase() === trimmedUsername.toLowerCase());

  if (foundUserKey && db.users[foundUserKey].password === password) {
    console.log(`[AUTH] User '${trimmedUsername}' successfully logged in.`);
    res.json({ success: true, message: "Login successful", username: foundUserKey });
  } else {
    console.log(`[AUTH] Failed login attempt for user '${trimmedUsername}'.`);
    res.status(401).json({ error: "Invalid username or password" });
  }
});

// Get/Update Medical Profile
app.get('/api/profile', (req, res) => {
  const db = readDB();
  res.json(db.profile);
});

app.post('/api/profile', (req, res) => {
  const db = readDB();
  db.profile = { ...db.profile, ...req.body };
  writeDB(db);
  console.log(`[DB] Profile updated for Patient: ${db.profile.name}`);
  res.json({ success: true, profile: db.profile });
});

// Get/Add Health Vitals Data
app.get('/api/health-data', (req, res) => {
  const db = readDB();
  res.json(db.healthData);
});

app.post('/api/health-data', (req, res) => {
  const db = readDB();
  const newReading = {
    date: new Date().toISOString().split('T')[0],
    ...req.body
  };

  // Append new health reading
  db.healthData.push(newReading);

  // Limit database size to last 30 logs for vitals to keep it tidy
  if (db.healthData.length > 30) {
    db.healthData.shift();
  }

  writeDB(db);
  console.log(`[DB] Vitals logged: HR=${newReading.heartRate} bpm, SpO2=${newReading.spo2}%, Temp=${newReading.temperature}°F`);
  res.json({ success: true, reading: newReading });
});

// Get/Add Medications
app.get('/api/medications', (req, res) => {
  const db = readDB();
  res.json(db.medications);
});

app.post('/api/medications', (req, res) => {
  const db = readDB();
  const newMed = {
    id: 'med-' + Date.now(),
    name: req.body.name,
    dosage: req.body.dosage,
    schedule: req.body.schedule,
    voiceReminder: req.body.voiceReminder || false,
    tracker: {}
  };

  db.medications.push(newMed);
  writeDB(db);
  console.log(`[DB] Medication added: ${newMed.name} ${newMed.dosage}`);
  res.json({ success: true, medication: newMed });
});

// Log Medication Doses (Compliance)
app.post('/api/medications/log', (req, res) => {
  const { medId, date, taken } = req.body;
  const db = readDB();

  const med = db.medications.find(m => m.id === medId);
  if (!med) {
    return res.status(404).json({ error: "Medication not found" });
  }

  if (!med.tracker) {
    med.tracker = {};
  }

  med.tracker[date] = taken;
  writeDB(db);
  console.log(`[DB] Medication compliance log: '${med.name}' was marked as [${taken ? 'TAKEN' : 'MISSED'}] on ${date}`);
  res.json({ success: true, medication: med });
});

// Get/Update Live Location
app.get('/api/location', (req, res) => {
  const db = readDB();
  res.json(db.location);
});

app.post('/api/location', (req, res) => {
  const db = readDB();
  if (req.body.lat && req.body.lng) {
    db.location.lat = req.body.lat;
    db.location.lng = req.body.lng;
  }
  if (req.body.safeZone) {
    db.location.safeZone = { ...db.location.safeZone, ...req.body.safeZone };
  }
  writeDB(db);

  // Calculate if Patient is outside safe zone
  if (db.location.safeZone.enabled) {
    const dist = getDistance(
      db.location.lat, db.location.lng,
      db.location.safeZone.lat, db.location.safeZone.lng
    );
    if (dist > db.location.safeZone.radius) {
      console.log(`[ALARM] SAFE ZONE BREACH! Patient is ${Math.round(dist)}m away from Safe Zone center.`);
    }
  }

  res.json({ success: true, location: db.location });
});

// Helper to calculate distance in meters (Haversine formula)
function getDistance(lat1, lon1, lat2, lon2) {
  const R = 6371e3; // meters
  const phi1 = lat1 * Math.PI / 180;
  const phi2 = lat2 * Math.PI / 180;
  const deltaPhi = (lat2 - lat1) * Math.PI / 180;
  const deltaLambda = (lon2 - lon1) * Math.PI / 180;

  const a = Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
    Math.cos(phi1) * Math.cos(phi2) *
    Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c; // in meters
}

// Get/Trigger SOS Alerts
app.get('/api/alerts', (req, res) => {
  const db = readDB();
  res.json(db.alerts);
});

app.post('/api/alerts', (req, res) => {
  const db = readDB();
  const alert = {
    id: 'alert-' + Date.now(),
    timestamp: new Date().toISOString(),
    type: req.body.type || 'SOS',
    status: 'ACTIVE',
    vitals: req.body.vitals || {},
    location: { lat: db.location.lat, lng: db.location.lng }
  };

  db.alerts.push(alert);
  writeDB(db);

  console.log(`\n======================================================`);
  console.log(`🚨 [CRITICAL ALERT] EMERGENCY SOS INITIATED! 🚨`);
  console.log(`Patient Name: ${db.profile.name}`);
  console.log(`Reported Location: Lat ${alert.location.lat}, Lng ${alert.location.lng}`);
  console.log(`Latest Vitals: HR=${alert.vitals.heartRate}bpm, SpO2=${alert.vitals.spo2}%`);
  console.log(`[NOTIFICATION SENT] Caregiver and emergency services dispatched!`);
  console.log(`======================================================\n`);

  res.json({ success: true, alert });
});

app.delete('/api/alerts', (req, res) => {
  const db = readDB();
  db.alerts = [];
  writeDB(db);
  console.log(`[DB] Emergency alerts cleared.`);
  res.json({ success: true, message: "Alerts cleared" });
});

// Machine Learning Symptom Diagnostic Endpoint
app.post('/api/diagnose', (req, res) => {
  const { symptoms } = req.body;
  if (!symptoms || !Array.isArray(symptoms)) {
    return res.status(400).json({ error: "Symptoms array is required" });
  }

  const result = mlClassifier.predictDisease(symptoms);
  res.json({
    success: true,
    condition: result.condition,
    confidence: result.confidence,
    medication: result.medication,
    dosage: result.dosage
  });
});

// Heart Disease Risk Prediction (Gradient Boosting Trees)
app.post('/api/heart-risk', (req, res) => {
  const { age, sex, cp, trestbps, thalach, exang } = req.body;

  const risk = gbdtClassifier.predictHeartRisk(
    parseFloat(age || 45),
    parseFloat(sex !== undefined ? sex : 1),
    parseFloat(cp || 0),
    parseFloat(trestbps || 120),
    parseFloat(thalach || 76),
    parseFloat(exang || 0)
  );

  res.json({
    success: true,
    heart_disease_risk: risk,
    algorithm: "Native GBDT (JavaScript)"
  });
});

// Fallback to client routing
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, async () => {
  console.log(`===================================================`);
  console.log(`🚀 MediApp Virtual Server running at http://localhost:${PORT}`);
  console.log(`📂 Serving virtual prototype simulation center...`);
  console.log(`===================================================`);

  // Asynchronously train our Naive Bayes ML model from dataset
  await mlClassifier.trainModel();

  // Asynchronously train our GBDT (XGBoost logic) Heart model from dataset
  await gbdtClassifier.trainHeartModel();


});
