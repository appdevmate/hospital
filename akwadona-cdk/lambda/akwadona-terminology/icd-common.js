'use strict';
/**
 * Common diagnoses (2026-11-30): everyday outpatient / primary-care ICD-10-CM codes,
 * listed most common first. ICD-10-CM has no usage data, so without this list a
 * search for "fever" ranks rare names ("Q fever") above "Fever, unspecified".
 * Matching codes rank first inside the same match quality. Akwadona's own selection;
 * every code was checked against the FY2027 file (terminology tests re-check it).
 * Later: replace with each hospital's real usage counts.
 */
module.exports = [
    'R50.9', 'J18.9', 'I10', 'E11.9', 'J06.9', 'N39.0', 'K21.9', 'J45.909', 'E78.5', 'M54.50',
    'R51.9', 'K59.00', 'J02.9', 'A09', 'R05.9', 'R10.9', 'F41.9', 'F32.A', 'E66.9', 'D64.9',
    'J20.9', 'J01.90', 'H66.90', 'L03.90', 'B34.9', 'R11.2', 'K52.9', 'M79.10', 'R07.9', 'R42',
    'Z00.00', 'Z23', 'I48.91', 'I25.10', 'I50.9', 'J44.9', 'N18.9', 'E03.9', 'E55.9', 'M17.9',
    'G43.909', 'R53.83', 'K29.70', 'J30.9', 'L30.9', 'H10.9', 'N94.6', 'O80', 'Z34.90', 'R31.9',
    'E87.6', 'E86.0', 'K35.80', 'N20.0', 'S93.409A', 'S61.409A', 'T78.40XA', 'U07.1', 'J11.1', 'A08.4',
    'B97.89', 'M25.50', 'M54.2', 'G44.209', 'R06.02', 'R00.0', 'E11.65', 'E78.00', 'I11.9', 'I48.0'
];
