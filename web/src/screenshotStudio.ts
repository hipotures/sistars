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
  /** Auto-focus camera on the densest active multi-empire frontier / Stargate hub. */
  focusActiveFrontline: () => void;
  /** Scan systems to find one with a glowing comet (and ideally binary star & belts). */
  findSystemWithComet: () => Promise<number>;
  /** Find the highest-power combat fleet (Battleship / Cruiser / Bomber) in the current sim. */
  findBestCombatFleetId: () => Promise<number | null>;
  /** Open a specific slide-out drawer by DOM id (e.g. drawerReports, drawerTech, drawerArenaNew). */
  openDrawer: (drawerId: string) => void;
  /** Open the 3D Fleet modal for a given fleet id in Solid or Blueprint mode. */
  openFleetForShot: (fleetId: number, mode: 'solid' | 'blueprint') => Promise<void>;
  /** Capture the 3D Fleet modal's Three.js canvas as PNG. */
  captureFleetCanvasPng: () => Promise<Blob | null>;
  /** Close the 3D Fleet modal. */
  closeFleetView: () => void;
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
  captureFullTabOrMap: (cropSelector?: string) => Promise<Blob | null>;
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

  public isActive(): boolean {
    if (!this.stream || !this.video) return false;
    const track = this.stream.getVideoTracks()[0];
    return !!track && track.readyState === 'live' && this.video.videoWidth > 0 && this.video.videoHeight > 0;
  }

  public async start(): Promise<boolean> {
    if (this.isActive()) return true;
    this.stop();
    if (!navigator.mediaDevices?.getDisplayMedia) return false;
    try {
      const constraints: DisplayMediaStreamOptions & { preferCurrentTab?: boolean } = {
        video: { frameRate: 30, cursor: 'never' } as MediaTrackConstraints & { cursor?: string },
        audio: false,
        preferCurrentTab: true,
      };
      this.stream = await navigator.mediaDevices.getDisplayMedia(constraints);
      const track = this.stream.getVideoTracks()[0];
      if (track) {
        track.addEventListener('ended', () => this.stop(), { once: true });
      }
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

  public async grabPng(cropSelector?: string): Promise<Blob | null> {
    if (!this.video || this.video.videoWidth === 0 || this.video.videoHeight === 0) return null;
    document.body.classList.add('capturing-shot');
    try {
      await nextFrame();
      await sleep(140);
      await nextFrame();
      const vidW = this.video.videoWidth;
      const vidH = this.video.videoHeight;

      let sx = 0;
      let sy = 0;
      let sw = vidW;
      let sh = vidH;
      let cropped = false;
      if (cropSelector) {
        const el = document.querySelector<HTMLElement>(cropSelector);
        if (el) {
          const rect = el.getBoundingClientRect();
          if (rect.width > 40 && rect.height > 40 && window.innerWidth > 0 && window.innerHeight > 0) {
            const rx = vidW / window.innerWidth;
            const ry = vidH / window.innerHeight;
            // Crop pixel-exact to panel bounds so zero underlying HUD/menu bleeds into the edges
            sx = Math.max(0, Math.round(rect.left * rx));
            sy = Math.max(0, Math.round(rect.top * ry));
            const ex = Math.min(vidW, Math.round(rect.right * rx));
            const ey = Math.min(vidH, Math.round(rect.bottom * ry));
            if (ex - sx > 60 && ey - sy > 60) {
              sw = ex - sx;
              sh = ey - sy;
              cropped = true;
            }
          }
        }
      }

      const border = cropped ? 12 : 0;
      const maxInner = 1920 - border * 2;
      const scale = sw > maxInner ? maxInner / sw : 1;
      const w = Math.max(1, Math.round(sw * scale));
      const h = Math.max(1, Math.round(sh * scale));
      const off = document.createElement('canvas');
      off.width = w + border * 2;
      off.height = h + border * 2;
      const ctx = off.getContext('2d');
      if (!ctx) return null;
      if (border > 0) {
        ctx.fillStyle = '#060910';
        ctx.fillRect(0, 0, off.width, off.height);
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.video, sx, sy, sw, sh, border, border, w, h);
      return await new Promise((resolve) => off.toBlob((blob) => resolve(blob), 'image/png'));
    } finally {
      document.body.classList.remove('capturing-shot');
    }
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
    label: '01 · Colossal Spiral (10k Hubble)',
    desc: '10,000-star barred spiral with H-II nebula, rusty dust lanes & globular clusters',
    run: async (driver) => {
      driver.closeSystemView();
      driver.closeFleetView();
      driver.clearSelection();
      await driver.prepareLocalGalaxy('colossal', 'spiral', 4242);
      driver.resetCamera();
      await nextFrame();
      await nextFrame();
      return driver.captureGalaxyMapPng();
    },
  },
  {
    id: 'shot-02-elliptical-10k',
    filename: 'shot-02-elliptical-10k.png',
    label: '02 · Colossal Elliptical (10k)',
    desc: '10,000-star elliptical galaxy with sharp de Vaucouleurs nucleus & globular clusters',
    run: async (driver) => {
      driver.closeSystemView();
      driver.closeFleetView();
      driver.clearSelection();
      await driver.prepareLocalGalaxy('colossal', 'elliptical', 7319);
      driver.resetCamera();
      await nextFrame();
      await nextFrame();
      return driver.captureGalaxyMapPng();
    },
  },
  {
    id: 'shot-03-lategame-war',
    filename: 'shot-03-lategame-war.png',
    label: '03 · Late-Game Galactic War',
    desc: 'Sprawling multi-empire territories, Stargate networks, fleets & contested fronts',
    run: async (driver) => {
      driver.closeSystemView();
      driver.closeFleetView();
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
    id: 'shot-04-empire-lens',
    filename: 'shot-04-empire-lens.png',
    label: '04 · Interactive Empire Lens',
    desc: 'Single empire isolated cleanly — hides rival scanner fields & ownership markers',
    run: async (driver) => {
      driver.closeSystemView();
      driver.closeFleetView();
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
    id: 'shot-05-tactical-frontline',
    filename: 'shot-05-tactical-frontline.png',
    label: '05 · Tactical Frontier Close-Up',
    desc: 'Auto-focused on busiest multi-empire frontline with #id labels, Stargates & fleets',
    run: async (driver) => {
      driver.closeSystemView();
      driver.closeFleetView();
      driver.clearSelection();
      await driver.prepareLocalGalaxy('huge', 'spiral', 8842);
      await driver.stepTicks(4200);
      driver.focusActiveFrontline();
      await nextFrame();
      await nextFrame();
      return driver.captureGalaxyMapPng();
    },
  },
  {
    id: 'shot-06-theme-tactical-reports',
    filename: 'shot-06-theme-tactical-reports.png',
    label: '06 · Tactical CIC + Reports & Tables',
    desc: 'Tactical CIC theme with open Reports & Analytics drawer over a live late-game galaxy',
    needsTabCapture: true,
    run: async (driver, helpers) => {
      driver.closeSystemView();
      driver.closeFleetView();
      driver.clearSelection();
      driver.setTheme('tactical');
      await driver.prepareLocalGalaxy('huge', 'spiral', 8842);
      await driver.stepTicks(3600);
      driver.resetCamera();
      driver.selectPlanet(0);
      driver.openDrawer('drawerReports');
      await sleep(320);
      const blob = await helpers.captureFullTabOrMap();
      driver.closeAllDrawers();
      return blob;
    },
  },
  {
    id: 'shot-07-theme-atlas-tech',
    filename: 'shot-07-theme-atlas-tech.png',
    label: '07 · Celestial Atlas + Tech Tree',
    desc: 'Celestial Atlas gold-ivory theme with open 239-tech Tech Tree over 10k Spiral galaxy',
    needsTabCapture: true,
    run: async (driver, helpers) => {
      driver.closeSystemView();
      driver.closeFleetView();
      driver.clearSelection();
      driver.setTheme('atlas');
      await driver.prepareLocalGalaxy('colossal', 'spiral', 4242);
      driver.resetCamera();
      driver.selectPlanet(0);
      driver.openDrawer('drawerTech');
      await sleep(300);
      const blob = await helpers.captureFullTabOrMap();
      driver.closeAllDrawers();
      return blob;
    },
  },
  {
    id: 'shot-08-theme-glass-arena',
    filename: 'shot-08-theme-glass-arena.png',
    label: '08 · Astro Glass + AI Arena Lobby',
    desc: 'Astro Glass frosted-sapphire theme with AI Arena Match Configurator over 10k Spiral',
    needsTabCapture: true,
    run: async (driver, helpers) => {
      driver.closeSystemView();
      driver.closeFleetView();
      driver.clearSelection();
      driver.setTheme('glass');
      await driver.prepareLocalGalaxy('colossal', 'spiral', 4242);
      driver.resetCamera();
      driver.selectPlanet(0);
      driver.openDrawer('drawerArenaNew');
      await sleep(300);
      const blob = await helpers.captureFullTabOrMap();
      driver.closeAllDrawers();
      return blob;
    },
  },
  {
    id: 'shot-09-orrery-3d-comet',
    filename: 'shot-09-orrery-3d-comet.png',
    label: '09 · 3D Orrery (Comet & 3D Belts)',
    desc: 'Interactive Three.js system auto-picked with glowing dual-tail comet, planets & belts',
    run: async (driver) => {
      driver.closeFleetView();
      driver.clearSelection();
      await driver.prepareLocalGalaxy('huge', 'spiral', 4242);
      const idx = await driver.findSystemWithComet();
      await driver.openOrreryForSystem(idx, false);
      await sleep(520);
      await nextFrame();
      await nextFrame();
      const blob = await driver.captureOrreryPng();
      driver.closeSystemView();
      return blob;
    },
  },
  {
    id: 'shot-10-orrery-3d-orbit',
    filename: 'shot-10-orrery-3d-orbit.png',
    label: '10 · 3D Low-Orbit (City Lights & Starbase)',
    desc: 'Low-orbit close-up on colonized world with night-side city lights, Starbase & moons',
    run: async (driver) => {
      driver.closeFleetView();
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
    id: 'shot-11-ship-3d-solid',
    filename: 'shot-11-ship-3d-solid.png',
    label: '11 · 3D Spaceship (Solid & Shields)',
    desc: 'Late-game 3D combat hull with engine glow, energy shield dome & EW jammer FX',
    run: async (driver) => {
      driver.closeSystemView();
      driver.clearSelection();
      await driver.prepareLocalGalaxy('medium', 'spiral', 3307);
      await driver.stepTicks(4200);
      const fleetId = await driver.findBestCombatFleetId();
      if (fleetId === null) return null;
      await driver.openFleetForShot(fleetId, 'solid');
      await sleep(480);
      await nextFrame();
      await nextFrame();
      const blob = await driver.captureFleetCanvasPng();
      driver.closeFleetView();
      return blob;
    },
  },
  {
    id: 'shot-12-ship-3d-blueprint',
    filename: 'shot-12-ship-3d-blueprint.png',
    label: '12 · 3D Spaceship (Blueprint Mode)',
    desc: 'Interactive 3D tactical wireframe/hologram blueprint hull projection',
    run: async (driver) => {
      driver.closeSystemView();
      driver.clearSelection();
      await driver.prepareLocalGalaxy('medium', 'spiral', 3307);
      await driver.stepTicks(4200);
      const fleetId = await driver.findBestCombatFleetId();
      if (fleetId === null) return null;
      await driver.openFleetForShot(fleetId, 'blueprint');
      await sleep(480);
      await nextFrame();
      await nextFrame();
      const blob = await driver.captureFleetCanvasPng();
      driver.closeFleetView();
      return blob;
    },
  },
  {
    id: 'shot-13-system-modal-3d',
    filename: 'shot-13-system-modal-3d.png',
    label: '13 · System View & 3D Planet Modal',
    desc: 'Cropped System View modal showing procedural 3D world, moons, orbital bodies & stats',
    needsTabCapture: true,
    run: async (driver, helpers) => {
      driver.closeFleetView();
      driver.clearSelection();
      driver.setTheme('atlas');
      await driver.prepareLocalGalaxy('medium', 'spiral', 3307);
      await driver.stepTicks(220);
      await driver.openPlanetGlobeForSystem(0);
      await sleep(420);
      const blob = await helpers.captureFullTabOrMap('#systemModal .sys-modal-card');
      driver.closeSystemView();
      return blob;
    },
  },
  {
    id: 'shot-14-fleet-modal-3d',
    filename: 'shot-14-fleet-modal-3d.png',
    label: '14 · Fleet Inspector & Tech Loadout',
    desc: 'Cropped 3D Fleet View modal with late-game shield dome, telemetry & empire tech loadout',
    needsTabCapture: true,
    run: async (driver, helpers) => {
      driver.closeSystemView();
      driver.clearSelection();
      driver.setTheme('atlas');
      await driver.prepareLocalGalaxy('medium', 'spiral', 3307);
      await driver.stepTicks(4200);
      const fleetId = await driver.findBestCombatFleetId();
      if (fleetId === null) return null;
      await driver.openFleetForShot(fleetId, 'solid');
      await sleep(480);
      const blob = await helpers.captureFullTabOrMap('#fleetModal .sys-modal-card');
      driver.closeFleetView();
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

  const sharedTabCap = new TabCaptureSession();

  const capturePanelDomSnapshot = async (cropSelector: string | undefined, kind: string): Promise<void> => {
    if (running) return;
    running = true;
    btnRun.disabled = true;
    if (btnCustom) btnCustom.disabled = true;
    try {
      const wasActive = sharedTabCap.isActive();
      const ok = await sharedTabCap.start();
      if (!ok) {
        showHud('⚠ Panel capture cancelled', '', 0);
        hideHudAfter(2000);
        return;
      }
      if (hudEl) hudEl.style.display = 'none';
      if (!wasActive) await sleep(160);
      const blob = await sharedTabCap.grabPng(cropSelector);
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
      sharedTabCap.stop();
      console.error('[ScreenshotStudio] panel snapshot failed:', err);
      showHud(`⚠ Snapshot error: ${String(err)}`, '', 0);
      hideHudAfter(2600);
    } finally {
      running = false;
      btnRun.disabled = false;
      if (btnCustom) btnCustom.disabled = false;
    }
  };

  const btnHudSnap = document.getElementById('btnHudSnap') as HTMLButtonElement | null;
  btnHudSnap?.addEventListener('click', () => {
    void capturePanelDomSnapshot(undefined, 'galaxy-hud');
  });

  // Inject a uniform minimal line-art camera icon right before every window/drawer/modal close (✕) button
  const CAMERA_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path fill="none" d="M6.5 6.5V5a.5.5 0 0 1 .5-.5h2.5a.5.5 0 0 1 .5.5v1.5" /><rect fill="none" x="3" y="6.5" width="18" height="13" rx="2" /><circle fill="none" cx="12" cy="13" r="3.5" /></svg>`;
  const closeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('button.insp-close')).filter(
    (btn) => btn.id !== 'btnBackInspector' && !btn.dataset.deleteRace,
  );
  for (const closeBtn of closeButtons) {
    const parent = closeBtn.parentElement;
    if (!parent || parent.querySelector('.win-snap-btn')) continue;
    const snapBtn = document.createElement('button');
    snapBtn.type = 'button';
    snapBtn.className = 'win-snap-btn';
    const isExpanded3d = closeBtn.id === 'btnCloseSysExpand' || closeBtn.id === 'btnCloseFleetExpand';
    snapBtn.title = isExpanded3d ? 'Save 3D view PNG (Shift+P)' : 'Save panel PNG screenshot';
    snapBtn.setAttribute('aria-label', snapBtn.title);
    snapBtn.innerHTML = CAMERA_SVG;
    snapBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isExpanded3d) {
        void captureCustomCurrentView(false);
        return;
      }
      if (closeBtn.id === 'btnCloseSystemModal') {
        void capturePanelDomSnapshot('#systemModal .sys-modal-card', 'system-panel');
      } else if (closeBtn.id === 'btnCloseFleetModal') {
        void capturePanelDomSnapshot('#fleetModal .sys-modal-card', 'fleet-panel');
      } else if (closeBtn.id === 'btnCloseInspector') {
        void capturePanelDomSnapshot('#planetInspector', 'inspector-panel');
      } else if (closeBtn.dataset.closeDrawer) {
        const drawerId = closeBtn.dataset.closeDrawer;
        const shortKind = drawerId.replace(/^drawer/, '').toLowerCase() || 'drawer';
        void capturePanelDomSnapshot(`#${drawerId}`, `${shortKind}-panel`);
      } else {
        void captureCustomCurrentView(false);
      }
    });
    if (parent.classList.contains('drawer-head')) {
      const grp = document.createElement('div');
      grp.className = 'win-head-actions';
      parent.insertBefore(grp, closeBtn);
      grp.appendChild(snapBtn);
      grp.appendChild(closeBtn);
    } else {
      parent.insertBefore(snapBtn, closeBtn);
    }
  }

  window.addEventListener('keydown', (e) => {
    if (!e.shiftKey || e.ctrlKey || e.metaKey) return;
    if (e.key !== 'P' && e.key !== 'p') return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    e.preventDefault();
    if (e.altKey) {
      void capturePanelDomSnapshot(undefined, 'full-hud');
    } else {
      void captureCustomCurrentView(false);
    }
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
      captureFullTabOrMap: async (cropSelector?: string) => {
        if (tabCaptureActive) {
          // Briefly hide our progress toast so it never appears inside full-tab UI PNGs
          setHudVisible(false);
          await nextFrame();
          await sleep(180);
          const blob = await tabSession.grabPng(cropSelector);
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
      driver.closeFleetView();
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
