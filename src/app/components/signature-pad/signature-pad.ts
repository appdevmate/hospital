import { AfterViewInit, Component, ElementRef, EventEmitter, Output, ViewChild } from '@angular/core';
import { ButtonModule } from 'primeng/button';

/**
 * A box to sign in with a finger, a pen or the mouse.
 *
 * Emits a PNG picture as a "data URL" (`data:image/png;base64,…`) each time
 * the person lifts the pen, and `null` when the box is cleared. The picture
 * never leaves the browser except inside the sign request, where the server
 * checks it is a PNG of a sane size and stores it encrypted.
 *
 *   <app-signature-pad (changed)="form.signatureData = $event"></app-signature-pad>
 */
@Component({
    selector: 'app-signature-pad',
    standalone: true,
    imports: [ButtonModule],
    template: `
        <div class="flex flex-col gap-2">
            <canvas
                #pad
                width="520"
                height="160"
                class="rounded border border-surface-300 dark:border-surface-600"
                style="width: 100%; max-width: 520px; height: 160px; background: #ffffff; touch-action: none; cursor: crosshair;"
                (pointerdown)="start($event)"
                (pointermove)="move($event)"
                (pointerup)="end()"
                (pointerleave)="end()"
                (pointercancel)="end()"
                aria-label="Signature box"
            ></canvas>
            <div class="flex items-center gap-3">
                <p-button label="Clear" icon="pi pi-eraser" severity="secondary" [text]="true" size="small" (onClick)="clear()"></p-button>
                <small class="text-surface-500">Sign inside the box.</small>
            </div>
        </div>
    `
})
export class SignaturePadComponent implements AfterViewInit {
    @ViewChild('pad') private padRef!: ElementRef<HTMLCanvasElement>;
    /** PNG data URL after each stroke; null when empty. */
    @Output() changed = new EventEmitter<string | null>();

    private ctx: CanvasRenderingContext2D | null = null;
    private drawing = false;
    private hasInk = false;

    ngAfterViewInit(): void {
        this.ctx = this.padRef.nativeElement.getContext('2d');
        this.blank();
    }

    private blank(): void {
        if (!this.ctx) return;
        const c = this.padRef.nativeElement;
        this.ctx.fillStyle = '#ffffff';
        this.ctx.fillRect(0, 0, c.width, c.height);
        this.ctx.strokeStyle = '#111827';
        this.ctx.lineWidth = 2;
        this.ctx.lineCap = 'round';
        this.ctx.lineJoin = 'round';
    }

    /** Pointer position in canvas pixels (the canvas may be drawn smaller than its pixel size). */
    private point(e: PointerEvent): { x: number; y: number } {
        const c = this.padRef.nativeElement;
        const r = c.getBoundingClientRect();
        return { x: ((e.clientX - r.left) * c.width) / r.width, y: ((e.clientY - r.top) * c.height) / r.height };
    }

    start(e: PointerEvent): void {
        if (!this.ctx) return;
        e.preventDefault();
        this.drawing = true;
        const p = this.point(e);
        this.ctx.beginPath();
        this.ctx.moveTo(p.x, p.y);
    }

    move(e: PointerEvent): void {
        if (!this.drawing || !this.ctx) return;
        e.preventDefault();
        const p = this.point(e);
        this.ctx.lineTo(p.x, p.y);
        this.ctx.stroke();
        this.hasInk = true;
    }

    end(): void {
        if (!this.drawing) return;
        this.drawing = false;
        this.changed.emit(this.hasInk ? this.padRef.nativeElement.toDataURL('image/png') : null);
    }

    clear(): void {
        this.blank();
        this.hasInk = false;
        this.changed.emit(null);
    }
}
