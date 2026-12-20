import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { 
  Vehicle, 
  Rental, 
  Transaction, 
  FutureExpense, 
  InterestedLead, 
  AppUser 
} from '../types';
import { getBrasiliaDateStr, getBrasiliaUiDateStr } from '../utils/dateUtils';
import { isFinancingTransaction, isMaintenanceTransaction } from '../utils/transactions';
import { 
  Sparkles, 
  Send, 
  RotateCcw, 
  Bot, 
  User, 
  CheckCircle2, 
  ArrowRight, 
  CarFront, 
  Coins, 
  FileSpreadsheet, 
  TrendingUp, 
  AlertCircle, 
  Calendar, 
  ExternalLink,
  Shield,
  Layers,
  Zap,
  Info,
  Maximize2,
  Minimize2,
  Wrench,
  Paperclip,
  Image as ImageIcon,
  FileText,
  X,
  Eye,
  Trash2,
  Gauge,
  UploadCloud,
  Mic,
  Square,
  Download,
  Volume2,
  FileDown,
  Copy,
  Check,
  Globe,
  AudioLines,
  Brain,
  MoveHorizontal,
  StopCircle
} from 'lucide-react';
import {
  SkywalkerLiveOverlay,
  LiveTurnPayload,
  unlockSkywalkerLiveAudio,
} from './SkywalkerLiveOverlay';
import { PwaInstallBanner } from './PwaInstallBanner';

export interface GestorIATabProps {
  vehicles: Vehicle[];
  rentals: Rental[];
  transactions: Transaction[];
  futureExpenses: FutureExpense[];
  interestedLeads: InterestedLead[];
  users: AppUser[];
  currentUser: AppUser | null;
  financials: {
    currentCash: number;
    totalRevenues: number;
    totalExpenses: number;
    activeCaucaoInHand: number;
    financingExpenses?: number;
    maintenanceExpenses?: number;
    otherExpenses?: number;
  };
  onAddTransaction: (t: Omit<Transaction, 'id'>) => void;
  onDeleteTransaction?: (id: string) => void;
  onUpdateVehicleStatus: (id: string, status: 'available' | 'rented' | 'maintenance') => void;
  onAddVehicle: (v: Omit<Vehicle, 'id'>) => void;
  onUpdateVehicle?: (id: string, updatedFields: Partial<Vehicle>) => void;
  onAddFutureExpense: (fe: Omit<FutureExpense, 'id'>) => void;
  onStartRental: (r: Omit<Rental, 'id'>) => void;
  onTerminateRental: (rentalId: string, endDate: string) => void;
  onAddInterestedLead: (lead: Omit<InterestedLead, 'id' | 'createdAt'>) => void;
  onNavigateTab: (tab: 'dashboard' | 'financials' | 'transactions' | 'vehicles' | 'rentals' | 'users') => void;
  showNotification: (msg: string, type: 'success' | 'info' | 'error') => void;
}

export interface AttachedFileItem {
  id: string;
  name: string;
  type: string;
  size: number;
  dataUrl: string;
  base64: string;
  isImage: boolean;
  isAudio?: boolean;
}

export interface GeneratedReportPayload {
  title: string;
  filename: string;
  format: 'pdf' | 'csv' | 'txt' | 'json';
  summary: string;
  fullMarkdownText?: string;
  headers?: string[];
  rows?: string[][];
}

interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  timestamp: string;
  attachments?: Array<{
    name: string;
    type: string;
    dataUrl: string;
    isImage: boolean;
    isAudio?: boolean;
    size: number;
  }>;
  generatedReports?: GeneratedReportPayload[];
  actionsExecuted?: Array<{
    type: string;
    description: string;
    targetTab?: 'dashboard' | 'financials' | 'transactions' | 'vehicles' | 'rentals' | 'users';
  }>;
  sources?: Array<{
    title: string;
    url: string;
  }>;
  origin?: 'text' | 'live';
  isStreaming?: boolean;
}

const INITIAL_MESSAGE: ChatMessage = {
  id: 'msg_welcome',
  role: 'model',
  text: 'Skywalker ao seu comando! Pronto para trabalhar!',
  timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
};

const MAX_PERSISTED_CHAT_MESSAGES = 60;

function persistChatMessages(msgs: ChatMessage[]) {
  try {
    const compact = msgs
      .filter((m) => !m.isStreaming)
      .slice(-MAX_PERSISTED_CHAT_MESSAGES)
      .map((m) => {
        if (!m.attachments || m.attachments.length === 0) return m;
        // Strip large base64 dataUrls from localStorage to keep serialization instant and prevent browser bloat
        return {
          ...m,
          attachments: m.attachments.map((att) => ({
            ...att,
            dataUrl: att.dataUrl && att.dataUrl.length > 8192 ? '' : att.dataUrl,
          })),
        };
      });
    localStorage.setItem('loca_skywalker_chat', JSON.stringify(compact));
  } catch (_) {}
}

const PLATE_REGEX = /\b([a-zA-Z]{3}\s*[-–—]?\s*[0-9][a-zA-Z0-9][0-9]{2}|[a-zA-Z]{3}\s*[-–—]?\s*[0-9]{4})\b/g;
const EXPENSE_CONTEXT_REGEX = /(despesa|despesas|gasto|gastos|oficina|manutenç|parcela|parcelas|financiamento|financiamentos|saída|saida|saídas|saidas|prejuízo|prejuizo|déficit|deficit|dívida|divida|custo|custos|débito|debito|pneu|pneus|seguro|ipva|revis|reparo|reparos|conserto|consertos|pendente|pagar|pago|pagamento)/i;
const REVENUE_CONTEXT_REGEX = /(receita|receitas|entrada|entradas|aluguel|aluguéis|alugueis|locaç|lucro|lucros|superávit|superavit|faturamento|ganho|ganhos|saldo\s+positivo|receber|recebido)/i;
const MONEY_REGEX = /([+\-−]?\s*R\$\s*[+\-−]?\s*[\d.,]+|\(\s*R\$\s*[\d.,]+\s*\)|(?<=^|[\s(])[+\-−]\s*[\d.,]+(?:\s*reais)?(?=$|[\s),.;:!])|(?<=^|[\s(])[\d.,]+\s*reais(?=$|[\s),.;:!]))/gi;
const MARKDOWN_SEPARATOR_ROW_REGEX = /^\|?[\s:]*-{2,}[\s:]*(?:\|[\s:]*-{2,}[\s:]*)+\|?$/;

function isMarkdownTableLine(trimmed: string): boolean {
  if (!trimmed || !trimmed.includes('|')) return false;
  if (trimmed.startsWith('|') && trimmed.endsWith('|')) return true;
  const pipeCount = (trimmed.match(/\|/g) || []).length;
  return pipeCount >= 2;
}

function isMarkdownSeparatorRow(trimmed: string): boolean {
  return MARKDOWN_SEPARATOR_ROW_REGEX.test(trimmed.trim());
}

function splitMarkdownTableRow(rowLine: string): string[] {
  return rowLine
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function escapeHtmlBasic(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Financial numbers & markdown formatting: Green for positive/revenues, Red for negative/expenses
// CRITICAL: Vehicle plates (ex: TYU-0E16, ABC-1234) are strictly protected so they are NEVER colored red as negative numbers!
function highlightFormatting(str: string, contextHint: string = ''): string {
  if (!str) return '';

  const plateTokens: Record<string, string> = {};
  let plateCounter = 0;

  let preprocessed = escapeHtmlBasic(str).replace(PLATE_REGEX, (match) => {
    const cleanUpper = match.toUpperCase().replace(/\s+/g, '');
    let normalizedPlate = cleanUpper;
    if (!cleanUpper.includes('-') && cleanUpper.length === 7) {
      normalizedPlate = `${cleanUpper.substring(0, 3)}-${cleanUpper.substring(3)}`;
    }
    const token = `___VEHICLE_PLATE_TOKEN_${plateCounter++}___`;
    plateTokens[token] = `<span class="inline-flex items-center gap-1 font-mono font-bold tracking-wider text-cyan-300 bg-slate-900/90 px-1.5 py-0.5 rounded border border-cyan-500/40 shadow-xs uppercase not-italic text-[11px] whitespace-nowrap"><span class="w-1.5 h-1.5 rounded-full bg-cyan-400 inline-block"></span>${normalizedPlate}</span>`;
    return token;
  });

  let formatted = preprocessed.replace(/\*\*(.*?)\*\*/g, '<strong class="font-bold text-white">$1</strong>');

  const combinedContext = (str + ' ' + contextHint).toLowerCase();
  const isContextExpense = EXPENSE_CONTEXT_REGEX.test(combinedContext);
  const isContextRevenue = REVENUE_CONTEXT_REGEX.test(combinedContext);

  formatted = formatted.replace(MONEY_REGEX, (match) => {
    const isExplicitNegative = match.includes('-') || match.includes('−') || (match.startsWith('(') && match.endsWith(')'));
    const isExplicitPositive = match.includes('+');

    if (isExplicitNegative || (!isExplicitPositive && isContextExpense && !isContextRevenue)) {
      return `<span class="inline-flex items-center font-mono font-bold text-rose-400 bg-rose-950/60 px-1.5 py-0.5 rounded border border-rose-500/40 whitespace-nowrap shadow-xs">${match}</span>`;
    } else {
      return `<span class="inline-flex items-center font-mono font-bold text-emerald-400 bg-emerald-950/60 px-1.5 py-0.5 rounded border border-emerald-500/40 whitespace-nowrap shadow-xs">${match}</span>`;
    }
  });

  for (const token of Object.keys(plateTokens)) {
    formatted = formatted.split(token).join(plateTokens[token]);
  }

  return formatted;
}

function renderFormattedText(rawText: string) {
  if (!rawText) return null;

  const lines = rawText.split('\n');
  interface ContentBlock {
    type: 'table' | 'text';
    lines: string[];
  }
  const blocks: ContentBlock[] = [];
  let currentTable: string[] = [];
  let currentText: string[] = [];

  const flushText = () => {
    if (currentText.length > 0) {
      blocks.push({ type: 'text', lines: [...currentText] });
      currentText = [];
    }
  };

  const flushTable = () => {
    if (currentTable.length > 0) {
      if (currentTable.length >= 2) {
        blocks.push({ type: 'table', lines: [...currentTable] });
      } else {
        currentText.push(...currentTable);
      }
      currentTable = [];
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (isMarkdownTableLine(trimmed)) {
      flushText();
      currentTable.push(trimmed);
    } else {
      flushTable();
      currentText.push(line);
    }
  }
  flushText();
  flushTable();

  return (
    <div className="space-y-3 text-xs sm:text-[13px] leading-relaxed w-full min-w-0 break-words">
      {blocks.map((block, bIdx) => {
        if (block.type === 'table') {
          const tableRows = block.lines;
          const headerCells = splitMarkdownTableRow(tableRows[0]).map((c) => c.replace(/\*\*/g, ''));
          const dataRows = tableRows.slice(1).filter((r) => !isMarkdownSeparatorRow(r));

          return (
            <div key={bIdx} className="w-full max-w-full overflow-x-auto my-2.5 rounded-xl border border-slate-700/80 bg-slate-950/70 shadow-md">
              <table className="w-full table-auto text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-800/95 border-b border-slate-700 text-cyan-300 font-mono font-bold">
                    {headerCells.map((hCell, hIdx) => (
                      <th key={hIdx} className="px-2.5 py-2 text-[10px] sm:text-[11px] uppercase tracking-wider break-words whitespace-normal align-top">
                        {hCell}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {dataRows.map((rowLine, rIdx) => {
                    const cells = splitMarkdownTableRow(rowLine);
                    return (
                      <tr
                        key={rIdx}
                        className="hover:bg-slate-800/50 border-b border-slate-800/70 text-slate-200 transition-colors last:border-b-0"
                      >
                        {cells.map((cell, cIdx) => {
                          const columnHeader = headerCells[cIdx] || '';
                          const combinedContext = `${columnHeader} ${rowLine}`;
                          return (
                            <td key={cIdx} className="px-2.5 py-2 text-[11px] sm:text-xs font-mono break-words whitespace-normal align-top">
                              <span dangerouslySetInnerHTML={{ __html: highlightFormatting(cell, combinedContext) }} />
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          );
        }

        return (
          <div key={bIdx} className="space-y-1.5 min-w-0 break-words">
            {block.lines.map((p, pIdx) => {
              const trimmedLine = p.trim();
              if (!trimmedLine) return <div key={pIdx} className="h-1" />;

              const headingMatch = trimmedLine.match(/^(#{1,4})\s+(.+)$/);
              if (headingMatch) {
                return (
                  <h4
                    key={pIdx}
                    className="font-bold text-cyan-200 text-xs sm:text-sm pt-1 break-words"
                    dangerouslySetInnerHTML={{ __html: highlightFormatting(headingMatch[2]) }}
                  />
                );
              }

              if (trimmedLine.startsWith('- ') || trimmedLine.startsWith('* ')) {
                const content = trimmedLine.substring(2);
                return (
                  <div key={pIdx} className="flex items-start gap-2 pl-1 min-w-0">
                    <span className="text-cyan-400 font-bold shrink-0 mt-0.5">•</span>
                    <span className="min-w-0 break-words" dangerouslySetInnerHTML={{ __html: highlightFormatting(content) }} />
                  </div>
                );
              }

              return (
                <p key={pIdx} className="min-w-0 break-words" dangerouslySetInnerHTML={{ __html: highlightFormatting(p) }} />
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

interface ChatMessageItemProps {
  msg: ChatMessage;
  isCopied: boolean;
  onCopy: (msg: ChatMessage) => void;
  onPreviewImage: (url: string) => void;
  onDownloadReport: (rep: GeneratedReportPayload, fmt: 'pdf' | 'csv' | 'txt' | 'json') => void;
  onNavigateTab: (tab: 'dashboard' | 'financials' | 'transactions' | 'vehicles' | 'rentals' | 'users') => void;
}

const ChatMessageItem = React.memo<ChatMessageItemProps>(
  ({ msg, isCopied, onCopy, onPreviewImage, onDownloadReport, onNavigateTab }) => {
    const isUser = msg.role === 'user';
    const formattedContent = useMemo(() => {
      if (isUser || !msg.text) return null;
      return renderFormattedText(msg.text);
    }, [isUser, msg.text]);

    return (
      <div
        className={`flex items-start gap-2.5 sm:gap-3 w-full min-w-0 ${isUser ? 'justify-end' : 'justify-start'}`}
      >
        {!isUser && (
          <div className="h-8 w-8 rounded-lg bg-gradient-to-tr from-cyan-600 to-brand-500 flex items-center justify-center text-white shrink-0 shadow-md border border-cyan-400/30 mt-0.5">
            <Bot className="h-4 w-4" />
          </div>
        )}

        <div className={`min-w-0 max-w-[92%] sm:max-w-[88%] flex flex-col ${isUser ? 'items-end' : 'items-start'}`}>
          <div
            className={`w-full min-w-0 overflow-hidden break-words rounded-2xl px-4 py-3 shadow-md ${
              isUser
                ? 'bg-gradient-to-br from-cyan-600 to-brand-600 text-white rounded-tr-xs border border-cyan-400/30'
                : 'bg-slate-800/90 text-slate-100 rounded-tl-xs border border-slate-700/80 shadow-inner'
            }`}
          >
            {msg.attachments && msg.attachments.length > 0 && (
              <div className="mb-2.5 flex flex-wrap gap-2">
                {msg.attachments.map((att, attIdx) =>
                  att.isImage && att.dataUrl ? (
                    <div
                      key={attIdx}
                      onClick={() => onPreviewImage(att.dataUrl)}
                      className="group relative rounded-lg overflow-hidden border border-white/20 bg-black/50 cursor-pointer hover:border-cyan-400 transition-all shadow-md"
                    >
                      <img
                        src={att.dataUrl}
                        alt={att.name}
                        className="h-24 w-auto max-w-[180px] object-cover group-hover:scale-105 transition-transform"
                      />
                      <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white">
                        <Eye className="h-5 w-5 drop-shadow" />
                      </div>
                      <div className="absolute bottom-0 inset-x-0 bg-black/80 px-1.5 py-0.5 text-[9px] text-slate-200 truncate font-mono">
                        {att.name}
                      </div>
                    </div>
                  ) : (att.isAudio || att.type.startsWith('audio/')) && att.dataUrl ? (
                    <div
                      key={attIdx}
                      className="flex flex-col gap-1.5 px-3 py-2 rounded-xl bg-slate-950/70 border border-white/20 text-white text-xs shadow-sm max-w-full"
                    >
                      <div className="flex items-center justify-between gap-2 text-[10px] text-cyan-200 font-mono">
                        <span className="flex items-center gap-1 font-bold truncate">
                          <Volume2 className="h-3.5 w-3.5 text-cyan-300 shrink-0" />
                          {att.name}
                        </span>
                        <span className="text-slate-300 shrink-0">{(att.size / 1024).toFixed(0)} KB</span>
                      </div>
                      <audio controls src={att.dataUrl} className="h-8 w-full max-w-[240px]" />
                    </div>
                  ) : (
                    <div
                      key={attIdx}
                      className="flex items-center gap-2 px-3 py-2 rounded-lg bg-black/40 border border-white/20 text-white text-xs shadow-sm"
                    >
                      <FileText className="h-4 w-4 text-cyan-300 shrink-0" />
                      <div className="truncate max-w-[150px] sm:max-w-[200px]">
                        <p className="font-medium truncate text-[11px]">{att.name}</p>
                        <p className="text-[9px] text-slate-400 font-mono">{(att.size / 1024).toFixed(0)} KB</p>
                      </div>
                    </div>
                  )
                )}
              </div>
            )}

            {isUser ? (
              <p className="text-xs sm:text-[13px] leading-relaxed whitespace-pre-wrap break-words">{msg.text}</p>
            ) : msg.isStreaming && !msg.text ? (
              <div className="flex items-center gap-1.5 py-1.5 px-1" aria-label="Carregando resposta">
                <span className="h-2 w-2 rounded-full bg-cyan-400 animate-bounce" style={{ animationDelay: '0ms' }} />
                <span className="h-2 w-2 rounded-full bg-cyan-400 animate-bounce" style={{ animationDelay: '150ms' }} />
                <span className="h-2 w-2 rounded-full bg-cyan-400 animate-bounce" style={{ animationDelay: '300ms' }} />
              </div>
            ) : (
              formattedContent
            )}

            {msg.generatedReports && msg.generatedReports.length > 0 && (
              <div className="mt-3 pt-2.5 border-t border-slate-700/80 space-y-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-1 font-mono">
                  <FileDown className="h-3.5 w-3.5 text-cyan-400" />
                  Relatório Emitido para Download:
                </span>
                {msg.generatedReports.map((rep, rIdx) => (
                  <div
                    key={rIdx}
                    className="p-2.5 rounded-xl bg-slate-900/95 border border-cyan-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-md"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-white truncate">{rep.title}</p>
                      <p className="text-[10px] text-slate-400 font-mono">
                        Formato fiel à resposta • Baixar novamente:
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onDownloadReport({ ...rep, fullMarkdownText: rep.fullMarkdownText || msg.text }, 'pdf')}
                        className="px-2.5 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-[10px] font-bold font-mono flex items-center gap-1 transition-all cursor-pointer shadow-xs"
                      >
                        <Download className="h-3 w-3" />
                        PDF
                      </button>
                      <button
                        type="button"
                        onClick={() => onDownloadReport({ ...rep, fullMarkdownText: rep.fullMarkdownText || msg.text }, 'csv')}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600/90 hover:bg-emerald-500 text-white text-[10px] font-bold font-mono flex items-center gap-1 transition-all cursor-pointer shadow-xs"
                      >
                        <Download className="h-3 w-3" />
                        CSV
                      </button>
                      <button
                        type="button"
                        onClick={() => onDownloadReport({ ...rep, fullMarkdownText: rep.fullMarkdownText || msg.text }, 'txt')}
                        className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-600 text-[10px] font-bold font-mono flex items-center gap-1 transition-all cursor-pointer"
                      >
                        TXT
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {msg.actionsExecuted && msg.actionsExecuted.length > 0 && (
              <div className="mt-3 pt-2.5 border-t border-slate-700/80 space-y-1.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1 font-mono">
                  <CheckCircle2 className="h-3 w-3" />
                  Ação Executada no Sistema:
                </span>
                {msg.actionsExecuted.map((act, aIdx) => (
                  <div
                    key={aIdx}
                    className="flex items-center justify-between gap-2 p-2 rounded-lg bg-slate-900/90 border border-emerald-500/30 text-xs text-slate-200"
                  >
                    <div className="flex items-center gap-1.5 truncate">
                      <span className="font-bold text-white text-[11px]">{act.type}:</span>
                      <span className="truncate text-slate-300 text-[11px]">{act.description}</span>
                    </div>
                    {act.targetTab && (
                      <button
                        onClick={() => onNavigateTab(act.targetTab!)}
                        className="text-[10px] font-bold text-cyan-400 hover:text-cyan-300 flex items-center gap-0.5 shrink-0 hover:underline cursor-pointer"
                      >
                        Ver na aba
                        <ArrowRight className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            {msg.sources && msg.sources.length > 0 && (
              <div className="mt-3 pt-2.5 border-t border-slate-700/80 space-y-1.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-sky-400 flex items-center gap-1 font-mono">
                  <Globe className="h-3 w-3" />
                  Fontes consultadas na internet:
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {msg.sources.map((src, sIdx) => (
                    <a
                      key={sIdx}
                      href={src.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-900/90 hover:bg-sky-950/80 border border-sky-500/30 hover:border-sky-400/60 text-[11px] text-sky-300 hover:text-sky-200 transition-colors max-w-[260px]"
                    >
                      <span className="truncate">{src.title}</span>
                      <ExternalLink className="h-3 w-3 shrink-0" />
                    </a>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 mt-1 px-1">
            <span className="text-[9.5px] text-slate-500 font-mono">{msg.timestamp}</span>
            {msg.origin === 'live' && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-950/60 border border-emerald-500/30 text-[9.5px] font-mono text-emerald-300">
                <AudioLines className="h-2.5 w-2.5" />
                Ao Vivo
              </span>
            )}
            {!isUser && !msg.isStreaming && (
              <button
                type="button"
                onClick={() => onCopy(msg)}
                title="Copiar resposta"
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono transition-all cursor-pointer ${
                  isCopied
                    ? 'text-emerald-400 bg-emerald-950/60 border border-emerald-500/40'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800 border border-transparent hover:border-slate-700'
                }`}
              >
                {isCopied ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" />
                    <span>Copiado</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    <span>Copiar</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {isUser && (
          <div className="h-8 w-8 rounded-lg bg-slate-800 flex items-center justify-center text-cyan-400 shrink-0 border border-slate-700 mt-0.5 shadow-sm">
            <User className="h-4 w-4" />
          </div>
        )}
      </div>
    );
  }
);

const QUICK_PROMPTS = [
  { label: '💰 Saldo & Rentabilidade', prompt: 'Qual o saldo atual em caixa, receitas acumuladas e a rentabilidade líquida geral e do mês?' },
  { label: '🌐 Estudo de Aquisição (App + Web)', prompt: 'Considere todo o nosso fluxo financeiro, rentabilidade e histórico de aquisições; após, pesquise na internet qual o melhor modelo de veículo poderíamos adquirir hoje conforme o perfil da nossa empresa.' },
  { label: '📄 Emitir Relatório PDF', prompt: 'Emita um relatório executivo completo em PDF com o resumo financeiro, veículos e contratos ativos para download.' },
  { label: '🚗 Veículos Livres & Oficina', prompt: 'Quais veículos estão disponíveis para locação e quais estão na oficina?' },
  { label: '📅 Despesas Próximos 30 dias', prompt: 'Quais são as despesas futuras previstas para os próximos 30 dias?' },
  { label: '👥 Contratos Ativos', prompt: 'Quantos contratos estão ativos atualmente e qual o valor semanal de cada um?' }
];

export const GestorIATab: React.FC<GestorIATabProps> = ({
  vehicles,
  rentals,
  transactions,
  futureExpenses,
  interestedLeads,
  users,
  currentUser,
  financials,
  onAddTransaction,
  onDeleteTransaction,
  onUpdateVehicleStatus,
  onAddVehicle,
  onUpdateVehicle,
  onAddFutureExpense,
  onStartRental,
  onTerminateRental,
  onAddInterestedLead,
  onNavigateTab,
  showNotification
}) => {
  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    try {
      const stored = localStorage.getItem('loca_skywalker_chat');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (e) {}
    return [INITIAL_MESSAGE];
  });

  const [inputMessage, setInputMessage] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [responseMode, setResponseMode] = useState<'fast' | 'deep'>(() => {
    try {
      const saved = localStorage.getItem('loca_skywalker_mode');
      if (saved === 'fast' || saved === 'deep') return saved;
    } catch {}
    return 'fast';
  });
  const [webSearchEnabled, setWebSearchEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('loca_skywalker_web');
      if (saved === '0') return false;
    } catch {}
    return true;
  });
  const [isLiveOpen, setIsLiveOpen] = useState(false);
  const handleOpenLiveVoice = () => {
    // Synchronously unlock iOS Safari AudioContext inside the user tap gesture
    unlockSkywalkerLiveAudio();
    setIsLiveOpen(true);
  };
  const abortControllerRef = useRef<AbortController | null>(null);

  const [attachments, setAttachments] = useState<AttachedFileItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [selectedPreviewImage, setSelectedPreviewImage] = useState<string | null>(null);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem('loca_skywalker_mode', responseMode);
    } catch {}
  }, [responseMode]);

  useEffect(() => {
    try {
      localStorage.setItem('loca_skywalker_web', webSearchEnabled ? '1' : '0');
    } catch {}
  }, [webSearchEnabled]);

  const handleCopyMessage = useCallback(async (msg: ChatMessage) => {
    try {
      const cleanText = msg.text.replace(/\*\*(.*?)\*\*/g, '$1');
      await navigator.clipboard.writeText(cleanText);
      setCopiedMessageId(msg.id);
      showNotification('Resposta copiada para a área de transferência!', 'success');
      setTimeout(() => {
        setCopiedMessageId(prev => (prev === msg.id ? null : prev));
      }, 2000);
    } catch (_) {
      showNotification('Não foi possível copiar automaticamente.', 'error');
    }
  }, [showNotification]);

  // Audio recording states
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<number | null>(null);
  const autoSendAudioRef = useRef<boolean>(false);

  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const prevMessageCountRef = useRef<number>(messages.length);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Cleanup recording timer on unmount
  useEffect(() => {
    return () => {
      if (recordingTimerRef.current) window.clearInterval(recordingTimerRef.current);
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
    };
  }, []);

  // Start Microphone Audio Recording
  const startAudioRecording = async () => {
    if (isLoading || isRecording) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : MediaRecorder.isTypeSupported('audio/mp4')
        ? 'audio/mp4'
        : '';

      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      audioChunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        if (recordingTimerRef.current) {
          window.clearInterval(recordingTimerRef.current);
          recordingTimerRef.current = null;
        }
        setIsRecording(false);
        setRecordingSeconds(0);

        if (audioChunksRef.current.length === 0) return;

        const actualMime = (recorder.mimeType || 'audio/webm').split(';')[0];
        const ext = actualMime.includes('mp4') ? 'm4a' : actualMime.includes('ogg') ? 'ogg' : 'webm';
        const audioBlob = new Blob(audioChunksRef.current, { type: actualMime });
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = reader.result as string;
          const cleanBase64 = dataUrl.includes('base64,') ? dataUrl.split('base64,')[1] : dataUrl;
          const newAudioItem: AttachedFileItem = {
            id: 'att_aud_' + Date.now(),
            name: `comando_voz_${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).replace(/:/g, '-')}.${ext}`,
            type: actualMime,
            size: audioBlob.size,
            dataUrl,
            base64: cleanBase64,
            isImage: false,
            isAudio: true
          };

          if (autoSendAudioRef.current) {
            autoSendAudioRef.current = false;
            sendDirectAudioMessage(newAudioItem);
          } else {
            setAttachments(prev => [...prev, newAudioItem]);
            showNotification('Áudio gravado e anexado! Pressione Enviar ou adicione instruções.', 'success');
          }
        };
        reader.readAsDataURL(audioBlob);
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
      setRecordingSeconds(0);
      recordingTimerRef.current = window.setInterval(() => {
        setRecordingSeconds(s => s + 1);
      }, 1000);
    } catch (err) {
      console.error('Microphone error:', err);
      showNotification('Não foi possível acessar o microfone. Verifique as permissões do navegador.', 'error');
    }
  };

  const stopAudioRecording = (sendImmediately: boolean = false) => {
    autoSendAudioRef.current = sendImmediately;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  const cancelAudioRecording = () => {
    autoSendAudioRef.current = false;
    audioChunksRef.current = [];
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.onstop = () => {
        mediaRecorderRef.current?.stream.getTracks().forEach(t => t.stop());
      };
      mediaRecorderRef.current.stop();
    }
    if (recordingTimerRef.current) {
      window.clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    setIsRecording(false);
    setRecordingSeconds(0);
    showNotification('Gravação de áudio cancelada.', 'info');
  };

  // File attachments handlers
  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      processFiles(Array.from(e.target.files));
      e.target.value = '';
    }
  };

  const processFiles = (filesList: File[]) => {
    const validFiles = filesList.filter(f => f.size <= 25 * 1024 * 1024);
    if (validFiles.length < filesList.length) {
      showNotification('Alguns arquivos excederam o limite máximo de 25MB e foram desconsiderados.', 'info');
    }

    validFiles.forEach(file => {
      const reader = new FileReader();
      const isImg = file.type.startsWith('image/');
      const isAud = file.type.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|webm)$/i.test(file.name);
      reader.onload = () => {
        const result = reader.result as string;
        const cleanBase64 = result.includes('base64,') ? result.split('base64,')[1] : result;
        setAttachments(prev => [
          ...prev,
          {
            id: 'att_' + Math.random().toString(36).substr(2, 9),
            name: file.name,
            type: file.type || (file.name.endsWith('.csv') ? 'text/csv' : isAud ? 'audio/webm' : 'application/octet-stream'),
            size: file.size,
            dataUrl: result,
            base64: cleanBase64,
            isImage: isImg,
            isAudio: isAud
          }
        ]);
        showNotification(`Arquivo "${file.name}" anexado para análise do Skywalker.`, 'info');
      };
      reader.readAsDataURL(file);
    });
  };

  const removeAttachment = (id: string) => {
    setAttachments(prev => prev.filter(a => a.id !== id));
  };

  // Helper to parse markdown text into sequential text and table blocks (identical to chat rendering)
  const parseMarkdownIntoBlocks = (rawText: string) => {
    const lines = (rawText || '').split('\n');
    const blocks: Array<{
      type: 'table' | 'text';
      lines: string[];
      headers?: string[];
      rows?: string[][];
    }> = [];
    let currentTable: string[] = [];
    let currentText: string[] = [];

    const parsePipeRow = (line: string) =>
      line
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map(c => c.trim().replace(/\*\*/g, ''));

    const flushText = () => {
      if (currentText.length > 0) {
        blocks.push({ type: 'text', lines: [...currentText] });
        currentText = [];
      }
    };

    const flushTable = () => {
      if (currentTable.length > 0) {
        if (currentTable.length >= 2) {
          const headers = parsePipeRow(currentTable[0]);
          const dataLines = currentTable.slice(1).filter((l) => !isMarkdownSeparatorRow(l));
          const rows = dataLines.map(parsePipeRow);
          blocks.push({ type: 'table', lines: [...currentTable], headers, rows });
        } else {
          currentText.push(...currentTable);
        }
        currentTable = [];
      }
    };

    for (const line of lines) {
      const trimmed = line.trim();
      if (isMarkdownTableLine(trimmed)) {
        flushText();
        currentTable.push(trimmed);
      } else {
        flushTable();
        currentText.push(line);
      }
    }
    flushText();
    flushTable();
    return blocks;
  };

  // Universal Report & File Downloader (PDF, CSV, TXT, JSON) matching the exact chat structure
  const triggerReportDownload = (report: GeneratedReportPayload, targetFormat?: 'pdf' | 'csv' | 'txt' | 'json') => {
    const fmt = (targetFormat || report.format || 'pdf').toLowerCase() as 'pdf' | 'csv' | 'txt' | 'json';
    const baseName = (report.filename || report.title || 'relatorio_eletroflow')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'relatorio_eletroflow';

    const sourceMarkdown = report.fullMarkdownText || report.summary || '';
    const parsedBlocks = parseMarkdownIntoBlocks(sourceMarkdown);
    const hasMarkdownTables = parsedBlocks.some(b => b.type === 'table' && b.headers && b.headers.length > 0);
    const explicitHeaders = report.headers && report.headers.length > 0 ? report.headers : [];
    const explicitRows = report.rows && report.rows.length > 0 ? report.rows : [];

    // Determine widest column count to choose portrait vs landscape
    const maxCols = Math.max(
      explicitHeaders.length,
      ...parsedBlocks.map(b => (b.headers ? b.headers.length : 0)),
      0
    );

    try {
      if (fmt === 'pdf') {
        const doc = new jsPDF({ orientation: maxCols > 5 ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' });
        const pageWidth = doc.internal.pageSize.getWidth();
        const pageHeight = doc.internal.pageSize.getHeight();

        // Corporate Header Banner
        doc.setFillColor(15, 23, 42); // Slate-900
        doc.rect(0, 0, pageWidth, 28, 'F');
        doc.setFillColor(6, 182, 212); // Cyan-500 accent bar
        doc.rect(0, 28, pageWidth, 1.5, 'F');

        doc.setTextColor(255, 255, 255);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(13);
        doc.text('ELETROFLOW - SKYWALKER GESTOR IA', 14, 11);

        doc.setFontSize(10);
        doc.setTextColor(103, 232, 249); // Cyan-300
        doc.text(report.title || 'Relatório Executivo', 14, 20);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(203, 213, 225);
        doc.text(`Emitido em: ${getBrasiliaUiDateStr()}`, pageWidth - 14, 11, { align: 'right' });
        doc.text(`Caixa Atual: R$ ${financials.currentCash.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`, pageWidth - 14, 20, { align: 'right' });

        let currentY = 36;

        const renderTableInPdf = (tHeaders: string[], tRows: string[][]) => {
          if (!tHeaders.length || !tRows.length) return;
          if (currentY > pageHeight - 30) {
            doc.addPage();
            currentY = 18;
          }
          autoTable(doc, {
            startY: currentY,
            head: [tHeaders],
            body: tRows,
            theme: 'grid',
            styles: {
              fontSize: 8.5,
              cellPadding: 2.5,
              textColor: [30, 41, 59],
              overflow: 'linebreak'
            },
            headStyles: {
              fillColor: [15, 23, 42],
              textColor: [103, 232, 249],
              fontStyle: 'bold'
            },
            alternateRowStyles: {
              fillColor: [248, 250, 252]
            },
            didParseCell: (data) => {
              if (data.section === 'body') {
                const cellText = String(data.cell.raw || '');
                const isPlate = /\b([A-Z]{3}\s*[-–—]?\s*[0-9][A-Z0-9][0-9]{2}|[A-Z]{3}\s*[-–—]?\s*[0-9]{4})\b/i.test(cellText);
                if (!isPlate) {
                  if (cellText.includes('-R$') || /^-\s*[\d.,]+/.test(cellText.trim())) {
                    data.cell.styles.textColor = [225, 29, 72]; // Rose-600
                    data.cell.styles.fontStyle = 'bold';
                  } else if (cellText.includes('+R$') || /^\+\s*[\d.,]+/.test(cellText.trim())) {
                    data.cell.styles.textColor = [5, 150, 105]; // Emerald-600
                    data.cell.styles.fontStyle = 'bold';
                  }
                }
              }
            }
          });
          currentY = ((doc as any).lastAutoTable?.finalY || currentY + 15) + 6;
        };

        // Render blocks in the exact order they appear in the chat response
        for (const block of parsedBlocks) {
          if (block.type === 'table' && block.headers && block.rows) {
            renderTableInPdf(block.headers, block.rows);
          } else {
            for (const rawLine of block.lines) {
              const trimmed = rawLine.trim();
              if (!trimmed) {
                currentY += 2.5;
                continue;
              }
              if (currentY > pageHeight - 20) {
                doc.addPage();
                currentY = 18;
              }

              const isHeading = trimmed.startsWith('#') || (trimmed.startsWith('**') && trimmed.endsWith('**'));
              const isBullet = trimmed.startsWith('- ') || trimmed.startsWith('* ');
              const cleanLine = trimmed
                .replace(/^#+\s*/, '')
                .replace(/\*\*(.*?)\*\*/g, '$1');

              if (isHeading) {
                doc.setFont('helvetica', 'bold');
                doc.setFontSize(10);
                doc.setTextColor(15, 23, 42);
              } else {
                doc.setFont('helvetica', 'normal');
                doc.setFontSize(9);
                doc.setTextColor(51, 65, 85);
              }

              const indent = isBullet ? 18 : 14;
              const prefix = isBullet ? '• ' : '';
              const wrapped = doc.splitTextToSize(prefix + (isBullet ? cleanLine.substring(2) : cleanLine), pageWidth - indent - 14);
              doc.text(wrapped, indent, currentY);
              currentY += wrapped.length * 4.5 + (isHeading ? 2 : 1);
            }
            currentY += 2;
          }
        }

        // If the AI passed structured headers/rows via tool args and didn't include a markdown table in text
        if (!hasMarkdownTables && explicitHeaders.length > 0 && explicitRows.length > 0) {
          renderTableInPdf(explicitHeaders, explicitRows);
        }

        doc.save(`${baseName}.pdf`);
        showNotification(`Relatório PDF "${baseName}.pdf" baixado com sucesso!`, 'success');
      } else if (fmt === 'csv') {
        const csvLines: string[] = [];
        if (hasMarkdownTables) {
          for (const block of parsedBlocks) {
            if (block.type === 'table' && block.headers && block.rows) {
              csvLines.push(block.headers.map(h => `"${String(h).replace(/"/g, '""')}"`).join(';'));
              block.rows.forEach(r => {
                csvLines.push(r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(';'));
              });
              csvLines.push('');
            }
          }
        } else if (explicitHeaders.length > 0) {
          csvLines.push(explicitHeaders.map(h => `"${String(h).replace(/"/g, '""')}"`).join(';'));
          explicitRows.forEach(r => {
            csvLines.push(r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(';'));
          });
        } else {
          csvLines.push(`"Relatório";"${report.title}"`);
          csvLines.push(`"Data";"${getBrasiliaUiDateStr()}"`);
          csvLines.push(`"Conteúdo";"${sourceMarkdown.replace(/\*\*/g, '').replace(/"/g, '""')}"`);
        }
        const blob = new Blob(['\uFEFF' + csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${baseName}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showNotification(`Planilha CSV "${baseName}.csv" baixada com sucesso!`, 'success');
      } else if (fmt === 'json') {
        const payload = {
          titulo: report.title,
          emitidoEm: getBrasiliaUiDateStr(),
          conteudo: sourceMarkdown.replace(/\*\*/g, ''),
          colunas: explicitHeaders,
          dados: explicitRows
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${baseName}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showNotification(`Arquivo JSON "${baseName}.json" baixado com sucesso!`, 'success');
      } else {
        // TXT preserving exact response layout
        let txtContent = `==========================================================\n`;
        txtContent += `ELETROFLOW - SKYWALKER GESTOR IA\n`;
        txtContent += `RELATÓRIO: ${report.title}\n`;
        txtContent += `DATA DE EMISSÃO: ${getBrasiliaUiDateStr()}\n`;
        txtContent += `==========================================================\n\n`;
        txtContent += `${sourceMarkdown.replace(/\*\*/g, '')}\n`;
        if (!hasMarkdownTables && explicitHeaders.length > 0 && explicitRows.length > 0) {
          txtContent += '\n' + explicitHeaders.join(' | ') + '\n';
          txtContent += '-'.repeat(60) + '\n';
          explicitRows.forEach(r => {
            txtContent += r.join(' | ') + '\n';
          });
        }
        const blob = new Blob([txtContent], { type: 'text/plain;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${baseName}.txt`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showNotification(`Relatório TXT "${baseName}.txt" baixado com sucesso!`, 'success');
      }
    } catch (err) {
      console.error('Erro ao gerar arquivo para download:', err);
      showNotification('Erro ao gerar o arquivo para download.', 'error');
    }
  };

  // Dynamic Mouse & Touch 2D Resizing (Vertical + Lateral Width)
  const [chatHeight, setChatHeight] = useState<number>(() => {
    try {
      const stored = localStorage.getItem('loca_skywalker_chat_height');
      if (stored) {
        const val = parseInt(stored, 10);
        if (!isNaN(val) && val >= 420 && val <= 2400) return val;
      }
    } catch (_) {}
    return 680;
  });

  const [widthPreset, setWidthPreset] = useState<'standard' | 'wide' | 'custom'>(() => {
    try {
      const stored = localStorage.getItem('loca_skywalker_chat_width_preset');
      if (stored === 'standard' || stored === 'wide' || stored === 'custom') return stored;
    } catch (_) {}
    return 'standard';
  });

  const [chatWidth, setChatWidth] = useState<number>(() => {
    try {
      const stored = localStorage.getItem('loca_skywalker_chat_width');
      if (stored) {
        const val = parseInt(stored, 10);
        if (!isNaN(val) && val >= 640 && val <= 2400) return val;
      }
    } catch (_) {}
    return 1240;
  });

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const [resizeAxis, setResizeAxis] = useState<'vertical' | 'left' | 'right' | 'corner' | null>(null);
  const isResizingRef = useRef(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const applyWidthPreset = (preset: 'standard' | 'wide') => {
    setIsFullscreen(false);
    setWidthPreset(preset);
    try {
      localStorage.setItem('loca_skywalker_chat_width_preset', preset);
    } catch (_) {}
  };

  const startResizing = (
    e: React.MouseEvent | React.TouchEvent,
    axis: 'vertical' | 'left' | 'right' | 'corner' = 'vertical'
  ) => {
    if (isFullscreen) return;
    if ('button' in e && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    isResizingRef.current = true;
    setIsResizing(true);
    setResizeAxis(axis);

    const startX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const startY = 'touches' in e ? e.touches[0].clientY : e.clientY;
    const startH = chatHeight;
    const measuredW = containerRef.current?.getBoundingClientRect().width || chatWidth;

    const onMove = (moveEvent: MouseEvent | TouchEvent) => {
      if (!isResizingRef.current) return;
      const currentX = 'touches' in moveEvent ? moveEvent.touches[0].clientX : moveEvent.clientX;
      const currentY = 'touches' in moveEvent ? moveEvent.touches[0].clientY : moveEvent.clientY;

      if (axis === 'vertical' || axis === 'corner') {
        const deltaY = currentY - startY;
        const newHeight = Math.max(420, Math.min(2400, Math.round(startH + deltaY)));
        setChatHeight(newHeight);
        try {
          localStorage.setItem('loca_skywalker_chat_height', String(newHeight));
        } catch (_) {}
      }

      if (axis === 'left' || axis === 'right' || axis === 'corner') {
        const deltaX = currentX - startX;
        // Centered container grows symmetrically, so multiplying by 2 keeps the edge glued to the cursor
        const signedDelta = axis === 'left' ? -deltaX * 2 : deltaX * 2;
        const maxViewportWidth = Math.max(760, window.innerWidth - 28);
        const newWidth = Math.max(640, Math.min(maxViewportWidth, Math.round(measuredW + signedDelta)));
        setWidthPreset('custom');
        setChatWidth(newWidth);
        try {
          localStorage.setItem('loca_skywalker_chat_width_preset', 'custom');
          localStorage.setItem('loca_skywalker_chat_width', String(newWidth));
        } catch (_) {}
      }
    };

    const onEnd = () => {
      isResizingRef.current = false;
      setIsResizing(false);
      setResizeAxis(null);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onEnd);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onEnd);
    };

    window.addEventListener('mousemove', onMove, { passive: false });
    window.addEventListener('mouseup', onEnd);
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onEnd);
  };

  // Persist chat history ONLY when not actively streaming (prevents 300+ synchronous localStorage writes per reply)
  useEffect(() => {
    if (isLoading) return;
    const timer = window.setTimeout(() => {
      persistChatMessages(messages);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [messages, isLoading]);

  // Smooth scroll only on brand-new messages; instant pin-to-bottom while streaming (only if user is near bottom)
  useEffect(() => {
    const container = messagesContainerRef.current;
    const isNewMessage = messages.length !== prevMessageCountRef.current;
    prevMessageCountRef.current = messages.length;

    if (!container) return;
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;

    if (isNewMessage) {
      container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
    } else if (distanceFromBottom < 180) {
      container.scrollTop = container.scrollHeight;
    }
  }, [messages, isLoading]);

  const handleClearChat = () => {
    setMessages([INITIAL_MESSAGE]);
    localStorage.removeItem('loca_skywalker_chat');
    showNotification('Histórico da conversa reiniciado.', 'info');
  };

  // Helper to execute function calls returned by Gemini
  const executeFunctionCalls = (functionCalls: Array<{ name: string; args: any }>, fullReplyText?: string) => {
    const executed: Array<{ type: string; description: string; targetTab?: any }> = [];
    const generatedReportsList: GeneratedReportPayload[] = [];
    const today = getBrasiliaDateStr();

    for (const call of functionCalls) {
      const { name, args } = call;
      try {
        if (name === 'add_transaction') {
          const type = args.type || 'despesa';
          const value = Number(args.value) || 0;
          const category = args.category || 'Geral';
          const description = args.description || 'Lançamento via Skywalker';
          const date = args.date || today;
          
          let matchedVehicleId: string | undefined = undefined;
          if (args.vehiclePlateOrId) {
            const vMatch = vehicles.find(v => 
              v.id === args.vehiclePlateOrId || 
              v.plate.toUpperCase().replace('-', '') === String(args.vehiclePlateOrId).toUpperCase().replace('-', '')
            );
            if (vMatch) matchedVehicleId = vMatch.id;
          }

          onAddTransaction({
            type,
            value,
            category,
            description,
            date,
            vehicleId: matchedVehicleId
          });

          executed.push({
            type: 'Transação Lançada',
            description: `${type.toUpperCase()}: R$ ${value.toFixed(2)} - ${description}`,
            targetTab: 'transactions'
          });
        } 
        else if (name === 'update_vehicle_status') {
          const plateOrId = String(args.plateOrId || '');
          const newStatus = args.newStatus;
          const v = vehicles.find(item => 
            item.id === plateOrId || 
            item.plate.toUpperCase().replace('-', '') === plateOrId.toUpperCase().replace('-', '')
          );
          if (v && (newStatus === 'available' || newStatus === 'rented' || newStatus === 'maintenance')) {
            onUpdateVehicleStatus(v.id, newStatus);
            executed.push({
              type: 'Status de Veículo Atualizado',
              description: `${v.brandModel} (${v.plate}) → ${newStatus === 'available' ? 'Disponível' : newStatus === 'rented' ? 'Locado' : 'Oficina'}`,
              targetTab: 'vehicles'
            });
          }
        }
        else if (name === 'add_vehicle') {
          onAddVehicle({
            brandModel: args.brandModel || 'Veículo',
            plate: args.plate || 'SEM-PLACA',
            weeklyRate: Number(args.weeklyRate) || 600,
            depositValue: Number(args.depositValue) || 1500,
            status: args.status || 'available',
            mileage: args.mileage ? Number(args.mileage) : undefined
          });
          executed.push({
            type: 'Veículo Cadastrado',
            description: `${args.brandModel} (${args.plate})`,
            targetTab: 'vehicles'
          });
        }
        else if (name === 'add_future_expense') {
          const value = Number(args.value) || 0;
          const count = Number(args.installmentsCount) || 1;
          const installments = [];
          for (let i = 1; i <= count; i++) {
            installments.push({
              id: 'inst_' + Math.random().toString(36).substr(2, 9),
              installmentNumber: i,
              dueDate: args.startDate || today,
              status: 'pending' as const
            });
          }
          onAddFutureExpense({
            description: args.description || 'Previsão de Despesa',
            category: args.category || 'Despesa Fixa',
            value,
            installmentsCount: count,
            startDate: args.startDate || today,
            dueDay: Number(args.dueDay) || 10,
            installments
          });
          executed.push({
            type: 'Despesa Futura Programada',
            description: `${args.description} (${count}x de R$ ${value.toFixed(2)})`,
            targetTab: 'financials'
          });
        }
        else if (name === 'start_rental') {
          const v = vehicles.find(item => 
            item.id === args.vehiclePlateOrId || 
            item.plate.toUpperCase().replace('-', '') === String(args.vehiclePlateOrId).toUpperCase().replace('-', '')
          );
          if (v) {
            onStartRental({
              vehicleId: v.id,
              tenantName: args.tenantName,
              phone: args.phone || '',
              startDate: args.startDate || today,
              endDate: '2026-12-31',
              weeklyRate: Number(args.weeklyRate) || v.weeklyRate,
              depositValue: Number(args.depositValue) || v.depositValue,
              status: 'active',
              paymentDayOfWeek: args.paymentDayOfWeek !== undefined ? Number(args.paymentDayOfWeek) : 1
            });
            executed.push({
              type: 'Contrato de Locação Iniciado',
              description: `${v.brandModel} (${v.plate}) para ${args.tenantName}`,
              targetTab: 'rentals'
            });
          }
        }
        else if (name === 'terminate_rental') {
          const target = rentals.find(r => 
            r.id === args.contractIdOrPlate || 
            r.vehicleId === args.contractIdOrPlate
          );
          if (target) {
            onTerminateRental(target.id, args.endDate || today);
            executed.push({
              type: 'Contrato Encerrado',
              description: `Locação de ${target.tenantName} finalizada`,
              targetTab: 'rentals'
            });
          }
        }
        else if (name === 'add_interested_lead') {
          onAddInterestedLead({
            name: args.name,
            phone: args.phone,
            notes: args.notes || 'Interessado adicionado via Skywalker IA',
            contactDate: today,
            docApproved: false,
            contactCount: 1
          });
          executed.push({
            type: 'Interessado Cadastrado',
            description: `${args.name} (${args.phone})`,
            targetTab: 'rentals'
          });
        }
        else if (name === 'update_vehicle_mileage') {
          const plateOrId = String(args.plateOrId || '');
          const newMileage = Number(args.mileage) || 0;
          const notes = args.notes || 'Aferição de odômetro via Skywalker IA';
          const target = vehicles.find(v => 
            v.id === plateOrId || 
            v.plate.toUpperCase().replace('-', '') === plateOrId.toUpperCase().replace('-', '')
          );
          if (target && onUpdateVehicle) {
            const todayStr = getBrasiliaDateStr();
            const currentMonth = todayStr.substring(0, 7);
            onUpdateVehicle(target.id, {
              mileage: newMileage,
              mileageDate: todayStr,
              monthlyMileages: {
                ...(target.monthlyMileages || {}),
                [currentMonth]: newMileage
              },
              monthlyNotes: {
                ...(target.monthlyNotes || {}),
                [currentMonth]: notes
              }
            });
            executed.push({
              type: 'Odômetro Aferido',
              description: `${target.brandModel} (${target.plate}): ${newMileage.toLocaleString('pt-BR')} km registrado`,
              targetTab: 'vehicles'
            });
          }
        }
        else if (name === 'update_vehicle_details') {
          const plateOrId = String(args.plateOrId || '');
          const target = vehicles.find(v =>
            v.id === plateOrId ||
            v.plate.toUpperCase().replace('-', '') === plateOrId.toUpperCase().replace('-', '')
          );
          if (target && onUpdateVehicle) {
            const patch: Partial<Vehicle> = {};
            const changes: string[] = [];
            if (args.weeklyRate !== undefined && !isNaN(Number(args.weeklyRate))) {
              patch.weeklyRate = Number(args.weeklyRate);
              changes.push(`Semanal: R$ ${Number(args.weeklyRate).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`);
            }
            if (args.depositValue !== undefined && !isNaN(Number(args.depositValue))) {
              patch.depositValue = Number(args.depositValue);
              changes.push(`Caução: R$ ${Number(args.depositValue).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`);
            }
            if (args.mileage !== undefined && !isNaN(Number(args.mileage))) {
              patch.mileage = Number(args.mileage);
              changes.push(`KM: ${Number(args.mileage).toLocaleString('pt-BR')}`);
            }
            if (args.brandModel) {
              patch.brandModel = String(args.brandModel);
              changes.push(`Modelo: ${String(args.brandModel)}`);
            }
            if (Object.keys(patch).length > 0) {
              onUpdateVehicle(target.id, patch);
              executed.push({
                type: 'Veículo Atualizado',
                description: `${target.brandModel} (${target.plate}) — ${changes.join(', ')}`,
                targetTab: 'vehicles'
              });
            }
          }
        }
        else if (name === 'delete_transaction') {
          const targetId = String(args.transactionId || '');
          const descFilter = args.description ? String(args.description).toLowerCase() : '';
          const tx = transactions.find(t => 
            t.id === targetId || 
            (descFilter && t.description.toLowerCase().includes(descFilter))
          );
          if (tx && onDeleteTransaction) {
            onDeleteTransaction(tx.id);
            executed.push({
              type: 'Lançamento Removido',
              description: `${tx.description} (${tx.type.toUpperCase()}: R$ ${tx.value.toFixed(2)})`,
              targetTab: 'transactions'
            });
          }
        }
        else if (name === 'get_vehicle_maintenance_history') {
          const v = vehicles.find(item => 
            item.id === args.plateOrId || 
            item.plate.toUpperCase().replace('-', '') === String(args.plateOrId).toUpperCase().replace('-', '')
          );
          if (v) {
            const repairs = transactions.filter(t => 
              (t.vehicleId === v.id || (t.description && t.description.includes(v.plate))) &&
              t.type === 'despesa' &&
              (t.category === 'Manutenção' || t.category.includes('Manutenção') || t.category === 'Revisão' || t.category === 'Pneus' || t.category === 'Oficina')
            );
            const totalRepairs = repairs.reduce((sum, r) => sum + r.value, 0);
            onNavigateTab('vehicles');
            executed.push({
              type: 'Histórico de Manutenção Consultado',
              description: `${v.brandModel} (${v.plate}): ${repairs.length} intervenção(ões), Total: R$ ${totalRepairs.toFixed(2)}`,
              targetTab: 'vehicles'
            });
          }
        }
        else if (name === 'get_financial_breakdown') {
          onNavigateTab('financials');
          executed.push({
            type: 'Demonstrativo Financeiro Consultado',
            description: `Apresentando separação entre Financiamentos e Manutenções`,
            targetTab: 'financials'
          });
        }
        else if (name === 'navigate_to_tab') {
          if (args.tab) {
            onNavigateTab(args.tab);
            executed.push({
              type: 'Navegação',
              description: `Navegou para a aba ${args.tab}`,
              targetTab: args.tab
            });
          }
        }
        else if (name === 'generate_downloadable_report') {
          const reportPayload: GeneratedReportPayload = {
            title: args.title || 'Relatório Executivo Eletroflow',
            filename: args.filename || 'relatorio_eletroflow',
            format: (args.format || 'pdf').toLowerCase() as 'pdf' | 'csv' | 'txt' | 'json',
            summary: args.summary || '',
            fullMarkdownText: fullReplyText || args.summary || '',
            headers: Array.isArray(args.headers) ? args.headers.map(String) : [],
            rows: Array.isArray(args.rows) ? args.rows.map((r: any) => (Array.isArray(r) ? r.map(String) : [])) : []
          };
          generatedReportsList.push(reportPayload);
          triggerReportDownload(reportPayload);
          executed.push({
            type: `Relatório ${reportPayload.format.toUpperCase()} Emitido`,
            description: `${reportPayload.title} (${reportPayload.format.toUpperCase()}) gerado para download`
          });
        }
      } catch (err) {
        console.warn("[Skywalker Action Execution Error]:", err);
      }
    }

    return { executed, generatedReportsList };
  };

  const sendDirectAudioMessage = (audioFile: AttachedFileItem) => {
    handleSendMessage(inputMessage, [audioFile]);
  };

  const compactLiveData = useMemo(
    () => ({
      vehicles: vehicles.filter((v) => !v.isDeleted),
      rentals: rentals.filter((r) => !r.isDeleted),
      transactions: transactions.filter((t) => !t.isDeleted),
      futureExpenses: futureExpenses.filter((fe) => !fe.isDeleted),
      interestedLeads,
      currentUser: currentUser
        ? { name: currentUser.name, email: currentUser.email, role: currentUser.role }
        : null,
      financials,
    }),
    [vehicles, rentals, transactions, futureExpenses, interestedLeads, currentUser, financials]
  );

  const liveRecentHistory = useMemo(
    () =>
      messages
        .filter((m) => !m.isStreaming && m.text && m.id !== 'msg_welcome')
        .slice(-12)
        .map((m) => ({ role: m.role, text: m.text })),
    [messages]
  );

  const handleStopStreaming = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsLoading(false);
  };

  const handleExecuteLiveAction = (name: string, args: Record<string, any>) => {
    const result = executeFunctionCalls([{ name, args }]);
    return { executed: result.executed };
  };

  const handleCommitLiveTurn = (turn: LiveTurnPayload) => {
    const nowTime = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const appended: ChatMessage[] = [];
    if (turn.userText && turn.userText.trim()) {
      appended.push({
        id: 'live_u_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        role: 'user',
        text: turn.userText.trim(),
        timestamp: nowTime,
        origin: 'live',
      });
    }
    if ((turn.modelText && turn.modelText.trim()) || (turn.executedActions && turn.executedActions.length > 0)) {
      appended.push({
        id: 'live_m_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        role: 'model',
        text: (turn.modelText && turn.modelText.trim()) || 'Ação executada durante a Conversa ao Vivo.',
        timestamp: nowTime,
        origin: 'live',
        sources: turn.sources,
        actionsExecuted: turn.executedActions?.map((a) => ({
          type: 'Confirmado ao Vivo',
          description: a.summary,
        })),
      });
    }
    if (appended.length > 0) {
      setMessages((prev) => {
        const next = [...prev, ...appended];
        persistChatMessages(next);
        return next;
      });
    }
  };

  const handleSendMessage = async (textToSend?: string, customAttachments?: AttachedFileItem[]) => {
    const query = (textToSend !== undefined ? textToSend : inputMessage).trim();
    const activeAttachments = customAttachments || attachments;
    const hasAttachments = activeAttachments.length > 0;
    if ((!query && !hasAttachments) || isLoading) return;

    const attachedSnapshot = activeAttachments.map((a) => ({
      name: a.name,
      type: a.type,
      dataUrl: a.dataUrl,
      isImage: a.isImage,
      isAudio: a.isAudio,
      size: a.size,
    }));

    const attachmentsForApi = activeAttachments.map((a) => ({
      name: a.name,
      mimeType: a.type,
      data: a.base64,
    }));

    const hasAudioOnly = !query && activeAttachments.length === 1 && activeAttachments[0].isAudio;
    const displayText =
      query ||
      (hasAudioOnly
        ? '🎙️ Mensagem de voz enviada para o Skywalker'
        : activeAttachments.length === 1
        ? `[Arquivo anexado: ${activeAttachments[0].name}]`
        : `[${activeAttachments.length} arquivos anexados para análise]`);

    const nowTs = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const userMsg: ChatMessage = {
      id: 'msg_' + Date.now(),
      role: 'user',
      text: displayText,
      timestamp: nowTs,
      attachments: attachedSnapshot.length > 0 ? attachedSnapshot : undefined,
    };

    const streamMsgId = 'msg_model_' + (Date.now() + 1);
    const placeholderModelMsg: ChatMessage = {
      id: streamMsgId,
      role: 'model',
      text: '',
      timestamp: nowTs,
      isStreaming: true,
    };

    setMessages((prev) => [...prev, userMsg, placeholderModelMsg]);
    setInputMessage('');
    if (!customAttachments) {
      setAttachments([]);
    }
    setIsLoading(true);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    let streamFlushTimer: number | null = null;
    const clearStreamFlushTimer = () => {
      if (streamFlushTimer !== null) {
        window.clearTimeout(streamFlushTimer);
        streamFlushTimer = null;
      }
    };

    try {
      const defaultPromptForMedia = activeAttachments.some((a) => a.isAudio)
        ? 'Ouça atentamente esta mensagem de áudio do usuário e execute ou responda exatamente o que foi solicitado.'
        : 'Por favor, analise minuciosamente os arquivos/documentos anexados e processe as informações no sistema.';

      const cleanHistory = messages
        .filter((m) => !m.isStreaming && m.text && m.id !== 'msg_welcome')
        .slice(-16)
        .map((m) => ({ role: m.role, text: m.text }));

      const res = await fetch('/api/gestor-ia/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({
          message: query || defaultPromptForMedia,
          history: cleanHistory,
          liveData: compactLiveData,
          attachments: attachmentsForApi,
          mode: responseMode,
          webSearchEnabled,
          stream: true,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        let serverErrorText = '';
        try {
          const errData = await res.json();
          serverErrorText = errData.error || errData.details || '';
        } catch (_) {}
        throw new Error(serverErrorText || `Erro HTTP ${res.status} ao comunicar com o servidor.`);
      }

      let finalReplyText = '';
      let finalFunctionCalls: Array<{ name: string; args: any }> = [];
      let finalSources: Array<{ title: string; url: string }> = [];

      const scheduleStreamTextFlush = () => {
        if (streamFlushTimer !== null) return;
        streamFlushTimer = window.setTimeout(() => {
          streamFlushTimer = null;
          const snapshotText = finalReplyText;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === streamMsgId ? { ...m, text: snapshotText } : m
            )
          );
        }, 75);
      };

      const contentType = res.headers.get('content-type') || '';

      if (contentType.includes('text/event-stream') && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let sepIdx = buffer.indexOf('\n\n');
          while (sepIdx !== -1) {
            const rawEvent = buffer.slice(0, sepIdx);
            buffer = buffer.slice(sepIdx + 2);
            sepIdx = buffer.indexOf('\n\n');

            let eventType = 'message';
            let dataStr = '';
            for (const line of rawEvent.split('\n')) {
              if (line.startsWith('event:')) {
                eventType = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataStr += line.slice(5).trim();
              }
            }
            if (!dataStr) continue;

            let payload: any;
            try {
              payload = JSON.parse(dataStr);
            } catch {
              continue;
            }

            if (eventType === 'status') {
              // Silent loading: keep clean '...' animation only
            } else if (eventType === 'delta' && payload.text) {
              finalReplyText += payload.text;
              scheduleStreamTextFlush();
            } else if (eventType === 'sources' && Array.isArray(payload.sources)) {
              finalSources = payload.sources;
            } else if (eventType === 'actions' && Array.isArray(payload.functionCalls)) {
              finalFunctionCalls = payload.functionCalls;
            } else if (eventType === 'done') {
              clearStreamFlushTimer();
              if (payload.reply && !finalReplyText) {
                finalReplyText = payload.reply;
              }
              if (Array.isArray(payload.functionCalls) && finalFunctionCalls.length === 0) {
                finalFunctionCalls = payload.functionCalls;
              }
              if (Array.isArray(payload.sources) && finalSources.length === 0) {
                finalSources = payload.sources;
              }
            } else if (eventType === 'error') {
              clearStreamFlushTimer();
              throw new Error(payload.message || 'Erro no processamento da resposta.');
            }
          }
        }
        clearStreamFlushTimer();
      } else {
        const data = await res.json();
        finalReplyText = data.reply || 'Operação processada.';
        finalFunctionCalls = data.functionCalls || [];
        finalSources = data.sources || [];
      }

      if (!finalReplyText.trim()) {
        finalReplyText =
          finalFunctionCalls.length > 0
            ? 'Comando processado com sucesso pelo Skywalker.'
            : 'Entendido.';
      }

      let actionsExecuted: Array<{ type: string; description: string; targetTab?: any }> = [];
      let generatedReports: GeneratedReportPayload[] = [];
      if (finalFunctionCalls.length > 0) {
        const result = executeFunctionCalls(finalFunctionCalls, finalReplyText);
        actionsExecuted = result.executed;
        generatedReports = result.generatedReportsList;
        if (actionsExecuted.length > 0) {
          showNotification(
            `✓ ${actionsExecuted.length} ação(ões) executada(s) pelo Skywalker.`,
            'success'
          );
        }
      }

      // Automatic faithful report fallback if user asked to download a report and tool wasn't triggered
      const requestedDownloadMatch = query.match(
        /(?:gerar|gere|emitir|emita|exportar|exporte|baixar|baixe|download|arquivo|relat[óo]rio\s+em)\s*.*?(pdf|csv|txt|json|planilha|relat[óo]rio)/i
      );
      if (generatedReports.length === 0 && requestedDownloadMatch) {
        const fmtRaw = requestedDownloadMatch[1].toLowerCase();
        const detectedFormat: 'pdf' | 'csv' | 'txt' | 'json' =
          fmtRaw === 'csv' || fmtRaw === 'planilha'
            ? 'csv'
            : fmtRaw === 'txt'
            ? 'txt'
            : fmtRaw === 'json'
            ? 'json'
            : 'pdf';
        const fallbackReport: GeneratedReportPayload = {
          title: 'Relatório Executivo Skywalker IA',
          filename: `relatorio_skywalker_${getBrasiliaDateStr()}`,
          format: detectedFormat,
          summary: finalReplyText,
          fullMarkdownText: finalReplyText,
          headers: [],
          rows: [],
        };
        generatedReports.push(fallbackReport);
        triggerReportDownload(fallbackReport, detectedFormat);
      }

      setMessages((prev) =>
        prev.map((m) =>
          m.id === streamMsgId
            ? {
                ...m,
                text: finalReplyText,
                isStreaming: false,
                sources: finalSources.length > 0 ? finalSources : undefined,
                generatedReports: generatedReports.length > 0 ? generatedReports : undefined,
                actionsExecuted: actionsExecuted.length > 0 ? actionsExecuted : undefined,
              }
            : m
        )
      );
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === streamMsgId
              ? {
                  ...m,
                  text: m.text ? `${m.text}\n\n*(Geração interrompida pelo usuário)*` : 'Geração interrompida.',
                  isStreaming: false,
                }
              : m
          )
        );
        return;
      }

      console.error('Skywalker chat error:', err);
      let displayMsg =
        err?.message ||
        'Não consegui me comunicar com o servidor no momento. Por favor, verifique sua conexão ou tente novamente em instantes.';
      if (displayMsg.startsWith('{') && displayMsg.includes('"error"')) {
        displayMsg =
          'Os servidores de inteligência artificial estão com alta demanda temporária. Por favor, tente novamente em alguns segundos.';
      }
      setMessages((prev) =>
        prev.map((m) =>
          m.id === streamMsgId
            ? { ...m, text: displayMsg, isStreaming: false }
            : m
        )
      );
      showNotification(displayMsg, 'error');
    } finally {
      clearStreamFlushTimer();
      abortControllerRef.current = null;
      setIsLoading(false);
      setTimeout(() => inputRef.current?.focus(), 80);
    }
  };

  const handlePreviewImage = useCallback((url: string) => {
    setSelectedPreviewImage(url);
  }, []);

  const handleDownloadReportCb = useCallback(
    (rep: GeneratedReportPayload, fmt: 'pdf' | 'csv' | 'txt' | 'json') => {
      triggerReportDownload(rep, fmt);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [financials.currentCash]
  );

  const computedWidthStyle: React.CSSProperties = isFullscreen
    ? { width: '100%', maxWidth: '100%', height: 'calc(100vh - 80px)' }
    : widthPreset === 'wide'
    ? { width: '100%', maxWidth: '96vw', height: `${chatHeight}px` }
    : widthPreset === 'custom'
    ? { width: '100%', maxWidth: `min(${chatWidth}px, 96vw)`, height: `${chatHeight}px` }
    : { width: '100%', maxWidth: '1240px', height: `${chatHeight}px` };

  return (
    <div
      ref={containerRef}
      style={computedWidthStyle}
      className={`relative mx-auto flex flex-col bg-slate-900 border border-slate-800 rounded-2xl shadow-premium-2xl overflow-hidden animate-fade-in font-sans transition-[height,max-width] duration-150 ${
        isResizing ? 'select-none transition-none ring-1 ring-cyan-500/40' : ''
      }`}
    >
      {/* LATERAL LEFT & RIGHT DRAG RESIZE HANDLES (Desktop / Tablet) */}
      {!isFullscreen && (
        <>
          <div
            onMouseDown={(e) => startResizing(e, 'left')}
            onTouchStart={(e) => startResizing(e, 'left')}
            title="Arraste lateralmente para ajustar a largura da janela do chat"
            className={`hidden md:flex absolute left-0 top-14 bottom-6 w-2 z-30 cursor-ew-resize items-center justify-center group transition-colors ${
              resizeAxis === 'left' ? 'bg-cyan-500/35' : 'hover:bg-cyan-500/20'
            }`}
          >
            <div className="w-0.5 h-12 rounded-full bg-slate-600/60 group-hover:bg-cyan-400 transition-colors" />
          </div>
          <div
            onMouseDown={(e) => startResizing(e, 'right')}
            onTouchStart={(e) => startResizing(e, 'right')}
            title="Arraste lateralmente para ajustar a largura da janela do chat"
            className={`hidden md:flex absolute right-0 top-14 bottom-6 w-2 z-30 cursor-ew-resize items-center justify-center group transition-colors ${
              resizeAxis === 'right' ? 'bg-cyan-500/35' : 'hover:bg-cyan-500/20'
            }`}
          >
            <div className="w-0.5 h-12 rounded-full bg-slate-600/60 group-hover:bg-cyan-400 transition-colors" />
          </div>
        </>
      )}

      {/* 1. TOP EXECUTIVE HEADER */}
      <div className="px-4 sm:px-5 py-3 bg-gradient-to-r from-slate-950 via-slate-900 to-slate-950 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative shrink-0">
            <div className="h-10 w-10 rounded-xl bg-gradient-to-tr from-cyan-600 to-brand-500 flex items-center justify-center text-white shadow-lg shadow-cyan-500/20 border border-cyan-400/40">
              <Bot className="h-5 w-5 text-white" />
            </div>
            <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full bg-emerald-400 border-2 border-slate-950 shadow-sm" title="Online" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="font-display font-bold text-white text-base tracking-tight flex items-center gap-1.5 truncate">
                Skywalker
                <span className="text-[10px] font-mono uppercase bg-cyan-500/20 text-cyan-300 font-bold px-1.5 py-0.5 rounded border border-cyan-500/30">
                  Gestor IA
                </span>
              </h2>
            </div>
            <p className="text-[11px] text-slate-400 font-sans truncate">
              Dados em tempo real, pesquisa na internet e voz ao vivo.
            </p>
          </div>
        </div>

        {/* Quick telemetry, Live Voice CTA & Width Controls */}
        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
          <div className="hidden xl:flex items-center gap-3 px-3 py-1 bg-slate-800/60 rounded-lg border border-slate-700/50 text-[11px] font-mono text-slate-300">
            <span className="flex items-center gap-1">
              <Coins className="h-3 w-3 text-emerald-400" />
              Caixa: <b className="text-white">R$ {financials.currentCash.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</b>
            </span>
            <span className="text-slate-600">|</span>
            <span className="flex items-center gap-1">
              <CarFront className="h-3 w-3 text-cyan-400" />
              Frota: <b className="text-white">{vehicles.filter(v => !v.isDeleted).length} carros</b>
            </span>
          </div>

          {/* Width Presets (Desktop/Tablet) */}
          <div className="hidden md:flex items-center bg-slate-800/70 rounded-lg border border-slate-700/60 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => applyWidthPreset('standard')}
              title="Largura padrão"
              className={`px-2 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                !isFullscreen && widthPreset === 'standard'
                  ? 'bg-slate-700 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Padrão
            </button>
            <button
              type="button"
              onClick={() => applyWidthPreset('wide')}
              title="Expandir lateralmente (Largo)"
              className={`px-2 py-1 rounded-md font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                !isFullscreen && (widthPreset === 'wide' || widthPreset === 'custom')
                  ? 'bg-cyan-600/30 text-cyan-200 border border-cyan-500/30'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <MoveHorizontal className="h-3 w-3" />
              Largo
            </button>
          </div>

          <button
            type="button"
            onClick={handleOpenLiveVoice}
            title="Iniciar Conversa ao Vivo por Voz (estilo Gemini Live)"
            className="px-2.5 py-1.5 rounded-lg bg-gradient-to-r from-emerald-600 via-cyan-600 to-blue-600 hover:from-emerald-500 hover:via-cyan-500 hover:to-blue-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-md shadow-cyan-500/20 cursor-pointer transition-all active:scale-95"
          >
            <AudioLines className="h-3.5 w-3.5" />
            <span>Ao Vivo</span>
          </button>

          <button
            type="button"
            onClick={() => setIsFullscreen(!isFullscreen)}
            title={isFullscreen ? "Restaurar tamanho" : "Tela cheia"}
            className="p-2 text-slate-400 hover:text-white bg-slate-800/50 hover:bg-slate-800 rounded-lg border border-slate-700/60 transition-all cursor-pointer flex items-center gap-1 text-xs"
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline text-[11px] font-medium">{isFullscreen ? "Restaurar" : "Tela Cheia"}</span>
          </button>

          <button
            type="button"
            onClick={handleClearChat}
            title="Reiniciar Conversa"
            className="p-2 text-slate-400 hover:text-white bg-slate-800/50 hover:bg-slate-800 rounded-lg border border-slate-700/60 transition-all cursor-pointer flex items-center gap-1 text-xs"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span className="hidden lg:inline text-[11px] font-medium">Limpar</span>
          </button>
        </div>
      </div>

      {/* PWA Install Prompt Banner for mobile background audio continuity */}
      <PwaInstallBanner />

      {/* 2. QUICK PROMPT CHIPS */}
      <div className="px-4 py-2 bg-slate-950/60 border-b border-slate-800/60 flex items-center gap-1.5 overflow-x-auto no-scrollbar shrink-0">
        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1 shrink-0 mr-1 font-mono">
          <Zap className="h-3 w-3 text-amber-400" />
          Ações Rápidas:
        </span>
        {QUICK_PROMPTS.map((qp, idx) => (
          <button
            key={idx}
            disabled={isLoading}
            onClick={() => handleSendMessage(qp.prompt)}
            className="text-[11px] font-medium whitespace-nowrap px-2.5 py-1 rounded-full bg-slate-800/80 hover:bg-cyan-950/60 text-slate-300 hover:text-cyan-200 border border-slate-700/60 hover:border-cyan-500/40 transition-all cursor-pointer active:scale-95 disabled:opacity-50"
          >
            {qp.label}
          </button>
        ))}
      </div>

      {/* 3. MESSAGE THREAD CONTAINER */}
      <div
        ref={messagesContainerRef}
        className="flex-1 overflow-y-auto overflow-x-hidden p-3 sm:p-5 space-y-4 bg-gradient-to-b from-slate-900 via-slate-900 to-slate-950"
      >
        {messages.map((msg) => (
          <ChatMessageItem
            key={msg.id}
            msg={msg}
            isCopied={copiedMessageId === msg.id}
            onCopy={handleCopyMessage}
            onPreviewImage={handlePreviewImage}
            onDownloadReport={handleDownloadReportCb}
            onNavigateTab={onNavigateTab}
          />
        ))}

        <div ref={messagesEndRef} />
      </div>

      {/* 4. INPUT COMPONENT */}
      <div 
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            processFiles(Array.from(e.dataTransfer.files));
          }
        }}
        className={`p-3 sm:p-4 bg-slate-950 border-t transition-colors shrink-0 ${
          isDragging ? 'bg-cyan-950/40 border-cyan-500' : 'border-slate-800/80'
        }`}
      >
        {/* Hidden file input */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*,audio/*,application/pdf,.csv,.txt,.mp3,.wav,.ogg,.m4a,.webm"
          onChange={handleFileSelect}
          className="hidden"
        />

        {/* Active Voice Recording Banner */}
        {isRecording && (
          <div className="mb-2.5 px-3.5 py-2.5 bg-rose-950/80 border border-rose-500/60 rounded-xl flex flex-wrap items-center justify-between gap-2 animate-fade-in shadow-md">
            <div className="flex items-center gap-2.5">
              <span className="h-3 w-3 rounded-full bg-rose-500 animate-ping" />
              <span className="text-xs font-bold text-rose-200 font-mono">
                Gravando Áudio para o Skywalker... ({String(Math.floor(recordingSeconds / 60)).padStart(2, '0')}:{String(recordingSeconds % 60).padStart(2, '0')})
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={cancelAudioRecording}
                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-mono border border-slate-600 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => stopAudioRecording(false)}
                className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold font-mono flex items-center gap-1 cursor-pointer"
              >
                <Square className="h-3 w-3" />
                Parar e Anexar
              </button>
              <button
                type="button"
                onClick={() => stopAudioRecording(true)}
                className="px-3 py-1 rounded-lg bg-gradient-to-r from-cyan-500 to-brand-500 hover:from-cyan-400 hover:to-brand-400 text-white text-xs font-bold font-mono flex items-center gap-1 cursor-pointer shadow-sm"
              >
                <Send className="h-3 w-3" />
                Enviar Áudio Agora
              </button>
            </div>
          </div>
        )}

        {/* Attachment chips bar */}
        {attachments.length > 0 && (
          <div className="mb-2 p-2 bg-slate-900/90 rounded-xl border border-slate-700/80 flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-mono uppercase tracking-wider text-cyan-400 font-bold px-1 flex items-center gap-1">
              <Paperclip className="h-3 w-3" />
              {attachments.length} Anexo(s):
            </span>
            {attachments.map(att => (
              <div
                key={att.id}
                className="flex items-center gap-1.5 pl-2 pr-1 py-1 rounded-lg bg-slate-800 border border-slate-700 text-xs text-slate-200 shadow-sm"
              >
                {att.isImage ? (
                  <img 
                    src={att.dataUrl} 
                    alt={att.name} 
                    className="h-5 w-5 rounded object-cover cursor-pointer" 
                    onClick={() => setSelectedPreviewImage(att.dataUrl)} 
                  />
                ) : att.isAudio || att.type.startsWith('audio/') ? (
                  <div className="flex items-center gap-1.5">
                    <Volume2 className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                    <audio controls src={att.dataUrl} className="h-6 w-36" />
                  </div>
                ) : (
                  <FileText className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                )}
                <span className="truncate max-w-[120px] text-[11px] font-medium">{att.name}</span>
                <span className="text-[9px] text-slate-400 font-mono">({(att.size / 1024).toFixed(0)}KB)</span>
                <button
                  type="button"
                  onClick={() => removeAttachment(att.id)}
                  className="p-1 hover:bg-slate-700 text-slate-400 hover:text-rose-400 rounded transition-colors cursor-pointer"
                  title="Remover anexo"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => setAttachments([])}
              className="text-[10px] text-slate-400 hover:text-rose-400 underline font-mono ml-auto px-1 cursor-pointer"
            >
              Limpar todos
            </button>
          </div>
        )}

        {isDragging && (
          <div className="mb-2 p-3 rounded-xl border-2 border-dashed border-cyan-400 bg-cyan-950/60 flex items-center justify-center gap-2 text-cyan-200 text-xs font-mono animate-pulse">
            <UploadCloud className="h-5 w-5 text-cyan-400" />
            <span>Solte os arquivos, fotos ou áudios aqui para anexar</span>
          </div>
        )}

        {/* Speed Mode, Web Search & Live Voice Toolbar */}
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Fast vs Deep Analysis segmented switch */}
            <div className="inline-flex items-center bg-slate-900 rounded-lg border border-slate-700/80 p-0.5 text-[11px]">
              <button
                type="button"
                disabled={isLoading}
                onClick={() => setResponseMode('fast')}
                title="Respostas em tempo real com streaming ultra-rápido"
                className={`px-2 py-1 rounded-md font-medium flex items-center gap-1 transition-all cursor-pointer ${
                  responseMode === 'fast'
                    ? 'bg-cyan-600/30 text-cyan-200 border border-cyan-500/40'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Zap className="h-3 w-3 text-amber-400" />
                Rápido
              </button>
              <button
                type="button"
                disabled={isLoading}
                onClick={() => setResponseMode('deep')}
                title="Raciocínio estendido para auditorias e estudos estratégicos"
                className={`px-2 py-1 rounded-md font-medium flex items-center gap-1 transition-all cursor-pointer ${
                  responseMode === 'deep'
                    ? 'bg-indigo-600/35 text-indigo-200 border border-indigo-500/40'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Brain className="h-3 w-3 text-indigo-300" />
                Análise Profunda
              </button>
            </div>

            {/* Web Search Auto Toggle */}
            <button
              type="button"
              disabled={isLoading}
              onClick={() => setWebSearchEnabled((v) => !v)}
              title={
                webSearchEnabled
                  ? 'Pesquisa na internet ativa em modo inteligente (sempre priorizando dados do Eletroflow)'
                  : 'Modo somente dados internos do app (clique para reativar pesquisa na internet)'
              }
              className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 transition-all cursor-pointer ${
                webSearchEnabled
                  ? 'bg-sky-950/60 text-sky-200 border-sky-500/40 hover:bg-sky-900/60'
                  : 'bg-slate-900 text-slate-400 border-slate-700/80 hover:text-slate-200'
              }`}
            >
              <Globe className={`h-3.5 w-3.5 ${webSearchEnabled ? 'text-sky-400' : 'text-slate-500'}`} />
              <span>{webSearchEnabled ? 'Web: Auto' : 'Somente App'}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={handleOpenLiveVoice}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-950/60 hover:bg-emerald-900/70 border border-emerald-500/40 text-emerald-200 text-[11px] font-semibold cursor-pointer transition-colors"
            title="Conversar por voz ao vivo em tempo real com o Skywalker"
          >
            <AudioLines className="h-3.5 w-3.5 text-emerald-400" />
            <span>Conversar ao Vivo</span>
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSendMessage();
          }}
          className="relative flex flex-col gap-1.5"
        >
          <div className="relative w-full">
            <textarea
              ref={inputRef}
              rows={3}
              value={inputMessage}
              onChange={(e) => setInputMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSendMessage();
                }
              }}
              disabled={isLoading}
              placeholder={
                attachments.length > 0
                  ? 'Adicione instruções sobre o anexo/áudio ou pressione Enter para o Skywalker analisar...'
                  : 'Pergunte sobre o caixa, frota, peça uma pesquisa na internet cruzada com suas finanças ou inicie a voz ao vivo...'
              }
              className="w-full min-h-[84px] sm:min-h-[96px] max-h-56 px-4 py-3 pr-40 rounded-xl bg-slate-900 border border-slate-700/80 text-white placeholder-slate-500 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500/50 focus:border-cyan-500 transition-all font-sans resize-y leading-relaxed scrollbar-thin shadow-inner"
            />
            
            {/* Input Action Buttons (Microphone, Attachment, Live/Stop & Send) */}
            <div className="absolute right-2.5 bottom-3 flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => (isRecording ? stopAudioRecording(true) : startAudioRecording())}
                disabled={isLoading}
                className={`p-2.5 border rounded-xl transition-all cursor-pointer shadow-sm disabled:opacity-40 flex items-center justify-center ${
                  isRecording
                    ? 'bg-rose-600 hover:bg-rose-500 text-white border-rose-400 animate-pulse'
                    : 'bg-slate-800 hover:bg-slate-750 text-slate-300 hover:text-rose-400 border-slate-700'
                }`}
                title={isRecording ? 'Parar gravação e enviar áudio para o Skywalker' : 'Gravar áudio para enviar no chat'}
              >
                {isRecording ? <Square className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isLoading}
                className="p-2.5 bg-slate-800 hover:bg-slate-750 text-slate-300 hover:text-cyan-300 border border-slate-700 rounded-xl transition-all cursor-pointer shadow-sm disabled:opacity-40"
                title="Anexar foto, áudio, CRLV, nota fiscal, comprovante ou documento (PDF, imagens, áudio, CSV)"
              >
                <Paperclip className="h-4 w-4" />
              </button>

              {isLoading ? (
                <button
                  type="button"
                  onClick={handleStopStreaming}
                  className="p-2.5 bg-rose-600 hover:bg-rose-500 text-white rounded-xl transition-all cursor-pointer shadow-md flex items-center justify-center"
                  title="Interromper resposta em andamento"
                >
                  <StopCircle className="h-4 w-4" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!inputMessage.trim() && attachments.length === 0}
                  className="p-2.5 bg-gradient-to-r from-cyan-500 to-brand-500 hover:from-cyan-400 hover:to-brand-400 disabled:opacity-40 disabled:hover:from-cyan-500 text-white rounded-xl transition-all cursor-pointer shadow-md disabled:cursor-not-allowed flex items-center justify-center"
                  title="Enviar mensagem para Skywalker (Enter)"
                >
                  <Send className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
          <div className="flex items-center justify-between text-[10px] text-slate-500 px-1 font-mono">
            <span>
              <strong className="text-slate-400 font-bold">Enter</strong> envia •{' '}
              <strong className="text-slate-400 font-bold">Ao Vivo</strong> conversa por voz em tempo real • Arraste bordas para redimensionar
            </span>
            <span className="hidden md:inline">Dados do App + Pesquisa Web + Relatórios PDF/CSV</span>
          </div>
        </form>
      </div>

      {/* 5. INTERACTIVE 2D RESIZE HANDLE BAR & CORNER GRIP */}
      {!isFullscreen && (
        <div
          onMouseDown={(e) => startResizing(e, 'vertical')}
          onTouchStart={(e) => startResizing(e, 'vertical')}
          title="Arraste para redimensionar a altura (ou arraste as bordas laterais / canto para ajustar largura e altura)"
          className={`relative group h-6 bg-slate-950 border-t border-slate-800/80 cursor-ns-resize flex items-center justify-center gap-2 transition-all select-none shrink-0 ${
            isResizing ? 'bg-cyan-950/70 border-cyan-500/60' : 'hover:bg-cyan-950/40 hover:border-slate-700'
          }`}
        >
          <div className="w-8 h-1 rounded-full bg-slate-700 group-hover:bg-cyan-400 transition-colors" />
          <span className="text-[9px] text-slate-400 group-hover:text-cyan-300 font-mono tracking-widest uppercase transition-colors flex items-center gap-1.5 font-bold">
            ↕↔ Arraste bordas ou canto para redimensionar
            {isResizing && (
              <span className="text-cyan-400 bg-cyan-950 px-1.5 py-0.2 rounded border border-cyan-500/40">
                {widthPreset === 'custom' ? `${chatWidth}×${chatHeight}px` : `${chatHeight}px`}
              </span>
            )}
          </span>
          <div className="w-8 h-1 rounded-full bg-slate-700 group-hover:bg-cyan-400 transition-colors" />

          {/* Bottom-right 2D corner grip (resizes width + height simultaneously) */}
          <div
            onMouseDown={(e) => startResizing(e, 'corner')}
            onTouchStart={(e) => startResizing(e, 'corner')}
            title="Arraste para redimensionar largura e altura simultaneamente"
            className="absolute right-2 bottom-1 w-4 h-4 cursor-nwse-resize flex flex-col justify-end items-end gap-0.5 opacity-60 group-hover:opacity-100 transition-opacity"
          >
            <div className="w-3 h-0.5 bg-cyan-400/80 rounded-full" />
            <div className="w-2 h-0.5 bg-cyan-400/80 rounded-full" />
            <div className="w-1 h-0.5 bg-cyan-400/80 rounded-full" />
          </div>
        </div>
      )}

      {/* Fullscreen Image Preview Modal */}
      {selectedPreviewImage && (
        <div
          onClick={() => setSelectedPreviewImage(null)}
          className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
        >
          <div className="relative max-w-4xl max-h-[90vh] bg-slate-900 border border-slate-700 rounded-2xl overflow-hidden shadow-2xl p-2" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center px-3 py-2 border-b border-slate-800 mb-2">
              <span className="text-xs font-mono text-cyan-300 font-bold flex items-center gap-1.5">
                <ImageIcon className="h-4 w-4" /> Visualização de Imagem Anexada
              </span>
              <button
                onClick={() => setSelectedPreviewImage(null)}
                className="p-1 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white transition-colors cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <img
              src={selectedPreviewImage}
              alt="Anexo ampliado"
              className="max-h-[75vh] w-auto max-w-full rounded-lg object-contain mx-auto"
            />
          </div>
        </div>
      )}

      {/* Immersive Gemini Live Voice Overlay (only mounted when open to avoid idle work) */}
      {isLiveOpen && (
        <SkywalkerLiveOverlay
          isOpen={isLiveOpen}
          onClose={() => setIsLiveOpen(false)}
          liveData={compactLiveData}
          recentHistory={liveRecentHistory}
          onExecuteLiveAction={handleExecuteLiveAction}
          onCommitTurnToChat={handleCommitLiveTurn}
          showNotification={showNotification}
        />
      )}
    </div>
  );
};
