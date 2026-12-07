/**
 * Vital-sign definitions (2026-11-30). One place for every vital: label, unit,
 * example value, the HARD limits the server accepts, and an adult reference
 * range used only to FLAG a value (never to block it).
 *
 * - Hard limits (min/max) mirror akwadona-examinations validateSection() — a
 *   value outside them is physiologically implausible and is refused.
 * - Reference ranges are typical resting ADULT values. Children, pregnancy,
 *   athletes, altitude, etc. differ: the flag is a prompt to look again, the
 *   clinician decides.
 * - Values are stored as numbers in SI / clinical units (as in FHIR/LOINC vital
 *   signs), one field each. Blood pressure 120/80 = systolic 120, diastolic 80.
 */
export type VitalKey =
    | 'systolic' | 'diastolic' | 'heartRate' | 'temperature' | 'oxygenSaturation'
    | 'respiratoryRate' | 'weight' | 'height' | 'painScale';

export interface VitalDef {
    key: VitalKey;
    label: string;
    unit: string;
    /** Hard limits — same as the server. */
    min: number;
    max: number;
    /** Decimal places shown/accepted. */
    decimals: number;
    /** Example placeholder, e.g. "120". */
    example: string;
    /** Adult reference range [low, high] for flagging; null = no flag. */
    normal: [number, number] | null;
    /** Optional words for a high value (e.g. pain). */
    highLabel?: string;
}

export const VITAL_SIGNS: VitalDef[] = [
    { key: 'systolic',         label: 'Systolic BP',      unit: 'mmHg',      min: 50,  max: 300, decimals: 0, example: '120',  normal: [90, 139] },
    { key: 'diastolic',        label: 'Diastolic BP',     unit: 'mmHg',      min: 30,  max: 200, decimals: 0, example: '80',   normal: [60, 89] },
    { key: 'heartRate',        label: 'Heart rate',       unit: 'bpm',       min: 20,  max: 300, decimals: 0, example: '72',   normal: [60, 100] },
    { key: 'temperature',      label: 'Temperature',      unit: '°C',        min: 30,  max: 45,  decimals: 1, example: '37.0', normal: [36.0, 37.9] },
    { key: 'oxygenSaturation', label: 'O₂ saturation',    unit: '%',         min: 50,  max: 100, decimals: 0, example: '98',   normal: [95, 100] },
    { key: 'respiratoryRate',  label: 'Respiratory rate', unit: 'breaths/min', min: 4, max: 60,  decimals: 0, example: '16',   normal: [12, 20] },
    { key: 'weight',           label: 'Weight',           unit: 'kg',        min: 0.5, max: 500, decimals: 1, example: '70.5', normal: null },
    { key: 'height',           label: 'Height',           unit: 'cm',        min: 30,  max: 250, decimals: 0, example: '175',  normal: null },
    { key: 'painScale',        label: 'Pain score',       unit: '0–10',      min: 0,   max: 10,  decimals: 0, example: '3',    normal: [0, 6], highLabel: 'Severe' }
];

export type VitalFlag = 'low' | 'high' | null;

/** 'low' / 'high' against the adult reference range, or null (normal / empty / no range). */
export function vitalFlag(def: VitalDef, value: number | null | undefined): VitalFlag {
    if (value === null || value === undefined || !def.normal) return null;
    if (value < def.normal[0]) return 'low';
    if (value > def.normal[1]) return 'high';
    return null;
}

/** Blocking problems before save (mirrors the server). Empty list = OK. */
export function vitalErrors(vs: Partial<Record<VitalKey, number | null>>): string[] {
    const errors: string[] = [];
    for (const d of VITAL_SIGNS) {
        const v = vs[d.key];
        if (v === null || v === undefined) continue;
        if (v < d.min || v > d.max) errors.push(`${d.label} must be ${d.min}–${d.max} ${d.unit}.`);
    }
    const s = vs.systolic, di = vs.diastolic;
    if ((s == null) !== (di == null)) errors.push('Enter both systolic and diastolic blood pressure, or neither.');
    if (s != null && di != null && di >= s) errors.push('Diastolic BP must be lower than systolic BP.');
    if (VITAL_SIGNS.every((d) => vs[d.key] === null || vs[d.key] === undefined)) errors.push('Enter at least one vital sign.');
    return errors;
}
