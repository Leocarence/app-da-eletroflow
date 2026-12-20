import type { Transaction, Vehicle, Rental } from '../types';
import { getBrasiliaDateStr } from '../utils/dateUtils';
import { isFinancingTransaction, isMaintenanceTransaction } from '../utils/transactions';

export interface FinancialSummary {
  totalRevenues: number;
  totalExpenses: number;
  financingExpenses: number;
  maintenanceExpenses: number;
  otherExpenses: number;
  netCaucaoInCustody: number;
  currentCash: number;
  caucoesReceived: number;
  caucoesReturned: number;
  caucoesRetained: number;
}

const brlFormatter = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
});

export function formatBRL(value: number): string {
  return brlFormatter.format(Number.isFinite(value) ? value : 0);
}

/**
 * Single source of truth for Eletroflow cash balance and expense classification.
 * Only counts effective non-future transactions (date <= today in Brasília timezone).
 */
export function computeFinancialSummary(
  transactions: Transaction[] | null | undefined,
  referenceDateStr?: string
): FinancialSummary {
  const todayStr = referenceDateStr || getBrasiliaDateStr();
  let totalRevenues = 0;
  let totalExpenses = 0;
  let financingExpenses = 0;
  let maintenanceExpenses = 0;
  let caucoesReceived = 0;
  let caucoesReturned = 0;
  let caucoesRetained = 0;

  if (Array.isArray(transactions)) {
    for (const t of transactions) {
      if (!t || typeof t !== 'object' || !t.date || t.date > todayStr) continue;
      const val = Number(t.value) || 0;
      if (!Number.isFinite(val)) continue;

      if (t.type === 'receita') {
        totalRevenues += val;
        if (t.category && (t.category === 'Retenção de Caução' || t.category.includes('Retenção'))) {
          caucoesRetained += val;
        }
      } else if (t.type === 'despesa') {
        totalExpenses += val;
        if (isFinancingTransaction(t)) {
          financingExpenses += val;
        } else if (isMaintenanceTransaction(t)) {
          maintenanceExpenses += val;
        }
      } else if (t.type === 'caucao_recebido') {
        caucoesReceived += val;
      } else if (t.type === 'caucao_devolvido') {
        caucoesReturned += val;
      }
    }
  }

  const netCaucaoInCustody = Math.max(0, caucoesReceived - caucoesReturned - caucoesRetained);
  const otherExpenses = Math.max(0, totalExpenses - financingExpenses - maintenanceExpenses);
  const currentCash = totalRevenues + netCaucaoInCustody - totalExpenses;

  return {
    totalRevenues,
    totalExpenses,
    financingExpenses,
    maintenanceExpenses,
    otherExpenses,
    netCaucaoInCustody,
    currentCash,
    caucoesReceived,
    caucoesReturned,
    caucoesRetained,
  };
}

/**
 * Enforces strict vehicle/rental status integrity in memory.
 */
export function normalizeVehicleStatuses(vList: Vehicle[], rList: Rental[]): Vehicle[] {
  const activeVehicleIds = new Set(
    (rList || [])
      .filter((r) => !r.isDeleted && r.status === 'active')
      .map((r) => r.vehicleId)
  );

  let changed = false;
  const next = (vList || []).map((v) => {
    const hasActive = activeVehicleIds.has(v.id);
    if (hasActive && v.status === 'available') {
      changed = true;
      return { ...v, status: 'rented' as const };
    }
    if (!hasActive && v.status === 'rented') {
      changed = true;
      return { ...v, status: 'available' as const };
    }
    return v;
  });

  return changed ? next : vList || [];
}

export type QuickPeriodPreset = 'all' | 'today' | '7d' | 'this_month' | 'last_month' | 'this_year';

export function resolveQuickPeriodDates(
  preset: QuickPeriodPreset,
  todayOverride?: string
): { startDate: string; endDate: string } {
  if (preset === 'all') {
    return { startDate: '', endDate: '' };
  }
  const todayStr = todayOverride || getBrasiliaDateStr();
  const [y, m, d] = todayStr.split('-').map(Number);

  if (preset === 'today') {
    return { startDate: todayStr, endDate: todayStr };
  }

  if (preset === '7d') {
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() - 6);
    return { startDate: dt.toISOString().slice(0, 10), endDate: todayStr };
  }

  if (preset === 'this_month') {
    const startDate = `${y}-${String(m).padStart(2, '0')}-01`;
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const endDate = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    return { startDate, endDate };
  }

  if (preset === 'last_month') {
    const prevYear = m === 1 ? y - 1 : y;
    const prevMonth = m === 1 ? 12 : m - 1;
    const startDate = `${prevYear}-${String(prevMonth).padStart(2, '0')}-01`;
    const lastDay = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
    const endDate = `${prevYear}-${String(prevMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    return { startDate, endDate };
  }

  // this_year
  return { startDate: `${y}-01-01`, endDate: `${y}-12-31` };
}
