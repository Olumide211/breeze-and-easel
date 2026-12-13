// Reads the photo and plans every stroke off the main thread, so the page never freezes.
importScripts('painter.js');
self.onmessage = (e) => {
  const { rgba, W, H, seed, timing } = e.data;
  try {
    const an = self.HumanPainter.analyze(rgba, W, H, { seed });
    const plan = self.HumanPainter.plan(an, { seed, timing });
    self.postMessage({ ok: true, plan, texture: an.texture });
  } catch (err) {
    self.postMessage({ ok: false, error: String(err && err.message || err) });
  }
};
