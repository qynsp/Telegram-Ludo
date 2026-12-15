let audioCtx: AudioContext | null = null;
let muted = false;

export function setSoundMuted(value: boolean) {
  muted = value;
}

export function isSoundMuted(): boolean {
  return muted;
}

function getCtx(): AudioContext | null {
  if (muted || typeof window === 'undefined') return null;
  if (!audioCtx) {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function playTone(freq: number, durationMs = 90, type: OscillatorType = 'sine', volume = 0.06) {
  const ctx = getCtx();
  if (!ctx) return;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    gain.gain.setValueAtTime(volume, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + durationMs / 1000);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + durationMs / 1000);
  } catch {
    // Ignore audio context restriction errors
  }
}

export function playDiceSound() {
  playTone(320, 60, 'triangle', 0.05);
  setTimeout(() => playTone(440, 70, 'triangle', 0.05), 65);
}

export function playMoveSound() {
  playTone(540, 80, 'sine', 0.06);
}

export function playCaptureSound() {
  playTone(660, 80, 'square', 0.05);
  setTimeout(() => playTone(880, 120, 'triangle', 0.06), 80);
}

export function playWinSound() {
  playTone(523.25, 110, 'triangle', 0.07);
  setTimeout(() => playTone(659.25, 110, 'triangle', 0.07), 110);
  setTimeout(() => playTone(783.99, 180, 'triangle', 0.08), 220);
}
