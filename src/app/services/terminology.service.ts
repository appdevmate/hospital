import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { Observable, of } from 'rxjs';
import { map, shareReplay, tap } from 'rxjs/operators';
import { Config } from './config';

/** A code from the official catalogues (ICD-10-CM, LOINC) — see akwadona-terminology. */
export interface TermEntry {
    code: string;
    display: string;
    synonyms?: string[];
    unit?: string;
    ref?: string;
    rank?: number;
}

export interface CatalogInfo {
    catalog: 'icd10' | 'loinc';
    name: string;
    version: string;
    demo: boolean;
    count?: number;
    notice?: string;
}

export interface TermSearchResult {
    catalog: CatalogInfo;
    items: TermEntry[];
}

/**
 * Clinical code search (2026-11-30). Server-side catalogues replace the small
 * demo lists that were bundled into the page. Results are cached per query for
 * the session (the server also allows the browser to cache for an hour).
 */
@Injectable({ providedIn: 'root' })
export class TerminologyService {
    private http = inject(HttpClient);
    private memo = new Map<string, Observable<TermSearchResult>>();
    /** Last catalogue info seen per catalogue, for the "ICD-10-CM FY2027" label. */
    readonly info: Partial<Record<'icd10' | 'loinc', CatalogInfo>> = {};

    private headers(): HttpHeaders {
        const jwt = sessionStorage.getItem('accessToken') || '';
        return new HttpHeaders({ Authorization: `Bearer ${jwt}` });
    }

    search(catalog: 'icd10' | 'loinc', query: string, limit = 20): Observable<TermSearchResult> {
        const q = (query || '').trim().slice(0, 100);
        const key = `${catalog}|${q.toLowerCase()}|${limit}`;
        const hit = this.memo.get(key);
        if (hit) return hit;
        const params = new HttpParams().set('q', q).set('limit', String(limit));
        const req$ = this.http
            .get<TermSearchResult>(Config.buildUrl(`terminology/${catalog}`), { headers: this.headers(), params })
            .pipe(
                tap((r) => (this.info[catalog] = r.catalog)),
                shareReplay(1)
            );
        if (this.memo.size > 500) this.memo.clear();
        this.memo.set(key, req$);
        return req$;
    }

    /** Exact lookup (e.g. to validate a pasted code). */
    lookup(catalog: 'icd10' | 'loinc', code: string): Observable<TermEntry | null> {
        if (!code) return of(null);
        return this.http
            .get<{ item: TermEntry }>(Config.buildUrl(`terminology/${catalog}/${encodeURIComponent(code)}`), { headers: this.headers() })
            .pipe(map((r) => r.item || null));
    }
}
