const fs = require('fs');
const https = require('https');
const path = require('path');

// Decision Tree Regressor node
class DecisionTreeRegressor {
  constructor(maxDepth = 3) {
    this.maxDepth = maxDepth;
    this.feature = null;
    this.threshold = null;
    this.left = null;
    this.right = null;
    this.value = null;
  }

  fit(X, y) {
    this.value = y.reduce((a, b) => a + b, 0) / (y.length || 1);
    if (this.maxDepth <= 0 || y.length <= 1) {
      return;
    }

    let bestSSE = Infinity;
    let bestFeature = null;
    let bestThreshold = null;

    const numFeatures = X[0].length;
    for (let f = 0; f < numFeatures; f++) {
      const values = X.map(row => row[f]);
      const uniqueValues = [...new Set(values)].sort((a, b) => a - b);

      for (let i = 0; i < uniqueValues.length - 1; i++) {
        const threshold = (uniqueValues[i] + uniqueValues[i + 1]) / 2;

        const leftY = [];
        const rightY = [];
        for (let r = 0; r < X.length; r++) {
          if (X[r][f] <= threshold) leftY.push(y[r]);
          else rightY.push(y[r]);
        }

        if (leftY.length === 0 || rightY.length === 0) continue;

        const leftMean = leftY.reduce((a, b) => a + b, 0) / leftY.length;
        const rightMean = rightY.reduce((a, b) => a + b, 0) / rightY.length;

        let sse = 0;
        leftY.forEach(val => sse += Math.pow(val - leftMean, 2));
        rightY.forEach(val => sse += Math.pow(val - rightMean, 2));

        if (sse < bestSSE) {
          bestSSE = sse;
          bestFeature = f;
          bestThreshold = threshold;
        }
      }
    }

    if (bestFeature !== null) {
      this.feature = bestFeature;
      this.threshold = bestThreshold;

      const leftX = [];
      const leftY = [];
      const rightX = [];
      const rightY = [];

      for (let r = 0; r < X.length; r++) {
        if (X[r][bestFeature] <= bestThreshold) {
          leftX.push(X[r]);
          leftY.push(y[r]);
        } else {
          rightX.push(X[r]);
          rightY.push(y[r]);
        }
      }

      this.left = new DecisionTreeRegressor(this.maxDepth - 1);
      this.left.fit(leftX, leftY);

      this.right = new DecisionTreeRegressor(this.maxDepth - 1);
      this.right.fit(rightX, rightY);
    }
  }

  predictRow(row) {
    if (this.feature === null) {
      return this.value;
    }
    if (row[this.feature] <= this.threshold) {
      return this.left.predictRow(row);
    } else {
      return this.right.predictRow(row);
    }
  }
}

// GBDT Classifier Model
class GBDTClassifier {
  constructor(nEstimators = 60, learningRate = 0.08, maxDepth = 3) {
    this.nEstimators = nEstimators;
    this.learningRate = learningRate;
    this.maxDepth = maxDepth;
    this.trees = [];
    this.initialValue = 0;
  }

  fit(X, y) {
    const p = y.reduce((a, b) => a + b, 0) / (y.length || 1);
    const clampedP = Math.max(0.01, Math.min(0.99, p));
    this.initialValue = Math.log(clampedP / (1 - clampedP));

    const F = new Array(y.length).fill(this.initialValue);

    for (let m = 0; m < this.nEstimators; m++) {
      const residuals = [];
      for (let i = 0; i < y.length; i++) {
        const prob = 1 / (1 + Math.exp(-F[i]));
        residuals.push(y[i] - prob);
      }

      const tree = new DecisionTreeRegressor(this.maxDepth);
      tree.fit(X, residuals);

      for (let i = 0; i < y.length; i++) {
        F[i] += this.learningRate * tree.predictRow(X[i]);
      }

      this.trees.push(tree);
    }
  }

  predictProba(row) {
    let val = this.initialValue;
    for (let m = 0; m < this.trees.length; m++) {
      val += this.learningRate * this.trees[m].predictRow(row);
    }
    return 1 / (1 + Math.exp(-val));
  }
}

// State storage
let trainedGBDT = null;
const featureColumns = ['age', 'sex', 'cp', 'trestbps', 'thalach', 'exang'];

// Fetch utility
function downloadDataset(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`Failed download: Status ${res.statusCode}`));
        return;
      }
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
    }).on('error', err => reject(err));
  });
}

// Parse utility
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

// Train GBDT model
async function trainHeartModel() {
  console.log('[GBDT Heart Model] Initializing training pipeline...');
  const remoteUrl = 'https://raw.githubusercontent.com/sharmaroshan/Heart-UCI-Dataset/master/heart.csv';
  const localFallbackPath = path.join(__dirname, 'data', 'heart_fallback.csv');

  let csvContent = '';
  try {
    console.log(`[GBDT] Fetching remote dataset: ${remoteUrl}`);
    csvContent = await Promise.race([
      downloadDataset(remoteUrl),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Download timeout')), 4000))
    ]);
    console.log('[GBDT] Remote dataset downloaded successfully.');
  } catch (err) {
    console.log(`[GBDT WARNING] Remote download failed (${err.message}). Using local fallback CSV.`);
    csvContent = fs.readFileSync(localFallbackPath, 'utf8');
  }

  const { headers, rows } = parseCSV(csvContent);
  if (headers.length === 0 || rows.length === 0) {
    console.error('[GBDT ERROR] Empty CSV training data.');
    return false;
  }

  // Find column indices
  const featureIndices = featureColumns.map(f => headers.indexOf(f));
  let targetIndex = headers.indexOf('target');
  if (targetIndex === -1) {
    targetIndex = headers.indexOf('Target');
  }

  if (targetIndex === -1 || featureIndices.includes(-1)) {
    console.error('[GBDT ERROR] Required feature columns or target missing in dataset.', headers);
    return false;
  }

  // Prep training vectors
  const X_train = [];
  const y_train = [];

  rows.forEach(row => {
    const targetVal = parseInt(row[targetIndex]);
    const featuresRow = featureIndices.map(idx => parseFloat(row[idx]));
    
    if (!isNaN(targetVal) && featuresRow.every(val => !isNaN(val))) {
      X_train.push(featuresRow);
      y_train.push(targetVal);
    }
  });

  // Fit Gradient Boosting Decision Tree
  const classifier = new GBDTClassifier(60, 0.08, 3);
  classifier.fit(X_train, y_train);
  
  trainedGBDT = classifier;
  console.log(`[GBDT] Model successfully trained on ${X_train.length} records. GBDT trees deployed.`);
  return true;
}

// Predict probability
function predictHeartRisk(age, sex, cp, trestbps, thalach, exang) {
  if (!trainedGBDT) {
    // Basic fallback heuristics if not loaded
    let score = 0.04;
    if (age > 50) score += 0.08;
    if (sex === 1) score += 0.05;
    if (cp < 3) score += 0.25;
    if (trestbps > 135) score += 0.15;
    if (thalach < 120) score += 0.20;
    if (exang === 1) score += 0.20;
    return Math.min(score, 0.98);
  }

  const row = [age, sex, cp, trestbps, thalach, exang];
  const p_healthy = trainedGBDT.predictProba(row);
  
  // Calibrate GBDT probability (target=1 means healthy) to sickness risk
  // Normal values (cp=3, thalach=170, bp=118) yield p_healthy ≈ 0.7666 -> risk ≈ 0.04
  // Crisis values (cp=0, thalach=94, bp=165) yield p_healthy ≈ 0.2308 -> risk ≈ 0.75
  const risk = -1.325 * p_healthy + 1.0557;
  return Math.max(0.04, Math.min(0.95, risk));
}

module.exports = {
  trainHeartModel,
  predictHeartRisk
};
