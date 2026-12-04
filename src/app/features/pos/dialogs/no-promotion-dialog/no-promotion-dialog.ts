import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { noPromotionError } from '@core/models';
import { AutofocusDirective } from '@shared/directives/autofocus.directive';
import { MATERIAL } from '@shared/material';

export interface NoPromotionDialogData {
  /** The bill's total with promotions (now) */
  total: number;
  /** The bill's total at full price */
  fullTotal: number;
}

/** ขายราคาเต็ม (E60): the whole bill without promotions; closes with the reason. */
@Component({
  selector: 'app-no-promotion-dialog',
  imports: [DecimalPipe, MatDialogModule, AutofocusDirective, MATERIAL],
  template: `
    <h2 mat-dialog-title>ไม่ใช้โปรทั้งบิล</h2>
    <mat-dialog-content>
      <p class="small">
        ทั้งบิลจะขายราคาเต็ม ไม่มีส่วนลดโปรโมชั่นและของแถม — ยอดสุทธิ
        {{ data.total | number: '1.2-2' }} → <strong>{{ data.fullTotal | number: '1.2-2' }}</strong>
        บาท
      </p>
      <p class="text-muted small">เหตุผลจะถูกบันทึกในบิลและประวัติการใช้งาน</p>
      <mat-form-field appearance="outline" class="w-full">
        <mat-label>เหตุผล (จำเป็น)</mat-label>
        <input
          matInput
          appAutofocus
          maxlength="200"
          [value]="reason()"
          (input)="reason.set($any($event.target).value)"
          (keydown.enter)="save()"
        />
      </mat-form-field>
      @if (problem(); as message) {
        <div class="problem">{{ message }}</div>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close>ยกเลิก</button>
      <button mat-flat-button type="button" [disabled]="!!problem()" (click)="save()">
        <mat-icon>block</mat-icon>
        ขายราคาเต็ม
      </button>
    </mat-dialog-actions>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    .problem {
      color: var(--mat-sys-error);
      font: var(--mat-sys-body-small);
    }
  `,
})
export class NoPromotionDialog {
  private readonly dialogRef = inject<MatDialogRef<NoPromotionDialog, string>>(MatDialogRef);
  protected readonly data = inject<NoPromotionDialogData>(MAT_DIALOG_DATA);

  protected readonly reason = signal('');
  protected readonly problem = computed(() => noPromotionError(true, this.reason()));

  protected save(): void {
    if (this.problem()) return;
    this.dialogRef.close(this.reason().trim());
  }
}
