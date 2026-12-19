import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  PhoneOff,
  Captions,
  Sun,
  Moon,
  ShieldCheck,
  Check,
  X,
  Globe,
  ExternalLink,
  Volume2,
  WifiOff,
  Loader2,
  Sparkles,
} from 'lucide-react';

export interface LiveWebSource {
  title: string;
  url: string;
}

export interface LiveExecutedAction {
  name: string;
  args: Record<string, any>;
  summary: string;
}

export interface LiveTurnPayload {
  userText: string;
  modelText: string;
  sources?: LiveWebSource[];
  executedActions?: LiveExecutedAction[];
}

interface PendingConfirmation {
  id: string;
  name: string;
  args: Record<string, any>;
  summary: string;
}

interface SkywalkerLiveOverlayProps {
  isOpen: boolean;
  onClose: () => void;
  liveData: Record<string, any>;
  onExecuteLiveAction: (name: string, args: Record<string, any>) => {
    executed: Array<{ type: string; description: string; targetTab?: any }>;
  };
  onCommitTurnToChat: (turn: LiveTurnPayload) => void;
  showNotification: (msg: string, type: 'success' | 'info' | 'error') => void;
}

type LiveStatus =
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'searching_web'
  | 'speaking'
  | 'reconnecting'
  | 'error';

const VOICE_OPTIONS = [
  { id: 'Charon', label: 'Charon (Executiva)' },
  { id: 'Zephyr', label: 'Zephyr (Natural)' },
  { id: 'Kore', label: 'Kore (Clara)' },
  { id: 'Puck', label: 'Puck (Dinâmica)' },
  { id: 'Fenrir', label: 'Fenrir (Firme)' },
];

// Tiny 0.5s 8kHz mono silent PCM WAV data URI for iOS lock-screen Media Session keepalive
// (Does NOT hijack WebAudio destination, avoiding iOS Safari's MediaStreamDestination audio bug)
const SILENT_KEEPALIVE_WAV = (() => {
  const sampleRate = 8000;
  const numSamples = 4000;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);
  // Subtle non-zero LSB dithering prevents iOS from optimizing away pure-zero audio buffers
  for (let i = 0; i < numSamples; i++) {
    view.setInt16(44 + i * 2, i % 2 === 0 ? 1 : -1, true);
  }
  const bytes = new Uint8Array(buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return `data:audio/wav;base64,${btoa(bin)}`;
})();

// Pre-unlocked native-rate AudioContext created synchronously inside the user's tap gesture (critical for iPhone Safari)
let gestureUnlockedAudioCtx: AudioContext | null = null;

export function unlockSkywalkerLiveAudio(): void {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    if (!gestureUnlockedAudioCtx || gestureUnlockedAudioCtx.state === 'closed') {
      // NEVER force a non-native sampleRate on iOS Safari — native hardware rate (48kHz/44.1kHz) prevents CoreAudio crashes
      gestureUnlockedAudioCtx = new AudioCtx();
    }
    if (gestureUnlockedAudioCtx.state !== 'running') {
      gestureUnlockedAudioCtx.resume().catch(() => {});
    }
    // Play a 1-sample silent buffer synchronously to unlock iOS WebAudio speaker routing
    const buf = gestureUnlockedAudioCtx.createBuffer(1, 1, gestureUnlockedAudioCtx.sampleRate);
    const src = gestureUnlockedAudioCtx.createBufferSource();
    src.buffer = buf;
    src.connect(gestureUnlockedAudioCtx.destination);
    src.start(0);
  } catch {}
}

// Downsample arbitrary Float32 PCM (e.g. 48kHz/44.1kHz on iPhone) to exact 16kHz Int16 PCM base64
function float32To16kPcmBase64(input: Float32Array, inputSampleRate: number): string {
  const targetRate = 16000;
  let samples: Float32Array;
  if (inputSampleRate === targetRate) {
    samples = input;
  } else {
    const ratio = inputSampleRate / targetRate;
    const newLength = Math.max(1, Math.round(input.length / ratio));
    samples = new Float32Array(newLength);
    for (let i = 0; i < newLength; i++) {
      const srcIdx = i * ratio;
      const idx0 = Math.floor(srcIdx);
      const idx1 = Math.min(idx0 + 1, input.length - 1);
      const frac = srcIdx - idx0;
      samples[i] = input[idx0] * (1 - frac) + input[idx1] * frac;
    }
  }

  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

// Decode 24kHz little-endian 16-bit PCM base64 to Float32Array
function base64PcmToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const sampleCount = Math.floor(len / 2);
  const out = new Float32Array(sampleCount);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

// Strip heavy arrays (mileageHistory, monthlyNotes) so mobile WebSocket init frame stays small & fast
function trimLiveDataForWs(raw: Record<string, any>): Record<string, any> {
  if (!raw || typeof raw !== 'object') return {};
  try {
    const vehicles = Array.isArray(raw.vehicles)
      ? raw.vehicles.map((v: any) => ({
          id: v.id,
          brandModel: v.brandModel,
          plate: v.plate,
          status: v.status,
          weeklyRate: v.weeklyRate,
          mileage: v.mileage,
          estimatedValue: v.estimatedValue,
          acquisitionDate: v.acquisitionDate,
        }))
      : undefined;

    const rentals = Array.isArray(raw.rentals)
      ? raw.rentals.map((r: any) => ({
          id: r.id,
          vehicleId: r.vehicleId,
          tenantName: r.tenantName,
          phone: r.phone,
          startDate: r.startDate,
          endDate: r.endDate,
          weeklyRate: r.weeklyRate,
          depositValue: r.depositValue,
          status: r.status,
          paymentDayOfWeek: r.paymentDayOfWeek,
          discount: r.discount
            ? {
                amount: r.discount.amount,
                status: r.discount.status,
                appliedAt: r.discount.appliedAt,
                suspendedAt: r.discount.suspendedAt,
                resumeDate: r.discount.resumeDate,
                reason: r.discount.reason,
              }
            : undefined,
        }))
      : undefined;

    // Limit transactions in WS init to most recent 400 (server also merges full memoryCache)
    const transactions = Array.isArray(raw.transactions)
      ? raw.transactions.slice(-400).map((t: any) => ({
          id: t.id,
          date: t.date,
          type: t.type,
          category: t.category,
          description: t.description,
          value: t.value,
          vehicleId: t.vehicleId,
        }))
      : undefined;

    return {
      vehicles,
      rentals,
      transactions,
      futureExpenses: raw.futureExpenses,
      interestedLeads: raw.interestedLeads,
      currentUser: raw.currentUser,
      financials: raw.financials,
    };
  } catch {
    return {};
  }
}

export const SkywalkerLiveOverlay: React.FC<SkywalkerLiveOverlayProps> = ({
  isOpen,
  onClose,
  liveData,
  onExecuteLiveAction,
  onCommitTurnToChat,
  showNotification,
}) => {
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const [statusDetail, setStatusDetail] = useState<string>('Iniciando Skywalker ao Vivo...');
  const [isMuted, setIsMuted] = useState(false);
  const [showCaptions, setShowCaptions] = useState(true);
  const [amoledDim, setAmoledDim] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [needsAudioTap, setNeedsAudioTap] = useState(false);
  const [voiceName, setVoiceName] = useState<string>(() => {
    try {
      return localStorage.getItem('loca_skywalker_live_voice') || 'Charon';
    } catch {
      return 'Charon';
    }
  });
  const [userCaption, setUserCaption] = useState('');
  const [modelCaption, setModelCaption] = useState('');
  const [liveSources, setLiveSources] = useState<LiveWebSource[]>([]);
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [sessionSeconds, setSessionSeconds] = useState(0);

  // Latest-prop refs so parent re-renders NEVER tear down or reboot the live session!
  const onCloseRef = useRef(onClose);
  const onExecuteLiveActionRef = useRef(onExecuteLiveAction);
  const onCommitTurnToChatRef = useRef(onCommitTurnToChat);
  const showNotificationRef = useRef(showNotification);
  const liveDataRef = useRef(liveData);

  onCloseRef.current = onClose;
  onExecuteLiveActionRef.current = onExecuteLiveAction;
  onCommitTurnToChatRef.current = onCommitTurnToChat;
  showNotificationRef.current = showNotification;
  liveDataRef.current = liveData;

  // Internal session refs (zero stale closures)
  const wsRef = useRef<WebSocket | null>(null);
  const isLiveReadyRef = useRef(false);
  const isMutedRef = useRef(false);
  const isClosingIntentionallyRef = useRef(false);
  const reconnectAttemptsRef = useRef(0);
  const statusRef = useRef<LiveStatus>('connecting');
  const voiceNameRef = useRef(voiceName);

  // Single unified native-rate AudioContext (fixes iOS Safari dual-AudioContext drop/silence)
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const inputAnalyserRef = useRef<AnalyserNode | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const keepaliveAudioElRef = useRef<HTMLAudioElement | null>(null);
  const activeAudioSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const nextStartTimeRef = useRef<number>(0);

  const wakeLockSentinelRef = useRef<any>(null);
  const wakeLockDesiredRef = useRef<boolean>(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const pingIntervalRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const animFrameRef = useRef<number | null>(null);

  // Accumulators for current turn transcription/sources/actions saved to chat
  const turnUserTextRef = useRef('');
  const turnModelTextRef = useRef('');
  const turnSourcesRef = useRef<LiveWebSource[]>([]);
  const turnActionsRef = useRef<LiveExecutedAction[]>([]);
  const recentHistoryRecapRef = useRef<string[]>([]);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    voiceNameRef.current = voiceName;
    try {
      localStorage.setItem('loca_skywalker_live_voice', voiceName);
    } catch {}
  }, [voiceName]);

  // Pure ref-based helpers (stable identities forever — never trigger effect re-runs)
  const flushTurnToChat = () => {
    const uText = turnUserTextRef.current.trim();
    const mText = turnModelTextRef.current.trim();
    const srcs = [...turnSourcesRef.current];
    const acts = [...turnActionsRef.current];

    if (uText || mText || acts.length > 0) {
      if (uText) recentHistoryRecapRef.current.push(`Usuário: ${uText}`);
      if (mText) recentHistoryRecapRef.current.push(`Skywalker: ${mText}`);
      if (recentHistoryRecapRef.current.length > 8) {
        recentHistoryRecapRef.current = recentHistoryRecapRef.current.slice(-8);
      }

      try {
        onCommitTurnToChatRef.current({
          userText: uText,
          modelText: mText,
          sources: srcs.length > 0 ? srcs : undefined,
          executedActions: acts.length > 0 ? acts : undefined,
        });
      } catch (err) {
        console.error('[Skywalker Live Commit Turn Error]:', err);
      }
    }

    turnUserTextRef.current = '';
    turnModelTextRef.current = '';
    turnSourcesRef.current = [];
    turnActionsRef.current = [];
  };

  const clearAudioPlaybackQueue = () => {
    for (const src of activeAudioSourcesRef.current) {
      try {
        src.stop();
        src.disconnect();
      } catch {}
    }
    activeAudioSourcesRef.current = [];
    if (audioCtxRef.current) {
      nextStartTimeRef.current = audioCtxRef.current.currentTime;
    } else {
      nextStartTimeRef.current = 0;
    }
  };

  const resumeAudioIfNeeded = () => {
    const ctx = audioCtxRef.current;
    if (ctx && ctx.state !== 'running' && ctx.state !== 'closed') {
      ctx
        .resume()
        .then(() => {
          if (ctx.state === 'running') setNeedsAudioTap(false);
        })
        .catch(() => {});
    }
    if (keepaliveAudioElRef.current && keepaliveAudioElRef.current.paused) {
      keepaliveAudioElRef.current.play().catch(() => {});
    }
  };

  const acquireWakeLock = async (): Promise<boolean> => {
    try {
      const nav: any = navigator;
      if (!nav.wakeLock || !nav.wakeLock.request) return false;
      if (wakeLockSentinelRef.current) return true;
      const sentinel = await nav.wakeLock.request('screen');
      wakeLockSentinelRef.current = sentinel;
      setWakeLockActive(true);
      sentinel.addEventListener?.('release', () => {
        wakeLockSentinelRef.current = null;
        setWakeLockActive(false);
      });
      return true;
    } catch {
      setWakeLockActive(false);
      return false;
    }
  };

  const releaseWakeLock = async () => {
    try {
      if (wakeLockSentinelRef.current) {
        await wakeLockSentinelRef.current.release();
        wakeLockSentinelRef.current = null;
      }
    } catch {}
    setWakeLockActive(false);
  };

  const toggleWakeLock = async () => {
    resumeAudioIfNeeded();
    if (wakeLockActive) {
      wakeLockDesiredRef.current = false;
      await releaseWakeLock();
      showNotificationRef.current(
        'Bloqueio de tela liberado (áudio em segundo plano continua ativo).',
        'info'
      );
    } else {
      wakeLockDesiredRef.current = true;
      const ok = await acquireWakeLock();
      if (ok) {
        showNotificationRef.current('Tela mantida ativa durante a conversa ao vivo.', 'success');
      } else {
        showNotificationRef.current(
          'Seu navegador não suporta Wake Lock; usando sessão de áudio em segundo plano.',
          'info'
        );
      }
    }
  };

  const setupMediaSession = (onStopCallback: () => void) => {
    try {
      if (!('mediaSession' in navigator)) return;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: 'Skywalker ao Vivo',
        artist: 'Eletroflow • Gestor IA',
        album: 'Conversa por Voz em Tempo Real',
        artwork: [
          { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png' },
        ],
      });
      navigator.mediaSession.playbackState = 'playing';
      navigator.mediaSession.setActionHandler('pause', () => {
        setIsMuted(true);
        navigator.mediaSession.playbackState = 'paused';
      });
      navigator.mediaSession.setActionHandler('play', () => {
        setIsMuted(false);
        resumeAudioIfNeeded();
        navigator.mediaSession.playbackState = 'playing';
      });
      navigator.mediaSession.setActionHandler('stop', () => {
        onStopCallback();
      });
    } catch {}
  };

  const clearMediaSession = () => {
    try {
      if (!('mediaSession' in navigator)) return;
      navigator.mediaSession.playbackState = 'none';
      navigator.mediaSession.setActionHandler('pause', null);
      navigator.mediaSession.setActionHandler('play', null);
      navigator.mediaSession.setActionHandler('stop', null);
    } catch {}
  };

  // Schedule 24kHz PCM chunk gaplessly into the unified native-rate AudioContext
  const enqueueOutputAudio = (base64Pcm: string) => {
    const ctx = audioCtxRef.current;
    if (!ctx || ctx.state === 'closed') return;

    if (ctx.state !== 'running') {
      ctx
        .resume()
        .then(() => {
          if (ctx.state === 'running') setNeedsAudioTap(false);
        })
        .catch(() => {
          setNeedsAudioTap(true);
        });
    }

    const float32 = base64PcmToFloat32(base64Pcm);
    if (float32.length === 0) return;

    // WebAudio natively resamples 24kHz buffers to hardware sample rate (48kHz/44.1kHz on iPhone)
    const audioBuffer = ctx.createBuffer(1, float32.length, 24000);
    audioBuffer.copyToChannel(float32, 0);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;

    if (outputAnalyserRef.current) {
      source.connect(outputAnalyserRef.current);
    } else {
      source.connect(ctx.destination);
    }

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.02, nextStartTimeRef.current);
    source.start(startAt);
    nextStartTimeRef.current = startAt + audioBuffer.duration;

    activeAudioSourcesRef.current.push(source);
    setStatus('speaking');
    setStatusDetail('Skywalker respondendo...');

    source.onended = () => {
      activeAudioSourcesRef.current = activeAudioSourcesRef.current.filter((s) => s !== source);
      if (activeAudioSourcesRef.current.length === 0 && statusRef.current === 'speaking') {
        setStatus('listening');
        setStatusDetail('Ouvindo você...');
      }
    };
  };

  const detachAndCloseSocket = (sock: WebSocket | null) => {
    if (!sock) return;
    sock.onopen = null;
    sock.onmessage = null;
    sock.onclose = null;
    sock.onerror = null;
    try {
      if (sock.readyState === WebSocket.OPEN || sock.readyState === WebSocket.CONNECTING) {
        sock.close(1000, 'client_replace');
      }
    } catch {}
  };

  // Connect / reconnect WebSocket cleanly without stale onclose storms
  const connectWebSocketRef = useRef<(isReconnect?: boolean, resetAttempts?: boolean) => void>(
    () => {}
  );

  connectWebSocketRef.current = (isReconnect = false, resetAttempts = false) => {
    if (isClosingIntentionallyRef.current) return;

    if (resetAttempts) {
      reconnectAttemptsRef.current = 0;
    }

    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (pingIntervalRef.current) {
      window.clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }

    // Detach old socket handlers BEFORE closing so old onclose NEVER kills the new connection!
    if (wsRef.current) {
      detachAndCloseSocket(wsRef.current);
      wsRef.current = null;
    }
    isLiveReadyRef.current = false;

    setStatus(isReconnect ? 'reconnecting' : 'connecting');
    setStatusDetail(
      isReconnect ? 'Reconectando sessão ao vivo...' : 'Conectando ao Skywalker ao Vivo...'
    );
    setErrorMessage(null);

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/api/gestor-ia/live`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    const scheduleReconnect = (reasonText: string) => {
      if (isClosingIntentionallyRef.current || wsRef.current !== ws) return;

      const attempt = reconnectAttemptsRef.current + 1;
      reconnectAttemptsRef.current = attempt;

      if (attempt > 5) {
        setStatus('error');
        setStatusDetail('Conexão instável no dispositivo');
        setErrorMessage(
          `${reasonText} Toque em "Tentar reconectar agora" para retomar a chamada.`
        );
        return;
      }

      const delayMs = Math.min(8000, 1500 * Math.pow(1.6, attempt - 1));
      setStatus('reconnecting');
      setStatusDetail(`Reconectando (${attempt}/5)...`);

      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = window.setTimeout(() => {
        if (!isClosingIntentionallyRef.current) {
          connectWebSocketRef.current(true, false);
        }
      }, delayMs);
    };

    ws.onopen = () => {
      if (wsRef.current !== ws || isClosingIntentionallyRef.current) return;
      try {
        ws.send(
          JSON.stringify({
            type: 'init',
            voiceName: voiceNameRef.current,
            liveData: trimLiveDataForWs(liveDataRef.current),
            recentContext: recentHistoryRecapRef.current.join('\n'),
          })
        );
      } catch (err) {
        console.error('[Skywalker Live Send Init Error]:', err);
      }

      if (pingIntervalRef.current) window.clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = window.setInterval(() => {
        if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify({ type: 'ping' }));
          } catch {}
        }
      }, 15000);
    };

    ws.onmessage = (event) => {
      if (wsRef.current !== ws || isClosingIntentionallyRef.current) return;

      let msg: any;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'ping') {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify({ type: 'pong' }));
          } catch {}
        }
        return;
      }

      if (msg.type === 'pong') return;

      if (msg.type === 'ready') {
        isLiveReadyRef.current = true;
        reconnectAttemptsRef.current = 0;
        setErrorMessage(null);
        setStatus('listening');
        setStatusDetail('Skywalker ao vivo — pode falar!');
        return;
      }

      if (msg.type === 'audio' && msg.data) {
        enqueueOutputAudio(msg.data);
        return;
      }

      if (msg.type === 'interrupted') {
        clearAudioPlaybackQueue();
        setStatus('listening');
        setStatusDetail('Ouvindo você...');
        return;
      }

      if (msg.type === 'input_transcript' && msg.text) {
        turnUserTextRef.current += msg.text;
        setUserCaption(turnUserTextRef.current.trim());
        return;
      }

      if (msg.type === 'output_transcript' && msg.text) {
        turnModelTextRef.current += msg.text;
        setModelCaption(turnModelTextRef.current.trim());
        return;
      }

      if (msg.type === 'status' && msg.text) {
        setStatus(msg.searchingWeb ? 'searching_web' : 'thinking');
        setStatusDetail(msg.text);
        return;
      }

      if (msg.type === 'sources' && Array.isArray(msg.sources)) {
        const merged = new Map<string, LiveWebSource>();
        for (const s of [...turnSourcesRef.current, ...msg.sources]) {
          if (s?.url) merged.set(s.url, { url: s.url, title: s.title || s.url });
        }
        const arr = Array.from(merged.values());
        turnSourcesRef.current = arr;
        setLiveSources(arr);
        return;
      }

      if (msg.type === 'confirmation_request' && msg.confirmation) {
        setPendingConfirmation(msg.confirmation);
        return;
      }

      if (msg.type === 'confirmation_cleared') {
        setPendingConfirmation(null);
        return;
      }

      if (msg.type === 'execute_action' && msg.name) {
        setPendingConfirmation(null);
        try {
          onExecuteLiveActionRef.current(msg.name, msg.args || {});
          turnActionsRef.current.push({
            name: msg.name,
            args: msg.args || {},
            summary: msg.summary || msg.name,
          });
          showNotificationRef.current(
            `✓ Confirmado por voz: ${msg.summary || msg.name}`,
            'success'
          );
        } catch (err) {
          console.error('[Live Execute Action Error]:', err);
        }
        return;
      }

      if (msg.type === 'turn_complete') {
        flushTurnToChat();
        if (activeAudioSourcesRef.current.length === 0) {
          setStatus('listening');
          setStatusDetail('Ouvindo você...');
        }
        return;
      }

      if (msg.type === 'session_closed') {
        isLiveReadyRef.current = false;
        const reasonDetail = msg.reason ? ` (${msg.reason})` : '';
        scheduleReconnect(`Sessão de voz encerrada pelo servidor${reasonDetail}.`);
        return;
      }

      if (msg.type === 'error') {
        isLiveReadyRef.current = false;
        setErrorMessage(msg.message || 'Erro na conexão de voz ao vivo.');
        setStatus('error');
        setStatusDetail('Falha na sessão de voz');
        if (msg.fatal) {
          reconnectAttemptsRef.current = 99;
        }
      }
    };

    ws.onclose = () => {
      // Ignore stale socket close events!
      if (wsRef.current !== ws) return;

      isLiveReadyRef.current = false;
      if (pingIntervalRef.current) {
        window.clearInterval(pingIntervalRef.current);
        pingIntervalRef.current = null;
      }

      if (!isClosingIntentionallyRef.current) {
        scheduleReconnect('Conexão de rede interrompida.');
      }
    };

    ws.onerror = () => {
      // Handled cleanly by ws.onclose with backoff
    };
  };

  // Full teardown (only called on unmount / user close)
  const teardownAll = () => {
    isClosingIntentionallyRef.current = true;
    isLiveReadyRef.current = false;
    flushTurnToChat();
    clearAudioPlaybackQueue();
    clearMediaSession();
    releaseWakeLock();

    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (pingIntervalRef.current) {
      window.clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }
    if (wsRef.current) {
      detachAndCloseSocket(wsRef.current);
      wsRef.current = null;
    }
    if (processorRef.current) {
      try {
        processorRef.current.onaudioprocess = null;
        processorRef.current.disconnect();
      } catch {}
      processorRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (audioCtxRef.current) {
      const ctxToClose = audioCtxRef.current;
      audioCtxRef.current = null;
      if (gestureUnlockedAudioCtx === ctxToClose) {
        gestureUnlockedAudioCtx = null;
      }
      ctxToClose.close().catch(() => {});
    }
    inputAnalyserRef.current = null;
    outputAnalyserRef.current = null;

    if (keepaliveAudioElRef.current) {
      try {
        keepaliveAudioElRef.current.pause();
      } catch {}
    }
  };

  const handleEndSession = () => {
    teardownAll();
    onCloseRef.current();
  };

  // Boot audio pipeline + WebSocket ONLY when `isOpen` flips to true (ZERO unstable dependencies!)
  useEffect(() => {
    if (!isOpen) return;

    isClosingIntentionallyRef.current = false;
    isLiveReadyRef.current = false;
    reconnectAttemptsRef.current = 0;
    setSessionSeconds(0);
    setUserCaption('');
    setModelCaption('');
    setLiveSources([]);
    setPendingConfirmation(null);
    setErrorMessage(null);
    setIsMuted(false);
    setAmoledDim(false);
    setNeedsAudioTap(false);

    const timer = window.setInterval(() => {
      setSessionSeconds((s) => s + 1);
    }, 1000);

    const boot = async () => {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw Object.assign(new Error('Microfone indisponível'), { name: 'NotSupportedError' });
        }

        // 1. Reuse gesture-unlocked native-rate AudioContext (or create one at native hardware rate)
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        const audioCtx =
          gestureUnlockedAudioCtx && gestureUnlockedAudioCtx.state !== 'closed'
            ? gestureUnlockedAudioCtx
            : new AudioCtx();
        audioCtxRef.current = audioCtx;
        nextStartTimeRef.current = audioCtx.currentTime;

        audioCtx.onstatechange = () => {
          if (isClosingIntentionallyRef.current) return;
          const st = audioCtx.state as string;
          if (st === 'running') {
            setNeedsAudioTap(false);
          } else if (st === 'suspended' || st === 'interrupted') {
            audioCtx.resume().catch(() => {
              setNeedsAudioTap(true);
            });
          }
        };

        if (audioCtx.state !== 'running') {
          try {
            await audioCtx.resume();
          } catch {}
        }
        if (audioCtx.state !== 'running') {
          setNeedsAudioTap(true);
        }

        // 2. Output chain connected DIRECTLY to audioCtx.destination (reliable loud speaker/Bluetooth on iPhone!)
        const outAnalyser = audioCtx.createAnalyser();
        outAnalyser.fftSize = 256;
        outAnalyser.connect(audioCtx.destination);
        outputAnalyserRef.current = outAnalyser;

        // Start subtle silent WAV keepalive loop on non-hidden <audio> element for iOS lock-screen Media Session
        if (keepaliveAudioElRef.current) {
          keepaliveAudioElRef.current.volume = 0.01;
          keepaliveAudioElRef.current.play().catch(() => {});
        }

        // 3. Capture microphone with iOS/AirPods-safe fallback
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        }

        if (isClosingIntentionallyRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        mediaStreamRef.current = stream;

        // Re-resume AudioContext after iOS mic permission sheet closes (iOS often pauses AudioContext during permission prompt)
        if (audioCtx.state !== 'running') {
          audioCtx
            .resume()
            .then(() => {
              if (audioCtx.state === 'running') setNeedsAudioTap(false);
            })
            .catch(() => {
              setNeedsAudioTap(true);
            });
        }

        const micSource = audioCtx.createMediaStreamSource(stream);
        const inAnalyser = audioCtx.createAnalyser();
        inAnalyser.fftSize = 256;
        inputAnalyserRef.current = inAnalyser;

        const processor = audioCtx.createScriptProcessor(4096, 1, 1);
        processorRef.current = processor;

        micSource.connect(inAnalyser);
        inAnalyser.connect(processor);

        // Zero-gain sink keeps ScriptProcessorNode active on iOS Safari without mic feedback echo
        const silentMicSink = audioCtx.createGain();
        silentMicSink.gain.value = 0;
        processor.connect(silentMicSink);
        silentMicSink.connect(audioCtx.destination);

        processor.onaudioprocess = (e) => {
          if (isMutedRef.current || isClosingIntentionallyRef.current || !isLiveReadyRef.current) {
            return;
          }
          const ws = wsRef.current;
          if (!ws || ws.readyState !== WebSocket.OPEN) return;
          // Avoid backpressure flooding on slow cellular networks
          if (ws.bufferedAmount > 256 * 1024) return;
          const channelData = e.inputBuffer.getChannelData(0);
          const base64 = float32To16kPcmBase64(channelData, audioCtx.sampleRate);
          try {
            ws.send(JSON.stringify({ type: 'audio', data: base64 }));
          } catch {}
        };

        // 4. Activate Media Session & Wake Lock on mobile
        setupMediaSession(() => handleEndSession());
        const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
        if (isMobile) {
          wakeLockDesiredRef.current = true;
          acquireWakeLock();
        }

        // 5. Connect WebSocket to Gemini Live Bridge
        connectWebSocketRef.current(false, true);
      } catch (err: any) {
        console.error('[Skywalker Live Boot Error]:', err);
        setStatus('error');
        setErrorMessage(
          err?.name === 'NotAllowedError'
            ? 'Permissão de microfone negada. Em Ajustes do Safari/iPhone, libere o acesso ao microfone para este site.'
            : err?.name === 'NotSupportedError'
            ? 'Microfone indisponível neste contexto. Abra o app em HTTPS no Safari ou Chrome.'
            : 'Não foi possível iniciar o áudio do microfone neste dispositivo.'
        );
      }
    };

    boot();

    // Mobile lock/unlock & network recovery listener (ONLY reconnects if socket is actually CLOSED)
    const handleVisibilityOrWake = () => {
      if (isClosingIntentionallyRef.current) return;
      resumeAudioIfNeeded();

      if (document.visibilityState === 'visible') {
        if (wakeLockDesiredRef.current) {
          acquireWakeLock();
        }
        const ws = wsRef.current;
        // CRITICAL: Never kill a CONNECTING or OPEN socket on iOS permission/notification visibility flips!
        if (!ws || ws.readyState === WebSocket.CLOSED) {
          connectWebSocketRef.current(true, true);
        }
      }
    };

    const handleOnline = () => {
      if (isClosingIntentionallyRef.current) return;
      const ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSED) {
        connectWebSocketRef.current(true, true);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityOrWake);
    window.addEventListener('pageshow', handleVisibilityOrWake);
    window.addEventListener('online', handleOnline);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityOrWake);
      window.removeEventListener('pageshow', handleVisibilityOrWake);
      window.removeEventListener('online', handleOnline);
      teardownAll();
    };
  }, [isOpen]);

  // 60 FPS Gemini Live-inspired organic audio visualizer canvas
  useEffect(() => {
    if (!isOpen) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const inData = new Uint8Array(128);
    const outData = new Uint8Array(128);
    let phase = 0;

    const draw = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const size = 280;
      if (canvas.width !== size * dpr) {
        canvas.width = size * dpr;
        canvas.height = size * dpr;
      }
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, size, size);

      let micLevel = 0;
      if (inputAnalyserRef.current && !isMutedRef.current) {
        inputAnalyserRef.current.getByteTimeDomainData(inData);
        let sum = 0;
        for (let i = 0; i < inData.length; i++) {
          const v = (inData[i] - 128) / 128;
          sum += v * v;
        }
        micLevel = Math.min(1, Math.sqrt(sum / inData.length) * 4.5);
      }

      let aiLevel = 0;
      if (outputAnalyserRef.current) {
        outputAnalyserRef.current.getByteTimeDomainData(outData);
        let sum = 0;
        for (let i = 0; i < outData.length; i++) {
          const v = (outData[i] - 128) / 128;
          sum += v * v;
        }
        aiLevel = Math.min(1, Math.sqrt(sum / outData.length) * 4.2);
      }

      const st = statusRef.current;
      const energy = st === 'speaking' ? Math.max(0.25, aiLevel) : Math.max(0.08, micLevel);
      phase += st === 'thinking' || st === 'searching_web' ? 0.075 : 0.025 + energy * 0.04;

      const cx = size / 2;
      const cy = size / 2;
      const baseRadius = 64 + energy * 24;

      let c1 = '#10B981';
      let c2 = '#06B6D4';
      let c3 = '#3B82F6';
      if (isMutedRef.current) {
        c1 = '#F59E0B';
        c2 = '#D97706';
        c3 = '#78350F';
      } else if (st === 'searching_web') {
        c1 = '#38BDF8';
        c2 = '#6366F1';
        c3 = '#06B6D4';
      } else if (st === 'thinking' || st === 'connecting' || st === 'reconnecting') {
        c1 = '#06B6D4';
        c2 = '#8B5CF6';
        c3 = '#3B82F6';
      } else if (st === 'error') {
        c1 = '#F43F5E';
        c2 = '#E11D48';
        c3 = '#881337';
      }

      const haloGrad = ctx.createRadialGradient(
        cx,
        cy,
        baseRadius * 0.4,
        cx,
        cy,
        baseRadius * 1.95
      );
      haloGrad.addColorStop(0, `${c2}44`);
      haloGrad.addColorStop(0.55, `${c3}18`);
      haloGrad.addColorStop(1, 'rgba(7, 11, 20, 0)');
      ctx.fillStyle = haloGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, baseRadius * 1.95, 0, Math.PI * 2);
      ctx.fill();

      for (let layer = 0; layer < 3; layer++) {
        ctx.beginPath();
        const points = 72;
        const layerRadius = baseRadius + layer * 10;
        const amp = (4 + energy * 16) * (layer === 0 ? 1 : layer === 1 ? 0.75 : 0.5);
        for (let i = 0; i <= points; i++) {
          const angle = (i / points) * Math.PI * 2;
          const wave =
            Math.sin(angle * (3 + layer) + phase * (1.2 + layer * 0.4)) * amp +
            Math.cos(angle * (5 - layer) - phase * 0.9) * (amp * 0.45);
          const r = layerRadius + wave;
          const x = cx + Math.cos(angle) * r;
          const y = cy + Math.sin(angle) * r;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.strokeStyle = layer === 0 ? `${c1}CC` : layer === 1 ? `${c2}80` : `${c3}45`;
        ctx.lineWidth = layer === 0 ? 2.5 : 1.5;
        ctx.stroke();
      }

      const coreGrad = ctx.createRadialGradient(
        cx - baseRadius * 0.28,
        cy - baseRadius * 0.28,
        6,
        cx,
        cy,
        baseRadius
      );
      coreGrad.addColorStop(0, '#FFFFFF');
      coreGrad.addColorStop(0.28, c2);
      coreGrad.addColorStop(0.7, c1);
      coreGrad.addColorStop(1, `${c3}CC`);
      ctx.fillStyle = coreGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, baseRadius * 0.78, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
      animFrameRef.current = window.requestAnimationFrame(draw);
    };

    animFrameRef.current = window.requestAnimationFrame(draw);
    return () => {
      if (animFrameRef.current) window.cancelAnimationFrame(animFrameRef.current);
    };
  }, [isOpen]);

  const handleVoiceChange = (newVoice: string) => {
    resumeAudioIfNeeded();
    setVoiceName(newVoice);
    voiceNameRef.current = newVoice;
    if (isOpen) {
      connectWebSocketRef.current(true, true);
    }
  };

  const handleConfirmButton = (approved: boolean) => {
    resumeAudioIfNeeded();
    if (!pendingConfirmation) return;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'confirm_action',
          confirmationId: pendingConfirmation.id,
          approved,
        })
      );
    }
    setPendingConfirmation(null);
  };

  if (!isOpen) return null;

  const formattedDuration = `${String(Math.floor(sessionSeconds / 60)).padStart(2, '0')}:${String(
    sessionSeconds % 60
  ).padStart(2, '0')}`;

  return (
    <div
      onClick={resumeAudioIfNeeded}
      className={`fixed inset-0 h-[100dvh] z-50 flex flex-col justify-between transition-colors duration-300 select-none ${
        amoledDim
          ? 'bg-black text-slate-500'
          : 'bg-[radial-gradient(ellipse_at_top,_#0D1B2A_0%,_#070B14_65%,_#04070D_100%)] text-white'
      }`}
    >
      {/* Non-display-none silent WAV loop keeps iOS Media Session alive on lock screen without breaking WebAudio */}
      <audio
        ref={keepaliveAudioElRef}
        src={SILENT_KEEPALIVE_WAV}
        loop
        playsInline
        preload="auto"
        className="fixed w-px h-px opacity-0 pointer-events-none"
      />

      {/* AMOLED Pocket/Dash Dim Tap Overlay */}
      {amoledDim && (
        <div
          onClick={() => {
            resumeAudioIfNeeded();
            setAmoledDim(false);
          }}
          className="fixed inset-0 z-60 bg-black/95 flex flex-col items-center justify-center gap-4 p-6 text-center cursor-pointer"
        >
          <div className="h-3 w-3 rounded-full bg-emerald-500/70 animate-pulse" />
          <p className="text-sm font-medium text-slate-400">
            Skywalker ao Vivo ativo ({formattedDuration})
          </p>
          <p className="text-xs text-slate-600 max-w-xs">
            Modo econômico AMOLED ativado para manter microfone e áudio contínuos no celular. Toque em qualquer lugar para iluminar.
          </p>
        </div>
      )}

      {/* TOP BAR */}
      <div className="flex items-center justify-between px-4 sm:px-6 pt-[max(1rem,env(safe-area-inset-top))] pb-2 shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-9 rounded-full bg-gradient-to-tr from-emerald-500 via-cyan-500 to-blue-600 flex items-center justify-center shadow-lg shadow-cyan-500/20">
            <Sparkles className="h-4 w-4 text-white" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-display font-bold text-sm sm:text-base tracking-tight text-white">
                Skywalker Live
              </span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                {formattedDuration}
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              Voz em tempo real • Dados Eletroflow + Web
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={voiceName}
            onChange={(e) => handleVoiceChange(e.target.value)}
            aria-label="Selecionar voz do Skywalker"
            className="text-[11px] sm:text-xs bg-slate-900/90 text-slate-200 border border-slate-700/80 rounded-lg px-2 py-1.5 focus:outline-none focus:border-cyan-500 cursor-pointer max-w-[115px] sm:max-w-none"
          >
            {VOICE_OPTIONS.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setAmoledDim(true)}
            title="Modo Escuro AMOLED (economiza bateria mantendo o microfone ativo no celular)"
            className="p-2 rounded-full bg-slate-900/80 hover:bg-slate-800 border border-slate-700/70 text-slate-300 hover:text-cyan-300 transition-colors cursor-pointer"
          >
            <Moon className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={handleEndSession}
            title="Fechar e salvar transcrição no chat"
            className="p-2 rounded-full bg-slate-900/80 hover:bg-slate-800 border border-slate-700/70 text-slate-300 hover:text-white transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* CENTER IMMERSIVE GEMINI LIVE ORB & CAPTIONS */}
      <div className="flex-1 flex flex-col items-center justify-center px-5 py-2 overflow-hidden min-h-0">
        {needsAudioTap && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              resumeAudioIfNeeded();
            }}
            className="mb-3 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-2 shadow-lg shadow-emerald-600/30 cursor-pointer animate-pulse"
          >
            <Volume2 className="h-4 w-4" />
            <span>Toque aqui para liberar o áudio no iPhone</span>
          </button>
        )}

        <div className="relative flex items-center justify-center">
          <canvas
            ref={canvasRef}
            className="w-[220px] h-[220px] sm:w-[280px] sm:h-[280px]"
          />
          {status === 'connecting' || status === 'reconnecting' ? (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <Loader2 className="h-7 w-7 text-white/90 animate-spin" />
            </div>
          ) : status === 'searching_web' ? (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <Globe className="h-7 w-7 text-white/95 animate-pulse" />
            </div>
          ) : isMuted ? (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <MicOff className="h-7 w-7 text-amber-200" />
            </div>
          ) : null}
        </div>

        {/* Live status subtitle */}
        <div className="mt-2 flex flex-col items-center gap-1.5 text-center">
          <p className="text-sm sm:text-base font-medium text-slate-100 tracking-tight">
            {isMuted ? 'Microfone silenciado' : statusDetail}
          </p>
          <p className="text-[11px] text-slate-400">
            {status === 'speaking'
              ? 'Você pode interromper falando a qualquer momento'
              : wakeLockActive
              ? 'Tela ativa + áudio em segundo plano protegidos'
              : 'Áudio contínuo pronto para celular e tela bloqueada'}
          </p>
        </div>

        {/* Error banner with instant retry */}
        {errorMessage && (
          <div className="mt-4 max-w-md w-full p-3.5 rounded-2xl bg-rose-950/70 border border-rose-500/50 text-center space-y-2">
            <div className="flex items-center justify-center gap-2 text-rose-200 text-xs font-medium">
              <WifiOff className="h-4 w-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                resumeAudioIfNeeded();
                connectWebSocketRef.current(true, true);
              }}
              className="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              Tentar reconectar agora
            </button>
          </div>
        )}

        {/* Pending Write Action Confirmation Card */}
        {pendingConfirmation && (
          <div className="mt-4 max-w-lg w-full p-4 rounded-2xl bg-slate-900/95 border border-amber-500/50 shadow-2xl space-y-3 animate-fade-in">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-xs font-bold uppercase tracking-wider text-amber-300">
                  Confirmação Necessária
                </p>
                <p className="text-sm text-white font-medium mt-0.5 leading-snug">
                  {pendingConfirmation.summary}
                </p>
                <p className="text-[11px] text-slate-400 mt-1">
                  Diga &ldquo;pode confirmar&rdquo; ou toque abaixo para gravar no Eletroflow.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => handleConfirmButton(false)}
                className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <X className="h-3.5 w-3.5" />
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => handleConfirmButton(true)}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors shadow-md"
              >
                <Check className="h-3.5 w-3.5" />
                Confirmar Ação
              </button>
            </div>
          </div>
        )}

        {/* Toggleable Live Captions & Cited Web Sources */}
        {showCaptions && (userCaption || modelCaption || liveSources.length > 0) && (
          <div className="mt-4 max-w-2xl w-full max-h-36 overflow-y-auto px-4 py-3 rounded-2xl bg-slate-900/70 border border-slate-800/80 backdrop-blur-md space-y-2 text-left">
            {userCaption && (
              <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                <span className="font-semibold text-cyan-400 mr-1.5">Você:</span>
                {userCaption}
              </p>
            )}
            {modelCaption && (
              <p className="text-xs sm:text-sm text-slate-100 leading-relaxed">
                <span className="font-semibold text-emerald-400 mr-1.5">Skywalker:</span>
                {modelCaption}
              </p>
            )}
            {liveSources.length > 0 && (
              <div className="pt-1.5 border-t border-slate-800 flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] font-mono text-sky-400 flex items-center gap-1">
                  <Globe className="h-3 w-3" /> Fontes Web:
                </span>
                {liveSources.slice(0, 4).map((src, idx) => (
                  <a
                    key={idx}
                    href={src.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-800/90 hover:bg-sky-950 text-[10px] text-sky-300 border border-sky-500/30 truncate max-w-[200px]"
                  >
                    <span className="truncate">{src.title}</span>
                    <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                  </a>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* BOTTOM ERGONOMIC CONTROLS (56px+ touch targets with iOS safe-area bottom inset) */}
      <div className="px-4 pb-[max(1.75rem,env(safe-area-inset-bottom))] pt-3 flex flex-col items-center gap-3 shrink-0">
        <div className="flex items-center justify-center gap-4 sm:gap-6">
          {/* Mute / Unmute */}
          <button
            type="button"
            onClick={() => {
              resumeAudioIfNeeded();
              setIsMuted((m) => !m);
            }}
            title={isMuted ? 'Ativar microfone' : 'Silenciar microfone'}
            className={`h-14 w-14 sm:h-15 sm:w-15 rounded-full flex items-center justify-center transition-all cursor-pointer active:scale-95 border ${
              isMuted
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/60 hover:bg-amber-500/30'
                : 'bg-slate-900/90 text-white border-slate-700 hover:bg-slate-800'
            }`}
          >
            {isMuted ? <MicOff className="h-6 w-6" /> : <Mic className="h-6 w-6" />}
          </button>

          {/* Toggle Captions */}
          <button
            type="button"
            onClick={() => setShowCaptions((c) => !c)}
            title={showCaptions ? 'Ocultar legendas' : 'Mostrar legendas ao vivo'}
            className={`h-14 w-14 sm:h-15 sm:w-15 rounded-full flex items-center justify-center transition-all cursor-pointer active:scale-95 border ${
              showCaptions
                ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50 hover:bg-cyan-500/30'
                : 'bg-slate-900/90 text-slate-400 border-slate-700 hover:bg-slate-800'
            }`}
          >
            <Captions className="h-6 w-6" />
          </button>

          {/* Toggle Screen Wake Lock */}
          <button
            type="button"
            onClick={toggleWakeLock}
            title={
              wakeLockActive
                ? 'Tela mantida ativa (toque para liberar)'
                : 'Manter tela ativa durante a conversa (ideal para celular)'
            }
            className={`h-14 w-14 sm:h-15 sm:w-15 rounded-full flex items-center justify-center transition-all cursor-pointer active:scale-95 border ${
              wakeLockActive
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50 hover:bg-emerald-500/30'
                : 'bg-slate-900/90 text-slate-400 border-slate-700 hover:bg-slate-800'
            }`}
          >
            <Sun className="h-6 w-6" />
          </button>

          {/* End Call */}
          <button
            type="button"
            onClick={handleEndSession}
            title="Encerrar Conversa ao Vivo e salvar no chat"
            className="h-14 w-14 sm:h-15 sm:w-15 rounded-full bg-rose-600 hover:bg-rose-500 text-white flex items-center justify-center transition-all cursor-pointer active:scale-95 shadow-lg shadow-rose-600/30"
          >
            <PhoneOff className="h-6 w-6" />
          </button>
        </div>

        <div className="flex items-center gap-4 text-[10px] text-slate-500 font-mono">
          <span>{isMuted ? 'Mudo' : 'Mic Ativo'}</span>
          <span>•</span>
          <span>{showCaptions ? 'Legendas ON' : 'Legendas OFF'}</span>
          <span>•</span>
          <span className="flex items-center gap-1">
            <Volume2 className="h-3 w-3" />
            {wakeLockActive ? 'Tela Ativa' : 'Segundo Plano'}
          </span>
        </div>
      </div>
    </div>
  );
};
