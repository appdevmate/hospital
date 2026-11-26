import { Component, inject } from '@angular/core';
import { LayoutService } from '@/layout/service/layout.service';


@Component({
    standalone: true,
    selector: '[app-footer]',
    template: ` <div class="footer-start">
            <span class="app-name">Akwadona</span>
        </div>
        <div class="footer-right">
            <span>© {{ year }} Akwadona · Hospital Management Platform</span>
        </div>`,
    host: {
        class: 'layout-footer'
    }
})
export class AppFooter {
    layoutService = inject(LayoutService);
    readonly year = new Date().getFullYear();
}
