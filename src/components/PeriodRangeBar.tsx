import React from 'react';
import { CalendarDays } from 'lucide-react';
import { QuickPeriodPreset, resolveQuickPeriodDates } from '../services/financialCalculator';

interface PeriodRangeBarProps {
  startDate: string;
  endDate: string;
  onChangeRange: (startDate: string, endDate: string) => void;
  compact?: boolean;
}

const PRESETS: Array<{ id: QuickPeriodPreset; label: string }> = [
  { id: 'all', label: 'Tudo' },
  { id: 'today', label: 'Hoje' },
  { id: '7d', label: '7 dias' },
  { id: 'this_month', label: 'Este Mês' },
  { id: 'last_month', label: 'Mês Anterior' },
  { id: 'this_year', label: 'Este Ano' },
];

export const PeriodRangeBar: React.FC<PeriodRangeBarProps> = ({
  startDate,
  endDate,
  onChangeRange,
  compact = false,
}) => {
  const activePreset = React.useMemo<QuickPeriodPreset | 'custom'>(() => {
    if (!startDate && !endDate) return 'all';
    for (const p of PRESETS) {
      if (p.id === 'all') continue;
      const resolved = resolveQuickPeriodDates(p.id);
      if (resolved.startDate === startDate && resolved.endDate === endDate) {
        return p.id;
      }
    }
    return 'custom';
  }, [startDate, endDate]);

  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${compact ? '' : 'pt-1'}`}>
      <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-500 mr-1">
        <CalendarDays className="h-3.5 w-3.5 text-brand-500" />
        Período rápido:
      </span>
      {PRESETS.map((preset) => {
        const isActive = activePreset === preset.id;
        return (
          <button
            key={preset.id}
            type="button"
            onClick={() => {
              const { startDate: s, endDate: e } = resolveQuickPeriodDates(preset.id);
              onChangeRange(s, e);
            }}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer border ${
              isActive
                ? 'bg-brand-500 text-white border-brand-600 shadow-xs'
                : 'bg-slate-50 hover:bg-slate-100 text-slate-600 border-slate-200'
            }`}
          >
            {preset.label}
          </button>
        );
      })}
      {activePreset === 'custom' && (
        <span className="px-2 py-1 rounded-lg text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
          Personalizado
        </span>
      )}
    </div>
  );
};
