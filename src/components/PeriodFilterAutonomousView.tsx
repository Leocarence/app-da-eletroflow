import React, { useState, useMemo, useCallback } from 'react';
import { 
  ArrowLeft, 
  Calendar, 
  CalendarDays, 
  CalendarRange,
  TrendingUp, 
  TrendingDown, 
  SlidersHorizontal, 
  RotateCcw, 
  Layers, 
  Table, 
  LayoutList, 
  Search, 
  Printer, 
  Download, 
  Car, 
  Check, 
  Filter,
  DollarSign,
  Coins,
  Scale,
  Percent
} from 'lucide-react';
import { Vehicle, FutureExpense, Transaction, Rental } from '../types';
import { getBrasiliaDateStr } from '../utils/dateUtils';
import { isFinancingTransaction, isMaintenanceTransaction, isOccasionalAcquisitionTransaction } from '../utils/transactions';
import { getEffectiveWeeklyRate } from '../utils/rentalDiscount';
import { getEffectiveRentalPaymentWeekday, getWeekdayName } from './RentalsTab';
import { ProjectedRevenueItem, ProjectedExpenseItem } from './FutureExpensesForecastModal';

interface PeriodFilterAutonomousViewProps {
  onClose: () => void;
  vehicles: Vehicle[];
  futureExpenses: FutureExpense[];
  transactions: Transaction[];
  rentals: Rental[];
  formatBRL: (val: number) => string;
  initialStartDate?: string;
  initialEndDate?: string;
  cashBalance?: number;
}

export const PeriodFilterAutonomousView: React.FC<PeriodFilterAutonomousViewProps> = ({
  onClose,
  vehicles,
  futureExpenses,
  transactions,
  rentals,
  formatBRL,
  initialStartDate,
  initialEndDate,
  cashBalance
}) => {
  const todayStr = getBrasiliaDateStr();
  const [currentYear, currentMonth] = todayStr.split('-').map(Number);

  // Default month: Current month or initialStartDate
  const defaultStart = initialStartDate || `${todayStr.substring(0, 7)}-01`;
  const defaultEnd = initialEndDate || (() => {
    const [y, m] = todayStr.split('-').map(Number);
    const d = new Date(y, m, 0).getDate();
    return `${todayStr.substring(0, 7)}-${String(d).padStart(2, '0')}`;
  })();

  const [startDate, setStartDate] = useState<string>(defaultStart);
  const [endDate, setEndDate] = useState<string>(defaultEnd);
  const [viewMode, setViewMode] = useState<'split' | 'timeline'>('split');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [considerFinancingInMargin, setConsiderFinancingInMargin] = useState<boolean>(true);

  // 1. Array of all operating months (March 2026 onwards to next 12 months)
  const allOperationalMonths = useMemo(() => {
    const list: Array<{
      monthKey: string;
      label: string;
      shortLabel: string;
      isHistorical: boolean;
      totalRevenue: number;
      totalExpense: number;
      netValue: number;
    }> = [];

    const vehiclesMap = new Map<string, Vehicle>(vehicles.map(v => [v.id, v]));

    let endY = currentYear;
    let endM = currentMonth + 12;
    while (endM > 12) {
      endM -= 12;
      endY += 1;
    }

    let y = 2026;
    let m = 3; // March 2026

    while (y < endY || (y === endY && m <= endM)) {
      const monthKey = `${y}-${String(m).padStart(2, '0')}`;
      const isHistorical = monthKey <= todayStr.substring(0, 7);

      const dObj = new Date(y, m - 1, 1);
      const rawMonthName = dObj.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
      const label = rawMonthName.charAt(0).toUpperCase() + rawMonthName.slice(1);
      const shortMName = dObj.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '').toUpperCase();
      const shortLabel = `${shortMName}/${String(y).slice(-2)}`;

      let rev = 0;
      let exp = 0;

      // Actual recorded transactions
      transactions.forEach(t => {
        if (t.date && t.date.startsWith(monthKey)) {
          const isRev = t.type?.toLowerCase() === 'receita' || 
                        (t.category && (t.category === 'Retenção de Caução' || t.category.toLowerCase().includes('aluguel') || t.category.toLowerCase().includes('locação')));
          if (isRev) {
            rev += t.value;
          } else if (t.type === 'despesa') {
            exp += t.value;
          }
        }
      });

      // Scheduled rental contracts active in this month
      const daysInMonth = new Date(y, m, 0).getDate();
      (rentals || []).filter(r => !r.isDeleted).forEach(r => {
        const veh = vehiclesMap.get(r.vehicleId);
        const baseWeeklyRate = r.weeklyRate || veh?.weeklyRate || 0;
        if (baseWeeklyRate <= 0) return;

        const targetWeekday = getEffectiveRentalPaymentWeekday(r);

        for (let day = 1; day <= daysInMonth; day++) {
          const curD = new Date(y, m - 1, day);
          if (curD.getDay() === targetWeekday) {
            const dateStr = `${monthKey}-${String(day).padStart(2, '0')}`;
            const afterStart = !r.startDate || dateStr >= r.startDate;
            const beforeEnd = !r.endDate || dateStr <= r.endDate || r.status === 'active';

            if (afterStart && beforeEnd) {
              const hasRecorded = transactions.some(t => 
                (t.type === 'receita' || t.category?.toLowerCase().includes('aluguel')) &&
                t.vehicleId === r.vehicleId &&
                t.date &&
                Math.abs(new Date(t.date + 'T12:00:00Z').getTime() - new Date(dateStr + 'T12:00:00Z').getTime()) <= 3 * 86400000
              );
              if (!hasRecorded) {
                rev += getEffectiveWeeklyRate(r, dateStr, veh?.weeklyRate || 0);
              }
            }
          }
        }
      });

      // Future expenses installments
      futureExpenses.forEach(fe => {
        (fe.installments || []).forEach(inst => {
          if ((inst.status === 'pending' || !inst.status) && inst.dueDate && inst.dueDate.startsWith(monthKey)) {
            const alreadyRealized = inst.realizedTransactionId && transactions.some(t => t.id === inst.realizedTransactionId);
            if (!alreadyRealized) {
              exp += fe.value;
            }
          }
        });
      });

      list.push({
        monthKey,
        label,
        shortLabel,
        isHistorical,
        totalRevenue: rev,
        totalExpense: exp,
        netValue: rev - exp
      });

      m++;
      if (m > 12) {
        m = 1;
        y++;
      }
    }

    return list;
  }, [vehicles, rentals, futureExpenses, transactions, currentYear, currentMonth, todayStr]);

  // 2. Metadata for selected dates
  const selectionMeta = useMemo(() => {
    const sDate = startDate || defaultStart;
    const eDate = endDate || defaultEnd;
    const actualStart = sDate <= eDate ? sDate : eDate;
    const actualEnd = sDate <= eDate ? eDate : sDate;

    const [startY, startM, startD] = actualStart.split('-').map(Number);
    const [endY, endM, endD] = actualEnd.split('-').map(Number);

    const startDt = new Date(startY, startM - 1, startD);
    const endDt = new Date(endY, endM - 1, endD);
    const diffTime = Math.abs(endDt.getTime() - startDt.getTime());
    const daysCount = Math.round(diffTime / (1000 * 60 * 60 * 24)) + 1;

    const formattedStart = `${String(startD).padStart(2, '0')}/${String(startM).padStart(2, '0')}/${startY}`;
    const formattedEnd = `${String(endD).padStart(2, '0')}/${String(endM).padStart(2, '0')}/${endY}`;

    const isSameDay = actualStart === actualEnd;
    const isSameMonth = startY === endY && startM === endM;
    const isCrossMonth = !isSameMonth;

    const selectedDateSet = new Set<string>();
    const cur = new Date(actualStart + 'T12:00:00Z');
    const end = new Date(actualEnd + 'T12:00:00Z');
    while (cur <= end) {
      selectedDateSet.add(cur.toISOString().split('T')[0]);
      cur.setUTCDate(cur.getUTCDate() + 1);
    }

    let selectionTitle = `Intervalo Livre: ${formattedStart} a ${formattedEnd}`;
    let selectionSubtitle = `${daysCount} ${daysCount === 1 ? 'dia analisado' : 'dias analisados'}`;

    if (isSameDay) {
      const weekdayRaw = startDt.toLocaleDateString('pt-BR', { weekday: 'long' });
      const capitalizedWeekday = weekdayRaw.charAt(0).toUpperCase() + weekdayRaw.slice(1);
      selectionTitle = `Dia ${formattedStart} (${capitalizedWeekday})`;
      selectionSubtitle = `Análise pontual de 1 dia específico`;
    } else if (isSameMonth) {
      const monthName = startDt.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
      const capitalizedMonth = monthName.charAt(0).toUpperCase() + monthName.slice(1);
      selectionTitle = `Período em ${capitalizedMonth} (${formattedStart} a ${formattedEnd})`;
      selectionSubtitle = `${daysCount} dias selecionados em ${capitalizedMonth}`;
    } else {
      const startMonthName = startDt.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '').toUpperCase();
      const endMonthName = endDt.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '').toUpperCase();
      selectionTitle = `Período: ${formattedStart} a ${formattedEnd}`;
      selectionSubtitle = `Recorte entre meses: ${daysCount} dias (${startMonthName}/${startY} a ${endMonthName}/${endY})`;
    }

    return {
      startDate: actualStart,
      endDate: actualEnd,
      daysCount,
      formattedStart,
      formattedEnd,
      selectionTitle,
      selectionSubtitle,
      isSameDay,
      isSameMonth,
      isCrossMonth,
      selectedDateSet
    };
  }, [startDate, endDate, defaultStart, defaultEnd]);

  // Helper: Check if a revenue transaction is already recorded within ±3 days for this vehicle
  const hasTxNearDate = useCallback((vehicleId: string, dateStr: string) => {
    const targetTime = new Date(dateStr + 'T12:00:00Z').getTime();
    return (transactions || []).some(t => {
      if (t && t.type === 'receita' && t.vehicleId === vehicleId && t.date) {
        const tTime = new Date(t.date + 'T12:00:00Z').getTime();
        const diffDays = Math.abs(targetTime - tTime) / (1000 * 60 * 60 * 24);
        return diffDays < 4;
      }
      return false;
    });
  }, [transactions]);

  // 3. Autonomous Financial Result (Revenues & Expenses in [startDate, endDate])
  const resultData = useMemo(() => {
    const { startDate: s, endDate: e } = selectionMeta;
    const vehiclesMap = new Map<string, Vehicle>(vehicles.map(v => [v.id, v]));

    // A. Revenues
    const revenuesItems: ProjectedRevenueItem[] = [];
    const txDatesByVehicle = new Map<string, string[]>();

    // 1. Transactions
    transactions.forEach(t => {
      const isRev = t.type?.toLowerCase() === 'receita' || 
                    (t.category && (t.category === 'Retenção de Caução' || t.category.toLowerCase().includes('aluguel') || t.category.toLowerCase().includes('locação')));
      if (isRev && t.date && t.date >= s && t.date <= e) {
        const veh = t.vehicleId ? vehiclesMap.get(t.vehicleId) : undefined;
        const matchingRental = (rentals || []).find(r => 
          r.vehicleId === t.vehicleId && 
          (!r.startDate || t.date >= r.startDate) && 
          (!r.endDate || t.date <= r.endDate)
        );
        let tenantName = matchingRental?.tenantName;
        if (!tenantName && t.description) {
          const match = t.description.match(/(?:Motorista|Locatário|Leandro|Paulo|Péricles|Alvaro)[\s:]*([A-Za-zÀ-ÿ\s]+)/i);
          if (match) tenantName = match[1].trim();
        }

        revenuesItems.push({
          id: `tx_rev_${t.id}`,
          source: 'programada',
          title: t.category || 'Receita Realizada',
          description: t.description || 'Receita realizada no período',
          category: t.category || 'Receita Operacional',
          dueDate: t.date,
          installmentLabel: 'Lançamento Realizado',
          value: t.value,
          vehicleId: t.vehicleId,
          vehiclePlate: veh?.plate,
          vehicleModel: veh?.brandModel,
          tenantName: tenantName || veh?.brandModel || 'Receita'
        });

        if (t.vehicleId) {
          if (!txDatesByVehicle.has(t.vehicleId)) txDatesByVehicle.set(t.vehicleId, []);
          txDatesByVehicle.get(t.vehicleId)!.push(t.date);
        }
      }
    });

    // 2. Contracts (covering scheduled weeks in period without a duplicate transaction)
    (rentals || []).filter(r => !r.isDeleted).forEach(r => {
      const veh = vehiclesMap.get(r.vehicleId);
      const baseWeeklyRate = r.weeklyRate || veh?.weeklyRate || 0;
      if (baseWeeklyRate <= 0) return;

      const targetWeekday = getEffectiveRentalPaymentWeekday(r);
      const weekdayName = getWeekdayName(targetWeekday);

      const curr = new Date(s + 'T12:00:00Z');
      const end = new Date(e + 'T12:00:00Z');

      while (curr <= end) {
        if (curr.getUTCDay() === targetWeekday) {
          const dateStr = curr.toISOString().split('T')[0];
          const afterStart = !r.startDate || dateStr >= r.startDate;
          const beforeEnd = !r.endDate || dateStr <= r.endDate || r.status === 'active';

          if (afterStart && beforeEnd) {
            // CRITICAL: Somente projeta recebimentos contratuais FUTUROS (> todayStr).
            // Para datas passadas, lançamentos reais registrados em 'transactions' são a fonte soberana da verdade contábil.
            if (dateStr > todayStr && !hasTxNearDate(r.vehicleId, dateStr)) {
              const [yr, mo, da] = dateStr.split('-');
              const effectiveRate = getEffectiveWeeklyRate(r, dateStr, veh?.weeklyRate || 0);
              const hasDateDiscount = effectiveRate < baseWeeklyRate;
              revenuesItems.push({
                id: `rev_${r.id}_${dateStr}`,
                source: 'contrato',
                title: `Aluguel: ${r.tenantName}`,
                description: hasDateDiscount
                  ? `Pagamento semanal (${weekdayName}) • desc. fidelidade`
                  : `Pagamento semanal (${weekdayName})`,
                category: 'Locação Semanal',
                dueDate: dateStr,
                installmentLabel: `Semana de ${da}/${mo}`,
                value: effectiveRate,
                vehicleId: r.vehicleId,
                vehiclePlate: veh?.plate,
                vehicleModel: veh?.brandModel,
                tenantName: r.tenantName
              });
            }
          }
        }
        curr.setUTCDate(curr.getUTCDate() + 1);
      }
    });

    revenuesItems.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    const revenuesTotal = revenuesItems.reduce((sum, it) => sum + it.value, 0);

    // B. Expenses
    const expensesItems: ProjectedExpenseItem[] = [];

    // From futureExpenses installments (only pending/future installments not yet realized as transactions)
    futureExpenses.forEach(exp => {
      (exp.installments || []).forEach(inst => {
        if (inst.status === 'pending' || !inst.status) {
          if (inst.realizedTransactionId) return;
          if (inst.dueDate && inst.dueDate >= s && inst.dueDate <= e) {
            const veh = exp.vehicleId ? vehiclesMap.get(exp.vehicleId) : undefined;
            expensesItems.push({
              id: `fe_${exp.id}_${inst.id}`,
              source: 'parcelamento',
              title: exp.category,
              description: exp.description || '',
              category: exp.category,
              dueDate: inst.dueDate,
              installmentNumber: inst.installmentNumber,
              installmentsCount: exp.installmentsCount,
              installmentLabel: `Parc. ${inst.installmentNumber}/${exp.installmentsCount}`,
              value: exp.value,
              vehicleId: exp.vehicleId,
              vehiclePlate: veh?.plate,
              vehicleModel: veh?.brandModel
            });
          }
        }
      });
    });

    // From direct expense transactions (all recorded and paid expense transactions in period)
    transactions.forEach(t => {
      if (t.type === 'despesa' && t.date && t.date >= s && t.date <= e) {
        const veh = t.vehicleId ? vehiclesMap.get(t.vehicleId) : undefined;
        expensesItems.push({
          id: `tx_${t.id}`,
          source: 'programada',
          title: t.category,
          description: t.description || 'Lançamento de despesa',
          category: t.category,
          dueDate: t.date,
          installmentNumber: 1,
          installmentsCount: 1,
          installmentLabel: 'Fixa/Avulsa',
          value: t.value,
          vehicleId: t.vehicleId,
          vehiclePlate: veh?.plate,
          vehicleModel: veh?.brandModel
        });
      }
    });

    expensesItems.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    const expensesTotal = expensesItems.reduce((sum, it) => sum + it.value, 0);

    const balance = revenuesTotal - expensesTotal;

    const driverNames = Array.from(new Set(revenuesItems.map(it => it.tenantName || it.title).filter(Boolean)));
    const revenuesDriversSummary = driverNames.length > 0 
      ? driverNames.join(', ') 
      : 'Sem recebimentos na seleção';

    const expenseCategories = Array.from(new Set(expensesItems.map(it => it.category).filter(Boolean)));
    const expensesSummary = expenseCategories.length > 0
      ? expenseCategories.join(', ')
      : 'Sem despesas na seleção';

    // Occasional outlays (frete, compra, consórcio ocasional / quitação de parcelas de consórcio, ajuste de caixa)
    const expensesOccasionalOutlaysTotal = expensesItems
      .filter(it => isOccasionalAcquisitionTransaction({ type: 'despesa', category: it.category, description: `${it.title || ''} ${it.description || ''}` }))
      .reduce((sum, it) => sum + it.value, 0);

    // Fixed financing installments (parcelas fixas de financiamento)
    const expensesFinancingTotal = expensesItems
      .filter(it => isFinancingTransaction({ type: 'despesa', category: it.category, description: `${it.title || ''} ${it.description || ''}` }))
      .reduce((sum, it) => sum + it.value, 0);

    const expensesMaintenanceTotal = expensesItems
      .filter(it => isMaintenanceTransaction({ type: 'despesa', category: it.category, description: `${it.title || ''} ${it.description || ''}` }))
      .reduce((sum, it) => sum + it.value, 0);

    // Recurring operational expenses (excluding occasional outlays & fixed financing)
    const expensesOperationalTotal = Math.max(0, expensesTotal - expensesOccasionalOutlaysTotal - expensesFinancingTotal);
    const expensesOtherTotal = Math.max(0, expensesOperationalTotal - expensesMaintenanceTotal);

    return {
      revenuesTotal,
      revenuesItems,
      expensesTotal,
      expensesOperationalTotal,
      expensesFinancingTotal,
      expensesOccasionalOutlaysTotal,
      expensesMaintenanceTotal,
      expensesOtherTotal,
      expensesItems,
      balance,
      revenuesDriversSummary,
      expensesSummary
    };
  }, [selectionMeta, vehicles, rentals, futureExpenses, transactions]);

  // 3.5. CASH EXPECTATION & PROJECTION CALCULATIONS
  // Reconciled cash balance as of today
  const currentCashBalance = useMemo(() => {
    if (typeof cashBalance === 'number') return cashBalance;
    const effectiveTransactions = (transactions || []).filter(t => t && typeof t === 'object' && t.date && t.date <= todayStr);
    const rev = effectiveTransactions.filter(t => t.type === 'receita').reduce((s, t) => s + (Number(t.value) || 0), 0);
    const exp = effectiveTransactions.filter(t => t.type === 'despesa').reduce((s, t) => s + (Number(t.value) || 0), 0);
    const cr = effectiveTransactions.filter(t => t.type === 'caucao_recebido').reduce((s, t) => s + (Number(t.value) || 0), 0);
    const cd = effectiveTransactions.filter(t => t.type === 'caucao_devolvido').reduce((s, t) => s + (Number(t.value) || 0), 0);
    const ret = effectiveTransactions.filter(t => t.type === 'receita' && (t.category === 'Retenção de Caução' || t.category?.includes('Retenção'))).reduce((s, t) => s + (Number(t.value) || 0), 0);
    const netC = Math.max(0, cr - cd - ret);
    return rev + netC - exp;
  }, [transactions, todayStr, cashBalance]);

  // Cash balance at the start of the selected period
  const cashAtPeriodStart = useMemo(() => {
    const sDate = selectionMeta.startDate;
    
    // If period starts on or before today:
    // It's the reconciled cash balance strictly before sDate
    if (sDate <= todayStr) {
      const priorTx = (transactions || []).filter(t => t && typeof t === 'object' && t.date && t.date < sDate);
      const rev = priorTx.filter(t => t.type === 'receita').reduce((s, t) => s + (Number(t.value) || 0), 0);
      const exp = priorTx.filter(t => t.type === 'despesa').reduce((s, t) => s + (Number(t.value) || 0), 0);
      const cr = priorTx.filter(t => t.type === 'caucao_recebido').reduce((s, t) => s + (Number(t.value) || 0), 0);
      const cd = priorTx.filter(t => t.type === 'caucao_devolvido').reduce((s, t) => s + (Number(t.value) || 0), 0);
      const ret = priorTx.filter(t => t.type === 'receita' && (t.category === 'Retenção de Caução' || t.category?.includes('Retenção'))).reduce((s, t) => s + (Number(t.value) || 0), 0);
      const netC = Math.max(0, cr - cd - ret);
      return rev + netC - exp;
    }

    // If period starts strictly after today (future period):
    // Compute current cash balance + intermediate projected net from tomorrow until day before sDate
    const tomorrowDt = new Date(todayStr + 'T12:00:00Z');
    tomorrowDt.setUTCDate(tomorrowDt.getUTCDate() + 1);
    const tomorrowStr = tomorrowDt.toISOString().split('T')[0];

    const dayBeforeStartDt = new Date(sDate + 'T12:00:00Z');
    dayBeforeStartDt.setUTCDate(dayBeforeStartDt.getUTCDate() - 1);
    const dayBeforeStartStr = dayBeforeStartDt.toISOString().split('T')[0];

    let intermediateNet = 0;
    if (tomorrowStr <= dayBeforeStartStr) {
      const vehiclesMap = new Map<string, Vehicle>(vehicles.map(v => [v.id, v]));

      // 1. Contract revenues scheduled in intermediate interval
      (rentals || []).filter(r => !r.isDeleted && r.status === 'active').forEach(r => {
        const veh = vehiclesMap.get(r.vehicleId);
        const baseWeeklyRate = r.weeklyRate || veh?.weeklyRate || 0;
        if (baseWeeklyRate <= 0) return;
        const targetWeekday = getEffectiveRentalPaymentWeekday(r);
        const c = new Date(tomorrowStr + 'T12:00:00Z');
        const e = new Date(dayBeforeStartStr + 'T12:00:00Z');
        while (c <= e) {
          if (c.getUTCDay() === targetWeekday) {
            const dStr = c.toISOString().split('T')[0];
            const afterStart = !r.startDate || dStr >= r.startDate;
            const beforeEnd = !r.endDate || dStr <= r.endDate || r.status === 'active';
            if (afterStart && beforeEnd) {
              if (!hasTxNearDate(r.vehicleId, dStr)) {
                intermediateNet += getEffectiveWeeklyRate(r, dStr, veh?.weeklyRate || 0);
              }
            }
          }
          c.setUTCDate(c.getUTCDate() + 1);
        }
      });

      // 2. Direct scheduled revenue transactions in intermediate interval
      (transactions || []).forEach(t => {
        if (t.type === 'receita' && t.date && t.date >= tomorrowStr && t.date <= dayBeforeStartStr) {
          intermediateNet += Number(t.value || 0);
        }
      });

      // 3. Pending future expense installments in intermediate interval
      futureExpenses.forEach(fe => {
        (fe.installments || []).forEach(inst => {
          if ((inst.status === 'pending' || !inst.status) && !inst.realizedTransactionId && inst.dueDate) {
            if (inst.dueDate >= tomorrowStr && inst.dueDate <= dayBeforeStartStr) {
              intermediateNet -= fe.value;
            }
          }
        });
      });

      // 4. Direct scheduled expense transactions in intermediate interval
      (transactions || []).forEach(t => {
        if (t.type === 'despesa' && t.date && t.date >= tomorrowStr && t.date <= dayBeforeStartStr) {
          intermediateNet -= Number(t.value || 0);
        }
      });

      // 5. Direct scheduled security deposit inflows/outflows in intermediate interval
      (transactions || []).forEach(t => {
        if (!t.date || t.date < tomorrowStr || t.date > dayBeforeStartStr) return;
        if (t.type === 'caucao_recebido') {
          intermediateNet += Number(t.value || 0);
        } else if (t.type === 'caucao_devolvido') {
          intermediateNet -= Number(t.value || 0);
        }
      });
    }

    return currentCashBalance + intermediateNet;
  }, [selectionMeta.startDate, todayStr, transactions, vehicles, rentals, futureExpenses, currentCashBalance]);

  // Expected Cash Balance at the end of the filtered period (Prognóstico: Saldo de partida + Receitas - Despesas do período)
  const expectedCashBalanceAtEnd = useMemo(() => {
    return cashAtPeriodStart + resultData.revenuesTotal - resultData.expensesTotal;
  }, [cashAtPeriodStart, resultData.revenuesTotal, resultData.expensesTotal]);

  // 3.6. RENTABILIDADE DO NEGÓCIO (COM OU SEM FINANCIAMENTOS FIXOS; SEMPRE EXCLUINDO SAQUES OCASIONAIS DE FRETE/COMPRA/CONSÓRCIO)
  const periodProfitabilityMetrics = useMemo(() => {
    const rev = resultData.revenuesTotal;
    const operationalExp = resultData.expensesOperationalTotal; // Manutenção + Seguros + Taxas + Outras operacionais
    const fin = resultData.expensesFinancingTotal; // Parcelas fixas de financiamento
    const occasionalOutlays = resultData.expensesOccasionalOutlaysTotal; // Saques ocasionais (Frete, Compra, Consórcio) — nunca entram na rentabilidade
    const maint = resultData.expensesMaintenanceTotal;
    const other = resultData.expensesOtherTotal;

    const expWithFinancing = operationalExp + fin;
    const expWithoutFinancing = operationalExp;

    const netWithFinancing = rev - expWithFinancing;
    const netWithoutFinancing = rev - expWithoutFinancing;

    const marginWithFinancingPct = rev > 0 ? (netWithFinancing / rev) * 100 : (expWithFinancing > 0 ? -100 : 0);
    const marginWithoutFinancingPct = rev > 0 ? (netWithoutFinancing / rev) * 100 : (expWithoutFinancing > 0 ? -100 : 0);

    const activeMarginPct = considerFinancingInMargin ? marginWithFinancingPct : marginWithoutFinancingPct;
    const activeNetValue = considerFinancingInMargin ? netWithFinancing : netWithoutFinancing;
    const activeExpenseTotal = considerFinancingInMargin ? expWithFinancing : expWithoutFinancing;
    const activeExpensePct = rev > 0 ? (activeExpenseTotal / rev) * 100 : 0;

    const alternateMarginPct = considerFinancingInMargin ? marginWithoutFinancingPct : marginWithFinancingPct;
    const alternateNetValue = considerFinancingInMargin ? netWithoutFinancing : netWithFinancing;

    const financingPct = rev > 0 ? (fin / rev) * 100 : 0;
    const maintenancePct = rev > 0 ? (maint / rev) * 100 : 0;
    const otherExpPct = rev > 0 ? (other / rev) * 100 : 0;

    return {
      activeMarginPct,
      activeNetValue,
      activeExpensePct,
      alternateMarginPct,
      alternateNetValue,
      marginWithFinancingPct,
      marginWithoutFinancingPct,
      netWithFinancing,
      netWithoutFinancing,
      financingPct,
      maintenancePct,
      otherExpPct,
      fin,
      occasionalOutlays
    };
  }, [resultData, considerFinancingInMargin]);

  const generalBusinessMetrics = useMemo(() => {
    const effectiveTx = (transactions || []).filter(t => t && typeof t === 'object' && t.date && t.date <= todayStr);

    let firstDate = '2026-03-01';
    effectiveTx.forEach(t => {
      if (t.date && t.date < firstDate) firstDate = t.date;
    });

    const revTotal = effectiveTx
      .filter(t => t.type === 'receita')
      .reduce((sum, t) => sum + (Number(t.value) || 0), 0);

    const expTransactions = effectiveTx.filter(t => t.type === 'despesa');
    const expTotal = expTransactions.reduce((sum, t) => sum + (Number(t.value) || 0), 0);

    // Occasional outlays (Frete, Compra, Quitação/Adesão de Consórcio, Ajuste técnico) — never enter recurring margin
    const occasionalOutlaysTotal = expTransactions
      .filter(t => isOccasionalAcquisitionTransaction(t))
      .reduce((sum, t) => sum + (Number(t.value) || 0), 0);

    // Fixed financing installments
    const financingTotal = expTransactions
      .filter(t => isFinancingTransaction(t))
      .reduce((sum, t) => sum + (Number(t.value) || 0), 0);

    const maintenanceTotal = expTransactions
      .filter(t => isMaintenanceTransaction(t))
      .reduce((sum, t) => sum + (Number(t.value) || 0), 0);

    // Pure recurring operational expenses (excluding occasional outlays & fixed financing)
    const operationalExpTotal = Math.max(0, expTotal - occasionalOutlaysTotal - financingTotal);
    const otherExpTotal = Math.max(0, operationalExpTotal - maintenanceTotal);

    const expWithFinancingTotal = operationalExpTotal + financingTotal;
    const expWithoutFinancingTotal = operationalExpTotal;

    const netWithFinancing = revTotal - expWithFinancingTotal;
    const netWithoutFinancing = revTotal - expWithoutFinancingTotal;

    const marginWithFinancingPct = revTotal > 0 ? (netWithFinancing / revTotal) * 100 : (expWithFinancingTotal > 0 ? -100 : 0);
    const marginWithoutFinancingPct = revTotal > 0 ? (netWithoutFinancing / revTotal) * 100 : (expWithoutFinancingTotal > 0 ? -100 : 0);

    const activeMarginPct = considerFinancingInMargin ? marginWithFinancingPct : marginWithoutFinancingPct;
    const activeNetValue = considerFinancingInMargin ? netWithFinancing : netWithoutFinancing;
    const activeExpenseTotal = considerFinancingInMargin ? expWithFinancingTotal : expWithoutFinancingTotal;
    const activeExpensePct = revTotal > 0 ? (activeExpenseTotal / revTotal) * 100 : 0;

    const alternateMarginPct = considerFinancingInMargin ? marginWithoutFinancingPct : marginWithFinancingPct;
    const alternateNetValue = considerFinancingInMargin ? netWithoutFinancing : netWithFinancing;

    const financingPct = revTotal > 0 ? (financingTotal / revTotal) * 100 : 0;
    const maintenancePct = revTotal > 0 ? (maintenanceTotal / revTotal) * 100 : 0;
    const otherExpPct = revTotal > 0 ? (otherExpTotal / revTotal) * 100 : 0;

    // Per-vehicle margins (using the exact same criteria: excluding occasional freight/consortium/purchase outlays)
    const activeVehiclesSummary = (vehicles || [])
      .filter(v => !v.isDeleted && v.status !== 'vendido')
      .map(v => {
        const vRev = effectiveTx
          .filter(t => t.type === 'receita' && t.vehicleId === v.id)
          .reduce((s, t) => s + (Number(t.value) || 0), 0);
        const vExpTx = effectiveTx.filter(t => t.type === 'despesa' && t.vehicleId === v.id);
        const vExpAll = vExpTx.reduce((s, t) => s + (Number(t.value) || 0), 0);
        const vOccasional = vExpTx.filter(t => isOccasionalAcquisitionTransaction(t)).reduce((s, t) => s + (Number(t.value) || 0), 0);
        const vFin = vExpTx.filter(t => isFinancingTransaction(t)).reduce((s, t) => s + (Number(t.value) || 0), 0);
        const vOperExp = Math.max(0, vExpAll - vOccasional - vFin);
        const vNetWithoutFin = vRev - vOperExp;
        const vNetWithFin = vRev - (vOperExp + vFin);
        const marginWithFinPct = vRev > 0 ? (vNetWithFin / vRev) * 100 : 0;
        const marginWithoutFinPct = vRev > 0 ? (vNetWithoutFin / vRev) * 100 : 0;
        return {
          id: v.id,
          plate: v.plate,
          activeMarginPct: considerFinancingInMargin ? marginWithFinPct : marginWithoutFinPct,
          marginWithFinPct,
          marginWithoutFinPct
        };
      });

    const [fY, fM, fD] = firstDate.split('-');
    const [tY, tM, tD] = todayStr.split('-');

    return {
      firstDate,
      firstDateFormatted: `${fD}/${fM}/${fY}`,
      todayFormatted: `${tD}/${tM}/${tY}`,
      revTotal,
      expTotal,
      operationalExpTotal,
      financingTotal,
      occasionalOutlaysTotal,
      maintenanceTotal,
      otherExpTotal,
      activeMarginPct,
      activeNetValue,
      activeExpensePct,
      alternateMarginPct,
      alternateNetValue,
      marginWithFinancingPct,
      marginWithoutFinancingPct,
      netWithFinancing,
      netWithoutFinancing,
      financingPct,
      maintenancePct,
      otherExpPct,
      activeVehiclesSummary
    };
  }, [transactions, vehicles, todayStr, considerFinancingInMargin]);

  // 4. Breakdown by Month in Range (Evolução Consolidada Mês a Mês)
  const crossMonthBreakdown = useMemo(() => {
    if (!selectionMeta.isCrossMonth) return [];

    const monthMap = new Map<string, { label: string; revTotal: number; expTotal: number }>();

    // Pre-populate all months in the selected interval to guarantee complete chronological visibility
    const [startYear, startMonth] = selectionMeta.startDate.split('-').map(Number);
    const [endYear, endMonth] = selectionMeta.endDate.split('-').map(Number);

    let curY = startYear;
    let curM = startMonth;

    while (curY < endYear || (curY === endYear && curM <= endMonth)) {
      const mKey = `${curY}-${String(curM).padStart(2, '0')}`;
      if (!monthMap.has(mKey)) {
        monthMap.set(mKey, { label: '', revTotal: 0, expTotal: 0 });
      }
      curM++;
      if (curM > 12) {
        curM = 1;
        curY++;
      }
    }

    resultData.revenuesItems.forEach(it => {
      const monthKey = it.dueDate.substring(0, 7);
      const cur = monthMap.get(monthKey) || { label: '', revTotal: 0, expTotal: 0 };
      cur.revTotal += it.value;
      monthMap.set(monthKey, cur);
    });

    resultData.expensesItems.forEach(it => {
      const monthKey = it.dueDate.substring(0, 7);
      const cur = monthMap.get(monthKey) || { label: '', revTotal: 0, expTotal: 0 };
      cur.expTotal += it.value;
      monthMap.set(monthKey, cur);
    });

    const sortedMonths = Array.from(monthMap.keys()).sort();

    return sortedMonths.map(monthKey => {
      const data = monthMap.get(monthKey)!;
      const [y, m] = monthKey.split('-').map(Number);
      const dateObj = new Date(y, m - 1, 1);
      const rawMonthName = dateObj.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
      const label = rawMonthName.charAt(0).toUpperCase() + rawMonthName.slice(1);
      const shortLabel = dateObj.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '').toUpperCase();

      return {
        monthKey,
        label,
        shortLabel: `${shortLabel}/${String(y).slice(-2)}`,
        revTotal: data.revTotal,
        expTotal: data.expTotal,
        balance: data.revTotal - data.expTotal
      };
    });
  }, [selectionMeta.isCrossMonth, selectionMeta.startDate, selectionMeta.endDate, resultData]);

  // 5. Days with scheduled or recorded activity
  const activeDaysList = useMemo(() => {
    const { revenuesItems, expensesItems } = resultData;
    const dayMap = new Map<string, { revTotal: number; expTotal: number }>();

    revenuesItems.forEach(it => {
      const cur = dayMap.get(it.dueDate) || { revTotal: 0, expTotal: 0 };
      cur.revTotal += it.value;
      dayMap.set(it.dueDate, cur);
    });

    expensesItems.forEach(it => {
      const cur = dayMap.get(it.dueDate) || { revTotal: 0, expTotal: 0 };
      cur.expTotal += it.value;
      dayMap.set(it.dueDate, cur);
    });

    const sortedDates = Array.from(dayMap.keys()).sort();

    return sortedDates.map(dateStr => {
      const { revTotal, expTotal } = dayMap.get(dateStr)!;
      const [y, m, d] = dateStr.split('-').map(Number);
      const dateObj = new Date(y, m - 1, d);

      const weekdayRaw = dateObj.toLocaleDateString('pt-BR', { weekday: 'long' });
      const dayName = weekdayRaw.charAt(0).toUpperCase() + weekdayRaw.slice(1);
      const shortWeekdayRaw = dateObj.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '');
      const shortDayName = shortWeekdayRaw.charAt(0).toUpperCase() + shortWeekdayRaw.slice(1);

      return {
        dateStr,
        dayNumber: d,
        monthNumber: m,
        year: y,
        dayName,
        shortDayName,
        formattedDate: `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`,
        shortFormattedDate: `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}`,
        revTotal,
        expTotal,
        balance: revTotal - expTotal
      };
    });
  }, [resultData]);

  // Handlers for quick presets
  const handleSetExactMonth = (mKey: string) => {
    const [y, m] = mKey.split('-').map(Number);
    const daysInM = new Date(y, m, 0).getDate();
    setStartDate(`${mKey}-01`);
    setEndDate(`${mKey}-${String(daysInM).padStart(2, '0')}`);
  };

  const handleSetPreset = (preset: 'today' | 'current_month' | 'next_month' | 'last_30' | 'mar_to_oct_2026' | 'full_year_2026' | 'next_12_months') => {
    if (preset === 'today') {
      setStartDate(todayStr);
      setEndDate(todayStr);
    } else if (preset === 'current_month') {
      handleSetExactMonth(todayStr.substring(0, 7));
    } else if (preset === 'next_month') {
      let nextM = currentMonth + 1;
      let nextY = currentYear;
      if (nextM > 12) {
        nextM = 1;
        nextY += 1;
      }
      handleSetExactMonth(`${nextY}-${String(nextM).padStart(2, '0')}`);
    } else if (preset === 'last_30') {
      const endD = new Date(todayStr + 'T12:00:00Z');
      const startD = new Date(endD.getTime() - 29 * 86400000);
      setStartDate(startD.toISOString().split('T')[0]);
      setEndDate(todayStr);
    } else if (preset === 'mar_to_oct_2026') {
      // 8 Months period requested specifically by the user
      setStartDate('2026-03-01');
      setEndDate('2026-10-31');
    } else if (preset === 'full_year_2026') {
      setStartDate('2026-01-01');
      setEndDate('2026-12-31');
    } else if (preset === 'next_12_months') {
      let nextM = currentMonth + 1;
      let nextY = currentYear;
      if (nextM > 12) {
        nextM = 1;
        nextY += 1;
      }
      const startStr = `${nextY}-${String(nextM).padStart(2, '0')}-01`;
      
      let endM = currentMonth + 12;
      let endY = currentYear;
      while (endM > 12) {
        endM -= 12;
        endY += 1;
      }
      const daysInEnd = new Date(endY, endM, 0).getDate();
      const endStr = `${endY}-${String(endM).padStart(2, '0')}-${String(daysInEnd).padStart(2, '0')}`;
      
      setStartDate(startStr);
      setEndDate(endStr);
    }
  };

  const handleSelectDay = (dateStr: string) => {
    if (startDate === dateStr && endDate === dateStr) {
      handleSetExactMonth(dateStr.substring(0, 7));
    } else {
      setStartDate(dateStr);
      setEndDate(dateStr);
    }
  };

  // CSV Export for the active period
  const handleExportCSV = () => {
    let csv = `EXTRATO DETALHADO DO FILTRO POR DIA/PERÍODO\n`;
    csv += `Período Analisado;${selectionMeta.formattedStart} a ${selectionMeta.formattedEnd} (${selectionMeta.daysCount} dias)\n`;
    csv += `Total de Receitas;${formatBRL(resultData.revenuesTotal)}\n`;
    csv += `Total de Despesas;${formatBRL(resultData.expensesTotal)}\n`;
    csv += `Saldo Líquido do Período;${formatBRL(resultData.balance)}\n`;
    csv += `Expectativa de Saldo em Caixa;${formatBRL(expectedCashBalanceAtEnd)}\n\n`;

    csv += `Data;Tipo;Origem;Título;Categoria;Placa;Motorista / Destino;Valor (R$)\n`;

    resultData.revenuesItems.forEach(it => {
      csv += `${it.dueDate};Receita;${it.source === 'contrato' ? 'Contrato Semanal' : 'Lançamento/Programada'};"${it.title}";"${it.category}";"${it.vehiclePlate || 'N/D'}";"${it.tenantName || 'N/D'}";"${formatBRL(it.value)}"\n`;
    });

    resultData.expensesItems.forEach(it => {
      csv += `${it.dueDate};Despesa;${it.source === 'parcelamento' ? 'Parcelamento Futuro' : 'Fixa/Avulsa'};"${it.title}";"${it.category}";"${it.vehiclePlate || 'Geral'}";"N/D";"-${formatBRL(it.value)}"\n`;
    });

    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `Extrato_Periodo_${selectionMeta.startDate}_a_${selectionMeta.endDate}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Filter items by search query
  const filteredRevenues = useMemo(() => {
    if (!searchQuery.trim()) return resultData.revenuesItems;
    const q = searchQuery.toLowerCase();
    return resultData.revenuesItems.filter(it => 
      (it.title && it.title.toLowerCase().includes(q)) ||
      (it.category && it.category.toLowerCase().includes(q)) ||
      (it.tenantName && it.tenantName.toLowerCase().includes(q)) ||
      (it.vehiclePlate && it.vehiclePlate.toLowerCase().includes(q)) ||
      (it.description && it.description.toLowerCase().includes(q))
    );
  }, [resultData.revenuesItems, searchQuery]);

  const filteredExpenses = useMemo(() => {
    if (!searchQuery.trim()) return resultData.expensesItems;
    const q = searchQuery.toLowerCase();
    return resultData.expensesItems.filter(it => 
      (it.title && it.title.toLowerCase().includes(q)) ||
      (it.category && it.category.toLowerCase().includes(q)) ||
      (it.vehiclePlate && it.vehiclePlate.toLowerCase().includes(q)) ||
      (it.description && it.description.toLowerCase().includes(q))
    );
  }, [resultData.expensesItems, searchQuery]);

  return (
    <div className="space-y-6 animate-fade-in w-full max-w-full pb-16">
      
      {/* 1. TOP HEADER & BREADCRUMB */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-700 hover:text-indigo-900 bg-indigo-50 hover:bg-indigo-100 px-3 py-1.5 rounded-xl border border-indigo-200 transition-colors cursor-pointer mb-2 shadow-2xs"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Voltar ao Financeiro Geral</span>
          </button>
          
          <h2 className="text-xl sm:text-2xl font-black font-display text-slate-900 flex items-center gap-2.5">
            <span className="p-2 rounded-xl bg-indigo-600 text-white shadow-sm">
              <SlidersHorizontal className="h-5 w-5" />
            </span>
            <span>Filtro por Dia/Período</span>
            <span className="text-xs font-mono font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 border border-indigo-200">
              Tela Autônoma
            </span>
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 font-sans mt-1">
            Apuração aprofundada: consulte o resultado líquido, extrato detalhado e consolidação mensal de qualquer dia pontual ou período entre meses.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-center flex-wrap">
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold shadow-2xs cursor-pointer transition-all"
            title="Imprimir extrato do período"
          >
            <Printer className="h-3.5 w-3.5 text-slate-500" />
            <span className="hidden sm:inline">Imprimir</span>
          </button>
          
          <button
            type="button"
            onClick={handleExportCSV}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-indigo-300 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-2xs cursor-pointer transition-all"
            title="Exportar dados do período em formato CSV/Excel"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Exportar CSV</span>
          </button>
        </div>
      </div>

      {/* 2. CARD DE CONTROLES DO FILTRO DE DATAS (ERGONOMIA TOTAL & INTERVALO LIVRE) */}
      <div className="bg-white border-2 border-indigo-200 rounded-2xl p-4 sm:p-5 shadow-premium space-y-4">
        
        {/* Presets Rápidos */}
        <div className="space-y-1.5">
          <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider font-mono block">
            Atalhos de Período Pré-Configurados:
          </span>
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => handleSetPreset('today')}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 transition-all cursor-pointer"
            >
              Hoje
            </button>
            <button
              type="button"
              onClick={() => handleSetPreset('current_month')}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 transition-all cursor-pointer"
            >
              Mês Atual
            </button>
            <button
              type="button"
              onClick={() => handleSetPreset('next_month')}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 transition-all cursor-pointer"
            >
              Próximo Mês
            </button>
            <button
              type="button"
              onClick={() => handleSetPreset('last_30')}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 transition-all cursor-pointer"
            >
              Últimos 30 Dias
            </button>
            <button
              type="button"
              onClick={() => handleSetPreset('mar_to_oct_2026')}
              className="px-3 py-1.5 rounded-lg text-xs font-bold bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border border-indigo-300 transition-all cursor-pointer shadow-2xs flex items-center gap-1"
            >
              <CalendarRange className="h-3.5 w-3.5 text-indigo-600" />
              <span>Março a Outubro/2026 (8 Meses)</span>
            </button>
            <button
              type="button"
              onClick={() => handleSetPreset('full_year_2026')}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 transition-all cursor-pointer"
            >
              Ano Vigente (2026)
            </button>
            <button
              type="button"
              onClick={() => handleSetPreset('next_12_months')}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 transition-all cursor-pointer"
            >
              Projeção 12 Meses
            </button>
          </div>
        </div>

        {/* Inputs de Data Inicial e Data Final */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 p-3 bg-slate-50/90 rounded-xl border border-slate-200">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-lg border border-slate-300 shadow-2xs">
              <span className="text-xs font-bold text-slate-500 font-mono">De:</span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="text-xs font-mono font-bold text-slate-800 bg-transparent focus:outline-none cursor-pointer"
              />
            </div>

            <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-lg border border-slate-300 shadow-2xs">
              <span className="text-xs font-bold text-slate-500 font-mono">Até:</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="text-xs font-mono font-bold text-slate-800 bg-transparent focus:outline-none cursor-pointer"
              />
            </div>

            <span className="text-xs font-mono font-black px-2.5 py-1 rounded-md bg-indigo-100 text-indigo-900 border border-indigo-200">
              {selectionMeta.daysCount} {selectionMeta.daysCount === 1 ? 'dia' : 'dias'}
              {selectionMeta.isCrossMonth && ' • Multi-mês'}
            </span>
          </div>

          <button
            type="button"
            onClick={() => handleSetPreset('current_month')}
            className="self-start sm:self-center px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:text-slate-900 bg-white hover:bg-slate-100 border border-slate-300 transition-all flex items-center gap-1.5 cursor-pointer shadow-2xs"
            title="Redefinir para o mês vigente"
          >
            <RotateCcw className="h-3.5 w-3.5 text-slate-500" />
            <span>Redefinir</span>
          </button>
        </div>

        {/* Linha do Tempo Cronológica Completa de Meses (Março/2026 até Projeção Futura) */}
        <div className="space-y-1.5 pt-1">
          <div className="flex items-center justify-between text-xs text-slate-600 font-mono">
            <span className="font-bold text-slate-700 flex items-center gap-1.5">
              <span>Linha do Tempo de Meses Operacionais (2026/2027):</span>
              <span className="text-slate-400 font-normal hidden sm:inline">clique para selecionar um mês diretamente</span>
            </span>
            <span className="text-indigo-800 font-bold truncate">
              {selectionMeta.selectionTitle}
            </span>
          </div>

          <div className="overflow-x-auto pb-1 -mx-1 px-1 scrollbar-none">
            <div className="flex items-end justify-between gap-1 sm:gap-1.5 min-w-[640px]">
              {allOperationalMonths.map((m) => {
                const isSelected = !selectionMeta.isCrossMonth
                  ? m.monthKey === selectionMeta.startDate.substring(0, 7)
                  : (m.monthKey >= selectionMeta.startDate.substring(0, 7) && m.monthKey <= selectionMeta.endDate.substring(0, 7));

                return (
                  <button
                    key={m.monthKey}
                    type="button"
                    onClick={() => handleSetExactMonth(m.monthKey)}
                    className={`flex-1 flex flex-col items-center gap-1 p-1 rounded-lg transition-all cursor-pointer focus:outline-none min-w-[34px] ${
                      isSelected 
                        ? 'bg-indigo-100 ring-2 ring-indigo-500 shadow-xs' 
                        : 'hover:bg-slate-100'
                    }`}
                    title={`${m.label}: Receitas ${formatBRL(m.totalRevenue)} | Despesas ${formatBRL(m.totalExpense)} | Saldo ${formatBRL(m.netValue)}`}
                  >
                    <div className="w-full h-8 bg-slate-200/70 rounded-xs flex flex-col justify-end p-0.5 overflow-hidden">
                      <div
                        style={{ height: '100%' }}
                        className={`w-full rounded-xs transition-all duration-200 ${
                          isSelected
                            ? 'bg-indigo-600'
                            : m.netValue >= 0 ? 'bg-emerald-400' : 'bg-rose-400'
                        }`}
                      />
                    </div>
                    <span className={`text-[9px] font-mono leading-none ${
                      isSelected 
                        ? 'text-indigo-950 font-black underline' 
                        : 'text-slate-600 font-semibold'
                    }`}>
                      {m.shortLabel}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

      </div>

      {/* 3. PAINEL DE DESTAQUE DAS MÉTRICAS DO PERÍODO */}
      <div className="bg-gradient-to-br from-slate-900 via-slate-850 to-indigo-950 text-white rounded-2xl p-4 sm:p-5 shadow-xl border-2 border-indigo-500/40 relative overflow-hidden">
        <div className="absolute top-0 right-0 w-64 h-64 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute bottom-0 left-0 w-64 h-64 bg-rose-500/10 rounded-full blur-3xl pointer-events-none" />

        <div className="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-slate-700/80">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-xl bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 shrink-0">
              <DollarSign className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-300 bg-indigo-500/20 px-2 py-0.5 rounded-full border border-indigo-500/30 font-sans">
                  Resultado Consolidado do Período
                </span>
                <span className="text-xs font-mono font-bold text-slate-200 bg-slate-800/80 px-2 py-0.5 rounded-md border border-slate-700">
                  {selectionMeta.selectionTitle}
                </span>
              </div>
              <p className="text-[11px] text-slate-300 font-sans mt-0.5">
                {selectionMeta.selectionSubtitle}
              </p>
            </div>
          </div>
        </div>

        <div className="relative z-10 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-3.5">
          {/* Receitas */}
          <div className="bg-slate-800/90 rounded-xl p-3.5 border border-emerald-500/30 shadow-inner">
            <div className="flex items-center justify-between text-xs text-emerald-400 font-semibold mb-1">
              <span className="flex items-center gap-1.5">
                <TrendingUp className="h-3.5 w-3.5" />
                Receitas do Período
              </span>
              <span className="text-[10px] bg-emerald-500/20 px-1.5 py-0.2 rounded font-mono text-emerald-300 font-bold">
                {resultData.revenuesItems.length} rec.
              </span>
            </div>
            <div className="text-2xl font-black font-mono text-emerald-400 tracking-tight">
              + {formatBRL(resultData.revenuesTotal)}
            </div>
            <p className="text-[11px] text-slate-300 mt-1 truncate font-sans">
              {resultData.revenuesDriversSummary}
            </p>
          </div>

          {/* Despesas */}
          <div className="bg-slate-800/90 rounded-xl p-3.5 border border-rose-500/30 shadow-inner">
            <div className="flex items-center justify-between text-xs text-rose-400 font-semibold mb-1">
              <span className="flex items-center gap-1.5">
                <TrendingDown className="h-3.5 w-3.5" />
                Despesas do Período
              </span>
              <span className="text-[10px] bg-rose-500/20 px-1.5 py-0.2 rounded font-mono text-rose-300 font-bold">
                {resultData.expensesItems.length} obrig.
              </span>
            </div>
            <div className="text-2xl font-black font-mono text-rose-400 tracking-tight">
              - {formatBRL(resultData.expensesTotal)}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 mt-2">
              <span className="text-[10px] font-mono font-bold bg-purple-950/80 text-purple-300 px-1.5 py-0.5 rounded border border-purple-500/40">
                Financ: {formatBRL(resultData.expensesFinancingTotal)}
              </span>
              <span className="text-[10px] font-mono font-bold bg-amber-950/80 text-amber-300 px-1.5 py-0.5 rounded border border-amber-500/40">
                Manut: {formatBRL(resultData.expensesMaintenanceTotal)}
              </span>
              {resultData.expensesOtherTotal > 0 && (
                <span className="text-[10px] font-mono text-slate-400 bg-slate-900/80 px-1.5 py-0.5 rounded border border-slate-700">
                  Outras: {formatBRL(resultData.expensesOtherTotal)}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-300 mt-1.5 truncate font-sans">
              {resultData.expensesSummary}
            </p>
          </div>

          {/* Saldo Líquido do Período */}
          <div className={`rounded-xl p-3.5 border shadow-inner ${
            resultData.balance >= 0
              ? 'bg-slate-800/90 border-indigo-500/40'
              : 'bg-rose-950/80 border-rose-500/60'
          }`}>
            <div className="flex items-center justify-between text-xs font-semibold mb-1">
              <span className={resultData.balance >= 0 ? 'text-indigo-300' : 'text-rose-300'}>
                Saldo Líquido Apurado
              </span>
              <span className={`text-[10px] px-1.5 py-0.2 rounded font-mono font-bold ${
                resultData.balance >= 0 ? 'bg-indigo-500/30 text-indigo-200' : 'bg-rose-500/30 text-rose-200'
              }`}>
                {resultData.balance >= 0 ? 'Superávit' : 'Déficit'}
              </span>
            </div>
            <div className={`text-2xl font-black font-mono tracking-tight ${
              resultData.balance >= 0 ? 'text-indigo-200' : 'text-rose-300'
            }`}>
              {resultData.balance >= 0 ? '+ ' : ''}
              {formatBRL(resultData.balance)}
            </div>
            <p className="text-[11px] text-slate-300 mt-1 font-sans">
              {resultData.balance >= 0 ? 'Resultado operacional positivo no recorte' : 'Necessidade de cobertura no período'}
            </p>
          </div>

          {/* Expectativa de Saldo em Caixa */}
          <div className={`rounded-xl p-3.5 border shadow-inner ${
            expectedCashBalanceAtEnd >= 0
              ? 'bg-emerald-950/80 border-emerald-500/60'
              : 'bg-rose-950/80 border-rose-500/60'
          }`}>
            <div className="flex items-center justify-between text-xs font-semibold mb-1">
              <span className={expectedCashBalanceAtEnd >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
                Expectativa em Caixa
              </span>
              <span className={`text-[10px] px-1.5 py-0.2 rounded font-mono font-bold ${
                expectedCashBalanceAtEnd >= 0 ? 'bg-emerald-500/30 text-emerald-200' : 'bg-rose-500/30 text-rose-200'
              }`}>
                {expectedCashBalanceAtEnd >= 0 ? 'Conciliado' : 'Alerta'}
              </span>
            </div>
            <div className={`text-2xl font-black font-mono tracking-tight ${
              expectedCashBalanceAtEnd >= 0 ? 'text-emerald-300' : 'text-rose-300'
            }`}>
              {formatBRL(expectedCashBalanceAtEnd)}
            </div>
            <div className="mt-1 flex flex-col gap-0.5 text-[11px] font-sans">
              <p className="text-slate-300 truncate">
                Posição prevista em {selectionMeta.formattedEnd}
              </p>
              <p className="text-[10px] font-mono text-emerald-400/90 truncate">
                Partida {formatBRL(cashAtPeriodStart)} {resultData.balance >= 0 ? '+' : '−'} {formatBRL(Math.abs(resultData.balance))} líq.
              </p>
            </div>
          </div>
        </div>

        {/* BOX RENTABILIDADE DO NEGÓCIO (PERÍODO SELECIONADO + PERÍODO GERAL DO NEGÓCIO) */}
        <div 
          id="box-rentabilidade-negocio"
          className="relative z-10 mt-4 rounded-2xl bg-gradient-to-r from-slate-950 via-indigo-950/90 to-slate-900 border-2 border-indigo-400/50 p-4 sm:p-5 shadow-2xl overflow-hidden"
        >
          <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-3.5 border-b border-indigo-500/30 pb-3.5">
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="p-1.5 rounded-lg bg-indigo-500/30 text-indigo-300 border border-indigo-400/40 shrink-0">
                  <Percent className="h-4 w-4" />
                </span>
                <span className="text-[10px] font-mono font-black uppercase tracking-widest text-indigo-300 bg-indigo-900/60 px-2.5 py-0.5 rounded-full border border-indigo-500/40">
                  {considerFinancingInMargin
                    ? 'MARGEM LÍQUIDA (COM FINANCIAMENTOS FIXOS)'
                    : 'MARGEM OPERACIONAL (SEM FINANCIAMENTOS)'}
                </span>
                {(() => {
                  const diffPp = periodProfitabilityMetrics.activeMarginPct - generalBusinessMetrics.activeMarginPct;
                  return (
                    <span className={`text-[10px] font-mono font-bold px-2.5 py-0.5 rounded-full border ${
                      diffPp >= 0
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                        : 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                    }`}>
                      {diffPp >= 0 ? `+${diffPp.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} p.p. acima` : `${diffPp.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} p.p. vs.`} média geral
                    </span>
                  );
                })()}
              </div>
              <h3 className="text-base sm:text-lg font-black font-display text-white tracking-tight">
                Rentabilidade do Negócio
              </h3>
              <p className="text-xs text-indigo-200/90 font-sans leading-relaxed">
                Saques ocasionais para frete, compra e quitação/adesão de consórcio não entram neste cálculo. Use a opção ao lado para incluir ou desconsiderar o custo fixo dos financiamentos.
              </p>
            </div>

            {/* CHECKBOX INTERATIVO: CONSIDERAR FINANCIAMENTOS OU NÃO */}
            <label
              htmlFor="toggle-consider-financing"
              className={`flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border cursor-pointer transition-all select-none shrink-0 ${
                considerFinancingInMargin
                  ? 'bg-purple-950/80 border-purple-400/60 text-purple-100 shadow-sm'
                  : 'bg-slate-900/90 border-slate-700 text-slate-300 hover:border-indigo-400/50'
              }`}
            >
              <input
                id="toggle-consider-financing"
                type="checkbox"
                checked={considerFinancingInMargin}
                onChange={(e) => setConsiderFinancingInMargin(e.target.checked)}
                className="h-4 w-4 rounded border-purple-400 text-purple-600 focus:ring-purple-500 cursor-pointer accent-purple-500"
              />
              <div className="flex flex-col">
                <span className="text-xs font-bold font-sans leading-tight text-white">
                  Considerar Financiamentos
                </span>
                <span className="text-[10px] font-mono text-indigo-200/80">
                  {considerFinancingInMargin
                    ? 'Ativo: Descontando parcelas fixas'
                    : 'Inativo: Exibindo margem sem financ.'}
                </span>
              </div>
            </label>
          </div>

          <div className="relative z-10 grid grid-cols-1 lg:grid-cols-2 gap-4 pt-4">
            {/* LADO 1: RENTABILIDADE NO PERÍODO SELECIONADO (FILTRO ATIVO) */}
            <div className={`rounded-xl p-4 border shadow-inner flex flex-col justify-between ${
              periodProfitabilityMetrics.activeMarginPct >= 0
                ? 'bg-slate-900/90 border-indigo-500/50'
                : 'bg-rose-950/60 border-rose-500/50'
            }`}>
              <div>
                <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-indigo-400"></span>
                    <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-indigo-200">
                      Rentabilidade no Período Filtrado
                    </span>
                  </div>
                  <span className="text-[10px] font-mono font-semibold text-slate-300 bg-slate-800 px-2 py-0.5 rounded border border-slate-700 truncate max-w-full">
                    {selectionMeta.selectionTitle}
                  </span>
                </div>

                <div className="flex items-baseline justify-between gap-3 flex-wrap my-2">
                  <div>
                    <span className="text-[10px] font-mono uppercase text-slate-300 block">
                      {considerFinancingInMargin
                        ? 'Margem Líquida do Período (C/ Financ.)'
                        : 'Margem Líquida do Período (S/ Financ.)'}
                    </span>
                    <div className={`font-mono text-3xl sm:text-4xl font-black tracking-tight ${
                      periodProfitabilityMetrics.activeMarginPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}>
                      {periodProfitabilityMetrics.activeMarginPct >= 0 ? '+' : ''}
                      {periodProfitabilityMetrics.activeMarginPct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%
                    </div>
                    <span className="text-[11px] font-mono text-emerald-300/90 block mt-0.5">
                      Resultado: {periodProfitabilityMetrics.activeNetValue >= 0 ? '+' : ''}{formatBRL(periodProfitabilityMetrics.activeNetValue)}
                    </span>
                  </div>

                  <div className="text-left sm:text-right bg-slate-950/70 px-3 py-2 rounded-lg border border-slate-800">
                    <span className="text-[10px] font-mono uppercase text-slate-400 block">
                      {considerFinancingInMargin
                        ? 'Referência Sem Financiamentos'
                        : 'Referência Com Financiamentos'}
                    </span>
                    <span className={`font-mono text-sm sm:text-base font-black ${
                      periodProfitabilityMetrics.alternateMarginPct >= 0 ? 'text-indigo-300' : 'text-rose-300'
                    }`}>
                      {periodProfitabilityMetrics.alternateMarginPct >= 0 ? '+' : ''}
                      {periodProfitabilityMetrics.alternateMarginPct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%
                    </span>
                    <span className="text-[10px] font-mono text-slate-400 block">
                      ({formatBRL(periodProfitabilityMetrics.alternateNetValue)})
                    </span>
                  </div>
                </div>

                {/* Barra de Composição Percentual do Período */}
                <div className="mt-3 space-y-1.5">
                  <div className="flex items-center justify-between text-[10px] font-mono text-slate-300">
                    <span>Despesas Consideradas: <strong className="text-rose-300">{periodProfitabilityMetrics.activeExpensePct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%</strong></span>
                    <span>Retorno Líquido: <strong className={periodProfitabilityMetrics.activeMarginPct >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{periodProfitabilityMetrics.activeMarginPct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%</strong></span>
                  </div>
                  <div className="h-2.5 w-full bg-slate-800 rounded-full overflow-hidden flex">
                    {considerFinancingInMargin && (
                      <div
                        style={{ width: `${Math.min(100, Math.max(0, periodProfitabilityMetrics.financingPct))}%` }}
                        className="bg-purple-500 h-full transition-all duration-500"
                        title={`Financiamentos Fixos: ${periodProfitabilityMetrics.financingPct.toFixed(1)}%`}
                      />
                    )}
                    <div
                      style={{ width: `${Math.min(100, Math.max(0, periodProfitabilityMetrics.maintenancePct))}%` }}
                      className="bg-amber-500 h-full transition-all duration-500"
                      title={`Manutenção: ${periodProfitabilityMetrics.maintenancePct.toFixed(1)}%`}
                    />
                    <div
                      style={{ width: `${Math.min(100, Math.max(0, periodProfitabilityMetrics.otherExpPct))}%` }}
                      className="bg-rose-500 h-full transition-all duration-500"
                      title={`Outras Despesas Operacionais: ${periodProfitabilityMetrics.otherExpPct.toFixed(1)}%`}
                    />
                    {periodProfitabilityMetrics.activeMarginPct > 0 && (
                      <div
                        style={{ width: `${Math.min(100, Math.max(0, periodProfitabilityMetrics.activeMarginPct))}%` }}
                        className="bg-emerald-400 h-full transition-all duration-500"
                        title={`Rentabilidade Líquida: ${periodProfitabilityMetrics.activeMarginPct.toFixed(1)}%`}
                      />
                    )}
                  </div>
                </div>
              </div>

              <div className="mt-3 pt-2.5 border-t border-slate-800 flex flex-wrap items-center justify-between gap-1.5 text-[10px] font-mono text-slate-300">
                <span className={`px-2 py-0.5 rounded border ${
                  considerFinancingInMargin
                    ? 'bg-purple-950/70 text-purple-300 border-purple-500/30'
                    : 'bg-slate-900/50 text-slate-500 border-slate-800 line-through'
                }`}>
                  Financ: {periodProfitabilityMetrics.financingPct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%
                </span>
                <span className="px-2 py-0.5 rounded bg-amber-950/70 text-amber-300 border border-amber-500/30">
                  Manut: {periodProfitabilityMetrics.maintenancePct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%
                </span>
                <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                  Outras Oper.: {periodProfitabilityMetrics.otherExpPct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%
                </span>
                {periodProfitabilityMetrics.occasionalOutlays > 0 && (
                  <span className="px-2 py-0.5 rounded bg-slate-950 text-slate-400 border border-slate-800" title="Saques ocasionais (frete, compra, consórcio) ignorados na margem">
                    Saques Ocasionais (Ignorados): {formatBRL(periodProfitabilityMetrics.occasionalOutlays)}
                  </span>
                )}
              </div>
            </div>

            {/* LADO 2: RENTABILIDADE DO PERÍODO GERAL DO NEGÓCIO (SEMPRE EXIBIDA) */}
            <div className={`rounded-xl p-4 border shadow-inner flex flex-col justify-between ${
              generalBusinessMetrics.activeMarginPct >= 0
                ? 'bg-emerald-950/40 border-emerald-500/50'
                : 'bg-rose-950/60 border-rose-500/50'
            }`}>
              <div>
                <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-400"></span>
                    <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-emerald-200">
                      Rentabilidade do Período Geral do Negócio
                    </span>
                  </div>
                  <span className="text-[10px] font-mono font-semibold text-emerald-200 bg-emerald-950/80 px-2 py-0.5 rounded border border-emerald-500/40">
                    Acumulado ({generalBusinessMetrics.firstDateFormatted} a {generalBusinessMetrics.todayFormatted})
                  </span>
                </div>

                <div className="flex items-baseline justify-between gap-3 flex-wrap my-2">
                  <div>
                    <span className="text-[10px] font-mono uppercase text-slate-300 block">
                      {considerFinancingInMargin
                        ? 'Margem Líquida Geral (C/ Financ.)'
                        : 'Margem Líquida Geral (S/ Financ.)'}
                    </span>
                    <div className={`font-mono text-3xl sm:text-4xl font-black tracking-tight ${
                      generalBusinessMetrics.activeMarginPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}>
                      {generalBusinessMetrics.activeMarginPct >= 0 ? '+' : ''}
                      {generalBusinessMetrics.activeMarginPct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%
                    </div>
                    <span className="text-[11px] font-mono text-emerald-300/90 block mt-0.5">
                      Líq. Geral: {generalBusinessMetrics.activeNetValue >= 0 ? '+' : ''}{formatBRL(generalBusinessMetrics.activeNetValue)} / Fat.: {formatBRL(generalBusinessMetrics.revTotal)}
                    </span>
                  </div>

                  <div className="text-left sm:text-right bg-slate-950/70 px-3 py-2 rounded-lg border border-slate-800">
                    <span className="text-[10px] font-mono uppercase text-slate-400 block">
                      {considerFinancingInMargin
                        ? 'Referência Sem Financiamentos'
                        : 'Referência Com Financiamentos'}
                    </span>
                    <span className={`font-mono text-sm sm:text-base font-black ${
                      generalBusinessMetrics.alternateMarginPct >= 0 ? 'text-emerald-300' : 'text-rose-300'
                    }`}>
                      {generalBusinessMetrics.alternateMarginPct >= 0 ? '+' : ''}
                      {generalBusinessMetrics.alternateMarginPct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%
                    </span>
                    <span className="text-[10px] font-mono text-slate-400 block">
                      ({formatBRL(generalBusinessMetrics.alternateNetValue)})
                    </span>
                  </div>
                </div>

                {/* Referência Individual dos Carros da Frota */}
                {generalBusinessMetrics.activeVehiclesSummary.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {generalBusinessMetrics.activeVehiclesSummary.map(v => (
                      <span
                        key={v.id}
                        className="text-[10px] font-mono bg-slate-900/90 text-slate-200 px-2 py-0.5 rounded border border-emerald-500/30"
                      >
                        <strong className="text-emerald-300">{v.plate}</strong>:{' '}
                        {v.activeMarginPct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%{' '}
                        {considerFinancingInMargin ? 'c/ financ.' : 's/ financ.'}
                      </span>
                    ))}
                  </div>
                )}

                {/* Barra de Composição Percentual Geral */}
                <div className="mt-3 space-y-1.5">
                  <div className="flex items-center justify-between text-[10px] font-mono text-slate-300">
                    <span>Despesas Consideradas: <strong className="text-rose-300">{generalBusinessMetrics.activeExpensePct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%</strong></span>
                    <span>Retorno Geral: <strong className={generalBusinessMetrics.activeMarginPct >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{generalBusinessMetrics.activeMarginPct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%</strong></span>
                  </div>
                  <div className="h-2.5 w-full bg-slate-800 rounded-full overflow-hidden flex">
                    {considerFinancingInMargin && (
                      <div
                        style={{ width: `${Math.min(100, Math.max(0, generalBusinessMetrics.financingPct))}%` }}
                        className="bg-purple-500 h-full transition-all duration-500"
                        title={`Financiamentos Fixos Gerais: ${generalBusinessMetrics.financingPct.toFixed(1)}%`}
                      />
                    )}
                    <div
                      style={{ width: `${Math.min(100, Math.max(0, generalBusinessMetrics.maintenancePct))}%` }}
                      className="bg-amber-500 h-full transition-all duration-500"
                      title={`Manutenção Geral: ${generalBusinessMetrics.maintenancePct.toFixed(1)}%`}
                    />
                    <div
                      style={{ width: `${Math.min(100, Math.max(0, generalBusinessMetrics.otherExpPct))}%` }}
                      className="bg-rose-500 h-full transition-all duration-500"
                      title={`Outras Despesas Operacionais Gerais: ${generalBusinessMetrics.otherExpPct.toFixed(1)}%`}
                    />
                    {generalBusinessMetrics.activeMarginPct > 0 && (
                      <div
                        style={{ width: `${Math.min(100, Math.max(0, generalBusinessMetrics.activeMarginPct))}%` }}
                        className="bg-emerald-400 h-full transition-all duration-500"
                        title={`Rentabilidade Líquida Geral: ${generalBusinessMetrics.activeMarginPct.toFixed(1)}%`}
                      />
                    )}
                  </div>
                </div>
              </div>

              <div className="mt-3 pt-2.5 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-1.5 text-[10px] font-mono text-slate-300">
                <span className={`px-2 py-0.5 rounded border ${
                  considerFinancingInMargin
                    ? 'bg-purple-950/70 text-purple-300 border-purple-500/30'
                    : 'bg-slate-900/50 text-slate-500 border-slate-800 line-through'
                }`}>
                  Financ Geral: {generalBusinessMetrics.financingPct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%
                </span>
                <span className="px-2 py-0.5 rounded bg-amber-950/70 text-amber-300 border border-amber-500/30">
                  Manut Geral: {generalBusinessMetrics.maintenancePct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%
                </span>
                <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                  Outras Oper.: {generalBusinessMetrics.otherExpPct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%
                </span>
                {generalBusinessMetrics.occasionalOutlaysTotal > 0 && (
                  <span className="px-2 py-0.5 rounded bg-slate-950 text-slate-400 border border-slate-800" title="Frete, compra e quitação/adesão de consórcio ignorados na rentabilidade">
                    Saques Ocasionais (Ignorados): {formatBRL(generalBusinessMetrics.occasionalOutlaysTotal)}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 4. EVOLUÇÃO CONSOLIDADA MÊS A MÊS NO PERÍODO COMPLEXO (TOTALMENTE CONCILIADA) */}
      {selectionMeta.isCrossMonth && crossMonthBreakdown.length > 0 && (
        <div className="bg-gradient-to-br from-indigo-900/10 via-slate-50 to-indigo-50/30 border-2 border-indigo-200/80 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-indigo-100 pb-2.5">
            <div className="flex items-center gap-2">
              <span className="p-1.5 rounded-lg bg-indigo-600 text-white shadow-2xs">
                <Layers className="h-4 w-4" />
              </span>
              <div>
                <h4 className="text-xs sm:text-sm font-bold text-slate-900 font-sans flex items-center gap-2">
                  <span>Evolução Consolidada Mês a Mês ({crossMonthBreakdown.length} Meses no Período)</span>
                  <span className="text-[10px] font-mono font-bold bg-indigo-100 text-indigo-800 px-2 py-0.5 rounded-full border border-indigo-200">
                    Recorte Multi-Mês
                  </span>
                </h4>
                <p className="text-[11px] text-slate-500 font-sans">
                  Demonstração detalhada de cada mês dentro do intervalo selecionado ({selectionMeta.formattedStart} a {selectionMeta.formattedEnd}).
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5 pt-1">
            {crossMonthBreakdown.map((mb) => {
              const isSuperavit = mb.balance >= 0;
              return (
                <div
                  key={mb.monthKey}
                  className="bg-white border border-slate-200 hover:border-indigo-300 rounded-xl p-3 shadow-2xs hover:shadow-xs transition-all space-y-2 group"
                >
                  <div className="flex items-center justify-between border-b border-slate-100 pb-1.5">
                    <span className="text-xs font-bold font-sans text-slate-800">
                      {mb.label}
                    </span>
                    <span className={`text-[10px] font-black font-mono px-1.5 py-0.5 rounded ${
                      isSuperavit ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/60' : 'bg-rose-50 text-rose-700 border border-rose-200/60'
                    }`}>
                      {isSuperavit ? 'Superávit' : 'Déficit'}
                    </span>
                  </div>

                  <div className="space-y-1 text-xs font-mono">
                    <div className="flex items-center justify-between text-slate-600">
                      <span className="flex items-center gap-1 text-[11px]">
                        <TrendingUp className="h-3 w-3 text-emerald-600" />
                        Receitas:
                      </span>
                      <span className="font-bold text-emerald-700">
                        + {formatBRL(mb.revTotal)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-slate-600">
                      <span className="flex items-center gap-1 text-[11px]">
                        <TrendingDown className="h-3 w-3 text-rose-500" />
                        Despesas:
                      </span>
                      <span className="font-bold text-rose-600">
                        - {formatBRL(mb.expTotal)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between pt-1 border-t border-slate-100 font-bold">
                      <span className="text-slate-700 text-[11px]">Saldo Líquido:</span>
                      <span className={isSuperavit ? 'text-emerald-700 font-black' : 'text-rose-700 font-black'}>
                        {isSuperavit ? '+ ' : ''}{formatBRL(mb.balance)}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleSetExactMonth(mb.monthKey)}
                    className="w-full text-center py-1 text-[10px] font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-md transition-colors cursor-pointer border border-indigo-100"
                  >
                    Ver somente este mês →
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 5. DIAS COM MOVIMENTAÇÃO NO PERÍODO (TABELA EM COLUNAS DEVIDAMENTE ALINHADAS) */}
      {activeDaysList.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-2xs space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 border-b border-slate-100 pb-2.5">
            <span className="text-xs sm:text-sm font-bold text-slate-800 uppercase tracking-wider font-mono flex items-center gap-2">
              <Calendar className="h-4 w-4 text-indigo-600 shrink-0" />
              <span>Dias com Movimentação no Período ({activeDaysList.length} dias)</span>
            </span>
            <span className="text-[11px] text-slate-500 font-sans">
              Clique em qualquer linha para filtrar individualmente a data (ou clique novamente para voltar ao mês)
            </span>
          </div>

          <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
            <div className="max-h-[420px] overflow-y-auto overflow-x-hidden">
              <table className="w-full table-fixed border-collapse text-left">
                <thead className="sticky top-0 z-10 bg-slate-100 border-b border-slate-200 text-[10px] sm:text-[11px] font-mono font-bold uppercase tracking-wider text-slate-600">
                  <tr>
                    <th className="w-[37%] sm:w-[40%] py-2.5 px-3 sm:px-4 text-left">
                      Data / Dia da Semana
                    </th>
                    <th className="w-[21%] sm:w-[20%] py-2.5 px-2 sm:px-4 text-right text-emerald-800">
                      Receitas (+)
                    </th>
                    <th className="w-[21%] sm:w-[20%] py-2.5 px-2 sm:px-4 text-right text-rose-800">
                      Despesas (-)
                    </th>
                    <th className="w-[21%] sm:w-[20%] py-2.5 px-3 sm:px-4 text-right text-slate-800">
                      Saldo do Dia
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs font-mono tabular-nums">
                  {activeDaysList.map((d) => {
                    const isExactSingleDay = startDate === d.dateStr && endDate === d.dateStr;
                    const isDayPositive = d.balance >= 0;

                    return (
                      <tr
                        key={d.dateStr}
                        onClick={() => handleSelectDay(d.dateStr)}
                        className={`transition-colors cursor-pointer ${
                          isExactSingleDay
                            ? 'bg-indigo-700 text-white font-semibold'
                            : 'bg-white hover:bg-indigo-50/70 text-slate-800'
                        }`}
                      >
                        {/* COLUNA 1: DATA E DIA DA SEMANA */}
                        <td className="py-2.5 px-3 sm:px-4 align-middle">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`px-2 py-0.5 rounded text-[11px] sm:text-xs font-mono font-bold shrink-0 ${
                              isExactSingleDay
                                ? 'bg-indigo-900 text-indigo-100 border border-indigo-400/40'
                                : 'bg-indigo-50 text-indigo-800 border border-indigo-200/80'
                            }`}>
                              {d.formattedDate}
                            </span>
                            <span className={`text-xs font-sans truncate ${
                              isExactSingleDay ? 'text-indigo-100 font-semibold' : 'text-slate-600 font-medium'
                            }`}>
                              {d.dayName}
                            </span>
                            {isExactSingleDay && (
                              <span className="text-[9px] font-mono uppercase bg-white/20 text-white px-1.5 py-0.5 rounded">
                                Filtro Ativo
                              </span>
                            )}
                          </div>
                        </td>

                        {/* COLUNA 2: RECEITAS */}
                        <td className="py-2.5 px-2 sm:px-4 text-right align-middle whitespace-nowrap">
                          {d.revTotal > 0 ? (
                            <span className={`inline-block px-2 py-0.5 rounded font-bold text-[11px] sm:text-xs ${
                              isExactSingleDay
                                ? 'bg-emerald-900/80 text-emerald-200 border border-emerald-400/40'
                                : 'bg-emerald-50 text-emerald-700 border border-emerald-200/80'
                            }`}>
                              + {formatBRL(d.revTotal)}
                            </span>
                          ) : (
                            <span className={isExactSingleDay ? 'text-indigo-300/60' : 'text-slate-300'}>
                              —
                            </span>
                          )}
                        </td>

                        {/* COLUNA 3: DESPESAS */}
                        <td className="py-2.5 px-2 sm:px-4 text-right align-middle whitespace-nowrap">
                          {d.expTotal > 0 ? (
                            <span className={`inline-block px-2 py-0.5 rounded font-bold text-[11px] sm:text-xs ${
                              isExactSingleDay
                                ? 'bg-rose-900/80 text-rose-200 border border-rose-400/40'
                                : 'bg-rose-50 text-rose-700 border border-rose-200/80'
                            }`}>
                              - {formatBRL(d.expTotal)}
                            </span>
                          ) : (
                            <span className={isExactSingleDay ? 'text-indigo-300/60' : 'text-slate-300'}>
                              —
                            </span>
                          )}
                        </td>

                        {/* COLUNA 4: SALDO DO DIA */}
                        <td className={`py-2.5 px-3 sm:px-4 text-right align-middle whitespace-nowrap font-black text-[11px] sm:text-xs ${
                          isExactSingleDay
                            ? 'text-white'
                            : isDayPositive
                              ? 'text-emerald-700'
                              : 'text-rose-600'
                        }`}>
                          {isDayPositive ? '+ ' : ''}{formatBRL(d.balance)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="bg-slate-50 border-t-2 border-slate-200 text-[11px] sm:text-xs font-mono font-bold tabular-nums">
                  <tr>
                    <td className="py-2.5 px-3 sm:px-4 text-slate-700 uppercase">
                      Total do Período ({activeDaysList.length} dias)
                    </td>
                    <td className="py-2.5 px-2 sm:px-4 text-right text-emerald-700 whitespace-nowrap">
                      + {formatBRL(resultData.revenuesTotal)}
                    </td>
                    <td className="py-2.5 px-2 sm:px-4 text-right text-rose-600 whitespace-nowrap">
                      - {formatBRL(resultData.expensesTotal)}
                    </td>
                    <td className={`py-2.5 px-3 sm:px-4 text-right font-black whitespace-nowrap ${
                      resultData.balance >= 0 ? 'text-emerald-700' : 'text-rose-600'
                    }`}>
                      {resultData.balance >= 0 ? '+ ' : ''}{formatBRL(resultData.balance)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 6. EXTRATO DETALHADO DOS LANÇAMENTOS DO PERÍODO */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-2xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
          <div>
            <h3 className="text-sm sm:text-base font-bold text-slate-900 font-display flex items-center gap-2">
              <CalendarDays className="h-4.5 w-4.5 text-indigo-600" />
              <span>Extrato Detalhado de Lançamentos ({resultData.revenuesItems.length + resultData.expensesItems.length} itens)</span>
            </h3>
            <p className="text-xs text-slate-500 font-sans">
              Transações e obrigações apuradas estritamente dentro do intervalo de {selectionMeta.formattedStart} a {selectionMeta.formattedEnd}.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* Campo de Busca Rápida */}
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                placeholder="Buscar motorista, placa, categoria..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 text-xs bg-white text-slate-800 focus:outline-none focus:ring-1 focus:ring-indigo-500 w-48 sm:w-60 shadow-2xs"
              />
            </div>

            {/* Alternador de Visualização */}
            <div className="flex items-center bg-slate-100 border border-slate-200 rounded-lg p-0.5 text-xs font-semibold shadow-2xs">
              <button
                type="button"
                onClick={() => setViewMode('split')}
                className={`px-2.5 py-1 rounded-md transition-all cursor-pointer flex items-center gap-1 ${
                  viewMode === 'split' ? 'bg-white text-indigo-900 shadow-2xs font-bold' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <LayoutList className="h-3 w-3" />
                <span>Lado a Lado</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('timeline')}
                className={`px-2.5 py-1 rounded-md transition-all cursor-pointer flex items-center gap-1 ${
                  viewMode === 'timeline' ? 'bg-white text-indigo-900 shadow-2xs font-bold' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Table className="h-3 w-3" />
                <span>Tabela Diária</span>
              </button>
            </div>
          </div>
        </div>

        {viewMode === 'split' ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Coluna de Receitas */}
            <div className="bg-white border border-emerald-200 rounded-xl overflow-hidden shadow-2xs">
              <div className="bg-emerald-50/90 px-3.5 py-2.5 border-b border-emerald-200 flex items-center justify-between">
                <span className="text-xs font-bold text-emerald-900 flex items-center gap-1.5 font-sans">
                  <TrendingUp className="h-4 w-4 text-emerald-700" />
                  Receitas ({filteredRevenues.length})
                </span>
                <span className="font-mono text-sm font-black text-emerald-800">
                  + {formatBRL(filteredRevenues.reduce((s, i) => s + i.value, 0))}
                </span>
              </div>
              <div className="p-2 space-y-1.5 max-h-[440px] overflow-y-auto scrollbar-thin">
                {filteredRevenues.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-400 font-sans">
                    Nenhum recebimento encontrado para os critérios selecionados.
                  </div>
                ) : (
                  filteredRevenues.map((item) => (
                    <div key={item.id} className="p-2.5 rounded-lg bg-emerald-50/40 border border-emerald-100 hover:bg-emerald-50 flex items-center justify-between text-xs transition-colors">
                      <div className="min-w-0 flex-1 pr-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-bold text-slate-800 truncate">{item.title}</span>
                          <span className="font-mono text-[10px] font-bold text-emerald-800 bg-emerald-100 px-1.5 py-0.2 rounded">
                            {item.dueDate ? `${item.dueDate.split('-')[2]}/${item.dueDate.split('-')[1]}/${item.dueDate.split('-')[0]}` : ''}
                          </span>
                          {item.vehiclePlate && (
                            <span className="text-[9px] font-mono bg-slate-200 text-slate-700 px-1 py-0.2 rounded font-bold">
                              {item.vehiclePlate}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 truncate mt-0.5">
                          {item.tenantName ? `Motorista: ${item.tenantName} • ` : ''}{item.description || item.installmentLabel}
                        </p>
                      </div>
                      <div className="shrink-0 font-mono font-bold text-emerald-700 text-right">
                        + {formatBRL(item.value)}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Coluna de Despesas */}
            <div className="bg-white border border-rose-200 rounded-xl overflow-hidden shadow-2xs">
              <div className="bg-rose-50/90 px-3.5 py-2.5 border-b border-rose-200 flex items-center justify-between">
                <span className="text-xs font-bold text-rose-900 flex items-center gap-1.5 font-sans">
                  <TrendingDown className="h-4 w-4 text-rose-700" />
                  Despesas & Obrigações ({filteredExpenses.length})
                </span>
                <span className="font-mono text-sm font-black text-rose-700">
                  - {formatBRL(filteredExpenses.reduce((s, i) => s + i.value, 0))}
                </span>
              </div>
              <div className="p-2 space-y-1.5 max-h-[440px] overflow-y-auto scrollbar-thin">
                {filteredExpenses.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-400 font-sans">
                    Nenhuma despesa encontrada para os critérios selecionados.
                  </div>
                ) : (
                  filteredExpenses.map((item) => (
                    <div key={item.id} className="p-2.5 rounded-lg bg-rose-50/40 border border-rose-100 hover:bg-rose-50 flex items-center justify-between text-xs transition-colors">
                      <div className="min-w-0 flex-1 pr-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-bold text-slate-800 truncate">{item.title}</span>
                          <span className="font-mono text-[10px] font-bold text-rose-800 bg-rose-100 px-1.5 py-0.2 rounded">
                            {item.dueDate ? `${item.dueDate.split('-')[2]}/${item.dueDate.split('-')[1]}/${item.dueDate.split('-')[0]}` : ''}
                          </span>
                          <span className="text-[9px] font-semibold bg-rose-50 text-rose-700 border border-rose-200 px-1 py-0.2 rounded">
                            {item.category}
                          </span>
                          {item.vehiclePlate && (
                            <span className="text-[9px] font-mono bg-slate-200 text-slate-700 px-1 py-0.2 rounded font-bold">
                              {item.vehiclePlate}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 truncate mt-0.5">
                          {item.description || item.installmentLabel}
                        </p>
                      </div>
                      <div className="shrink-0 font-mono font-bold text-rose-600 text-right">
                        - {formatBRL(item.value)}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        ) : (
          /* Tabela Diária Consolidada */
          <div className="border border-slate-200 rounded-xl overflow-hidden shadow-2xs max-h-[460px] overflow-y-auto scrollbar-thin bg-white">
            <table className="w-full text-left border-collapse text-xs font-sans">
              <thead className="bg-slate-100/90 text-slate-700 font-bold border-b border-slate-200 sticky top-0 z-10">
                <tr>
                  <th className="p-3">Dia / Data</th>
                  <th className="p-3">Dia da Semana</th>
                  <th className="p-3 text-right">Receitas</th>
                  <th className="p-3 text-right">Despesas</th>
                  <th className="p-3 text-right">Saldo do Dia</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {activeDaysList.filter(d => selectionMeta.selectedDateSet.has(d.dateStr)).length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-6 text-center text-slate-400">
                      Nenhum lançamento para o recorte selecionado.
                    </td>
                  </tr>
                ) : (
                  activeDaysList
                    .filter(d => selectionMeta.selectedDateSet.has(d.dateStr))
                    .map((d) => (
                      <tr key={d.dateStr} className="hover:bg-slate-50 transition-colors">
                        <td className="p-3 font-mono font-bold text-slate-900 whitespace-nowrap">
                          <span className="bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200 mr-1.5 font-black text-indigo-900">
                            Dia {String(d.dayNumber).padStart(2, '0')}
                          </span>
                          {d.formattedDate}
                        </td>
                        <td className="p-3 text-slate-600 font-medium">
                          {d.dayName}
                        </td>
                        <td className="p-3 text-right font-mono font-bold text-emerald-700">
                          {d.revTotal > 0 ? `+ ${formatBRL(d.revTotal)}` : '—'}
                        </td>
                        <td className="p-3 text-right font-mono font-bold text-rose-600">
                          {d.expTotal > 0 ? `- ${formatBRL(d.expTotal)}` : '—'}
                        </td>
                        <td className={`p-3 text-right font-mono font-black text-xs sm:text-sm ${
                          d.balance >= 0 ? 'text-emerald-800' : 'text-rose-700'
                        }`}>
                          {d.balance >= 0 ? '+ ' : ''}{formatBRL(d.balance)}
                        </td>
                      </tr>
                    ))
                )}
              </tbody>
              <tfoot className="bg-slate-50 border-t border-slate-200 font-bold">
                <tr>
                  <td colSpan={2} className="p-3 text-slate-800 font-sans">
                    Total do Recorte Selecionado
                  </td>
                  <td className="p-3 text-right font-mono font-black text-emerald-800 text-xs sm:text-sm">
                    + {formatBRL(resultData.revenuesTotal)}
                  </td>
                  <td className="p-3 text-right font-mono font-black text-rose-700 text-xs sm:text-sm">
                    - {formatBRL(resultData.expensesTotal)}
                  </td>
                  <td className={`p-3 text-right font-mono font-black text-sm ${
                    resultData.balance >= 0 ? 'text-emerald-800' : 'text-rose-700'
                  }`}>
                    {resultData.balance >= 0 ? '+ ' : ''}{formatBRL(resultData.balance)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

    </div>
  );
};
