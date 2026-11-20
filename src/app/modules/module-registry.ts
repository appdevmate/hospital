import { UserRole } from '@/services/auth.service';
import { ModuleConfig } from '@/components/module-page/module-config';
import { OUTPATIENT_CONFIG } from './outpatient.config';
import { INPATIENT_CONFIG } from './inpatient.config';
import { NURSING_CONFIG } from './nursing.config';
import { EMERGENCY_CONFIG } from './emergency.config';
import { SURGERY_CONFIG } from './surgery.config';
import { LABORATORY_CONFIG } from './laboratory.config';
import { RADIOLOGY_CONFIG } from './radiology.config';
import { BILLING_CONFIG } from './billing.config';
import { INSURANCE_CONFIG } from './insurance.config';
import { INVENTORY_CONFIG } from './inventory.config';
import { HR_CONFIG } from './hr.config';
import { FORMS_CONFIG } from './forms.config';
import { PORTAL_ADMIN_CONFIG } from './portal-admin.config';

/**
 * The one list of module-kit pages (ADR-017).
 *
 * The router (src/app.routes.ts) builds a route for every entry and the side
 * menu (app.menu.ts) shows the entries the signed-in role may open. To add a
 * module to the application: write its config file, add one line here, and add
 * the `menu.<key>` text to the six files in public/i18n/.
 *
 * `roles` only decides what is SHOWN. The server checks every call again.
 */
export interface ModulePage {
    /** URL path, e.g. 'outpatient' → /outpatient */
    path: string;
    /** Translation key of the menu label and breadcrumb. */
    menuKey: string;
    icon: string;
    /** The screen description for the generic module page. Left out for a page that has its own component (`load`). */
    config?: ModuleConfig;
    /** A page with its own component instead of the generic module page (e.g. Reports). */
    load?: () => Promise<any>;
    roles: UserRole[];
}

const ADMIN: UserRole[] = ['admin', 'developer'];

export const MODULE_PAGES: ModulePage[] = [
    { path: 'outpatient', menuKey: 'menu.outpatient', icon: 'pi pi-users',     config: OUTPATIENT_CONFIG, roles: [...ADMIN, 'doctor', 'nurse', 'reception'] },
    { path: 'inpatient',  menuKey: 'menu.inpatient',  icon: 'pi pi-building',  config: INPATIENT_CONFIG,  roles: [...ADMIN, 'doctor', 'nurse', 'reception'] },
    { path: 'nursing',    menuKey: 'menu.nursing',    icon: 'pi pi-heart',     config: NURSING_CONFIG,    roles: [...ADMIN, 'doctor', 'nurse'] },
    { path: 'emergency',  menuKey: 'menu.emergency',  icon: 'pi pi-bolt',      config: EMERGENCY_CONFIG,  roles: [...ADMIN, 'doctor', 'nurse', 'reception'] },
    { path: 'surgery',    menuKey: 'menu.surgery',    icon: 'pi pi-briefcase', config: SURGERY_CONFIG,    roles: [...ADMIN, 'doctor', 'nurse'] },
    { path: 'laboratory', menuKey: 'menu.laboratory', icon: 'pi pi-filter',    config: LABORATORY_CONFIG, roles: [...ADMIN, 'doctor', 'nurse', 'labtech'] },
    { path: 'radiology',  menuKey: 'menu.radiology',  icon: 'pi pi-image',     config: RADIOLOGY_CONFIG,  roles: [...ADMIN, 'doctor', 'nurse', 'radiologist', 'reception'] },
    { path: 'billing',    menuKey: 'menu.billing',    icon: 'pi pi-receipt',   config: BILLING_CONFIG,    roles: [...ADMIN, 'billing', 'reception'] },
    { path: 'insurance',  menuKey: 'menu.insurance',  icon: 'pi pi-shield',    config: INSURANCE_CONFIG,  roles: [...ADMIN, 'billing', 'reception', 'doctor'] },
    { path: 'inventory',  menuKey: 'menu.inventory',  icon: 'pi pi-warehouse', config: INVENTORY_CONFIG,  roles: [...ADMIN, 'stores', 'nurse', 'doctor', 'labtech', 'radiologist', 'pharmacist', 'reception'] },
    { path: 'forms',      menuKey: 'menu.forms',      icon: 'pi pi-file-check', config: FORMS_CONFIG,     roles: [...ADMIN, 'doctor', 'nurse', 'reception'] },
    { path: 'staff',      menuKey: 'menu.staff',      icon: 'pi pi-id-card',   config: HR_CONFIG,         roles: [...ADMIN, 'hr', 'doctor', 'nurse'] },
    { path: 'portal-accounts', menuKey: 'menu.portalAccounts', icon: 'pi pi-globe', config: PORTAL_ADMIN_CONFIG, roles: [...ADMIN, 'reception'] },
    { path: 'reports',    menuKey: 'menu.reports',    icon: 'pi pi-chart-bar', roles: [...ADMIN, 'doctor', 'nurse', 'billing', 'hr'],
      load: () => import('@/components/reports/reports').then((c) => c.ReportsComponent) }
];
