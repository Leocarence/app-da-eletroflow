export interface MileageHistoryEntry {
  id: string;
  mileage: number;
  date: string; // YYYY-MM-DD
  source?: string; // 'manual_update', 'contract_start', 'monthly_close', etc.
  notes?: string;
}

export interface Vehicle {
  id: string;
  brandModel: string;
  plate: string;
  weeklyRate: number;
  depositValue: number;
  status: 'available' | 'rented' | 'maintenance';
  isDeleted?: boolean;
  mileage?: number;
  mileageDate?: string;
  estimatedValue?: number;
  estimatedValueDate?: string;
  monthlyMileages?: { [month: string]: number };
  monthlyNotes?: { [month: string]: string };
  acquisitionDate?: string; // YYYY-MM-DD
  mileageHistory?: MileageHistoryEntry[];
}

export interface RentalDiscountEvent {
  id: string;
  type: 'applied' | 'updated' | 'suspended' | 'resumed' | 'removed';
  date: string; // YYYY-MM-DD (data do registro da ação)
  amount: number;
  effectiveFrom?: string; // YYYY-MM-DD (quando começa a valer)
  resumeDate?: string; // YYYY-MM-DD (retomada programada opcional)
  reason?: string;
  performedBy?: string;
}

export interface RentalDiscount {
  amount: number; // Valor do desconto semanal em R$ (ex: 50 ou 100)
  status: 'active' | 'suspended';
  appliedAt: string; // YYYY-MM-DD (data a partir da qual o desconto incide)
  suspendedAt?: string; // YYYY-MM-DD (data em que foi suspenso manualmente)
  resumeDate?: string; // YYYY-MM-DD (opcional: data programada para retomada automática)
  reason?: string;
  history?: RentalDiscountEvent[];
}

export interface Rental {
  id: string;
  vehicleId: string;
  tenantName: string;
  phone?: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  weeklyRate: number; // Valor semanal cheio (tarifa base contratual)
  depositValue: number;
  status: 'active' | 'completed';
  isDeleted?: boolean;
  semanaAdiantada?: boolean;
  paymentDayOfWeek?: number; // 0=Domingo, 1=Segunda, 2=Terça, 3=Quarta, 4=Quinta, 5=Sexta, 6=Sábado
  discount?: RentalDiscount;
}

export interface Transaction {
  id: string;
  date: string; // YYYY-MM-DD
  type: 'receita' | 'despesa' | 'caucao_recebido' | 'caucao_devolvido';
  value: number;
  vehicleId?: string; // Optional links to vehicle
  category: string;
  description: string; // facultativa (optional)
  status?: 'pending' | 'realized'; // to support manually created future transactions already paid/abatido
}

export interface FutureExpenseInstallment {
  id: string;
  installmentNumber: number;
  dueDate: string; // YYYY-MM-DD
  status: 'pending' | 'realized';
  realizedTransactionId?: string;
}

export interface FutureExpense {
  id: string;
  description: string;
  category: string;
  value: number; // value per installment
  installmentsCount: number;
  startDate: string;
  dueDay: number; // 1-31
  vehicleId?: string;
  installments: FutureExpenseInstallment[];
}

export interface CashFlowPoint {
  date: string;
  receitas: number;
  despesas: number;
  caucao: number;
  saldo: number;
  acumulado: number;
}

export interface AppUser {
  id: string;
  name: string;
  email: string;
  password?: string;
  role: 'admin' | 'user' | 'socio';
}

export interface AccessLog {
  id: string;
  userName: string;
  userEmail: string;
  userRole: string;
  timestamp: string; // ISO string standard BRL-timezone format
  deviceInfo: string; // Browser/useragent snippet
}

export interface InterestedLead {
  id: string;
  name: string;
  phone: string;
  email?: string;
  notes?: string;
  createdAt: string; // ISO or BRL string
  contactDate: string; // YYYY-MM-DD
  docApproved?: boolean;
  contactCount?: number;
}

