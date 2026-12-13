import type { GalaxyShape, GalaxySize } from './types';
import type { UiTheme } from './settingsStorage';

export interface ScreenshotStudioDriver {
  /** Snapshot current user session & switch to an isolated sandbox worker for scripted shots. */
  beginStudioSession: () => Promise<void>;
  /** Dispose sandbox worker and restore the user's exact galaxy, tick, camera, theme & settings. */
  endStudioSession: () => Promise<void>;
  /** Set galaxy size & shape in the sandbox worker and reset with a deterministic seed. */
  prepareLocalGalaxy: (size: GalaxySize, shape: GalaxyShape, seed: number) => Promise<void>;
  /** Advance the sandbox simulation by a given number of ticks (for mid/late-game shots). */
  stepTicks: (ticks: number) => Promise<void>;
  /** Apply one of the 3 UI themes ('tactical' | 'atlas' | 'glass'). */
  setTheme: (theme: UiTheme) => void;
  /** Filter map by Empire Lens (1-based empire id, or null to show all). */
  setEmpireLens: (empireId: number | null) => void;
  /** Select a planet by index (opening the inspector) or null to clear selection. */
  selectPlanet: (planetIdx: number | null) => void;
  /** Reset map camera to default centered full-galaxy framing. */
  resetCamera: () => void;
  /** Zoom centered on the galaxy (for tactical close-ups). */
  zoomToCenter: (zoom: number) => void;
  /** Clear current selection & Empire Lens so no beacon/inspector clutters the shot. */
  clearSelection: () => void;
  /** Close all slide-out drawers so they are not visible during capture. */
  closeAllDrawers: () => void;
  /** Open the Replays drawer again when the run finishes. */
  openReplaysDrawer: () => void;
  /** Render the galaxy map synchronously and capture #galaxyCanvas + #overlayCanvas as PNG. */
  captureGalaxyMapPng: () => Promise<Blob | null>;
  /** Open the 3D Star System Orrery for a given planet index. */
  openOrreryForSystem: (planetIdx: number, focusPrimary?: boolean) => Promise<void>;
  /** Capture the active 3D Orrery canvas as PNG. */
  captureOrreryPng: () => Promise<Blob | null>;
  /** Open the System View Bodies tab showing the 3D procedural planet globe. */
  openPlanetGlobeForSystem: (planetIdx: number) => Promise<void>;
  /** Capture the active 3D Planet Globe canvas as PNG. */
  capturePlanetGlobePng: () => Promise<Blob | null>;
  /** If a 3D modal (Orrery, Planet Globe, or Fleet) is open, capture it; otherwise return null. */
  captureActiveModalPng: () => Promise<{ blob: Blob | null; kind: 'orrery' | 'planet' | 'fleet' } | null>;
  /** Close the System View modal. */
  closeSystemView: () => void;
}

export interface ShotRunHelpers {
  captureFullTabOrMap: () => Promise<Blob | null>;
}

export interface ScreenshotShotDef {
  id: string;
  filename: string;
  label: string;
  desc: string;
  /** If true, uses full-tab capture (single browser prompt per batch) to include themed HTML HUD. */
  needsTabCapture?: boolean;
  run: (driver: ScreenshotStudioDriver, helpers: ShotRunHelpers) => Promise<Blob | null>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function triggerPngDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function saveShotPng(blob: Blob, filename: string): Promise<'server' | 'download'> {
  try {
    const res = await fetch(`/__dev/save-screenshot?name=${encodeURIComponent(filename)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: blob,
    });
    if (res.ok) return 'server';
  } catch {
    // Dev endpoint unavailable (e.g. static build) — fall back to browser download
  }
  triggerPngDownload(blob, filename);
  return 'download';
}

/**
 * Optional single-prompt full-tab video capture for UI Theme shots.
 * Opened at most once per batch (only if a `needsTabCapture` shot is selected).
 */
class TabCaptureSession {
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;

  public async start(): Promise<boolean> {
    if (!navigator.mediaDevices?.getDisplayMedia) return false;
    try {
      const constraints: DisplayMediaStreamOptions & { preferCurrentTab?: boolean } = {
        video: { frameRate: 15 },
        audio: false,
        preferCurrentTab: true,
      };
      this.stream = await navigator.mediaDevices.getDisplayMedia(constraints);
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = this.stream;
      await video.play();
      // Wait for real video dimensions
      const t0 = performance.now();
      while ((video.videoWidth === 0 || video.videoHeight === 0) && performance.now() - t0 < 2000) {
        await sleep(40);
      }
      if (video.videoWidth === 0 || video.videoHeight === 0) {
        this.stop();
        return false;
      }
      this.video = video;
      return true;
    } catch {
      this.stop();
      return false;
    }
  }

  public async grabPng(): Promise<Blob | null> {
    if (!this.video || this.video.videoWidth === 0 || this.video.videoHeight === 0) return null;
    await nextFrame();
    await nextFrame();
    const srcW = this.video.videoWidth;
    const srcH = this.video.videoHeight;
    const scale = srcW > 1920 ? 1920 / srcW : 1;
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const ctx = off.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.video, 0, 0, w, h);
    return new Promise((resolve) => off.toBlob((blob) => resolve(blob), 'image/png'));
  }

  public stop(): void {
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
      this.video = null;
    }
  }
}

/**
 * Curated 14-shot catalog (max 16) covering:
 * - 3 astronomical galaxy shapes (Spiral, Elliptical, Irregular)
 * - 4 galaxy sizes (Small, Medium, Huge, Colossal 10k)
 * - 3 colonization phases (Early, Mid-Game, Late-Game)
 * - 3 UI themes mixed across galaxies (Tactical CIC, Celestial Atlas, Astro Glass)
 * - Empire Lens, Tactical Zoom Close-Up, 3D Orrery Overview & Orbit, 3D Planet Globe
 */
export const SCREENSHOT_SHOTS: readonly ScreenshotShotDef[] = [
  {
    id: 'shot-01-spiral-10k-hubble',
    filename: 'shot-01-spiral-10k-hubble.png',
    label: '01 · Spiral 10k · Hubble Showcase',
    desc: 'Colossal (10,000-star) barred spiral with H-II nebula, rusty dust lanes & globular clusters',
    run: async (driver) => {
      driver.closeSystemView();
      driver.clearSelection();
      await driver.prepareLocalGalaxy('colossal', 'spiral', 4242);
      driver.resetCamera();
      await nextFrame();
      await nextFrame();
      return driver.captureGalaxyMapPng();
    },
  },
  {
    id: 'shot-02-elliptical-nucleus',
    filename: 'shot-02-elliptical-nucleus.png',
    label: '02 · Elliptical · Sharp Nucleus',
    desc: 'Huge elliptical galaxy with de Vaucouleurs luminous core & orbiting globular clusters',
    run: async (driver) => {
      driver.closeSystemView();
      driver.clearSelection();
      await driver.prepareLocalGalaxy('huge', 'elliptical', 7319);
      driver.resetCamera();
      await nextFrame();
      await nextFrame();
      return driver.captureGalaxyMapPng();
    },
  },
  {
    id: 'shot-03-irregular-starburst',
    filename: 'shot-03-irregular-starburst.png',
    label: '03 · Irregular · Starburst Clouds',
    desc: 'Huge irregular LMC-style starburst galaxy with tidal lobes & vivid H-II nurseries',
    run: async (driver) => {
      driver.closeSystemView();
      driver.clearSelection();
      await driver.prepareLocalGalaxy('huge', 'irregular', 5188);
      driver.resetCamera();
      await nextFrame();
      await nextFrame();
      return driver.captureGalaxyMapPng();
    },
  },
  {
    id: 'shot-04-spiral-small-early',
    filename: 'shot-04-spiral-small-early.png',
    label: '04 · Spiral Small · Early Phase',
    desc: 'Compact 120-star spiral galaxy at campaign start with initial homeworlds & scanner rings',
    run: async (driver) => {
      driver.closeSystemView();
      driver.clearSelection();
      await driver.prepareLocalGalaxy('small', 'spiral', 2104);
      driver.resetCamera();
      await nextFrame();
      await nextFrame();
      return driver.captureGalaxyMapPng();
    },
  },
  {
    id: 'shot-05-spiral-midgame-war',
    filename: 'shot-05-spiral-midgame-war.png',
    label: '05 · Spiral Medium · Mid-Game',
    desc: 'Mid-game expansion (~220 ticks) with active fleets, wormholes & growing empire borders',
    run: async (driver) => {
      driver.closeSystemView();
      driver.clearSelection();
      await driver.prepareLocalGalaxy('medium', 'spiral', 3307);
      await driver.stepTicks(1800);
      driver.resetCamera();
      await nextFrame();
      await nextFrame();
      return driver.captureGalaxyMapPng();
    },
  },
  {
    id: 'shot-06-spiral-lategame-huge',
    filename: 'shot-06-spiral-lategame-huge.png',
    label: '06 · Spiral Huge · Late-Game War',
    desc: 'Late-game galaxy (~520 ticks) with sprawling empires, Stargate networks & contested fronts',
    run: async (driver) => {
      driver.closeSystemView();
      driver.clearSelection();
      await driver.prepareLocalGalaxy('huge', 'spiral', 8842);
      await driver.stepTicks(4200);
      driver.resetCamera();
      await nextFrame();
      await nextFrame();
      return driver.captureGalaxyMapPng();
    },
  },
  {
    id: 'shot-07-empire-lens',
    filename: 'shot-07-empire-lens.png',
    label: '07 · Empire Lens · Territory Isolation',
    desc: 'Single empire isolated via Empire Lens — hides rival fields & ownership markers cleanly',
    run: async (driver) => {
      driver.closeSystemView();
      driver.clearSelection();
      await driver.prepareLocalGalaxy('huge', 'spiral', 8842);
      await driver.stepTicks(4200);
      driver.setEmpireLens(1);
      driver.resetCamera();
      await nextFrame();
      await nextFrame();
      const blob = await driver.captureGalaxyMapPng();
      driver.setEmpireLens(null);
      return blob;
    },
  },
  {
    id: 'shot-08-tactical-closeup',
    filename: 'shot-08-tactical-closeup.png',
    label: '08 · Tactical Close-Up (Zoom 3.6×)',
    desc: 'Zoomed-in galactic frontier showing #id labels, ownership rings, Stargates & active fleets',
    run: async (driver) => {
      driver.closeSystemView();
      driver.clearSelection();
      await driver.prepareLocalGalaxy('huge', 'spiral', 8842);
      await driver.stepTicks(3600);
      driver.zoomToCenter(3.6);
      await nextFrame();
      await nextFrame();
      return driver.captureGalaxyMapPng();
    },
  },
  {
    id: 'shot-09-theme-tactical',
    filename: 'shot-09-theme-tactical.png',
    label: '09 · Theme: Tactical CIC · Spiral Huge',
    desc: 'Full UI in sharp Tactical CIC command-center theme with active empire pills & inspector',
    needsTabCapture: true,
    run: async (driver, helpers) => {
      driver.closeSystemView();
      driver.clearSelection();
      driver.setTheme('tactical');
      await driver.prepareLocalGalaxy('huge', 'spiral', 8842);
      await driver.stepTicks(300);
      driver.resetCamera();
      driver.selectPlanet(0);
      await sleep(220);
      return helpers.captureFullTabOrMap();
    },
  },
  {
    id: 'shot-10-theme-atlas',
    filename: 'shot-10-theme-atlas.png',
    label: '10 · Theme: Celestial Atlas · Elliptical',
    desc: 'Full UI in warm gold-and-ivory Celestial Atlas observatory theme on an Elliptical galaxy',
    needsTabCapture: true,
    run: async (driver, helpers) => {
      driver.closeSystemView();
      driver.clearSelection();
      driver.setTheme('atlas');
      await driver.prepareLocalGalaxy('large', 'elliptical', 7319);
      await driver.stepTicks(240);
      driver.resetCamera();
      driver.selectPlanet(0);
      await sleep(220);
      return helpers.captureFullTabOrMap();
    },
  },
  {
    id: 'shot-11-theme-glass',
    filename: 'shot-11-theme-glass.png',
    label: '11 · Theme: Astro Glass · Irregular',
    desc: 'Full UI in translucent sapphire Astro Glass theme on a starburst Irregular galaxy',
    needsTabCapture: true,
    run: async (driver, helpers) => {
      driver.closeSystemView();
      driver.clearSelection();
      driver.setTheme('glass');
      await driver.prepareLocalGalaxy('large', 'irregular', 5188);
      await driver.stepTicks(200);
      driver.resetCamera();
      driver.selectPlanet(0);
      await sleep(220);
      return helpers.captureFullTabOrMap();
    },
  },
  {
    id: 'shot-12-orrery-3d-overview',
    filename: 'shot-12-orrery-3d-overview.png',
    label: '12 · 3D Star System Orrery (Overview)',
    desc: 'Interactive 3D system with procedural planets, moons, 3D asteroid & Kuiper belts & comet',
    run: async (driver) => {
      driver.clearSelection();
      await driver.prepareLocalGalaxy('huge', 'spiral', 4242);
      await driver.openOrreryForSystem(0, false);
      await sleep(480);
      await nextFrame();
      await nextFrame();
      const blob = await driver.captureOrreryPng();
      driver.closeSystemView();
      return blob;
    },
  },
  {
    id: 'shot-13-orrery-3d-orbit',
    filename: 'shot-13-orrery-3d-orbit.png',
    label: '13 · 3D Orrery (Primary World Orbit)',
    desc: 'Low-orbit close-up on colonized primary world with Starbase, Stargate, moons & 3D fleets',
    run: async (driver) => {
      driver.clearSelection();
      await driver.prepareLocalGalaxy('medium', 'spiral', 3307);
      await driver.stepTicks(220);
      await driver.openOrreryForSystem(0, true);
      await sleep(520);
      await nextFrame();
      await nextFrame();
      const blob = await driver.captureOrreryPng();
      driver.closeSystemView();
      return blob;
    },
  },
  {
    id: 'shot-14-planet-3d-globe',
    filename: 'shot-14-planet-3d-globe.png',
    label: '14 · Procedural 3D Planet Globe',
    desc: 'High-detail WebGL2 procedural planet with atmospheric scattering, clouds & city lights',
    run: async (driver) => {
      driver.clearSelection();
      await driver.prepareLocalGalaxy('medium', 'spiral', 3307);
      await driver.stepTicks(160);
      await driver.openPlanetGlobeForSystem(0);
      await sleep(320);
      await nextFrame();
      await nextFrame();
      const blob = await driver.capturePlanetGlobePng();
      driver.closeSystemView();
      return blob;
    },
  },
];

export function initScreenshotStudio(driver: ScreenshotStudioDriver): void {
  const listEl = document.getElementById('shotStudioList');
  const statusEl = document.getElementById('shotStudioStatus');
  const btnAll = document.getElementById('btnShotSelectAll') as HTMLButtonElement | null;
  const btnNone = document.getElementById('btnShotSelectNone') as HTMLButtonElement | null;
  const btnRun = document.getElementById('btnShotRun') as HTMLButtonElement | null;
  const btnCustom = document.getElementById('btnShotCustom') as HTMLButtonElement | null;
  const btnOrrerySnap = document.getElementById('btnOrrerySnap') as HTMLButtonElement | null;
  const customNameInput = document.getElementById('shotCustomName') as HTMLInputElement | null;
  const hudEl = document.getElementById('shotStudioHud');
  const hudTextEl = document.getElementById('shotStudioHudText');
  const hudCountEl = document.getElementById('shotStudioHudCount');
  const hudBarEl = document.getElementById('shotStudioHudBar') as HTMLElement | null;
  if (!listEl || !statusEl || !btnRun) return;

  let hudHideTimer: number | null = null;
  const showHud = (text: string, countText: string, pct: number): void => {
    if (!hudEl || !hudTextEl || !hudCountEl || !hudBarEl) return;
    if (hudHideTimer !== null) {
      window.clearTimeout(hudHideTimer);
      hudHideTimer = null;
    }
    hudEl.style.display = 'block';
    hudTextEl.textContent = text;
    hudCountEl.textContent = countText;
    hudBarEl.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  };
  const setHudVisible = (visible: boolean): void => {
    if (hudEl) hudEl.style.display = visible ? 'block' : 'none';
  };
  const hideHudAfter = (ms: number): void => {
    if (!hudEl) return;
    if (hudHideTimer !== null) window.clearTimeout(hudHideTimer);
    hudHideTimer = window.setTimeout(() => {
      hudEl.style.display = 'none';
      hudHideTimer = null;
    }, ms);
  };

  const buildCustomFilename = (kind: string): string => {
    const raw = (customNameInput?.value ?? '').trim();
    if (raw.length > 0) {
      const cleaned = raw
        .toLowerCase()
        .replace(/\.png$/i, '')
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '');
      if (cleaned.length > 0) return `${cleaned}.png`;
    }
    const now = new Date();
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
    return `custom-${kind}-${stamp}.png`;
  };

  listEl.innerHTML = SCREENSHOT_SHOTS.map(
    (shot) => `
      <label class="shot-studio-item" title="${shot.desc} (${shot.filename})">
        <input type="checkbox" data-shot-id="${shot.id}" checked />
        <span class="shot-studio-meta">
          <span class="shot-studio-label">${shot.label}</span>
          <span class="shot-studio-file">${shot.filename}</span>
        </span>
        <span class="shot-studio-date" data-shot-date="${shot.filename}">—</span>
      </label>
    `,
  ).join('');

  const formatShotTimestamp = (mtimeMs: number): string => {
    const d = new Date(mtimeMs);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };

  const refreshShotTimestamps = async (highlightFile?: string): Promise<void> => {
    try {
      const res = await fetch('/__dev/screenshots-meta');
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok?: boolean;
        files?: Record<string, { mtimeMs: number; bytes: number }>;
      };
      const files = data.files ?? {};
      listEl.querySelectorAll<HTMLElement>('[data-shot-date]').forEach((el) => {
        const fname = el.dataset.shotDate ?? '';
        const info = files[fname];
        if (info) {
          el.textContent = formatShotTimestamp(info.mtimeMs);
          const kb =
            info.bytes >= 1024 * 1024
              ? `${(info.bytes / (1024 * 1024)).toFixed(1)} MB`
              : `${Math.round(info.bytes / 1024)} KB`;
          el.title = `Saved: ${new Date(info.mtimeMs).toLocaleString()} (${kb})`;
          el.classList.toggle('fresh', highlightFile === fname);
        } else {
          el.textContent = '—';
          el.title = 'Not captured yet';
          el.classList.remove('fresh');
        }
      });
    } catch {
      // Non-dev build: ignore silently
    }
  };

  void refreshShotTimestamps();
  document.getElementById('tabReplays')?.addEventListener('click', () => {
    void refreshShotTimestamps();
  });

  const getCheckboxes = (): HTMLInputElement[] =>
    Array.from(listEl.querySelectorAll<HTMLInputElement>('input[data-shot-id]'));

  btnAll?.addEventListener('click', () => {
    getCheckboxes().forEach((cb) => {
      cb.checked = true;
    });
  });

  btnNone?.addEventListener('click', () => {
    getCheckboxes().forEach((cb) => {
      cb.checked = false;
    });
  });

  let running = false;

  const captureCustomCurrentView = async (closeDrawersFirst: boolean): Promise<void> => {
    if (running) return;
    running = true;
    btnRun.disabled = true;
    if (btnCustom) btnCustom.disabled = true;
    if (closeDrawersFirst) driver.closeAllDrawers();
    try {
      await nextFrame();
      const modalShot = await driver.captureActiveModalPng();
      const kind = modalShot ? modalShot.kind : 'galaxy';
      const blob = modalShot ? modalShot.blob : await driver.captureGalaxyMapPng();
      if (!blob) {
        showHud('⚠ Snapshot failed (empty frame)', '', 0);
        hideHudAfter(2200);
        return;
      }
      const filename = buildCustomFilename(kind);
      const dest = await saveShotPng(blob, filename);
      const msg =
        dest === 'server'
          ? `✓ Saved docs/screenshots/${filename}`
          : `✓ Downloaded ${filename}`;
      statusEl.textContent = msg;
      showHud(msg, kind.toUpperCase(), 100);
      hideHudAfter(2600);
    } catch (err) {
      console.error('[ScreenshotStudio] custom snapshot failed:', err);
      showHud(`⚠ Snapshot error: ${String(err)}`, '', 0);
      hideHudAfter(2600);
    } finally {
      running = false;
      btnRun.disabled = false;
      if (btnCustom) btnCustom.disabled = false;
    }
  };

  btnCustom?.addEventListener('click', () => {
    void captureCustomCurrentView(true);
  });

  btnOrrerySnap?.addEventListener('click', () => {
    void captureCustomCurrentView(false);
  });

  window.addEventListener('keydown', (e) => {
    if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key !== 'P' && e.key !== 'p') return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    e.preventDefault();
    void captureCustomCurrentView(false);
  });

  btnRun.addEventListener('click', async () => {
    if (running) return;
    const selectedIds = new Set(
      getCheckboxes()
        .filter((cb) => cb.checked)
        .map((cb) => cb.dataset.shotId ?? ''),
    );
    const queue = SCREENSHOT_SHOTS.filter((s) => selectedIds.has(s.id));
    if (queue.length === 0) {
      statusEl.textContent = 'Select at least one shot.';
      return;
    }

    running = true;
    btnRun.disabled = true;
    if (btnCustom) btnCustom.disabled = true;
    statusEl.textContent = `Starting ${queue.length} shot(s)...`;

    // If any selected shot captures the full themed UI, request tab share ONCE up front
    const tabSession = new TabCaptureSession();
    let tabCaptureActive = false;
    if (queue.some((s) => s.needsTabCapture)) {
      statusEl.textContent = 'Select this tab to capture full UI themes...';
      tabCaptureActive = await tabSession.start();
    }

    showHud('📸 Starting Screenshot Studio...', `0 / ${queue.length}`, 2);
    driver.closeAllDrawers();

    const helpers: ShotRunHelpers = {
      captureFullTabOrMap: async () => {
        if (tabCaptureActive) {
          // Briefly hide our progress toast so it never appears inside full-tab UI PNGs
          setHudVisible(false);
          await nextFrame();
          await sleep(180);
          const blob = await tabSession.grabPng();
          setHudVisible(true);
          if (blob) return blob;
        }
        return driver.captureGalaxyMapPng();
      },
    };

    let savedServer = 0;
    let savedDownload = 0;
    let sessionStarted = false;
    try {
      await driver.beginStudioSession();
      sessionStarted = true;
      for (let i = 0; i < queue.length; i++) {
        const shot = queue[i];
        statusEl.textContent = `${i + 1}/${queue.length} · ${shot.label}...`;
        showHud(`📸 ${shot.label}`, `${i + 1} / ${queue.length}`, ((i + 0.35) / queue.length) * 100);
        const blob = await shot.run(driver, helpers);
        if (blob) {
          const dest = await saveShotPng(blob, shot.filename);
          if (dest === 'server') {
            savedServer++;
            void refreshShotTimestamps(shot.filename);
          } else {
            savedDownload++;
            await sleep(320);
          }
          showHud(`✓ ${shot.filename}`, `${i + 1} / ${queue.length}`, ((i + 1) / queue.length) * 100);
        }
      }
      const totalSaved = savedServer + savedDownload;
      const doneMsg =
        savedServer > 0 && savedDownload === 0
          ? `Done: ${totalSaved}/${queue.length} saved to docs/screenshots/`
          : `Done: ${totalSaved}/${queue.length} PNG(s) downloaded.`;
      statusEl.textContent = doneMsg;
      showHud(`✓ ${doneMsg}`, `${totalSaved} / ${queue.length}`, 100);
      hideHudAfter(2800);
    } catch (err) {
      console.error('[ScreenshotStudio] capture failed:', err);
      statusEl.textContent = `Error after ${savedServer + savedDownload}/${queue.length}: ${String(err)}`;
      showHud(`⚠ Capture error`, `${savedServer + savedDownload} / ${queue.length}`, 100);
      hideHudAfter(3000);
    } finally {
      tabSession.stop();
      driver.closeSystemView();
      if (sessionStarted) {
        await driver.endStudioSession();
      }
      driver.openReplaysDrawer();
      running = false;
      btnRun.disabled = false;
      if (btnCustom) btnCustom.disabled = false;
    }
  });
}
