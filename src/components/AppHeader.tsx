import React, { useState, useRef, useEffect } from 'react';
import {
  LayoutDashboard,
  FileSpreadsheet,
  CarFront,
  Coins,
  Key,
  Users,
  Bot,
  Plus,
  Settings,
  LogOut,
  History,
  ArrowUpRight,
  ArrowDownRight,
  Database,
  Lock,
  ChevronDown,
  WifiOff,
  RefreshCcw,
} from 'lucide-react';
import { EletroflowLogo } from './EletroflowLogo';
import type { AppUser } from '../types';

export type MainTabId =
  | 'dashboard'
  | 'financials'
  | 'transactions'
  | 'vehicles'
  | 'rentals'
  | 'users'
  | 'ai-manager';

export interface DbStatusInfo {
  connected: boolean;
  uriConfigured: boolean;
  uriMasked: string;
  lastError: string | null;
  readyState: number;
}

interface AppHeaderProps {
  activeTab: MainTabId;
  onSelectTab: (tab: MainTabId) => void;
  currentUser: AppUser;
  dbStatus: DbStatusInfo | null;
  isOnline: boolean;
  isSyncing: boolean;
  onOpenNewTransaction: () => void;
  onOpenDailyBackups: () => void;
  onExportBackup: () => void;
  onImportBackupFile: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onOpenDbDiagnostics: () => void;
  onOpenChangePassword: () => void;
  onLogout: () => void;
}

export const AppHeader: React.FC<AppHeaderProps> = ({
  activeTab,
  onSelectTab,
  currentUser,
  dbStatus,
  isOnline,
  isSyncing,
  onOpenNewTransaction,
  onOpenDailyBackups,
  onExportBackup,
  onImportBackupFile,
  onOpenDbDiagnostics,
  onOpenChangePassword,
  onLogout,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const isAdmin = currentUser.role === 'admin';
  const isSocio = currentUser.role === 'socio';
  const canSeeUsers = isAdmin || isSocio;

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [menuOpen]);

  const roleLabel =
    currentUser.role === 'admin'
      ? 'Administrador'
      : currentUser.role === 'socio'
      ? 'Sócio'
      : 'Operador';

  const navItems: Array<{
    id: MainTabId;
    label: string;
    mobileLabel: string;
    icon: React.ComponentType<{ className?: string }>;
    accent?: boolean;
  }> = [
    { id: 'dashboard', label: 'Geral', mobileLabel: 'Painel', icon: LayoutDashboard },
    { id: 'financials', label: 'Financeiro', mobileLabel: 'Finanças', icon: Coins },
    { id: 'transactions', label: 'Lançamentos', mobileLabel: 'Extrato', icon: FileSpreadsheet },
    { id: 'vehicles', label: 'Frota', mobileLabel: 'Frota', icon: CarFront },
    { id: 'rentals', label: 'Contratos', mobileLabel: 'Contratos', icon: Key },
    ...(canSeeUsers
      ? [{ id: 'users' as MainTabId, label: 'Usuários', mobileLabel: 'Usuários', icon: Users }]
      : []),
    { id: 'ai-manager', label: 'Skywalker IA', mobileLabel: 'IA', icon: Bot, accent: true },
  ];

  const closeAndRun = (fn: () => void) => {
    setMenuOpen(false);
    fn();
  };

  return (
    <header className="bg-brand-500 border-b border-brand-600 shadow-premium sticky top-0 z-40">
      {/* Discreet Offline Alert Strip — only rendered when actually offline */}
      {!isOnline && (
        <div className="bg-amber-600 text-white text-[11px] font-semibold px-4 py-1.5 flex items-center justify-center gap-2">
          <WifiOff className="h-3.5 w-3.5 shrink-0" />
          <span>Sem conexão com a internet — exibindo dados em cache local (modo somente leitura).</span>
        </div>
      )}

      <div className="w-full max-w-[1600px] mx-auto px-3 sm:px-4 lg:px-6">
        {/* TOP ROW: 3-Zone Responsive Bar */}
        <div className="flex items-center justify-between h-14 lg:h-16 gap-2">
          {/* ZONE 1: Brand */}
          <div className="shrink-0 flex items-center gap-2 lg:pr-4 lg:border-r lg:border-brand-600/60">
            <div className="hidden lg:flex items-center">
              <EletroflowLogo variant="compact" iconSize={30} />
            </div>
            <div className="flex lg:hidden items-center gap-2">
              <EletroflowLogo variant="icon" iconSize={26} />
              <div className="leading-none">
                <span className="font-display font-bold text-white text-xs block">Eletroflow</span>
                <span className="text-[10px] text-emerald-300 font-medium block mt-0.5 truncate max-w-[120px]">
                  {currentUser.name}
                </span>
              </div>
            </div>
          </div>

          {/* ZONE 2: Desktop Primary Navigation */}
          <nav className="hidden lg:flex flex-1 items-center justify-center gap-1 xl:gap-1.5 px-2">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectTab(item.id)}
                  className={`flex items-center gap-1.5 px-2.5 xl:px-3 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer shrink-0 ${
                    isActive
                      ? item.accent
                        ? 'bg-cyan-600 text-white shadow-xs'
                        : 'bg-emerald-500 text-white shadow-xs'
                      : item.accent
                      ? 'text-cyan-200 bg-brand-600/40 hover:bg-brand-600 hover:text-white border border-cyan-400/25'
                      : 'text-brand-100 hover:bg-brand-600 hover:text-white'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* ZONE 3: Primary Action + Unified Settings & Account Menu */}
          <div className="flex items-center gap-2 shrink-0">
            {isSyncing && (
              <span
                className="hidden sm:inline-flex items-center gap-1 text-[11px] text-brand-100/80 font-medium"
                title="Sincronizando alterações com a nuvem"
              >
                <RefreshCcw className="h-3.5 w-3.5 animate-spin text-emerald-300" />
                <span className="hidden xl:inline">Salvando...</span>
              </span>
            )}

            {!isSocio && (
              <button
                type="button"
                onClick={onOpenNewTransaction}
                className="px-2.5 sm:px-3.5 h-9 bg-emerald-500 hover:bg-emerald-400 text-white rounded-lg text-xs font-bold transition-colors flex items-center gap-1.5 shadow-xs cursor-pointer shrink-0"
                title="Novo lançamento financeiro ou despesa parcelada"
              >
                <Plus className="h-4 w-4 shrink-0" />
                <span>Lançar</span>
              </button>
            )}

            {/* Unified Settings, Data & Account Menu */}
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setMenuOpen((prev) => !prev)}
                className="h-9 px-2.5 sm:px-3 bg-brand-600/60 hover:bg-brand-600 text-white rounded-lg border border-brand-400/25 transition-colors flex items-center gap-2 cursor-pointer"
                title="Configurações, Backups e Conta"
                aria-expanded={menuOpen}
              >
                <div className="h-6 w-6 rounded-md bg-brand-800 text-emerald-300 font-mono font-bold text-xs flex items-center justify-center uppercase shrink-0">
                  {currentUser.name ? currentUser.name.charAt(0) : 'U'}
                </div>
                <div className="hidden sm:flex flex-col text-left leading-tight max-w-[130px]">
                  <span className="text-[11px] font-bold text-white truncate">{currentUser.name}</span>
                  <span className="text-[9px] text-brand-200 font-medium">{roleLabel}</span>
                </div>
                <ChevronDown
                  className={`h-3.5 w-3.5 text-brand-200 transition-transform ${
                    menuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {menuOpen && (
                <div className="absolute right-0 mt-2 w-64 bg-white rounded-xl border border-slate-200 shadow-premium-lg p-1.5 z-50 text-xs text-slate-700 font-sans">
                  {/* Account Summary Header */}
                  <div className="px-3 py-2 border-b border-slate-100 mb-1">
                    <p className="font-bold text-slate-900 truncate">{currentUser.name}</p>
                    <p className="text-[11px] text-slate-500 truncate font-mono">{currentUser.email}</p>
                    <span className="inline-block mt-1 text-[10px] font-bold uppercase tracking-wider text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                      {roleLabel}
                    </span>
                  </div>

                  {/* Admin Data & Backups Section */}
                  {isAdmin && (
                    <div className="pb-1 mb-1 border-b border-slate-100 space-y-0.5">
                      <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        Dados & Nuvem
                      </div>

                      <button
                        type="button"
                        onClick={() => closeAndRun(onOpenDailyBackups)}
                        className="w-full text-left px-3 py-2 bg-emerald-50/70 hover:bg-emerald-50 text-emerald-800 rounded-lg flex items-center justify-between gap-2 font-bold cursor-pointer border border-emerald-200/60"
                      >
                        <span className="flex items-center gap-2">
                          <History className="h-4 w-4 text-emerald-600 shrink-0" />
                          Backups Diários (5 Dias)
                        </span>
                        <span className="text-[9px] font-mono bg-emerald-600 text-white px-1.5 py-0.5 rounded">
                          AUTO
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => closeAndRun(onExportBackup)}
                        className="w-full text-left px-3 py-2 hover:bg-slate-50 rounded-lg flex items-center gap-2 font-medium cursor-pointer"
                      >
                        <ArrowUpRight className="h-4 w-4 text-emerald-600 shrink-0" />
                        Exportar Backup (JSON)
                      </button>

                      <label className="w-full text-left px-3 py-2 hover:bg-slate-50 rounded-lg flex items-center gap-2 font-medium cursor-pointer">
                        <ArrowDownRight className="h-4 w-4 text-brand-500 shrink-0" />
                        Importar Backup (JSON)
                        <input
                          type="file"
                          accept=".json"
                          onChange={(e) => {
                            setMenuOpen(false);
                            onImportBackupFile(e);
                          }}
                          className="hidden"
                        />
                      </label>

                      <button
                        type="button"
                        onClick={() => closeAndRun(onOpenDbDiagnostics)}
                        className="w-full text-left px-3 py-2 hover:bg-slate-50 rounded-lg flex items-center justify-between gap-2 font-medium cursor-pointer"
                      >
                        <span className="flex items-center gap-2">
                          <Database className="h-4 w-4 text-slate-500 shrink-0" />
                          Diagnóstico do Banco
                        </span>
                        {dbStatus && (
                          <span
                            className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${
                              dbStatus.connected
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-rose-50 text-rose-700'
                            }`}
                          >
                            {dbStatus.connected ? 'OK' : 'OFFLINE'}
                          </span>
                        )}
                      </button>
                    </div>
                  )}

                  {/* Account Actions */}
                  <div className="space-y-0.5">
                    <button
                      type="button"
                      onClick={() => closeAndRun(onOpenChangePassword)}
                      className="w-full text-left px-3 py-2 hover:bg-slate-50 rounded-lg flex items-center gap-2 font-medium cursor-pointer"
                    >
                      <Lock className="h-4 w-4 text-slate-500 shrink-0" />
                      Alterar Minha Senha
                    </button>

                    <button
                      type="button"
                      onClick={() => closeAndRun(onLogout)}
                      className="w-full text-left px-3 py-2 hover:bg-rose-50 text-rose-600 rounded-lg flex items-center gap-2 font-bold cursor-pointer"
                    >
                      <LogOut className="h-4 w-4 shrink-0" />
                      Sair do Sistema
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* MOBILE NAVIGATION BAR (Compact single row, no duplicated IA button) */}
        <nav
          className={`lg:hidden grid ${
            canSeeUsers ? 'grid-cols-7' : 'grid-cols-6'
          } gap-1 pb-2`}
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`py-1.5 px-0.5 rounded-lg text-[10px] font-bold text-center flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                  isActive
                    ? item.accent
                      ? 'bg-cyan-600 text-white shadow-xs'
                      : 'bg-emerald-500 text-white shadow-xs'
                    : item.accent
                    ? 'text-cyan-200 bg-brand-600/35 hover:bg-brand-600 hover:text-white'
                    : 'text-brand-100 bg-brand-600/35 hover:bg-brand-600 hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span className="truncate max-w-full">{item.mobileLabel}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </header>
  );
};
