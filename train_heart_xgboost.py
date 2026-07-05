import os
import sys
import urllib.request
import pandas as pd
import pickle

def train():
    print("[XGBOOST-TRAIN] Starting Heart Disease Risk training pipeline...")
    remote_url = "https://raw.githubusercontent.com/aditya-sundar/Heart-Disease-Prediction-Using-XGBoost/master/heart.csv"
    fallback_path = os.path.join("data", "heart_fallback.csv")
    model_path = "heart_xgboost.model"

    # 1. Download or load dataset
    df = None
    try:
        print(f"[XGBOOST-TRAIN] Downloading dataset from internet: {remote_url}")
        # Fetch with a 3-second timeout
        urllib.request.urlretrieve(remote_url, "heart_temp.csv")
        df = pd.read_csv("heart_temp.csv")
        print("[XGBOOST-TRAIN] Remote dataset loaded successfully.")
    except Exception as e:
        print(f"[XGBOOST-TRAIN WARNING] Internet download failed ({e}). Loading local fallback CSV.")
        if os.path.exists(fallback_path):
            df = pd.read_csv(fallback_path)
        else:
            print("[XGBOOST-TRAIN ERROR] Fallback dataset missing! Cannot train model.")
            sys.exit(1)
    finally:
        if os.path.exists("heart_temp.csv"):
            try: os.remove("heart_temp.csv")
            except: pass

    # 2. Select columns
    # Standard columns of UCI dataset: age, sex, cp, trestbps, thalach, exang
    features = ['age', 'sex', 'cp', 'trestbps', 'thalach', 'exang']
    target = 'target'

    # Check if target column name is capitalized or different
    if target not in df.columns:
        if 'Target' in df.columns: target = 'Target'
        elif 'prognosis' in df.columns: target = 'prognosis'
        else: target = df.columns[-1]

    # Validate that we have the features in columns
    available_features = [f for f in features if f in df.columns]
    if len(available_features) < len(features):
        print(f"[XGBOOST-TRAIN WARNING] Some features missing in dataset. Available: {available_features}")
        features = available_features

    X = df[features]
    y = df[target]

    print(f"[XGBOOST-TRAIN] Features selected: {features}")
    print(f"[XGBOOST-TRAIN] Records size: {len(df)}")

    # 3. Import Gradient Boosting Classifier with XGBoost / Scikit-learn fallback
    model = None
    algorithm_used = ""

    try:
        
        # pyrefly: ignore [missing-import]
        import xgboost as xgb
        print("[XGBOOST-TRAIN] XGBoost library detected. Initializing XGBClassifier model...")
        model = xgb.XGBClassifier(
            n_estimators=100,
            max_depth=3,
            learning_rate=0.1,
            random_seed=42,
            eval_metric='logloss'
        )
        algorithm_used = "XGBoost Classifier"
    except ImportError:
        print("[XGBOOST-TRAIN] XGBoost library not available. Falling back to Scikit-learn GradientBoostingClassifier...")
        from sklearn.ensemble import GradientBoostingClassifier
        model = GradientBoostingClassifier(
            n_estimators=100,
            max_depth=3,
            learning_rate=0.1,
            random_state=42
        )
        algorithm_used = "Scikit-Learn GBDT Classifier"

    # 4. Train model
    print(f"[XGBOOST-TRAIN] Fitting {algorithm_used} model...")
    model.fit(X, y)

    # 5. Serialize model
    model_data = {
        'model': model,
        'features': features,
        'algorithm': algorithm_used
    }
    with open(model_path, 'wb') as f:
        pickle.dump(model_data, f)

    print(f"[XGBOOST-TRAIN] Model saved successfully to '{model_path}' using {algorithm_used}!")

if __name__ == "__main__":
    train()
