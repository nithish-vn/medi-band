const fs = require('fs');
const https = require('https');
const path = require('path');

// Model storage
let model = {
  priors: {},         // P(Disease)
  conds: {},          // P(Symptom | Disease)
  symptomsList: [],   // list of symptoms columns
  diseases: []        // list of classes
};

// Prescription mappings
const rxMapping = {
  'Influenza': { rx: 'Tamiflu', dosage: '75mg once daily' },
  'Hypertension': { rx: 'Lisinopril', dosage: '10mg once daily' },
  'Heart attack': { rx: 'Aspirin', dosage: '81mg once daily' },
  'Diabetes ': { rx: 'Metformin', dosage: '500mg twice daily' },
  'Diabetes': { rx: 'Metformin', dosage: '500mg twice daily' },
  'Common Cold': { rx: 'Vitamin C + Zinc', dosage: 'once daily' },
  'Malaria': { rx: 'Chloroquine', dosage: '500mg weekly' },
  'Typhoid': { rx: 'Ciprofloxacin', dosage: '500mg twice daily' },
  'Allergy': { rx: 'Cetirizine', dosage: '10mg once daily' },
  'GERD': { rx: 'Omeprazole', dosage: '20mg once daily' },
  'Bronchial Asthma': { rx: 'Albuterol Inhaler', dosage: 'As needed' },
  'Pneumonia': { rx: 'Amoxicillin', dosage: '500mg three times daily' },
  'Arthritis': { rx: 'Ibuprofen', dosage: '400mg twice daily' },
  'Urinary tract infection': { rx: 'Nitrofurantoin', dosage: '100mg twice daily' }
};

// Default safe prescription
const defaultRx = { rx: 'Rest & Hydration support', dosage: 'Take plenty of fluids' };

// Map Patient App checklist checkboxes to CSV headers
const symptomMapper = {
  'fever': ['high_fever', 'mild_fever', 'Fever'],
  'cough': ['cough', 'Cough'],
  'fatigue': ['fatigue', 'Fatigue'],
  'chest_pain': ['chest_pain', 'ChestPain'],
  'breathless': ['breathlessness', 'Breathless'],
  'headache': ['headache', 'Headache'],
  'thirst': ['polyuria', 'Thirst'],
  'dizziness': ['dizziness', 'Dizziness']
};

// Fetch dataset from public internet URL
function downloadDataset(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`Failed to download: Status Code ${res.statusCode}`));
        return;
      }
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
    }).on('error', err => reject(err));
  });
}

// Custom CSV Parser that handles basic CSV strings
function parseCSV(csvText) {
  const lines = csvText.split(/\r?\n/).filter(line => line.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };

  const headers = lines[0].split(',').map(h => h.trim().replace(/^"|"$/g, ''));
  const rows = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map(c => c.trim().replace(/^"|"$/g, ''));
    if (cols.length === headers.length) {
      rows.push(cols);
    }
  }

  return { headers, rows };
}

// Training pipeline
async function trainModel() {
  console.log('[ML Classifier] Initializing training pipeline...');
  const remoteUrl = 'https://raw.githubusercontent.com/anujdutt9/Disease-Prediction-from-Symptoms/master/dataset/training_data.csv';
  const localFallbackPath = path.join(__dirname, 'data', 'symptom_dataset.csv');

  let csvContent = '';
  let isLocal = false;

  try {
    // Attempt remote dataset download
    console.log(`[ML] Fetching remote dataset: ${remoteUrl}`);
    csvContent = await Promise.race([
      downloadDataset(remoteUrl),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Download timeout')), 4000))
    ]);
    console.log('[ML] Remote dataset downloaded successfully.');
  } catch (err) {
    console.log(`[ML WARNING] Remote download failed (${err.message}). Using local fallback CSV.`);
    csvContent = fs.readFileSync(localFallbackPath, 'utf8');
    isLocal = true;
  }

  const { headers, rows } = parseCSV(csvContent);
  if (headers.length === 0 || rows.length === 0) {
    console.error('[ML ERROR] Failed to parse symptom CSV training data.');
    return false;
  }

  // Identify label column (prognosis or Disease)
  let labelColIndex = headers.indexOf('prognosis');
  if (labelColIndex === -1) {
    labelColIndex = headers.indexOf('Disease');
  }

  if (labelColIndex === -1) {
    console.error('[ML ERROR] Classification label column not found in training dataset.');
    return false;
  }

  // Build list of symptom column indices
  const symptomsList = [];
  headers.forEach((h, index) => {
    if (index !== labelColIndex) {
      symptomsList.push({ name: h, index });
    }
  });

  model.symptomsList = symptomsList;

  // Initialize counting variables
  const classCounts = {};
  const featureConditionalCounts = {}; // disease -> symptom -> count
  let totalRecords = rows.length;

  rows.forEach(row => {
    const disease = row[labelColIndex];
    classCounts[disease] = (classCounts[disease] || 0) + 1;

    if (!featureConditionalCounts[disease]) {
      featureConditionalCounts[disease] = {};
    }

    symptomsList.forEach(sym => {
      const isPresent = parseInt(row[sym.index]) === 1;
      if (isPresent) {
        featureConditionalCounts[disease][sym.name] = (featureConditionalCounts[disease][sym.name] || 0) + 1;
      }
    });
  });

  // Compute probability parameters
  model.diseases = Object.keys(classCounts);
  
  // 1. Compute Class Priors P(C)
  model.priors = {};
  model.diseases.forEach(d => {
    model.priors[d] = classCounts[d] / totalRecords;
  });

  // 2. Compute Conditional Probabilities P(Symptom | Disease) using Laplace Smoothing
  model.conds = {};
  model.diseases.forEach(d => {
    model.conds[d] = {};
    const diseaseCount = classCounts[d];

    symptomsList.forEach(sym => {
      const symCount = featureConditionalCounts[d][sym.name] || 0;
      model.conds[d][sym.name] = (symCount + 1) / (diseaseCount + 2);
    });
  });

  console.log(`[ML] Model trained successfully on ${totalRecords} records. Detected ${model.diseases.length} diseases.`);
  return true;
}

// Prediction function
function predictDisease(selectedSymptoms) {
  if (model.diseases.length === 0) {
    return {
      condition: 'Unknown (Model Untrained)',
      confidence: '0%',
      medication: defaultRx.rx,
      dosage: defaultRx.dosage
    };
  }

  // Map the selected inputs to active features in our model
  const activeFeatures = {};
  model.symptomsList.forEach(sym => {
    activeFeatures[sym.name] = false;
  });

  selectedSymptoms.forEach(s => {
    const csvHeaders = symptomMapper[s.toLowerCase()];
    if (csvHeaders) {
      csvHeaders.forEach(header => {
        if (activeFeatures[header] !== undefined) {
          activeFeatures[header] = true;
        }
      });
    }
  });

  // Calculate posterior log score for each class
  const classScores = {};
  model.diseases.forEach(d => {
    let score = Math.log(model.priors[d]);

    model.symptomsList.forEach(sym => {
      const pCond = model.conds[d][sym.name];
      if (activeFeatures[sym.name]) {
        score += Math.log(pCond);
      } else {
        score += Math.log(1 - pCond);
      }
    });

    classScores[d] = score;
  });

  // Find predicted class (argmax)
  let bestDisease = null;
  let maxScore = -Infinity;
  model.diseases.forEach(d => {
    if (classScores[d] > maxScore) {
      maxScore = classScores[d];
      bestDisease = d;
    }
  });

  // Normalize scores to compute a relative confidence score %
  let sumExp = 0;
  model.diseases.forEach(d => {
    sumExp += Math.exp(classScores[d] - maxScore);
  });
  
  const prob = 1 / sumExp; 
  const confidence = Math.round(prob * 100);

  // Retrieve matching prescription
  const rxInfo = rxMapping[bestDisease] || defaultRx;

  return {
    condition: bestDisease,
    confidence: `${confidence}%`,
    medication: rxInfo.rx,
    dosage: rxInfo.dosage
  };
}

module.exports = {
  trainModel,
  predictDisease
};
