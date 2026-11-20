import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { Config } from '@/services/config';

/**
 * One HTTP client for every module-kit module (outpatient, notifications, …).
 * The back end exposes the same five calls for each entity, so the screen
 * code never needs a per-module service.
 *
 *   GET    /<module>/<entity>                 list   (query parameters = filters)
 *   POST   /<module>/<entity>                 create
 *   GET    /<module>/<entity>/<id>            read one
 *   PATCH  /<module>/<entity>/<id>            update
 *   DELETE /<module>/<entity>/<id>            soft delete
 *   POST   /<module>/<entity>/<id>/<action>   workflow step (send, accept, approve, …)
 */
@Injectable({ providedIn: 'root' })
export class ModuleApiService {
    private http = inject(HttpClient);

    private headers(idempotent = false): HttpHeaders {
        const jwt = sessionStorage.getItem('accessToken') || '';
        let h = new HttpHeaders({ Authorization: `Bearer ${jwt}` });
        // The server stores the answer for 24 h under this key, so a double
        // click or a retry on a bad network never creates the row twice.
        if (idempotent) h = h.set('X-Client-Request-Id', crypto.randomUUID());
        return h;
    }

    private url(...parts: string[]): string {
        return [Config.getBaseUrl(), ...parts.map((p) => encodeURIComponent(p))].join('/');
    }

    list<T = any>(module: string, entity: string, filters: Record<string, any> = {}): Observable<T[]> {
        let params = new HttpParams();
        for (const [k, v] of Object.entries(filters)) {
            if (v !== null && v !== undefined && v !== '') params = params.set(k, String(v));
        }
        return this.http.get<T[]>(this.url(module, entity), { headers: this.headers(), params });
    }

    get<T = any>(module: string, entity: string, id: string): Observable<T> {
        return this.http.get<T>(this.url(module, entity, id), { headers: this.headers() });
    }

    create<T = any>(module: string, entity: string, body: Record<string, any>): Observable<T> {
        return this.http.post<T>(this.url(module, entity), body, { headers: this.headers(true) });
    }

    update<T = any>(module: string, entity: string, id: string, body: Record<string, any>): Observable<T> {
        return this.http.patch<T>(this.url(module, entity, id), body, { headers: this.headers() });
    }

    remove(module: string, entity: string, id: string): Observable<any> {
        return this.http.delete(this.url(module, entity, id), { headers: this.headers() });
    }

    action<T = any>(module: string, entity: string, id: string, action: string, body: Record<string, any> = {}): Observable<T> {
        // Idempotent too: a payment or a stock issue replayed by the offline queue must act once.
        return this.http.post<T>(this.url(module, entity, id, action), body, { headers: this.headers(true) });
    }

    /** Custom read route, e.g. custom('outpatient', 'summary') or custom('notifications', 'inbox'). */
    custom<T = any>(module: string, path: string): Observable<T> {
        return this.http.get<T>(this.url(module, ...path.split('/')), { headers: this.headers() });
    }

    /** Custom read route with query parameters, e.g. customQuery('reports', 'activity', { from: '2026-11-01', to: '2026-11-30' }). */
    customQuery<T = any>(module: string, path: string, query: Record<string, any>): Observable<T> {
        let params = new HttpParams();
        for (const [k, v] of Object.entries(query)) if (v !== null && v !== undefined && v !== '') params = params.set(k, String(v));
        return this.http.get<T>(this.url(module, ...path.split('/')), { headers: this.headers(), params });
    }

    /** Custom write route, e.g. customPost('notifications', 'read-all'). */
    customPost<T = any>(module: string, path: string, body: Record<string, any> = {}): Observable<T> {
        return this.http.post<T>(this.url(module, ...path.split('/')), body, { headers: this.headers() });
    }

    customPatch<T = any>(module: string, path: string, body: Record<string, any> = {}): Observable<T> {
        return this.http.patch<T>(this.url(module, ...path.split('/')), body, { headers: this.headers() });
    }
}
