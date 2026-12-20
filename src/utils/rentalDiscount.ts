import type { Rental, Transaction } from '../types.js';

function addDaysYmd(dateStr: string, days: number): string {
  const dt = new Date(`${dateStr}T12:00:00Z`);
  if (isNaN(dt.getTime())) return dateStr;
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function getBrasiliaTodayYmd(): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === 'year')?.value || '2026';
    const m = parts.find((p) => p.type === 'month')?.value || '01';
    const d = parts.find((p) => p.type === 'day')?.value || '01';
    return `${y}-${m}-${d}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function getRentalPaymentWeekday(rental: Partial<Rental>): number {
  if (rental.paymentDayOfWeek !== undefined && rental.paymentDayOfWeek !== null) {
    return Number(rental.paymentDayOfWeek);
  }
  const name = (rental.tenantName || '').toLowerCase();
  if (name.includes('péricles') || name.includes('pericles')) return 4; // Quinta-feira
  if (name.includes('paulo')) return 2; // Terça-feira
  if (rental.startDate) {
    const dt = new Date(`${rental.startDate}T12:00:00Z`);
    if (!isNaN(dt.getTime())) {
      return dt.getUTCDay();
    }
  }
  return 1; // Segunda-feira fallback
}

/**
 * Finds the next unpaid weekly billing date on or after referenceDateStr,
 * and computes the date immediately after it ("imediatamente após a próxima cobrança")
 * so the discount naturally takes effect starting on the subsequent weekly billing cycle.
 */
export function getDefaultDiscountStartAfterNextBilling(
  rental: Rental,
  referenceDateStr?: string,
  transactions?: Transaction[]
): {
  nextBillingDate: string;
  effectiveFromDate: string;
  firstDiscountedBillingDate: string;
} {
  const today = referenceDateStr || getBrasiliaTodayYmd();
  const targetWeekday = getRentalPaymentWeekday(rental);

  const hasTxNearDate = (dateStr: string) => {
    if (!transactions || transactions.length === 0) return false;
    const targetMs = new Date(`${dateStr}T12:00:00Z`).getTime();
    return transactions.some((t) => {
      if (!t || t.type !== 'receita' || !t.date) return false;
      if (t.vehicleId && t.vehicleId !== rental.vehicleId) return false;
      const tMs = new Date(`${t.date}T12:00:00Z`).getTime();
      return Math.abs(targetMs - tMs) <= 3 * 86400000;
    });
  };

  // Start scanning from today (or rental.startDate if future)
  const scanStart = rental.startDate && rental.startDate > today ? rental.startDate : today;
  let nextBillingDate = scanStart;

  for (let offset = 0; offset < 21; offset++) {
    const candidate = addDaysYmd(scanStart, offset);
    const dt = new Date(`${candidate}T12:00:00Z`);
    if (dt.getUTCDay() === targetWeekday) {
      // If today is the billing day and it was already paid, look at the next unpaid weekly billing
      if (candidate === today && hasTxNearDate(candidate)) {
        continue;
      }
      nextBillingDate = candidate;
      break;
    }
  }

  const effectiveFromDate = addDaysYmd(nextBillingDate, 1);
  const firstDiscountedBillingDate = addDaysYmd(nextBillingDate, 7);

  return {
    nextBillingDate,
    effectiveFromDate,
    firstDiscountedBillingDate,
  };
}

/**
 * Determines whether a rental's loyalty discount is in effect on a specific YYYY-MM-DD date.
 * - Preserves base rate for all dates prior to `appliedAt`.
 * - Respects manual suspension (`status === 'suspended'`).
 * - Supports optional scheduled resumption (`resumeDate`): automatically active for targetDate >= resumeDate.
 * - Respects historical suspension windows recorded in `history` for accurate date-based queries.
 */
export function isRentalDiscountEffectiveOnDate(
  rental: Partial<Rental> | null | undefined,
  targetDateStr?: string
): boolean {
  if (!rental || !rental.discount) return false;
  const d = rental.discount;
  if (!d.amount || d.amount <= 0) return false;

  const target = targetDateStr || getBrasiliaTodayYmd();

  // Never applies before its start date
  if (d.appliedAt && target < d.appliedAt) return false;

  // Check if target falls strictly inside a past closed suspension window in history
  if (Array.isArray(d.history) && d.history.length > 0) {
    let suspStart: string | null = null;
    for (const ev of d.history) {
      if (ev.type === 'suspended') {
        suspStart = ev.date;
      } else if (ev.type === 'resumed' && suspStart) {
        const resumedOn = ev.effectiveFrom || ev.date;
        if (target >= suspStart && target < resumedOn) {
          return false;
        }
        suspStart = null;
      } else if (ev.type === 'removed') {
        suspStart = null;
      }
    }
  }

  if (d.status === 'suspended') {
    // Before it was suspended, it was active (since target >= appliedAt was already verified)
    if (d.suspendedAt && target < d.suspendedAt) {
      return true;
    }
    // If user scheduled an automatic resume date and target is on/after resumeDate, discount resumes
    if (d.resumeDate && target >= d.resumeDate) {
      return true;
    }
    return false;
  }

  // status === 'active'
  return true;
}

/**
 * Single source of truth for the effective weekly rental amount on any date.
 */
export function getEffectiveWeeklyRate(
  rental: Partial<Rental> | null | undefined,
  targetDateStr?: string,
  fallbackVehicleRate = 0
): number {
  if (!rental) return fallbackVehicleRate;
  const baseRate = Number(rental.weeklyRate || fallbackVehicleRate || 0);
  if (baseRate <= 0) return 0;

  if (isRentalDiscountEffectiveOnDate(rental, targetDateStr)) {
    const discountAmount = Math.max(0, Number(rental.discount?.amount || 0));
    return Math.max(0, baseRate - discountAmount);
  }
  return baseRate;
}

export interface RentalDiscountSummary {
  hasDiscount: boolean;
  baseRate: number;
  effectiveRate: number;
  discountAmount: number;
  state: 'none' | 'active' | 'scheduled' | 'suspended_manual' | 'suspended_scheduled';
  appliedAt?: string;
  suspendedAt?: string;
  resumeDate?: string;
  reason?: string;
}

export function getRentalDiscountSummary(
  rental: Partial<Rental> | null | undefined,
  referenceDateStr?: string
): RentalDiscountSummary {
  const today = referenceDateStr || getBrasiliaTodayYmd();
  const baseRate = Number(rental?.weeklyRate || 0);
  const d = rental?.discount;

  if (!d || !d.amount || d.amount <= 0) {
    return {
      hasDiscount: false,
      baseRate,
      effectiveRate: baseRate,
      discountAmount: 0,
      state: 'none',
    };
  }

  const effectiveRate = getEffectiveWeeklyRate(rental, today);

  if (d.status === 'suspended') {
    if (d.resumeDate && today >= d.resumeDate) {
      // Auto-resumed on or after resumeDate
      return {
        hasDiscount: true,
        baseRate,
        effectiveRate,
        discountAmount: d.amount,
        state: 'active',
        appliedAt: d.appliedAt,
        resumeDate: d.resumeDate,
        reason: d.reason,
      };
    }
    return {
      hasDiscount: true,
      baseRate,
      effectiveRate: baseRate,
      discountAmount: d.amount,
      state: d.resumeDate ? 'suspended_scheduled' : 'suspended_manual',
      appliedAt: d.appliedAt,
      suspendedAt: d.suspendedAt,
      resumeDate: d.resumeDate,
      reason: d.reason,
    };
  }

  if (d.appliedAt && today < d.appliedAt) {
    return {
      hasDiscount: true,
      baseRate,
      effectiveRate: baseRate,
      discountAmount: d.amount,
      state: 'scheduled',
      appliedAt: d.appliedAt,
      reason: d.reason,
    };
  }

  return {
    hasDiscount: true,
    baseRate,
    effectiveRate,
    discountAmount: d.amount,
    state: 'active',
    appliedAt: d.appliedAt,
    reason: d.reason,
  };
}
