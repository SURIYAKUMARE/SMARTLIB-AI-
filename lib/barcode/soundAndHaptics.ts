/**
 * Plays a clean, pleasant beep via Web Audio API and triggers vibration if enabled.
 * Uses zero external audio assets so it works reliably offline.
 */
export function triggerScanFeedback(options: {
  soundEnabled?: boolean;
  vibrationEnabled?: boolean;
  type?: "success" | "error";
}): void {
  const { soundEnabled = true, vibrationEnabled = true, type = "success" } = options;

  if (vibrationEnabled && typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
    try {
      navigator.vibrate(type === "success" ? 100 : [70, 50, 70]);
    } catch {
      // Ignore vibration errors on unsupported browsers
    }
  }

  if (soundEnabled && typeof window !== "undefined") {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type === "success" ? "sine" : "triangle";
      osc.frequency.setValueAtTime(type === "success" ? 1180 : 320, ctx.currentTime);
      if (type === "success") {
        osc.frequency.setValueAtTime(1480, ctx.currentTime + 0.06);
      }
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.17);
      osc.onended = () => {
        ctx.close().catch(() => {});
      };
    } catch {
      // Ignore Web Audio errors when autoplay/context blocked
    }
  }
}
