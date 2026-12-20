import { useEffect, useState } from 'react';
import type {
  Vehicle,
  Rental,
  Transaction,
  FutureExpense,
  AppUser,
  AccessLog,
  InterestedLead,
} from '../types';
import { deduplicateTransactions } from '../utils/transactions';
import { normalizeVehicleStatuses } from './financialCalculator';

export interface AppDataSnapshot {
  vehicles: Vehicle[];
  rentals: Rental[];
  transactions: Transaction[];
  futureExpenses: FutureExpense[];
  users: AppUser[];
  accessLogs: AccessLog[];
  interestedLeads: InterestedLead[];
}

export type DomainPatchKey = keyof AppDataSnapshot;

export interface ServerLoadResult {
  status: 'ok' | 'not_modified' | 'empty' | 'unavailable' | 'error';
  data?: AppDataSnapshot;
  etag?: string | null;
  version?: number | null;
  dataSource?: string | null;
}

export interface ServerWriteResult {
  ok: boolean;
  conflict?: boolean;
  unavailable?: boolean;
  version?: number;
  etag?: string;
  error?: string;
  code?: string;
}

export function normalizeServerPayload(raw: any): AppDataSnapshot {
  const sVehicles = Array.isArray(raw?.vehicles) ? raw.vehicles : [];
  const sRentals = Array.isArray(raw?.rentals) ? raw.rentals : [];
  const sTransactions = deduplicateTransactions(Array.isArray(raw?.transactions) ? raw.transactions : []);
  const sFuture = Array.isArray(raw?.futureExpenses) ? raw.futureExpenses : [];
  const sUsers = Array.isArray(raw?.users) ? raw.users : [];
  const sAccessLogs = Array.isArray(raw?.accessLogs) ? raw.accessLogs : [];
  const sLeads = Array.isArray(raw?.interestedLeads) ? raw.interestedLeads : [];

  return {
    vehicles: normalizeVehicleStatuses(sVehicles, sRentals),
    rentals: sRentals,
    transactions: sTransactions,
    futureExpenses: sFuture,
    users: sUsers,
    accessLogs: sAccessLogs,
    interestedLeads: sLeads,
  };
}

// Debounced, non-blocking localStorage mirror to prevent main-thread jank on mobile devices
let localMirrorTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSnapshot: Partial<AppDataSnapshot> | null = null;

export function scheduleLocalMirror(partial: Partial<AppDataSnapshot>, fullSnapshot?: AppDataSnapshot) {
  pendingSnapshot = { ...(pendingSnapshot || {}), ...partial };
  if (localMirrorTimer) {
    clearTimeout(localMirrorTimer);
  }
  localMirrorTimer = setTimeout(() => {
    const toWrite = pendingSnapshot;
    pendingSnapshot = null;
    localMirrorTimer = null;
    if (!toWrite) return;

    try {
      if (toWrite.vehicles !== undefined) {
        localStorage.setItem('loca_vehicles', JSON.stringify(toWrite.vehicles));
      }
      if (toWrite.rentals !== undefined) {
        localStorage.setItem('loca_rentals', JSON.stringify(toWrite.rentals));
      }
      if (toWrite.transactions !== undefined) {
        localStorage.setItem('loca_transactions', JSON.stringify(toWrite.transactions));
      }
      if (toWrite.futureExpenses !== undefined) {
        localStorage.setItem('loca_future_expenses', JSON.stringify(toWrite.futureExpenses));
      }
      if (toWrite.users !== undefined) {
        localStorage.setItem('loca_users', JSON.stringify(toWrite.users));
      }
      if (toWrite.accessLogs !== undefined) {
        localStorage.setItem('loca_access_logs', JSON.stringify(toWrite.accessLogs));
      }
      if (toWrite.interestedLeads !== undefined) {
        localStorage.setItem('loca_interested_leads', JSON.stringify(toWrite.interestedLeads));
      }
      if (fullSnapshot) {
        localStorage.setItem('loca_db_safety_backup', JSON.stringify(fullSnapshot));
      }
    } catch (err) {
      console.warn('[LocalMirror] Storage write skipped:', err);
    }
  }, 250);
}

export async function fetchServerData(options?: {
  ifNoneMatch?: string | null;
  noStore?: boolean;
}): Promise<ServerLoadResult> {
  try {
    const headers: Record<string, string> = {};
    if (options?.ifNoneMatch) {
      headers['If-None-Match'] = options.ifNoneMatch;
    }

    const response = await fetch('/api/load-data', {
      cache: options?.noStore ? 'no-store' : 'default',
      headers,
    });

    if (response.status === 304) {
      return { status: 'not_modified' };
    }

    const dataSource = response.headers.get('X-Data-Source');
    if (response.status === 503 || dataSource === 'db-unavailable') {
      return { status: 'unavailable', dataSource };
    }

    if (!response.ok) {
      return { status: 'error', dataSource };
    }

    const etag = response.headers.get('ETag');
    const versionHeader = response.headers.get('X-Data-Version');
    const version =
      versionHeader !== null && Number.isFinite(Number(versionHeader))
        ? Number(versionHeader)
        : null;

    const json = await response.json();
    if (json?.status === 'empty') {
      return { status: 'empty', etag, version, dataSource };
    }

    if (json && Array.isArray(json.vehicles) && json.vehicles.length > 0) {
      return {
        status: 'ok',
        data: normalizeServerPayload(json),
        etag,
        version,
        dataSource,
      };
    }

    return { status: 'empty', etag, version, dataSource };
  } catch (err) {
    console.warn('[SyncEngine] Network fetch error:', err);
    return { status: 'unavailable' };
  }
}

export async function saveFullSnapshotToServer(
  snapshot: AppDataSnapshot,
  options: {
    baseVersion: number | null;
    actorEmail?: string;
    forceReplace?: boolean;
    reason?: string;
  }
): Promise<ServerWriteResult> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (options.baseVersion !== null) {
      headers['x-base-version'] = String(options.baseVersion);
    }
    if (options.actorEmail) {
      headers['x-user-email'] = options.actorEmail;
    }

    const response = await fetch('/api/save-data', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...snapshot,
        vehicles: normalizeVehicleStatuses(snapshot.vehicles, snapshot.rentals),
        _meta: {
          baseVersion: options.baseVersion,
          forceReplace: options.forceReplace === true,
          reason: options.reason || 'app-mutation',
        },
      }),
    });

    if (response.status === 409) {
      const conflictData = await response.json().catch(() => ({}));
      return {
        ok: false,
        conflict: true,
        code: conflictData?.code,
        error:
          conflictData?.error ||
          'Dados mais recentes foram detectados no servidor. Sincronize antes de gravar.',
      };
    }

    if (response.status === 503) {
      return {
        ok: false,
        unavailable: true,
        error: 'MongoDB indisponível no momento. Alteração não gravada para proteger seus dados.',
      };
    }

    const resJson = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        ok: false,
        error: resJson?.error || 'Não foi possível salvar no servidor.',
      };
    }

    const etag = response.headers.get('ETag') || resJson?.etag || undefined;
    const versionHeader = response.headers.get('X-Data-Version');
    const version =
      versionHeader !== null && Number.isFinite(Number(versionHeader))
        ? Number(versionHeader)
        : typeof resJson?.version === 'number'
        ? resJson.version
        : undefined;

    return { ok: true, version, etag };
  } catch (err) {
    console.warn('[SyncEngine] saveFullSnapshotToServer error:', err);
    return {
      ok: false,
      unavailable: true,
      error: 'Falha de rede ao salvar no servidor. Verifique sua conexão.',
    };
  }
}

/**
 * Partial domain patch mutation (/api/patch-data): transmits only the changed slices
 * instead of serializing the entire database JSON on every small click.
 */
export async function patchDomainsOnServer(
  patch: Partial<AppDataSnapshot>,
  options: {
    baseVersion: number | null;
    actorEmail?: string;
    reason?: string;
  }
): Promise<ServerWriteResult> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (options.baseVersion !== null) {
      headers['x-base-version'] = String(options.baseVersion);
    }
    if (options.actorEmail) {
      headers['x-user-email'] = options.actorEmail;
    }

    const response = await fetch('/api/patch-data', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        patch,
        _meta: {
          baseVersion: options.baseVersion,
          reason: options.reason || 'domain-patch',
        },
      }),
    });

    if (response.status === 409) {
      const conflictData = await response.json().catch(() => ({}));
      return {
        ok: false,
        conflict: true,
        code: conflictData?.code,
        error:
          conflictData?.error ||
          'Outro dispositivo atualizou os dados recentemente.',
      };
    }

    if (response.status === 503) {
      return {
        ok: false,
        unavailable: true,
        error: 'MongoDB indisponível no momento. Alteração pausada para proteger seus dados.',
      };
    }

    const resJson = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        ok: false,
        error: resJson?.error || 'Falha ao gravar atualização parcial no servidor.',
      };
    }

    const etag = response.headers.get('ETag') || resJson?.etag || undefined;
    const versionHeader = response.headers.get('X-Data-Version');
    const version =
      versionHeader !== null && Number.isFinite(Number(versionHeader))
        ? Number(versionHeader)
        : typeof resJson?.version === 'number'
        ? resJson.version
        : undefined;

    return { ok: true, version, etag };
  } catch (err) {
    console.warn('[SyncEngine] patchDomainsOnServer error:', err);
    return {
      ok: false,
      unavailable: true,
      error: 'Falha de rede ao sincronizar atualização.',
    };
  }
}

export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  return isOnline;
}
