import React, { useState } from 'react';
import {
  Database,
  X,
  RefreshCcw,
  History,
  ShieldCheck,
  AlertTriangle,
  Download,
  Lock,
} from 'lucide-react';
import type { AppUser } from '../types';
import type { DbStatusInfo } from './AppHeader';
import { formatBRL } from '../services/financialCalculator';

export interface DailyBackupListItem {
  dateKey: string;
  createdAt?: string;
  updatedAt?: string;
  source?: string;
  actorEmail?: string;
  sourceVersion?: number;
  txCount: number;
  vehiclesCount: number;
  rentalsCount: number;
  futureExpensesCount?: number;
  cashEstimate: number;
  latestTxDate?: string;
  sizeBytes?: number;
}

export const DbDiagnosticsModal: React.FC<{
  isOpen: boolean;
  dbStatus: DbStatusInfo | null;
  onRefresh: () => void;
  onClose: () => void;
}> = ({ isOpen, dbStatus, onRefresh, onClose }) => {
  if (!isOpen || !dbStatus) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl w-full max-w-lg p-6 shadow-premium-lg border border-slate-100 font-sans"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-between items-center mb-4">
          <h3 className="font-display font-bold text-slate-800 text-base flex items-center gap-2">
            <Database className="h-5 w-5 text-brand-500" />
            Diagnóstico de Conexão: MongoDB Cloud
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1 hover:bg-slate-100 rounded-lg text-slate-400 hover:text-slate-600 transition-all cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 text-xs text-slate-600 leading-relaxed max-h-[450px] overflow-y-auto pr-1">
          <div
            className={`p-4 rounded-xl border flex items-start gap-3 ${
              dbStatus.connected
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            <div>
              <h4 className="font-extrabold text-sm mb-1">
                {dbStatus.connected ? '✓ Conexão Ativa com o MongoDB' : '✗ Fora de Linha (Offline)'}
              </h4>
              <p className="text-[11px] opacity-90 leading-normal">
                {dbStatus.connected
                  ? 'Seus dados estão sendo salvos e sincronizados em tempo real na nuvem com proteção de versão otimista e backups automáticos de 5 dias.'
                  : 'O servidor não conseguiu conectar ao MongoDB Atlas. As gravações ficam protegidas até a reconexão.'}
              </p>
            </div>
          </div>

          <div className="bg-slate-50 border border-slate-200/60 rounded-xl p-4 space-y-2.5">
            <span className="font-extrabold text-[11px] uppercase tracking-wider text-slate-500 block">
              Parâmetros de Conexão
            </span>
            <div className="grid grid-cols-3 gap-1 border-b border-slate-200/40 pb-2">
              <span className="text-slate-400 font-medium">Variável:</span>
              <span className="col-span-2 font-mono font-bold text-slate-700">MONGODB_URI</span>
            </div>
            <div className="grid grid-cols-3 gap-1 border-b border-slate-200/40 pb-2">
              <span className="text-slate-400 font-medium">Status:</span>
              <span className="col-span-2 font-semibold">
                {dbStatus.uriConfigured ? (
                  <span className="text-emerald-600 font-bold">Configurada na Nuvem</span>
                ) : (
                  <span className="text-rose-500 font-bold">NÃO CONFIGURADA</span>
                )}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1 border-b border-slate-200/40 pb-2">
              <span className="text-slate-400 font-medium">Endpoint:</span>
              <span className="col-span-2 font-mono text-[10px] break-all bg-white px-2 py-1 border border-slate-100 rounded text-slate-500 select-all">
                {dbStatus.uriMasked}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1">
              <span className="text-slate-400 font-medium">Modo:</span>
              <span className="col-span-2 font-bold text-slate-700">
                {dbStatus.connected ? 'MongoDB Atlas (Produção)' : 'Somente Leitura (Cache Local)'}
              </span>
            </div>
          </div>

          {dbStatus.lastError && (
            <div className="bg-rose-50 border border-rose-200 text-rose-800 p-3.5 rounded-xl space-y-1">
              <span className="block text-[11px] font-extrabold text-rose-900 uppercase tracking-wide">
                Último erro reportado:
              </span>
              <p className="font-mono text-[11px] break-all bg-white p-2 rounded border border-rose-200/60 text-rose-950 font-bold select-all">
                {dbStatus.lastError}
              </p>
            </div>
          )}
        </div>

        <div className="border-t border-slate-100 pt-4 mt-4 flex items-center justify-between">
          <button
            type="button"
            onClick={onRefresh}
            className="px-3.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCcw className="h-3.5 w-3.5" />
            Validar Agora
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-brand-500 hover:bg-brand-600 text-white rounded-lg text-xs font-bold transition-all shadow-sm cursor-pointer"
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
};

export const DailyBackupsModal: React.FC<{
  isOpen: boolean;
  backups: DailyBackupListItem[];
  todayKey: string;
  loading: boolean;
  actionBusy: string | null;
  error: string | null;
  onCreateNow: () => void;
  onDownload: (dateKey: string) => void;
  onRestore: (dateKey: string) => void;
  onClose: () => void;
}> = ({
  isOpen,
  backups,
  todayKey,
  loading,
  actionBusy,
  error,
  onCreateNow,
  onDownload,
  onRestore,
  onClose,
}) => {
  const [confirmRestoreDateKey, setConfirmRestoreDateKey] = useState<string | null>(null);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[115] flex items-center justify-center bg-slate-900/65 backdrop-blur-xs p-4 animate-fade-in"
      onClick={() => {
        setConfirmRestoreDateKey(null);
        onClose();
      }}
    >
      <div
        className="bg-white rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col p-6 shadow-premium-lg border border-slate-100 font-sans"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-between items-start gap-3 mb-4 border-b border-slate-100 pb-3">
          <div>
            <h3 className="font-display font-bold text-slate-900 text-base flex items-center gap-2">
              <History className="h-5 w-5 text-emerald-600 shrink-0" />
              Backups Diários Automáticos (Ciclo de 5 Dias)
            </h3>
            <p className="text-[11px] text-slate-500 mt-1">
              Salva automaticamente 1 JSON completo por dia (horário de Brasília) em coleção isolada no MongoDB Atlas. Ao entrar o 6º dia, o backup mais antigo é substituído automaticamente.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setConfirmRestoreDateKey(null);
              onClose();
            }}
            className="p-1.5 hover:bg-slate-100 rounded-lg text-slate-400 hover:text-slate-600 transition-all cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 mb-4 bg-slate-50 border border-slate-200/80 rounded-xl px-3.5 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-slate-600">
            <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
            <span>
              Retenção ativa: <strong className="text-slate-900">{backups.length} / 5 dias</strong> armazenados com trava anti-corrupção.
            </span>
          </div>
          <button
            type="button"
            disabled={actionBusy !== null}
            onClick={onCreateNow}
            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-[11px] font-bold flex items-center gap-1.5 transition-all cursor-pointer shrink-0"
          >
            <RefreshCcw className={`h-3.5 w-3.5 ${actionBusy === 'create_now' ? 'animate-spin' : ''}`} />
            {actionBusy === 'create_now' ? 'Salvando...' : 'Atualizar Backup de Hoje'}
          </button>
        </div>

        {error && (
          <div className="mb-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl px-3.5 py-2.5 text-xs font-medium flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
          {loading ? (
            <div className="py-12 text-center text-slate-400 text-xs font-medium flex flex-col items-center gap-2">
              <RefreshCcw className="h-5 w-5 animate-spin text-emerald-500" />
              Carregando backups diários da nuvem...
            </div>
          ) : backups.length === 0 ? (
            <div className="py-10 text-center text-slate-500 text-xs bg-slate-50 rounded-xl border border-dashed border-slate-200">
              Nenhum backup diário encontrado ainda. Clique em <strong>Atualizar Backup de Hoje</strong> acima para gerar o primeiro.
            </div>
          ) : (
            backups.map((item) => {
              const isToday = item.dateKey === todayKey;
              const formattedDate = item.dateKey.split('-').reverse().join('/');
              const sizeKb = item.sizeBytes ? `${(item.sizeBytes / 1024).toFixed(1)} KB` : '—';
              const updatedStr = item.updatedAt
                ? new Date(item.updatedAt).toLocaleTimeString('pt-BR', {
                    timeZone: 'America/Sao_Paulo',
                    hour: '2-digit',
                    minute: '2-digit',
                  })
                : '';
              const sourceLabel =
                item.source === 'vercel-cron'
                  ? 'Cron 00h'
                  : item.source === 'manual'
                  ? 'Manual'
                  : 'Automático';
              const isConfirming = confirmRestoreDateKey === item.dateKey;
              const isRestoring = actionBusy === `restore_${item.dateKey}`;
              const isDownloading = actionBusy === `download_${item.dateKey}`;

              return (
                <div
                  key={item.dateKey}
                  className={`rounded-xl border p-3.5 transition-all ${
                    isToday
                      ? 'border-emerald-200 bg-emerald-50/30'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-slate-900 text-sm">{formattedDate}</span>
                        {isToday && (
                          <span className="text-[10px] font-bold uppercase tracking-wider bg-emerald-600 text-white px-2 py-0.5 rounded">
                            Hoje
                          </span>
                        )}
                        <span className="text-[10px] font-semibold bg-slate-100 text-slate-600 px-2 py-0.5 rounded border border-slate-200">
                          {sourceLabel}
                          {updatedStr ? ` · ${updatedStr}` : ''}
                        </span>
                        <span className="text-[10px] font-mono text-slate-400">{sizeKb}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600 tabular-nums">
                        <span>
                          Caixa: <strong className="text-slate-900 font-mono">{formatBRL(item.cashEstimate || 0)}</strong>
                        </span>
                        <span>•</span>
                        <span>
                          <strong>{item.txCount}</strong> lançamentos
                        </span>
                        <span>•</span>
                        <span>
                          <strong>{item.vehiclesCount}</strong> veículos · <strong>{item.rentalsCount}</strong> contratos
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={actionBusy !== null}
                        onClick={() => onDownload(item.dateKey)}
                        className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-700 rounded-lg text-[11px] font-bold flex items-center gap-1.5 transition-all cursor-pointer"
                      >
                        <Download className="h-3.5 w-3.5" />
                        {isDownloading ? 'Baixando...' : 'Baixar JSON'}
                      </button>

                      {!isConfirming ? (
                        <button
                          type="button"
                          disabled={actionBusy !== null}
                          onClick={() => setConfirmRestoreDateKey(item.dateKey)}
                          className="px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 disabled:opacity-50 rounded-lg text-[11px] font-bold flex items-center gap-1.5 transition-all cursor-pointer"
                        >
                          <RefreshCcw className="h-3.5 w-3.5" />
                          Restaurar
                        </button>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={actionBusy !== null}
                            onClick={() => {
                              setConfirmRestoreDateKey(null);
                              onRestore(item.dateKey);
                            }}
                            className="px-2.5 py-1.5 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white rounded-lg text-[11px] font-bold transition-all cursor-pointer"
                          >
                            {isRestoring ? 'Restaurando...' : 'Confirmar?'}
                          </button>
                          <button
                            type="button"
                            disabled={actionBusy !== null}
                            onClick={() => setConfirmRestoreDateKey(null)}
                            className="px-2 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-lg text-[11px] font-bold transition-all cursor-pointer"
                          >
                            Não
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="border-t border-slate-100 pt-3.5 mt-4 flex items-center justify-between gap-2 text-[11px] text-slate-500">
          <span>Antes de qualquer restauração, o estado atual também é arquivado em snapshot de segurança.</span>
          <button
            type="button"
            onClick={() => {
              setConfirmRestoreDateKey(null);
              onClose();
            }}
            className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold transition-all cursor-pointer shrink-0"
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
};

export const ChangePasswordModal: React.FC<{
  isOpen: boolean;
  currentUser: AppUser | null;
  onSubmit: (currentPwd: string, newPwd: string, confirmPwd: string) => boolean;
  onClose: () => void;
}> = ({ isOpen, currentUser, onSubmit, onClose }) => {
  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');

  if (!isOpen || !currentUser) return null;

  const resetAndClose = () => {
    setCurrentPwd('');
    setNewPwd('');
    setConfirmPwd('');
    onClose();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const ok = onSubmit(currentPwd, newPwd, confirmPwd);
    if (ok) {
      resetAndClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 animate-fade-in"
      onClick={resetAndClose}
    >
      <div
        className="bg-white rounded-2xl w-full max-w-md p-6 shadow-premium-lg border border-slate-100 font-sans"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-between items-center mb-4 border-b border-slate-100 pb-3">
          <h3 className="font-display font-bold text-slate-800 text-base flex items-center gap-2">
            <Lock className="h-5 w-5 text-amber-500" />
            Alterar Minha Senha
          </h3>
          <button
            type="button"
            onClick={resetAndClose}
            className="p-1 hover:bg-slate-100 rounded-lg text-slate-400 hover:text-slate-600 transition-all cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 text-[11px] text-slate-600 leading-relaxed">
            Conta ativa: <strong>{currentUser.name}</strong> ({currentUser.email}).
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1">
              Senha Atual
            </label>
            <input
              type="password"
              required
              value={currentPwd}
              onChange={(e) => setCurrentPwd(e.target.value)}
              placeholder="Insira sua senha atual"
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1">
              Nova Senha (mínimo 4 caracteres)
            </label>
            <input
              type="password"
              required
              value={newPwd}
              onChange={(e) => setNewPwd(e.target.value)}
              placeholder="Nova senha"
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1">
              Confirmar Nova Senha
            </label>
            <input
              type="password"
              required
              value={confirmPwd}
              onChange={(e) => setConfirmPwd(e.target.value)}
              placeholder="Repita a nova senha"
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
          </div>

          <div className="border-t border-slate-100 pt-4 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={resetAndClose}
              className="px-4 py-2 hover:bg-slate-100 border border-slate-200 text-slate-600 rounded-lg text-xs font-bold cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-2 bg-brand-500 hover:bg-brand-600 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Lock className="h-3.5 w-3.5" />
              Atualizar Senha
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export const VersionConflictModal: React.FC<{
  message: string | null;
  onReloadServer: () => void;
  onReapplyOverServer: () => void;
  onDismiss: () => void;
}> = ({ message, onReloadServer, onReapplyOverServer, onDismiss }) => {
  if (!message) return null;

  return (
    <div className="fixed inset-0 z-[125] flex items-center justify-center bg-slate-900/70 backdrop-blur-xs p-4 animate-fade-in">
      <div className="bg-white rounded-2xl w-full max-w-md p-6 shadow-premium-lg border border-amber-200 font-sans">
        <div className="flex items-start gap-3 mb-4">
          <div className="p-2 rounded-xl bg-amber-50 text-amber-600 shrink-0">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div>
            <h3 className="font-display font-bold text-slate-900 text-base">
              Atualização Simultânea Detectada
            </h3>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">{message}</p>
          </div>
        </div>

        <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-xl p-3 mb-5">
          Seu rascunho atual foi preservado em tela. Escolha se prefere descartar esta alteração e carregar os dados mais novos da nuvem, ou reaplicar sua alteração por cima da versão mais recente.
        </p>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2">
          <button
            type="button"
            onClick={onDismiss}
            className="px-3.5 py-2 border border-slate-200 text-slate-600 hover:bg-slate-50 rounded-lg text-xs font-bold cursor-pointer"
          >
            Manter em Tela
          </button>
          <button
            type="button"
            onClick={onReloadServer}
            className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold cursor-pointer"
          >
            Carregar da Nuvem
          </button>
          <button
            type="button"
            onClick={onReapplyOverServer}
            className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold cursor-pointer"
          >
            Reaplicar Minha Alteração
          </button>
        </div>
      </div>
    </div>
  );
};
