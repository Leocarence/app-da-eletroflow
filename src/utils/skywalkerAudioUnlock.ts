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

export function getGestureUnlockedAudioCtx(): AudioContext | null {
  return gestureUnlockedAudioCtx;
}

export function clearGestureUnlockedAudioCtx(ctxToClose: AudioContext): void {
  if (gestureUnlockedAudioCtx === ctxToClose) {
    gestureUnlockedAudioCtx = null;
  }
}
