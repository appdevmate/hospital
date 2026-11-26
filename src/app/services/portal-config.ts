/**
 * Patient portal sign-in settings (AKW-FS-03 §16a).
 *
 * `clientId` is the app client of the PATIENT user pool — not the staff pool.
 * It is not a secret (it is in every browser that opens the portal). After a
 * rebuild, scripts/recover.ps1 writes the new value here from the stack output
 * `PatientClientId`.
 */
export const PORTAL_CONFIG = {
    region: 'us-east-1',
    clientId: 'gv7ebaaotma76iekeg80uvao6'
};
