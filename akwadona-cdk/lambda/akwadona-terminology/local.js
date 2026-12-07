'use strict';
/**
 * Local synonym table (2026-11-30) — Akwadona's own wording, not catalogue
 * content. Maps abbreviations clinicians type (UK / Gulf / everyday usage) to
 * words that appear in the official names. Keys and values are lower-case,
 * punctuation replaced by spaces ("U&E" → "u e"). Several targets = search all.
 * Hospitals can ask for additions; keep entries unambiguous.
 */
module.exports = {
    loinc: {
        'fbc': 'cbc', 'full blood count': 'cbc', 'complete blood count': 'cbc', 'blood count': 'cbc',
        'lft': 'hepatic function', 'lfts': 'hepatic function', 'liver function': 'hepatic function',
        'liver function test': 'hepatic function', 'liver function tests': 'hepatic function',
        'kft': 'renal function', 'rft': 'renal function', 'u e': 'renal function', 'ue': 'renal function',
        'kidney function': 'renal function', 'renal profile': 'renal function',
        'bmp': 'basic metabolic', 'cmp': 'comprehensive metabolic',
        'tft': ['free t4 and tsh', 'thyrotropin'], 'thyroid function': ['free t4 and tsh', 'thyrotropin'],
        'a1c': 'hemoglobin a1c', 'hba1c': 'hemoglobin a1c',
        'crp': 'c reactive protein', 'esr': 'erythrocyte sedimentation rate',
        'blood culture': 'bacteria identified in blood by culture',
        'urine culture': 'bacteria identified in urine by culture',
        'pt': 'prothrombin time', 'inr': 'inr', 'pt inr': ['prothrombin time', 'inr'], 'aptt': 'aptt',
        'ua': 'urinalysis', 'urine analysis': 'urinalysis', 'urine routine': 'urinalysis',
        'lipid profile': 'lipid panel', 'cholesterol panel': 'lipid panel',
        'vit d': 'vitamin d', 'vitamin d3': 'vitamin d', 'b12': 'cobalamin'
    },
    icd10: {
        'htn': 'hypertension', 'high blood pressure': 'hypertension',
        'dm': 'diabetes mellitus', 'dm2': 'type 2 diabetes', 't2dm': 'type 2 diabetes',
        'dm1': 'type 1 diabetes', 't1dm': 'type 1 diabetes',
        'uri': 'acute upper respiratory infection', 'urti': 'acute upper respiratory infection',
        'uti': 'urinary tract infection', 'gerd': 'gastro esophageal reflux', 'gord': 'gastro esophageal reflux',
        'copd': 'chronic obstructive pulmonary', 'ckd': 'chronic kidney disease',
        'mi': 'myocardial infarction', 'stemi': 'st elevation', 'cad': 'atherosclerotic heart disease',
        'ihd': 'ischemic heart disease', 'chf': 'heart failure', 'af': 'atrial fibrillation', 'afib': 'atrial fibrillation',
        'tb': 'tuberculosis', 'dvt': 'deep vein thrombosis', 'pe': 'pulmonary embolism', 'cva': 'cerebral infarction',
        'flu': 'influenza', 'covid': 'covid 19', 'gastro': 'gastroenteritis', 'ibs': 'irritable bowel'
    }
};
