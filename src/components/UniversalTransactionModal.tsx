import React, { useState, useEffect } from 'react';
import { X, Plus, CalendarDays, Coins, ArrowDownCircle, ShieldCheck } from 'lucide-react';
import type { Vehicle, Rental, Transaction } from '../types';
import { getBrasiliaDateStr } from '../utils/dateUtils';
import { getEffectiveWeeklyRate } from '../utils/rentalDiscount';

interface UniversalTransactionModalProps {
  isOpen: boolean;
  onClose: () => void;
  vehicles: Vehicle[];
  rentals: Rental[];
  initialVehicleId?: string;
  initialMode?: 'standard' | 'future';
  onAddTransaction: (t: Omit<Transaction, 'id'>) => void;
  onAddFutureExpense: (newExp: {
    description?: string;
    category: string;
    value: number;
    installmentsCount: number;
    startDate: string;
    dueDay: number;
    vehicleId?: string;
  }) => void;
}

const DEFAULT_CATEGORIES: Record<Transaction['type'], string[]> = {
  receita: ['Aluguel Semanal', 'Aluguel Avulso', 'Retenção de Caução', 'Multa Reembolsada', 'Outros'],
  despesa: ['Manutenção', 'Financiamento', 'Seguro', 'IPVA', 'Pneus', 'Lavagem / Estética', 'Multa', 'Rastreador', 'Outros'],
  caucao_recebido: ['Depósito de Garantia'],
  caucao_devolvido: ['Devolução de Garantia'],
};

export const UniversalTransactionModal: React.FC<UniversalTransactionModalProps> = ({
  isOpen,
  onClose,
  vehicles,
  rentals,
  initialVehicleId = '',
  initialMode = 'standard',
  onAddTransaction,
  onAddFutureExpense,
}) => {
  const [mode, setMode] = useState<'standard' | 'future'>(initialMode);
  const [type, setType] = useState<Transaction['type']>('receita');
  const [value, setValue] = useState<string>('');
  const [date, setDate] = useState<string>(getBrasiliaDateStr());
  const [vehicleId, setVehicleId] = useState<string>(initialVehicleId);
  const [category, setCategory] = useState<string>('Aluguel Semanal');
  const [description, setDescription] = useState<string>('');
  const [status, setStatus] = useState<'realized' | 'pending'>('realized');

  // Future expense installment fields
  const [installmentsCount, setInstallmentsCount] = useState<string>('12');
  const [dueDay, setDueDay] = useState<string>('10');

  useEffect(() => {
    if (isOpen) {
      setMode(initialMode);
      setVehicleId(initialVehicleId);
      setDate(getBrasiliaDateStr());
    }
  }, [isOpen, initialMode, initialVehicleId]);

  if (!isOpen) return null;

  const activeVehicles = vehicles.filter((v) => !v.isDeleted);

  const handleTypeSelect = (nextType: Transaction['type']) => {
    setType(nextType);
    setCategory(DEFAULT_CATEGORIES[nextType][0]);
  };

  const handleVehicleChange = (nextVehicleId: string) => {
    setVehicleId(nextVehicleId);
    // Smart prefill: when logging a weekly rental revenue, auto-fill the active contract's effective weekly rate
    if (mode === 'standard' && type === 'receita' && category === 'Aluguel Semanal' && nextVehicleId && !value) {
      const activeRental = rentals.find(
        (r) => r.vehicleId === nextVehicleId && r.status === 'active' && !r.isDeleted
      );
      if (activeRental) {
        setValue(String(getEffectiveWeeklyRate(activeRental, date || getBrasiliaDateStr())));
        if (!description) {
          setDescription(`Aluguel Semanal - ${activeRental.tenantName}`);
        }
      }
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const numericVal = Number(value);
    if (!Number.isFinite(numericVal) || numericVal <= 0) return;

    if (mode === 'future') {
      const count = Math.max(1, Number(installmentsCount) || 1);
      const day = Math.min(31, Math.max(1, Number(dueDay) || 10));
      onAddFutureExpense({
        description: description.trim(),
        category: category.trim() || 'Financiamento',
        value: numericVal,
        installmentsCount: count,
        startDate: date || getBrasiliaDateStr(),
        dueDay: day,
        vehicleId: vehicleId || undefined,
      });
    } else {
      onAddTransaction({
        type,
        value: numericVal,
        date: date || getBrasiliaDateStr(),
        vehicleId: vehicleId || undefined,
        category: category.trim() || DEFAULT_CATEGORIES[type][0],
        description: description.trim(),
        status,
      });
    }

    setValue('');
    setDescription('');
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/65 backdrop-blur-xs p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl w-full max-w-lg p-6 shadow-premium-lg border border-slate-200 font-sans"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-xl bg-emerald-50 text-emerald-600">
              <Plus className="h-4 w-4" />
            </div>
            <div>
              <h3 className="font-display font-bold text-slate-900 text-base">Novo Lançamento</h3>
              <p className="text-[11px] text-slate-500">Registre receitas, despesas, caução ou parcelamento futuro</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Mode Toggle */}
        <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-xl mb-4">
          <button
            type="button"
            onClick={() => setMode('standard')}
            className={`py-2 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
              mode === 'standard'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            <Coins className="h-3.5 w-3.5 text-emerald-600" />
            Lançamento Único
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('future');
              setCategory('Financiamento');
            }}
            className={`py-2 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
              mode === 'future'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            <CalendarDays className="h-3.5 w-3.5 text-indigo-600" />
            Despesa Parcelada
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'standard' && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
              {(
                [
                  { id: 'receita', label: 'Receita', active: 'bg-emerald-600 text-white border-emerald-600' },
                  { id: 'despesa', label: 'Despesa', active: 'bg-rose-600 text-white border-rose-600' },
                  { id: 'caucao_recebido', label: 'Caução (+)', active: 'bg-sky-600 text-white border-sky-600' },
                  { id: 'caucao_devolvido', label: 'Caução (−)', active: 'bg-amber-600 text-white border-amber-600' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleTypeSelect(opt.id)}
                  className={`py-2 px-2 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                    type === opt.id
                      ? opt.active
                      : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                {mode === 'future' ? 'Valor por Parcela (R$)' : 'Valor (R$)'}
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder="0,00"
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm font-mono tabular-nums font-bold text-slate-900 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand-500"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                {mode === 'future' ? 'Data da 1ª Parcela' : 'Data'}
              </label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-mono font-semibold text-slate-900 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                Categoria
              </label>
              <input
                type="text"
                list="universal-tx-categories"
                required
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand-500"
              />
              <datalist id="universal-tx-categories">
                {(mode === 'future' ? DEFAULT_CATEGORIES.despesa : DEFAULT_CATEGORIES[type]).map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                Veículo (Opcional)
              </label>
              <select
                value={vehicleId}
                onChange={(e) => handleVehicleChange(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-900 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand-500"
              >
                <option value="">Geral da Empresa</option>
                {activeVehicles.map((v) => {
                  const activeRental = rentals.find(
                    (r) => r.vehicleId === v.id && r.status === 'active' && !r.isDeleted
                  );
                  return (
                    <option key={v.id} value={v.id}>
                      {v.plate} — {v.brandModel}
                      {activeRental ? ` (${activeRental.tenantName})` : ''}
                    </option>
                  );
                })}
              </select>
            </div>
          </div>

          {mode === 'future' ? (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Qtd. de Parcelas
                </label>
                <input
                  type="number"
                  min={1}
                  max={120}
                  required
                  value={installmentsCount}
                  onChange={(e) => setInstallmentsCount(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-mono font-bold text-slate-900 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand-500"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Dia do Vencimento (1–31)
                </label>
                <input
                  type="number"
                  min={1}
                  max={31}
                  required
                  value={dueDay}
                  onChange={(e) => setDueDay(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-mono font-bold text-slate-900 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand-500"
                />
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
              <span className="text-[11px] font-semibold text-slate-600 flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                Situação do lançamento
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setStatus('realized')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                    status === 'realized' ? 'bg-emerald-600 text-white' : 'bg-white text-slate-500 border border-slate-200'
                  }`}
                >
                  Realizado
                </button>
                <button
                  type="button"
                  onClick={() => setStatus('pending')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                    status === 'pending' ? 'bg-amber-500 text-white' : 'bg-white text-slate-500 border border-slate-200'
                  }`}
                >
                  Pendente
                </button>
              </div>
            </div>
          )}

          <div>
            <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
              Descrição (Opcional)
            </label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Ex: Aluguel semanal Paulo, troca de pastilhas, parcela 4/48..."
              className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs text-slate-900 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 text-xs font-bold cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm cursor-pointer flex items-center gap-1.5"
            >
              {mode === 'future' ? <ArrowDownCircle className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
              {mode === 'future' ? 'Criar Parcelamento' : 'Registrar Lançamento'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
