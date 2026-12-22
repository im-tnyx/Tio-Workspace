// Fence delayed provider/SDK work against a later background transition.
export function foregroundRefresh(start: () => Promise<void>, stop: () => Promise<void>) {
  let active = false;
  let generation = 0;
  let requested = false;
  return {
    enter() { active = true; requested = false; return ++generation; },
    async start(expected: number) {
      if (!active || expected !== generation) return;
      requested = true;
      await start();
      // A newer verified foreground start owns the shared SDK timer now.
      if (!active || !requested) await stop();
    },
    current() { return generation; },
    // Logout invalidates old work without pretending the app went to background.
    invalidate() { requested = false; generation++; return stop(); },
    pause() { active = false; requested = false; generation++; return stop(); },
  };
}
