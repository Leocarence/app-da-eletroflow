import React, { useState, useEffect, useRef, useMemo, useCallback, Suspense } from 'react';
import {
  Vehicle,
  Rental,
  Transaction,
  FutureExpense,
  FutureExpenseInstallment,
  InterestedLead,
  AppUser,
  AccessLog,
} from './types';
import {
  getBrasiliaDateStr,
  toLocalDateStr,
  formatSafeBrasiliaTimestamp,
} from './utils/dateUtils';
import { INITIAL_VEHICLES, INITIAL_RENTALS, INITIAL_TRANSACTIONS } from './initialData';
import { LoginScreen } from './components/LoginScreen';
import { AppHeader, MainTabId, DbStatusInfo } from './components/AppHeader';
import { UniversalTransactionModal } from './components/UniversalTransactionModal';
import {
  DbDiagnosticsModal,
  DailyBackupsModal,
  ChangePasswordModal,
  VersionConflictModal,
  DailyBackupListItem,
} from './components/AdminModals';
import { deduplicateTransactions } from './utils/transactions';
import { getEffectiveWeeklyRate, getRentalDiscountSummary } from './utils/rentalDiscount';
import {
  computeFinancialSummary,
  formatBRL,
  normalizeVehicleStatuses,
} from './services/financialCalculator';
import {
  AppDataSnapshot,
  fetchServerData,
  patchDomainsOnServer,
  saveFullSnapshotToServer,
  scheduleLocalMirror,
  useOnlineStatus,
} from './services/syncEngine';
import {
  Coins,
  ArrowUpRight,
  ArrowDownRight,
  ShieldCheck,
  RefreshCcw,
  Wrench,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  AlertTriangle,
  CheckCircle2,
  Calendar,
  ArrowDown,
} from 'lucide-react';

// Code-splitting: every heavy tab and chart loads on demand
const CashFlowChart = React.lazy(() => import('./components/CashFlowChart'));
const VehiclesTab = React.lazy(() => import('./components/VehiclesTab'));
const RentalsTab = React.lazy(() => import('./components/RentalsTab'));
const TransactionsTab = React.lazy(() => import('./components/TransactionsTab'));
const FinancialsTab = React.lazy(() =>
  import('./components/FinancialsTab').then((m) => ({ default: m.FinancialsTab }))
);
const UsersTab = React.lazy(() =>
  import('./components/UsersTab').then((m) => ({ default: m.UsersTab }))
);
const GestorIATab = React.lazy(() =>
  import('./components/GestorIATab').then((m) => ({ default: m.GestorIATab }))
);

export { normalizeVehicleStatuses };

const INITIAL_USERS: AppUser[] = [
  {
    id: 'u_1',
    name: 'Leo',
    email: 'leojoex@hotmail.com',
    password: '557345',
    role: 'admin',
  },
  {
    id: 'u_2',
    name: 'Administrador',
    email: 'carenceveiculos@gmail.com',
    password: '14961245',
    role: 'admin',
  },
];

function readLocalJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function getDeviceLabel(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (ua.includes('Windows')) return 'Windows OS (Computador)';
  if (ua.includes('Macintosh')) return 'Apple macOS (Computador)';
  if (ua.includes('Linux')) return 'Linux OS (Computador)';
  if (ua.includes('Android')) return 'Android Mobile';
  if (ua.includes('iPhone') || ua.includes('iPad')) return 'iOS Mobile';
  return 'Navegador Padrão';
}

const TabLoadingFallback: React.FC = () => (
  <div className="bg-white rounded-2xl border border-slate-200/80 p-10 flex flex-col items-center justify-center gap-3 text-slate-400">
    <RefreshCcw className="h-5 w-5 animate-spin text-brand-500" />
    <span className="text-xs font-semibold">Carregando módulo...</span>
  </div>
);

export default function App() {
  const isOnline = useOnlineStatus();
  const [activeTab, setActiveTab] = useState<MainTabId>('dashboard');

  const [hoveredPointData, setHoveredPointData] = useState<{
    point: any;
    meta: {
      timeFrame: 'diario' | 'semanal' | 'mensal';
      chartMode: 'acumulado' | 'diario';
      showReceitas: boolean;
      showDespesas: boolean;
      latestPoint: any;
    } | null;
  }>({ point: null, meta: null });

  // Core Data Store
  const [users, setUsers] = useState<AppUser[]>(() => readLocalJson('loca_users', INITIAL_USERS));
  const [currentUser, setCurrentUser] = useState<AppUser | null>(() =>
    readLocalJson<AppUser | null>('loca_current_user', null)
  );
  const [accessLogs, setAccessLogs] = useState<AccessLog[]>(() =>
    readLocalJson('loca_access_logs', [])
  );
  const [interestedLeads, setInterestedLeads] = useState<InterestedLead[]>(() =>
    readLocalJson('loca_interested_leads', [])
  );
  const [rentals, setRentals] = useState<Rental[]>(() =>
    readLocalJson('loca_rentals', INITIAL_RENTALS)
  );
  const [vehicles, setVehicles] = useState<Vehicle[]>(() =>
    normalizeVehicleStatuses(
      readLocalJson('loca_vehicles', INITIAL_VEHICLES),
      readLocalJson('loca_rentals', INITIAL_RENTALS)
    )
  );
  const [transactions, setTransactions] = useState<Transaction[]>(() =>
    readLocalJson('loca_transactions', INITIAL_TRANSACTIONS)
  );
  const [futureExpenses, setFutureExpenses] = useState<FutureExpense[]>(() =>
    readLocalJson('loca_future_expenses', [])
  );

  // UI & Sync States
  const [showSubFinancials, setShowSubFinancials] = useState(false);
  const [dbStatus, setDbStatus] = useState<DbStatusInfo | null>(null);
  const [dbReadOnly, setDbReadOnly] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'info' | 'error' } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Modals
  const [showUniversalTxModal, setShowUniversalTxModal] = useState(false);
  const [showDbDiagnosticsModal, setShowDbDiagnosticsModal] = useState(false);
  const [showChangePasswordModal, setShowChangePasswordModal] = useState(false);
  const [showDailyBackupsModal, setShowDailyBackupsModal] = useState(false);
  const [dailyBackups, setDailyBackups] = useState<DailyBackupListItem[]>([]);
  const [dailyBackupsTodayKey, setDailyBackupsTodayKey] = useState('');
  const [loadingDailyBackups, setLoadingDailyBackups] = useState(false);
  const [dailyBackupActionBusy, setDailyBackupActionBusy] = useState<string | null>(null);
  const [dailyBackupsError, setDailyBackupsError] = useState<string | null>(null);

  // Friendly Version Conflict Resolution State (preserves user draft!)
  const [conflictState, setConflictState] = useState<{
    message: string;
    pendingPatch?: Partial<AppDataSnapshot>;
    pendingReason?: string;
  } | null>(null);

  // Quick Dashboard Action Forms
  const [quickRentPaymentContractId, setQuickRentPaymentContractId] = useState('');
  const [quickRentPaymentValue, setQuickRentPaymentValue] = useState<number | ''>('');
  const [quickMaintenanceVehicleId, setQuickMaintenanceVehicleId] = useState('');
  const [quickMaintenanceCost, setQuickMaintenanceCost] = useState<number | ''>('');
  const [quickMaintenanceDesc, setQuickMaintenanceDesc] = useState('');

  // Mobile Pull-to-Refresh
  const [pullDistance, setPullDistance] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshSuccess, setRefreshSuccess] = useState(false);
  const pullStartYRef = useRef<number | null>(null);

  // Sync Refs (avoid stale closures in async callbacks)
  const isSavingRef = useRef(false);
  const lastMutationTimeRef = useRef<number>(0);
  const lastEtagRef = useRef<string | null>(null);
  const lastVersionRef = useRef<number | null>(null);
  const hydratedFromServerRef = useRef<boolean>(false);
  const dbReadOnlyRef = useRef<boolean>(false);

  const vehiclesRef = useRef(vehicles);
  const rentalsRef = useRef(rentals);
  const transactionsRef = useRef(transactions);
  const futureExpensesRef = useRef(futureExpenses);
  const usersRef = useRef(users);
  const accessLogsRef = useRef(accessLogs);
  const interestedLeadsRef = useRef(interestedLeads);
  const currentUserRef = useRef(currentUser);

  vehiclesRef.current = vehicles;
  rentalsRef.current = rentals;
  transactionsRef.current = transactions;
  futureExpensesRef.current = futureExpenses;
  usersRef.current = users;
  accessLogsRef.current = accessLogs;
  interestedLeadsRef.current = interestedLeads;
  currentUserRef.current = currentUser;

  const showNotification = useCallback(
    (message: string, type: 'success' | 'info' | 'error' = 'success') => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      setToast({ message, type });
      toastTimerRef.current = setTimeout(() => {
        setToast(null);
        toastTimerRef.current = null;
      }, 2800);
    },
    []
  );

  const checkDbStatus = useCallback(async () => {
    try {
      const resp = await fetch('/api/db-status');
      if (resp.ok) {
        setDbStatus(await resp.json());
      }
    } catch {}
  }, []);

  const applyServerSnapshotToState = useCallback((snapshot: AppDataSnapshot) => {
    setVehicles((prev) => (JSON.stringify(prev) !== JSON.stringify(snapshot.vehicles) ? snapshot.vehicles : prev));
    setRentals((prev) => (JSON.stringify(prev) !== JSON.stringify(snapshot.rentals) ? snapshot.rentals : prev));
    setTransactions((prev) =>
      JSON.stringify(prev) !== JSON.stringify(snapshot.transactions) ? snapshot.transactions : prev
    );
    setFutureExpenses((prev) =>
      JSON.stringify(prev) !== JSON.stringify(snapshot.futureExpenses) ? snapshot.futureExpenses : prev
    );
    setUsers((prev) => (JSON.stringify(prev) !== JSON.stringify(snapshot.users) ? snapshot.users : prev));
    setAccessLogs((prev) =>
      JSON.stringify(prev) !== JSON.stringify(snapshot.accessLogs) ? snapshot.accessLogs : prev
    );
    setInterestedLeads((prev) =>
      JSON.stringify(prev) !== JSON.stringify(snapshot.interestedLeads) ? snapshot.interestedLeads : prev
    );

    scheduleLocalMirror(snapshot, snapshot);
  }, []);

  const forceReloadFromServer = useCallback(
    async (notifyOnSuccess = false): Promise<boolean> => {
      const result = await fetchServerData({ noStore: true });
      if (result.status === 'unavailable') {
        dbReadOnlyRef.current = true;
        setDbReadOnly(true);
        return false;
      }
      if (result.etag) lastEtagRef.current = result.etag;
      if (result.version !== null && result.version !== undefined) {
        lastVersionRef.current = result.version;
      }
      if (result.status === 'ok' && result.data) {
        applyServerSnapshotToState(result.data);
        hydratedFromServerRef.current = true;
        dbReadOnlyRef.current = false;
        setDbReadOnly(false);
        if (notifyOnSuccess) {
          showNotification('✓ Dados sincronizados com o servidor MongoDB!', 'success');
        }
        return true;
      }
      return false;
    },
    [applyServerSnapshotToState, showNotification]
  );

  /**
   * Unified persistence: uses lightweight partial PATCH (/api/patch-data) by default
   * for single/multi-domain edits, and falls back to full POST (/api/save-data) for
   * forceReplace/imports. Preserves drafts on version conflicts instead of silently discarding!
   */
  const commitDomainMutation = useCallback(
    async (
      patch: Partial<AppDataSnapshot>,
      options?: { forceReplace?: boolean; reason?: string; silent?: boolean }
    ) => {
      const forceReplace = options?.forceReplace === true;
      const reason = options?.reason || 'domain-mutation';

      const nextSnapshot: AppDataSnapshot = {
        vehicles: normalizeVehicleStatuses(
          patch.vehicles ?? vehiclesRef.current,
          patch.rentals ?? rentalsRef.current
        ),
        rentals: patch.rentals ?? rentalsRef.current,
        transactions: patch.transactions ?? transactionsRef.current,
        futureExpenses: patch.futureExpenses ?? futureExpensesRef.current,
        users: patch.users ?? usersRef.current,
        accessLogs: patch.accessLogs ?? accessLogsRef.current,
        interestedLeads: patch.interestedLeads ?? interestedLeadsRef.current,
      };

      // Update local state immediately for snappy UX
      if (patch.vehicles !== undefined || patch.rentals !== undefined) {
        setVehicles(nextSnapshot.vehicles);
      }
      if (patch.rentals !== undefined) setRentals(nextSnapshot.rentals);
      if (patch.transactions !== undefined) setTransactions(nextSnapshot.transactions);
      if (patch.futureExpenses !== undefined) setFutureExpenses(nextSnapshot.futureExpenses);
      if (patch.users !== undefined) setUsers(nextSnapshot.users);
      if (patch.accessLogs !== undefined) setAccessLogs(nextSnapshot.accessLogs);
      if (patch.interestedLeads !== undefined) setInterestedLeads(nextSnapshot.interestedLeads);

      // Debounced non-blocking mirror to localStorage
      const normalizedPatch: Partial<AppDataSnapshot> = { ...patch };
      if (patch.vehicles !== undefined || patch.rentals !== undefined) {
        normalizedPatch.vehicles = nextSnapshot.vehicles;
      }
      scheduleLocalMirror(normalizedPatch, nextSnapshot);

      // Read-only protection guard
      if (!forceReplace && (!hydratedFromServerRef.current || dbReadOnlyRef.current)) {
        if (!options?.silent) {
          showNotification('Modo somente leitura ativo — reconecte ao banco para gravar na nuvem.', 'error');
        }
        return;
      }

      isSavingRef.current = true;
      setIsSyncing(true);
      lastMutationTimeRef.current = Date.now();

      try {
        const res = forceReplace
          ? await saveFullSnapshotToServer(nextSnapshot, {
              baseVersion: lastVersionRef.current,
              actorEmail: currentUserRef.current?.email,
              forceReplace: true,
              reason,
            })
          : await patchDomainsOnServer(normalizedPatch, {
              baseVersion: lastVersionRef.current,
              actorEmail: currentUserRef.current?.email,
              reason,
            });

        if (res.conflict) {
          setConflictState({
            message:
              res.error ||
              'Outro dispositivo salvou alterações mais recentes no servidor.',
            pendingPatch: normalizedPatch,
            pendingReason: reason,
          });
          return;
        }

        if (res.unavailable) {
          dbReadOnlyRef.current = true;
          setDbReadOnly(true);
          showNotification(
            res.error || 'MongoDB temporariamente indisponível. Alteração pausada.',
            'error'
          );
          return;
        }

        if (res.ok) {
          if (res.etag) lastEtagRef.current = res.etag;
          if (typeof res.version === 'number') lastVersionRef.current = res.version;
          hydratedFromServerRef.current = true;
          dbReadOnlyRef.current = false;
          setDbReadOnly(false);
        } else if (!options?.silent) {
          showNotification(res.error || 'Não foi possível salvar no servidor.', 'error');
        }
      } finally {
        isSavingRef.current = false;
        setIsSyncing(false);
      }
    },
    [showNotification]
  );

  // Initial Hydration + Auto-realization of due installments
  useEffect(() => {
    checkDbStatus();

    const hydrate = async () => {
      const storedSession = readLocalJson<AppUser | null>('loca_current_user', null);
      if (storedSession) setCurrentUser(storedSession);

      const loadRes = await fetchServerData({ noStore: true });
      let snapshot: AppDataSnapshot | null = null;
      let loadedFromLiveMongo = false;

      if (loadRes.status === 'unavailable') {
        dbReadOnlyRef.current = true;
        setDbReadOnly(true);
      } else if (loadRes.status === 'ok' && loadRes.data) {
        snapshot = loadRes.data;
        if (loadRes.etag) lastEtagRef.current = loadRes.etag;
        if (loadRes.version !== null && loadRes.version !== undefined) {
          lastVersionRef.current = loadRes.version;
        }
        loadedFromLiveMongo = loadRes.dataSource === 'mongodb';
        hydratedFromServerRef.current =
          loadRes.dataSource === 'mongodb' || loadRes.dataSource === 'local-fallback';
        dbReadOnlyRef.current = false;
        setDbReadOnly(false);
      } else if (loadRes.status === 'empty') {
        hydratedFromServerRef.current =
          loadRes.dataSource === 'mongodb' || loadRes.dataSource === 'local-fallback';
      }

      if (!snapshot) {
        const safety = readLocalJson<Partial<AppDataSnapshot> | null>('loca_db_safety_backup', null);
        const fallbackVehicles = readLocalJson<Vehicle[]>('loca_vehicles', safety?.vehicles || INITIAL_VEHICLES);
        const fallbackRentals = readLocalJson<Rental[]>('loca_rentals', safety?.rentals || INITIAL_RENTALS);
        snapshot = {
          vehicles: normalizeVehicleStatuses(
            fallbackVehicles.length > 0 ? fallbackVehicles : INITIAL_VEHICLES,
            fallbackRentals.length > 0 ? fallbackRentals : INITIAL_RENTALS
          ),
          rentals: fallbackRentals.length > 0 ? fallbackRentals : INITIAL_RENTALS,
          transactions: deduplicateTransactions(
            readLocalJson<Transaction[]>('loca_transactions', safety?.transactions || INITIAL_TRANSACTIONS)
          ),
          futureExpenses: readLocalJson<FutureExpense[]>('loca_future_expenses', safety?.futureExpenses || []),
          users: readLocalJson<AppUser[]>('loca_users', safety?.users || INITIAL_USERS),
          accessLogs: readLocalJson<AccessLog[]>('loca_access_logs', safety?.accessLogs || []),
          interestedLeads: readLocalJson<InterestedLead[]>('loca_interested_leads', safety?.interestedLeads || []),
        };
      }

      if (snapshot.users.length === 0) snapshot.users = INITIAL_USERS;

      // Auto-realize overdue future installments ONLY when hydrated from live MongoDB by an authenticated non-socio user
      const canAutoRealize =
        loadedFromLiveMongo &&
        !dbReadOnlyRef.current &&
        Boolean(storedSession) &&
        storedSession?.role !== 'socio';

      let autoRealizedChanges = false;
      const autoTransactions: Transaction[] = [];

      if (canAutoRealize && snapshot.futureExpenses.length > 0) {
        const todayStr = getBrasiliaDateStr();
        const existingTxs = snapshot.transactions;

        snapshot.futureExpenses = snapshot.futureExpenses.map((expense) => {
          if (!expense) return expense;
          let expenseChanged = false;
          const updatedInstallments = (expense.installments || []).map((inst) => {
            if (inst && inst.dueDate <= todayStr) {
              const deterministicId = `t_auto_fe_${expense.id}_p${inst.installmentNumber}`;
              const installmentDescSub = `Parc. ${inst.installmentNumber}/${expense.installmentsCount}`;

              const existingTx = existingTxs.find(
                (t) =>
                  (inst.realizedTransactionId && t.id === inst.realizedTransactionId) ||
                  t.id === deterministicId ||
                  (t.type === 'despesa' &&
                    Math.abs(t.value - expense.value) < 0.05 &&
                    (t.date === inst.dueDate ||
                      Math.abs(new Date(t.date).getTime() - new Date(inst.dueDate).getTime()) <= 86400000 * 3) &&
                    t.description &&
                    (t.description.includes(installmentDescSub) ||
                      t.description.includes(`Parc. ${inst.installmentNumber}/`)))
              );

              if (existingTx) {
                if (inst.status !== 'realized' || inst.realizedTransactionId !== existingTx.id) {
                  expenseChanged = true;
                  autoRealizedChanges = true;
                  return { ...inst, status: 'realized' as const, realizedTransactionId: existingTx.id };
                }
                return inst;
              }

              if (inst.status === 'pending') {
                expenseChanged = true;
                autoRealizedChanges = true;
                autoTransactions.push({
                  id: deterministicId,
                  date: inst.dueDate,
                  type: 'despesa',
                  value: expense.value,
                  category: expense.category,
                  description: `${expense.category} - Parc. ${inst.installmentNumber}/${expense.installmentsCount} (Efetivada Automaticamente no Vencimento)`,
                  vehicleId: expense.vehicleId,
                });
                return { ...inst, status: 'realized' as const, realizedTransactionId: deterministicId };
              }
            }
            return inst;
          });

          return expenseChanged ? { ...expense, installments: updatedInstallments } : expense;
        });

        if (autoRealizedChanges) {
          snapshot.transactions = deduplicateTransactions([...snapshot.transactions, ...autoTransactions]);
        }
      }

      applyServerSnapshotToState(snapshot);

      if (canAutoRealize && autoRealizedChanges) {
        await commitDomainMutation(
          {
            transactions: snapshot.transactions,
            futureExpenses: snapshot.futureExpenses,
          },
          { reason: 'auto-realize-installments', silent: true }
        );
        if (autoTransactions.length > 0) {
          showNotification(
            `Foram efetivadas automaticamente ${autoTransactions.length} parcela(s) vencida(s) no caixa.`,
            'success'
          );
        }
      }
    };

    void hydrate();
  }, [applyServerSnapshotToState, checkDbStatus, commitDomainMutation, showNotification]);

  // Smart Eco-Friendly Background Polling (30s minimum, paused when hidden, instant check on tab focus)
  useEffect(() => {
    let intervalId: ReturnType<typeof setInterval> | null = null;

    const performPoll = async () => {
      if (isSavingRef.current || document.visibilityState !== 'visible' || !navigator.onLine) return;
      const pollStartTime = Date.now();

      const res = await fetchServerData({ ifNoneMatch: lastEtagRef.current });
      if (res.status === 'not_modified') {
        if (dbReadOnlyRef.current) {
          dbReadOnlyRef.current = false;
          setDbReadOnly(false);
        }
        return;
      }
      if (res.status === 'unavailable') {
        dbReadOnlyRef.current = true;
        setDbReadOnly(true);
        return;
      }
      if (res.status === 'ok' && res.data) {
        if (res.etag) lastEtagRef.current = res.etag;
        if (res.version !== null && res.version !== undefined) {
          lastVersionRef.current = res.version;
        }
        if (pollStartTime < lastMutationTimeRef.current || isSavingRef.current) return;
        hydratedFromServerRef.current = true;
        dbReadOnlyRef.current = false;
        setDbReadOnly(false);
        applyServerSnapshotToState(res.data);
      }
    };

    const delayTimeout = setTimeout(() => {
      intervalId = setInterval(() => void performPoll(), 30000);
    }, 3000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void performPoll();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleVisibilityChange);

    return () => {
      clearTimeout(delayTimeout);
      if (intervalId) clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleVisibilityChange);
    };
  }, [applyServerSnapshotToState]);

  // Mobile Pull-to-Refresh gesture
  useEffect(() => {
    const handleTouchStart = (e: TouchEvent) => {
      if (window.scrollY === 0 && !isRefreshing) {
        pullStartYRef.current = e.touches[0].clientY;
        setRefreshSuccess(false);
      }
    };
    const handleTouchMove = (e: TouchEvent) => {
      if (pullStartYRef.current === null || isRefreshing) return;
      const diffY = e.touches[0].clientY - pullStartYRef.current;
      if (diffY > 0) {
        const distance = Math.min(diffY * 0.35, 95);
        setPullDistance(distance);
        if (distance > 15 && e.cancelable) e.preventDefault();
      } else {
        setPullDistance(0);
      }
    };
    const handleTouchEnd = async () => {
      if (pullStartYRef.current === null || isRefreshing) return;
      pullStartYRef.current = null;
      if (pullDistance >= 65) {
        setIsRefreshing(true);
        setPullDistance(60);
        try {
          const ok = await forceReloadFromServer(false);
          if (ok) {
            setRefreshSuccess(true);
            showNotification('✓ Base atualizada com sucesso!', 'success');
          } else {
            showNotification('Banco de dados temporariamente indisponível.', 'error');
          }
          await new Promise((r) => setTimeout(r, 650));
        } finally {
          setIsRefreshing(false);
          setRefreshSuccess(false);
          setPullDistance(0);
        }
      } else {
        setPullDistance(0);
      }
    };

    window.addEventListener('touchstart', handleTouchStart, { passive: false });
    window.addEventListener('touchmove', handleTouchMove, { passive: false });
    window.addEventListener('touchend', handleTouchEnd);
    return () => {
      window.removeEventListener('touchstart', handleTouchStart);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
    };
  }, [pullDistance, isRefreshing, forceReloadFromServer, showNotification]);

  // Shared Financial Summary (single source of truth)
  const financials = useMemo(() => computeFinancialSummary(transactions), [transactions]);

  const recentTransactions = useMemo(() => {
    const todayStr = getBrasiliaDateStr();
    return transactions
      .filter((t) => t.date <= todayStr)
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 10);
  }, [transactions]);

  // Domain Action Handlers (using lightweight partial domain PATCH)
  const handleAddVehicle = useCallback(
    (newVeh: Omit<Vehicle, 'id'>) => {
      const created: Vehicle = {
        ...newVeh,
        id: 'v_' + Math.random().toString(36).substring(2, 11),
        mileageHistory:
          newVeh.mileage !== undefined && newVeh.mileage !== null
            ? [
                {
                  id: 'ml_' + Math.random().toString(36).substring(2, 11),
                  mileage: Number(newVeh.mileage),
                  date: newVeh.mileageDate || getBrasiliaDateStr(),
                  source: 'Cadastro Inicial',
                  notes: 'Quilometragem informada no cadastro inicial do veículo.',
                },
              ]
            : [],
      };
      void commitDomainMutation({ vehicles: [...vehiclesRef.current, created] }, { reason: 'add-vehicle' });
      showNotification(`Veículo ${created.brandModel} (${created.plate}) cadastrado!`, 'success');
    },
    [commitDomainMutation, showNotification]
  );

  const handleUpdateVehicleStatus = useCallback(
    (id: string, requestedStatus: Vehicle['status']) => {
      const targetVeh = vehiclesRef.current.find((v) => v.id === id);
      const hasActiveRental = rentalsRef.current.some(
        (r) => r.vehicleId === id && !r.isDeleted && r.status === 'active'
      );
      let finalStatus = requestedStatus;
      if (hasActiveRental && requestedStatus === 'available') finalStatus = 'rented';
      else if (!hasActiveRental && requestedStatus === 'rented') finalStatus = 'available';

      const updated = vehiclesRef.current.map((v) => (v.id === id ? { ...v, status: finalStatus } : v));
      void commitDomainMutation({ vehicles: updated }, { reason: 'update-vehicle-status' });

      if (hasActiveRental && requestedStatus === 'available') {
        showNotification(`Veículo ${targetVeh?.plate || ''} possui contrato ativo e permanece Alugado.`, 'info');
      } else if (finalStatus === 'maintenance') {
        showNotification('Veículo alocado na oficina para manutenção.', 'info');
      } else {
        showNotification('Status do veículo atualizado!', 'success');
      }
    },
    [commitDomainMutation, showNotification]
  );

  const handleUpdateVehicle = useCallback(
    (id: string, updatedFields: Partial<Vehicle>) => {
      const todayStr = getBrasiliaDateStr();
      const updated = vehiclesRef.current.map((v) => {
        if (v.id !== id) return v;
        const history = v.mileageHistory ? [...v.mileageHistory] : [];
        if (history.length === 0 && v.mileage !== undefined && v.mileage !== null) {
          history.push({
            id: 'ml_init_' + Math.random().toString(36).substring(2, 11),
            mileage: Number(v.mileage),
            date: v.mileageDate || todayStr,
            source: 'Registro Retroativo',
            notes: 'Quilometragem inicial registrada.',
          });
        }
        if (
          updatedFields.mileage !== undefined &&
          updatedFields.mileage !== null &&
          updatedFields.mileage !== v.mileage
        ) {
          history.push({
            id: 'ml_' + Math.random().toString(36).substring(2, 11),
            mileage: Number(updatedFields.mileage),
            date: updatedFields.mileageDate || todayStr,
            source: 'Ajuste de Quilometragem',
            notes: 'Atualização realizada no painel do veículo.',
          });
        }
        if (updatedFields.monthlyMileages) {
          const oldMonthly = v.monthlyMileages || {};
          Object.entries(updatedFields.monthlyMileages).forEach(([month, newVal]) => {
            if (newVal !== undefined && newVal !== oldMonthly[month]) {
              history.push({
                id: 'ml_m_' + Math.random().toString(36).substring(2, 11),
                mileage: Number(newVal),
                date: `${month}-01`,
                source: `Fechamento ${month}`,
                notes: `Aferição mensal de ${month}.`,
              });
            }
          });
        }
        history.sort((a, b) => b.date.localeCompare(a.date));
        return { ...v, ...updatedFields, mileageHistory: history };
      });
      void commitDomainMutation({ vehicles: updated }, { reason: 'update-vehicle' });
      showNotification('Veículo atualizado com sucesso!', 'success');
    },
    [commitDomainMutation, showNotification]
  );

  const handleDeleteVehicle = useCallback(
    (id: string, purgeHistory = false) => {
      if (purgeHistory) {
        void commitDomainMutation(
          {
            vehicles: vehiclesRef.current.filter((v) => v.id !== id),
            rentals: rentalsRef.current.filter((r) => r.vehicleId !== id),
            transactions: transactionsRef.current.filter((t) => t.vehicleId !== id),
          },
          { reason: 'delete-vehicle-purge' }
        );
        showNotification('Veículo e histórico financeiro excluídos permanentemente!', 'success');
      } else {
        void commitDomainMutation(
          {
            vehicles: vehiclesRef.current.map((v) =>
              v.id === id ? { ...v, isDeleted: true, status: 'available' as const } : v
            ),
            rentals: rentalsRef.current.map((r) => (r.vehicleId === id ? { ...r, isDeleted: true } : r)),
          },
          { reason: 'delete-vehicle-soft' }
        );
        showNotification('Veículo excluído. Histórico financeiro preservado!', 'success');
      }
    },
    [commitDomainMutation, showNotification]
  );

  const handleStartRental = useCallback(
    (
      newRental: Omit<Rental, 'id' | 'status'>,
      options?: { depositPaidNow?: boolean; paymentDate?: string }
    ) => {
      const todayStr = getBrasiliaDateStr();
      const created: Rental = {
        ...newRental,
        id: 'r_' + Math.random().toString(36).substring(2, 11),
        status: 'active',
      };
      const updatedRentals = [...rentalsRef.current, created];
      const updatedVehicles = vehiclesRef.current.map((v) =>
        v.id === newRental.vehicleId ? { ...v, status: 'rented' as const } : v
      );
      const nextTxs = [...transactionsRef.current];

      // For contracts starting in the future, payments received upon signing enter cash today (or on chosen paymentDate),
      // while historical/today contracts keep startDate to preserve timeline accuracy.
      const effectivePaymentDate =
        options?.paymentDate ||
        (newRental.startDate > todayStr ? todayStr : newRental.startDate);
      const paymentStatus: 'realized' | 'pending' =
        effectivePaymentDate <= todayStr ? 'realized' : 'pending';
      const shouldRecordDeposit = options?.depositPaidNow ?? true;

      if (newRental.depositValue > 0 && shouldRecordDeposit) {
        nextTxs.push({
          id: 't_start_deposit_' + Math.random().toString(36).substring(2, 11),
          date: effectivePaymentDate,
          type: 'caucao_recebido',
          value: newRental.depositValue,
          vehicleId: newRental.vehicleId,
          category: 'Depósito de Garantia',
          description: `Depósito de garantia (Caução) - Locatário: ${newRental.tenantName}`,
          status: paymentStatus,
        });
      }
      if (newRental.semanaAdiantada) {
        nextTxs.push({
          id: 't_start_rent_' + Math.random().toString(36).substring(2, 11),
          date: effectivePaymentDate,
          type: 'receita',
          value: newRental.weeklyRate,
          vehicleId: newRental.vehicleId,
          category: 'Aluguel Semanal',
          description: `Aluguel Semanal (Semana Adiantada) - Locatário: ${newRental.tenantName}`,
          status: paymentStatus,
        });
      }

      void commitDomainMutation(
        { vehicles: updatedVehicles, rentals: updatedRentals, transactions: nextTxs },
        { reason: 'start-rental' }
      );
      showNotification(`Contrato iniciado com sucesso para ${created.tenantName}!`, 'success');
    },
    [commitDomainMutation, showNotification]
  );

  const handleUpdateRental = useCallback(
    (id: string, updatedFields: Partial<Rental>) => {
      const target = rentalsRef.current.find((r) => r.id === id);
      let updatedVehicles = vehiclesRef.current;
      if (target && updatedFields.status) {
        if (updatedFields.status === 'completed' || (updatedFields.status as string) === 'terminated') {
          updatedVehicles = vehiclesRef.current.map((v) =>
            v.id === target.vehicleId ? { ...v, status: 'available' as const } : v
          );
        } else if (updatedFields.status === 'active') {
          updatedVehicles = vehiclesRef.current.map((v) =>
            v.id === target.vehicleId ? { ...v, status: 'rented' as const } : v
          );
        }
      }
      const updatedRentals = rentalsRef.current.map((r) => (r.id === id ? { ...r, ...updatedFields } : r));
      void commitDomainMutation(
        { vehicles: updatedVehicles, rentals: updatedRentals },
        { reason: 'update-rental' }
      );
      showNotification('Contrato atualizado com sucesso!', 'success');
    },
    [commitDomainMutation, showNotification]
  );

  const handleTerminateRental = useCallback(
    (rentalId: string, refundDeposit: boolean, refundValue: number, terminationDate?: string) => {
      const targetRental = rentalsRef.current.find((r) => r.id === rentalId);
      if (!targetRental) return;

      const termDate = terminationDate || getBrasiliaDateStr();
      const updatedRentals = rentalsRef.current.map((r) =>
        r.id === rentalId ? { ...r, status: 'completed' as const, endDate: termDate } : r
      );
      const updatedVehicles = vehiclesRef.current.map((v) =>
        v.id === targetRental.vehicleId ? { ...v, status: 'available' as const } : v
      );
      const nextTxs = [...transactionsRef.current];
      const actualRefundValue = refundDeposit ? refundValue : 0;
      const retainedValue = Math.max(0, targetRental.depositValue - actualRefundValue);

      if (actualRefundValue > 0) {
        nextTxs.push({
          id: 't_refund_act_' + Math.random().toString(36).substring(2, 11),
          date: termDate,
          type: 'caucao_devolvido',
          value: actualRefundValue,
          vehicleId: targetRental.vehicleId,
          category: 'Devolução de Garantia',
          description: `Devolução de Caução (Restituição ao Motorista) - Locatário: ${targetRental.tenantName}`,
        });
      }
      if (retainedValue > 0) {
        nextTxs.push({
          id: 't_refund_ret_credit_' + Math.random().toString(36).substring(2, 11),
          date: termDate,
          type: 'receita',
          value: retainedValue,
          vehicleId: targetRental.vehicleId,
          category: 'Retenção de Caução',
          description: `Retenção de Caução (Crédito de Receita) - Locatário: ${targetRental.tenantName}`,
        });
      }

      void commitDomainMutation(
        { vehicles: updatedVehicles, rentals: updatedRentals, transactions: nextTxs },
        { reason: 'terminate-rental' }
      );
      showNotification(`Locação de ${targetRental.tenantName} finalizada com sucesso!`, 'success');
    },
    [commitDomainMutation, showNotification]
  );

  const handleDeleteRental = useCallback(
    (id: string, purgeHistory = false) => {
      const targetRental = rentalsRef.current.find((r) => r.id === id);
      if (!targetRental) return;
      const updatedVehicles = vehiclesRef.current.map((v) =>
        v.id === targetRental.vehicleId ? { ...v, status: 'available' as const } : v
      );

      if (purgeHistory) {
        const updatedRentals = rentalsRef.current.filter((r) => r.id !== id);
        const updatedTransactions = transactionsRef.current.filter((t) => {
          const isRelated =
            t.vehicleId === targetRental.vehicleId &&
            (t.description.toLowerCase().includes(targetRental.tenantName.toLowerCase()) ||
              t.category.toLowerCase().includes('aluguel') ||
              t.category.toLowerCase().includes('caução') ||
              t.category.toLowerCase().includes('garantia'));
          return !isRelated;
        });
        void commitDomainMutation(
          { vehicles: updatedVehicles, rentals: updatedRentals, transactions: updatedTransactions },
          { reason: 'delete-rental-purge' }
        );
        showNotification('Contrato e histórico financeiro excluídos permanentemente!', 'success');
      } else {
        const updatedRentals = rentalsRef.current.map((r) =>
          r.id === id ? { ...r, isDeleted: true } : r
        );
        void commitDomainMutation(
          { vehicles: updatedVehicles, rentals: updatedRentals },
          { reason: 'delete-rental-soft' }
        );
        showNotification('Contrato excluído. Histórico financeiro preservado!', 'success');
      }
    },
    [commitDomainMutation, showNotification]
  );

  const handleAddTransaction = useCallback(
    (newTrans: Omit<Transaction, 'id'>) => {
      const created: Transaction = {
        ...newTrans,
        id: 't_man_' + Math.random().toString(36).substring(2, 11),
      };
      void commitDomainMutation(
        { transactions: [...transactionsRef.current, created] },
        { reason: 'add-transaction' }
      );
      showNotification('Lançamento registrado com sucesso!', 'success');
    },
    [commitDomainMutation, showNotification]
  );

  const handleUpdateTransaction = useCallback(
    (id: string, updatedFields: Partial<Transaction>) => {
      const updated = transactionsRef.current.map((t) => (t.id === id ? { ...t, ...updatedFields } : t));
      void commitDomainMutation({ transactions: updated }, { reason: 'update-transaction' });
      showNotification('Lançamento atualizado com sucesso!', 'success');
    },
    [commitDomainMutation, showNotification]
  );

  const handleDeleteTransaction = useCallback(
    (id: string) => {
      const updated = transactionsRef.current.filter((t) => t.id !== id);
      void commitDomainMutation({ transactions: updated }, { reason: 'delete-transaction' });
      showNotification('Lançamento removido do histórico.', 'success');
    },
    [commitDomainMutation, showNotification]
  );

  const handleAddFutureExpense = useCallback(
    (newExp: {
      description?: string;
      category: string;
      value: number;
      installmentsCount: number;
      startDate: string;
      dueDay: number;
      vehicleId?: string;
    }) => {
      const expenseId = 'fe_' + Math.random().toString(36).substring(2, 11);
      const installments: FutureExpenseInstallment[] = [];
      const start = new Date(newExp.startDate + 'T00:00:00');

      for (let i = 1; i <= newExp.installmentsCount; i++) {
        const dateCopy = new Date(start);
        dateCopy.setMonth(start.getMonth() + (i - 1));
        dateCopy.setDate(1);
        const maxDays = new Date(dateCopy.getFullYear(), dateCopy.getMonth() + 1, 0).getDate();
        dateCopy.setDate(Math.min(newExp.dueDay, maxDays));
        installments.push({
          id: 'fei_' + Math.random().toString(36).substring(2, 11),
          installmentNumber: i,
          dueDate: toLocalDateStr(dateCopy),
          status: 'pending',
        });
      }

      const created: FutureExpense = {
        id: expenseId,
        description: newExp.description || '',
        category: newExp.category,
        value: newExp.value,
        installmentsCount: newExp.installmentsCount,
        startDate: newExp.startDate,
        dueDay: newExp.dueDay,
        vehicleId: newExp.vehicleId || undefined,
        installments,
      };
      void commitDomainMutation(
        { futureExpenses: [...futureExpensesRef.current, created] },
        { reason: 'add-future-expense' }
      );
      showNotification(`Despesa "${created.category}" (${created.installmentsCount}x) criada!`, 'success');
    },
    [commitDomainMutation, showNotification]
  );

  const handleRealizeFutureInstallment = useCallback(
    (expenseId: string, installmentId: string, customDate: string) => {
      const expense = futureExpensesRef.current.find((fe) => fe.id === expenseId);
      if (!expense) return;
      const inst = expense.installments.find((item) => item.id === installmentId);
      if (!inst || inst.status === 'realized') return;

      const deterministicId = `t_realized_${expenseId}_${inst.id || 'p' + inst.installmentNumber}`;
      const existing = transactionsRef.current.find(
        (t) =>
          t.id === deterministicId ||
          (t.category === expense.category &&
            Math.abs(t.value - expense.value) < 0.01 &&
            t.date === (customDate || inst.dueDate) &&
            t.description.includes(`Parc. ${inst.installmentNumber}/${expense.installmentsCount}`))
      );

      if (existing) {
        const updatedExpenses = futureExpensesRef.current.map((fe) =>
          fe.id !== expenseId
            ? fe
            : {
                ...fe,
                installments: fe.installments.map((item) =>
                  item.id === installmentId
                    ? { ...item, status: 'realized' as const, realizedTransactionId: existing.id }
                    : item
                ),
              }
        );
        void commitDomainMutation({ futureExpenses: updatedExpenses }, { reason: 'link-installment' });
        showNotification(`Parcela ${inst.installmentNumber}/${expense.installmentsCount} vinculada!`, 'info');
        return;
      }

      const newTrans: Transaction = {
        id: deterministicId,
        date: customDate || inst.dueDate,
        type: 'despesa',
        value: expense.value,
        category: expense.category,
        description: `${expense.category} - Parc. ${inst.installmentNumber}/${expense.installmentsCount}${
          expense.description ? ` (${expense.description})` : ''
        }`,
        vehicleId: expense.vehicleId,
      };

      const updatedExpenses = futureExpensesRef.current.map((fe) =>
        fe.id !== expenseId
          ? fe
          : {
              ...fe,
              installments: fe.installments.map((item) =>
                item.id === installmentId
                  ? { ...item, status: 'realized' as const, realizedTransactionId: deterministicId }
                  : item
              ),
            }
      );

      void commitDomainMutation(
        {
          transactions: [...transactionsRef.current, newTrans],
          futureExpenses: updatedExpenses,
        },
        { reason: 'realize-installment' }
      );
      showNotification(`Parcela ${inst.installmentNumber}/${expense.installmentsCount} efetivada!`, 'success');
    },
    [commitDomainMutation, showNotification]
  );

  const handleDeleteFutureExpense = useCallback(
    (expenseId: string) => {
      void commitDomainMutation(
        { futureExpenses: futureExpensesRef.current.filter((fe) => fe.id !== expenseId) },
        { reason: 'delete-future-expense' }
      );
      showNotification('Despesa parcelada excluída.', 'success');
    },
    [commitDomainMutation, showNotification]
  );

  const handleUpdateFutureInstallmentDate = useCallback(
    (expenseId: string, installmentId: string, newDate: string) => {
      const updated = futureExpensesRef.current.map((fe) =>
        fe.id !== expenseId
          ? fe
          : {
              ...fe,
              installments: fe.installments.map((inst) =>
                inst.id === installmentId ? { ...inst, dueDate: newDate } : inst
              ),
            }
      );
      void commitDomainMutation({ futureExpenses: updated }, { reason: 'update-installment-date' });
      showNotification('Vencimento atualizado!', 'success');
    },
    [commitDomainMutation, showNotification]
  );

  // Leads Handlers
  const handleAddInterestedLead = useCallback(
    (leadData: Omit<InterestedLead, 'id' | 'createdAt'>) => {
      const newLead: InterestedLead = {
        ...leadData,
        id: 'lead_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
        createdAt: new Date().toISOString(),
      };
      void commitDomainMutation(
        { interestedLeads: [...interestedLeadsRef.current, newLead] },
        { reason: 'add-lead' }
      );
      showNotification('Interessado cadastrado!', 'success');
    },
    [commitDomainMutation, showNotification]
  );

  const handleDeleteInterestedLead = useCallback(
    (id: string) => {
      void commitDomainMutation(
        { interestedLeads: interestedLeadsRef.current.filter((l) => l.id !== id) },
        { reason: 'delete-lead' }
      );
      showNotification('Interessado removido.', 'success');
    },
    [commitDomainMutation, showNotification]
  );

  const handleToggleLeadDocApproved = useCallback(
    (id: string) => {
      const updated = interestedLeadsRef.current.map((l) =>
        l.id === id ? { ...l, docApproved: !l.docApproved } : l
      );
      void commitDomainMutation({ interestedLeads: updated }, { reason: 'toggle-lead-doc' });
      const lead = updated.find((l) => l.id === id);
      if (lead) {
        showNotification(
          lead.docApproved ? `Documentação de ${lead.name} aprovada!` : `Documentação de ${lead.name} desmarcada.`,
          lead.docApproved ? 'success' : 'info'
        );
      }
    },
    [commitDomainMutation, showNotification]
  );

  const handleIncrementLeadContactCount = useCallback(
    (id: string) => {
      const updated = interestedLeadsRef.current.map((l) =>
        l.id === id ? { ...l, contactCount: (l.contactCount || 0) + 1 } : l
      );
      void commitDomainMutation({ interestedLeads: updated }, { reason: 'lead-contact-inc' });
      const lead = updated.find((l) => l.id === id);
      if (lead) showNotification(`Contato com ${lead.name} registrado (${lead.contactCount})!`, 'success');
    },
    [commitDomainMutation, showNotification]
  );

  const handleDecrementLeadContactCount = useCallback(
    (id: string) => {
      const updated = interestedLeadsRef.current.map((l) =>
        l.id === id ? { ...l, contactCount: Math.max(0, (l.contactCount || 0) - 1) } : l
      );
      void commitDomainMutation({ interestedLeads: updated }, { reason: 'lead-contact-dec' });
      const lead = updated.find((l) => l.id === id);
      if (lead) showNotification(`Contato com ${lead.name} ajustado (${lead.contactCount}).`, 'info');
    },
    [commitDomainMutation, showNotification]
  );

  // Users & Auth Handlers
  const handleAddUser = useCallback(
    (newUser: Omit<AppUser, 'id'>): boolean => {
      if (usersRef.current.some((u) => u.email.toLowerCase() === newUser.email.toLowerCase())) {
        return false;
      }
      const created: AppUser = { ...newUser, id: 'u_' + Math.random().toString(36).substring(2, 11) };
      void commitDomainMutation({ users: [...usersRef.current, created] }, { reason: 'add-user' });
      return true;
    },
    [commitDomainMutation]
  );

  const handleDeleteUser = useCallback(
    (userId: string) => {
      void commitDomainMutation(
        { users: usersRef.current.filter((u) => u.id !== userId) },
        { reason: 'delete-user' }
      );
    },
    [commitDomainMutation]
  );

  const handleClearAccessLogs = useCallback(
    (idsToDelete?: string[]) => {
      const updated =
        idsToDelete && idsToDelete.length > 0
          ? accessLogsRef.current.filter((log) => !idsToDelete.includes(log.id))
          : [];
      void commitDomainMutation({ accessLogs: updated }, { reason: 'clear-access-logs' });
      showNotification('Logs de auditoria atualizados.', 'success');
    },
    [commitDomainMutation, showNotification]
  );

  const handleChangePasswordSubmit = useCallback(
    (currentPwd: string, newPwd: string, confirmPwd: string): boolean => {
      const user = currentUserRef.current;
      if (!user) return false;
      if (currentPwd !== user.password) {
        showNotification('A senha atual está incorreta.', 'error');
        return false;
      }
      if (newPwd.length < 4) {
        showNotification('A nova senha deve ter pelo menos 4 caracteres.', 'error');
        return false;
      }
      if (newPwd !== confirmPwd) {
        showNotification('As novas senhas não coincidem.', 'error');
        return false;
      }
      const updatedUsers = usersRef.current.map((u) =>
        u.id === user.id ? { ...u, password: newPwd } : u
      );
      const updatedCurrent = { ...user, password: newPwd };
      setCurrentUser(updatedCurrent);
      localStorage.setItem('loca_current_user', JSON.stringify(updatedCurrent));
      void commitDomainMutation({ users: updatedUsers }, { reason: 'change-password' });
      showNotification('Sua senha foi alterada com sucesso!', 'success');
      return true;
    },
    [commitDomainMutation, showNotification]
  );

  const handleLogin = useCallback(
    (user: AppUser) => {
      setCurrentUser(user);
      localStorage.setItem('loca_current_user', JSON.stringify(user));

      const newLog: AccessLog = {
        id: 'log_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
        userName: user.name,
        userEmail: user.email,
        userRole:
          user.role === 'admin'
            ? 'Administrador Pleno'
            : user.role === 'socio'
            ? 'Sócio'
            : 'Operador',
        timestamp: formatSafeBrasiliaTimestamp(),
        deviceInfo: getDeviceLabel(),
      };
      const updatedLogs = [newLog, ...accessLogsRef.current].slice(0, 200);
      setAccessLogs(updatedLogs);

      if (hydratedFromServerRef.current && !dbReadOnlyRef.current) {
        void commitDomainMutation({ accessLogs: updatedLogs }, { reason: 'login-access-log', silent: true });
      }
      showNotification(`✓ Bem-vindo, ${user.name}!`, 'success');
    },
    [commitDomainMutation, showNotification]
  );

  const handleLogout = useCallback(() => {
    setCurrentUser(null);
    localStorage.removeItem('loca_current_user');
    setActiveTab('dashboard');
    showNotification('Sessão encerrada com sucesso.', 'info');
  }, [showNotification]);

  // Backup Handlers (Export/Import JSON + 5-Day Automatic Daily Backups)
  const handleExportBackup = useCallback(() => {
    const backupObj = {
      vehicles: vehiclesRef.current,
      rentals: rentalsRef.current,
      transactions: transactionsRef.current,
      futureExpenses: futureExpensesRef.current,
    };
    const blob = new Blob([JSON.stringify(backupObj, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `eletroflow_backup_${getBrasiliaDateStr()}.json`;
    link.click();
    URL.revokeObjectURL(url);
    showNotification('Backup JSON exportado com sucesso!', 'success');
  }, [showNotification]);

  const handleImportBackupFile = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (event) => {
        try {
          const parsed = JSON.parse(String(event.target?.result || ''));
          if (Array.isArray(parsed.vehicles) || Array.isArray(parsed.transactions)) {
            void commitDomainMutation(
              {
                vehicles: parsed.vehicles || [],
                rentals: parsed.rentals || [],
                transactions: deduplicateTransactions(parsed.transactions || []),
                futureExpenses: parsed.futureExpenses || [],
                users: parsed.users || usersRef.current,
                accessLogs: parsed.accessLogs || accessLogsRef.current,
                interestedLeads: parsed.interestedLeads || interestedLeadsRef.current,
              },
              { forceReplace: true, reason: 'manual-backup-import-file' }
            );
            showNotification('✓ Backup JSON importado e salvo na nuvem!', 'success');
          } else {
            showNotification('Arquivo selecionado não contém dados válidos.', 'error');
          }
        } catch {
          showNotification('Erro ao interpretar arquivo JSON.', 'error');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    },
    [commitDomainMutation, showNotification]
  );

  const fetchDailyBackupsList = useCallback(async () => {
    setLoadingDailyBackups(true);
    setDailyBackupsError(null);
    try {
      const res = await fetch('/api/daily-backups', {
        method: 'GET',
        cache: 'no-store',
        headers: { 'x-user-email': currentUserRef.current?.email || '' },
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || 'Falha ao carregar backups diários.');
      setDailyBackups(Array.isArray(json.backups) ? json.backups : []);
      setDailyBackupsTodayKey(json.todayKey || getBrasiliaDateStr());
    } catch (err: any) {
      setDailyBackupsError(err?.message || 'Não foi possível consultar os backups diários.');
    } finally {
      setLoadingDailyBackups(false);
    }
  }, []);

  const handleOpenDailyBackups = useCallback(() => {
    setShowDailyBackupsModal(true);
    void fetchDailyBackupsList();
  }, [fetchDailyBackupsList]);

  const handleCreateDailyBackupNow = useCallback(async () => {
    setDailyBackupActionBusy('create_now');
    setDailyBackupsError(null);
    try {
      const res = await fetch('/api/daily-backups', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-user-email': currentUserRef.current?.email || '',
        },
        body: JSON.stringify({ action: 'create_now' }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || 'Falha ao atualizar backup de hoje.');
      setDailyBackups(Array.isArray(json.backups) ? json.backups : []);
      setDailyBackupsTodayKey(json.todayKey || getBrasiliaDateStr());
      showNotification('Backup diário de hoje salvo com sucesso!', 'success');
    } catch (err: any) {
      const msg = err?.message || 'Erro ao gerar backup diário.';
      setDailyBackupsError(msg);
      showNotification(msg, 'error');
    } finally {
      setDailyBackupActionBusy(null);
    }
  }, [showNotification]);

  const handleDownloadDailyBackup = useCallback(
    async (dateKey: string) => {
      setDailyBackupActionBusy(`download_${dateKey}`);
      try {
        const res = await fetch(`/api/daily-backups?download=${encodeURIComponent(dateKey)}`, {
          method: 'GET',
          cache: 'no-store',
          headers: { 'x-user-email': currentUserRef.current?.email || '' },
        });
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson.error || 'Falha ao baixar backup JSON.');
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `eletroflow_backup_${dateKey}.json`;
        link.click();
        URL.revokeObjectURL(url);
        showNotification(`Backup de ${dateKey.split('-').reverse().join('/')} baixado!`, 'success');
      } catch (err: any) {
        showNotification(err?.message || 'Erro ao baixar arquivo JSON.', 'error');
      } finally {
        setDailyBackupActionBusy(null);
      }
    },
    [showNotification]
  );

  const handleRestoreDailyBackup = useCallback(
    async (dateKey: string) => {
      setDailyBackupActionBusy(`restore_${dateKey}`);
      setDailyBackupsError(null);
      try {
        const res = await fetch('/api/daily-backups', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-user-email': currentUserRef.current?.email || '',
          },
          body: JSON.stringify({ action: 'restore', dateKey }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok) throw new Error(json.error || 'Falha ao restaurar backup diário.');
        setShowDailyBackupsModal(false);
        await forceReloadFromServer(false);
        showNotification(
          `Banco restaurado para ${dateKey.split('-').reverse().join('/')} (${json.summary?.txCount ?? ''} lançamentos)!`,
          'success'
        );
      } catch (err: any) {
        const msg = err?.message || 'Erro ao restaurar backup.';
        setDailyBackupsError(msg);
        showNotification(msg, 'error');
      } finally {
        setDailyBackupActionBusy(null);
      }
    },
    [forceReloadFromServer, showNotification]
  );

  // Quick Dashboard Actions
  const handleQuickRentSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickRentPaymentContractId || !quickRentPaymentValue) return;
    const rental = rentals.find((r) => r.id === quickRentPaymentContractId);
    if (!rental) return;

    handleAddTransaction({
      date: getBrasiliaDateStr(),
      type: 'receita',
      value: Number(quickRentPaymentValue),
      vehicleId: rental.vehicleId,
      category: 'Aluguel Semanal',
      description: `Pagamento recorrente de Aluguel Semanal - Motorista: ${rental.tenantName}`,
    });
    setQuickRentPaymentContractId('');
    setQuickRentPaymentValue('');
  };

  const handleQuickMaintenanceSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickMaintenanceVehicleId || !quickMaintenanceCost || !quickMaintenanceDesc) return;
    const vehicle = vehicles.find((v) => v.id === quickMaintenanceVehicleId);
    if (!vehicle) return;

    const newMaintenance: Transaction = {
      id: 't_quick_maint_' + Math.random().toString(36).substring(2, 11),
      date: getBrasiliaDateStr(),
      type: 'despesa',
      value: Number(quickMaintenanceCost),
      vehicleId: quickMaintenanceVehicleId,
      category: 'Manutenção',
      description: `${quickMaintenanceDesc} (Placa: ${vehicle.plate})`,
    };
    const nextVehicles =
      vehicle.status === 'available'
        ? vehiclesRef.current.map((v) =>
            v.id === quickMaintenanceVehicleId ? { ...v, status: 'maintenance' as const } : v
          )
        : undefined;

    void commitDomainMutation(
      {
        ...(nextVehicles ? { vehicles: nextVehicles } : {}),
        transactions: [...transactionsRef.current, newMaintenance],
      },
      { reason: 'quick-maintenance' }
    );
    setQuickMaintenanceVehicleId('');
    setQuickMaintenanceCost('');
    setQuickMaintenanceDesc('');
    showNotification(`Despesa registrada para ${vehicle.plate}!`, 'success');
  };

  const handleReapplyConflictPatch = async () => {
    const pending = conflictState?.pendingPatch;
    const reason = conflictState?.pendingReason || 'conflict-reapply';
    setConflictState(null);
    if (!pending) return;

    // Pull latest server version first, then re-apply the user's domain patch on top
    const latest = await fetchServerData({ noStore: true });
    if (latest.etag) lastEtagRef.current = latest.etag;
    if (latest.version !== null && latest.version !== undefined) {
      lastVersionRef.current = latest.version;
    }
    await commitDomainMutation(pending, { reason });
    showNotification('✓ Sua alteração foi reaplicada na versão mais recente!', 'success');
  };

  if (!currentUser) {
    return (
      <>
        <LoginScreen onLogin={handleLogin} users={users} />
        {toast && (
          <div className="fixed top-4 right-4 z-50">
            <div
              className={`p-3.5 rounded-xl shadow-premium border flex items-center gap-2.5 text-xs font-semibold ${
                toast.type === 'success'
                  ? 'bg-emerald-600 text-white border-emerald-700'
                  : toast.type === 'info'
                  ? 'bg-indigo-600 text-white border-indigo-700'
                  : 'bg-rose-600 text-white border-rose-700'
              }`}
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{toast.message}</span>
              <button type="button" onClick={() => setToast(null)} className="ml-1 hover:opacity-75 cursor-pointer">
                &times;
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50/50 flex flex-col font-sans overflow-x-hidden w-full">
      {/* Pull-to-Refresh Indicator */}
      {(pullDistance > 0 || isRefreshing) && (
        <div
          style={{
            transform: `translateY(${pullDistance - 50}px)`,
            opacity: Math.min(pullDistance / 35, 1),
          }}
          className="fixed top-0 left-0 right-0 z-50 flex items-center justify-center transition-all duration-150 pointer-events-none"
        >
          <div className="bg-slate-900 border border-slate-800 text-white shadow-xl rounded-full px-4 py-2 flex items-center gap-2 text-xs font-bold">
            {isRefreshing ? (
              refreshSuccess ? (
                <span className="text-emerald-400">✓ Sincronizado</span>
              ) : (
                <>
                  <RefreshCcw className="h-4 w-4 animate-spin text-indigo-400" />
                  <span>Sincronizando...</span>
                </>
              )
            ) : (
              <>
                <ArrowDown
                  className={`h-4 w-4 text-indigo-400 transition-transform duration-200 ${
                    pullDistance >= 65 ? 'rotate-180' : ''
                  }`}
                />
                <span>{pullDistance >= 65 ? 'Solte para atualizar' : 'Arraste para atualizar'}</span>
              </>
            )}
          </div>
        </div>
      )}

      {/* Toast Notifications */}
      {toast && (
        <div className="fixed top-4 right-4 z-[130]">
          <div
            className={`p-3.5 rounded-xl shadow-premium border flex items-center gap-2.5 text-xs font-semibold ${
              toast.type === 'success'
                ? 'bg-emerald-600 text-white border-emerald-700'
                : toast.type === 'info'
                ? 'bg-indigo-600 text-white border-indigo-700'
                : 'bg-rose-600 text-white border-rose-700'
            }`}
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{toast.message}</span>
            <button type="button" onClick={() => setToast(null)} className="ml-1 hover:opacity-75 cursor-pointer">
              &times;
            </button>
          </div>
        </div>
      )}

      {/* Unified 3-Zone Responsive Header */}
      <AppHeader
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        currentUser={currentUser}
        dbStatus={dbStatus}
        isOnline={isOnline}
        isSyncing={isSyncing}
        onOpenNewTransaction={() => setShowUniversalTxModal(true)}
        onOpenDailyBackups={handleOpenDailyBackups}
        onExportBackup={handleExportBackup}
        onImportBackupFile={handleImportBackupFile}
        onOpenDbDiagnostics={() => {
          void checkDbStatus();
          setShowDbDiagnosticsModal(true);
        }}
        onOpenChangePassword={() => setShowChangePasswordModal(true)}
        onLogout={handleLogout}
      />

      {/* Main Content */}
      <main
        className={
          activeTab === 'ai-manager'
            ? 'flex-1 w-full mx-auto px-2 sm:px-4 lg:px-6 py-4 sm:py-6 space-y-6 overflow-x-clip'
            : 'flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8 space-y-6'
        }
      >
        {dbReadOnly && (
          <div className="bg-amber-50 border border-amber-300 text-amber-900 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="text-xs sm:text-sm">
                <p className="font-bold">Modo Proteção Somente Leitura Ativo</p>
                <p className="text-amber-800">
                  O servidor MongoDB não respondeu ao carregar. Gravações foram pausadas para impedir qualquer sobrescrita.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void forceReloadFromServer(true)}
              className="px-3.5 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold shrink-0 cursor-pointer transition-colors"
            >
              Reconectar e Sincronizar
            </button>
          </div>
        )}

        {activeTab === 'dashboard' && (
          <div className="space-y-6 animate-fade-in">
            <div className="space-y-4">
              {/* Primary Cash Card */}
              <div className="bg-gradient-to-br from-emerald-700 to-emerald-900 rounded-2xl py-8 sm:py-10 px-6 sm:px-8 text-white shadow-premium relative overflow-hidden">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-5 relative z-10">
                  <div className="space-y-1">
                    <span className="text-xs uppercase font-bold tracking-wider text-emerald-200 flex items-center gap-1.5 font-mono">
                      <Coins className="h-4 w-4 text-emerald-300" />
                      Dinheiro em Caixa
                    </span>
                    <h1 className="font-display font-black text-4xl sm:text-5xl tracking-tight font-mono tabular-nums text-white">
                      {formatBRL(financials.currentCash)}
                    </h1>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setShowSubFinancials((prev) => !prev)}
                      className="px-4 py-2.5 bg-white text-emerald-800 hover:bg-emerald-50 rounded-xl text-xs font-bold transition-colors shadow-sm flex items-center gap-2 cursor-pointer"
                    >
                      <span>{showSubFinancials ? 'Ocultar Detalhes' : 'Exibir Detalhes'}</span>
                      {showSubFinancials ? (
                        <ChevronUp className="h-4 w-4 text-emerald-700" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-emerald-700" />
                      )}
                    </button>
                  </div>
                </div>
              </div>

              {/* Collapsible Sub-Financials */}
              {showSubFinancials && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 animate-fade-in">
                  <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs flex flex-col justify-between">
                    <div className="flex justify-between items-start">
                      <div>
                        <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">
                          Faturamento de Receitas
                        </span>
                        <h2 className="font-mono font-black tabular-nums text-emerald-600 text-2xl lg:text-3xl mt-1 tracking-tight">
                          {formatBRL(financials.totalRevenues)}
                        </h2>
                      </div>
                      <div className="h-9 w-9 rounded-xl bg-emerald-50 flex items-center justify-center text-emerald-600">
                        <ArrowUpRight className="h-5 w-5" />
                      </div>
                    </div>
                    <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                      <span>Aluguel semanal e estornos</span>
                      <span className="font-semibold text-slate-700">Entradas</span>
                    </div>
                  </div>

                  <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs flex flex-col justify-between">
                    <div className="flex justify-between items-start">
                      <div>
                        <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">
                          Depósitos de Caução Retidos
                        </span>
                        <h2 className="font-mono font-black tabular-nums text-blue-600 text-2xl lg:text-3xl mt-1 tracking-tight">
                          {formatBRL(financials.netCaucaoInCustody)}
                        </h2>
                      </div>
                      <div className="h-9 w-9 rounded-xl bg-blue-50 flex items-center justify-center text-blue-600">
                        <ShieldCheck className="h-5 w-5" />
                      </div>
                    </div>
                    <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                      <span>Custodiado em conta (Ativo)</span>
                      <span
                        className="text-blue-600 font-semibold"
                        title={`Recebido: ${formatBRL(financials.caucoesReceived)} / Devolvido: ${formatBRL(financials.caucoesReturned)}`}
                      >
                        Garantia
                      </span>
                    </div>
                  </div>

                  <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs flex flex-col justify-between col-span-1 sm:col-span-2 lg:col-span-1">
                    <div className="flex justify-between items-start">
                      <div>
                        <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">
                          Despesas de Frota
                        </span>
                        <h2 className="font-mono font-black tabular-nums text-rose-600 text-2xl lg:text-3xl mt-1 tracking-tight">
                          {formatBRL(financials.totalExpenses)}
                        </h2>
                      </div>
                      <div className="h-9 w-9 rounded-xl bg-rose-50 flex items-center justify-center text-rose-600">
                        <ArrowDownRight className="h-5 w-5" />
                      </div>
                    </div>
                    <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                      <span>Oficina, IPVA, financiamento e peças</span>
                      <span className="font-semibold text-rose-600">Saídas</span>
                    </div>
                  </div>
                </div>
              )}

              {/* Fast Register Actions Row */}
              {currentUser.role !== 'socio' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-3">
                    <h4 className="text-xs font-bold text-slate-700 tracking-wide uppercase flex items-center gap-1.5">
                      <Coins className="h-4 w-4 text-emerald-500" />
                      Lançar Aluguel Semanal
                    </h4>
                    <form onSubmit={handleQuickRentSubmit} className="space-y-3">
                      <div>
                        <select
                          required
                          value={quickRentPaymentContractId}
                          onChange={(e) => {
                            setQuickRentPaymentContractId(e.target.value);
                            const found = rentals.find((r) => r.id === e.target.value);
                            if (found) {
                              setQuickRentPaymentValue(getEffectiveWeeklyRate(found, getBrasiliaDateStr()));
                            }
                          }}
                          className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-brand-500"
                        >
                          <option value="">Selecione o contrato...</option>
                          {rentals
                            .filter((r) => r.status === 'active' && !r.isDeleted)
                            .map((r) => {
                              const v = vehicles.find((item) => item.id === r.vehicleId);
                              const ds = getRentalDiscountSummary(r, getBrasiliaDateStr());
                              const discLabel = ds.state === 'active' ? ` (-R$ ${ds.discountAmount})` : '';
                              return (
                                <option key={r.id} value={r.id}>
                                  {r.tenantName} - {v?.brandModel || 'Carro'}
                                  {discLabel}
                                </option>
                              );
                            })}
                        </select>
                      </div>
                      <div className="flex gap-2">
                        <input
                          type="number"
                          required
                          placeholder="Valor Semanal (R$)"
                          value={quickRentPaymentValue}
                          onChange={(e) =>
                            setQuickRentPaymentValue(e.target.value === '' ? '' : Number(e.target.value))
                          }
                          className="flex-1 px-3 py-2 border border-slate-200 rounded-lg text-xs bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-brand-500 font-mono tabular-nums"
                        />
                        <button
                          type="submit"
                          disabled={!quickRentPaymentContractId || !quickRentPaymentValue}
                          className="px-4 py-2 bg-brand-500 hover:bg-brand-600 disabled:opacity-50 text-white font-bold text-xs rounded-lg transition-colors cursor-pointer"
                        >
                          Confirmar
                        </button>
                      </div>
                    </form>
                  </div>

                  <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-3">
                    <h4 className="text-xs font-bold text-slate-700 tracking-wide uppercase flex items-center gap-1.5">
                      <Wrench className="h-4 w-4 text-rose-500" />
                      Lançar Despesa Rápida
                    </h4>
                    <form onSubmit={handleQuickMaintenanceSubmit} className="space-y-3">
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          required
                          value={quickMaintenanceVehicleId}
                          onChange={(e) => setQuickMaintenanceVehicleId(e.target.value)}
                          className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-brand-500"
                        >
                          <option value="">Veículo...</option>
                          {vehicles
                            .filter((v) => !v.isDeleted)
                            .map((v) => {
                              const activeRental = rentals.find(
                                (r) => r.vehicleId === v.id && r.status === 'active' && !r.isDeleted
                              );
                              return (
                                <option key={v.id} value={v.id}>
                                  {v.plate} - {v.brandModel}
                                  {activeRental ? ` (${activeRental.tenantName})` : ''}
                                </option>
                              );
                            })}
                        </select>
                        <input
                          type="number"
                          required
                          placeholder="Custo (R$)"
                          value={quickMaintenanceCost}
                          onChange={(e) =>
                            setQuickMaintenanceCost(e.target.value === '' ? '' : Number(e.target.value))
                          }
                          className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-brand-500 font-mono tabular-nums"
                        />
                      </div>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          required
                          placeholder="Descrição da despesa (ex: Troca de pastilhas)"
                          value={quickMaintenanceDesc}
                          onChange={(e) => setQuickMaintenanceDesc(e.target.value)}
                          className="flex-1 px-3 py-2 border border-slate-200 rounded-lg text-xs bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-brand-500"
                        />
                        <button
                          type="submit"
                          disabled={!quickMaintenanceVehicleId || !quickMaintenanceCost || !quickMaintenanceDesc}
                          className="px-4 py-2 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-bold text-xs rounded-lg transition-colors cursor-pointer"
                        >
                          Lançar
                        </button>
                      </div>
                    </form>
                  </div>
                </div>
              )}
            </div>

            {/* Cash Flow Chart + Side Inspector */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-8">
                <Suspense fallback={<TabLoadingFallback />}>
                  <CashFlowChart
                    transactions={transactions}
                    onHoverPointChange={(point, meta) => setHoveredPointData({ point, meta })}
                  />
                </Suspense>
              </div>

              <div className="lg:col-span-4 bg-white rounded-2xl p-5 flex flex-col justify-between border border-slate-200/80 shadow-xs">
                <div>
                  <div className="flex items-center gap-2 mb-3 pb-2.5 border-b border-slate-100">
                    <div className="p-1.5 bg-brand-50 text-brand-600 rounded-lg">
                      <Coins className="h-4 w-4" />
                    </div>
                    <div>
                      <h3 className="font-display font-bold text-slate-800 text-sm leading-tight">
                        Detalhamento do Fluxo
                      </h3>
                      <p className="text-[10px] text-slate-400 mt-0.5">
                        Passe o mouse no gráfico para inspecionar cada ponto
                      </p>
                    </div>
                  </div>

                  {(() => {
                    const activePoint =
                      hoveredPointData.point || (hoveredPointData.meta ? hoveredPointData.meta.latestPoint : null);
                    if (!activePoint) {
                      return (
                        <div className="my-8 text-center py-6 bg-slate-50 border border-dashed border-slate-200 rounded-xl">
                          <p className="text-xs text-slate-400">Aguardando dados gráficos...</p>
                        </div>
                      );
                    }
                    const isHovered = Boolean(hoveredPointData.point);
                    const meta = hoveredPointData.meta;
                    const fmtDate = (d: string) => {
                      const p = d.split('-');
                      return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : d;
                    };
                    const dateLabel =
                      meta?.timeFrame === 'semanal'
                        ? `Semana de ${fmtDate(activePoint.date)}`
                        : meta?.timeFrame === 'mensal'
                        ? `Mês: ${activePoint.date}`
                        : `Dia: ${fmtDate(activePoint.date)}`;

                    return (
                      <div className="space-y-3 tabular-nums">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                            {isHovered ? 'Ponto Selecionado' : 'Consolidado Geral'}
                          </span>
                          <span className="font-mono text-[10px] text-slate-500 flex items-center gap-1 font-semibold">
                            <Calendar className="h-3 w-3" />
                            {dateLabel}
                          </span>
                        </div>

                        <div className="space-y-2">
                          <div className="flex items-center justify-between p-2.5 rounded-xl bg-emerald-50/60 border border-emerald-100">
                            <span className="text-[10px] uppercase font-bold text-slate-500">Receitas</span>
                            <span className="text-emerald-700 font-mono font-bold text-sm">
                              {formatBRL(activePoint.receitas || 0)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between p-2.5 rounded-xl bg-rose-50/60 border border-rose-100">
                            <span className="text-[10px] uppercase font-bold text-slate-500">Despesas</span>
                            <span className="text-rose-700 font-mono font-bold text-sm">
                              {formatBRL(activePoint.despesas || 0)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between p-2.5 rounded-xl bg-indigo-50/60 border border-indigo-100">
                            <span className="text-[10px] uppercase font-bold text-slate-500">Caução Líquido</span>
                            <span className="text-indigo-700 font-mono font-bold text-sm">
                              {formatBRL(activePoint.caucao || 0)}
                            </span>
                          </div>
                        </div>

                        <div className="border-t border-slate-100 pt-2.5 space-y-1.5 text-xs">
                          <div className="flex justify-between">
                            <span className="text-slate-500 font-semibold">Saldo do Período</span>
                            <span
                              className={`font-mono font-bold ${
                                activePoint.saldoDia >= 0 ? 'text-emerald-600' : 'text-rose-600'
                              }`}
                            >
                              {activePoint.saldoDia >= 0 ? '+' : ''}
                              {formatBRL(activePoint.saldoDia || 0)}
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-slate-500 font-semibold">Saldo Acumulado</span>
                            <span
                              className={`font-mono font-bold ${
                                activePoint.acumulado >= 0 ? 'text-indigo-600' : 'text-rose-600'
                              }`}
                            >
                              {formatBRL(activePoint.acumulado || 0)}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>

            {/* Recent Movements */}
            <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="font-display font-bold text-slate-800 text-base">Últimas Movimentações</h3>
                  <p className="text-xs text-slate-400">10 lançamentos mais recentes realizados no caixa.</p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('transactions')}
                  className="px-3.5 py-2 border border-slate-200 hover:bg-slate-50 text-slate-700 font-bold text-xs rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                >
                  Ver Extrato Completo
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="overflow-x-auto border border-slate-100 rounded-xl">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-100 text-slate-500 font-bold text-[10px] uppercase tracking-wider">
                      <th className="px-4 py-3">Data</th>
                      <th className="px-4 py-3">Descrição</th>
                      <th className="px-4 py-3">Categoria</th>
                      <th className="px-4 py-3 text-right">Valor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-700 tabular-nums">
                    {recentTransactions.map((t) => {
                      const increment = t.type === 'receita' || t.type === 'caucao_recebido';
                      return (
                        <tr key={t.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="px-4 py-3 font-mono whitespace-nowrap text-slate-800 font-semibold">
                            {new Date(t.date + 'T00:00:00').toLocaleDateString('pt-BR')}
                          </td>
                          <td className="px-4 py-3 max-w-[260px] truncate font-medium" title={t.description}>
                            {t.description || '—'}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span className="text-[10px] px-2 py-0.5 rounded bg-slate-100 text-slate-600 font-semibold border border-slate-200">
                              {t.category}
                            </span>
                          </td>
                          <td
                            className={`px-4 py-3 text-right font-mono font-bold whitespace-nowrap ${
                              increment ? 'text-emerald-600' : 'text-rose-600'
                            }`}
                          >
                            {increment ? '+' : '-'} {formatBRL(t.value)}
                          </td>
                        </tr>
                      );
                    })}
                    {recentTransactions.length === 0 && (
                      <tr>
                        <td colSpan={4} className="py-10 text-center text-slate-400 font-semibold">
                          Nenhum lançamento recente.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        <Suspense fallback={<TabLoadingFallback />}>
          {activeTab === 'financials' && (
            <div className="animate-fade-in">
              <FinancialsTab
                vehicles={vehicles}
                futureExpenses={futureExpenses}
                transactions={transactions}
                rentals={rentals}
                onUpdateVehicle={handleUpdateVehicle}
              />
            </div>
          )}

          {activeTab === 'transactions' && (
            <div className="animate-fade-in">
              <TransactionsTab
                transactions={transactions}
                vehicles={vehicles}
                rentals={rentals}
                onAddTransaction={handleAddTransaction}
                onUpdateTransaction={handleUpdateTransaction}
                onDeleteTransaction={handleDeleteTransaction}
                futureExpenses={futureExpenses}
                onAddFutureExpense={handleAddFutureExpense}
                onRealizeFutureInstallment={handleRealizeFutureInstallment}
                onDeleteFutureExpense={handleDeleteFutureExpense}
                onUpdateFutureInstallmentDate={handleUpdateFutureInstallmentDate}
                currentUser={currentUser}
              />
            </div>
          )}

          {activeTab === 'vehicles' && (
            <div className="animate-fade-in">
              <VehiclesTab
                vehicles={vehicles}
                rentals={rentals}
                transactions={transactions}
                futureExpenses={futureExpenses}
                onAddVehicle={handleAddVehicle}
                onUpdateVehicle={handleUpdateVehicle}
                onUpdateVehicleStatus={handleUpdateVehicleStatus}
                onDeleteVehicle={handleDeleteVehicle}
                currentUser={currentUser}
                onAddTransaction={handleAddTransaction}
                onUpdateTransaction={handleUpdateTransaction}
                onDeleteTransaction={handleDeleteTransaction}
              />
            </div>
          )}

          {activeTab === 'rentals' && (
            <div className="animate-fade-in">
              <RentalsTab
                vehicles={vehicles}
                rentals={rentals}
                transactions={transactions}
                onStartRental={handleStartRental}
                onUpdateRental={handleUpdateRental}
                onTerminateRental={handleTerminateRental}
                onDeleteRental={handleDeleteRental}
                currentUser={currentUser}
                interestedLeads={interestedLeads}
                onAddInterestedLead={handleAddInterestedLead}
                onDeleteInterestedLead={handleDeleteInterestedLead}
                onToggleLeadDocApproved={handleToggleLeadDocApproved}
                onIncrementLeadContactCount={handleIncrementLeadContactCount}
                onDecrementLeadContactCount={handleDecrementLeadContactCount}
              />
            </div>
          )}

          {activeTab === 'users' && (currentUser.role === 'admin' || currentUser.role === 'socio') && (
            <div className="animate-fade-in">
              <UsersTab
                users={users}
                currentUser={currentUser}
                onAddUser={handleAddUser}
                onDeleteUser={handleDeleteUser}
                onChangePasswordClick={() => setShowChangePasswordModal(true)}
                accessLogs={accessLogs}
                onClearAccessLogs={handleClearAccessLogs}
              />
            </div>
          )}

          {activeTab === 'ai-manager' && (
            <div className="animate-fade-in">
              <GestorIATab
                vehicles={vehicles}
                rentals={rentals}
                transactions={transactions}
                futureExpenses={futureExpenses}
                interestedLeads={interestedLeads}
                users={users}
                currentUser={currentUser}
                financials={{
                  currentCash: financials.currentCash,
                  totalRevenues: financials.totalRevenues,
                  totalExpenses: financials.totalExpenses,
                  activeCaucaoInHand: financials.netCaucaoInCustody,
                  financingExpenses: financials.financingExpenses,
                  maintenanceExpenses: financials.maintenanceExpenses,
                  otherExpenses: financials.otherExpenses,
                }}
                onAddTransaction={handleAddTransaction}
                onDeleteTransaction={handleDeleteTransaction}
                onUpdateVehicleStatus={handleUpdateVehicleStatus}
                onAddVehicle={handleAddVehicle}
                onUpdateVehicle={handleUpdateVehicle}
                onAddFutureExpense={handleAddFutureExpense}
                onStartRental={handleStartRental}
                onTerminateRental={(rentalId, endDate) =>
                  handleTerminateRental(rentalId, false, 0, endDate)
                }
                onAddInterestedLead={handleAddInterestedLead}
                onNavigateTab={(tab) => {
                  setActiveTab(tab);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                showNotification={showNotification}
              />
            </div>
          )}
        </Suspense>
      </main>

      <footer className="bg-white border-t border-slate-100 py-5 text-center text-xs text-slate-400 mt-auto select-none">
        <p>© 2026 Eletroflow · Gestão Inteligente de Frota e Fluxo de Caixa.</p>
      </footer>

      {/* Universal Transaction Modal (accessible from global "+ Lançar" button) */}
      <UniversalTransactionModal
        isOpen={showUniversalTxModal}
        onClose={() => setShowUniversalTxModal(false)}
        vehicles={vehicles}
        rentals={rentals}
        onAddTransaction={handleAddTransaction}
        onAddFutureExpense={handleAddFutureExpense}
      />

      {/* Extracted Admin & Account Modals */}
      <DbDiagnosticsModal
        isOpen={showDbDiagnosticsModal}
        dbStatus={dbStatus}
        onRefresh={() => void checkDbStatus()}
        onClose={() => setShowDbDiagnosticsModal(false)}
      />

      <DailyBackupsModal
        isOpen={showDailyBackupsModal}
        backups={dailyBackups}
        todayKey={dailyBackupsTodayKey}
        loading={loadingDailyBackups}
        actionBusy={dailyBackupActionBusy}
        error={dailyBackupsError}
        onCreateNow={() => void handleCreateDailyBackupNow()}
        onDownload={(dk) => void handleDownloadDailyBackup(dk)}
        onRestore={(dk) => void handleRestoreDailyBackup(dk)}
        onClose={() => setShowDailyBackupsModal(false)}
      />

      <ChangePasswordModal
        isOpen={showChangePasswordModal}
        currentUser={currentUser}
        onSubmit={handleChangePasswordSubmit}
        onClose={() => setShowChangePasswordModal(false)}
      />

      <VersionConflictModal
        message={conflictState?.message || null}
        onReloadServer={() => {
          setConflictState(null);
          void forceReloadFromServer(true);
        }}
        onReapplyOverServer={() => void handleReapplyConflictPatch()}
        onDismiss={() => setConflictState(null)}
      />
    </div>
  );
}
